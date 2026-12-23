const router    = require('express').Router();
const pool      = require('../db');
const adminAuth = require('../middleware/adminAuth');
const { renderStore } = require('../store-renderer');

router.get('/support/cases',adminAuth,async(req,res)=>{
  try{const status=String(req.query.status||'').trim(),q=String(req.query.q||'').trim().slice(0,120);if(status&&!['open','in_progress','waiting','resolved','closed'].includes(status))return res.status(400).json({error:'Invalid status'});const {rows}=await pool.query(`SELECT c.*,s.store_name,m.name AS merchant_name,m.email AS merchant_email,(SELECT COUNT(*) FROM support_case_messages x WHERE x.case_id=c.id)::int AS reply_count FROM support_cases c LEFT JOIN stores s ON s.id=c.store_id LEFT JOIN merchants m ON m.id=s.merchant_id WHERE ($1='' OR c.status=$1) AND ($2='' OR c.subject ILIKE $3 OR c.description ILIKE $3 OR s.store_name ILIKE $3 OR m.email ILIKE $3) ORDER BY CASE c.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,c.updated_at DESC LIMIT 200`,[status,q,'%'+q+'%']);res.json({cases:rows});}catch(e){res.status(500).json({error:'Unable to load support cases'});}
});

router.get('/support/cases/:id/messages',adminAuth,async(req,res)=>{try{const {rows}=await pool.query('SELECT * FROM support_case_messages WHERE case_id=$1 ORDER BY created_at,id',[req.params.id]);res.json({messages:rows});}catch(e){res.status(500).json({error:'Unable to load case history'});}});
router.post('/support/cases/:id/messages',adminAuth,async(req,res)=>{try{const message=String(req.body.message||'').trim().slice(0,5000);if(!message)return res.status(400).json({error:'Enter a reply'});const {rows:[c]}=await pool.query('SELECT id FROM support_cases WHERE id=$1',[req.params.id]);if(!c)return res.status(404).json({error:'Case not found'});const {rows}=await pool.query("INSERT INTO support_case_messages(case_id,actor_role,actor_id,message) VALUES($1,'admin',$2,$3) RETURNING *",[c.id,req.user.id||null,message]);await pool.query("UPDATE support_cases SET status='in_progress',updated_at=NOW() WHERE id=$1",[c.id]);res.status(201).json({message:rows[0]});}catch(e){res.status(500).json({error:'Unable to save reply'});}});
router.patch('/support/cases/:id',adminAuth,async(req,res)=>{try{const status=String(req.body.status||'');if(!['open','in_progress','waiting','resolved','closed'].includes(status))return res.status(400).json({error:'Invalid case status'});const {rows}=await pool.query('UPDATE support_cases SET status=$1,updated_at=NOW() WHERE id=$2 RETURNING *',[status,req.params.id]);if(!rows.length)return res.status(404).json({error:'Case not found'});res.json({case:rows[0]});}catch(e){res.status(500).json({error:'Unable to update case'});}});

// GET /api/admin/stores?status=draft|published|live
router.get('/stores', adminAuth, async (req, res) => {
  try {
    const status = req.query.status;
    const needs = req.query.needs;
    const search = String(req.query.q || '').trim().slice(0, 120);
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    if (status && !['draft','published','live','suspended'].includes(status))
      return res.status(400).json({ error: 'Invalid store status filter' });
    if (needs && needs !== 'empty_catalog') return res.status(400).json({ error: 'Invalid store issue filter' });
    const params = [limit, (page - 1) * limit];
    const clauses = [];
    if (status) { params.push(status); clauses.push(`s.status=$${params.length}`); }
    if (needs === 'empty_catalog') clauses.push(`s.status IN ('published','live') AND NOT EXISTS (SELECT 1 FROM products ep WHERE ep.store_id=s.id AND ep.active=true)`);
    if (search) { params.push(`%${search}%`); clauses.push(`(s.store_name ILIKE $${params.length} OR s.slug ILIKE $${params.length} OR m.name ILIKE $${params.length} OR m.email ILIKE $${params.length})`); }
    const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
    const { rows } = await pool.query(`
      SELECT s.id, s.store_name, s.slug, s.custom_domain, s.status, s.theme_name,
             s.created_at, s.published_at, m.name AS merchant_name, m.email AS merchant_email,
             COUNT(DISTINCT p.id)::int AS product_count, COUNT(DISTINCT o.id)::int AS order_count
      FROM stores s JOIN merchants m ON m.id=s.merchant_id
      LEFT JOIN products p ON p.store_id=s.id AND p.active=true
      LEFT JOIN orders   o ON o.store_id=s.id
      ${where} GROUP BY s.id, m.name, m.email
      ORDER BY s.created_at DESC LIMIT $1 OFFSET $2`, params);
    const { rows: [t] } = await pool.query(`
      SELECT COUNT(*)::int total,
             COUNT(*) FILTER (WHERE status='draft')::int draft,
             COUNT(*) FILTER (WHERE status='published')::int published,
             COUNT(*) FILTER (WHERE status='live')::int live,
             COUNT(*) FILTER (WHERE status='suspended')::int suspended FROM stores`);
    res.json({ stores: rows, summary: t, pagination: { page, limit } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/ops-queue — platform-wide onboarding, billing, and catalog follow-up.
router.get('/ops-queue', adminAuth, async (req, res) => {
  try {
    const { rows: [queue] } = await pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM stores WHERE status='draft') AS draft_stores,
        (SELECT COUNT(*)::int FROM stores WHERE status='suspended') AS suspended_stores,
        (SELECT COUNT(*)::int FROM stores WHERE (billing_status='trial' AND trial_ends_at IS NOT NULL AND trial_ends_at<=NOW())
          OR (billing_status='past_due' AND billing_due_at IS NOT NULL AND billing_due_at<=NOW())) AS overdue_billing,
        (SELECT COUNT(*)::int FROM stores s WHERE s.status IN ('published','live')
          AND NOT EXISTS (SELECT 1 FROM products p WHERE p.store_id=s.id AND p.active=true)) AS empty_catalogs,
        (SELECT COUNT(*)::int FROM orders WHERE payment_status='failed' AND status NOT IN ('cancelled','returned')) AS failed_payments`);
    res.json({ queue });
  } catch (e) { res.status(500).json({ error: 'Unable to load platform operations queue' }); }
});

// GET /api/admin/failed-payments — recent actionable payment failures across stores.
router.get('/failed-payments', adminAuth, async (req, res) => {
  try {
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    const { rows } = await pool.query(`
      SELECT o.id AS order_id,o.order_number,o.customer_name,o.customer_email,
             o.total_amount,o.payment_method,o.payment_status,o.payment_failure,
             o.updated_at AS failed_at,s.id AS store_id,s.store_name,s.slug,
             m.name AS merchant_name,m.email AS merchant_email
      FROM orders o JOIN stores s ON s.id=o.store_id JOIN merchants m ON m.id=s.merchant_id
      WHERE o.payment_status='failed' AND o.status NOT IN ('cancelled','returned')
      ORDER BY o.updated_at DESC,o.id DESC LIMIT $1`, [limit]);
    res.json({ payments: rows });
  } catch (e) { res.status(500).json({ error: 'Unable to load failed payments' }); }
});

router.get('/stores/:id/events', adminAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid store id' });
    const { rows: storeRows } = await pool.query('SELECT id FROM stores WHERE id=$1', [id]);
    if (!storeRows.length) return res.status(404).json({ error: 'Store not found' });
    const { rows } = await pool.query(`SELECT e.id,e.previous_status,e.new_status,e.reason,e.created_at,m.name AS actor_name,m.email AS actor_email
      FROM admin_store_events e LEFT JOIN merchants m ON m.id=e.actor_id WHERE e.store_id=$1 ORDER BY e.created_at DESC,e.id DESC LIMIT 100`, [id]);
    res.json({ events: rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Admin-only preview of either the current draft or published snapshot.
router.get('/stores/:id/preview', adminAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid store id' });
    const version = req.query.version === 'published' ? 'published' : 'draft';
    const { rows } = await pool.query('SELECT * FROM stores WHERE id=$1', [id]);
    if (!rows.length) return res.status(404).json({ error: 'Store not found' });
    const store = rows[0];
    let data;
    if (version === 'published') {
      if (!store.published_snapshot) return res.status(409).json({ error: 'This store has no published snapshot' });
      data = store.published_snapshot;
    } else {
      const [products, pages] = await Promise.all([
        pool.query('SELECT * FROM products WHERE store_id=$1 AND active=true ORDER BY featured DESC,created_at DESC', [id]),
        pool.query('SELECT * FROM store_pages WHERE store_id=$1 ORDER BY sort_order,id', [id])
      ]);
      data = { store, theme_config: store.theme_config || {}, products: products.rows, pages: pages.rows };
    }
    res.set('Cache-Control', 'no-store').type('html').send(renderStore(data, { showContact: true }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// PUT /api/admin/stores/:id/status  — admin approves published → live
router.put('/stores/:id/status', adminAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    const requestedStatus = req.body.status;
    const reason = String(req.body.reason || '').trim().slice(0, 2000);
    if (!['draft','published','live','suspended','reactivate'].includes(requestedStatus))
      return res.status(400).json({ error: 'Invalid status' });
    if (!reason) return res.status(400).json({ error: 'A reason is required for an admin status change' });
    await client.query('BEGIN');
    const { rows: [before] } = await client.query('SELECT id,status FROM stores WHERE id=$1 FOR UPDATE', [req.params.id]);
    if (!before) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Store not found' }); }
    let status = requestedStatus;
    if (requestedStatus === 'reactivate') {
      if (before.status !== 'suspended') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Only suspended stores can be reactivated' }); }
      const { rows: [suspension] } = await client.query("SELECT previous_status FROM admin_store_events WHERE store_id=$1 AND new_status='suspended' ORDER BY created_at DESC,id DESC LIMIT 1", [before.id]);
      status = suspension && suspension.previous_status !== 'suspended' ? suspension.previous_status : 'published';
    }
    if (before.status === status) { await client.query('ROLLBACK'); return res.status(409).json({ error: `Store is already ${status}` }); }
    const { rows } = await client.query(
      `UPDATE stores SET status=$1, updated_at=NOW(),
         published_at = CASE WHEN $1 IN ('published','live') THEN COALESCE(published_at,NOW()) ELSE published_at END
       WHERE id=$2 RETURNING id, store_name, slug, status`, [status, req.params.id]);
    await client.query('INSERT INTO admin_store_events(store_id,actor_id,previous_status,new_status,reason) VALUES($1,$2,$3,$4,$5)', [before.id, req.user.id || null, before.status, status, reason]);
    await client.query('COMMIT');
    res.json({ store: rows[0], previous_status: before.status, reason });
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); res.status(500).json({ error: e.message }); }
  finally { client.release(); }
});

const PLAN_CODES = ['starter','growth','enterprise'];
const BILLING_STATES = ['trial','active','past_due','canceled'];

router.get('/merchants', adminAuth, async (req,res) => {
  try {
    const q=String(req.query.q||'').trim().slice(0,120),limit=Math.min(500,Math.max(1,Number.parseInt(req.query.limit,10)||200));
    const {rows}=await pool.query(`SELECT m.id,m.name,m.email AS owner_email,m.created_at,
        s.id AS store_id,s.store_name,s.status AS store_status,
        CASE WHEN s.billing_status='canceled' OR (s.billing_status='trial' AND s.trial_ends_at IS NOT NULL AND s.trial_ends_at<=NOW()) OR (s.billing_status='past_due' AND s.billing_due_at IS NOT NULL AND s.billing_due_at<=NOW()) THEN 'starter' ELSE COALESCE(s.plan_code,'starter') END AS plan,
        CASE WHEN s.billing_status='trial' AND s.trial_ends_at IS NOT NULL AND s.trial_ends_at<=NOW() THEN 'past_due' ELSE COALESCE(s.billing_status,'active') END AS billing_status,
        s.trial_ends_at,s.billing_period_end,s.billing_due_at,
        (s.id IS NOT NULL AND s.status<>'suspended') AS is_active,
        (SELECT COUNT(*) FROM products p WHERE p.store_id=s.id) AS product_count,
        (SELECT COUNT(*) FROM store_staff ss WHERE ss.store_id=s.id AND ss.active=true) AS staff_count
      FROM merchants m LEFT JOIN stores s ON s.merchant_id=m.id
      WHERE ($1='' OR m.name ILIKE $2 OR m.email ILIKE $2 OR s.store_name ILIKE $2 OR s.slug ILIKE $2)
      ORDER BY m.created_at DESC LIMIT $3`,[q,'%'+q+'%',limit]);
    res.json({merchants:rows,plans:PLAN_CODES.map(code=>({code,...require('../services/plan-entitlements').PLANS[code]}))});
  } catch(e){res.status(500).json({error:'Unable to load merchant billing records'});}
});

router.put('/merchants/:id', adminAuth, async (req,res) => {
  try {
    const id=Number(req.params.id);
    if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'Invalid merchant id'});
    const {rows}=await pool.query('SELECT id,plan_code,billing_status,trial_ends_at,billing_due_at FROM stores WHERE merchant_id=$1',[id]);
    if(!rows.length)return res.status(404).json({error:'Merchant store not found'});
    const store=rows[0],plan=req.body.plan_code||req.body.plan,status=req.body.billing_status;
    if(plan!==undefined&&!PLAN_CODES.includes(plan))return res.status(400).json({error:'Plan must be starter, growth, or enterprise'});
    if(status!==undefined&&!BILLING_STATES.includes(status))return res.status(400).json({error:'Invalid billing status'});
    const assignments=[],params=[];
    if(plan!==undefined){params.push(plan);assignments.push(`plan_code=$${params.length}`);}
    if(status!==undefined){params.push(status);assignments.push(`billing_status=$${params.length}`);}
    if(req.body.extend_trial!==undefined){
      const days=Number(req.body.extend_trial);
      if(!Number.isInteger(days)||days<1||days>90)return res.status(400).json({error:'Trial extension must be between 1 and 90 days'});
      const current=store.trial_ends_at?new Date(store.trial_ends_at).getTime():0;
      const trialEndsAt=new Date(Math.max(Date.now(),current)+days*86400000);
      params.push(trialEndsAt);assignments.push(`trial_ends_at=$${params.length}`);
      if(status===undefined){params.push('trial');assignments.push(`billing_status=$${params.length}`);}
    }
    if(!assignments.length)return res.status(400).json({error:'Provide plan, billing_status, or extend_trial'});
    if(status==='trial'&&req.body.extend_trial===undefined&&(!store.trial_ends_at||new Date(store.trial_ends_at).getTime()<=Date.now()))return res.status(400).json({error:'Extend the trial to set a future trial deadline'});
    if(status==='active'||status==='canceled')assignments.push('billing_due_at=NULL');
    else if(status==='past_due'){
      params.push(new Date(Date.now()+7*86400000));assignments.push(`billing_due_at=$${params.length}`);
    }
    assignments.push('plan_updated_at=NOW()');
    params.push(store.id);
    const {rows:updated}=await pool.query(`UPDATE stores SET ${assignments.join(',')} WHERE id=$${params.length} RETURNING id,plan_code,billing_status,trial_ends_at,billing_period_end,billing_due_at,plan_updated_at`,params);
    res.json({store:updated[0],message:'Merchant plan and billing status updated'});
  } catch(e){res.status(500).json({error:'Unable to update merchant billing record'});}
});

module.exports = router;
