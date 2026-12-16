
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

      // Берём только официальные сводки, опубликованные сегодня по Киеву.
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

    const svg = `
    <svg width="1080" height="1350" viewBox="0 0 1080 1350"
      xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#07152b"/>
          <stop offset="100%" stop-color="#142b49"/>
        </linearGradient>
        <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#ffd447"/>
          <stop offset="100%" stop-color="#ff9f43"/>
        </linearGradient>
      </defs>

      <rect width="1080" height="1350" fill="url(#bg)"/>
      <circle cx="850" cy="420" r="310" fill="#24466b" opacity=".22"/>
      <circle cx="160" cy="900" r="300" fill="#24466b" opacity=".16"/>

      <text x="540" y="105" text-anchor="middle"
        font-family="Arial" font-size="34" font-weight="bold"
        fill="#ffffff">УКРАЇНА NEWS</text>

      <text x="540" y="190" text-anchor="middle"
        font-family="Arial" font-size="45" font-weight="bold"
        fill="#ffffff">ПІДСУМКИ ПОВІТРЯНОЇ АТАКИ</text>

      <text x="540" y="250" text-anchor="middle"
        font-family="Arial" font-size="32" fill="#b9cce0">${escapeHtml(date)}</text>

      <g transform="translate(540 440)" fill="#d9e5f2" opacity=".92">
        <path d="M0,-150 L28,-25 L190,55 L190,82 L28,42
          L15,145 L65,185 L60,205 L0,180
          L-60,205 L-65,185 L-15,145 L-28,42
          L-190,82 L-190,55 L-28,-25 Z"/>
        <path d="M0,-150 L0,180" stroke="#7f9bb8" stroke-width="5"/>
      </g>

      <text x="540" y="690" text-anchor="middle"
        font-family="Arial" font-size="30" fill="#b9cce0">
        ЗБИТО / ПОДАВЛЕНО
      </text>

      <text x="540" y="890" text-anchor="middle"
        font-family="Arial" font-size="190" font-weight="bold"
        fill="#ffffff">${escapeHtml(report.count)}</text>

      <rect x="110" y="950" width="860" height="8" rx="4"
        fill="url(#accent)"/>

      <text x="540" y="1040" text-anchor="middle"
        font-family="Arial" font-size="38" font-weight="bold"
        fill="#ffd447">${escapeHtml(report.category.toUpperCase())}</text>

      <text x="540" y="1160" text-anchor="middle"
        font-family="Arial" font-size="28" fill="#d9e5f2">
        За офіційним повідомленням Повітряних Сил ЗСУ
      </text>

      <text x="540" y="1220" text-anchor="middle"
        font-family="Arial" font-size="25" fill="#9fb5cc">
        Джерело: t.me/kpszsu
      </text>

      <text x="540" y="1290" text-anchor="middle"
        font-family="Arial" font-size="25" fill="#ffffff">
        Слава Україні!
      </text>
    </svg>`;

    const image = await sharp(Buffer.from(svg)).png().toBuffer();

    // Тестовый режим: проверяем данные и изображение,
    // но не отправляем ничего в Telegram и не меняем Redis.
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

    // Один запуск публикации в сутки по Киеву.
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
      // Разрешаем повторную попытку, если Telegram отклонил публикацию.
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
