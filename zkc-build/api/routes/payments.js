const router = require('express').Router();
const pool = require('../db');
const crypto = require('crypto');
const orderEvents = require('../services/order-events');
const auth = require('../middleware/auth');
const { storeFor } = require('./routeHelpers');
const { checkoutSettings } = require('../services/checkout-settings');

function getRazorpayConfig() {
  const mode = (process.env.RAZORPAY_MODE || 'live').toLowerCase();
  const key_id = mode === 'test'
    ? (process.env.RAZORPAY_TEST_KEY_ID || process.env.RAZORPAY_KEY_ID)
    : (process.env.RAZORPAY_LIVE_KEY_ID || process.env.RAZORPAY_KEY_ID);
  const key_secret = mode === 'test'
    ? (process.env.RAZORPAY_TEST_KEY_SECRET || process.env.RAZORPAY_KEY_SECRET)
    : (process.env.RAZORPAY_LIVE_KEY_SECRET || process.env.RAZORPAY_KEY_SECRET);
  const webhook_secret = mode === 'test'
    ? (process.env.RAZORPAY_TEST_WEBHOOK_SECRET || process.env.RAZORPAY_WEBHOOK_SECRET)
    : (process.env.RAZORPAY_LIVE_WEBHOOK_SECRET || process.env.RAZORPAY_WEBHOOK_SECRET);
  return { mode, key_id, key_secret, webhook_secret };
}

function getRazorpay() {
  const cfg = getRazorpayConfig();
  if (!cfg.key_id || !cfg.key_secret) throw new Error('Razorpay is not configured');
  const Razorpay = require('razorpay');
  return new Razorpay({ key_id: cfg.key_id, key_secret: cfg.key_secret });
}

router.get('/readiness', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const config = getRazorpayConfig();
    const mode = ['test', 'live'].includes(config.mode) ? config.mode : 'invalid';
    const keyMode = /^rzp_(test|live)_/.exec(config.key_id || '')?.[1] || 'unknown';
    const { rows: [record] } = await pool.query('SELECT theme_config,custom_domain FROM stores WHERE id=$1', [store.id]);
    let themeConfig = record?.theme_config || {};
    if (typeof themeConfig === 'string') { try { themeConfig = JSON.parse(themeConfig); } catch (_) { themeConfig = {}; } }
    const checkout = checkoutSettings(themeConfig);
    const origin = String(process.env.API_URL || '').replace(/\/+$/, '');
    const baseDomain = String(process.env.STORE_BASE_DOMAIN || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    const storeDomain = record?.custom_domain || (baseDomain && store.slug ? `${store.slug}.${baseDomain}` : null);
    res.json({
      mode,
      key_mode: keyMode,
      key_id_configured: Boolean(config.key_id),
      key_secret_configured: Boolean(config.key_secret),
      webhook_secret_configured: Boolean(config.webhook_secret),
      key_mode_matches: mode !== 'invalid' && keyMode === mode,
      razorpay_checkout_enabled: checkout.razorpay,
      store_domain: storeDomain,
      razorpay_website_verification: 'dashboard_confirmation_required',
      webhook_url: origin ? `${origin}/payments/razorpay/webhook` : null,
      external_reviews: { kyc: 'dashboard_review_required', settlements: 'dashboard_review_required', fees: 'dashboard_review_required', disputes: 'dashboard_review_required' },
      real_payment_test: 'not_run'
    });
  } catch (e) { res.status(500).json({ error: 'Unable to check Razorpay readiness' }); }
});

// Read-only credential check. This lists at most one payment and never returns payment data.
router.post('/readiness/connection-check', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const config = getRazorpayConfig();
    if (!config.key_id || !config.key_secret) return res.status(409).json({ error: 'Razorpay API credentials are not configured on this server' });
    if (!/^rzp_(test|live)_/.test(config.key_id)) return res.status(409).json({ error: 'Razorpay key mode could not be identified' });
    await getRazorpay().payments.all({ count: 1 });
    res.json({ connected: true, mode: config.mode, checked_at: new Date().toISOString(), operation: 'read_only' });
  } catch (e) {
    const provider = e?.error?.description || e?.error?.code;
    res.status(502).json({ connected: false, error: provider ? `Razorpay credential check failed: ${String(provider).slice(0, 180)}` : 'Razorpay credential check failed' });
  }
});
/**
 * Runs once when an order becomes paid (from /verify or the webhook, whichever flips it first):
 * takes stock, sends the WhatsApp confirmation / care alert, auto-generates the invoice for
 * Invoices & GST Tax Filing page, and sends low-stock alerts. Never throws.
 */
async function afterPaid(order) {
  try {
    try { await orderEvents.record(pool, { storeId: order.store_id, orderId: order.id, eventType: 'payment_captured', title: 'Razorpay payment captured', detail: 'Payment was verified and order fulfillment was enabled.', metadata: { payment_id: order.razorpay_payment_id || null } }); }
    catch (e) { console.warn('[Payment] order timeline event warning:', e.message); }
    const inventory = require('../services/inventory');
    const waSender = require('../services/wa-sender');
    const client = await pool.connect();
    let lowStock = [];
    try {
      await client.query('BEGIN');
      lowStock = await inventory.deductForOrder(client, order.id, { allowNegative: true });
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); console.warn('[Payment] stock update failed:', e.message); }
    finally { client.release(); }
    const { rows: storeRows } = await pool.query('SELECT * FROM stores WHERE id=$1', [order.store_id]);
    const store = storeRows[0] || {};
    const lineItems = typeof order.items === 'string' ? JSON.parse(order.items || '[]') : order.items;
    const full = { ...order, items: lineItems };

    // Auto-generate invoice immediately for Invoices & GST Tax Filing
    try {
      const invNumber = `ZK-${order.store_id}-${order.id}`;
      await pool.query(
        'INSERT INTO invoices(store_id, order_id, invoice_number) VALUES($1, $2, $3) ON CONFLICT (order_id) DO NOTHING',
        [order.store_id, order.id, invNumber]
      );
    } catch (invErr) {
      console.warn('[Payment] auto invoice creation error:', invErr.message);
    }

    waSender.notifyOrderConfirmed(order.store_id, full, store);
    waSender.notifyLowStock(order.store_id, lowStock);

    // Carrier booking is an explicit merchant action after payment/COD and address checks.
  } catch (e) { console.warn('[Payment] after-paid steps failed:', e.message); }
}

// Razorpay SDK errors carry { statusCode, error: { description } } and no message.
function rzpError(e) {
  const d = e && e.error && (e.error.description || e.error.code);
  if (d) return 'Razorpay: ' + d + (e.statusCode === 401 ? ' (check the Razorpay key id / secret)' : '');
  return (e && e.message) || 'Razorpay request failed';
}

function safeEqualHex(actual, expected) {
  if (!/^[a-f0-9]{64}$/i.test(String(actual || '')) || !/^[a-f0-9]{64}$/i.test(String(expected || ''))) return false;
  return crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
}

function amountInPaise(amount) {
  const rupees = Number(amount);
  if (!Number.isFinite(rupees) || rupees <= 0) return null;
  const paise = Math.round(rupees * 100);
  return Number.isSafeInteger(paise) ? paise : null;
}

// Create a provider order only for a still-pending ZKCommerce order.
router.post('/razorpay/order', async (req, res) => {
  let orderId;
  try {
    orderId = Number(req.body.order_id);
    if (!Number.isInteger(orderId) || orderId < 1) return res.status(400).json({ error: 'A valid order_id is required' });
    const { rows } = await pool.query("SELECT id,total_amount,payment_status,status FROM orders WHERE id=$1 AND payment_method='razorpay'", [orderId]);
    if (!rows.length) return res.status(404).json({ error: 'Order not found' });
    if (rows[0].status !== 'pending' || rows[0].payment_status !== 'unpaid') return res.status(409).json({ error: 'This payment attempt has already started or ended. Create a new checkout attempt to retry.' });
    const amount = amountInPaise(rows[0].total_amount);
    if (!amount) return res.status(400).json({ error: 'Order amount is invalid for Razorpay' });
    const claimed = await pool.query("UPDATE orders SET payment_status='processing' WHERE id=$1 AND status='pending' AND payment_status='unpaid' RETURNING id", [orderId]);
    if (!claimed.rows.length) return res.status(409).json({ error: 'A payment attempt is already in progress' });
    const rzpOrder = await getRazorpay().orders.create({
      amount, currency: 'INR', receipt: `ZK${orderId}`,
      notes: { zkcommerce_order_id: String(orderId) }
    });
    await pool.query("UPDATE orders SET razorpay_order_id=$1,payment_failure=NULL WHERE id=$2 AND payment_status='processing'", [rzpOrder.id, orderId]);
    res.json({ razorpay_order_id: rzpOrder.id, amount: rzpOrder.amount, currency: 'INR', key: getRazorpayConfig().key_id });
  } catch (e) {
    try {
      const { rows } = await pool.query("UPDATE orders SET payment_status='failed',payment_failure=$1,updated_at=NOW() WHERE id=$2 AND payment_status='processing' AND payment_method='razorpay' RETURNING store_id,coupon_code", [rzpError(e).slice(0,500), orderId]);
      if (rows[0]?.coupon_code) await pool.query('UPDATE coupons SET used_count=GREATEST(0,used_count-1) WHERE store_id=$1 AND upper(code)=upper($2)', [rows[0].store_id, rows[0].coupon_code]);
    } catch (_) {}
    res.status(503).json({ error: rzpError(e) });
  }
});

router.post('/razorpay/verify', async (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, order_id } = req.body;
    const keySecret = getRazorpayConfig().key_secret;
    if (!razorpay_order_id || !razorpay_payment_id || !order_id || !keySecret) return res.status(400).json({ error: 'Payment verification details are incomplete' });
    const expected = crypto.createHmac('sha256', keySecret).update(`${razorpay_order_id}|${razorpay_payment_id}`).digest('hex');
    if (!safeEqualHex(razorpay_signature, expected)) return res.status(400).json({ error: 'Invalid payment signature' });
    const orderCheck = await pool.query("SELECT total_amount FROM orders WHERE id=$1 AND razorpay_order_id=$2 AND payment_method='razorpay'", [order_id, razorpay_order_id]);
    if (!orderCheck.rows.length) return res.status(404).json({ error: 'Pending order not found for this payment' });
    const payment = await getRazorpay().payments.fetch(razorpay_payment_id);
    if (payment.order_id !== razorpay_order_id || Number(payment.amount) !== amountInPaise(orderCheck.rows[0].total_amount) || payment.currency !== 'INR') return res.status(400).json({ error: 'Payment does not match the order amount' });
    if (payment.status !== 'captured') return res.status(409).json({ error: 'Payment is not captured yet. Please retry or contact the merchant.' });
    const { rows } = await pool.query(`UPDATE orders SET status='confirmed',payment_status='paid',payment_failure=NULL,
      razorpay_payment_id=$1,razorpay_signature=$2,paid_at=COALESCE(paid_at,NOW()),updated_at=NOW()
      WHERE id=$3 AND razorpay_order_id=$4 AND payment_method='razorpay' AND status='pending' RETURNING *`,
      [razorpay_payment_id, razorpay_signature, order_id, razorpay_order_id]);
    if (!rows.length) {
      const existing = await pool.query("SELECT id,payment_status FROM orders WHERE id=$1 AND razorpay_order_id=$2", [order_id, razorpay_order_id]);
      if (existing.rows[0]?.payment_status === 'paid') return res.json({ message: 'Payment already verified', order_id: Number(order_id) });
      return res.status(404).json({ error: 'Pending order not found for this payment' });
    }
    await afterPaid(rows[0]);
    res.json({ message: 'Payment verified', order_id: Number(order_id) });
  } catch (e) { res.status(503).json({ error: rzpError(e) }); }
});

// Release a coupon reservation once after a failed attempt so a customer can retry.
router.post('/razorpay/failure', async (req, res) => {
  const client = await pool.connect();
  try {
    const { order_id, razorpay_order_id, reason } = req.body;
    await client.query('BEGIN');
    const { rows } = await client.query(`UPDATE orders SET payment_status='failed',payment_failure=$1,updated_at=NOW()
      WHERE id=$2 AND razorpay_order_id=$3 AND payment_method='razorpay' AND status='pending' AND payment_status='processing'
      RETURNING store_id,coupon_code`, [String(reason || 'Payment failed').slice(0, 500), order_id, razorpay_order_id]);
    if (rows[0]?.coupon_code) await client.query('UPDATE coupons SET used_count=GREATEST(0,used_count-1) WHERE store_id=$1 AND upper(code)=upper($2)', [rows[0].store_id, rows[0].coupon_code]);
    await client.query('COMMIT');
    res.json({ recorded: Boolean(rows.length), retryable: true });
  } catch (e) { await client.query('ROLLBACK'); res.status(500).json({ error: e.message }); }
  finally { client.release(); }
});

router.post('/razorpay/webhook', async (req, res) => {
  try {
    const secret = getRazorpayConfig().webhook_secret;
    if (!secret) return res.status(503).json({ error: 'Razorpay webhook secret is not configured' });
    const signature = req.headers['x-razorpay-signature'];
    const expected = crypto.createHmac('sha256', secret).update(req.rawBody || Buffer.alloc(0)).digest('hex');
    if (!safeEqualHex(signature, expected)) return res.status(400).json({ error: 'Invalid webhook signature' });
    const event = req.body, payment = event?.payload?.payment?.entity, refund = event?.payload?.refund?.entity, paymentLink=event?.payload?.payment_link?.entity;
    if(event.event==='payment_link.paid'&&paymentLink){
      const invoiceId=Number(paymentLink.notes?.zkc_invoice_id),linkId=String(paymentLink.id||''),paid=Number(paymentLink.amount_paid||paymentLink.amount);
      if(!Number.isSafeInteger(invoiceId)||invoiceId<1)return res.json({status:'ok',ignored:'not_saas_invoice'});
      const client=await pool.connect();try{await client.query('BEGIN');const {rows:[invoice]}=await client.query("SELECT * FROM saas_invoices WHERE id=$1 AND payment_link_id=$2 AND status='pending' FOR UPDATE",[invoiceId,linkId]);if(!invoice){await client.query('COMMIT');return res.json({status:'ok',ignored:'invoice_not_pending'});}if(paid!==Math.round(Number(invoice.amount)*100)||paymentLink.currency!=='INR'){await client.query('ROLLBACK');console.warn('[SaaS billing] Payment-link amount mismatch for invoice',invoiceId);return res.json({status:'ok',ignored:'amount_mismatch'});}const {rows:[settled]}=await client.query("UPDATE saas_invoices SET status='paid',payment_id=$1,paid_at=NOW(),updated_at=NOW() WHERE id=$2 AND status='pending' RETURNING store_id,plan_code",[payment?.id||null,invoiceId]);if(settled){const {rows:[store]}=await client.query('SELECT billing_period_end FROM stores WHERE id=$1',[settled.store_id]);const current=store?.billing_period_end?new Date(store.billing_period_end):new Date(),start=current>new Date()?current:new Date(),end=new Date(start);end.setMonth(end.getMonth()+1);await client.query("UPDATE stores SET plan_code=$1,billing_status='active',billing_period_end=$2,billing_due_at=NULL,plan_updated_at=NOW(),updated_at=NOW() WHERE id=$3",[settled.plan_code,end,settled.store_id]);}await client.query('COMMIT');}catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}return res.json({status:'ok'});
    }
    if(['payment_link.expired','payment_link.cancelled'].includes(event.event)&&paymentLink?.id){await pool.query("UPDATE saas_invoices SET status=$1,updated_at=NOW() WHERE payment_link_id=$2 AND status='pending'",[event.event.endsWith('expired')?'expired':'failed',paymentLink.id]);return res.json({status:'ok'});}
    if (event.event === 'payment.captured' && payment?.order_id) {
      // Covers shoppers who closed the tab before /verify ran. Validate the signed event's
      // captured amount and currency before allowing it to settle a merchant order.
      if (payment.status !== 'captured' || !Number.isSafeInteger(Number(payment.amount)) || Number(payment.amount) < 1 || payment.currency !== 'INR') {
        console.warn('[Razorpay webhook] Ignored invalid captured payment payload');
        return res.json({ status: 'ok', ignored: 'invalid_payment_payload' });
      }
      const { rows: [candidate] } = await pool.query("SELECT id,total_amount FROM orders WHERE razorpay_order_id=$1 AND payment_method='razorpay' AND status='pending'", [payment.order_id]);
      if (!candidate) return res.json({ status: 'ok', ignored: 'order_not_pending' });
      if (amountInPaise(candidate.total_amount) !== Number(payment.amount)) {
        console.warn(`[Razorpay webhook] Amount mismatch for order ${candidate.id}`);
        return res.json({ status: 'ok', ignored: 'amount_mismatch' });
      }
      const { rows } = await pool.query(`UPDATE orders SET status='confirmed',payment_status='paid',razorpay_payment_id=$1,paid_at=COALESCE(paid_at,NOW()),updated_at=NOW()
        WHERE id=$2 AND razorpay_order_id=$3 AND payment_method='razorpay' AND status='pending' RETURNING *`, [payment.id, candidate.id, payment.order_id]);
      if (rows.length) await afterPaid(rows[0]);
    } else if (event.event === 'payment.failed' && payment?.order_id) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query(`UPDATE orders SET payment_status='failed',payment_failure=$1,updated_at=NOW()
          WHERE razorpay_order_id=$2 AND payment_status='processing' AND status='pending' RETURNING store_id,coupon_code`,
          [String(payment.error_description || 'Payment failed').slice(0, 500), payment.order_id]);
        if (rows[0]?.coupon_code) await client.query('UPDATE coupons SET used_count=GREATEST(0,used_count-1) WHERE store_id=$1 AND upper(code)=upper($2)', [rows[0].store_id, rows[0].coupon_code]);
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK'); throw e; }
      finally { client.release(); }
    } else if (['refund.processed', 'refund.failed'].includes(event.event) && refund) {
      const processed = event.event === 'refund.processed';
      const returnId = Number(refund.notes?.zkcommerce_return_id);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query(`UPDATE return_requests r SET
          provider_refund_id=COALESCE(r.provider_refund_id,$1),provider_refund_status=$2,
          status=CASE WHEN $3 THEN 'refunded' ELSE 'refund_failed' END,
          refunded_at=CASE WHEN $3 THEN COALESCE(r.refunded_at,NOW()) ELSE r.refunded_at END,updated_at=NOW()
          FROM orders o WHERE r.order_id=o.id AND r.store_id=o.store_id AND
          (r.provider_refund_id=$1 OR ($4::int > 0 AND r.id=$4 AND r.refund_receipt=$5)) AND r.provider_refund_status IS DISTINCT FROM $2
          RETURNING r.order_id,r.store_id`, [refund.id, processed ? 'processed' : 'failed', processed, Number.isSafeInteger(returnId) ? returnId : 0, refund.receipt || null]);
        if (processed && rows[0]) await client.query("UPDATE orders SET payment_status='refunded',updated_at=NOW() WHERE id=$1 AND store_id=$2", [rows[0].order_id, rows[0].store_id]);
        if (rows[0]) await orderEvents.record(client, { storeId: rows[0].store_id, orderId: rows[0].order_id, eventType: processed ? 'refund_processed' : 'refund_failed', title: processed ? 'Razorpay refund processed' : 'Razorpay refund failed', detail: `Provider refund ${refund.id} reported ${refund.status || (processed ? 'processed' : 'failed')}.`, metadata: { refund_id: refund.id } });
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK'); throw e; }
      finally { client.release(); }
    }
    res.json({ status: 'ok' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
module.exports.getRazorpayConfig = getRazorpayConfig;
module.exports.getRazorpay = getRazorpay;
