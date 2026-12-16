export default async function handler(req, res) {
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

  const feeds = [
    {
      name: "Укрінформ",
      url: "https://www.ukrinform.ua/rss/block-lastnews",
    },
    {
      name: "УНН",
      url: "https://unn.ua/rss/news_uk.xml",
    },
    {
      name: "Українська правда",
      url: "https://www.pravda.com.ua/rss/view_mainnews/",
    },
    {
      name: "Інтерфакс-Україна",
      url: "https://interfax.com.ua/news/last.rss",
    },
    {
      name: "РБК-Україна",
      url: "https://www.rbc.ua/static/rss/all.ukr.rss.xml",
    },
    {
      name: "Суспільне Новини",
      url: "https://suspilne.media/rss/ukrnet.rss",
    },
    {
      name: "Цензор.НЕТ",
      url: "https://assets.censor.net/rss/censor.net/rss_uk_news.xml",
    },
    {
      name: "BBC News Україна",
      url: "https://feeds.bbci.co.uk/ukrainian/rss.xml",
    },
    {
      name: "DW Українською",
      url: "https://rss.dw.com/rdf/rss-ukr-all",
    },
  ];

  function decode(value = "") {
    return value
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/gi, " ")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&#(\d+);/g, (_, n) => {
        const code = Number(n);
        return code <= 0x10ffff ? String.fromCodePoint(code) : "";
      })
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => {
        const code = parseInt(n, 16);
        return code <= 0x10ffff ? String.fromCodePoint(code) : "";
      });
  }

  function clean(value = "") {
    return decode(value)
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function escapeHtml(value = "") {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function makeSummary(value = "", maxLength = 600) {
    const text = clean(value)
      .replace(/https?:\/\/\S+/gi, "")
      .replace(/\s+/g, " ")
      .trim();

    if (!text) return "";

    if (text.length <= maxLength) {
      return text;
    }

    const shortened = text.slice(0, maxLength);
    const lastSpace = shortened.lastIndexOf(" ");

    return (
      shortened.slice(0, lastSpace > 0 ? lastSpace : maxLength).trim() +
      "…"
    );
  }

  function getTag(xml, tag) {
    const safeTag = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(
      `<${safeTag}\\b[^>]*>([\\s\\S]*?)<\\/${safeTag}>`,
      "i"
    );

    const match = xml.match(pattern);
    return match ? decode(match[1]).trim() : "";
  }

  function getAttribute(tag, name) {
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(
      `(?:^|\\s)${escapedName}\\s*=\\s*(["'])(.*?)\\1`,
      "i"
    );

    const match = tag.match(pattern);
    return match ? decode(match[2]).trim() : "";
  }

  function normalizeImageUrl(value) {
    if (!value) return "";

    let url = decode(value).trim();

    if (url.startsWith("//")) {
      url = "https:" + url;
    } else if (url.startsWith("http://")) {
      url = url.replace(/^http:\/\//i, "https://");
    }

    try {
      const parsed = new URL(url);
      return parsed.protocol === "https:" ? parsed.href : "";
    } catch {
      return "";
    }
  }

  function isImageUrl(url) {
    return /\.(jpe?g|png|webp|gif|avif)(?:[?#]|$)/i.test(url);
  }

  function getImage(item) {
    const candidates = [];

    for (const match of item.matchAll(/<enclosure\b[^>]*\/?>/gi)) {
      const tag = match[0];
      const type = getAttribute(tag, "type");
      const url = normalizeImageUrl(getAttribute(tag, "url"));

      if (
        url &&
        ((type && type.toLowerCase().startsWith("image/")) ||
          isImageUrl(url))
      ) {
        candidates.push(url);
      }
    }

    for (const match of item.matchAll(/<media:content\b[^>]*\/?>/gi)) {
      const tag = match[0];
      const type = getAttribute(tag, "type");
      const url = normalizeImageUrl(getAttribute(tag, "url"));

      if (url && (!type || type.toLowerCase().startsWith("image/"))) {
        candidates.push(url);
      }
    }

    for (const match of item.matchAll(/<media:thumbnail\b[^>]*\/?>/gi)) {
      const url = normalizeImageUrl(getAttribute(match[0], "url"));
      if (url) candidates.push(url);
    }

    const htmlFields = [
      getTag(item, "description"),
      getTag(item, "content:encoded"),
    ];

    for (const html of htmlFields) {
      for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
        const tag = match[0];

        const url =
          normalizeImageUrl(getAttribute(tag, "src")) ||
          normalizeImageUrl(getAttribute(tag, "data-src"));

        if (url) candidates.push(url);
      }
    }

    return [...new Set(candidates)][0] || "";
  }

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

  async function sendTelegram(message, imageUrl = "") {
    if (imageUrl) {
      try {
        const photoResponse = await fetch(
          `https://api.telegram.org/bot${token}/sendPhoto`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              chat_id: channel,
              photo: imageUrl,
              caption: message,
              parse_mode: "HTML",
            }),
          }
        );

        const photoResult = await photoResponse.json();

        if (photoResponse.ok && photoResult.ok) {
          return true;
        }
      } catch {
        // Если фото не загрузилось, отправляем текст.
      }
    }

    const response = await fetch(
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

    const result = await response.json();

    if (!response.ok || !result.ok) {
      throw new Error(result.description || "Telegram send failed");
    }

    return false;
  }

  try {
    const feedResults = await Promise.allSettled(
      feeds.map(async (feed) => {
        const response = await fetch(feed.url);

        if (!response.ok) {
          throw new Error(feed.name + " RSS error");
        }

        const xml = await response.text();

        const entries = [
          ...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi),
        ];

        return entries.map((entry) => {
          const item = entry[1];

          const description =
            getTag(item, "description") ||
            getTag(item, "content:encoded") ||
            getTag(item, "summary");

          return {
            source: feed.name,
            title: clean(getTag(item, "title")),
            description: clean(description),
            link: clean(getTag(item, "link")),
            date: getTag(item, "pubDate") || getTag(item, "dc:date"),
            image: getImage(item),
          };
        });
      })
    );

    const successfulFeeds = feedResults
      .filter((result) => result.status === "fulfilled")
      .flatMap((result) => result.value);

    const failedFeeds = feedResults.filter(
      (result) => result.status === "rejected"
    ).length;

    if (successfulFeeds.length === 0) {
      throw new Error("All RSS feeds failed");
    }

    const initialized = await redis(["GET", "news:initialized"]);

    if (!initialized) {
      if (failedFeeds > 0) {
        return res.status(503).json({
          success: false,
          initialized: false,
          message: "Some RSS feeds are unavailable. Retry later.",
          failedFeeds,
        });
      }

      const existingLinks = [
        ...new Set(
          successfulFeeds
            .filter(
              (item) =>
                item.link.startsWith("https://") && item.title
            )
            .map((item) => item.link)
        ),
      ];

      for (const link of existingLinks) {
        const key = "published:" + encodeURIComponent(link);

        await redis([
          "SET",
          key,
          "1",
          "EX",
          "2592000",
        ]);
      }

      await redis([
        "SET",
        "news:initialized",
        "1",
        "EX",
        "2592000",
      ]);

      return res.status(200).json({
        success: true,
        initialized: true,
        published: 0,
        savedAsAlreadySeen: existingLinks.length,
        message: "Initial setup complete. No old news was published.",
      });
    }

    const now = Date.now();
    const cutoff = now - 15 * 60 * 1000;

    const news = successfulFeeds
      .filter((item) => {
        const publishedAt = new Date(item.date).getTime();

        return (
          item.title &&
          item.link.startsWith("https://") &&
          Number.isFinite(publishedAt) &&
          publishedAt >= cutoff &&
          publishedAt <= now + 5 * 60 * 1000
        );
      })
      .sort(
        (a, b) =>
          new Date(a.date).getTime() -
          new Date(b.date).getTime()
      );

    let published = 0;
    let withPhotos = 0;
    let withoutPhotos = 0;
    let duplicates = 0;
    let errors = 0;

    for (const item of news) {
      const key = "published:" + encodeURIComponent(item.link);

      const exists = await redis(["EXISTS", key]);

      if (Number(exists) > 0) {
        duplicates++;
        continue;
      }

      const title = item.title.slice(0, 220);
      const summary = makeSummary(item.description, 600);

      const parts = [
        `<b>${escapeHtml(title)}</b>`,
        summary ? escapeHtml(summary) : "",
        "УКРАЇНА 🇺🇦 NEWS",
      ].filter(Boolean);

      const message = parts.join("\n\n");

      try {
        const photoSent = await sendTelegram(message, item.image);

        await redis([
          "SET",
          key,
          "1",
          "EX",
          "2592000",
        ]);

        published++;

        if (photoSent) {
          withPhotos++;
        } else {
          withoutPhotos++;
        }
      } catch {
        errors++;
      }
    }

    return res.status(200).json({
      success: true,
      checked: successfulFeeds.length,
      freshNews: news.length,
      published,
      withPhotos,
      withoutPhotos,
      duplicates,
      errors,
      failedFeeds,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message,
    });
  }
}
