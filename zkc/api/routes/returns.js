const router = require('express').Router();
const pool = require('../db');
const auth = require('../middleware/auth');
const inventory = require('../services/inventory');
const crypto = require('crypto');
const orderEvents = require('../services/order-events');

async function storeFor(req) {
  const id = Number((req.body || {}).store_id || req.query.store_id || req.user.store_id);
  if (!Number.isSafeInteger(id) || id < 1) return null;
  const admin = req.user.role === 'admin';
  const { rows } = await pool.query('SELECT id FROM stores WHERE id=$1 AND ($2::boolean OR merchant_id=$3)', [id, admin, req.user.id]);
  return rows[0] || null;
}
const fail = (res, e) => res.status(e.status || 500).json({ error: e.message });
function amountInPaise(amount) { const value = Number(amount); if (!Number.isFinite(value) || value <= 0) return null; const paise = Math.round(value * 100); return Number.isSafeInteger(paise) ? paise : null; }
function periodStart(period){const now=new Date();if(period==='month')return new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1));const days=period==='7d'?7:period==='90d'?90:30;return new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()-(days-1)));}
function csvCell(value){let text=String(value??'');if(/^[\s\u0000-\u001f]*[=+@-]/.test(text))text="'"+text;return /[",\r\n]/.test(text)?'"'+text.replace(/"/g,'""')+'"':text;}

router.get('/reconciliation',auth,async(req,res)=>{
  try{
    const store=await storeFor(req);if(!store)return res.status(404).json({error:'Store not found'});
    const period=['7d','30d','90d','month'].includes(req.query.period)?req.query.period:'30d',start=periodStart(period);
    const [collected,refunded,pending,events]=await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS orders,COALESCE(SUM(total_amount),0)::numeric AS amount FROM orders
        WHERE store_id=$1 AND created_at>=$2 AND (payment_status IN ('paid','refunded') OR (payment_method='cod' AND status<>'cancelled'))`,[store.id,start]),
      pool.query(`SELECT COUNT(*)::int AS count,COALESCE(SUM(refund_amount),0)::numeric AS amount FROM return_requests
        WHERE store_id=$1 AND status='refunded' AND refunded_at>=$2`,[store.id,start]),
      pool.query(`SELECT COUNT(*)::int AS count,COALESCE(SUM(refund_amount),0)::numeric AS amount FROM return_requests
        WHERE store_id=$1 AND status IN ('received','refund_pending') AND received_at>=$2`,[store.id,start]),
      pool.query(`SELECT r.id AS return_id,r.order_id,o.order_number,o.customer_name,o.payment_method,r.refund_amount,r.status,r.received_at,r.refunded_at
        FROM return_requests r JOIN orders o ON o.id=r.order_id AND o.store_id=r.store_id
        WHERE r.store_id=$1 AND ((r.status='refunded' AND r.refunded_at>=$2) OR (r.status IN ('received','refund_pending','refund_failed') AND r.received_at>=$2))
        ORDER BY COALESCE(r.refunded_at,r.received_at) DESC LIMIT 500`,[store.id,start])
    ]);
    const gross=Number(collected.rows[0].amount)||0,refundAmount=Number(refunded.rows[0].amount)||0;
    res.json({period,collected:{orders:Number(collected.rows[0].orders)||0,amount:gross},refunded:{count:Number(refunded.rows[0].count)||0,amount:refundAmount},pending_refunds:{count:Number(pending.rows[0].count)||0,amount:Number(pending.rows[0].amount)||0},net_collected:gross-refundAmount,events:events.rows,definition:'Collected includes captured Razorpay and non-canceled COD orders by order date. Refunds include only returns marked refunded after the external provider transfer was confirmed. Pending refunds are received returns not yet marked refunded.'});
  }catch(e){fail(res,e);}
});

router.get('/reconciliation.csv',auth,async(req,res)=>{
  try{
    const store=await storeFor(req);if(!store)return res.status(404).json({error:'Store not found'});
    const period=['7d','30d','90d','month'].includes(req.query.period)?req.query.period:'30d',start=periodStart(period);
    const {rows}=await pool.query(`SELECT r.id AS return_id,o.order_number,o.customer_name,o.payment_method,r.refund_amount,r.status,r.received_at,r.refunded_at
      FROM return_requests r JOIN orders o ON o.id=r.order_id AND o.store_id=r.store_id
      WHERE r.store_id=$1 AND ((r.status='refunded' AND r.refunded_at>=$2) OR (r.status IN ('received','refund_pending','refund_failed') AND r.received_at>=$2))
      ORDER BY COALESCE(r.refunded_at,r.received_at) DESC LIMIT 5000`,[store.id,start]);
    const content=[['Return ID','Order','Customer','Payment method','Refund amount (INR)','Status','Received at','Refund recorded at'],...rows.map(r=>[r.return_id,r.order_number,r.customer_name,r.payment_method,r.refund_amount,r.status,r.received_at,r.refunded_at])].map(row=>row.map(csvCell).join(',')).join('\r\n');
    res.set('Content-Type','text/csv; charset=utf-8').set('Content-Disposition',`attachment; filename="zkcommerce-refunds-${period}.csv"`).send('\uFEFF'+content);
  }catch(e){fail(res,e);}
});

router.get('/', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const { rows } = await pool.query(`SELECT r.id AS return_id,r.order_id,r.reason,r.customer_note,r.refund_amount,
        r.status AS return_status,r.rejection_reason,r.requested_at,r.received_at,r.refunded_at,
        r.provider_refund_id,r.provider_refund_status,
        o.order_number,o.customer_name,o.customer_email,o.payment_method,o.payment_status,o.status AS order_status
      FROM return_requests r JOIN orders o ON o.id=r.order_id AND o.store_id=r.store_id
      WHERE r.store_id=$1 ORDER BY r.requested_at DESC LIMIT 250`, [store.id]);
    res.json({ returns: rows });
  } catch (e) { fail(res, e); }
});

// Issue or safely retry a full Razorpay refund for a received return. A stable receipt
// and X-Refund-Idempotency key make a retry after a timeout refer to the same refund.
router.post('/:id/razorpay-refund', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const { rows: [r] } = await pool.query(`SELECT r.*,o.payment_method,o.payment_status,o.razorpay_payment_id
      FROM return_requests r JOIN orders o ON o.id=r.order_id AND o.store_id=r.store_id
      WHERE r.id=$1 AND r.store_id=$2`, [req.params.id, store.id]);
    if (!r) return res.status(404).json({ error: 'Return request not found' });
    if (r.payment_method !== 'razorpay' || r.payment_status !== 'paid' || !r.razorpay_payment_id) return res.status(409).json({ error: 'This return does not have a captured Razorpay payment to refund' });
    if (!['received', 'refund_failed', 'refund_pending'].includes(r.status)) return res.status(409).json({ error: 'Mark the return received before issuing a refund' });
    if (r.provider_refund_status === 'processed') return res.json({ message: 'Razorpay has already processed this refund', refund_id: r.provider_refund_id, status: 'processed' });
    const amount = amountInPaise(r.refund_amount);
    if (!amount) return res.status(400).json({ error: 'Refund amount is invalid' });
    const config = require('./payments').getRazorpayConfig();
    if (!config.key_id || !config.key_secret) return res.status(503).json({ error: 'Razorpay is not configured' });
    const receipt = r.refund_receipt || `zkret_${r.id}`;
    const key = crypto.createHash('sha256').update(`zkcommerce:return:${store.id}:${r.id}`).digest('hex');
    await pool.query(`UPDATE return_requests SET status='refund_pending',refund_receipt=$1,updated_at=NOW()
      WHERE id=$2 AND store_id=$3 AND status IN ('received','refund_failed','refund_pending')`, [receipt, r.id, store.id]);
    let response;
    try {
      response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(r.razorpay_payment_id)}/refund`, {
        method: 'POST', headers: {
          Authorization: `Basic ${Buffer.from(`${config.key_id}:${config.key_secret}`).toString('base64')}`,
          'Content-Type': 'application/json', 'X-Refund-Idempotency': key
        }, body: JSON.stringify({ amount, receipt, notes: { zkcommerce_return_id: String(r.id), zkcommerce_store_id: String(store.id) } })
      });
    } catch (e) {
      await pool.query("UPDATE return_requests SET status='refund_failed',provider_refund_status='unknown',updated_at=NOW() WHERE id=$1 AND store_id=$2 AND provider_refund_status IS DISTINCT FROM 'processed'", [r.id, store.id]);
      await orderEvents.record(pool, { storeId: store.id, orderId: r.order_id, actor: req.user, eventType: 'refund_unknown', title: 'Razorpay refund response unavailable', detail: 'The provider response was not received. Retry with the same idempotency key.', metadata: { return_id: r.id } });
      return res.status(503).json({ error: 'Razorpay could not be reached. Retry this refund safely; the same idempotency key will be used.' });
    }
    const provider = await response.json().catch(() => ({}));
    if (!response.ok || !provider.id) {
      await pool.query("UPDATE return_requests SET status='refund_failed',provider_refund_status='failed',updated_at=NOW() WHERE id=$1 AND store_id=$2 AND provider_refund_status IS DISTINCT FROM 'processed'", [r.id, store.id]);
      await orderEvents.record(pool, { storeId: store.id, orderId: r.order_id, actor: req.user, eventType: 'refund_failed', title: 'Razorpay refund rejected', detail: provider.error?.description || 'Razorpay did not accept the refund.', metadata: { return_id: r.id } });
      return res.status(response.status === 400 ? 409 : 502).json({ error: provider.error?.description || 'Razorpay did not accept the refund' });
    }
    const status = String(provider.status || 'pending').toLowerCase();
    const processed = status === 'processed';
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE return_requests SET status=CASE WHEN provider_refund_status='processed' THEN 'refunded' ELSE $1 END,
        provider_refund_id=COALESCE(provider_refund_id,$2),provider_refund_status=CASE WHEN provider_refund_status='processed' THEN 'processed' ELSE $3 END,
        refunded_at=CASE WHEN $4 OR provider_refund_status='processed' THEN COALESCE(refunded_at,NOW()) ELSE refunded_at END,updated_at=NOW() WHERE id=$5 AND store_id=$6`,
        [processed ? 'refunded' : 'refund_pending', provider.id, status, processed, r.id, store.id]);
      if (processed) await client.query("UPDATE orders SET payment_status='refunded',updated_at=NOW() WHERE id=$1 AND store_id=$2", [r.order_id, store.id]);
      await orderEvents.record(client, { storeId: store.id, orderId: r.order_id, actor: req.user, eventType: processed ? 'refund_processed' : 'refund_pending', title: processed ? 'Razorpay refund processed' : 'Razorpay refund submitted', detail: `Provider refund ${provider.id} reported ${status}.`, metadata: { return_id: r.id, refund_id: provider.id, amount: Number(r.refund_amount) } });
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    res.json({ message: processed ? 'Razorpay processed the refund' : 'Refund submitted to Razorpay and is pending settlement', refund_id: provider.id, status });
  } catch (e) { fail(res, e); }
});

router.post('/', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const orderId = Number(req.body.order_id);
    const reason = String(req.body.reason || '').trim();
    const note = String(req.body.customer_note || '').trim();
    if (!Number.isSafeInteger(orderId) || orderId < 1 || !reason || reason.length > 120) return res.status(400).json({ error: 'Choose an order and enter a return reason up to 120 characters' });
    const { rows: [order] } = await pool.query('SELECT id,total_amount,status FROM orders WHERE id=$1 AND store_id=$2', [orderId, store.id]);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (order.status !== 'delivered') return res.status(409).json({ error: 'Only delivered orders can have a return request' });
    const { rows } = await pool.query(`INSERT INTO return_requests(store_id,order_id,reason,customer_note,refund_amount)
      VALUES($1,$2,$3,$4,$5) RETURNING id AS return_id,order_id,reason,customer_note,refund_amount,status AS return_status,requested_at`,
      [store.id, orderId, reason, note.slice(0, 2000) || null, Number(order.total_amount) || 0]);
    res.status(201).json({ return: rows[0] });
  } catch (e) { fail(res, e.code === '23505' ? Object.assign(new Error('A return request already exists for this order'), { status: 409 }) : e); }
});

router.put('/:id/status', auth, async (req, res) => {
  const client = await pool.connect();
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const next = String(req.body.status || '');
    if (!['approved', 'rejected', 'received', 'refunded'].includes(next)) return res.status(400).json({ error: 'Choose approved, rejected, received, or refunded' });
    await client.query('BEGIN');
    const { rows: [request] } = await client.query(`SELECT r.*,o.payment_method,o.payment_status,o.status AS order_status
      FROM return_requests r JOIN orders o ON o.id=r.order_id AND o.store_id=r.store_id
      WHERE r.id=$1 AND r.store_id=$2 FOR UPDATE`, [req.params.id, store.id]);
    if (!request) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Return request not found' }); }
    const transitions = { requested: ['approved', 'rejected'], approved: ['received', 'rejected'], received: ['refunded'], rejected: [], refunded: [] };
    if (!(transitions[request.status] || []).includes(next)) { await client.query('ROLLBACK'); return res.status(409).json({ error: `Return cannot move from ${request.status} to ${next}` }); }
    const rejection = next === 'rejected' ? String(req.body.rejection_reason || '').trim().slice(0, 2000) : null;
    if (next === 'rejected' && !rejection) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Add a reason before rejecting a return' }); }
    if (next === 'refunded' && request.payment_method === 'razorpay' && request.payment_status === 'paid') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Use the Razorpay refund action so provider settlement is tracked safely' }); }
    if (next === 'received') {
      await inventory.restockForOrder(client, request.order_id);
      await client.query("UPDATE orders SET status='returned',updated_at=NOW() WHERE id=$1 AND store_id=$2", [request.order_id, store.id]);
    }
    if (next === 'refunded') await client.query("UPDATE orders SET payment_status='refunded',updated_at=NOW() WHERE id=$1 AND store_id=$2", [request.order_id, store.id]);
    if (next === 'refunded') await orderEvents.record(client, { storeId: store.id, orderId: request.order_id, actor: req.user, eventType: 'refund_recorded', title: 'Manual refund recorded', detail: 'Merchant recorded an externally completed refund.', metadata: { return_id: Number(req.params.id), amount: Number(request.refund_amount) } });
    const { rows } = await client.query(`UPDATE return_requests SET status=$3,rejection_reason=COALESCE($4,rejection_reason),
      received_at=CASE WHEN $3='received' THEN NOW() ELSE received_at END,
      refunded_at=CASE WHEN $3='refunded' THEN NOW() ELSE refunded_at END,updated_at=NOW()
      WHERE id=$1 AND store_id=$2 RETURNING id AS return_id,order_id,status AS return_status,rejection_reason,received_at,refunded_at`,
      [req.params.id, store.id, next, rejection]);
    await client.query('COMMIT');
    res.json({ return: rows[0], message: next === 'refunded' ? 'Manual refund recorded.' : `Return marked ${next}` });
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); fail(res, e); }
  finally { client.release(); }
});

module.exports = router;
