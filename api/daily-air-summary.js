
import sharp from "sharp";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ success: false, error: "Method not allowed" });
  }

  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }

  const testMode = req.query?.test === "1";

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const channel = process.env.TELEGRAM_CHANNEL_ID;
  const redisUrl = process.env.KV_REST_API_URL?.replace(/\/$/, "");
  const redisToken = process.env.KV_REST_API_TOKEN;

  if (!token || !channel || !redisUrl || !redisToken) {
    return res.status(500).json({ success: false, error: "Missing settings" });
  }

  const kyivDate = (date = new Date()) => {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Kyiv",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(date);

    const get = type => parts.find(p => p.type === type)?.value;
    return `${get("year")}-${get("month")}-${get("day")}`;
  };

  const escapeHtml = value =>
    String(value).replace(/[&<>"']/g, char => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[char]));

  const redis = async path => {
    const response = await fetch(`${redisUrl}${path}`, {
      headers: { Authorization: `Bearer ${redisToken}` },
      signal: AbortSignal.timeout(10000)
    });

    if (!response.ok) throw new Error("Redis request failed");
    return response.json();
  };

  try {
    const today = kyivDate();

    const source = await fetch("https://t.me/s/kpszsu", {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(15000)
    });

    if (!source.ok) throw new Error("Official source unavailable");

    const html = await source.text();
    const chunks = html.split('<div class="tgme_widget_message_wrap');

    function decode(value) {
      return value
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/div>/gi, "\n")
        .replace(/<[^>]*>/g, "")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">");
    }

    let report = null;

    for (const chunk of chunks) {
      const id = chunk.match(/data-post="kpszsu\/(\d+)"/);
      const time = chunk.match(/<time[^>]*datetime="([^"]+)"/);
      const body = chunk.match(
        /<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/
      );

      if (!id || !time || !body) continue;

      const published = new Date(time[1]);
      if (!Number.isFinite(published.getTime())) continue;
      if (kyivDate(published) !== today) continue;

      const text = decode(body[1]).trim();
      const lines = text.split("\n").map(x => x.trim()).filter(Boolean);

      const headline = lines.find(line =>
        /ЗБИТО\s*\/\s*ПОДАВЛЕНО/i.test(line)
      );

      if (!headline) continue;

      const match = headline.match(
        /(?:⚡️?\s*)?ЗБИТО\s*\/\s*ПОДАВЛЕНО\s+(\d+)\s+(.+)/i
      );

      if (!match) continue;

      report = {
        id: id[1],
        published,
        headline,
        count: match[1],
        category: match[2].trim(),
        url: `https://t.me/kpszsu/${id[1]}`
      };

      break;
    }

    if (!report) {
      return res.status(200).json({
        success: true,
        published: false,
        testMode,
        reason: "No verified summary for today's Kyiv date"
      });
    }

    const date = new Intl.DateTimeFormat("uk-UA", {
      timeZone: "Europe/Kyiv",
      day: "numeric",
      month: "long",
      year: "numeric"
    }).format(report.published);

    // Загружаем оригинальный JPG-шаблон с силуэтом Shahed.
    const templateResponse = await fetch(
      "https://ukraine-news-bot.vercel.app/air-attack-template.jpg",
      { signal: AbortSignal.timeout(15000) }
    );

    if (!templateResponse.ok) {
      throw new Error("Air attack template unavailable");
    }

    const templateBuffer = Buffer.from(await templateResponse.arrayBuffer());

    // Подгоняем шаблон под формат инфографики.
    const background = await sharp(templateBuffer)
      .resize(1080, 1350, { fit: "cover", position: "centre" })
      .jpeg()
      .toBuffer();

    const category = escapeHtml(
      report.category.toUpperCase().slice(0, 55)
    );

    const count = escapeHtml(report.count);
    const safeDate = escapeHtml(date);

    // Прозрачные панели и текст поверх оригинального шаблона.
    const svg = `
    <svg width="1080" height="1350" viewBox="0 0 1080 1350"
      xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="topShade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#020813" stop-opacity=".94"/>
          <stop offset="100%" stop-color="#020813" stop-opacity="0"/>
        </linearGradient>
        <linearGradient id="bottomShade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#020813" stop-opacity="0"/>
          <stop offset="100%" stop-color="#020813" stop-opacity=".97"/>
        </linearGradient>
        <linearGradient id="gold" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#ffe17a"/>
          <stop offset="100%" stop-color="#ffad32"/>
        </linearGradient>
      </defs>

      <rect width="1080" height="390" fill="url(#topShade)"/>
      <rect y="760" width="1080" height="590" fill="url(#bottomShade)"/>

      <rect x="55" y="55" width="970" height="245" rx="28"
        fill="#06111f" fill-opacity=".78"
        stroke="#ffffff" stroke-opacity=".2" stroke-width="2"/>

      <text x="540" y="112" text-anchor="middle"
        font-family="Arial, sans-serif" font-size="30"
        font-weight="bold" letter-spacing="5" fill="#ffffff">
        УКРАЇНА NEWS
      </text>

      <text x="540" y="185" text-anchor="middle"
        font-family="Arial, sans-serif" font-size="49"
        font-weight="bold" fill="#ffffff">
        ПОВІТРЯНА АТАКА
      </text>

      <text x="540" y="245" text-anchor="middle"
        font-family="Arial, sans-serif" font-size="30"
        fill="#d5e2ef">${safeDate}</text>

      <rect x="95" y="455" width="890" height="390" rx="32"
        fill="#06111f" fill-opacity=".82"
        stroke="#ffffff" stroke-opacity=".28" stroke-width="2"/>

      <text x="540" y="535" text-anchor="middle"
        font-family="Arial, sans-serif" font-size="31"
        font-weight="bold" letter-spacing="2" fill="#ffffff">
        ЗБИТО / ПОДАВЛЕНО
      </text>

      <text x="540" y="735" text-anchor="middle"
        font-family="Arial, sans-serif" font-size="190"
        font-weight="bold" fill="url(#gold)">
        ${count}
      </text>

      <rect x="155" y="890" width="770" height="9" rx="4"
        fill="url(#gold)"/>

      <rect x="75" y="945" width="930" height="170" rx="25"
        fill="#06111f" fill-opacity=".86"
        stroke="#ffffff" stroke-opacity=".2" stroke-width="2"/>

      <text x="540" y="1010" text-anchor="middle"
        font-family="Arial, sans-serif" font-size="25"
        fill="#c9d8e8">КАТЕГОРІЯ ЦІЛЕЙ</text>

      <text x="540" y="1075" text-anchor="middle"
        font-family="Arial, sans-serif" font-size="34"
        font-weight="bold" fill="#ffe17a">
        ${category}
      </text>

      <text x="540" y="1200" text-anchor="middle"
        font-family="Arial, sans-serif" font-size="26"
        fill="#ffffff">
        Джерело: Повітряні Сили ЗСУ
      </text>

      <text x="540" y="1250" text-anchor="middle"
        font-family="Arial, sans-serif" font-size="23"
        fill="#c3d0df">
        t.me/kpszsu
      </text>

      <text x="540" y="1310" text-anchor="middle"
        font-family="Arial, sans-serif" font-size="25"
        font-weight="bold" fill="#ffffff">
        СЛАВА УКРАЇНІ!
      </text>
    </svg>`;

    const image = await sharp(background)
      .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
      .png()
      .toBuffer();

    // Тестовый режим ничего не отправляет в Telegram и не меняет Redis.
    if (testMode) {
      return res.status(200).json({
        success: true,
        testMode: true,
        published: false,
        reason: "Test completed. Nothing was sent to Telegram.",
        reportId: report.id,
        date: today,
        headline: report.headline,
        imageBytes: image.length,
        source: report.url
      });
    }

    // Защита от повторной публикации за один день.
    const dailyKey = `daily-air-summary:published:${today}`;
    const lock = await redis(
      `/set/${encodeURIComponent(dailyKey)}/${encodeURIComponent(report.id)}?EX=172800&NX`
    );

    if (lock.result !== "OK") {
      return res.status(200).json({
        success: true,
        published: false,
        reason: "Daily publication already attempted"
      });
    }

    const caption =
      `🇺🇦 <b>Підсумки повітряної атаки</b>\n` +
      `📅 ${escapeHtml(date)}\n\n` +
      `⚡️ ${escapeHtml(report.headline)}\n\n` +
      `🔗 <a href="${report.url}">Офіційне джерело — Повітряні Сили ЗСУ</a>\n\n` +
      `Дотримуйтесь правил безпеки та сигналів повітряної тривоги.`;

    const form = new FormData();
    form.append("chat_id", channel);
    form.append("caption", caption);
    form.append("parse_mode", "HTML");
    form.append(
      "photo",
      new Blob([image], { type: "image/png" }),
      "air-summary.png"
    );

    const sent = await fetch(
      `https://api.telegram.org/bot${token}/sendPhoto`,
      {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(20000)
      }
    );

    const result = await sent.json();

    if (!sent.ok || !result.ok) {
      await redis(`/del/${encodeURIComponent(dailyKey)}`);
      throw new Error("Telegram image publication failed");
    }

    return res.status(200).json({
      success: true,
      published: true,
      reportId: report.id,
      date: today
    });

  } catch (error) {
    console.error("Daily air summary:", error.message);
    return res.status(500).json({
      success: false,
      error: "Daily summary failed"
    });
  }
}
