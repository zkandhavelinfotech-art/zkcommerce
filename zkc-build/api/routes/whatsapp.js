// WhatsApp sender settings (ZKWAConnect / Gupshup / one-click) and the message outbox.
const router = require('express').Router();
const pool = require('../db');
const auth = require('../middleware/auth');
const waSender = require('../services/wa-sender');
const orderMessages = require('../services/order-messages');
const { storeFor } = require('./routeHelpers');
const digits = pool.dialect==='mysql'?column=>`REGEXP_REPLACE(${column},'[^0-9]','')`:column=>`regexp_replace(${column},'[^0-9]','','g')`;
const fail = (res, e) => res.status(e.status || 500).json({ error: e.message });

router.get('/sender', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    res.json({ sender: waSender.publicSender(await waSender.loadSender(store.id)) });
  } catch (e) { fail(res, e); }
});

router.put('/sender', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    res.json({ sender: await waSender.saveSender(store.id, req.body || {}) });
  } catch (e) { fail(res, e); }
});

// Send a test message through the saved provider to a number the merchant enters.
router.post('/sender/test', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const to = orderMessages.cleanPhone(req.body.to);
    if (!to) return res.status(400).json({ error: 'Enter the WhatsApp number to test, with country code' });
    const r = await waSender.send(store.id, { kind: 'care_alert', to, text: `✅ Test message from ${store.store_name} (ZKCommerce WhatsApp sender).` });
    res.json(r);
  } catch (e) { fail(res, e); }
});

// Campaign recipients are filtered by explicit marketing consent before queueing.
router.get('/campaigns', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const { rows } = await pool.query(`SELECT d.id,d.name,d.message,d.segment_id,d.status,d.started_at,d.completed_at,d.created_at,d.updated_at,s.name AS segment_name,
      COALESCE(r.accepted,0)::int AS accepted,COALESCE(r.pending,0)::int AS pending,COALESCE(r.failed,0)::int AS failed,COALESCE(r.skipped,0)::int AS skipped
      FROM whatsapp_campaign_drafts d JOIN customer_segments s ON s.id=d.segment_id AND s.store_id=d.store_id
      LEFT JOIN (SELECT campaign_id,SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) AS accepted,SUM(CASE WHEN status IN ('pending','processing') THEN 1 ELSE 0 END) AS pending,SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,SUM(CASE WHEN status='skipped' THEN 1 ELSE 0 END) AS skipped FROM whatsapp_campaign_deliveries WHERE store_id=$1 GROUP BY campaign_id) r ON r.campaign_id=d.id
      WHERE d.store_id=$1 ORDER BY d.updated_at DESC LIMIT 100`, [store.id]);
    res.json({ campaigns: rows });
  } catch (e) { fail(res, e); }
});

router.get('/campaigns/:id/report',auth,async(req,res)=>{
  try{const store=await storeFor(req);if(!store)return res.status(404).json({error:'Store not found'});const id=Number(req.params.id);const {rows:[campaign]}=await pool.query('SELECT id,name,status,started_at,completed_at FROM whatsapp_campaign_drafts WHERE id=$1 AND store_id=$2',[id,store.id]);if(!campaign)return res.status(404).json({error:'Campaign not found'});const {rows}=await pool.query(`SELECT status,consent_status,COUNT(*)::int AS count FROM whatsapp_campaign_deliveries WHERE campaign_id=$1 AND store_id=$2 GROUP BY status,consent_status ORDER BY status,consent_status`,[id,store.id]);res.json({campaign,report:rows});}catch(e){fail(res,e);}
});

router.post('/campaigns', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const name = String(req.body.name || '').trim().slice(0, 100);
    const message = String(req.body.message || '').trim().slice(0, 1000);
    const segmentId = Number(req.body.segment_id);
    if (!name || !message || !Number.isInteger(segmentId) || segmentId < 1) return res.status(400).json({ error: 'Choose a saved customer segment and enter a campaign name and message' });
    const segment = await pool.query('SELECT id FROM customer_segments WHERE id=$1 AND store_id=$2', [segmentId, store.id]);
    if (!segment.rows.length) return res.status(404).json({ error: 'Saved customer segment not found' });
    let result;
    if (pool.dialect === 'mysql') result = await pool.query('INSERT INTO whatsapp_campaign_drafts(store_id,segment_id,name,message) VALUES($1,$2,$3,$4) RETURNING id,name,message,segment_id,created_at,updated_at', [store.id, segmentId, name, message]);
    else result = await pool.query('INSERT INTO whatsapp_campaign_drafts(store_id,segment_id,name,message) VALUES($1,$2,$3,$4) RETURNING id,name,message,segment_id,created_at,updated_at', [store.id, segmentId, name, message]);
    res.status(201).json({ campaign: result.rows[0] });
  } catch (e) { fail(res, e); }
});

async function campaignTargets(storeId,segmentId){
  const {rows:[segment]}=await pool.query('SELECT tags,match_mode FROM customer_segments WHERE id=$1 AND store_id=$2',[segmentId,storeId]);if(!segment)return null;
  const tags=Array.isArray(segment.tags)?segment.tags:JSON.parse(segment.tags||'[]');
  const {rows:profiles}=await pool.query('SELECT customer_key,tags FROM customer_profiles WHERE store_id=$1',[storeId]);
  const chosenProfiles=profiles.filter(profile=>{let values=Array.isArray(profile.tags)?profile.tags:[];if(typeof profile.tags==='string'){try{values=JSON.parse(profile.tags)}catch(_){values=[]}}return segment.match_mode==='all'?tags.every(tag=>values.includes(tag)):tags.some(tag=>values.includes(tag))});
  const keys=new Set(chosenProfiles.map(p=>String(p.customer_key)));
  if(!keys.size)return [];
  const customerKey=`COALESCE(NULLIF(lower(customer_email),''),NULLIF(${digits('customer_phone')},''))`;
  const {rows:customers}=await pool.query(`SELECT ${customerKey} AS customer_key,MAX(customer_name) AS name,MAX(customer_phone) AS phone FROM orders WHERE store_id=$1 GROUP BY ${customerKey}`,[storeId]);
  const matched=customers.filter(customer=>keys.has(String(customer.customer_key)));
  const latestConsent=new Map();
  for(let start=0;start<matched.length;start+=100){const params=[storeId],clauses=[];for(const customer of matched.slice(start,start+100)){if(customer.customer_key.includes('@')){params.push(customer.customer_key);clauses.push(`lower(customer_email)=$${params.length}`)}else{params.push(customer.customer_key);clauses.push(`${digits('customer_phone')}=$${params.length}`)}}if(!clauses.length)continue;const {rows}=await pool.query(`SELECT customer_email,customer_phone,shipping_address FROM orders WHERE store_id=$1 AND (${clauses.join(' OR ')}) ORDER BY created_at DESC,id DESC`,params);for(const order of rows){let address=order.shipping_address;if(typeof address==='string'){try{address=JSON.parse(address)}catch(_){address={}}}const consent=address?.whatsapp_marketing_opt_in===true||address?.whatsapp_marketing_opt_in===1||address?.whatsapp_marketing_opt_in==='1'||String(address?.whatsapp_marketing_opt_in).toLowerCase()==='true';const email=String(order.customer_email||'').trim().toLowerCase(),phone=String(order.customer_phone||'').replace(/\D/g,'').slice(-15);if(email&&!latestConsent.has(email))latestConsent.set(email,consent);if(phone&&!latestConsent.has(phone))latestConsent.set(phone,consent)}}
  const phones=[...new Set(matched.map(c=>String(c.phone||'').replace(/\D/g,'').slice(-15)).filter(Boolean))],optouts=new Set();for(let start=0;start<phones.length;start+=100){const part=phones.slice(start,start+100),params=[storeId],clauses=part.map(phone=>{params.push(phone);return `phone_digits=$${params.length}`});const {rows}=await pool.query(`SELECT phone_digits,whatsapp_marketing,whatsapp_updates FROM customer_contact_preferences WHERE store_id=$1 AND (${clauses.join(' OR ')})`,params);for(const row of rows)if(row.whatsapp_marketing===false||row.whatsapp_marketing===0||row.whatsapp_marketing==='0')optouts.add(row.phone_digits)}
  return matched.map(customer=>{const phone=String(customer.phone||'').replace(/\D/g,'').slice(-15),consented=latestConsent.get(String(customer.customer_key))===true||latestConsent.get(phone)===true,revoked=optouts.has(phone);return{customer_key:String(customer.customer_key),phone,consent_status:revoked?'opted_out':consented?'opted_in':'not_recorded',status:!phone?'skipped':revoked?'skipped':consented?'pending':'skipped',error:!phone?'No WhatsApp number':revoked?'Customer opted out of marketing messages':consented?null:'No explicit marketing opt-in recorded'}});
}

async function processCampaignBatch(storeId,campaignId){
  const {rows:[campaign]}=await pool.query("SELECT id,name,message,status FROM whatsapp_campaign_drafts WHERE id=$1 AND store_id=$2 AND status IN ('queued','sending')",[campaignId,storeId]);if(!campaign)return false;
  await pool.query("UPDATE whatsapp_campaign_drafts SET status='sending',started_at=COALESCE(started_at,NOW()),updated_at=NOW() WHERE id=$1 AND store_id=$2 AND status='queued'",[campaignId,storeId]);
  const {rows:targets}=await pool.query("SELECT id,phone_digits FROM whatsapp_campaign_deliveries WHERE campaign_id=$1 AND store_id=$2 AND status='pending' ORDER BY id LIMIT 25",[campaignId,storeId]);
  for(const target of targets){const claim=await pool.query("UPDATE whatsapp_campaign_deliveries SET status='processing',updated_at=NOW() WHERE id=$1 AND store_id=$2 AND status='pending'",[target.id,storeId]);if(!claim.rowCount)continue;const result=await waSender.sendCampaign(storeId,{to:target.phone_digits,text:campaign.message});await pool.query('UPDATE whatsapp_campaign_deliveries SET status=$3,outbox_id=$4,error=$5,updated_at=NOW() WHERE id=$1 AND store_id=$2',[target.id,storeId,result.status==='sent'?'sent':result.status==='pending'?'pending':'failed',result.id||null,result.error||null]);}
  const {rows:[remaining]}=await pool.query("SELECT COUNT(*)::int AS count FROM whatsapp_campaign_deliveries WHERE campaign_id=$1 AND store_id=$2 AND status IN ('pending','processing')",[campaignId,storeId]);
  if(!remaining.count)await pool.query("UPDATE whatsapp_campaign_drafts SET status=CASE WHEN EXISTS(SELECT 1 FROM whatsapp_campaign_deliveries WHERE campaign_id=$1 AND store_id=$2 AND status='failed') THEN 'partial' ELSE 'completed' END,completed_at=NOW(),updated_at=NOW() WHERE id=$1 AND store_id=$2",[campaignId,storeId]);
  return Number(remaining.count)>0;
}

async function runCampaign(storeId,campaignId){try{let more=true;while(more)more=await processCampaignBatch(storeId,campaignId)}catch(error){console.error('[WhatsApp campaign]',campaignId,error.message);await pool.query("UPDATE whatsapp_campaign_drafts SET status='failed',updated_at=NOW() WHERE id=$1 AND store_id=$2 AND status IN ('queued','sending')",[campaignId,storeId]).catch(()=>{})}}

router.post('/campaigns/:id/send',auth,async(req,res)=>{
  const client=await pool.connect();try{const store=await storeFor(req);if(!store)return res.status(404).json({error:'Store not found'});const id=Number(req.params.id);const readiness=await waSender.campaignReadiness(store.id);if(!readiness.ready)return res.status(409).json({error:readiness.provider==='none'?'Configure a WhatsApp provider and credentials first':'Configure a provider and approved marketing_campaign template with {campaign_message} before sending'});await client.query('BEGIN');const {rows:[campaign]}=await client.query("SELECT id,name,message,segment_id,status FROM whatsapp_campaign_drafts WHERE id=$1 AND store_id=$2 FOR UPDATE",[id,store.id]);if(!campaign){await client.query('ROLLBACK');return res.status(404).json({error:'Campaign draft not found'});}if(campaign.status!=='draft'){await client.query('ROLLBACK');return res.status(409).json({error:`Campaign is already ${campaign.status}; create a new draft to send again`});}const targets=await campaignTargets(store.id,campaign.segment_id);if(targets===null){await client.query('ROLLBACK');return res.status(404).json({error:'Saved segment not found'});}if(targets.length>2000){await client.query('ROLLBACK');return res.status(413).json({error:'This segment has more than 2,000 customers. Narrow the segment before sending.'});}for(const target of targets)await client.query('INSERT INTO whatsapp_campaign_deliveries(store_id,campaign_id,customer_key,phone_digits,consent_status,status,error) VALUES($1,$2,$3,$4,$5,$6,$7)',[store.id,id,target.customer_key,target.phone||null,target.consent_status,target.status,target.error]);await client.query("UPDATE whatsapp_campaign_drafts SET status='queued',started_at=NOW(),updated_at=NOW() WHERE id=$1 AND store_id=$2",[id,store.id]);await client.query('COMMIT');setImmediate(()=>runCampaign(store.id,id));res.status(202).json({queued:true,campaign_id:id,recipients:targets.length,consented:targets.filter(t=>t.status==='pending').length,skipped:targets.filter(t=>t.status==='skipped').length,message:'Campaign queued. Refresh the report for provider acceptance and failures.'});}catch(e){await client.query('ROLLBACK').catch(()=>{});fail(res,e);}finally{client.release();}
});

router.delete('/campaigns/:id', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const { rowCount } = await pool.query("DELETE FROM whatsapp_campaign_drafts WHERE id=$1 AND store_id=$2 AND status='draft'", [req.params.id, store.id]);
    if (!rowCount) return res.status(409).json({ error: 'Only unsent drafts can be deleted; delivery history is retained' });
    res.json({ deleted: true });
  } catch (e) { fail(res, e); }
});

router.get('/outbox', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const messages = await waSender.outbox(store.id, { status: req.query.status, limit: req.query.limit });
    const { rows: [counts] } = await pool.query("SELECT COUNT(*) FILTER (WHERE status<>'sent')::int AS waiting, COUNT(*)::int AS total FROM whatsapp_outbox WHERE store_id=$1", [store.id]);
    res.json({ messages, counts });
  } catch (e) { fail(res, e); }
});

// After the merchant sends a queued message by hand (one-click wa.me link).
router.post('/outbox/:id/sent', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    if (!(await waSender.markSent(store.id, Number(req.params.id)))) return res.status(404).json({ error: 'Message not found' });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

router.post('/outbox/:id/retry', auth, async (req,res)=>{
  try {
    const store=await storeFor(req); if(!store)return res.status(404).json({error:'Store not found'});
    const {rows:[item]}=await pool.query("SELECT id,kind,to_phone,message,status FROM whatsapp_outbox WHERE id=$1 AND store_id=$2",[req.params.id,store.id]);
    if(!item)return res.status(404).json({error:'Outbox message not found'});
    if(item.status!=='failed')return res.status(409).json({error:'Only failed messages can be retried'});
    if(item.kind==='marketing_campaign'&&!await waSender.customerMarketingAllowed(store.id,item.to_phone))return res.status(403).json({error:'Customer marketing consent is not active; this campaign message cannot be retried'});
    const result=await waSender.send(store.id,{kind:item.kind,to:item.to_phone,text:item.message,force:true});
    res.status(result.status==='failed'?502:202).json({retry:result,previous_id:item.id});
  } catch(e){fail(res,e);}
});

module.exports = router;
