const pool = require('../db');

async function storeFor(req, { body = true, storeId = null } = {}) {
  const requested = Number(storeId || (body && req.body && req.body.store_id) || req.query.store_id || req.user.store_id);
  if (!Number.isSafeInteger(requested) || requested < 1) return null;
  const admin = req.user.role === 'admin';
  const storeOwnerClause = req.user.kind === 'staff' ? 'id=$3' : 'merchant_id=$3';
  const { rows } = await pool.query(
    `SELECT id,merchant_id,store_name,slug FROM stores WHERE id=$1 AND ($2::boolean OR ${storeOwnerClause})`,
    [requested, admin, req.user.kind === 'staff' ? req.user.store_id : req.user.id]
  );
  return rows[0] || null;
}

function fail(res, error) {
  console.error('[API]', error.message);
  return res.status(500).json({ error: 'Internal server error' });
}

function positiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

module.exports = { storeFor, fail, positiveId };
