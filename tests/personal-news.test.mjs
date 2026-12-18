import test from "node:test";
import assert from "node:assert/strict";
import { defaultProfile, classifyNews, newsRegion, channelLink, matches, webhookSecret, checkWebhookSecret, processUpdate, recordPersonalPost, servicePersonalDelivery } from "../lib/personal-news.mjs";

test("classifies topics and regions without claiming extra geography",()=>{
  assert.deepEqual(classifyNews("В Києві новий бюджет"),["news","kyiv","economy"]);
  assert.deepEqual(classifyNews("Погода на завтра"),["news"]);
  assert.equal(newsRegion("У Київській області новини"),"region");
  assert.equal(newsRegion("Новини Києва"),"city");
  assert.equal(newsRegion("Погода на завтра"),null);
});
test("requires opt-in, topic match, new event and appropriate region",()=>{
  const now=Date.now();
  const event={topics:["kyiv"],region:"city",at:now};
  assert.equal(matches(defaultProfile(),event),false);
  assert.equal(matches({enabled:true,topics:["kyiv"],region:"region",since:now-1},event),false);
  assert.equal(matches({enabled:true,topics:["kyiv"],region:"all",since:now+1},event),false);
  assert.equal(matches({enabled:true,topics:["kyiv"],region:"city",since:now-1},event),true);
  assert.equal(matches({enabled:true,topics:["news"],region:"region",since:now-1},{...event,topics:["news","kyiv"]}),true);
});
test("channel links and webhook authentication",()=>{
  assert.equal(channelLink({message_id:12,chat:{username:"UkraineAlertsNews"}}),"https://t.me/UkraineAlertsNews/12");
  assert.equal(channelLink({message_id:12,chat:{id:-100123456789}}),"https://t.me/c/123456789/12");
  assert.equal(channelLink({message_id:-2,chat:{username:"UkraineAlertsNews"}}),"");
  const key=webhookSecret("test-secret");
  assert.equal(checkWebhookSecret(key,key),true);
  assert.equal(checkWebhookSecret("wrong",key),false);
  assert.equal(checkWebhookSecret("",""),false);
});
test("private subscriber flow: draft, consent, notification once, stop and delete",async()=>{
  const temp={...process.env};
  process.env.TELEGRAM_BOT_TOKEN="FAKE";
  process.env.KV_REST_API_URL="https://fake-redis.test";
  process.env.KV_REST_API_TOKEN="FAKE";
  const original=global.fetch;
  const kv=new Map(), sets=new Map(), sorted=new Map(), calls=[];
  const NS="personal-news:v1:";
  const ok=result=>new Response(JSON.stringify({result}),{status:200});
  global.fetch=async(url,opts)=>{
    const data=JSON.parse(opts.body);
    if(url.startsWith("https://fake-redis.test")){
      const [cmd,k,...args]=data;
      switch(cmd){
        case "GET": return ok(kv.get(k)??null);
        case "SET": if(args.includes("NX")&&kv.has(k))return ok(null);kv.set(k,args[0]);return ok("OK");
        case "DEL": kv.delete(k);return ok(1);
        case "SREM": sets.get(k)?.delete(args[0]);return ok(1);
        case "SMEMBERS": return ok([...sets.get(k)||[]]);
        case "MGET": return ok([k,...args].map(key=>kv.get(key)??null));
        case "ZADD": {if(!sorted.has(k))sorted.set(k,[]);sorted.get(k).push(args[1]);return ok(1);}
        case "ZRANGEBYSCORE": return ok(sorted.get(k)||[]);
        case "ZREMRANGEBYSCORE": case "EXPIRE": return ok(1);
        case "EVAL": if(k.includes("SISMEMBER")){
          const [setkey,profilekey,id,cap,profile]=args.slice(1);
          if(!sets.has(setkey))sets.set(setkey,new Set());
          if(sets.get(setkey).size>=Number(cap)&&!sets.get(setkey).has(id))return ok(0);
          sets.get(setkey).add(id);kv.set(profilekey,profile);return ok(1);
        } else {const [key,token]=args.slice(1);if(kv.get(key)===token)kv.delete(key);return ok(1);}
        default: throw Error("unexpected "+cmd);
      }
    }
    assert.ok(url.startsWith("https://api.telegram.org/botFAKE/"));
    calls.push({method:url.split("/").at(-1),data});
    return new Response(JSON.stringify({ok:true,result:{}}),{status:200});
  };
  const chat={type:"private",id:99};
  const command=text=>({message:{chat,text}});
  const click=data=>({callback_query:{id:"c",from:{id:99},message:{chat,message_id:1},data}});
  try{
    await processUpdate(command("/start"));
    assert.equal(kv.has(NS+"user:99"),false);
    await processUpdate(click("topic:currency:1"));
    assert.equal(kv.has(NS+"user:99"),false);
    assert.equal(sets.get(NS+"subscribers")?.has("99")||false,false);
    await processUpdate(click("save"));
    assert.equal(JSON.parse(kv.get(NS+"user:99")).enabled,true);
    await recordPersonalPost({message_id:101,date:Math.ceil(Date.now()/1000),chat:{username:"UkraineAlertsNews"}},["currency"]);
    await recordPersonalPost({message_id:102,date:Math.ceil(Date.now()/1000),chat:{username:"UkraineAlertsNews"}},["weather"]);
    const sent=await servicePersonalDelivery();
    assert.equal(sent.sent,1);
    assert.equal((await servicePersonalDelivery()).sent,0);
    const notices=calls.filter(c=>c.method==="sendMessage"&&c.data.reply_markup?.inline_keyboard?.[0]?.[0]?.url);
    assert.equal(notices.length,1);
    assert.equal(notices[0].data.reply_markup.inline_keyboard[0][0].url,"https://t.me/UkraineAlertsNews/101");
    await processUpdate(command("/stop"));
    assert.equal(sets.get(NS+"subscribers").has("99"),false);
    await processUpdate(command("/delete"));
    assert.equal(kv.has(NS+"user:99"),false);
    assert.equal(kv.has(NS+"draft:99"),false);
  } finally {global.fetch=original;for(const k of ["TELEGRAM_BOT_TOKEN","KV_REST_API_URL","KV_REST_API_TOKEN"]){if(temp[k]===undefined)delete process.env[k];else process.env[k]=temp[k];}}
});
