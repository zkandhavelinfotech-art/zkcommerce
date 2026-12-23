// WhatsApp sender settings (ZKWAConnect / Gupshup / one-click) and the message outbox.
const router = require('express').Router();
const pool = require('../db');
const auth = require('../middleware/auth');
const waSender = require('../services/wa-sender');
const orderMessages = require('../services/order-messages');
const { storeFor } = require('./routeHelpers');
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

// Keep segment campaign copy as a draft until a consent-aware delivery flow is available.
router.get('/campaigns', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const { rows } = await pool.query(`SELECT d.id,d.name,d.message,d.segment_id,d.created_at,d.updated_at,s.name AS segment_name
      FROM whatsapp_campaign_drafts d JOIN customer_segments s ON s.id=d.segment_id AND s.store_id=d.store_id
      WHERE d.store_id=$1 ORDER BY d.updated_at DESC LIMIT 100`, [store.id]);
    res.json({ campaigns: rows });
  } catch (e) { fail(res, e); }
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

router.delete('/campaigns/:id', auth, async (req, res) => {
  try {
    const store = await storeFor(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const { rowCount } = await pool.query('DELETE FROM whatsapp_campaign_drafts WHERE id=$1 AND store_id=$2', [req.params.id, store.id]);
    if (!rowCount) return res.status(404).json({ error: 'Campaign draft not found' });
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

module.exports = router;
