import { createHash } from "node:crypto";

const SLOT = "editorial_candidate";
const MAX_AGE = 24 * 60 * 60 * 1000;
const CATEGORIES = new Set(["city_services", "transport", "culture", "digital_services", "public_events"]);
const EXTRA_DOMAINS = new Set(["kyiv.digital", "uz.gov.ua", "ukrposhta.ua", "diia.gov.ua", "kyivcity.gov.ua"]);
const RISKY_WORDS = /шахед|балістик|ракет|безпілот|обстріл|вибух|масован[а-яіїєґ]*\s+(?:удар|атак)|повітрян[а-яіїєґ]*\s+тривог|ппо|координат|військов[а-яіїєґ]*\s+позиці|бойов[а-яіїєґ]*\s+ді[яій]/iu;

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
}

export function kyivDay(now) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone:"Europe/Kyiv", year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", hourCycle:"h23" });
  const p = Object.fromEntries(f.formatToParts(new Date(now)).map(({type,value}) => [type,value]));
  return { day:`${p.year}-${p.month}-${p.day}`, hour:Number(p.hour) };
}

export function validateCandidate(candidate, now) {
  if (!candidate || candidate.enabled !== true || candidate.approved !== true) return null;
  const { day } = kyivDay(now);
  if (candidate.day !== day || typeof candidate.id !== "string" || !/^[a-zA-Z0-9_-]{8,80}$/.test(candidate.id)) return null;
  if (!CATEGORIES.has(candidate.category)) return null;
  if (typeof candidate.title !== "string" || typeof candidate.body !== "string") return null;
  const title = candidate.title.trim(), body = candidate.body.trim();
  if (title.length < 10 || title.length > 160 || body.length < 40 || body.length > 1400) return null;
  if (!/[іїєґа-я]/iu.test(title + body) || RISKY_WORDS.test(title + " " + body) || /https?:\/\/|t\.me\//i.test(title + " " + body)) return null;
  if (!Array.isArray(candidate.sources) || candidate.sources.length < 1 || candidate.sources.length > 3) return null;
  const sources = [];
  for (const source of candidate.sources) {
    if (typeof source !== "string" || source.length > 400) return null;
    let url;
    try { url = new URL(source); } catch { return null; }
    if (url.protocol !== "https:" || url.username || url.password || url.port || !(/(^|\.)gov\.ua$/i.test(url.hostname) || EXTRA_DOMAINS.has(url.hostname))) return null;
    sources.push(url.href);
  }
  if (typeof candidate.approvedAt !== "string") return null;
  const approvedAt = Date.parse(candidate.approvedAt);
  if (!Number.isFinite(approvedAt) || approvedAt > now || now - approvedAt > MAX_AGE) return null;
  const fingerprint = createHash("sha256").update((title + "\n" + body).toLowerCase().replace(/\s+/g," ")).digest("hex");
  return {id:candidate.id,day,title,body,sources:[...new Set(sources)],fingerprint};
}

export async function readEditorialCandidate(config, fetchFn = fetch) {
  if (!config || typeof config !== "string") return null;
  const data = JSON.parse(config);
  if (typeof data.id !== "string" || !/^ecfg_[a-zA-Z0-9]+$/.test(data.id) || typeof data.token !== "string" || data.token.length < 16 || /[\r\n]/.test(data.token)) throw new Error("Invalid editorial config");
  const response = await fetchFn(`https://edge-config.vercel.com/${data.id}/item/${SLOT}`, { method:"GET", headers:{ Authorization:`Bearer ${data.token}`, Accept:"application/json" }, redirect:"error", signal:AbortSignal.timeout(4000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Editorial config unavailable");
  return response.json();
}

const RESERVE = `
for i = 1, #KEYS do
  if redis.call('EXISTS', KEYS[i]) == 1 then return 0 end
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', 172800)
redis.call('SET', KEYS[2], ARGV[1], 'EX', 86400)
redis.call('SET', KEYS[3], ARGV[1], 'EX', 7776000)
redis.call('SET', KEYS[4], ARGV[1], 'EX', 7776000)
return 1`;

export async function publishEditorial({config, redis, sendTelegram, lastNews, urgentCount, now=Date.now(), readCandidate=readEditorialCandidate, logger=console}) {
  if (!config || urgentCount !== 0) return {status:"skipped"};
  const {day,hour}=kyivDay(now);
  // Do not compete with regular urgent news or an imminent normal-news slot.
  const gap=now-lastNews;
  if (hour < 10 || hour >= 20 || (lastNews && (gap < 8*60000 || (gap >= 20*60000 && gap < 25*60000)))) return {status:"skipped"};
  try {
    if (Number(await redis(["EXISTS",`ai:editorial:day:${day}`])) || Number(await redis(["EXISTS","ai:editorial:rolling"])) ) return {status:"daily-limit"};
    const raw=await readCandidate(config);
    const post=validateCandidate(raw,now);
    if (!post) return {status:"no-approved-candidate"};
    for (const source of post.sources) {
      if (Number(await redis(["EXISTS","published:"+encodeURIComponent(source)])) || Number(await redis(["EXISTS","queued:"+encodeURIComponent(source)]))) return {status:"source-duplicate"};
    }
    // Reserve before sending. If a network response is ambiguous, never retry that day.
    const keys=[`ai:editorial:day:${day}`,"ai:editorial:rolling",`ai:editorial:id:${post.id}`,`ai:editorial:content:${post.fingerprint}`];
    const reserved=await redis(["EVAL",RESERVE,"4",...keys,post.id]);
    if (Number(reserved)!==1) return {status:"already-reserved"};
    const message=[`<b>${escapeHtml(post.title)}</b>`,escapeHtml(post.body),post.sources.map((url,i)=>`<a href="${escapeHtml(url)}">Джерело ${i+1}</a>`).join(" · "),"УКРАЇНА 🇺🇦 NEWS"].join("\n\n");
    try { await sendTelegram(message); } catch {
      logger.warn("AI_EDITORIAL_SEND_UNCONFIRMED",post.id);
      return {status:"send-unconfirmed",id:post.id};
    }
    logger.info("AI_EDITORIAL_SENT",post.id);
    try { await redis(["SET",`ai:editorial:sent:${post.id}`,String(now),"EX","7776000"]); } catch { logger.warn("AI_EDITORIAL_RECEIPT_WRITE_FAILED",post.id); }
    return {status:"sent",id:post.id};
  } catch {
    // Never let editorial issues abort or change the ordinary news flow; do not log credentials.
    logger.warn("AI_EDITORIAL_SKIPPED_ERROR");
    return {status:"error"};
  }
}
