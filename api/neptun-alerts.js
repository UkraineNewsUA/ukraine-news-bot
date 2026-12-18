
const NEPTUN_URL = "https://neptun.in.ua/api/v1/alerts";
const NEPTUN_THREATS_URL = "https://neptun.in.ua/api/v1/threats";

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

// Colors describe the reported threat type, not a lower/higher official alert level.
// Only active, high-confidence non-advisory categories are used. No tracking,
// coordinates, trajectories, specific models or other operational data are published.
const THREAT_ORDER = ["ballistic", "uav", "missile"];
const emptyTypes = () => ({ city: [], region: [] });
function threatArea(region) {
  const name = normalize(region).replace(/\s+/g, " ");
  if (["київська область", "київська обл.", "київщина"].includes(name)) return "region";
  if (["київ", "м. київ", "м.київ", "місто київ", "київ (місто)", "київ (м.)"].includes(name)) return "city";
  return null;
}
function getThreatTypes(data, alerts) {
  if (!data || !Array.isArray(data.threats)) throw Error("Invalid NEPTUN threats response");
  const snapshotTime = Date.parse(data.serverTime);
  if (!Number.isFinite(snapshotTime) || Math.abs(Date.now() - snapshotTime) > 180000) {
    throw Error("Threat snapshot is not fresh");
  }
  const types = emptyTypes();
  for (const event of data.threats) {
    if (!event || event.status !== "active" || event.confidenceLevel !== "high" || event.advisory === true) continue;
    if (!THREAT_ORDER.includes(event.type)) continue;
    const area = threatArea(event.region);
    if (area && alerts[area] && !types[area].includes(event.type)) types[area].push(event.type);
  }
  for (const key of ["city", "region"]) types[key] = THREAT_ORDER.filter(t => types[key].includes(t));
  return types;
}
async function readThreatTypes(alerts) {
  if (!alerts.city && !alerts.region) return emptyTypes();
  try {
    const response = await fetch(NEPTUN_THREATS_URL, {
      headers: { Accept: "application/json" }, signal: AbortSignal.timeout(7000),
    });
    if (!response.ok) throw Error(`NEPTUN threats HTTP ${response.status}`);
    return getThreatTypes(await response.json(), alerts);
  } catch (error) {
    console.warn("NEPTUN threat types unavailable:", error.message);
    // Loss of classification cannot end/suppress the official alert.
    return null;
  }
}
const LOCATIONS = {
  city: { heading: "Київ", where: "у Києві" },
  region: { heading: "Київська область", where: "у Київській області" },
};
function typeLine(area, type, started) {
  const location = LOCATIONS[area];
  const typeText = ({
    ballistic: "🔴 Балістична загроза",
    uav: "🟡 Загроза БпЛА",
    missile: "⚠️ Ракетна загроза",
  })[type];
  return `<b>${typeText} — ${location.heading}.</b>${started ? " Повітряна тривога!" : ""}`;
}
function transition(previous, current, types) {
  const changes = [];
  // Combine the presentation only when both previously active areas are now clear.
  // Never infer an all-clear for one area from the state of the other.
  const bothCleared = previous.city && previous.region && !current.city && !current.region;
  if (bothCleared) changes.push('🟢 <b>Відбій повітряної тривоги — Київ та область!</b>');
  const next = { city: current.city, region: current.region, notifiedTypes: emptyTypes() };
  for (const area of ["city", "region"]) {
    const location = LOCATIONS[area];
    if (!current[area]) {
      if (previous[area] && !bothCleared) changes.push(`🟢 <b>Відбій повітряної тривоги — ${location.heading}.</b>`);
      continue;
    }
    const before = previous[area] && Array.isArray(previous.notifiedTypes?.[area])
      ? previous.notifiedTypes[area].filter(t => THREAT_ORDER.includes(t)) : [];
    const now = types?.[area] || [];
    const additions = now.filter(t => !before.includes(t));
    if (!previous[area] && additions.length === 0) {
      changes.push(`⚠️ <b>Повітряна тривога — ${location.heading}!</b>`);
    }
    additions.forEach(t => changes.push(typeLine(area, t, !previous[area])));
    // One notification per category for each uninterrupted official alert.
    // Never announce all-clear just because the threat feed becomes empty.
    next.notifiedTypes[area] = THREAT_ORDER.filter(t => before.includes(t) || now.includes(t));
  }
  if (!changes.length) return { message: null, next };
  const hasActive = current.city || current.region;
  const hasClear = (previous.city && !current.city) || (previous.region && !current.region);
  // A partial all-clear must never attach an unqualified shelter instruction.
  // Explicitly identify the still-active area; a complete all-clear has no shelter instruction.
  const safetyLine = !hasActive ? null : hasClear
    ? (current.city
      ? `⚠️ У Києві тривога триває — ${previous.city ? "залишайтеся в укритті" : "прямуйте в укриття"}.`
      : `⚠️ У Київській області тривога триває — ${previous.region ? "залишайтеся в укритті" : "прямуйте в укриття"}.`)
    : "Негайно прямуйте в укриття.";
  const message = [
    ...changes,
    "",
    ...(safetyLine ? [safetyLine] : []),
    'Дані: <a href="https://neptun.in.ua/">NEPTUN</a> (не замінює офіційні сигнали).',
  ].join("\n");
  return { message, next };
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
      signal: AbortSignal.timeout(7000),
    });

    if (!response.ok) {
      throw new Error(`NEPTUN HTTP ${response.status}`);
    }

    const data = await response.json();
    const current = getAlertStatus(data);
    const types = await readThreatTypes(current);

    // Діагностика без запису стану та публікації.
    if (req.query?.test === "1") {
      return res.status(200).json({
        success: true,
        test: true,
        current,
        threatTypesAvailable: types !== null,
        threatTypes: types,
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
        JSON.stringify({ ...current, notifiedTypes: types || emptyTypes() }),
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

    const { message, next } = transition(previous, current, types);

    if (message) {
      await sendTelegram(message);
    }

    // Оновлюємо стан лише після успішної публікації.
    await redis([
      "SET",
      STATE_KEY,
      JSON.stringify(next),
    ]);

    return res.status(200).json({
      success: true,
      current,
      threatTypesAvailable: types !== null,
      threatTypes: types,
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
