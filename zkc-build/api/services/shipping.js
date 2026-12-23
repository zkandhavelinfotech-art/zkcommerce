// Shipping (v4.6 phase B): Ekart AWBs, tracking links and shipment lists.
// Ekart has no API access yet, so AWBs are booked on the Ekart portal and typed or scanned in here ("manual" mode).
// The API adapter below has the same shape the real integration will need; it stays switched off until credentials exist.
const pool = require('../db');
const { encrypt, decrypt } = require('./deployment-settings');
const crypto = require('crypto');

const MODES = ['manual', 'api'];
const DEFAULT_TRACKING = 'https://app.elite.ekartlogistics.in/track/{awb}';
const AWB_RE = /^[A-Za-z0-9-]{6,32}$/;
const SHIP_STAGES = {
  ready: ['new', 'confirmed', 'paid', 'processing'],
  shipped: ['shipped'],
  delivered: ['delivered'],
  all: ['new', 'confirmed', 'paid', 'processing', 'shipped', 'delivered']
};

const badRequest = msg => Object.assign(new Error(msg), { status: 400 });

function defaults() {
  return {
    enabled: false,
    mode: 'manual',
    courier_name: 'Ekart Logistics',
    tracking_url_template: DEFAULT_TRACKING,
    api: {
      base_url: 'https://app.elite.ekartlogistics.in',
      client_id: '',
      merchant_code: '',
      api_key: '',
      username: '',
      password: ''
    }
  };
}

async function settingsFor(storeId, db = pool) {
  const { rows } = await db.query('SELECT shipping_settings FROM stores WHERE id=$1', [storeId]);
  const s = (rows[0] && rows[0].shipping_settings) || {};
  const d = defaults();
  return { ...d, ...s, api: { ...d.api, ...(s.api || {}) } };
}

/** Settings as the dashboard sees them: the API key is never sent back, only whether one is saved. */
function publicSettings(s) {
  const { api_key, password, ...api } = s.api || {};
  return { ...s, api: { ...api, has_api_key: !!api_key }, api_ready: ekartApi.ready(s), modes: MODES, default_tracking_url: DEFAULT_TRACKING };
}

async function saveSettings(storeId, body) {
  const s = await settingsFor(storeId);
  if (body.enabled !== undefined) s.enabled = !!body.enabled;
  if (body.mode !== undefined) {
    if (!MODES.includes(body.mode)) throw badRequest('Mode must be manual or api');
    s.mode = body.mode;
  }
  if (body.courier_name !== undefined) s.courier_name = String(body.courier_name).trim().slice(0, 40) || 'Ekart';
  if (body.tracking_url_template !== undefined) {
    const t = String(body.tracking_url_template).trim();
    if (t && (!/^https?:\/\//i.test(t) || !t.includes('{awb}'))) throw badRequest('Tracking link must start with https:// and contain {awb}');
    s.tracking_url_template = t || DEFAULT_TRACKING;
  }
  if (body.api) {
    for (const k of ['base_url', 'client_id', 'merchant_code', 'username']) if (body.api[k] !== undefined) s.api[k] = String(body.api[k]).trim().slice(0, 200);
    if (body.api.api_key) s.api.api_key = encrypt(String(body.api.api_key).trim());
    if (body.api.clear_api_key) s.api.api_key = '';
  }
  if (s.mode === 'api') throw Object.assign(new Error('Automated carrier booking is not enabled until the carrier onboarding API specification is configured.'), { status: 501 });
  await pool.query('UPDATE stores SET shipping_settings=$2::jsonb WHERE id=$1', [storeId, JSON.stringify(s)]);
  return s;
}

function trackingUrl(settings, awb) {
  if (!awb) return '';
  return (settings.tracking_url_template || DEFAULT_TRACKING).replace(/\{awb\}/g, encodeURIComponent(awb));
}

function cleanAwb(awb) {
  const v = String(awb || '').trim().replace(/\s+/g, '').toUpperCase();
  if (!AWB_RE.test(v)) throw badRequest('AWB must be 6–32 letters, numbers or dashes');
  return v;
}

/** Save (or clear) the AWB of one order; the tracking link is built from the store's template. */
async function assignAwb(storeId, orderId, { awb, courier } = {}) {
  const s = await settingsFor(storeId);
  const value = awb === null || awb === '' ? null : cleanAwb(awb);
  if (value) {
    const { rows: dup } = await pool.query('SELECT order_number FROM orders WHERE store_id=$1 AND tracking_number=$2 AND id<>$3 LIMIT 1', [storeId, value, orderId]);
    if (dup.length) throw badRequest(`AWB ${value} is already on order ${dup[0].order_number}`);
  }
  const { rows } = await pool.query(
    `UPDATE orders SET tracking_number=$3, courier=$4, tracking_url=$5, updated_at=NOW() WHERE id=$1 AND store_id=$2 RETURNING *`,
    [orderId, storeId, value, value ? (String(courier || '').trim().slice(0, 40) || s.courier_name) : null, value ? trackingUrl(s, value) : null]
  );
  return rows[0] || null;
}

async function listShipments(storeId, { stage = 'ready', from, to } = {}) {
  const statuses = SHIP_STAGES[stage] || SHIP_STAGES.ready;
  const params = [storeId, statuses];
  let range = '';
  if (from && to) {
    params.push(from, to);
    range = (stage === 'ready')
      ? "AND ((o.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $3 AND $4 OR o.status IN ('new','confirmed','paid') OR o.payment_status = 'paid')"
      : "AND (o.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $3 AND $4";
  }
  const { rows } = await pool.query(
    `SELECT o.id, o.order_number, o.customer_name, o.customer_phone, o.shipping_address, o.items, o.total_amount, o.payment_method,
            o.payment_status, o.status, o.tracking_number, o.courier, o.tracking_url, o.shipped_at, o.delivered_at, o.created_at, o.actual_shipping_cost,
            (SELECT event_type FROM carrier_webhook_events e WHERE e.store_id=o.store_id AND e.awb=o.tracking_number ORDER BY e.received_at DESC LIMIT 1) AS latest_carrier_event
       FROM orders o WHERE o.store_id=$1 AND (o.status = ANY($2) OR (o.payment_status = 'paid' AND o.status NOT IN ('cancelled', 'delivered', 'shipped'))) ${range}
      ORDER BY o.created_at ASC LIMIT 1000`, params);
  return rows;
}

// ── Ekart API adapter (OpenAPI 3.1.0 Spec Aligned) ──
const ekartApi = {
  ready(s) {
    return !!(s && s.api && s.api.base_url && s.api.client_id && s.api.merchant_code && (s.api.api_key || s.api.password));
  },
  normalizeBaseUrl(url) {
    const u = String(url || 'https://app.elite.ekartlogistics.in').trim().replace(/\/api\/?$/i, '');
    return u.replace(/\/$/, '');
  },
  async getToken(s) {
    const apiKey = s.api.api_key ? decrypt(s.api.api_key) : '';
    const username = s.api.username || s.api.client_id || '';
    const password = s.api.password || apiKey || '';
    if (!this.ready(s)) throw badRequest('Carrier API credentials are incomplete.');
    const base = this.normalizeBaseUrl(s.api.base_url);
    const clientId = s.api.client_id;
    try {
      const r = await fetch(`${base}/integrations/v2/auth/token/${encodeURIComponent(clientId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ username, password }),
        signal: AbortSignal.timeout(20000)
      });
      const data = await r.json().catch(() => ({}));
      if (r.ok && data.access_token) return data.access_token;
      throw new Error(data.remark || data.message || data.error || `HTTP ${r.status}`);
    } catch (e) {
      throw e;
    }
  },
  /** Book a forward shipment via PUT /api/v1/package/create matching Ekart OpenAPI 3.1 spec */
  async createShipment(s, order, store) {
    throw Object.assign(new Error('Automated carrier booking is unavailable until the carrier-specific onboarding API specification has been configured. Book on the carrier portal and save the AWB manually.'), { status: 501 });
    /* Kept as a reference only; do not send this unverified payload to a live carrier.
    const token = await this.getToken(s);
    const base = this.normalizeBaseUrl(s.api.base_url);

    const a = typeof order.shipping_address === 'string' ? JSON.parse(order.shipping_address || '{}') : (order.shipping_address || {});
    const items = Array.isArray(order.items) ? order.items : (typeof order.items === 'string' ? JSON.parse(order.items || '[]') : []);
    const qty = items.reduce((sum, it) => sum + Math.max(1, Number(it.quantity) || 1), 0) || 1;
    const desc = items.map(it => `${it.name || 'Product'} (x${Math.max(1, Number(it.quantity) || 1)})`).join(', ').slice(0, 200) || 'General Goods';

    const total = Number(order.total_amount) || 0;
    const gst = Number(order.gst_amount) || 0;
    const taxable = Math.max(1, Math.round((total - gst) * 100) / 100);
    const isCod = order.payment_method === 'cod';

    const custPhone = String(order.customer_phone || '').replace(/\D/g, '').slice(-10);
    const custPin = String(order.pincode || a.pincode || '').replace(/\D/g, '').slice(0, 6);
    const storePin = String(store.pincode || '').replace(/\D/g, '').slice(0, 6);
    const storePhone = String(store.whatsapp_number || '').replace(/\D/g, '').slice(-10);
    const dropAddress = [a.line1 || a.address || (typeof order.shipping_address === 'string' ? '' : ''), a.line2].filter(Boolean).join(', ');
    if (!order.order_number || !order.customer_name || custPhone.length !== 10 || !dropAddress || custPin.length !== 6 || !a.city || !a.state || !store.store_name || !store.address || storePin.length !== 6 || storePhone.length !== 10) {
      throw badRequest('Shipment booking needs complete customer and pickup address, 10 digit phone, and 6 digit PIN details.');
    }

    const payload = {
      seller_name: store.store_name,
      seller_address: store.address,
      seller_gst_tin: store.gst_number || '',
      seller_gst_amount: gst,
      consignee_gst_amount: 0,
      integrated_gst_amount: 0,
      order_number: order.order_number,
      invoice_number: order.invoice_number || order.order_number,
      invoice_date: new Date(order.created_at || Date.now()).toISOString().slice(0, 10),
      consignee_name: order.customer_name,
      consignee_alternate_phone: custPhone,
      products_desc: desc,
      payment_mode: isCod ? 'COD' : 'Prepaid',
      category_of_goods: String(items[0]?.category || '').slice(0, 80),
      total_amount: Math.max(1, total),
      tax_value: gst,
      taxable_amount: taxable,
      commodity_value: taxable.toFixed(2),
      cod_amount: isCod ? total : 0,
      quantity: qty,
      weight: 500,
      length: 15,
      height: 10,
      width: 10,
      return_reason: '',
      service: 'SURFACE',
      drop_location: {
        name: order.customer_name || 'Customer',
        address: dropAddress,
        pin: Number(custPin),
        phone: Number(custPhone),
        city: a.city,
        state: a.state,
        country: 'India',
        location_type: 'Home'
      },
      pickup_location: {
        name: store.store_name || 'Smeram Industries',
        address: store.address || '61-A, V.C.V Layout, RS Puram',
        pin: Number(storePin),
        phone: Number(storePhone),
        city: store.city,
        state: store.state,
        country: 'India',
        location_type: 'Office'
      },
      return_location: {
        name: store.store_name || 'Smeram Industries',
        address: store.address || '61-A, V.C.V Layout, RS Puram',
        pin: Number(storePin),
        phone: Number(storePhone),
        city: store.city,
        state: store.state,
        country: 'India',
        location_type: 'Office'
      }
    };

    const r = await fetch(`${base}/api/v1/package/create`, {
      method: 'PUT',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(25000)
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.status === false) {
      throw Object.assign(new Error(data.remark || data.message || data.error || `Ekart create failed (${r.status})`), { status: 502 });
    }
    const awb = data.tracking_id || data.barcodes?.wbn;
    if (!awb) throw Object.assign(new Error('Carrier response did not include an AWB; booking was not recorded.'), { status: 502 });
    return { awb, tracking_id: data.tracking_id, barcodes: data.barcodes, vendor: data.vendor };
    */
  }
};

function createWebhookSecret() { return crypto.randomBytes(32).toString('hex'); }
function verifyWebhook(rawBody, signature, encryptedSecret) {
  if (!signature || !encryptedSecret) return false;
  const supplied = String(signature).replace(/^sha256=/i, '').trim();
  const expected = crypto.createHmac('sha256', decrypt(encryptedSecret)).update(rawBody || Buffer.alloc(0)).digest('hex');
  try { return crypto.timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(expected, 'hex')); } catch (_) { return false; }
}

module.exports = { MODES, DEFAULT_TRACKING, SHIP_STAGES, defaults, settingsFor, publicSettings, saveSettings, trackingUrl, cleanAwb, assignAwb, listShipments, ekartApi, createWebhookSecret, verifyWebhook, encrypt };
