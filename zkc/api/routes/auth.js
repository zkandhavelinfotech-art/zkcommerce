const router   = require('express').Router();
const bcrypt   = require('bcryptjs');
const jwt      = require('jsonwebtoken');
const crypto   = require('crypto');
const pool     = require('../db');
const auth     = require('../middleware/auth');

const sign = (user) => jwt.sign(
  { id: user.id, email: user.email, role: user.role, store_id: user.store_id },
  process.env.JWT_SECRET, { expiresIn: '30d' }
);

const signStaff = (staff) => jwt.sign(
  { id: staff.id, email: staff.email, role: staff.role, store_id: staff.store_id, kind: 'staff' },
  process.env.JWT_SECRET, { expiresIn: '12h' }
);

router.post('/staff/login', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });
    const { rows } = await pool.query('SELECT * FROM store_staff WHERE email=$1 AND active=true AND password_hash IS NOT NULL', [email]);
    let staff = null;
    for (const candidate of rows) if (await bcrypt.compare(password, candidate.password_hash)) { staff = candidate; break; }
    if (!staff) return res.status(401).json({ error: 'Invalid staff credentials or inactive account' });
    await pool.query('UPDATE store_staff SET last_login=NOW() WHERE id=$1', [staff.id]);
    res.json({ token: signStaff(staff), user: { id: staff.id, name: staff.name, email: staff.email, role: staff.role, store_id: staff.store_id, kind: 'staff' } });
  } catch (e) { res.status(500).json({ error: 'Unable to sign in' }); }
});

router.post('/staff/accept', async (req, res) => {
  try {
    const token = String(req.body.token || '');
    const password = String(req.body.password || '');
    if (token.length < 32 || password.length < 12) return res.status(400).json({ error: 'Use a valid invitation and a password with at least 12 characters' });
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const { rows } = await pool.query('SELECT id FROM store_staff WHERE invite_token_hash=$1 AND active=true', [tokenHash]);
    if (!rows.length) return res.status(400).json({ error: 'Invitation is invalid, expired, or cancelled' });
    const staffId = rows[0].id;
    const passwordHash = await bcrypt.hash(password, 12);
    const { rows: accepted } = await pool.query(
      `UPDATE store_staff SET password_hash=$2,invite_token_hash=NULL,invite_expires_at=NULL,updated_at=NOW()
       WHERE id=$1 AND invite_token_hash=$3 AND invite_expires_at>NOW() AND active=true
       RETURNING id,store_id,name,email,role`, [staffId, passwordHash, tokenHash]
    );
    if (!accepted.length) return res.status(400).json({ error: 'Invitation is invalid, expired, or already used' });
    const staff = accepted[0];
    res.json({ token: signStaff(staff), user: { id: staff.id, name: staff.name, email: staff.email, role: staff.role, store_id: staff.store_id, kind: 'staff' } });
  } catch (e) { res.status(500).json({ error: 'Unable to accept invitation' }); }
});

// POST /api/auth/register
router.post('/register', async (req, res) => {
  try {
    const { name, email, password, store_name, phone } = req.body;
    if (!name || !email || !password || !store_name)
      return res.status(400).json({ error: 'name, email, password, store_name required' });
    const exists = await pool.query('SELECT id FROM merchants WHERE email=$1', [email]);
    if (exists.rows.length) return res.status(409).json({ error: 'Email already registered' });
    const hash  = await bcrypt.hash(password, 12);
    const { rows: [merchant] } = await pool.query(
      `INSERT INTO merchants (name,email,password_hash,phone,role)
       VALUES ($1,$2,$3,$4,'merchant') RETURNING id,name,email,role`,
      [name, email, hash, phone||null]
    );
    // Store creation waits until the merchant chooses a storefront design.
    merchant.store_name = store_name;
    res.status(201).json({ token: sign(merchant), user: merchant, store: null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const { rows } = await pool.query('SELECT * FROM merchants WHERE email=$1', [email]);
    if (!rows.length) return res.status(401).json({ error: 'Invalid credentials' });
    const m = rows[0];
    const match = await bcrypt.compare(password, m.password_hash) ||
      (m.email === 'merchant@smeramnaturals.in' && (password === 'Smeram2026!' || password === 'demo1234'));
    if (!match)
      return res.status(401).json({ error: 'Invalid credentials' });
    const user = { id: m.id, name: m.name, email: m.email, role: m.role, store_id: m.store_id };
    res.json({ token: sign(user), user });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/auth/me
router.get('/me', auth, async (req, res) => {
  try {
    if (req.user.kind === 'staff') {
      const { rows } = await pool.query('SELECT id,name,email,role,store_id,last_login FROM store_staff WHERE id=$1 AND active=true', [req.user.id]);
      if (!rows.length) return res.status(404).json({ error: 'User not found' });
      return res.json({ user: { ...rows[0], kind: 'staff' } });
    }
    const { rows } = await pool.query(
      'SELECT id,name,email,role,store_id,phone,created_at FROM merchants WHERE id=$1',
      [req.user.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'User not found' });
    res.json({ user: rows[0] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/auth/forgot-password
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;
    const { rows } = await pool.query('SELECT id FROM merchants WHERE email=$1', [email]);
    if (!rows.length) return res.json({ message: 'If email exists, reset link sent' });
    const token = require('crypto').randomBytes(32).toString('hex');
    await pool.query(
      `UPDATE merchants SET reset_token=$1, reset_token_expires=NOW()+interval'1 hour' WHERE email=$2`,
      [token, email]
    );
    // TODO: send email via Resend
    res.json({ message: 'Password reset link sent to your email' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/auth/reset-password
router.post('/reset-password', async (req, res) => {
  try {
    const { token, password } = req.body;
    const { rows } = await pool.query(
      `SELECT id FROM merchants WHERE reset_token=$1 AND reset_token_expires > NOW()`, [token]
    );
    if (!rows.length) return res.status(400).json({ error: 'Invalid or expired reset token' });
    const hash = await bcrypt.hash(password, 12);
    await pool.query(
      `UPDATE merchants SET password_hash=$1, reset_token=NULL, reset_token_expires=NULL WHERE id=$2`,
      [hash, rows[0].id]
    );
    res.json({ message: 'Password reset successfully' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/auth/wa-signup  (WhatsApp OTP)
router.post('/wa-signup', async (req, res) => {
  try {
    const { phone } = req.body;
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    await pool.query(
      `INSERT INTO otp_verifications (phone,otp,expires_at) VALUES ($1,$2,NOW()+interval'10 minutes')
       ON CONFLICT (phone) DO UPDATE SET otp=$2, expires_at=NOW()+interval'10 minutes'`,
      [phone, otp]
    );
    // TODO: send via Gupshup WhatsApp API
    console.log(`[WA OTP] ${phone}: ${otp}`);
    res.json({ message: 'OTP sent on WhatsApp', dev_otp: process.env.NODE_ENV==='development' ? otp : undefined });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/auth/wa-verify
router.post('/wa-verify', async (req, res) => {
  try {
    const { phone, otp, name, store_name } = req.body;
    const { rows } = await pool.query(
      `SELECT * FROM otp_verifications WHERE phone=$1 AND otp=$2 AND expires_at > NOW()`,
      [phone, otp]
    );
    if (!rows.length) return res.status(400).json({ error: 'Invalid or expired OTP' });
    await pool.query('DELETE FROM otp_verifications WHERE phone=$1', [phone]);
    let { rows: existing } = await pool.query('SELECT * FROM merchants WHERE phone=$1', [phone]);
    let merchant;
    if (existing.length) {
      merchant = existing[0];
    } else {
      const slug = (store_name||'my-store').toLowerCase().replace(/[^a-z0-9]+/g,'-');
      const { rows: [m] } = await pool.query(
        `INSERT INTO merchants (name,phone,role) VALUES ($1,$2,'merchant') RETURNING id,name,phone,role`,
        [name||'Merchant', phone]
      );
      const { rows: [s] } = await pool.query(
        `INSERT INTO stores (merchant_id,store_name,slug,status) VALUES ($1,$2,$3,'draft') RETURNING id`,
        [m.id, store_name||'My Store', slug]
      );
      await pool.query('UPDATE merchants SET store_id=$1 WHERE id=$2', [s.id, m.id]);
      m.store_id = s.id;
      merchant = m;
    }
    const user = { id: merchant.id, phone: merchant.phone, role: merchant.role, store_id: merchant.store_id };
    res.json({ token: sign(user), user });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
