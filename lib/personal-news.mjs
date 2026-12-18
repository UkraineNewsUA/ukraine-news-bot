import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

const NS = "personal-news:v1:";
const SUBSCRIBERS = NS + "subscribers";
const EVENTS = NS + "events";
const PILOT_LIMIT = 30;
const ENDPOINT = "https://ukraine-news-bot.vercel.app/api/personal-bot";
const TOPICS = {
  "news": "📰 Головні новини України",
  "local": "🏙 Мій регіон",
  "politics": "🏛 Політика",
  "law": "⚖️ Закони та права",
  "useful": "💡 Корисно знати",
  "benefits": "🤝 Соціальна допомога",
  "world": "🌍 Світові новини",
  "front": "🪖 Ситуація на фронті",
  "alerts": "🚨 Повітряні тривоги",
  "defense": "🛡 Оборона та безпека",
  "support": "🌐 Підтримка України",
  "power": "⚡ Відключення світла",
  "weather": "🌤 Погода",
  "transport": "🚗 Дороги та транспорт",
  "health": "🏥 Здоров’я та медицина",
  "education": "🎓 Освіта та робота",
  "housing": "🏡 Нерухомість",
  "shopping": "🛒 Ціни та покупки",
  "ecology": "🌱 Екологія",
  "economy": "💵 Економіка та фінанси",
  "currency": "💱 Курс валют",
  "banking": "🏦 Банки та кредити",
  "business": "📈 Бізнес",
  "crypto": "🪙 Криптовалюти",
  "ai": "🤖 Штучний інтелект",
  "science": "🔭 Наукові відкриття",
  "space": "🚀 Космос",
  "technology": "💻 Технології та гаджети",
  "biotech": "🧬 Біотехнології",
  "history": "🦖 Історія та археологія",
  "nature": "🌊 Природа та океани",
  "sport": "⚽ Спорт",
  "cinema": "🎬 Кіно та серіали",
  "music": "🎵 Музика",
  "gaming": "🎮 Ігри та кіберспорт",
  "art": "🎨 Мистецтво та культура",
  "travel": "✈️ Подорожі",
  "food": "🍽 Їжа та рецепти",
  "summary": "📊 Підсумки дня — 11:11",
  "editorial": "🗞 Редакційні добірки"
};
const TOPIC_GROUPS = [
  {
    "title": "🇺🇦 Україна та суспільство",
    "keys": [
      "news",
      "local",
      "politics",
      "law",
      "useful",
      "benefits",
      "world"
    ]
  },
  {
    "title": "🛡 Безпека та оборона",
    "keys": [
      "front",
      "alerts",
      "defense",
      "support"
    ]
  },
  {
    "title": "🏠 Повсякденне життя",
    "keys": [
      "power",
      "weather",
      "transport",
      "health",
      "education",
      "housing",
      "shopping",
      "ecology"
    ]
  },
  {
    "title": "💰 Економіка та бізнес",
    "keys": [
      "economy",
      "currency",
      "banking",
      "business",
      "crypto"
    ]
  },
  {
    "title": "🔬 Наука та технології",
    "keys": [
      "ai",
      "science",
      "space",
      "technology",
      "biotech",
      "history",
      "nature"
    ]
  },
  {
    "title": "🎭 Культура та дозвілля",
    "keys": [
      "sport",
      "cinema",
      "music",
      "gaming",
      "art",
      "travel",
      "food"
    ]
  },
  {
    "title": "📊 Добірки",
    "keys": [
      "summary",
      "editorial"
    ]
  }
];
const REGIONS = { all:"Вся Україна", city:"Київ", region:"Київська область" };
const MAX_EVENT_AGE = 60 * 60 * 1000;
const own = (obj, key) => Object.hasOwn(obj, key);

export function webhookSecret(secret = process.env.CRON_SECRET) {
  return secret ? createHmac("sha256", secret).update("personal-news:telegram-webhook:v1").digest("hex") : "";
}
export function checkWebhookSecret(supplied, expected = webhookSecret()) {
  return typeof supplied === "string" && typeof expected === "string" && expected.length > 0 &&
    Buffer.byteLength(supplied) === Buffer.byteLength(expected) && timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}
function configured() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN);
}
export async function redis(command, timeout = 3500) {
  const response = await fetch(process.env.KV_REST_API_URL, {
    method:"POST", headers:{Authorization:"Bearer "+process.env.KV_REST_API_TOKEN,"Content-Type":"application/json"},
    body:JSON.stringify(command), signal:AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw Error("Personal storage unavailable");
  const result = await response.json();
  if (result.error) throw Error("Personal storage command failed");
  return result.result;
}
async function telegram(method, payload = {}, timeout = 3500) {
  const response = await fetch("https://api.telegram.org/bot"+process.env.TELEGRAM_BOT_TOKEN+"/"+method, {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(payload),
    signal:AbortSignal.timeout(timeout),
  });
  const body = await response.json();
  if (!response.ok || !body.ok) {
    const err = Error("Telegram personal request failed");
    err.code = body.error_code || response.status;
    throw err;
  }
  return body.result;
}
const profileKey = id => NS + "user:" + id;
const draftKey = id => NS + "draft:" + id;
function parse(value) { try { return typeof value === "string" ? JSON.parse(value) : value; } catch { return null; } }
export function defaultProfile() {
  return { topics:[], region:"all", enabled:false, since:0 };
}
function normalizeProfile(raw) {
  if (!raw || typeof raw !== "object") return defaultProfile();
  return {
    topics:Array.isArray(raw.topics) ? [...new Set(raw.topics.filter(t => own(TOPICS,t)))] : [],
    region:own(REGIONS,raw.region) ? raw.region : "all",
    enabled:raw.enabled === true,
    since:Number(raw.since) || 0,
  };
}
export function classifyNews(title = "", description = "") {
  const text = title + " " + description;
  const topics = ["news"];
  if (/(київ|києв|київщин|бориспіл|бровар|ірпін|буча|бучі|оболон|позняк|білоцерків|фастів)/iu.test(text)) topics.push("local");
  if (/(економік|бюджет|податк|інфляц|зарплат|пенсі|гривн|валют|долар|банків|бізнес|тариф|ціни|фінанс)/iu.test(text)) topics.push("economy");
  // Conservative headline tagging. Unmatched topics remain selectable but do not generate invented content.
  const patterns = {
    politics:/президент|верховн.*рад|уряд|міністр|вибор|парламент/iu,
    law:/закон|суд|правов|юридич|конституц/iu,
    benefits:/субсид|соціальн.*допомог|виплат|пільг/iu,
    world:/європейськ|євросоюз|нато|сша|британі|міжнародн/iu,
    front:/генштаб|фронт|бойов.*зіткнен|покровськ.*напрям/iu,
    defense:/оборон|збройн.*сил|ппо|військов/iu,
    support:/допомог.*україн|підтримк.*україн/iu,
    transport:/транспорт|метро|поїзд|дорог|автобус|залізниц/iu,
    health:/медицин|лікар|здоров|вакцин|лікуван/iu,
    education:/освіт|школ|університет|студент|вакансі|роботодав/iu,
    housing:/нерухом|житл|іпотек|оренд/iu,
    shopping:/продукт|магазин|супермаркет|цін.*товар/iu,
    ecology:/еколог|забруднен|довкілл|клімат/iu,
    banking:/банк|кредит|депозит/iu,
    business:/підприєм|бізнес|стартап/iu,
    crypto:/криптовалют|біткоїн|bitcoin/iu,
    ai:/штучн.*інтелект|нейромереж|chatgpt|openai/iu,
    science:/науков|вчен|дослідженн|відкритт/iu,
    space:/космос|астронавт|марс|орбіт|nasa/iu,
    technology:/технолог|гаджет|смартфон|комп'ютер/iu,
    biotech:/біотехнолог|генетик|днк/iu,
    history:/археолог|історичн.*знахідк/iu,
    nature:/океан|дик.*природ|тварин/iu,
    sport:/футбол|спорт|олімпіад|чемпіонат|теніс/iu,
    cinema:/кіно|фільм|серіал/iu,
    music:/музик|співак|концерт|альбом/iu,
    gaming:/відеоіг|кіберспорт|геймер/iu,
    art:/мистецтв|театр|музей|виставк/iu,
    travel:/туризм|подорож|авіарейс|відпочин/iu,
    food:/рецепт|кухн|страва|ресторан/iu,
    useful:/інструкц|як отримати|поради/iu,
  };
  for (const [key,pattern] of Object.entries(patterns)) if(pattern.test(text)) topics.push(key);
  return topics;
}
export function newsRegion(title = "") {
  const oblast = /київськ[а-яіїєґ]*\s+област|київщин|бориспіл|бровар|ірпін|буч[аі]|білоцерків|фастів/iu.test(title);
  const city = /(?:^|[^а-яіїєґ])(київ|києв[а-яіїєґ]*|оболон[а-яіїєґ]*|позняк[а-яіїєґ]*)(?:$|[^а-яіїєґ])/iu.test(title);
  return oblast && city ? "both" : oblast ? "region" : city ? "city" : null;
}
function safeHeadline(value) {
  const text=String(value || "").replace(/\s+/g," ").trim();
  // Do not amplify sensitive conflict, violent incident or real-time threat details.
  if(/ракет|шахед|бпла|дрон|вибух|удар|атак|тривог|обстріл|балістик|стрілян|вбив|теракт|загину|збро|боєп|ппо|фронт|окупант|військ|армі[яїює]|зс[ув]|небезпек|постраждал/iu.test(text)) return "";
  return text.slice(0,160);
}
export function channelLink(message) {
  const id = message?.message_id;
  if (!Number.isSafeInteger(id) || id < 1) return "";
  const username = message?.chat?.username;
  if (typeof username === "string" && /^[a-zA-Z0-9_]{5,32}$/.test(username)) return "https://t.me/"+username+"/"+id;
  const chatId = String(message?.chat?.id || "");
  if (/^-100\d+$/.test(chatId)) return "https://t.me/c/"+chatId.slice(4)+"/"+id;
  return "";
}
export function matches(profile, event) {
  if (!profile.enabled || !profile.topics.some(t => event.topics.includes(t)) || event.at < profile.since) return false;
  // Current regional coverage is Kyiv only. The region selector filters local material,
  // not nationwide news, and never claims a more precise locality than the source.
  const local = new Set(["local","weather"]);
  if (event.region && event.region !== "both" && profile.region !== "all" && profile.region !== event.region && !profile.topics.some(t => event.topics.includes(t) && !local.has(t))) return false;
  return true;
}
// Store only the actual Telegram post's public link and category, not its content.
export async function recordPersonalPost(message, topics, region = null, headline = "") {
  try {
    if (!configured()) return;
    const url = channelLink(message);
    const valid = [...new Set(topics.filter(t => own(TOPICS,t)))];
    if (!url || !valid.length) return;
    const at = Number.isFinite(message.date) ? message.date * 1000 : Date.now();
    const event = {id:String(message.message_id), url, topics:valid, at, region, headline:safeHeadline(headline)};
    await redis(["ZADD", EVENTS, String(at), JSON.stringify(event)], 2200);
    await redis(["EXPIRE", EVENTS, "172800"], 1500);
  } catch { console.warn("PERSONAL_EVENT_RECORD_SKIPPED"); }
}
function menu(profile, groupIndex = null) {
  const rows=[];
  if (groupIndex === null) {
    for (let i=0;i<TOPIC_GROUPS.length;i++) {
      const group=TOPIC_GROUPS[i];
      const count=group.keys.filter(k=>profile.topics.includes(k)).length;
      rows.push([{text:group.title+" ("+count+"/"+group.keys.length+")",callback_data:"group:"+i}]);
    }
    rows.push([{text:"📍 Регіон: "+REGIONS[profile.region],callback_data:"regions"}]);
    rows.push([{text:"💾 Зберегти ("+profile.topics.length+")",callback_data:"save"},{text:"⏸ Вимкнути",callback_data:"stop"}]);
  } else {
    const group=TOPIC_GROUPS[groupIndex];
    for (const key of group.keys) rows.push([{text:(profile.topics.includes(key)?"✅ ":"▫️ ")+TOPICS[key],callback_data:"topic:"+key+":"+(profile.topics.includes(key)?"0":"1")+":"+groupIndex}]);
    rows.push([{text:"⬅️ До категорій",callback_data:"back"}]);
  }
  return {inline_keyboard:rows};
}
function menuText(profile) {
  return [
    "🌐 Твій персональний простір",
    "Обери будь-яку кількість із 40 рубрик. Натисни «Зберегти». Бот надсилатиме посилання на відповідні публікації каналу, коли вони з’являються. Деякі теми поки не мають підключених джерел.",
    "📍 Локальні новини й погода наразі охоплюють Київ і область. Повітряні тривоги залишаються в основному каналі; для безпеки використовуй офіційні сповіщення.",
    profile.enabled ? "🔔 Сповіщення увімкнено." : "🔕 Сповіщення вимкнено.",
    "Команди: /settings — змінити рубрики, /stop — вимкнути, /delete — видалити налаштування. Зберігаємо ID чату, налаштування та тимчасову історію доставки для захисту від повторів.",
  ].join("\n\n");
}
async function readProfile(id) { return normalizeProfile(parse(await redis(["GET",profileKey(id)]))); }
async function writeProfile(id, p) { await redis(["SET",profileKey(id),JSON.stringify(p)]); }
async function readDraft(id) {
  const active=await readProfile(id);
  const raw=parse(await redis(["GET",draftKey(id)]));
  return raw ? {...normalizeProfile(raw),enabled:active.enabled,since:active.since} : active;
}
async function writeDraft(id,p) { await redis(["SET",draftKey(id),JSON.stringify(p),"EX","86400"]); }
async function sendMenu(id, profile, messageId = null, groupIndex = null) {
  const payload = {chat_id:id,text:menuText(profile),reply_markup:menu(profile,groupIndex)};
  if (messageId) {
    try { await telegram("editMessageText",{...payload,message_id:messageId}); return; }
    catch(e) { if (e.code === 400) return; throw e; }
  }
  await telegram("sendMessage",payload);
}
async function deactivate(id, remove = false) {
  await redis(["SREM",SUBSCRIBERS,id]);
  await redis(["DEL",draftKey(id)]);
  if (remove) await redis(["DEL",profileKey(id)]);
  else {
    const p = await readProfile(id);
    p.enabled = false;
    await writeProfile(id,p);
  }
}
export async function processUpdate(update) {
  const cb = update?.callback_query;
  const msg = cb?.message || update?.message;
  const chat = msg?.chat;
  if (chat?.type !== "private" || !Number.isSafeInteger(chat.id) || chat.id <= 0 || (cb && cb.from?.id !== chat.id)) return;
  const id=String(chat.id);
  if (cb) {
    const data = typeof cb.data === "string" ? cb.data : "";
    await telegram("answerCallbackQuery",{callback_query_id:cb.id}).catch(()=>{});
    const p=await readDraft(id);
    const topicMatch=data.match(/^topic:([a-z]+):([01]):([0-6])$/);
    if (topicMatch && own(TOPICS,topicMatch[1])) {
      const key=topicMatch[1];
      p.topics = p.topics.filter(t=>t!==key);
      if(topicMatch[2]==="1") p.topics.push(key);
      await writeDraft(id,p);
      await sendMenu(id,p,msg.message_id,Number(topicMatch[3]));
    } else if (/^group:[0-6]$/.test(data)) {
      await sendMenu(id,p,msg.message_id,Number(data.slice(6)));
    } else if (data==="regions") {
      await telegram("editMessageText",{chat_id:id,message_id:msg.message_id,text:"📍 Обери регіон для локальної інформації.",reply_markup:{inline_keyboard:Object.entries(REGIONS).map(([key,label])=>[{text:(p.region===key?"✅ ":"")+label,callback_data:"region:"+key}]).concat([[{text:"Назад",callback_data:"back"}]])}}).catch(e=>{if(e.code!==400) throw e;});
    } else if (data.startsWith("region:") && own(REGIONS,data.slice(7))) {
      p.region=data.slice(7);
      await writeDraft(id,p);
      await sendMenu(id,p,msg.message_id);
    } else if (data==="back") {
      await sendMenu(id,p,msg.message_id);
    } else if (data==="save") {
      if (!p.topics.length) {
        await telegram("sendMessage",{chat_id:id,text:"Спочатку обери хоча б одну рубрику."});
        return;
      }
      // Atomically enforce the pilot cap, update consent and join time.
      const script="if redis.call('SISMEMBER',KEYS[1],ARGV[1])==0 and redis.call('SCARD',KEYS[1])>=tonumber(ARGV[2]) then return 0 end redis.call('SET',KEYS[2],ARGV[3]); redis.call('SADD',KEYS[1],ARGV[1]); return 1";
      if (!p.enabled) p.since=Date.now();
      p.enabled=true;
      const ok=await redis(["EVAL",script,"2",SUBSCRIBERS,profileKey(id),id,String(PILOT_LIMIT),JSON.stringify(p)]);
      if(Number(ok)!==1) {
        await telegram("sendMessage",{chat_id:id,text:"Тестова група наразі заповнена. Спробуй трохи пізніше."});
        return;
      }
      await redis(["DEL",draftKey(id)]);
      await sendMenu(id,p,msg.message_id);
      await telegram("sendMessage",{chat_id:id,text:"✅ Готово! Відтепер надсилатиму нові публікації за твоїми рубриками."});
    } else if (data==="stop") {
      await deactivate(id);
      await sendMenu(id,await readProfile(id),msg.message_id);
    }
    return;
  }
  const command = String(msg.text || "").trim().split(/\s+/)[0].split("@")[0];
  if (command==="/start" || command==="/settings") await sendMenu(id,await readDraft(id));
  else if (command==="/stop") {
    await deactivate(id);
    await telegram("sendMessage",{chat_id:id,text:"🔕 Розсилку вимкнено. /settings — увімкнути знову."});
  } else if (command==="/delete") {
    await deactivate(id,true);
    await telegram("sendMessage",{chat_id:id,text:"Налаштування видалено. /start — почати знову."});
  }
}
const RELEASE="if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0";
async function withLock(name, fn) {
  const key=NS+name, token=randomUUID();
  if(await redis(["SET",key,token,"NX","EX","25"])!=="OK") return {status:"busy"};
  try { return await fn(); } finally { await redis(["EVAL",RELEASE,"1",key,token]).catch(()=>{}); }
}
export async function servicePersonalDelivery() {
  if(!configured()) return {status:"unconfigured"};
  return withLock("delivery-lock",async()=>{
    // Limit work per call so the existing channel publisher remains responsive.
    const ids=await redis(["SMEMBERS",SUBSCRIBERS]);
    if(!Array.isArray(ids)||!ids.length) return {status:"empty",sent:0};
    const events=(await redis(["ZRANGEBYSCORE",EVENTS,String(Date.now()-MAX_EVENT_AGE),"+inf"])).map(parse).filter(e=>e&&Array.isArray(e.topics)&&/^https:\/\/t\.me\//.test(e.url));
    if(!events.length) return {status:"no-events",sent:0};
    const cursor=Number(await redis(["GET",NS+"delivery-cursor"]))||0;
    const ordered=ids.slice(cursor%ids.length).concat(ids.slice(0,cursor%ids.length));
    const profileData=await redis(["MGET",...ordered.map(profileKey)]);
    const candidates=[];
    for(let i=0;i<ordered.length;i++){
      const id=ordered[i], p=normalizeProfile(parse(profileData[i]));
      for(const event of events){
        if(matches(p,event)) candidates.push({id,p,event,key:NS+"delivered:"+id+":"+event.id});
      }
    }
    if(!candidates.length) return {status:"no-matches",sent:0};
    const prior=await redis(["MGET",...candidates.map(c=>c.key)]);
    const batch=[], seen=new Set();
    for(let i=0;i<candidates.length && batch.length<15;i++){
      const c=candidates[i];
      if(prior[i] || seen.has(c.id)) continue;
      seen.add(c.id);
      batch.push(c);
    }
    const results=await Promise.allSettled(batch.map(async({id,p,event,key})=>{
      if(await redis(["SET",key,"1","NX","EX","172800"])!=="OK") return false;
      if(!(await readProfile(id)).enabled) return false;
      const chosen=event.topics.filter(t=>p.topics.includes(t));
      try{
        const text=[chosen.map(t=>TOPICS[t]).join(" · "),event.headline||"Нова публікація у каналі «Україна NEWS»."].join("\n\n");
        await telegram("sendMessage",{chat_id:id,text,reply_markup:{inline_keyboard:[[{text:"Читати в каналі",url:event.url}]]},link_preview_options:{is_disabled:true}});
        return true;
      }catch(e){
        if(e.code===403) await deactivate(id,true).catch(()=>{});
        else if(e.code===429) await redis(["DEL",key]).catch(()=>{});
        return false;
      }
    }));
    const sent=results.filter(r=>r.status==="fulfilled"&&r.value===true).length;
    await redis(["SET",NS+"delivery-cursor",String((cursor+Math.max(1,batch.length))%ids.length),"EX","86400"]);
    await redis(["ZREMRANGEBYSCORE",EVENTS,"-inf",String(Date.now()-MAX_EVENT_AGE)]);
    return {status:"ok",sent,attempts:batch.length};
  });
}
export async function publicPersonalInfo() {
  if(!configured()) return {status:"unconfigured"};
  const [username,status]=await redis(["MGET",NS+"bot-username",NS+"input-status"]);
  return {username:typeof username==="string"&&/^[a-zA-Z0-9_]{5,32}$/.test(username)?username:null,status:status||"waiting-for-cron"};
}
export async function servicePersonalInput() {
  if(!configured()) return {status:"unconfigured"};
  const result=await withLock("input-lock",async()=>{
    if(!(await redis(["GET",NS+"bot-username"]))){
      const me=await telegram("getMe");
      if(typeof me.username==="string"&&/^[a-zA-Z0-9_]{5,32}$/.test(me.username)) await redis(["SET",NS+"bot-username",me.username,"EX","86400"]);
    }
    const info=await telegram("getWebhookInfo");
    if(info.url && info.url!==ENDPOINT) return {status:"existing-webhook-preserved"};
    if(info.url===ENDPOINT) return {status:"webhook",pending:info.pending_update_count||0};
    // Only register our own callback if it is publicly accessible. Never disable another webhook.
    let reachable=false;
    try {
      const r=await fetch(ENDPOINT,{signal:AbortSignal.timeout(1800),redirect:"error"});
      reachable=r.ok && (await r.json()).service==="personal-news";
    }catch{}
    if(reachable && webhookSecret()){
      await telegram("setWebhook",{url:ENDPOINT,secret_token:webhookSecret(),allowed_updates:["message","callback_query"],max_connections:1});
      return {status:"webhook-installed"};
    }
    // Protected deployment fallback: use the existing news cron, not a public, unauthenticated endpoint.
    const offset=Number(await redis(["GET",NS+"update-offset"]))||0;
    const updates=await telegram("getUpdates",{offset,limit:5,timeout:0,allowed_updates:["message","callback_query"]});
    const start=Date.now();
    let processed=0;
    for(const update of updates){
      if(Date.now()-start>5000) break;
      if(!Number.isSafeInteger(update.update_id)) continue;
      await processUpdate(update);
      await redis(["SET",NS+"update-offset",String(update.update_id+1)]);
      processed++;
    }
    return {status:"polling",processed};
  });
  if(result.status!=="busy") await redis(["SET",NS+"input-status",result.status,"EX","3600"]).catch(()=>{});
  return result;
}
