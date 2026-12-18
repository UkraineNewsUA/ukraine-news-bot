export default async function handler(req,res) {
  let personal;
  try {personal=await import("../lib/personal-news.mjs");} catch {return res.status(503).json({success:false,error:"Personal module unavailable"});}
  const { checkWebhookSecret, publicPersonalInfo, processUpdate, servicePersonalDelivery, servicePersonalInput }=personal;
  res.setHeader("Cache-Control","no-store");
  if(req.method==="GET"){
    // Public liveness check: no subscriber details, secrets, or state changes.
    if(req.query?.admin!=="1") {
      if(req.query?.info==="1") {
        try { return res.status(200).json({success:true,service:"personal-news",...await publicPersonalInfo()}); }
        catch { return res.status(503).json({success:false,service:"personal-news",status:"unavailable"}); }
      }
      return res.status(200).json({success:true,service:"personal-news"});
    }
    const secret=process.env.CRON_SECRET;
    if(!secret || req.headers.authorization!=="Bearer "+secret) return res.status(401).json({success:false,error:"Unauthorized"});
    try {
      const input=await servicePersonalInput();
      const delivery=await servicePersonalDelivery();
      return res.status(200).json({success:true,input,delivery});
    }catch { return res.status(503).json({success:false,error:"Personal service unavailable"}); }
  }
  if(req.method!=="POST") return res.status(405).json({success:false,error:"Method not allowed"});
  if(!checkWebhookSecret(req.headers["x-telegram-bot-api-secret-token"])) return res.status(401).json({success:false,error:"Unauthorized"});
  try{
    const update=typeof req.body==="string"?JSON.parse(req.body):req.body;
    await processUpdate(update);
    return res.status(200).json({ok:true});
  }catch{ return res.status(503).json({ok:false}); }
}
