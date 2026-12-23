// Ekart shipping (v4.6 phase B): settings, shipment list, AWB entry and (later) API booking.
// Mounted at /api/shipments; marking shipped/delivered goes through PUT /api/orders/:id/status (WhatsApp + times).
const router = require('express').Router();
const pool = require('../db');
const auth = require('../middleware/auth');
const shipping = require('../services/shipping');
const crypto = require('crypto');

async function storeFor(req) {
  const id = Number((req.body && req.body.store_id) || req.query.store_id || req.user.store_id);
  const admin = req.user.role === 'admin';
  const { rows } = Number.isSafeInteger(id) && id > 0
    ? await pool.query('SELECT id, store_name, address, city, state, pincode, gst_number, whatsapp_number FROM stores WHERE id=$1 AND ($2::boolean OR merchant_id=$3)', [id, admin, req.user.id])
    : await pool.query('SELECT id, store_name, address, city, state, pincode, gst_number, whatsapp_number FROM stores WHERE ($1::boolean OR merchant_id=$2) ORDER BY id LIMIT 1', [admin, req.user.id]);
  return rows[0] || null;
}
const fail = (res, e) => res.status(e.status || 500).json({ error: e.message });
const isoDate = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);

// Each carrier adapter should translate its signed provider payload into this normalized contract.
// POST /api/shipments/webhook/:storeId, with X-ZK-Signature: sha256=<HMAC-SHA256(raw body, secret)>.
router.post('/webhook/:storeId', async (req, res) => {
  try {
    const storeId = Number(req.params.storeId);
    const { rows: [store] } = await pool.query('SELECT id,shipping_webhook_secret FROM stores WHERE id=$1', [storeId]);
    if (!store || !shipping.verifyWebhook(req.rawBody, req.get('x-zk-signature'), store.shipping_webhook_secret)) return res.status(401).json({ error: 'Invalid webhook signature' });
    const event = req.body || {};
    const eventId = String(event.event_id || '').trim().slice(0, 160), awb = String(event.awb || '').trim().slice(0, 64);
    const type = String(event.type || '').toLowerCase();
    const allowed = ['status','ndr','rto','cost'];
    if (!eventId || !awb || !allowed.includes(type)) return res.status(400).json({ error: 'event_id, awb and type (status, ndr, rto, cost) are required' });
    const cost = Number(event.amount);
    if (type === 'cost' && (!Number.isFinite(cost) || cost < 0 || cost > 10000000 || !String(event.currency || 'INR').match(/^INR$/i))) return res.status(400).json({ error: 'Carrier cost must be a non-negative INR amount' });
    const { rows: [existing] } = await pool.query('SELECT id FROM carrier_webhook_events WHERE store_id=$1 AND event_id=$2', [storeId, eventId]);
    if (existing) return res.json({ received: true, duplicate: true });
    const { rows: [order] } = await pool.query('SELECT id,status FROM orders WHERE store_id=$1 AND tracking_number=$2', [storeId, awb]);
    const { rows: [pkg] } = await pool.query('SELECT id,order_id,actual_shipping_cost_source FROM order_fulfillments WHERE store_id=$1 AND tracking_number=$2', [storeId, awb]);
    if (!order && !pkg) return res.status(404).json({ error: 'AWB does not match a shipment in this store' });
    await pool.query('INSERT INTO carrier_webhook_events(store_id,event_id,awb,event_type,payload) VALUES($1,$2,$3,$4,$5)', [storeId, eventId, awb, type, JSON.stringify(event)]);
    const orderId = pkg ? pkg.order_id : order.id;
    const status = String(event.status || '').toLowerCase();
    if (type === 'status') {
      const map = { manifested:'shipped', picked_up:'shipped', in_transit:'shipped', out_for_delivery:'shipped', delivered:'delivered' };
      const next = map[status];
      if (next && pkg) await pool.query('UPDATE order_fulfillments SET status=$3,delivered_at=CASE WHEN $3=\'delivered\' THEN COALESCE(delivered_at,NOW()) ELSE delivered_at END WHERE id=$1 AND store_id=$2', [pkg.id, storeId, next]);
      if (next && !pkg) await pool.query('UPDATE orders SET status=$3,delivered_at=CASE WHEN $3=\'delivered\' THEN COALESCE(delivered_at,NOW()) ELSE delivered_at END,updated_at=NOW() WHERE id=$1 AND store_id=$2 AND status NOT IN (\'cancelled\',\'refunded\')', [orderId, storeId, next]);
    } else if (type === 'ndr' && pkg) {
      await pool.query(`INSERT INTO fulfillment_exceptions(store_id,order_id,fulfillment_id,event_type,action,note,created_by) VALUES($1,$2,$3,$4,$5,$6,NULL)`, [storeId, orderId, pkg.id, 'delivery_failed', 'contact_customer', String(event.reason || 'Carrier reported NDR').slice(0, 1000)]);
    } else if (type === 'rto' && pkg) {
      await pool.query(`UPDATE order_fulfillments SET status='rto' WHERE id=$1 AND store_id=$2`, [pkg.id, storeId]);
      await pool.query(`INSERT INTO fulfillment_exceptions(store_id,order_id,fulfillment_id,event_type,action,note,created_by) VALUES($1,$2,$3,$4,$5,$6,NULL)`, [storeId, orderId, pkg.id, 'customer_refused', 'rto_initiated', String(event.reason || 'Carrier reported RTO').slice(0, 1000)]);
    } else if (type === 'rto' && order) {
      await pool.query("UPDATE orders SET status='rto',updated_at=NOW() WHERE id=$1 AND store_id=$2 AND status NOT IN ('cancelled','refunded')", [orderId, storeId]);
    }
    if (type === 'cost') {
      if (pkg) await pool.query("UPDATE order_fulfillments SET actual_shipping_cost=$3,actual_shipping_cost_source='carrier' WHERE id=$1 AND store_id=$2 AND COALESCE(actual_shipping_cost_source,'')<>'manual'", [pkg.id, storeId, cost]);
      else await pool.query("UPDATE orders SET actual_shipping_cost=$3,actual_shipping_cost_source='carrier',updated_at=NOW() WHERE id=$1 AND store_id=$2 AND COALESCE(actual_shipping_cost_source,'')<>'manual'", [orderId, storeId, cost]);
    }
    return res.json({ received: true, duplicate: false });
  } catch (e) { return res.status(500).json({ error: e.message }); }
});

router.get('/settings', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    res.json({ settings: shipping.publicSettings(await shipping.settingsFor(store.id)) });
  } catch (e) { fail(res, e); }
});

router.put('/settings', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    res.json({ settings: shipping.publicSettings(await shipping.saveSettings(store.id, req.body || {})) });
  } catch (e) { fail(res, e); }
});

router.post('/webhook/rotate-secret', auth, async (req, res) => {
  try {
    if (req.user.kind === 'staff' && !(req.user.permissions || []).includes('shipping')) return res.status(403).json({ error: 'Shipping permission required' });
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const secret = shipping.createWebhookSecret();
    await pool.query('UPDATE stores SET shipping_webhook_secret=$2 WHERE id=$1', [store.id, shipping.encrypt(secret)]);
    res.json({ webhook_url: `/api/shipments/webhook/${store.id}`, secret, signature_header: 'X-ZK-Signature: sha256=<hex HMAC-SHA256 raw request body>' });
  } catch (e) { fail(res, e); }
});

router.get('/orders', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const settings = await shipping.settingsFor(store.id);
    if (!settings.enabled) return res.status(409).json({ error: 'Enable shipping before booking a carrier shipment.' });
    const from = isoDate(req.query.from), to = isoDate(req.query.to);
    if (from && to && from > to) return res.status(400).json({ error: '"From" date must be on or before "To" date' });
    const orders = await shipping.listShipments(store.id, { stage: req.query.stage, from, to });
    res.json({ store, settings: shipping.publicSettings(settings), orders });
  } catch (e) { fail(res, e); }
});

// Save the AWB typed or scanned from the Ekart portal booking. Empty AWB clears it.
router.put('/orders/:id/awb', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const { rows: [current] } = await pool.query('SELECT payment_method,cod_verification_status FROM orders WHERE id=$1 AND store_id=$2', [Number(req.params.id), store.id]);
    if (!current) return res.status(404).json({ error: 'Order not found' });
    if (current.payment_method === 'cod' && current.cod_verification_status !== 'confirmed') return res.status(409).json({ error: 'Confirm the COD order with the customer before assigning an AWB.' });
    const order = await shipping.assignAwb(store.id, Number(req.params.id), req.body || {});
    if (!order) return res.status(404).json({ error: 'Order not found' });
    res.json({ order });
  } catch (e) { fail(res, e); }
});

// Book through the Ekart API (PUT /api/v1/package/create)
router.post('/orders/:id/book', auth, async (req, res) => {
  try {
    if (req.user.kind === 'staff' && (!(req.user.permissions || []).includes('shipping') || !(req.user.permissions || []).includes('orders'))) return res.status(403).json({ error: 'Order and shipping permissions required' });
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const { rows: [order] } = await pool.query('SELECT * FROM orders WHERE id=$1 AND store_id=$2', [Number(req.params.id), store.id]);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (order.payment_method === 'cod' && order.cod_verification_status !== 'confirmed') return res.status(409).json({ error: 'Confirm the COD order with the customer before booking shipment.' });
    const settings = await shipping.settingsFor(store.id);
    const { awb, tracking_id, barcodes, vendor } = await shipping.ekartApi.createShipment(settings, order, store);
    const updated = await shipping.assignAwb(store.id, order.id, { awb, courier: settings.courier_name });
    res.json({ success: true, order: updated, awb, tracking_id, barcodes, vendor });
  } catch (e) { fail(res, e); }
});

// Download Ekart label PDF
router.get('/orders/:id/label', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const { rows: [order] } = await pool.query('SELECT * FROM orders WHERE id=$1 AND store_id=$2', [Number(req.params.id), store.id]);
    if (!order || !order.tracking_number) return res.status(404).json({ error: 'Order or tracking number not found' });
    const settings = await shipping.settingsFor(store.id);
    const token = await shipping.ekartApi.getToken(settings);
    const base = shipping.ekartApi.normalizeBaseUrl(settings.api.base_url);
    const r = await fetch(`${base}/api/v1/package/label?json_only=false`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/octet-stream, application/pdf' },
      body: JSON.stringify({ ids: [order.tracking_number] }),
      signal: AbortSignal.timeout(20000)
    });
    if (!r.ok) return res.status(502).json({ error: 'Ekart label download failed' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="ekart-label-${order.tracking_number}.pdf"`);
    const buffer = Buffer.from(await r.arrayBuffer());
    res.send(buffer);
  } catch (e) { fail(res, e); }
});

module.exports = router;
