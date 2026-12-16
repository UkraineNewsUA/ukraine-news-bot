
const NEPTUN_URL = "https://neptun.in.ua/api/v1/alerts";

const STATE_KEY = "neptun:kyiv:alerts:state";
const LOCK_KEY = "neptun:kyiv:alerts:lock";

const KYIV_CITY = "Київ";
const KYIV_REGION = "Київська область";

async function redis(command) {
  const response = await fetch(process.env.KV_REST_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });

  if (!response.ok) {
    throw new Error(`Redis HTTP ${response.status}`);
  }

  const data = await response.json();

  if (data.error) {
    throw new Error(data.error);
  }

  return data.result;
}

function normalize(value) {
  return String(value || "").toLowerCase().trim();
}

function getAlertStatus(data) {
  if (
    !data ||
    !Array.isArray(data.oblasts) ||
    !Array.isArray(data.raions)
  ) {
    throw new Error("NEPTUN повернув некоректну структуру даних");
  }

  const activeCity = data.oblasts.some((item) => {
    const text = normalize(
      `${item.name || ""} ${item.oblast || ""} ${item.key || ""}`
    );

    return (
      text.includes("київ") &&
      !text.includes("київська область")
    );
  });

  const activeRegion = data.oblasts.some((item) => {
    const text = normalize(
      `${item.name || ""} ${item.oblast || ""} ${item.key || ""}`
    );

    return text.includes("київська область");
  }) || data.raions.some((item) => {
    const text = normalize(
      `${item.oblast || ""} ${item.name || ""} ${item.key || ""}`
    );

    return text.includes("київська область");
  });

  return {
    city: activeCity,
    region: activeRegion,
  };
}

function makeMessage(previous, current) {
  const changes = [];

  if (previous.city !== current.city) {
    changes.push(
      current.city
        ? "🔴 Повітряна тривога у Києві!"
        : "🟢 Відбій повітряної тривоги у Києві."
    );
  }

  if (previous.region !== current.region) {
    changes.push(
      current.region
        ? "🔴 Повітряна тривога у Київській області!"
        : "🟢 Відбій повітряної тривоги у Київській області."
    );
  }

  if (!changes.length) return null;

  return [
    "🚨 <b>УВАГА! УКРАЇНА NEWS</b>",
    "",
    ...changes,
    "",
    "⚠️ NEPTUN — інформаційне джерело, не офіційна система оповіщення.",
    "Орієнтуйтеся на офіційні сигнали та повітряні тривоги.",
    "",
    'Дані: <a href="https://neptun.in.ua/">NEPTUN</a>',
  ].join("\n");
}

async function sendTelegram(message) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const channel = process.env.TELEGRAM_CHANNEL_ID;

  if (!token || !channel) {
    throw new Error("Не налаштовані Telegram environment variables");
  }

  const response = await fetch(
    `https://api.telegram.org/bot${token}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: channel,
        text: message,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
    }
  );

  const result = await response.json();

  if (!response.ok || !result.ok) {
    throw new Error(
      `Telegram error: ${result.description || response.status}`
    );
  }

  return result;
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const secret = process.env.CRON_SECRET;

  if (!secret) {
    return res.status(500).json({ error: "CRON_SECRET не налаштований" });
  }

  if (req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  if (
    !process.env.KV_REST_API_URL ||
    !process.env.KV_REST_API_TOKEN
  ) {
    return res.status(500).json({ error: "Redis не налаштований" });
  }

  let lockAcquired = false;

  try {
    const response = await fetch(NEPTUN_URL, {
      headers: { Accept: "application/json" },
    });

    if (!response.ok) {
      throw new Error(`NEPTUN HTTP ${response.status}`);
    }

    const data = await response.json();
    const current = getAlertStatus(data);

    // Діагностика без запису стану та публікації.
    if (req.query.test === "1") {
      return res.status(200).json({
        success: true,
        test: true,
        current,
        source: "NEPTUN",
      });
    }

    const lock = await redis([
      "SET",
      LOCK_KEY,
      String(Date.now()),
      "NX",
      "EX",
      "50",
    ]);

    if (lock !== "OK") {
      return res.status(200).json({
        success: true,
        skipped: true,
        reason: "Another check is running",
      });
    }

    lockAcquired = true;

    const saved = await redis(["GET", STATE_KEY]);

    // Перший запуск: зберігаємо стан без старих повідомлень.
    if (!saved) {
      await redis([
        "SET",
        STATE_KEY,
        JSON.stringify(current),
      ]);

      return res.status(200).json({
        success: true,
        initialized: true,
        current,
        published: false,
      });
    }

    let previous;

    try {
      previous = JSON.parse(saved);
    } catch {
      throw new Error("Збережений стан Redis пошкоджений");
    }

    if (
      typeof previous.city !== "boolean" ||
      typeof previous.region !== "boolean"
    ) {
      throw new Error("Некоректний збережений стан тривог");
    }

    const message = makeMessage(previous, current);

    if (message) {
      await sendTelegram(message);
    }

    // Оновлюємо стан лише після успішної публікації.
    await redis([
      "SET",
      STATE_KEY,
      JSON.stringify(current),
    ]);

    return res.status(200).json({
      success: true,
      current,
      previous,
      published: Boolean(message),
    });
  } catch (error) {
    console.error("NEPTUN ALERTS ERROR:", error);

    return res.status(500).json({
      success: false,
      error: error.message,
    });
  } finally {
    if (lockAcquired) {
      try {
        await redis(["DEL", LOCK_KEY]);
      } catch (error) {
        console.error("NEPTUN LOCK RELEASE ERROR:", error);
      }
    }
  }
}
