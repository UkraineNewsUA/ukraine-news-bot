// Morning forecast for Ukraine NEWS. MET Norway, CC BY 4.0; adapted to Ukrainian.
// Source: https://docs.api.met.no/doc/locationforecast/datamodel.html
const ZONE = "Europe/Kyiv";
const LOCATION = { name: "Київ", lat: 50.4503, lon: 30.5245 };
const localParts = new Intl.DateTimeFormat("en-CA", {
  timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23"
});
const kyiv = d => {
  const p = Object.fromEntries(localParts.formatToParts(d).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
};
const nextDate = day => {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};
const dateLabel = day => new Intl.DateTimeFormat("uk-UA", {
  timeZone: ZONE, weekday: "long", day: "numeric", month: "long"
}).format(new Date(day + "T12:00:00Z"));
const temperature = n => {
  const value = Math.round(n);
  return `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value)}°C`;
};
function weather(code) {
  const key = String(code || "").replace(/_(day|night|polartwilight)$/, "");
  if (key.includes("thunder")) return "гроза";
  if (key.includes("sleet")) return "мокрий сніг";
  if (key.includes("snow")) return "сніг";
  if (key.includes("rain")) return "дощ";
  return ({ clearsky: "ясно", fair: "переважно ясно", partlycloudy: "мінлива хмарність", cloudy: "хмарно", fog: "туман" })[key] || "умови уточнюються";
}
function forecastAt(series, day, hour) {
  const entry = series.find(x => {
    const p = kyiv(new Date(x.time));
    return p.day === day && p.hour === hour && p.minute === 0;
  });
  const details = entry?.data?.instant?.details;
  if (!Number.isFinite(details?.air_temperature)) throw Error("Forecast hour unavailable");
  const period = entry.data.next_1_hours || entry.data.next_6_hours;
  return { temperature: details.air_temperature, conditions: weather(period?.summary?.symbol_code) };
}
function formatMessage(day, k) {
  return [
    "🌤 <b>Погода в Києві</b>",
    `📅 ${dateLabel(day)}`,
    "",
    `🌅 08:00 — ${temperature(k.morning.temperature)}, ${k.morning.conditions}`,
    `☀️ 14:00 — ${temperature(k.day.temperature)}, ${k.day.conditions}`,
    `🌙 20:00 — ${temperature(k.evening.temperature)}, ${k.evening.conditions}`,
    "",
    'Джерело: <a href="https://api.met.no/">MET Norway</a> · <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a> (адаптовано).'
  ].join("\n");
}
export default async function handler(req,res) {
  const personal = await import("../lib/personal-news.mjs").catch(() => null);
  if(req.method !== "GET") return res.status(405).json({success:false,error:"Method not allowed"});
  const secret=process.env.CRON_SECRET;
  if(!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({success:false,error:"Unauthorized"});
  const testMode=req.query?.test === "1";
  const token=process.env.TELEGRAM_BOT_TOKEN;
  const channel=process.env.TELEGRAM_CHANNEL_ID;
  const redisUrl=process.env.KV_REST_API_URL?.replace(/\/$/,"");
  const redisToken=process.env.KV_REST_API_TOKEN;
  if(!token || !channel || !redisUrl || !redisToken) return res.status(500).json({success:false,error:"Missing settings"});
  const redis=async (...command)=>{
    const response=await fetch(redisUrl,{method:"POST",headers:{Authorization:`Bearer ${redisToken}`,"Content-Type":"application/json"},body:JSON.stringify(command),signal:AbortSignal.timeout(7000)});
    if(!response.ok) throw Error("Cache request failed");
    const result=await response.json();
    if(result.error) throw Error("Cache operation failed");
    return result.result;
  };
  try {
    const now=kyiv(new Date());
    // Preview after the morning forecasts tomorrow, not hours already elapsed.
    const day=testMode && now.hour>=8 ? nextDate(now.day) : now.day;
    const publishKey=`morning-weather:published:${day}`;
    if(!testMode && await redis("GET",publishKey)) return res.status(200).json({success:true,published:false,reason:"Already published",date:day});
    const getForecast=async (location)=>{
      const url=`https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${location.lat.toFixed(4)}&lon=${location.lon.toFixed(4)}`;
      const cacheKey=`morning-weather:met:v1:${location.lat.toFixed(4)}:${location.lon.toFixed(4)}`;
      let series;
      const cached=await redis("GET",cacheKey);
      if(cached) {
        try {series=JSON.parse(cached);} catch {}
      }
      if(!Array.isArray(series)){
        const response=await fetch(url,{headers:{"User-Agent":"UkraineNewsUA-Weather/1.0 https://github.com/UkraineNewsUA/ukraine-news-bot","Accept":"application/json","Accept-Encoding":"gzip, deflate"},signal:AbortSignal.timeout(12000)});
        if(!response.ok) throw Error(`MET Norway HTTP ${response.status}`);
        if(response.status===203) console.warn("MET Norway: API version deprecated");
        const data=await response.json();
        series=data?.properties?.timeseries;
        if(!Array.isArray(series)||!series.length) throw Error("Invalid forecast data");
        const expires=Date.parse(response.headers.get("expires")||"");
        const maxAge=response.headers.get("cache-control")?.match(/(?:^|,)\s*max-age=(\d+)/i);
        const ttl=Number.isFinite(expires) ? Math.max(60,Math.ceil((expires-Date.now())/1000)) : maxAge ? Math.max(60,Number(maxAge[1])) : 1800;
        await redis("SET",cacheKey,JSON.stringify(series),"EX",String(ttl));
      }
      return { morning: forecastAt(series,day,8), day: forecastAt(series,day,14), evening: forecastAt(series,day,20) };
    };
    let forecast;
    try {
      forecast = await getForecast(LOCATION);
    } catch (error) {
      console.warn("Forecast unavailable for Kyiv:", error.message);
      return res.status(200).json({success:true,published:false,testMode,date:day,reason:"Incomplete forecast; publication skipped"});
    }
    const message=formatMessage(day,forecast);
    if(testMode) return res.status(200).json({success:true,published:false,testMode:true,date:day,message});
    const locked=await redis("SET",publishKey,"attempted","NX","EX","172800");
    if(locked!=="OK")return res.status(200).json({success:true,published:false,reason:"Already attempted",date:day});
    const response=await fetch(`https://api.telegram.org/bot${token}/sendMessage`,{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({chat_id:channel,text:message,parse_mode:"HTML",link_preview_options:{is_disabled:true}}),
      signal:AbortSignal.timeout(15000)
    });
    const result=await response.json();
    if(!response.ok || !result.ok){await redis("DEL",publishKey);throw Error("Telegram publication rejected")}
    await personal?.recordPersonalPost(result.result, ["weather"], "city");
    return res.status(200).json({success:true,published:true,date:day,messageId:result.result?.message_id??null});
  } catch(error) {
    console.error("Morning weather:",error.message);
    return res.status(500).json({success:false,published:false,error:"Morning weather failed"});
  }
}

