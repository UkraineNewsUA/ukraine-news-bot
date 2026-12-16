const COLUMNS = [
  ["id","ID"],
  ["venue_name","Название"],
  ["category","Категория"],
  ["city","Город"],
  ["region","Область"],
  ["address","Адрес"],
  ["opening_date","Дата открытия / план"],
  ["date_type","Тип даты"],
  ["status","Статус"],
  ["source_publication_date","Дата публикации источника"],
  ["source_url","Первоисточник"],
  ["official_url","Официальный сайт"],
  ["social_url","Соцсеть"],
  ["evidence","Подтверждение"],
  ["confidence","Уверенность"],
  ["verification_status","Проверка"],
  ["first_seen","Впервые найдено"],
  ["last_seen","Последняя проверка"]
];

function csvCell(value) {
  let text = value == null ? "" : String(value);
  if (/^[=+@]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""').replace(/\r?\n/g, " ") + '"';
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
    const ids=await redis(["ZREVRANGE","openings:index","0","499"]);
    const rows=Array.isArray(ids) ? await Promise.all(ids.map(async id=>{
      const value=await redis(["GET","openings:item:"+id]);
      if(!value) return null;
      try { return JSON.parse(value); } catch { return null; }
    })) : [];
    const venues=rows.filter(Boolean);
    const csv=[
      COLUMNS.map(([,label])=>csvCell(label)).join(";"),
      ...venues.map(item=>COLUMNS.map(([key])=>csvCell(item[key])).join(";"))
    ].join("\r\n");
    res.setHeader("Content-Type","text/csv; charset=utf-8");
    res.setHeader("Content-Disposition",'attachment; filename="ukraine-hospitality-openings.csv"');
    res.setHeader("Cache-Control","no-store");
    return res.status(200).send("\uFEFF"+csv);
  } catch(error) {
    console.error("Openings export:",error.message);
    return res.status(500).json({success:false,error:"Unable to export opening database"});
  }
}
