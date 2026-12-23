const router = require('express').Router();
const pool   = require('../db');
const auth   = require('../middleware/auth');
const shipping = require('../services/shipping');
const orderMessages = require('../services/order-messages');
const inventory = require('../services/inventory');
const waSender = require('../services/wa-sender');
const orderEvents = require('../services/order-events');
const DEFAULT_WORKING_HOURS={mon:[[9,17]],tue:[[9,17]],wed:[[9,17]],thu:[[9,17]],fri:[[9,17]],sat:[],sun:[]};
const WEEKDAYS=['sun','mon','tue','wed','thu','fri','sat'];
function parseWorkingHours(value){if(!value)return DEFAULT_WORKING_HOURS;if(typeof value==='string'){try{value=JSON.parse(value)}catch(_){return DEFAULT_WORKING_HOURS}}const result={};for(const day of WEEKDAYS){const ranges=Array.isArray(value[day])?value[day]:[];result[day]=ranges.filter(range=>Array.isArray(range)&&range.length===2&&Number.isInteger(Number(range[0]))&&Number.isInteger(Number(range[1]))&&Number(range[0])>=0&&Number(range[1])<=24&&Number(range[1])>Number(range[0])).map(range=>[Number(range[0]),Number(range[1])]).sort((a,b)=>a[0]-b[0]).slice(0,4)}return result;}
function parseHolidays(value){if(typeof value==='string'){try{value=JSON.parse(value)}catch(_){return []}}return Array.isArray(value)?[...new Set(value.filter(date=>/^\d{4}-\d{2}-\d{2}$/.test(String(date))))].sort().slice(0,100):[];}
function validWorkingHours(value,normalized){if(!value||typeof value!=='object'||Array.isArray(value))return false;return WEEKDAYS.every(day=>Array.isArray(value[day])&&value[day].length<=4&&JSON.stringify(value[day].map(range=>Array.isArray(range)?range.map(Number):range).sort((a,b)=>Number(a[0])-Number(b[0])))===JSON.stringify(normalized[day])&&normalized[day].every((range,index)=>index===0||normalized[day][index-1][1]<=range[0]));}
function localParts(date,timezone){const parts=new Intl.DateTimeFormat('en-GB',{timeZone:timezone,weekday:'short',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(date);return Object.fromEntries(parts.map(part=>[part.type,part.value]));}
function zonedTimeToUtc(parts,timezone){const target=Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day),Number(parts.hour||0),Number(parts.minute||0),Number(parts.second||0));let guess=target;for(let i=0;i<3;i++){const p=localParts(new Date(guess),timezone),seen=Date.UTC(Number(p.year),Number(p.month)-1,Number(p.day),Number(p.hour),Number(p.minute),Number(p.second));guess+=target-seen}return new Date(guess)}
function addWorkingHours(start,hours,schedule,timezone,holidays=[]){let cursor=new Date(start),remaining=Number(hours)*3600000,guard=0;while(remaining>0&&guard++<800){const local=localParts(cursor,timezone),date=`${local.year}-${local.month}-${local.day}`,day=WEEKDAYS[new Date(Date.UTC(Number(local.year),Number(local.month)-1,Number(local.day))).getUTCDay()],ranges=holidays.includes(date)?[]:(schedule[day]||[]);let next=null;for(const [from,to] of ranges){const open=zonedTimeToUtc({...local,hour:String(from).padStart(2,'0'),minute:'00',second:'00'},timezone),close=zonedTimeToUtc(to===24?(()=>{const d=new Date(Date.UTC(Number(local.year),Number(local.month)-1,Number(local.day)+1));return{year:String(d.getUTCFullYear()),month:String(d.getUTCMonth()+1).padStart(2,'0'),day:String(d.getUTCDate()).padStart(2,'0'),hour:'00',minute:'00',second:'00'}})():{...local,hour:String(to).padStart(2,'0'),minute:'00',second:'00'},timezone);if(cursor<open){next=open;break}if(cursor>=open&&cursor<close){const available=close-cursor,used=Math.min(remaining,available);remaining-=used;cursor=new Date(cursor.getTime()+used);if(remaining<=0)return cursor;next=cursor;break}}if(!next||next.getTime()===cursor.getTime()){const nextDay=new Date(Date.UTC(Number(local.year),Number(local.month)-1,Number(local.day)+1));cursor=zonedTimeToUtc({year:String(nextDay.getUTCFullYear()),month:String(nextDay.getUTCMonth()+1).padStart(2,'0'),day:String(nextDay.getUTCDate()).padStart(2,'0'),hour:'00',minute:'00',second:'00'},timezone)}}return cursor;}

function orderCanBeDeleted(order) {
  return order.payment_method === 'razorpay' && ['unpaid', 'failed'].includes(order.payment_status) &&
    ['pending', 'cancelled'].includes(order.status) && !order.tracking_number;
}

function orderLines(raw) {
  let value = raw;
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch (_) { value = []; } }
  return Array.isArray(value) ? value.map((item, index) => ({ index, name: String(item.name || item.product_name || 'Product'), quantity: Number(item.quantity || item.qty || 1), sku: item.sku || null, variant: item.variant || item.size || null })) : [];
}

function fulfillmentTotals(lines, fulfillments) {
  const shipped = lines.map(() => 0), delivered = lines.map(() => 0);
  for (const fulfillment of fulfillments) {
    let packageItems = fulfillment.items;
    if (typeof packageItems === 'string') { try { packageItems = JSON.parse(packageItems); } catch (_) { packageItems = []; } }
    for (const item of Array.isArray(packageItems) ? packageItems : []) {
      const index = Number(item.line_index), quantity = Number(item.quantity);
      if (!Number.isInteger(index) || index < 0 || index >= lines.length || !Number.isInteger(quantity) || quantity < 1) continue;
      shipped[index] += quantity;
      if (fulfillment.status === 'delivered') delivered[index] += quantity;
    }
  }
  return { shipped, delivered, allShipped: lines.length > 0 && lines.every((line, i) => shipped[i] >= line.quantity), allDelivered: lines.length > 0 && lines.every((line, i) => delivered[i] >= line.quantity) };
}

const ORDER_STATUS_TRANSITIONS = {
  new:       ['confirmed', 'processing', 'on_hold', 'shipped', 'cancelled'],
  pending:   ['confirmed', 'processing', 'on_hold', 'shipped', 'cancelled'],
  paid:      ['confirmed', 'processing', 'on_hold', 'shipped', 'cancelled'],
  confirmed: ['processing', 'on_hold', 'shipped', 'cancelled'],
  processing:['confirmed', 'on_hold', 'shipped', 'cancelled'],
  on_hold:   ['confirmed', 'processing', 'cancelled'],
  shipped:   ['delivered', 'returned'],
  delivered: ['returned'],
  cancelled: ['confirmed', 'processing'],
  returned:  ['confirmed', 'processing']
};

async function storeFor(req) {
  const requested = Number((req.body && req.body.store_id) || req.query.store_id || req.user.store_id);
  const admin = req.user.role === 'admin';
  const ownerClause = req.user.kind === 'staff' ? 'id=$3' : 'merchant_id=$3';
  const ownerId = req.user.kind === 'staff' ? req.user.store_id : req.user.id;
  if (Number.isSafeInteger(requested) && requested > 0) {
    const { rows } = await pool.query(
      `SELECT id, store_name, slug, whatsapp_number FROM stores WHERE id=$1 AND ($2::boolean OR ${ownerClause})`,
      [requested, admin, ownerId]
    );
    if (rows.length) return rows[0];
  }
  const { rows } = await pool.query(
    `SELECT id, store_name, slug, whatsapp_number FROM stores WHERE ($1::boolean OR ${req.user.kind==='staff'?'id=$2':'merchant_id=$2'}) ORDER BY id LIMIT 1`,
    [admin, ownerId]
  );
  return rows[0] || null;
}

// Summary metrics for merchant dashboard overview
router.get('/fulfillment-settings', auth, async (req,res) => {
  try {
    const store = await storeFor(req); if (!store) return res.status(404).json({ error: 'Store not found' });
    if (req.user.kind === 'staff' && !(req.user.permissions || []).includes('orders')) return res.status(403).json({ error: 'Order permission required' });
    const { rows: [settings] } = await pool.query('SELECT fulfillment_sla_hours,fulfillment_sla_warning_percent,fulfillment_timezone,fulfillment_working_hours,fulfillment_holidays FROM stores WHERE id=$1',[store.id]);
    res.json({ fulfillment_sla_hours: Number(settings?.fulfillment_sla_hours) || 24, fulfillment_sla_warning_percent: Number(settings?.fulfillment_sla_warning_percent) || 75,fulfillment_timezone:settings?.fulfillment_timezone||'Asia/Kolkata',fulfillment_working_hours:parseWorkingHours(settings?.fulfillment_working_hours),fulfillment_holidays:parseHolidays(settings?.fulfillment_holidays) });
  } catch (e) { res.status(500).json({ error: 'Unable to load fulfillment settings' }); }
});

router.put('/fulfillment-settings', auth, async (req,res) => {
  try {
    const store = await storeFor(req); if (!store) return res.status(404).json({ error: 'Store not found' });
    if (req.user.kind === 'staff' && !(req.user.role === 'manager' && (req.user.permissions || []).includes('orders') && (req.user.permissions || []).includes('shipping'))) return res.status(403).json({ error: 'A manager with order and shipping permissions is required' });
    const hours = Number(req.body.fulfillment_sla_hours);
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) return res.status(400).json({ error: 'Fulfillment target must be a whole number from 1 to 168 hours' });
    const warningPercent = req.body.fulfillment_sla_warning_percent === undefined ? 75 : Number(req.body.fulfillment_sla_warning_percent);
    if (!Number.isInteger(warningPercent) || warningPercent < 25 || warningPercent > 90) return res.status(400).json({ error: 'Warning stage must be a whole percentage from 25 to 90' });
    const timezone=String(req.body.fulfillment_timezone||'Asia/Kolkata');try{new Intl.DateTimeFormat('en-US',{timeZone:timezone})}catch(_){return res.status(400).json({error:'Enter a valid IANA timezone'})}
    const workingHours=parseWorkingHours(req.body.fulfillment_working_hours);if(req.body.fulfillment_working_hours!==undefined&&!validWorkingHours(req.body.fulfillment_working_hours,workingHours))return res.status(400).json({error:'Working-hour ranges must use whole-hour [open, close] pairs from 0 to 24'});if(!WEEKDAYS.some(day=>workingHours[day].length))return res.status(400).json({error:'Select at least one working day'});
    const holidays=parseHolidays(req.body.fulfillment_holidays);if(req.body.fulfillment_holidays!==undefined&&(!Array.isArray(req.body.fulfillment_holidays)||holidays.length!==req.body.fulfillment_holidays.length))return res.status(400).json({error:'Holidays must be unique YYYY-MM-DD dates, up to 100 entries'});
    const { rows: [settings] } = await pool.query('UPDATE stores SET fulfillment_sla_hours=$2,fulfillment_sla_warning_percent=$3,fulfillment_timezone=$4,fulfillment_working_hours=$5::jsonb,fulfillment_holidays=$6::jsonb,updated_at=NOW() WHERE id=$1 RETURNING fulfillment_sla_hours,fulfillment_sla_warning_percent,fulfillment_timezone,fulfillment_working_hours,fulfillment_holidays',[store.id,hours,warningPercent,timezone,JSON.stringify(workingHours),JSON.stringify(holidays)]);
    res.json({ fulfillment_sla_hours: Number(settings.fulfillment_sla_hours), fulfillment_sla_warning_percent: Number(settings.fulfillment_sla_warning_percent),fulfillment_timezone:settings.fulfillment_timezone,fulfillment_working_hours:parseWorkingHours(settings.fulfillment_working_hours),fulfillment_holidays:parseHolidays(settings.fulfillment_holidays), message: `Fulfillment target set to ${hours} working hours with a warning at ${warningPercent}%.` });
  } catch (e) { res.status(500).json({ error: 'Unable to save fulfillment settings' }); }
});

router.get('/metrics', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });

    const [stats, recent, inbox] = await Promise.all([
      pool.query(`SELECT
        COUNT(*)::int AS total_orders,
        COALESCE(SUM(CASE WHEN status NOT IN ('cancelled','failed') THEN total_amount ELSE 0 END),0)::numeric AS total_revenue,
        COUNT(CASE WHEN status IN ('confirmed','processing') THEN 1 END)::int AS pending_fulfillment,
        COUNT(CASE WHEN status='shipped' THEN 1 END)::int AS shipped_count,
        COUNT(CASE WHEN status='delivered' THEN 1 END)::int AS delivered_count
        FROM orders WHERE store_id=$1`, [store.id]),
      pool.query('SELECT * FROM orders WHERE store_id=$1 ORDER BY created_at DESC LIMIT 5', [store.id]),
      pool.query(`SELECT
        (SELECT COUNT(*) FROM contact_messages WHERE store_id=$1 AND inbox_status='unread')::int AS unread_contact,
        (SELECT COUNT(*) FROM notify_requests WHERE store_id=$1 AND inbox_status='unread')::int AS unread_notify`, [store.id])
    ]);

    res.json({
      store,
      metrics: stats.rows[0],
      recent_orders: recent.rows,
      unread: inbox.rows[0]
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/action-center', auth, async (req,res) => {
  try {
    const store=await storeFor(req);if(!store)return res.status(404).json({error:'Store not found'});
    const { rows: [storeState] } = await pool.query('SELECT status,fulfillment_sla_hours,fulfillment_sla_warning_percent,fulfillment_timezone,fulfillment_working_hours FROM stores WHERE id=$1',[store.id]);
    const slaHours = Math.max(1, Math.min(168, Number(storeState?.fulfillment_sla_hours) || 24));
    const slaWarningPercent = Math.max(25, Math.min(90, Number(storeState?.fulfillment_sla_warning_percent) || 75));
    const timezone=storeState?.fulfillment_timezone||'Asia/Kolkata',workingHours=parseWorkingHours(storeState?.fulfillment_working_hours),holidays=parseHolidays(storeState?.fulfillment_holidays);
    const [fulfillment,failed,held,inbox,stock,codPending,unassigned,slaCandidates]=await Promise.all([
      pool.query("SELECT COUNT(*)::int AS count FROM orders WHERE store_id=$1 AND status IN ('confirmed','processing') AND payment_status IN ('paid','cod') AND (payment_method<>'cod' OR cod_verification_status='confirmed')",[store.id]),
      pool.query("SELECT COUNT(*)::int AS count FROM orders WHERE store_id=$1 AND payment_status='failed' AND status NOT IN ('cancelled','returned')",[store.id]),
      pool.query("SELECT COUNT(*)::int AS count FROM orders WHERE store_id=$1 AND status='on_hold'",[store.id]),
      pool.query("SELECT (SELECT COUNT(*) FROM contact_messages WHERE store_id=$1 AND inbox_status='unread')+(SELECT COUNT(*) FROM notify_requests WHERE store_id=$1 AND inbox_status='unread') AS count",[store.id]),
      inventory.overview(store.id),
      pool.query("SELECT COUNT(*)::int AS count FROM orders WHERE store_id=$1 AND payment_method='cod' AND cod_verification_status='pending' AND status NOT IN ('cancelled','shipped','delivered')",[store.id]),
      pool.query("SELECT COUNT(*)::int AS count FROM orders WHERE store_id=$1 AND assigned_staff_id IS NULL AND status IN ('confirmed','processing') AND payment_status IN ('paid','cod') AND (payment_method<>'cod' OR cod_verification_status='confirmed')",[store.id]),
      pool.query(`SELECT o.id,o.order_number,o.customer_name,o.status,o.created_at,s.name AS assigned_staff_name
        FROM orders o LEFT JOIN store_staff s ON s.id=o.assigned_staff_id AND s.store_id=o.store_id
        WHERE o.store_id=$1 AND o.status IN ('confirmed','processing') AND o.payment_status IN ('paid','cod')
          AND (o.payment_method<>'cod' OR o.cod_verification_status='confirmed') ORDER BY o.created_at ASC`,[store.id])
    ]);
    const now=Date.now(),slaRows=slaCandidates.rows.map(order=>{const start=new Date(order.created_at),due=addWorkingHours(start,slaHours,workingHours,timezone,holidays),warning=addWorkingHours(start,slaHours*slaWarningPercent/100,workingHours,timezone,holidays);return{...order,due_at:due.toISOString(),warning_at:warning.toISOString(),age_hours:Number(((now-start.getTime())/3600000).toFixed(1))};});
    const overdueRows=slaRows.filter(order=>Date.parse(order.due_at)<=now),atRiskRows=slaRows.filter(order=>Date.parse(order.warning_at)<=now&&Date.parse(order.due_at)>now);
    const actions=[];
    const add=(key,title,count,view,priority,description)=>{if(Number(count)>0)actions.push({key,title,count:Number(count),view,priority,description});};
    if(storeState?.status==='draft')actions.push({key:'publish',title:'Finish store setup and publish',count:1,view:'builder',priority:'high',description:'Your storefront is still a draft and is not available to shoppers.'});
    add('payments','Review failed payments',failed.rows[0].count,'orders','high','Check the payment failure and follow up with the customer.');
    add('cod','Confirm cash-on-delivery orders',codPending.rows[0].count,'orders','high','Confirm the customer still wants the order before packing or dispatch.');
    if(overdueRows.length)actions.push({key:'sla',title:`Fulfillment past ${slaHours}-hour target`,count:overdueRows.length,view:'orders',priority:'high',description:`Paid and customer-confirmed COD orders beyond ${slaHours} scheduled working hours (${timezone}). Showing the 10 oldest.`,orders:overdueRows.slice(0,10)});
    if(atRiskRows.length)actions.push({key:'sla_warning',title:'Fulfillment SLA approaching',count:atRiskRows.length,view:'orders',priority:'medium',description:`Orders have reached ${slaWarningPercent}% of the ${slaHours}-working-hour target (${timezone}). Showing the 10 oldest at-risk orders.`,orders:atRiskRows.slice(0,10)});
    if(req.user.kind!=='staff')add('assignment','Assign fulfillment owners',unassigned.rows[0].count,'orders','medium','Give each ready order an accountable staff owner.');
    add('fulfillment','Orders ready to fulfill',fulfillment.rows[0].count,'orders','high','Paid online or confirmed COD orders waiting for processing or dispatch.');
    add('stock','Restock low inventory',stock.low_count,'inventory','medium','Active products or variants are at or below their stock threshold.');
    add('holds','Resolve orders on hold',held.rows[0].count,'orders','medium','Held orders need a decision before fulfillment can continue.');
    add('inbox','Read customer requests',inbox.rows[0].count,'inbox','normal','Unread contact messages and back-in-stock requests.');
    if(req.user.kind==='staff'){
      const needed={builder:'settings',orders:'orders',inventory:'inventory',inbox:'support'};
      const permissions=req.user.permissions||[];
      for(let i=actions.length-1;i>=0;i--)if(!permissions.includes(needed[actions[i].view]))actions.splice(i,1);
    }
    const priorityRank={high:0,medium:1,normal:2};actions.sort((a,b)=>priorityRank[a.priority]-priorityRank[b.priority]);
    res.json({actions,total:actions.reduce((sum,item)=>sum+item.count,0),updated_at:new Date().toISOString()});
  } catch(e){res.status(500).json({error:'Unable to load merchant action center'});}
});

// ── WhatsApp order message templates (no Business API needed) ───────────
router.get('/whatsapp-settings', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    res.json({ settings: await orderMessages.loadSettings(store.id), placeholders: orderMessages.placeholderList(), defaults: orderMessages.DEFAULTS });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

router.put('/whatsapp-settings', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    res.json({ settings: await orderMessages.saveSettings(store.id, req.body || {}) });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// ── Packaging: delivery addresses for a date range, for printing labels (Ekart etc.) ──
// stage: ready = confirmed (COD or paid online), packed = processing, shipped, all = everything except unpaid/cancelled
const PACKAGING_STAGES = {
  ready: ['new', 'confirmed', 'paid', 'processing'],
  packed: ['processing'],
  shipped: ['shipped'],
  all: ['new', 'confirmed', 'paid', 'processing', 'shipped', 'delivered']
};
const isoDate = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
const todayIst = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

router.get('/packaging', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const from = isoDate(req.query.from) || todayIst(), to = isoDate(req.query.to) || from;
    if (from > to) return res.status(400).json({ error: '"From" date must be on or before "To" date' });
    const stage = PACKAGING_STAGES[req.query.stage] ? req.query.stage : 'ready';
    const rangeSql = (stage === 'ready')
      ? "AND ((o.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $3 AND $4 OR o.status IN ('new','confirmed','paid') OR o.payment_status = 'paid')"
      : "AND (o.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $3 AND $4";
    const [{ rows }, { rows: [shop] }, waSettings] = await Promise.all([
      pool.query(`SELECT o.id, o.order_number, o.customer_name, o.customer_phone, o.customer_email, o.shipping_address, o.items,
          o.total_amount, o.payment_method, o.payment_status, o.cod_verification_status, o.cod_verified_at, o.cod_verification_note,
          o.status, o.tracking_number, o.courier, o.created_at, i.invoice_number,o.assigned_staff_id,s.name AS assigned_staff_name
        FROM orders o LEFT JOIN invoices i ON i.order_id = o.id
        LEFT JOIN store_staff s ON s.id=o.assigned_staff_id AND s.store_id=o.store_id
        WHERE o.store_id = $1 AND (o.status = ANY($2) OR (o.payment_status = 'paid' AND o.status NOT IN ('cancelled', 'delivered', 'shipped'))) ${rangeSql}
        ORDER BY o.created_at ASC LIMIT 1000`, [store.id, PACKAGING_STAGES[stage], from, to]),
      pool.query('SELECT store_name, address, city, state, whatsapp_number, gst_number FROM stores WHERE id=$1', [store.id]),
      orderMessages.loadSettings(store.id)
    ]);
    const orders = rows.map(o => ({ ...o, whatsapp: orderMessages.linksFor(waSettings, o, shop) }));
    res.json({ from, to, stage, store: shop, care_label: waSettings && waSettings.care_label, orders });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// Mark orders as packed (status → processing) after printing their labels.
router.post('/packaging/mark-packed', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const ids = (Array.isArray(req.body.order_ids) ? req.body.order_ids : []).map(Number).filter(n => Number.isSafeInteger(n) && n > 0).slice(0, 1000);
    if (!ids.length) return res.status(400).json({ error: 'Select at least one order' });
    const { rowCount } = await pool.query("UPDATE orders SET status='processing', updated_at=NOW() WHERE store_id=$1 AND id = ANY($2) AND status IN ('new', 'confirmed', 'paid') AND (payment_method<>'cod' OR cod_verification_status='confirmed')", [store.id, ids]);
    res.json({ updated: rowCount, skipped: Math.max(0, [...new Set(ids)].length - rowCount), note: 'Unverified COD orders must be confirmed before packing.' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });

    const { page = 1, limit = 50, status, search } = req.query;
    const offset = (Number(page) - 1) * Number(limit);
    let where = 'WHERE o.store_id=$1';
    const params = [store.id];
    let idx = 2;

    if (status && status !== 'all') {
      where += ` AND o.status=$${idx++}`;
      params.push(status);
    }
    if (search && String(search).trim()) {
      where += ` AND (o.order_number ILIKE $${idx} OR o.customer_name ILIKE $${idx} OR o.customer_phone ILIKE $${idx} OR o.customer_email ILIKE $${idx})`;
      params.push(`%${String(search).trim()}%`);
      idx++;
    }

    const { rows } = await pool.query(
      `SELECT o.* FROM orders o ${where} ORDER BY o.created_at DESC LIMIT $${idx} OFFSET $${idx + 1}`,
      [...params, Number(limit), offset]
    );
    const { rows: [{ count }] } = await pool.query(`SELECT COUNT(*) FROM orders o ${where}`, params);
    // Template-based WhatsApp links per order (dashboard 📱 / ↪ buttons).
    const waSettings = await orderMessages.loadSettings(store.id);
    const orders = rows.map(o => ({ ...o, whatsapp: orderMessages.linksFor(waSettings, o, store) }));

    res.json({ orders, pagination: { page: Number(page), limit: Number(limit), total: Number(count) } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/fulfillment/assignees', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const { rows } = await pool.query('SELECT id,name,email,role,permissions FROM store_staff WHERE store_id=$1 AND active=true ORDER BY name', [store.id]);
    const defaults = { manager: ['orders','shipping'], operator: ['orders','shipping'], support: ['orders'] };
    const assignees = rows.filter(s => {
      const caps = Array.isArray(s.permissions) && s.permissions.length ? s.permissions : (defaults[s.role] || []);
      return caps.includes('orders') && caps.includes('shipping');
    }).map(({ id,name,email,role }) => ({ id,name,email,role }));
    const can_assign = req.user.kind !== 'staff' || (req.user.role === 'manager' && req.user.permissions?.includes('orders') && req.user.permissions?.includes('shipping'));
    res.json({ assignees, can_assign });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

router.get('/:id/fulfillments', auth, async (req, res) => {
  try {
    if (req.user.kind === 'staff' && !(req.user.permissions || []).includes('orders')) return res.status(403).json({ error: 'Order permission required' });
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const { rows: [order] } = await pool.query('SELECT id,items FROM orders WHERE id=$1 AND store_id=$2', [req.params.id, store.id]);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    const { rows } = await pool.query('SELECT * FROM order_fulfillments WHERE order_id=$1 AND store_id=$2 ORDER BY package_number', [order.id, store.id]);
    const lines = orderLines(order.items), totals = fulfillmentTotals(lines, rows);
    res.json({ fulfillments: rows, lines: lines.map((line, i) => ({ ...line, shipped_quantity: totals.shipped[i], delivered_quantity: totals.delivered[i], remaining_quantity: Math.max(0, line.quantity - totals.shipped[i]) })), all_shipped: totals.allShipped, all_delivered: totals.allDelivered });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/:id/fulfillments', auth, async (req, res) => {
  const client = await pool.connect();
  try {
    if (req.user.kind === 'staff' && (!(req.user.permissions || []).includes('orders') || !(req.user.permissions || []).includes('shipping'))) return res.status(403).json({ error: 'Order and shipping permissions required' });
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const courier = String(req.body.courier || '').trim().slice(0, 120), tracking = String(req.body.tracking_number || '').trim().slice(0, 160);
    const trackingUrl = String(req.body.tracking_url || '').trim().slice(0, 500);
    const costRaw = req.body.actual_shipping_cost;
    const actualCost = costRaw === undefined || costRaw === '' || costRaw === null ? null : Number(costRaw);
    if (!courier || !tracking) return res.status(400).json({ error: 'Courier and tracking number are required' });
    if (actualCost !== null && (!Number.isFinite(actualCost) || actualCost < 0 || actualCost > 100000000 || Math.round(actualCost * 100) !== actualCost * 100)) return res.status(400).json({ error: 'Actual shipping cost must be a non-negative amount with up to two decimal places' });
    if (trackingUrl && !/^https:\/\//i.test(trackingUrl)) return res.status(400).json({ error: 'Tracking URL must use HTTPS' });
    if (!Array.isArray(req.body.items) || !req.body.items.length) return res.status(400).json({ error: 'Select at least one item quantity for this package' });
    await client.query('BEGIN');
    const { rows: [order] } = await client.query('SELECT * FROM orders WHERE id=$1 AND store_id=$2 FOR UPDATE', [req.params.id, store.id]);
    if (!order) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Order not found' }); }
    if (!['confirmed','processing'].includes(order.status)) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Packages can only be created for confirmed or processing orders' }); }
    if (!(['paid','cod'].includes(order.payment_status) && (order.payment_method !== 'cod' || order.cod_verification_status === 'confirmed'))) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Payment must be settled, and COD must be verified, before dispatch' }); }
    const lines = orderLines(order.items);
    if (!lines.length || lines.some(line => !Number.isInteger(line.quantity) || line.quantity < 1)) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Order items do not contain valid quantities' }); }
    const { rows: existing } = await client.query('SELECT * FROM order_fulfillments WHERE order_id=$1 AND store_id=$2 FOR UPDATE', [order.id, store.id]);
    const totals = fulfillmentTotals(lines, existing), packageItems = [], seen = new Set();
    for (const item of req.body.items) {
      const index = Number(item.line_index), quantity = Number(item.quantity);
      if (!Number.isInteger(index) || index < 0 || index >= lines.length || !Number.isInteger(quantity) || quantity < 1 || seen.has(index)) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Package quantities must use unique valid order lines and positive whole numbers' }); }
      if (quantity > lines[index].quantity - totals.shipped[index]) { await client.query('ROLLBACK'); return res.status(409).json({ error: `Package quantity exceeds the remaining quantity for ${lines[index].name}` }); }
      seen.add(index); packageItems.push({ line_index: index, quantity });
    }
    const packageNumber = existing.reduce((max, item) => Math.max(max, Number(item.package_number) || 0), 0) + 1;
    const { rows: [fulfillment] } = await client.query(`INSERT INTO order_fulfillments(store_id,order_id,package_number,courier,tracking_number,tracking_url,items,actual_shipping_cost,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`, [store.id, order.id, packageNumber, courier, tracking, trackingUrl || null, JSON.stringify(packageItems), actualCost, req.user.id || null]);
    const newTotals = fulfillmentTotals(lines, [...existing, fulfillment]);
    await client.query(`UPDATE orders SET status=$3,tracking_number=CASE WHEN $3='shipped' THEN $4 ELSE tracking_number END,courier=CASE WHEN $3='shipped' THEN $5 ELSE courier END,shipped_at=CASE WHEN $3='shipped' THEN COALESCE(shipped_at,NOW()) ELSE shipped_at END,updated_at=NOW() WHERE id=$1 AND store_id=$2`, [order.id, store.id, newTotals.allShipped ? 'shipped' : 'processing', tracking, courier]);
    await orderEvents.record(client, { storeId: store.id, orderId: order.id, actor: req.user, eventType: 'package_shipped', title: `Package ${packageNumber} shipped`, detail: `${courier} · ${tracking}`, metadata: { fulfillment_id: fulfillment.id, items: packageItems } });
    await client.query('COMMIT');
    res.status(201).json({ fulfillment, all_shipped: newTotals.allShipped });
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); res.status(e.status || 500).json({ error: e.message }); }
  finally { client.release(); }
});

router.put('/:id/shipping-cost', auth, async (req, res) => {
  const client = await pool.connect();
  try {
    if (req.user.kind === 'staff' && (!(req.user.permissions || []).includes('orders') || !(req.user.permissions || []).includes('shipping'))) return res.status(403).json({ error: 'Order and shipping permissions required' });
    const store = await storeFor(req), cost = Number(req.body.actual_shipping_cost);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    if (!Number.isFinite(cost) || cost < 0 || cost > 100000000 || Math.round(cost * 100) !== cost * 100) return res.status(400).json({ error: 'Actual shipping cost must be a non-negative amount with up to two decimal places' });
    await client.query('BEGIN');
    const { rows: [order] } = await client.query('SELECT id FROM orders WHERE id=$1 AND store_id=$2 FOR UPDATE', [req.params.id, store.id]);
    if (!order) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Order not found' }); }
    if (req.body.fulfillment_id) {
      const { rows: [pkg] } = await client.query("UPDATE order_fulfillments SET actual_shipping_cost=$4,actual_shipping_cost_source='manual' WHERE id=$1 AND order_id=$2 AND store_id=$3 RETURNING *", [req.body.fulfillment_id, order.id, store.id, cost]);
      if (!pkg) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Package not found' }); }
      await client.query('COMMIT'); return res.json({ fulfillment: pkg });
    }
    const { rows: [packageState] } = await client.query('SELECT COUNT(*)::int AS count FROM order_fulfillments WHERE order_id=$1 AND store_id=$2', [order.id, store.id]);
    if (packageState.count) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Enter actual shipping cost against each package for this order' }); }
      const { rows: [updated] } = await client.query("UPDATE orders SET actual_shipping_cost=$3,actual_shipping_cost_source='manual',updated_at=NOW() WHERE id=$1 AND store_id=$2 RETURNING id,actual_shipping_cost", [order.id, store.id, cost]);
    await client.query('COMMIT'); res.json({ order: updated });
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); res.status(500).json({ error: e.message }); }
  finally { client.release(); }
});

router.post('/:id/fulfillments/:fulfillmentId/delivered', auth, async (req, res) => {
  const client = await pool.connect();
  try {
    if (req.user.kind === 'staff' && (!(req.user.permissions || []).includes('orders') || !(req.user.permissions || []).includes('shipping'))) return res.status(403).json({ error: 'Order and shipping permissions required' });
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    await client.query('BEGIN');
    const { rows: [order] } = await client.query('SELECT id,items,status FROM orders WHERE id=$1 AND store_id=$2 FOR UPDATE', [req.params.id, store.id]);
    if (!order) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Order not found' }); }
    const { rows: [fulfillment] } = await client.query('UPDATE order_fulfillments SET status=\'delivered\',delivered_at=COALESCE(delivered_at,NOW()) WHERE id=$1 AND order_id=$2 AND store_id=$3 RETURNING *', [req.params.fulfillmentId, order.id, store.id]);
    if (!fulfillment) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Package not found' }); }
    const { rows } = await client.query('SELECT * FROM order_fulfillments WHERE order_id=$1 AND store_id=$2', [order.id, store.id]);
    const lines = orderLines(order.items), totals = fulfillmentTotals(lines, rows), nextStatus = totals.allDelivered ? 'delivered' : totals.allShipped ? 'shipped' : 'processing';
    await client.query('UPDATE orders SET status=$3,updated_at=NOW() WHERE id=$1 AND store_id=$2', [order.id, store.id, nextStatus]);
    await orderEvents.record(client, { storeId: store.id, orderId: order.id, actor: req.user, eventType: 'package_delivered', title: `Package ${fulfillment.package_number} delivered`, detail: `${fulfillment.courier} · ${fulfillment.tracking_number}`, metadata: { fulfillment_id: fulfillment.id, order_status: nextStatus } });
    await client.query('COMMIT');
    res.json({ fulfillment: { ...fulfillment, status: 'delivered' }, order_status: nextStatus });
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); res.status(500).json({ error: e.message }); }
  finally { client.release(); }
});

router.get('/:id/fulfillment-exceptions', auth, async (req, res) => {
  try {
    if (req.user.kind === 'staff' && !(req.user.permissions || []).includes('orders')) return res.status(403).json({ error: 'Order permission required' });
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const { rows: [order] } = await pool.query('SELECT id FROM orders WHERE id=$1 AND store_id=$2', [req.params.id, store.id]);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    const { rows } = await pool.query('SELECT * FROM fulfillment_exceptions WHERE order_id=$1 AND store_id=$2 ORDER BY created_at DESC,id DESC', [order.id, store.id]);
    res.json({ exceptions: rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/:id/fulfillments/:fulfillmentId/exceptions', auth, async (req, res) => {
  const client = await pool.connect();
  try {
    if (req.user.kind === 'staff' && (!(req.user.permissions || []).includes('orders') || !(req.user.permissions || []).includes('shipping'))) return res.status(403).json({ error: 'Order and shipping permissions required' });
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const eventType = String(req.body.event_type || ''), action = String(req.body.action || ''), note = String(req.body.note || '').trim();
    const eventTypes = ['delivery_failed','customer_unreachable','address_issue','customer_refused'];
    const actions = ['contact_customer','retry_delivery','address_correction','rto_initiated'];
    if (!eventTypes.includes(eventType) || !actions.includes(action)) return res.status(400).json({ error: 'Choose a valid delivery exception and follow-up action' });
    if (!note || note.length > 1000) return res.status(400).json({ error: 'Add a follow-up note up to 1,000 characters' });
    let followUpAt = null;
    if (req.body.follow_up_at) { const parsed = new Date(req.body.follow_up_at); if (!Number.isFinite(parsed.getTime())) return res.status(400).json({ error: 'Choose a valid follow-up date' }); followUpAt = parsed.toISOString(); }
    await client.query('BEGIN');
    const { rows: [pkg] } = await client.query('SELECT id,package_number,status,tracking_number,courier FROM order_fulfillments WHERE id=$1 AND order_id=$2 AND store_id=$3 FOR UPDATE', [req.params.fulfillmentId, req.params.id, store.id]);
    if (!pkg) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Package not found' }); }
    if (pkg.status === 'delivered') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Delivered packages cannot receive delivery exceptions' }); }
    const { rows: [entry] } = await client.query(`INSERT INTO fulfillment_exceptions(store_id,order_id,fulfillment_id,event_type,action,note,follow_up_at,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [store.id, req.params.id, pkg.id, eventType, action, note, followUpAt, req.user.id || null]);
    await orderEvents.record(client, { storeId: store.id, orderId: Number(req.params.id), actor: req.user, eventType: 'delivery_exception', title: `Package ${pkg.package_number}: ${eventType.replace(/_/g,' ')}`, detail: `${action.replace(/_/g,' ')} — ${note}`, metadata: { fulfillment_id: pkg.id, tracking_number: pkg.tracking_number, follow_up_at: followUpAt } });
    await client.query('COMMIT');
    res.status(201).json({ exception: entry, message: 'Delivery exception and follow-up recorded.' });
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); res.status(500).json({ error: e.message }); }
  finally { client.release(); }
});

router.get('/:id', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });

    const { rows } = await pool.query(`SELECT o.*,s.name AS assigned_staff_name,s.email AS assigned_staff_email
      FROM orders o LEFT JOIN store_staff s ON s.id=o.assigned_staff_id AND s.store_id=o.store_id
      WHERE o.id=$1 AND o.store_id=$2`, [req.params.id, store.id]);
    if (!rows.length) return res.status(404).json({ error: 'Order not found' });
    res.json({ order: rows[0] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/:id/assignment', auth, async (req, res) => {
  const client = await pool.connect();
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    if (req.user.kind === 'staff' && !(req.user.role === 'manager' && req.user.permissions?.includes('orders') && req.user.permissions?.includes('shipping'))) return res.status(403).json({ error: 'Only a manager with order and shipping permissions can assign fulfillment.' });
    const rawId = req.body.staff_id;
    const staffId = rawId === null || rawId === '' ? null : Number(rawId);
    if (staffId !== null && (!Number.isSafeInteger(staffId) || staffId < 1)) return res.status(400).json({ error: 'Choose a valid staff member or unassign this order' });
    await client.query('BEGIN');
    const { rows: [order] } = await client.query('SELECT id,assigned_staff_id FROM orders WHERE id=$1 AND store_id=$2 FOR UPDATE', [req.params.id, store.id]);
    if (!order) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Order not found' }); }
    let assignee = null;
    if (staffId !== null) {
      const { rows: [member] } = await client.query('SELECT id,name,email,role,permissions FROM store_staff WHERE id=$1 AND store_id=$2 AND active=true FOR UPDATE', [staffId, store.id]);
      if (!member) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Choose an active staff member from this store' }); }
      const defaults = { manager: ['orders','shipping'], operator: ['orders','shipping'], support: ['orders'] };
      const caps = Array.isArray(member.permissions) && member.permissions.length ? member.permissions : (defaults[member.role] || []);
      if (!caps.includes('orders') || !caps.includes('shipping')) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'The selected staff member needs both order and shipping permissions' }); }
      assignee = member;
    }
    if ((order.assigned_staff_id == null && staffId === null) || Number(order.assigned_staff_id) === staffId) {
      await client.query('COMMIT');
      return res.json({ assignment: { staff_id: staffId, staff_name: assignee?.name || null, staff_email: assignee?.email || null }, message: 'Assignment is unchanged.' });
    }
    const { rows: [updated] } = await client.query(`UPDATE orders SET assigned_staff_id=$3,assigned_at=CASE WHEN $3::int IS NULL THEN NULL ELSE NOW() END,assigned_by=$4,updated_at=NOW()
      WHERE id=$1 AND store_id=$2 RETURNING id,assigned_staff_id,assigned_at`, [order.id, store.id, staffId, req.user.id || null]);
    await orderEvents.record(client, { storeId: store.id, orderId: order.id, actor: req.user, eventType: 'fulfillment_assigned', title: assignee ? `Fulfillment assigned to ${assignee.name}` : 'Fulfillment assignment cleared', detail: assignee ? `${assignee.email} (${assignee.role})` : 'Order is unassigned.', metadata: { from_staff_id: order.assigned_staff_id, to_staff_id: staffId } });
    await client.query('COMMIT');
    res.json({ assignment: { ...updated, staff_name: assignee?.name || null, staff_email: assignee?.email || null }, message: assignee ? `Assigned to ${assignee.name}.` : 'Order unassigned.' });
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); res.status(e.status || 500).json({ error: e.message }); }
  finally { client.release(); }
});

router.get('/:id/events', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const orderId = Number(req.params.id);
    const { rows: [order] } = await pool.query('SELECT id FROM orders WHERE id=$1 AND store_id=$2', [orderId, store.id]);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    res.json({ events: await orderEvents.list(pool, store.id, orderId) });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

router.post('/:id/notes', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const note = String(req.body.note || '').trim();
    if (!note || note.length > 2000) return res.status(400).json({ error: 'Enter an internal note up to 2,000 characters' });
    const { rows: [order] } = await pool.query('SELECT id FROM orders WHERE id=$1 AND store_id=$2', [req.params.id, store.id]);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    await orderEvents.record(pool, { storeId: store.id, orderId: order.id, actor: req.user, eventType: 'merchant_note', title: 'Internal note added', detail: note });
    res.status(201).json({ message: 'Internal note saved', events: await orderEvents.list(pool, store.id, order.id) });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

router.post('/:id/communications', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const channel = String(req.body.channel || ''), outcome = String(req.body.outcome || ''), note = String(req.body.note || '').trim();
    if (!['phone','whatsapp','email','sms','other'].includes(channel)) return res.status(400).json({ error: 'Choose a valid contact channel' });
    if (!['reached','message_sent','no_answer','attempted'].includes(outcome)) return res.status(400).json({ error: 'Choose a valid contact outcome' });
    if (note.length > 1000) return res.status(400).json({ error: 'Contact note must be 1,000 characters or fewer' });
    const { rows: [order] } = await pool.query('SELECT id FROM orders WHERE id=$1 AND store_id=$2', [req.params.id, store.id]);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    const label = outcome.replace(/_/g, ' ');
    await orderEvents.record(pool, { storeId: store.id, orderId: order.id, actor: req.user, eventType: 'customer_contact', title: `${channel.charAt(0).toUpperCase() + channel.slice(1)} contact: ${label}`, detail: note || null, metadata: { channel, outcome } });
    res.status(201).json({ message: 'Customer contact logged', events: await orderEvents.list(pool, store.id, order.id) });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

router.post('/:id/cod-verification', auth, async (req, res) => {
  const client = await pool.connect();
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const action = String(req.body.action || '');
    const note = String(req.body.note || '').trim().slice(0, 500);
    if (!['confirmed','rejected'].includes(action)) return res.status(400).json({ error: 'Choose confirmed or rejected' });
    if (action === 'rejected' && !note) return res.status(400).json({ error: 'Add the reason the customer declined COD' });
    await client.query('BEGIN');
    const { rows: [order] } = await client.query('SELECT * FROM orders WHERE id=$1 AND store_id=$2 FOR UPDATE', [req.params.id, store.id]);
    if (!order) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Order not found' }); }
    if (order.payment_method !== 'cod' || order.payment_status !== 'cod') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'COD verification only applies to cash-on-delivery orders' }); }
    if (order.status === 'cancelled') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Cancelled orders cannot be COD verified' }); }
    if (['shipped','delivered','returned'].includes(order.status)) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'COD verification must happen before dispatch' }); }
    if (order.cod_verification_status === 'rejected') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'This COD order was declined and cancelled' }); }
    if (action === 'rejected') {
      await inventory.restockForOrder(client, order.id);
      const { rows: [updated] } = await client.query(`UPDATE orders SET status='cancelled',cod_verification_status='rejected',cod_verification_note=$3,updated_at=NOW()
        WHERE id=$1 AND store_id=$2 RETURNING *`, [order.id, store.id, note]);
      await orderEvents.record(client, { storeId: store.id, orderId: order.id, actor: req.user, eventType: 'cod_declined', title: 'COD order declined and cancelled', detail: note });
      await client.query('COMMIT');
      return res.json({ order: updated, message: 'COD declined. Order cancelled and inventory restored.' });
    }
    const { rows: [updated] } = await client.query(`UPDATE orders SET cod_verification_status='confirmed',cod_verified_at=COALESCE(cod_verified_at,NOW()),cod_verification_note=COALESCE(NULLIF($3,''),cod_verification_note),updated_at=NOW()
      WHERE id=$1 AND store_id=$2 RETURNING *`, [order.id, store.id, note]);
    await orderEvents.record(client, { storeId: store.id, orderId: order.id, actor: req.user, eventType: 'cod_confirmed', title: 'COD order confirmed', detail: note || 'Customer confirmed the cash-on-delivery order.' });
    await client.query('COMMIT');
    return res.json({ order: updated, message: 'COD order confirmed by customer.' });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    return res.status(e.status || 500).json({ error: e.message });
  } finally { client.release(); }
});

// Cancel before dispatch without deleting ledger history. Captured Razorpay orders
// receive a durable refund work item; COD orders are simply cancelled and restocked.
router.post('/:id/cancel', auth, async (req, res) => {
  const client = await pool.connect();
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const reason = String(req.body.reason || '').trim().slice(0, 500);
    if (!reason) return res.status(400).json({ error: 'Enter a cancellation reason' });
    await client.query('BEGIN');
    const { rows: [order] } = await client.query('SELECT * FROM orders WHERE id=$1 AND store_id=$2 FOR UPDATE', [req.params.id, store.id]);
    if (!order) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Order not found' }); }
    if (order.status === 'cancelled') {
      const { rows: [existing] } = await client.query("SELECT id,status,provider_refund_status FROM return_requests WHERE order_id=$1 AND store_id=$2", [order.id, store.id]);
      await client.query('COMMIT');
      const retryReturnId = existing && ['refund_pending','refund_failed'].includes(existing.status) ? existing.id : null;
      return res.json({ order, refund_return_id: retryReturnId, message: 'Order is already cancelled' });
    }
    const { rows: [packageState] } = await client.query('SELECT COUNT(*)::int AS count FROM order_fulfillments WHERE order_id=$1 AND store_id=$2', [order.id, store.id]);
    if (packageState.count > 0) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'This order has shipped package quantities and cannot be cancelled. Use the returns workflow after shipment.' }); }
    if (!['new', 'pending', 'confirmed', 'processing', 'on_hold'].includes(order.status) || order.tracking_number) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Orders can only be cancelled before dispatch. Use the returns workflow after shipment.' });
    }
    const isCapturedRazorpay = order.payment_method === 'razorpay' && order.payment_status === 'paid' && order.razorpay_payment_id;
    const isCod = order.payment_method === 'cod' && order.payment_status === 'cod';
    const isUnpaidUntouched = order.payment_method === 'razorpay' && order.payment_status === 'unpaid' && !order.razorpay_order_id;
    if (!isCapturedRazorpay && !isCod && !isUnpaidUntouched) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Payment is pending or failed with a provider attempt. Resolve the payment state before cancellation.' });
    }
    let refundReturnId = null;
    if (isCapturedRazorpay) {
      const { rows: [returnRequest] } = await client.query(`INSERT INTO return_requests(store_id,order_id,reason,customer_note,refund_amount,status,received_at)
        VALUES($1,$2,$3,$4,$5,'refund_pending',NOW()) RETURNING id`,
        [store.id, order.id, `Order cancellation: ${reason}`.slice(0, 120), 'Merchant cancelled before dispatch; full Razorpay refund required.', Number(order.total_amount) || 0]);
      refundReturnId = returnRequest.id;
      await orderEvents.record(client, { storeId: store.id, orderId: order.id, actor: req.user, eventType: 'refund_pending', title: 'Cancellation refund queued', detail: 'Full Razorpay refund is pending provider settlement.', metadata: { return_id: refundReturnId, amount: Number(order.total_amount) || 0 } });
    }
    if (isCod || isCapturedRazorpay) await inventory.restockForOrder(client, order.id);
    const { rows: [updated] } = await client.query(`UPDATE orders SET status='cancelled',updated_at=NOW() WHERE id=$1 AND store_id=$2 RETURNING *`, [order.id, store.id]);
    await orderEvents.record(client, { storeId: store.id, orderId: order.id, actor: req.user, eventType: 'order_cancelled', title: 'Order cancelled before dispatch', detail: reason, metadata: { payment_method: order.payment_method } });
    await client.query('COMMIT');
    return res.json({ order: updated, refund_return_id: refundReturnId, message: refundReturnId ? 'Order cancelled. Razorpay refund is ready to issue.' : 'Order cancelled.' });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    if (e.code === '23505') return res.status(409).json({ error: 'A return or refund already exists for this order. Review it in Returns & refunds.' });
    return res.status(e.status || 500).json({ error: e.message });
  } finally { client.release(); }
});

router.put('/:id/status', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });

    const { status, tracking_number, courier } = req.body;
    const valid = Object.keys(ORDER_STATUS_TRANSITIONS);
    if (!valid.includes(status)) return res.status(400).json({ error: 'Invalid status' });
    if (status === 'cancelled') return res.status(409).json({ error: 'Use the dedicated order cancellation action so payment and stock are handled safely.' });

    // Status change and stock move together: cancelling returns stock, un-cancelling a paid/COD order takes it again.
    const client = await pool.connect();
    let rows, prev, lowStock = [];
    try {
      await client.query('BEGIN');
      ({ rows: [prev] } = await client.query('SELECT status, tracking_number, payment_status, payment_method, cod_verification_status FROM orders WHERE id=$1 AND store_id=$2 FOR UPDATE', [req.params.id, store.id]));
      if (!prev) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Order not found' }); }
      if (['shipped','delivered'].includes(status)) {
        const { rows: [packageState] } = await client.query('SELECT COUNT(*)::int AS count FROM order_fulfillments WHERE order_id=$1 AND store_id=$2', [req.params.id, store.id]);
        if (packageState.count > 0) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'This order uses package fulfillment. Update individual packages so quantities and delivery status stay accurate.' }); }
      }
      if (prev.status === 'cancelled' && status !== 'cancelled') {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Cancelled orders cannot be reopened. Create a new order to fulfill this purchase.' });
      }
      if (['processing','shipped'].includes(status) && prev.payment_method === 'cod' && prev.cod_verification_status !== 'confirmed') {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Confirm the COD order with the customer before packing or dispatch.' });
      }
      const awb = tracking_number ? shipping.cleanAwb(tracking_number) : null;
      const currentStatus = ORDER_STATUS_TRANSITIONS[prev.status] ? prev.status : 'new';
      if (status !== currentStatus && !ORDER_STATUS_TRANSITIONS[currentStatus].includes(status)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: `Order cannot move from ${currentStatus} to ${status}` });
      }
      if (status === 'shipped' && !(awb || prev.tracking_number)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Add a tracking number before marking this order shipped' });
      }
      if (status === 'delivered' && currentStatus !== 'shipped') {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Mark the order shipped before marking it delivered' });
      }
      const ship = awb ? await shipping.settingsFor(store.id, client) : null;
      ({ rows } = await client.query(
        `UPDATE orders SET status=$3::text, tracking_number=COALESCE($4, tracking_number), courier=COALESCE($5, courier), tracking_url=COALESCE($6, tracking_url),
           shipped_at=CASE WHEN $3::text IN ('shipped','delivered') THEN COALESCE(shipped_at, NOW()) ELSE shipped_at END,
           delivered_at=CASE WHEN $3::text='delivered' THEN COALESCE(delivered_at, NOW()) ELSE delivered_at END, updated_at=NOW()
         WHERE id=$1 AND store_id=$2 RETURNING *`,
        [req.params.id, store.id, status, awb, awb ? (courier || ship.courier_name) : (courier || null), awb ? shipping.trackingUrl(ship, awb) : null]
      ));
      if (rows.length && prev.status !== status) await orderEvents.record(client, { storeId: store.id, orderId: rows[0].id, actor: req.user, eventType: 'status_changed', title: `Order marked ${status}`, detail: status === 'shipped' ? `Courier: ${rows[0].courier || '—'}; tracking: ${rows[0].tracking_number || '—'}` : null, metadata: { from: prev.status, to: status } });
      if (rows.length && (status === 'cancelled' || status === 'returned')) await inventory.restockForOrder(client, rows[0].id);
      // Only orders coming back from cancelled/returned take stock again (older orders predate stock tracking).
      else if (rows.length && prev && ['cancelled', 'returned'].includes(prev.status) && ['confirmed', 'processing', 'shipped', 'delivered'].includes(status) && ['paid', 'cod'].includes(rows[0].payment_status))
        lowStock = await inventory.deductForOrder(client, rows[0].id, { allowNegative: true });
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    finally { client.release(); }
    if (!rows.length) return res.status(404).json({ error: 'Order not found' });
    waSender.notifyLowStock(store.id, lowStock);

    // Shipped / delivered: WhatsApp the customer once, when the status actually changes.
    let whatsappResult = [];
    if ((status === 'shipped' || status === 'delivered') && prev.status !== status) {
      const { rows: [shop] } = await pool.query('SELECT store_name FROM stores WHERE id=$1', [store.id]);
      whatsappResult = await waSender.notifyShipment(store.id, rows[0], shop, status);
    }

    res.json({ order: rows[0], whatsapp: whatsappResult, message: `Order updated to ${status}` });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

router.get('/:id/invoice', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });

    const { rows } = await pool.query(
      `SELECT o.*, s.store_name, s.gst_number, s.address, s.state FROM orders o JOIN stores s ON s.id=o.store_id WHERE o.id=$1 AND o.store_id=$2`,
      [req.params.id, store.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Order not found' });
    res.json({ invoice: rows[0] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Bulk Cancel & Delete Orders (cascades across invoices, packaging, shipping, items, payments) ──
async function handleBulkDeleteOrders(req, res) {
  const client = await pool.connect();
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });

    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : (Array.isArray(req.body?.order_ids) ? req.body.order_ids : []);
    const ids = rawIds.map(Number).filter(n => Number.isSafeInteger(n) && n > 0).slice(0, 1000);
    if (!ids.length) return res.status(400).json({ error: 'Select at least one valid order to cancel and delete' });

    await client.query('BEGIN');
    const { rows: orders } = await client.query(
      'SELECT * FROM orders WHERE id = ANY($1) AND store_id = $2 FOR UPDATE',
      [ids, store.id]
    );
    if (!orders.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'No matching orders found for this store' });
    }
    const { rows: packaged } = await client.query('SELECT DISTINCT order_id FROM order_fulfillments WHERE store_id=$1 AND order_id=ANY($2)', [store.id, orders.map(o => o.id)]);
    const packagedIds = new Set(packaged.map(row => Number(row.order_id)));

    const protectedOrders = orders.filter(o => !orderCanBeDeleted(o) || packagedIds.has(Number(o.id)));
    if (protectedOrders.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'Only untouched unpaid Razorpay orders that are pending or cancelled can be permanently deleted. Orders with package tracking or paid, COD, shipped, delivered, and returned orders must stay in the order ledger.',
        protected_orders: protectedOrders.map(o => ({ id: o.id, order_number: o.order_number, status: o.status, payment_method: o.payment_method, payment_status: o.payment_status }))
      });
    }

    const matchedIds = orders.map(o => o.id);

    // 1. Restock inventory for deducted orders
    for (const o of orders) {
      if (o.status !== 'cancelled') {
        try {
          await inventory.restockForOrder(client, o.id);
        } catch (err) {
          console.warn('[Orders] Restock on bulk delete warning:', err.message);
        }
      }
    }

    // 2. Cascade delete all linked records (invoices, shipping/packaging records, reviews, loyalty, items)
    await client.query('DELETE FROM returns WHERE order_id = ANY($1)', [matchedIds]);
    await client.query('DELETE FROM reviews WHERE order_id = ANY($1)', [matchedIds]);
    await client.query('DELETE FROM loyalty_points WHERE order_id = ANY($1)', [matchedIds]);
    await client.query('DELETE FROM inventory_log WHERE order_id = ANY($1)', [matchedIds]);
    await client.query('DELETE FROM invoices WHERE order_id = ANY($1)', [matchedIds]);
    await client.query('DELETE FROM payments WHERE order_id = ANY($1)', [matchedIds]);
    await client.query('DELETE FROM order_items WHERE order_id = ANY($1)', [matchedIds]);

    try { await client.query('DELETE FROM packaging_manifests WHERE order_id = ANY($1)', [matchedIds]); } catch (_) {}
    try { await client.query('DELETE FROM shipments WHERE order_id = ANY($1)', [matchedIds]); } catch (_) {}
    try { await client.query('DELETE FROM smeram_invoices WHERE order_id = ANY($1)', [matchedIds]); } catch (_) {}
    await client.query('DELETE FROM order_events WHERE store_id=$1 AND order_id = ANY($2)', [store.id, matchedIds]);

    // 3. Delete from orders table
    const { rowCount } = await client.query('DELETE FROM orders WHERE id = ANY($1) AND store_id = $2', [matchedIds, store.id]);

    await client.query('COMMIT');
    res.json({
      success: true,
      deleted_count: rowCount,
      deleted_ids: matchedIds,
      message: `${rowCount} order(s) cancelled and completely deleted (including packaging, invoice, and shipping records).`
    });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
}

router.post('/bulk-delete', auth, handleBulkDeleteOrders);
router.delete('/bulk-delete', auth, handleBulkDeleteOrders);

// ── Cancel & Delete Single Order (cascades across invoices, packaging, shipping, items, payments) ──
router.delete('/:id', auth, async (req, res) => {
  const client = await pool.connect();
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });

    const orderId = Number(req.params.id);
    if (!Number.isSafeInteger(orderId) || orderId <= 0) return res.status(400).json({ error: 'Invalid order ID' });

    await client.query('BEGIN');
    const { rows: [order] } = await client.query(
      'SELECT * FROM orders WHERE id=$1 AND store_id=$2 FOR UPDATE',
      [orderId, store.id]
    );
    if (!order) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Order not found' });
    }

    const { rows: [packageState] } = await client.query('SELECT COUNT(*)::int AS count FROM order_fulfillments WHERE order_id=$1 AND store_id=$2', [order.id, store.id]);

    if (!orderCanBeDeleted(order) || packageState.count > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'Only untouched unpaid Razorpay orders that are pending or cancelled can be permanently deleted. Orders with package tracking or paid, COD, shipped, delivered, and returned orders must stay in the order ledger.',
        order: { id: order.id, order_number: order.order_number, status: order.status, payment_method: order.payment_method, payment_status: order.payment_status }
      });
    }

    // 1. Restock inventory if not already cancelled
    if (order.status !== 'cancelled') {
      try {
        await inventory.restockForOrder(client, order.id);
      } catch (err) {
        console.warn('[Orders] Restock on delete warning:', err.message);
      }
    }

    // 2. Cascade delete all linked records (invoices, shipping, packaging, payments, items)
    await client.query('DELETE FROM returns WHERE order_id = $1', [orderId]);
    await client.query('DELETE FROM reviews WHERE order_id = $1', [orderId]);
    await client.query('DELETE FROM loyalty_points WHERE order_id = $1', [orderId]);
    await client.query('DELETE FROM inventory_log WHERE order_id = $1', [orderId]);
    await client.query('DELETE FROM invoices WHERE order_id = $1', [orderId]);
    await client.query('DELETE FROM payments WHERE order_id = $1', [orderId]);
    await client.query('DELETE FROM order_items WHERE order_id = $1', [orderId]);

    try { await client.query('DELETE FROM packaging_manifests WHERE order_id = $1', [orderId]); } catch (_) {}
    try { await client.query('DELETE FROM shipments WHERE order_id = $1', [orderId]); } catch (_) {}
    try { await client.query('DELETE FROM smeram_invoices WHERE order_id = $1', [orderId]); } catch (_) {}
    await client.query('DELETE FROM order_events WHERE store_id=$1 AND order_id=$2', [store.id, orderId]);

    // 3. Delete from orders table
    await client.query('DELETE FROM orders WHERE id = $1 AND store_id = $2', [orderId, store.id]);

    await client.query('COMMIT');
    res.json({
      success: true,
      message: `Order #${order.order_number || orderId} was cancelled and completely deleted (including packaging, invoice, and shipping records).`,
      deleted_id: orderId
    });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

module.exports = router;
