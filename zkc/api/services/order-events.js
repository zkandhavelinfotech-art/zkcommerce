async function record(db, { storeId, orderId, actor = null, eventType, title, detail = null, metadata = {} }) {
  if (!storeId || !orderId || !eventType || !title) return;
  const actorName = actor && (actor.name || actor.email || actor.username) || null;
  const actorType = actor ? (actor.kind === 'staff' ? 'staff' : actor.role === 'admin' ? 'admin' : 'merchant') : 'system';
  await db.query(`INSERT INTO order_events(store_id,order_id,actor_id,actor_name,actor_type,event_type,title,detail,metadata)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
    [storeId, orderId, actor && actor.id || null, actorName, actorType, eventType, String(title).slice(0, 150), detail == null ? null : String(detail).slice(0, 4000), JSON.stringify(metadata || {})]);
}

async function list(db, storeId, orderId, limit = 100) {
  const { rows } = await db.query(`SELECT id,order_id,actor_id,actor_name,actor_type,event_type,title,detail,metadata,created_at
    FROM order_events WHERE store_id=$1 AND order_id=$2 ORDER BY created_at DESC,id DESC LIMIT $3`, [storeId, orderId, limit]);
  return rows;
}

module.exports = { record, list };
