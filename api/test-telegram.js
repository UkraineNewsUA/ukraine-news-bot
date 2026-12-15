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

  if (!token || !channel) {
    return res.status(500).json({ error: "Telegram settings missing" });
  }

  const response = await fetch(
    `https://api.telegram.org/bot${token}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: channel,
        text: "🇺🇦 УКРАЇНА NEWS\n\n✅ Тестове повідомлення. Telegram-бот успішно підключено!",
      }),
    }
  );

  const result = await response.json();

  return res.status(response.ok ? 200 : 500).json(result);
}
