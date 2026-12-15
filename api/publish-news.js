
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
  ];

  function clean(value = "") {
    return value
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/<[^>]*>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .trim();
  }

  function getTag(xml, tag) {
    const pattern = new RegExp(
      `<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`,
      "i"
    );
    const match = xml.match(pattern);
    return match ? clean(match[1]) : "";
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

  async function sendTelegram(text) {
    const response = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: channel,
          text,
          disable_web_page_preview: true,
        }),
      }
    );

    const result = await response.json();

    if (!response.ok || !result.ok) {
      throw new Error("Telegram send failed");
    }
  }

  try {
    const results = await Promise.all(
      feeds.map(async (feed) => {
        const response = await fetch(feed.url);

        if (!response.ok) {
          throw new Error(`RSS error: ${feed.name}`);
        }

        const xml = await response.text();
        const items = [...xml.matchAll(
          /<item\b[^>]*>([\s\S]*?)<\/item>/gi
        )];

        return items.slice(0, 20).map((match) => ({
          source: feed.name,
          title: getTag(match[1], "title"),
          link: getTag(match[1], "link"),
          date: getTag(match[1], "pubDate"),
        }));
      })
    );

    const cutoff = Date.now() - 45 * 60 * 1000;

    const news = results
      .flat()
      .filter((item) => {
        const date = new Date(item.date).getTime();
        return item.title &&
          item.link &&
          Number.isFinite(date) &&
          date >= cutoff &&
          date <= Date.now() + 5 * 60 * 1000;
      })
      .sort((a, b) => new Date(a.date) - new Date(b.date))
      .slice(0, 3);

    let published = 0;

    for (const item of news) {
      const key = "published:" + encodeURIComponent(item.link);

      const exists = await redis(["EXISTS", key]);

      if (exists) continue;

      const message =
        `🇺🇦 ${item.title}\n\n` +
        `📰 Джерело: ${item.source}\n` +
        `🔗 ${item.link}`;

      await sendTelegram(message);

      await redis(["SET", key, "1", "EX", "2592000"]);

      published++;
    }

    return res.status(200).json({
      success: true,
      checked: results.flat().length,
      published,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message,
    });
  }
}
