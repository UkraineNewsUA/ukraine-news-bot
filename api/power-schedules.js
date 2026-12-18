
export default async function handler(req, res) {
  const personal = await import("../lib/personal-news.mjs").catch(() => null);
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const secret = process.env.CRON_SECRET;

  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const channel = process.env.TELEGRAM_CHANNEL_ID;
  const redisUrl = process.env.KV_REST_API_URL;
  const redisToken = process.env.KV_REST_API_TOKEN;

  if (!token || !channel || !redisUrl || !redisToken) {
    return res.status(500).json({ error: "Settings missing" });
  }

  const regions = [
    ["Вінницька область", "https://www.voe.com.ua/disconnection/detailed"],
    ["Волинська область", "https://energy.volyn.ua/spozhyvacham/perervy-u-elektropostachanni/hrafik-vidkliuchen/"],
    ["Дніпропетровська область", "https://www.dtek-dnem.com.ua/ua/shutdowns"],
    ["Донецька область", "https://www.dtek-dem.com.ua/ua/shutdowns"],
    ["Житомирська область", "https://www.ztoe.com.ua/unhooking-search.php"],
    ["Закарпатська область", "https://zakarpat.energy/customers/break-in-electricity-supply/schedule/"],
    ["Запорізька область", "https://www.zoe.com.ua/"],
    ["Київ", "https://www.dtek-kem.com.ua/ua/shutdowns"],
    ["Київська область", "https://www.dtek-krem.com.ua/ua/shutdowns"],
    ["Кіровоградська область", "https://kiroe.com.ua/electricity-blackout"],
    ["Львівська область", "https://poweroff.loe.lviv.ua/"],
    ["Миколаївська область", "https://off.energy.mk.ua/"],
    ["Одеська область", "https://www.dtek-oem.com.ua/ua/shutdowns"],
    ["Полтавська область", "https://www.poe.pl.ua/disconnection/hrafik-pohodynnoho-vidkliuchennia-elektroenerhii/"],
    ["Івано-Франківська область", "https://oe.if.ua/uk/emergency_shutdowns"],
    ["Сумська область", "https://www.soe.com.ua/spozhivacham/vidklyuchennya"],
    ["Рівненська область", "https://www.roe.vsei.ua/disconnections"],
    ["Тернопільська область", "https://www.toe.com.ua/"],
    ["Харківська область", "https://www.oblenergo.kharkov.ua/getinfoingao"],
    ["Херсонська область", "https://ksoe.com.ua/"],
    ["Хмельницька область", "https://hoe.com.ua/page/informatsija-vidkljuchennja"],
    ["Черкаська область", "https://cherkasyoblenergo.com/off"],
    ["Чернівецька область", "http://oblenergo.cv.ua/shutdowns/"],
    ["Чернігівська область", "https://chernihivoblenergo.com.ua/blackouts"],
  ];

  async function redis(command) {
    const response = await fetch(redisUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${redisToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
    });

    const result = await response.json();

    if (!response.ok || result.error) {
      throw new Error("Redis error");
    }

    return result.result;
  }

  function getKyivDate() {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Kyiv",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  }

  const date = getKyivDate();
  const sentKey = `power-schedules:sent:${date}`;
  const lockKey = `power-schedules:lock:${date}`;

  try {
    const alreadySent = await redis(["EXISTS", sentKey]);

    if (Number(alreadySent) > 0) {
      return res.status(200).json({
        success: true,
        published: false,
        message: "Today's schedule directory was already published.",
      });
    }

    const lock = await redis([
      "SET",
      lockKey,
      "1",
      "EX",
      "600",
      "NX",
    ]);

    if (lock !== "OK") {
      return res.status(200).json({
        success: true,
        published: false,
        message: "Another publication is already running.",
      });
    }

    const regionLinks = regions
      .map(([name, url]) => `🔹 <a href="${url}">${name}</a>`)
      .join("\n");

    const message =
      `⚡ <b>ГРАФІКИ ВІДКЛЮЧЕННЯ СВІТЛА ПО УКРАЇНІ</b>\n\n` +
      `Оберіть свою область, щоб перевірити актуальну інформацію від оператора:\n\n` +
      regionLinks +
      `\n\n` +
      `ℹ️ Для інших регіонів та додаткової інформації:\n` +
      `<a href="https://sies.gov.ua/zvernennya-gromadyan/najbilsh-zapituvana-informaciya/grafiki-vidklyuchen-elektropostachannya-operatoriv-sistemi-rozpodilu">Офіційний перелік Держенергонагляду</a>\n\n` +
      `⚠️ Графіки можуть змінюватися. Перевіряйте час оновлення на сайті свого оператора.\n\n` +
      `🇺🇦 УКРАЇНА NEWS`;

    const telegramResponse = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          chat_id: channel,
          text: message,
          parse_mode: "HTML",
          disable_web_page_preview: true,
        }),
      }
    );

    const telegramResult = await telegramResponse.json();

    if (!telegramResponse.ok || !telegramResult.ok) {
      throw new Error(
        telegramResult.description || "Telegram send failed"
      );
    }

    await redis([
      "SET",
      sentKey,
      "1",
      "EX",
      "172800",
    ]);

    await personal?.recordPersonalPost(telegramResult.result, ["power"]);
    await redis(["DEL", lockKey]);

    return res.status(200).json({
      success: true,
      published: true,
      date,
      regions: regions.length,
    });
  } catch (error) {
    await redis(["DEL", lockKey]).catch(() => {});
    return res.status(500).json({
      success: false,
      error: error.message,
    });
  }
}

