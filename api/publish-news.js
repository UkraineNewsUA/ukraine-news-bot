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

  const personal = await import("../lib/personal-news.mjs").catch(() => null);
  const feeds = [
    { name: "Укрінформ", url: "https://www.ukrinform.ua/rss/block-lastnews" },
    { name: "УНН", url: "https://unn.ua/rss/news_uk.xml" },
    { name: "Українська правда", url: "https://www.pravda.com.ua/rss/view_mainnews/" },
    { name: "Інтерфакс-Україна", url: "https://interfax.com.ua/news/last.rss" },
    { name: "РБК-Україна", url: "https://www.rbc.ua/static/rss/all.ukr.rss.xml" },
    { name: "Суспільне Новини", url: "https://suspilne.media/rss/ukrnet.rss" },
    { name: "Цензор.НЕТ", url: "https://assets.censor.net/rss/censor.net/rss_uk_news.xml" },
    { name: "BBC News Україна", url: "https://feeds.bbci.co.uk/ukrainian/rss.xml" },
    { name: "DW Українською", url: "https://rss.dw.com/rdf/rss-ukr-all" },
  ];

  const NORMAL_QUEUE = "news:queue:normal";
  const URGENT_QUEUE = "news:queue:urgent";
  const LOCK_KEY = "news:publish:lock";
  const STORY_INDEX = "news:stories:recent";

  const NEWS_INTERVAL = 25 * 60 * 1000;
  const LAST_NEWS_KEY = "news:last_published";
  const NEWS_MAX_AGE = 60 * 60 * 1000;
  const STORY_MAX_AGE = 48 * 60 * 60 * 1000;

  const LOCK_TOKEN = `${Date.now()}-${Math.random()}`;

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

    if (!text || text.length <= maxLength) return text;

    const shortened = text.slice(0, maxLength);
    const lastSpace = shortened.lastIndexOf(" ");

    return shortened.slice(0, lastSpace > 0 ? lastSpace : maxLength).trim() + "…";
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

      if (url && ((type && type.toLowerCase().startsWith("image/")) || isImageUrl(url))) {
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

  function isUrgent(title) {
    return /повітрян[а-яіїєґ]*\s+тривог|балістик|ракетн[а-яіїєґ]*\s+загроз|ракет[а-яіїєґ]*|дрон[а-яіїєґ]*|шахед|вибух[а-яіїєґ]*|обстріл[а-яіїєґ]*|удар[а-яіїєґ]*|загинул[а-яіїєґ]*|постраждал[а-яіїєґ]*|терміново|аварійн[а-яіїєґ]*\s+відключенн/i.test(title);
  }

  // Нормализация текста для сравнения новостей.
  function getNewsWords(value = "") {
    const stopWords = new Set([
      "про", "для", "що", "як", "це", "та", "або", "але",
      "від", "до", "на", "у", "в", "з", "із", "за", "під",
      "the", "and", "for", "with", "from",
      "сьогодні", "вчора", "ранок", "ранковий",
      "повідомили", "заявили", "стало", "відомо",
      "служба", "україни", "місто", "район",
      "цей", "ця", "також", "після", "перед",
      "через", "який", "яка", "яке", "вони",
      "його", "її", "свої", "свою", "було",
      "буде", "може", "має", "мають", "уже"
    ]);

    return new Set(
      clean(value)
        .toLowerCase()
        .replace(/ґ/g, "г")
        .replace(/[^a-zа-яіїє0-9\s]/gi, " ")
        .split(/\s+/)
        .filter(word => word.length >= 3 && !stopWords.has(word))
    );
  }

  function compareWords(first, second) {
    if (!first.size || !second.size) return 0;

    let common = 0;

    for (const word of first) {
      if (second.has(word)) common++;
    }

    const smaller = Math.min(first.size, second.size);
    const larger = Math.max(first.size, second.size);

    const overlap = common / smaller;
    const similarity = common / larger;

    if (common >= 4 && overlap >= 0.55) return 1;
    if (common >= 3 && overlap >= 0.7 && similarity >= 0.35) return 1;

    return 0;
  }

  function isSameStory(first, second) {
    const firstTitle = getNewsWords(first.title);
    const secondTitle = getNewsWords(second.title);

    const firstText = getNewsWords(
      `${first.title} ${first.description || ""}`
    );

    const secondText = getNewsWords(
      `${second.title} ${second.description || ""}`
    );

    if (compareWords(firstTitle, secondTitle)) {
      return true;
    }

    return Boolean(compareWords(firstText, secondText));
  }

  async function sendTelegram(message, imageUrl = "", personalTopics = ["editorial"], region = null, headline = "") {
    if (imageUrl) {
      try {
        const photoResponse = await fetch(
          `https://api.telegram.org/bot${token}/sendPhoto`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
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
          if (personalTopics.length) await personal?.recordPersonalPost(photoResult.result, personalTopics, region, headline);
          return true;
        }
      } catch {
        // При ошибке фотографии пробуем отправить текст.
      }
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
      throw new Error(result.description || "Telegram send failed");
    }

    if (personalTopics.length) await personal?.recordPersonalPost(result.result, personalTopics, region, headline);
    return false;
  }

  async function releaseLock() {
    const script = `
      if redis.call("GET", KEYS[1]) == ARGV[1] then
        return redis.call("DEL", KEYS[1])
      end
      return 0
    `;

    await redis(["EVAL", script, "1", LOCK_KEY, LOCK_TOKEN]);
  }


  // Public civilian advisories only; never copy operational details or forecasts.
  const PUBLIC_WARNING_MAX_AGE = 15 * 60 * 1000;
  const PUBLIC_WARNING_LAST = "news:public_warning:last_source_time";
  const PUBLIC_WARNING_SENT = "news:public_warning:last_sent";
  const PUBLIC_WARNING_INTERVAL = 2 * 60 * 60 * 1000;
  const WARNING_SOURCES = [
    { username: "diukraine", name: "ГУР МО України" },
    { username: "kpszsu", name: "Повітряні Сили ЗС України" },
  ];

  function isPublicWarning(body) {
    const text = clean(body).toLowerCase();
    // Explicit forward-looking warning plus direct civilian safety instruction.
    // Skip corrections, reports quoting rumours, and disproven claims.
    if (/(фейк|спростув|спростов|дезінформац|неправдив|не підтвердж|не відповідає дійсності|безпідстав|чутк|поширю(?:ють|ється|ютьcя)|не існує загроз|немає загроз|не очікується|не\s+(?:готує|готують|планує|планують|може|можуть)|загроз[аи] немає|загроз[аи] відсутн|відсутня загроза|після масован|внаслідок масован)/iu.test(text)) return false;
    const massAttack = /масов[а-яіїєґ]+\s+(?:(?:повітрян|ракетн|комбінован)[а-яіїєґ]*\s+){0,2}(?:атак|удар|обстріл)[а-яіїєґ]*/iu;
    const riskPrefix = /(?:загроз[а-яіїєґ]*|ризик[а-яіїєґ]*|можлив[а-яіїєґ]*|ймовірн[а-яіїєґ]*|імовірн[а-яіїєґ]*)\s+(?:(?:нов|чергов|повторн)[а-яіїєґ]+\s+)?$/iu;
    const preparationPrefix = /(?:готує(?:ться)?|готують(?:ся)?|планує(?:ться)?|планують|підготовк[а-яіїєґ]*\s+до|може\s+(?:здійснити|завдати|вчинити)|можуть\s+(?:здійснити|завдати|вчинити))\s+(?:(?:нов|чергов|повторн)[а-яіїєґ]+\s+)?$/iu;
    const massRisk = [...text.matchAll(new RegExp(massAttack.source, "giu"))].some(match => {
      const prefix = text.slice(Math.max(0, match.index - 100), match.index);
      return riskPrefix.test(prefix) || preparationPrefix.test(prefix);
    });
    const safetyAppeal = /не\s+ігноруйте\s+(?:сигнали\s+)?повітрян[а-яіїєґ]+\s+тривог|(?:прямуйте|перейдіть|негайно\s+йдіть|спускайтеся)\s+(?:до|в|у)\s+(?:найближч[а-яіїєґ]+\s+)?укритт|закликаємо[^.!?;]{0,90}реагувати[^.!?;]{0,45}повітрян[а-яіїєґ]+\s+тривог/iu.test(text);
    // Near-future wording is a relevance signal only; it is never reprinted.
    const nearFuture = /(?:найближч|наступн)[а-яіїєґ]+\s+(?:\d{1,3}\s+)?(?:годин[а-яіїєґ]*|діб|дн[а-яіїєґ]*|доб[а-яіїєґ]*|час[а-яіїєґ]*)|(?:протягом|упродовж)\s+\d{1,3}\s+годин[а-яіїєґ]*/iu.test(text);
    return massRisk && safetyAppeal && nearFuture;
  }

  async function readPublicWarningSource(source, now) {
    const response = await fetch("https://t.me/s/" + source.username, {
      headers: { "User-Agent": "Mozilla/5.0", Accept: "text/html" },
      signal: AbortSignal.timeout(7000),
    });
    if (!response.ok) throw new Error("Official channel unavailable");
    const html = await response.text();
    const chunks = html.split('<div class="tgme_widget_message_wrap');
    if (chunks.length < 2) throw new Error("Official channel HTML unavailable");
    const results = [];
    for (const chunk of chunks.slice(1)) {
      if (/tgme_widget_message_forwarded_from|tgme_widget_message_reply|<blockquote\b/i.test(chunk)) continue;
      const post = chunk.match(/data-post="([a-zA-Z0-9_]+)\/(\d+)"/);
      const date = chunk.match(/<time[^>]*datetime="([^"]+)"/);
      const body = chunk.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
      if (!post || post[1].toLowerCase() !== source.username || !date || !body) continue;
      const timestamp = Date.parse(date[1]);
      if (!Number.isFinite(timestamp) || timestamp > now || now - timestamp > PUBLIC_WARNING_MAX_AGE) continue;
      if (!isPublicWarning(body[1])) continue;
      results.push({
        name: source.name,
        timestamp,
        link: "https://t.me/" + source.username + "/" + post[2],
      });
    }
    return results;
  }

  async function readPublicWarnings() {
    const now = Date.now();
    const results = await Promise.allSettled(WARNING_SOURCES.map(source => readPublicWarningSource(source, now)));
    const candidates = results.filter(r => r.status === "fulfilled").flatMap(r => r.value)
      .sort((a, b) => b.timestamp - a.timestamp);
    return {
      candidates,
      sourcesAvailable: results.filter(r => r.status === "fulfilled").length,
    };
  }

  async function publishPublicWarning(candidates) {
    const lastSent = Number((await redis(["GET", PUBLIC_WARNING_SENT])) || 0);
    if (Date.now() - lastSent < PUBLIC_WARNING_INTERVAL) return false;
    const lastTimestamp = Number((await redis(["GET", PUBLIC_WARNING_LAST])) || 0);
    for (const candidate of candidates) {
      if (candidate.timestamp <= lastTimestamp || Date.now() - candidate.timestamp > PUBLIC_WARNING_MAX_AGE) continue;
      const key = "published:" + encodeURIComponent(candidate.link);
      if (Number(await redis(["EXISTS", key])) > 0) continue;
      // Deliberately fixed, cautious Ukrainian wording; never relay raw message text.
      const message = [
        "❗️ <b>ЕКСТРЕНА НОВИНА</b>",
        "В офіційному повідомленні " + escapeHtml(candidate.name) + " йдеться про загрозу масованої повітряної атаки.",
        "Стежте за офіційними повідомленнями. За сигналу повітряної тривоги негайно прямуйте в укриття.",
        "Це застереження, а не підтвердження початку атаки.",
        '<a href="' + escapeHtml(candidate.link) + '">Офіційне джерело</a>',
        "УКРАЇНА 🇺🇦 NEWS",
      ].join("\n\n");
      await sendTelegram(message, "", []);
      await redis(["SET", PUBLIC_WARNING_SENT, String(Date.now()), "EX", "2592000"]);
      await redis(["SET", key, "1", "EX", "2592000"]);
      await redis(["SET", PUBLIC_WARNING_LAST, String(candidate.timestamp), "EX", "2592000"]);
      return true;
    }
    return false;
  }

  let lockAcquired = false;

  try {
    // Authenticated diagnostics; never publishes or changes state.
    if (req.query?.testWarnings === "1") {
      const { candidates, sourcesAvailable } = await readPublicWarnings();
      return res.status(200).json({ success: true, test: true, sourcesAvailable, sourcesConfigured: WARNING_SOURCES.length, qualifyingWarnings: candidates.length, published: false });
    }
    // Personal settings and delivery are bounded, independent of channel publication.
    // Do not run on diagnostics or preview deployments. No user receives messages without opt-in.
    if (personal && process.env.VERCEL_ENV === "production") {
      await Promise.allSettled([personal.servicePersonalInput(), personal.servicePersonalDelivery()]);
    }
    const lockResult = await redis([
      "SET",
      LOCK_KEY,
      LOCK_TOKEN,
      "NX",
      "EX",
      "110",
    ]);

    if (lockResult !== "OK") {
      return res.status(200).json({
        success: true,
        message: "Another news check is already running.",
      });
    }

    lockAcquired = true;

    const initialized = await redis(["GET", "news:initialized"]);

    // An official public warning is exempt from the ordinary news cooldown.
    // An unavailable public channel must not stop the regular RSS pipeline.
    if (initialized) {
      const { candidates, sourcesAvailable } = await readPublicWarnings();
      if (candidates.length && await publishPublicWarning(candidates)) {
        return res.status(200).json({
          success: true, published: 1, urgent: true, publicWarning: true,
          officialSourcesAvailable: sourcesAvailable,
        });
      }
    }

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
            .filter((item) => item.link.startsWith("https://") && item.title)
            .map((item) => item.link)
        ),
      ];

      for (const link of existingLinks) {
        await redis([
          "SET",
          "published:" + encodeURIComponent(link),
          "1",
          "EX",
          "2592000",
        ]);
      }

      await redis(["SET", "news:initialized", "1", "EX", "2592000"]);

      return res.status(200).json({
        success: true,
        initialized: true,
        published: 0,
        savedAsAlreadySeen: existingLinks.length,
        message: "Initial setup complete. No old news was published.",
      });
    }

    const now = Date.now();
    const cutoff = now - NEWS_MAX_AGE;
    const storyCutoff = now - STORY_MAX_AGE;

    // Загружаем истории, уже добавленные в очередь или опубликованные.
    await redis([
      "ZREMRANGEBYSCORE",
      STORY_INDEX,
      "-inf",
      String(storyCutoff),
    ]);

    const storedStories = await redis([
      "ZRANGE",
      STORY_INDEX,
      "0",
      "-1",
    ]);

    const recentStories = [];

    if (Array.isArray(storedStories)) {
      for (const stored of storedStories) {
        try {
          recentStories.push(JSON.parse(stored));
        } catch {
          // Пропускаем повреждённую запись.
        }
      }
    }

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
          new Date(a.date).getTime() - new Date(b.date).getTime()
      );

    let addedToQueue = 0;
    let duplicates = 0;
    let storyDuplicates = 0;

    for (const item of news) {
      const encodedLink = encodeURIComponent(item.link);
      const publishedKey = "published:" + encodedLink;
      const queuedKey = "queued:" + encodedLink;

      const alreadyPublished = await redis(["EXISTS", publishedKey]);
      const alreadyQueued = await redis(["EXISTS", queuedKey]);

      if (Number(alreadyPublished) > 0 || Number(alreadyQueued) > 0) {
        duplicates++;
        continue;
      }

      // Проверяем, не является ли новость повтором уже известной истории.
      const sameStory = recentStories.some(
        (previous) => isSameStory(item, previous)
      );

      if (sameStory) {
        storyDuplicates++;
        continue;
      }

      const publishedAt = new Date(item.date).getTime();

      const queueItem = JSON.stringify({
        ...item,
        queuedAt: now,
      });

      const queueName = isUrgent(item.title)
        ? URGENT_QUEUE
        : NORMAL_QUEUE;

      await redis(["ZADD", queueName, String(publishedAt), queueItem]);
      await redis(["SET", queuedKey, "1", "EX", "2592000"]);

      // Запоминаем историю на 48 часов.
      const storyRecord = {
        title: item.title,
        description: item.description || "",
        source: item.source,
        date: item.date,
      };

      await redis([
        "ZADD",
        STORY_INDEX,
        String(now),
        JSON.stringify(storyRecord),
      ]);

      recentStories.push(storyRecord);

      addedToQueue++;
    }

    await redis(["EXPIRE", STORY_INDEX, "172800"]);

    const urgentItems = await redis(["ZRANGE", URGENT_QUEUE, "0", "0"]);
    const normalItems = await redis(["ZRANGE", NORMAL_QUEUE, "0", "0"]);

    let selectedQueue = null;
    let selectedItem = null;
    let urgent = false;

    // The 5-minute collection schedule stays unchanged; both news queues
    // share one publication cooldown. Urgent news still has priority.
    const lastNews = Math.max(
      Number((await redis(["GET", LAST_NEWS_KEY])) || 0),
      Number((await redis(["GET", "news:last_normal_published"])) || 0)
    );
    if (Date.now() - lastNews >= NEWS_INTERVAL) {
      if (Array.isArray(urgentItems) && urgentItems.length > 0) {
        selectedQueue = URGENT_QUEUE;
        selectedItem = urgentItems[0];
        urgent = true;
      } else if (Array.isArray(normalItems) && normalItems.length > 0) {
        selectedQueue = NORMAL_QUEUE;
        selectedItem = normalItems[0];
      }
    }

    if (!selectedItem) {
      const normalCount = await redis(["ZCARD", NORMAL_QUEUE]);
      const urgentCount = await redis(["ZCARD", URGENT_QUEUE]);

      let editorial = { status: "unavailable" };
      try {
        const { publishEditorial } = await import("../lib/editorial-publisher.mjs");
        editorial = await publishEditorial({
          config: process.env.AI_EDITORIAL_CONFIG,
          redis,
          sendTelegram,
          lastNews,
          urgentCount: Number(urgentCount),
        });
      } catch {
        // Optional editorial support must never break normal news handling.
        console.warn("AI_EDITORIAL_MODULE_UNAVAILABLE");
      }

      return res.status(200).json({
        success: true,
        checked: successfulFeeds.length,
        freshNews: news.length,
        addedToQueue,
        published: 0,
        editorial,
        normalQueue: Number(normalCount),
        urgentQueue: Number(urgentCount),
        duplicates,
        storyDuplicates,
        failedFeeds,
        message: "No news is due for publication.",
      });
    }

    const item = JSON.parse(selectedItem);
    const title = item.title.slice(0, 220);
    const summary = makeSummary(item.description, 600);

    const message = [
      `<b>${escapeHtml(title)}</b>`,
      summary ? escapeHtml(summary) : "",
      "УКРАЇНА 🇺🇦 NEWS",
    ]
      .filter(Boolean)
      .join("\n\n");

    const photoSent = await sendTelegram(message, item.image, personal?.classifyNews(item.title, item.description) || [], personal?.newsRegion(item.title) || null, item.title);

    // Record the successful send for both normal and urgent articles.
    await redis(["SET", LAST_NEWS_KEY, String(Date.now()), "EX", "2592000"]);

    await redis([
      "SET",
      "published:" + encodeURIComponent(item.link),
      "1",
      "EX",
      "2592000",
    ]);

    await redis([
      "DEL",
      "queued:" + encodeURIComponent(item.link),
    ]);

    await redis(["ZREM", selectedQueue, selectedItem]);

    if (!urgent) {
      await redis([
        "SET",
        "news:last_normal_published",
        String(Date.now()),
        "EX",
        "2592000",
      ]);
    }

    const normalCount = await redis(["ZCARD", NORMAL_QUEUE]);
    const urgentCount = await redis(["ZCARD", URGENT_QUEUE]);

    return res.status(200).json({
      success: true,
      checked: successfulFeeds.length,
      freshNews: news.length,
      addedToQueue,
      published: 1,
      urgent,
      withPhoto: photoSent,
      normalQueue: Number(normalCount),
      urgentQueue: Number(urgentCount),
      duplicates,
      storyDuplicates,
      failedFeeds,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message,
    });
  } finally {
    if (lockAcquired) {
      try {
        await releaseLock();
      } catch {
        // Истечение срока блокировки защитит от зависшего lock.
      }
    }
  }
}

