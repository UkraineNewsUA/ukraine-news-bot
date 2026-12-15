
export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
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

  try {
    const results = await Promise.all(
      feeds.map(async (feed) => {
        const response = await fetch(feed.url);

        if (!response.ok) {
          throw new Error(`Не вдалося отримати RSS: ${feed.name}`);
        }

        const xml = await response.text();
        const items = [...xml.matchAll(
          /<item\b[^>]*>([\s\S]*?)<\/item>/gi
        )];

        return items.slice(0, 10).map((match) => ({
          source: feed.name,
          title: getTag(match[1], "title"),
          link: getTag(match[1], "link"),
          description: getTag(match[1], "description"),
          date: getTag(match[1], "pubDate"),
        }));
      })
    );

    const news = results
      .flat()
      .filter((item) => item.title && item.link)
      .sort((a, b) => new Date(b.date) - new Date(a.date))
      .slice(0, 10);

    return res.status(200).json({
      success: true,
      count: news.length,
      news,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message,
    });
  }
}
