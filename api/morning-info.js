export default async function handler(req, res) {
  const personal = await import("../lib/personal-news.mjs").catch(() => null);
  if (req.method !== "GET") {
    return res.status(405).json({ success: false, error: "Method not allowed" });
  }

  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const channel = process.env.TELEGRAM_CHANNEL_ID;
  const redisUrl = process.env.KV_REST_API_URL;
  const redisToken = process.env.KV_REST_API_TOKEN;

  if (!token || !channel || !redisUrl || !redisToken) {
    return res.status(500).json({ success: false, error: "Missing settings" });
  }

  const locations = [
    { name: "Київ", latitude: 50.4501, longitude: 30.5234 },
    { name: "Бровари", latitude: 50.5111, longitude: 30.7909 },
    { name: "Бориспіль", latitude: 50.3500, longitude: 30.9550 },
    { name: "Ірпінь", latitude: 50.5218, longitude: 30.2505 },
    { name: "Біла Церква", latitude: 49.7968, longitude: 30.1310 },
    { name: "Вишгород", latitude: 50.5848, longitude: 30.4898 },
    { name: "Фастів", latitude: 50.0760, longitude: 29.9170 }
  ];

  const kyivParts = (date = new Date()) => {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Kyiv",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(date);
    const get = type => parts.find(part => part.type === type)?.value;
    return { year: get("year"), month: get("month"), day: get("day") };
  };

  const today = () => {
    const p = kyivParts();
    return `${p.year}-${p.month}-${p.day}`;
  };

  const formatDate = value => new Intl.DateTimeFormat("uk-UA", {
    timeZone: "Europe/Kyiv",
    day: "numeric",
    month: "long",
    year: "numeric"
  }).format(new Date(value + "T12:00:00+02:00"));

  const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[char]));

  async function redis(command) {
    const response = await fetch(redisUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${redisToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(10000)
    });
    const result = await response.json();
    if (!response.ok || result.error) throw new Error("Redis request failed");
    return result.result;
  }

  async function sendTelegram(text, topics) {
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: channel,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true
      }),
      signal: AbortSignal.timeout(15000)
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.description || "Telegram send failed");
    await personal?.recordPersonalPost(result.result, topics, topics.includes("weather") ? "both" : null);
  }

  const weatherDescription = code => {
    const map = {
      0: "☀️ Ясно",
      1: "🌤 Переважно ясно",
      2: "⛅ Мінлива хмарність",
      3: "☁️ Хмарно",
      45: "🌫 Туман",
      48: "🌫 Паморозевий туман",
      51: "🌦 Невелика мряка",
      53: "🌦 Мряка",
      55: "🌧 Сильна мряка",
      56: "🌧 Крижана мряка",
      57: "🌧 Сильна крижана мряка",
      61: "🌦 Невеликий дощ",
      63: "🌧 Дощ",
      65: "🌧 Сильний дощ",
      66: "🌧 Крижаний дощ",
      67: "🌧 Сильний крижаний дощ",
      71: "🌨 Невеликий сніг",
      73: "🌨 Сніг",
      75: "❄️ Сильний сніг",
      77: "🌨 Снігові зерна",
      80: "🌦 Короткочасний дощ",
      81: "🌧 Зливи",
      82: "🌧 Сильні зливи",
      85: "🌨 Снігові заряди",
      86: "❄️ Сильні снігові заряди",
      95: "⛈ Гроза",
      96: "⛈ Гроза з градом",
      99: "⛈ Сильна гроза з градом"
    };
    return map[Number(code)] || "🌡 Мінлива погода";
  };

  let lockAcquired = false;
  const lockKey = "morning-info:lock";
  const lockToken = `${Date.now()}-${Math.random()}`;
  const dateKey = today();

  try {
    const lock = await redis(["SET", lockKey, lockToken, "NX", "EX", "90"]);
    if (lock !== "OK") {
      return res.status(200).json({ success: true, skipped: true, reason: "Another run is active" });
    }
    lockAcquired = true;

    const latitude = locations.map(location => location.latitude).join(",");
    const longitude = locations.map(location => location.longitude).join(",");
    const weatherUrl = new URL("https://api.open-meteo.com/v1/forecast");
    weatherUrl.searchParams.set("latitude", latitude);
    weatherUrl.searchParams.set("longitude", longitude);
    weatherUrl.searchParams.set("daily", "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max");
    weatherUrl.searchParams.set("timezone", "Europe/Kyiv");
    weatherUrl.searchParams.set("forecast_days", "1");

    const [ratesResponse, weatherResponse] = await Promise.all([
      fetch("https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json", {
        signal: AbortSignal.timeout(15000)
      }),
      fetch(weatherUrl, { signal: AbortSignal.timeout(15000) })
    ]);

    if (!ratesResponse.ok) throw new Error("NBU rates are unavailable");
    if (!weatherResponse.ok) throw new Error("Weather forecast is unavailable");

    const rates = await ratesResponse.json();
    const weatherRaw = await weatherResponse.json();
    const weatherData = Array.isArray(weatherRaw) ? weatherRaw : [weatherRaw];

    const findRate = code => rates.find(rate => rate.cc === code);
    const usd = findRate("USD");
    const eur = findRate("EUR");
    const pln = findRate("PLN");
    if (!usd || !eur || !pln) throw new Error("One or more NBU currency rates are missing");

    const exchangeDate = usd.exchangedate || eur.exchangedate || pln.exchangedate || "";
    const exchangeMessage =
      `💱 <b>КУРС ВАЛЮТ НА СЬОГОДНІ</b>\n` +
      `📅 Дата дії курсу: ${escapeHtml(exchangeDate)}\n\n` +
      `🇺🇸 USD — <b>${Number(usd.rate).toFixed(2)} грн</b>\n` +
      `🇪🇺 EUR — <b>${Number(eur.rate).toFixed(2)} грн</b>\n` +
      `🇵🇱 PLN — <b>${Number(pln.rate).toFixed(2)} грн</b>\n\n` +
      `Джерело: <a href="https://bank.gov.ua/">Національний банк України</a>.\n` +
      `Це офіційний курс НБУ, не готівковий курс обмінників.`;

    const forecastDate = weatherData[0]?.daily?.time?.[0];
    if (!forecastDate || weatherData.length !== locations.length) {
      throw new Error("Weather response does not include all requested locations");
    }

    const weatherLines = locations.map((location, index) => {
      const daily = weatherData[index]?.daily;
      if (!daily || daily.time?.[0] !== forecastDate) {
        throw new Error("Incomplete weather data for " + location.name);
      }
      const min = Math.round(daily.temperature_2m_min[0]);
      const max = Math.round(daily.temperature_2m_max[0]);
      const rain = daily.precipitation_probability_max?.[0];
      const rainText = Number.isFinite(rain) ? ` · опади до ${rain}%` : "";
      return `• <b>${escapeHtml(location.name)}:</b> ${min > 0 ? "+" : ""}${min}…${max > 0 ? "+" : ""}${max}°C · ${weatherDescription(daily.weather_code[0])}${rainText}`;
    }).join("\n");

    const weatherMessage =
      `🌤 <b>ПОГОДА: КИЇВ І ОБЛАСТЬ</b>\n` +
      `📅 Прогноз на ${escapeHtml(formatDate(forecastDate))}\n\n` +
      weatherLines +
      `\n\nДжерело прогнозу: <a href="https://open-meteo.com/">Open-Meteo</a>.`;

    const currencyKey = `morning-info:currency:${dateKey}`;
    const currencyLock = await redis(["SET", currencyKey, "sending", "NX", "EX", "172800"]);
    let currencyPublished = false;
    if (currencyLock === "OK") {
      try {
        await sendTelegram(exchangeMessage, ["currency", "economy"]);
        await redis(["SET", currencyKey, "published", "EX", "172800"]);
        currencyPublished = true;
      } catch (error) {
        await redis(["DEL", currencyKey]);
        throw error;
      }
    }

    const weatherKey = `morning-info:weather:${dateKey}`;
    const weatherLock = await redis(["SET", weatherKey, "sending", "NX", "EX", "172800"]);
    let weatherPublished = false;
    if (weatherLock === "OK") {
      try {
        await sendTelegram(weatherMessage, ["weather"]);
        await redis(["SET", weatherKey, "published", "EX", "172800"]);
        weatherPublished = true;
      } catch (error) {
        await redis(["DEL", weatherKey]);
        throw error;
      }
    }

    return res.status(200).json({
      success: true,
      date: dateKey,
      currencyPublished,
      weatherPublished,
      currencyAlreadyPublished: currencyLock !== "OK",
      weatherAlreadyPublished: weatherLock !== "OK",
      locations: locations.map(location => location.name)
    });
  } catch (error) {
    console.error("Morning info:", error.message);
    return res.status(500).json({ success: false, error: "Morning information publication failed" });
  } finally {
    if (lockAcquired) {
      const script = `
        if redis.call("GET", KEYS[1]) == ARGV[1] then
          return redis.call("DEL", KEYS[1])
        end
        return 0
      `;
      try {
        await redis(["EVAL", script, "1", lockKey, lockToken]);
      } catch {}
    }
  }
}

