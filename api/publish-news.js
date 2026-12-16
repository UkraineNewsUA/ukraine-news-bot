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
  ];

  function decode(value = "") {
    return value
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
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

  function getTag(xml, tag) {
    const safeTag = tag.replace(":", "\\:");
    const pattern = new RegExp(
      `<${safeTag}\\b[^>]*>([\\s\\S]*?)<\\/${safeTag}>`,
      "i"
    );

    const match = xml.match(pattern);
    return match ? decode(match[1]).trim() : "";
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

  async function sendTelegram(message) {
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

          return {
            source: feed.name,
            title: clean(getTag(item, "title")),
            link: clean(getTag(item, "link")),
            date:
              getTag(item, "pubDate") ||
              getTag(item, "dc:date"),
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

    // ПЕРВЫЙ ЗАПУСК:
    // Запоминаем старые новости, но ничего не публикуем.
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
                item.link.startsWith("https://") &&
                item.title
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

    // ПОСЛЕ ПЕРВОГО ЗАПУСКА:
    // Берём новости только за последние 15 минут.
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
    let duplicates = 0;
    let errors = 0;

    for (const item of news) {
      const key = "published:" + encodeURIComponent(item.link);

      const exists = await redis(["EXISTS", key]);

      if (Number(exists) > 0) {
        duplicates++;
        continue;
      }

      const safeTitle = item.title
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .slice(0, 900);

      const safeLink = item.link
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;");

      const message =
        `🇺🇦 <b>${safeTitle}</b>\n\n` +
        `📰 ${item.source}\n` +
        `🔗 <a href="${safeLink}">Читати новину</a>`;

      try {
        await sendTelegram(message);

        await redis([
          "SET",
          key,
          "1",
          "EX",
          "2592000",
        ]);

        published++;
      } catch (error) {
        errors++;
      }
    }

    return res.status(200).json({
      success: true,
      checked: successfulFeeds.length,
      freshNews: news.length,
      published,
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
