const pool = require('../db');

const PLANS = {
  starter: { monthly_price: 399, product_limit: 100, staff_limit: 1 },
  growth: { monthly_price: 799, product_limit: 1000, staff_limit: 5 },
  enterprise: { monthly_price: 1999, product_limit: null, staff_limit: null }
};

function limitsFor(planCode) { return PLANS[PLANS[planCode] ? planCode : 'starter']; }

async function storeEntitlement(storeId) {
  const { rows } = await pool.query('SELECT id,plan_code,billing_status,trial_ends_at,billing_period_end,billing_due_at FROM stores WHERE id=$1', [storeId]);
  if (!rows.length) return null;
  const store = rows[0];
  const now=Date.now();
  const expiredTrial = store.billing_status === 'trial' && store.trial_ends_at && new Date(store.trial_ends_at).getTime() <= now;
  const canceled=store.billing_status==='canceled';
  const overdue=store.billing_status==='past_due'&&store.billing_due_at&&new Date(store.billing_due_at).getTime()<=now;
  const downgrade=expiredTrial||canceled||overdue;
  const planCode = downgrade ? 'starter' : (PLANS[store.plan_code] ? store.plan_code : 'starter');
  return { ...store, plan_code: planCode, billing_status: (expiredTrial||overdue) ? 'past_due' : store.billing_status, limits: limitsFor(planCode) };
}

module.exports = { PLANS, limitsFor, storeEntitlement };
