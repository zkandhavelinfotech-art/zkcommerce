const jwt = require('jsonwebtoken');
const pool = require('../db');

const ROLE_PERMISSIONS = {
  manager: ['products','inventory','orders','customers','analytics','marketing','support','shipping','finance','settings','upload'],
  operator: ['products','inventory','orders','shipping','upload'],
  support: ['orders','customers','support']
};

function capabilityFor(req) {
  const route = String(req.baseUrl || '').replace(/^\/api\//, '').split('/')[0];
  const map = {
    products:'products', categories:'products', inventory:'inventory',
    orders:'orders', returns:'orders', shipments:'shipping', shipping:'shipping',
    customers:'customers', analytics:'analytics', marketing:'marketing', coupons:'marketing',
    loyalty:'marketing', affiliates:'marketing', recurring:'marketing', 'flash-sales':'marketing',
    blog:'marketing', reviews:'support', invoices:'finance', gst:'finance', payments:'finance',
    stores:'settings', deployment:'settings', meta:'settings', whatsapp:'settings', notify:'support',
    upload:'upload'
  };
  return map[route] || null;
}

module.exports = async function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.replace(/^Bearer\s+/i, '') || req.query.token;
  if (!token) return res.status(401).json({ error: 'No token provided' });
  try {
    const claims = jwt.verify(token, process.env.JWT_SECRET);
    if (claims.kind === 'staff') {
      const { rows } = await pool.query(
        'SELECT id,store_id,name,email,role,permissions,active FROM store_staff WHERE id=$1 AND store_id=$2',
        [claims.id, claims.store_id]
      );
      const staff = rows[0];
      if (!staff || !staff.active) return res.status(401).json({ error: 'Staff account is inactive' });
      const rolePermissions = ROLE_PERMISSIONS[staff.role] || [];
      const configured = Array.isArray(staff.permissions) ? staff.permissions : [];
      const permissions = configured.length ? configured : rolePermissions;
      const capability = capabilityFor(req);
      const selfProfile = req.baseUrl === '/api/auth' && req.path === '/me';
      if (!selfProfile && (req.baseUrl === '/api/staff' || !capability || !permissions.includes(capability))) {
        return res.status(403).json({ error: 'Your staff role does not allow this action' });
      }
      req.user = { id: staff.id, name: staff.name, email: staff.email, role: staff.role, store_id: staff.store_id, kind: 'staff', permissions };
    } else {
      req.user = claims;
    }
    next();
  } catch (e) {
    if (e.name === 'JsonWebTokenError' || e.name === 'TokenExpiredError') return res.status(401).json({ error: 'Invalid or expired token' });
    console.error('[Auth] Staff session check failed:', e.message);
    return res.status(500).json({ error: 'Unable to validate session' });
  }
};

module.exports.ROLE_PERMISSIONS = ROLE_PERMISSIONS;
