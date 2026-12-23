const router = require('express').Router();
const crypto = require('crypto');
const pool = require('../db');
const auth = require('../middleware/auth');
const { storeFor, fail, positiveId } = require('./routeHelpers');
const { storeEntitlement } = require('../services/plan-entitlements');
const orderEvents = require('../services/order-events');

const ROLES = ['operator','manager','support'];
const CAPABILITIES = ['products','inventory','orders','customers','analytics','marketing','support','shipping','finance','settings','upload'];
const inviteHash = token => crypto.createHash('sha256').update(token).digest('hex');

async function recordStaffEvent(store, actor, member, action, beforeData = null, afterData = null) {
  await pool.query(`INSERT INTO store_staff_events(store_id,actor_id,actor_name,actor_email,staff_id,staff_email,action,before_data,after_data)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb)`, [store.id, actor.id || null, actor.name || actor.email || 'Store owner', actor.email || null,
    member.id || null, member.email || null, action, beforeData ? JSON.stringify(beforeData) : null, afterData ? JSON.stringify(afterData) : null]);
}

async function deliverInvite(req, store, member, token) {
  if (!process.env.RESEND_API_KEY) throw new Error('Staff invitation email is not configured. Set RESEND_API_KEY.');
  const base = String(process.env.FRONTEND_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const link = `${base}/auth/staff-invite.html?token=${encodeURIComponent(token)}`;
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.FROM_EMAIL || 'ZKCommerce <onboarding@resend.dev>',
      to: [member.email],
      subject: `You're invited to join ${store.store_name || 'a ZKCommerce store'}`,
      html: `<p>Hello ${String(member.name).replace(/[&<>"']/g, '')},</p><p>You have been invited to join <strong>${String(store.store_name || 'this store').replace(/[&<>"']/g, '')}</strong> as a ${member.role}.</p><p><a href="${link}">Accept invitation and set your password</a></p><p>This link expires in 48 hours. If you did not expect this invitation, you can ignore this email.</p>`
    })
  });
  if (!response.ok) throw new Error(`Email provider rejected invitation (${response.status}).`);
}

router.get('/', auth, async (req,res) => {
  try {
    if (req.user.kind === 'staff') return res.status(403).json({ error: 'Only the store owner can manage staff.' });
    const store = await storeFor(req); if (!store) return res.status(404).json({ error: 'Store not found' });
    const { rows } = await pool.query('SELECT id,name,email,role,permissions,active,created_at,updated_at,invited_at,last_login,(password_hash IS NOT NULL) AS has_login FROM store_staff WHERE store_id=$1 ORDER BY created_at DESC',[store.id]);
    res.json({ staff: rows });
  } catch(e) { return fail(res,e); }
});

router.get('/audit', auth, async (req,res) => {
  try {
    if (req.user.kind === 'staff') return res.status(403).json({ error: 'Only the store owner can review staff access history.' });
    const store = await storeFor(req); if (!store) return res.status(404).json({ error: 'Store not found' });
    const { rows } = await pool.query(`SELECT id,actor_name,actor_email,staff_email,action,before_data,after_data,created_at
      FROM store_staff_events WHERE store_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`, [store.id]);
    res.json({ events: rows });
  } catch(e) { return fail(res,e); }
});

router.post('/', auth, async (req,res) => {
  let createdId = null;
  try {
    if (req.user.kind === 'staff') return res.status(403).json({ error: 'Only the store owner can invite staff.' });
    const store = await storeFor(req); if (!store) return res.status(404).json({ error: 'Store not found' });
    const name=String(req.body.name||'').trim(), email=String(req.body.email||'').trim().toLowerCase(), role=req.body.role||'operator';
    const permissions=req.body.permissions===undefined?[]:req.body.permissions;
    if(name.length<2||name.length>150||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({error:'Valid name and email are required'});
    if(!ROLES.includes(role)) return res.status(400).json({error:'Invalid staff role'});
    if(!Array.isArray(permissions)||permissions.some(p=>!CAPABILITIES.includes(p))) return res.status(400).json({error:'Permissions contain an unsupported capability'});
    if(!process.env.RESEND_API_KEY) return res.status(503).json({error:'Invitation email delivery is not configured. Set RESEND_API_KEY and FROM_EMAIL.'});
    const rawToken=crypto.randomBytes(32).toString('hex'), hash=inviteHash(rawToken), expiresAt=new Date(Date.now()+48*60*60*1000);
    const existing=await pool.query('SELECT id,password_hash FROM store_staff WHERE store_id=$1 AND email=$2',[store.id,email]);
    if(existing.rows[0]&&existing.rows[0].password_hash) return res.status(409).json({error:'This email already has an active staff login. Edit that staff record instead.'});
    const entitlement=await storeEntitlement(store.id);
    if(entitlement&&entitlement.limits.staff_limit!==null&&!existing.rows[0]){
      const {rows:[count]}=await pool.query('SELECT COUNT(*)::int AS count FROM store_staff WHERE store_id=$1 AND active=true',[store.id]);
      if(Number(count.count)>=entitlement.limits.staff_limit)return res.status(409).json({error:`Your ${entitlement.plan_code} plan allows ${entitlement.limits.staff_limit} staff account(s). Upgrade the plan to add more.`,code:'STAFF_LIMIT_REACHED',plan:entitlement.plan_code,limit:entitlement.limits.staff_limit});
    }
    let member;
    if(existing.rows[0]) {
      createdId=existing.rows[0].id;
      const {rows}=await pool.query(`UPDATE store_staff SET name=$3,role=$4,permissions=$5::jsonb,active=true,invite_token_hash=$6,invite_expires_at=$7,invited_at=NOW(),updated_at=NOW() WHERE id=$1 AND store_id=$2 RETURNING id,name,email,role`,[createdId,store.id,name,role,JSON.stringify([...new Set(permissions)]),hash,expiresAt]);
      member=rows[0];
    } else {
      const {rows}=await pool.query(`INSERT INTO store_staff(store_id,name,email,role,permissions,invite_token_hash,invite_expires_at,invited_at) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,NOW()) RETURNING id,name,email,role`,[store.id,name,email,role,JSON.stringify([...new Set(permissions)]),hash,expiresAt]);
      member=rows[0];createdId=member.id;
    }
    try { await deliverInvite(req,store,member,rawToken); }
    catch(e) {
      await pool.query('UPDATE store_staff SET invite_token_hash=NULL,invite_expires_at=NULL WHERE id=$1 AND store_id=$2',[createdId,store.id]);
      return res.status(502).json({error:`Could not send invitation email. ${e.message}`});
    }
    await recordStaffEvent(store, req.user, member, existing.rows[0] ? 'invitation_resent' : 'invited', null, { name: member.name, role: member.role, permissions: [...new Set(permissions)] });
    res.status(existing.rows[0]?200:201).json({staff:member,message:`Invitation sent to ${email}. The acceptance link expires in 48 hours.`});
  } catch(e) { return res.status(e.code==='23505'||e.code==='ER_DUP_ENTRY'?409:500).json({error:(e.code==='23505'||e.code==='ER_DUP_ENTRY')?'Staff email already exists for this store':'Unable to create staff invitation'}); }
});

router.patch('/:id', auth, async(req,res) => {
  try {
    if(req.user.kind==='staff')return res.status(403).json({error:'Only the store owner can manage staff.'});
    const store=await storeFor(req), id=positiveId(req.params.id); if(!store)return res.status(404).json({error:'Store not found'});if(!id)return res.status(400).json({error:'Invalid staff id'});
    const {name,role,permissions,active}=req.body;
    if(role!==undefined&&!ROLES.includes(role))return res.status(400).json({error:'Invalid staff role'});
    if(permissions!==undefined&&(!Array.isArray(permissions)||permissions.some(p=>!CAPABILITIES.includes(p))))return res.status(400).json({error:'Permissions contain an unsupported capability'});
    if(active!==undefined&&typeof active!=='boolean')return res.status(400).json({error:'active must be true or false'});
    if(name!==undefined&&(typeof name!=='string'||name.trim().length<2||name.trim().length>150))return res.status(400).json({error:'Name must contain 2 to 150 characters'});
    const {rows:beforeRows}=await pool.query('SELECT id,name,email,role,permissions,active FROM store_staff WHERE id=$1 AND store_id=$2',[id,store.id]);
    if(!beforeRows.length)return res.status(404).json({error:'Staff member not found'});
    const before=beforeRows[0];
    const {rows}=await pool.query(`UPDATE store_staff SET name=COALESCE($3,name),role=COALESCE($4,role),permissions=COALESCE($5::jsonb,permissions),active=COALESCE($6,active),updated_at=NOW() WHERE id=$1 AND store_id=$2 RETURNING id,name,email,role,permissions,active,created_at,updated_at,invited_at,last_login`,[id,store.id,name===undefined?null:name.trim(),role||null,permissions===undefined?null:JSON.stringify([...new Set(permissions)]),active===undefined?null:active]);
    if(!rows.length)return res.status(404).json({error:'Staff member not found'});
    const member=rows[0],after={name:member.name,role:member.role,permissions:member.permissions,active:member.active};
    if (active === false) {
      const { rows: released } = await pool.query('UPDATE orders SET assigned_staff_id=NULL,assigned_at=NULL,assigned_by=NULL,updated_at=NOW() WHERE store_id=$1 AND assigned_staff_id=$2 RETURNING id', [store.id, id]);
      for (const order of released) {
        try { await orderEvents.record(pool, { storeId: store.id, orderId: order.id, actor: req.user, eventType: 'fulfillment_unassigned', title: `Fulfillment unassigned after ${member.name} was deactivated`, detail: 'Assign this order to an active staff member.' }); }
        catch (e) { console.warn('[Staff] order assignment event warning:', e.message); }
      }
    }
    if(JSON.stringify({name:before.name,role:before.role,permissions:before.permissions,active:before.active})!==JSON.stringify(after))
      await recordStaffEvent(store,req.user,member,active===false?'deactivated':active===true?'activated':'updated',before,after);
    res.json({staff:rows[0]});
  } catch(e){return fail(res,e);}
});

router.delete('/:id', auth, async(req,res) => {
  try {
    if(req.user.kind==='staff')return res.status(403).json({error:'Only the store owner can manage staff.'});
    const store=await storeFor(req),id=positiveId(req.params.id);if(!store)return res.status(404).json({error:'Store not found'});if(!id)return res.status(400).json({error:'Invalid staff id'});
    const {rows:members}=await pool.query('SELECT id,name,email,role,permissions,active FROM store_staff WHERE id=$1 AND store_id=$2',[id,store.id]);if(!members.length)return res.status(404).json({error:'Staff member not found'});
    const { rows: released } = await pool.query('UPDATE orders SET assigned_staff_id=NULL,assigned_at=NULL,assigned_by=NULL,updated_at=NOW() WHERE store_id=$1 AND assigned_staff_id=$2 RETURNING id', [store.id, id]);
    for (const order of released) {
      try { await orderEvents.record(pool, { storeId: store.id, orderId: order.id, actor: req.user, eventType: 'fulfillment_unassigned', title: `Fulfillment unassigned after ${members[0].name} was removed`, detail: 'Assign this order to an active staff member.' }); }
      catch (e) { console.warn('[Staff] order assignment event warning:', e.message); }
    }
    const member=members[0],{rowCount}=await pool.query('DELETE FROM store_staff WHERE id=$1 AND store_id=$2',[id,store.id]);if(!rowCount)return res.status(404).json({error:'Staff member not found'});
    await recordStaffEvent(store,req.user,member,'removed',member,null);res.json({deleted:true});
  }catch(e){return fail(res,e);}
});

module.exports=router;
