import { createHash } from "node:crypto";

const TTL = "7776000";
const venues = [
  {
    venue_name:"Red Monkey", category:"ramen restaurant", city:"Київ", region:"м. Київ",
    address:"вул. Михайла Бойчука, 1/2", opening_date:"2026-12-15", date_type:"actual",
    status:"opened", source_publication_date:"2026-12-15",
    source_url:"https://nv.ua/food/restaurants/red-monkey-v-kieve-pervaya-ramennaya-seti-otkrylas-na-pecherske-50668223.html",
    official_url:null, social_url:"https://www.instagram.com/redmonkeyramen/",
    evidence:"NV reports that the Kyiv branch officially opened; the article quotes the venue's own Instagram announcement of the official opening.",
    confidence:"high", verification_status:"source_confirmed"
  },
  {
    venue_name:"McDonald's — друга локація", category:"restaurant / fast food", city:"Миколаїв", region:"Миколаївська область",
    address:"вул. Будівельників, 3-Б", opening_date:"2026-12-09", date_type:"actual",
    status:"opened", source_publication_date:"2026-12-09",
    source_url:"https://finway.com.ua/en/mcdonalds-opens-second-restaurant-in-mykolaiv/",
    official_url:"https://www.mcdonalds.com/ua/uk-ua.html", social_url:null,
    evidence:"Finway reports the second Mykolaiv restaurant opened on 9 December 2026 at 3-B Budivelnykiv Street, citing the company's press service.",
    confidence:"high", verification_status:"source_confirmed"
  },
  {
    venue_name:"Manqush Bakery", category:"bakery", city:"Київ", region:"м. Київ",
    address:"вул. Велика Васильківська, 66", opening_date:"грудень 2026 (точна дата невідома)", date_type:"range",
    status:"announced", source_publication_date:"2026-12-08",
    source_url:"https://nv.ua/ukr/food/restaurants/novi-restorani-ta-kafe-u-kiyevi-zakladi-riznih-kuhon-vidkriyutsya-vzimku-50666242.html",
    official_url:null, social_url:"https://www.instagram.com/manqush.bakery/",
    evidence:"NV reported a planned December opening at this address; exact date was not announced.",
    confidence:"high", verification_status:"needs_follow_up"
  },
  {
    venue_name:"O’Cake", category:"cafe / patisserie", city:"Київ", region:"м. Київ",
    address:"Оболонський проспект, 6-А", opening_date:"2026-12-10", date_type:"planned",
    status:"announced", source_publication_date:"2026-12-08",
    source_url:"https://nv.ua/ukr/food/restaurants/novi-restorani-ta-kafe-u-kiyevi-zakladi-riznih-kuhon-vidkriyutsya-vzimku-50666242.html",
    official_url:null, social_url:"https://www.instagram.com/ocakekyiv/",
    evidence:"NV reported that the cafe-patisserie planned to open on 10 December at 10:00. The source confirms an announced date, not the actual opening.",
    confidence:"high", verification_status:"needs_follow_up"
  },
  {
    venue_name:"Оранжерея ВДНГ", category:"restaurant", city:"Київ", region:"м. Київ",
    address:"проспект Академіка Глушкова, 1", opening_date:"весна 2027", date_type:"range",
    status:"planned", source_publication_date:"2026-12-08",
    source_url:"https://nv.ua/ukr/food/restaurants/novi-restorani-ta-kafe-u-kiyevi-zakladi-riznih-kuhon-vidkriyutsya-vzimku-50666242.html",
    official_url:null, social_url:"https://www.instagram.com/oranzhereya_vdng/",
    evidence:"NV reported a planned Italian restaurant in the historic VDNG orangery, with public opening planned for spring 2027.",
    confidence:"high", verification_status:"needs_follow_up"
  },
  {
    venue_name:"Slou — шоста кав’ярня", category:"coffee shop", city:"Київ", region:"м. Київ",
    address:"вул. Лисенка, 4", opening_date:"січень 2027", date_type:"planned",
    status:"planned", source_publication_date:"2026-12-08",
    source_url:"https://nv.ua/ukr/food/restaurants/novi-restorani-ta-kafe-u-kiyevi-zakladi-riznih-kuhon-vidkriyutsya-vzimku-50666242.html",
    official_url:null, social_url:"https://www.instagram.com/slou.ua/",
    evidence:"NV reported that Slou's sixth coffee shop was planned for January 2027 at Lysenko Street 4.",
    confidence:"high", verification_status:"needs_follow_up"
  },
  {
    venue_name:"Novotel Lviv Old Town", category:"hotel", city:"Львів", region:"Львівська область",
    address:"пл. Міцкевича, 9", opening_date:"I квартал 2027", date_type:"range",
    status:"planned", source_publication_date:null,
    source_url:"https://all.accor.com/hotel/B5K5/index.en.shtml",
    official_url:"https://all.accor.com/hotel/B5K5/index.en.shtml", social_url:null,
    evidence:"Accor's official hotel page labels the property as opening in Q1 2027 and gives its address as 9 Mitskevycha Square, Lviv.",
    confidence:"high", verification_status:"source_confirmed"
  },
  {
    venue_name:"GORO Welcome Centre — кафе и ресторан", category:"cafe / restaurant", city:"Славсько", region:"Львівська область",
    address:null, opening_date:"2027", date_type:"planned",
    status:"planned", source_publication_date:"2026-02-03",
    source_url:"https://www.pravda.com.ua/projects/2026/02/03/8019250/",
    official_url:"https://gororesort.com/", social_url:null,
    evidence:"Ukrainska Pravda project article says the GORO Welcome Centre near Slavske will open in 2027 with a cafe and restaurant; no separate venue name or street address is published.",
    confidence:"medium", verification_status:"needs_follow_up"
  },
  {
    venue_name:"Salaterra — Lavina Mall", category:"restaurant / healthy fast casual", city:"Київ", region:"м. Київ",
    address:"ТРЦ Lavina Mall (точний номер приміщення не вказаний)", opening_date:"грудень 2026", date_type:"range",
    status:"announced", source_publication_date:"2026-11-17",
    source_url:"https://en.interfax.com.ua/news/press-conference/1238069-amp.html",
    official_url:null, social_url:null,
    evidence:"Salaterra CEO told Interfax-Ukraine that a new location in Lavina Mall was planned for December 2026. Actual opening was not confirmed by this source.",
    confidence:"high", verification_status:"needs_follow_up"
  },
  {
    venue_name:"Salaterra — ТРЦ Prospekt", category:"restaurant / healthy fast casual", city:"Київ", region:"м. Київ",
    address:"ТРЦ Prospekt (точный номер приміщення не вказаний)", opening_date:"січень–лютий 2027", date_type:"range",
    status:"planned", source_publication_date:"2026-11-17",
    source_url:"https://en.interfax.com.ua/news/press-conference/1238069-amp.html",
    official_url:null, social_url:null,
    evidence:"Salaterra CEO told Interfax-Ukraine that a location in Prospekt shopping centre was planned for January–February 2027.",
    confidence:"high", verification_status:"needs_follow_up"
  }
];

function keyFor(item) {
  return createHash("sha256")
    .update([item.venue_name,item.city || "",item.address || ""].join("|").toLowerCase())
    .digest("hex").slice(0,32);
}

export default async function handler(req,res) {
  const secret=process.env.OPENINGS_WEBHOOK_SECRET;
  const supplied=String(req.query?.token || req.headers["x-openings-webhook-secret"] || "");
  if(!secret || supplied!==secret) return res.status(401).json({success:false,error:"Unauthorized"});
  if(req.method!=="GET") return res.status(405).json({success:false,error:"Method not allowed"});
  const redisUrl=process.env.KV_REST_API_URL;
  const redisToken=process.env.KV_REST_API_TOKEN;
  if(!redisUrl || !redisToken) return res.status(500).json({success:false,error:"Storage is not configured"});
  async function redis(command) {
    const response=await fetch(redisUrl,{
      method:"POST",
      headers:{Authorization:`Bearer ${redisToken}`,"Content-Type":"application/json"},
      body:JSON.stringify(command),
      signal:AbortSignal.timeout(10000)
    });
    const result=await response.json();
    if(!response.ok || result.error) throw new Error("Redis request failed");
    return result.result;
  }
  try {
    let inserted=0,updated=0;
    for(const item of venues) {
      const id=keyFor(item);
      const key="openings:item:"+id;
      const existing=await redis(["GET",key]);
      const now=Date.now();
      const record={...item,id,first_seen:now,last_seen:now};
      if(existing) {
        let previous={};
        try { previous=JSON.parse(existing); } catch {}
        record.first_seen=previous.first_seen || now;
        record.last_seen=now;
        await redis(["SET",key,JSON.stringify({...previous,...record}),"EX",TTL]);
        updated++;
      } else {
        await redis(["SET",key,JSON.stringify(record),"EX",TTL]);
        inserted++;
      }
      await redis(["ZADD","openings:index",String(now),id]);
    }
    await redis(["SET","openings:seed:2026-12","completed","EX",TTL]);
    return res.status(200).json({success:true,inserted,updated,total:venues.length});
  } catch(error) {
    console.error("Openings seed:",error.message);
    return res.status(500).json({success:false,error:"Unable to seed opening database"});
  }
}
