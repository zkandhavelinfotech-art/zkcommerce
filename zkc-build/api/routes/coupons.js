const router = require('express').Router();
const pool = require('../db');
const auth = require('../middleware/auth');
const { storeFor, fail, positiveId } = require('./routeHelpers');

function nullableNumber(value) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : NaN;
}
function idList(value) {
  if(value===undefined||value===null||value==='')return [];
  let source=value;if(typeof value==='string'){try{const parsed=JSON.parse(value);source=Array.isArray(parsed)?parsed:value.split(',').map(item=>item.trim()).filter(Boolean)}catch(_){source=value.split(',').map(item=>item.trim()).filter(Boolean)}}
  if(!Array.isArray(source))return null;
  const ids=[...new Set(source.map(Number))];
  return ids.length<=500&&ids.every(id=>Number.isSafeInteger(id)&&id>0)?ids:null;
}
async function validateEligibility(storeId,products,categories) {
  if(products===null||categories===null)return 'Product and category selections must be valid IDs';
  if(products.length){const {rows}=await pool.query('SELECT id FROM products WHERE store_id=$1 AND id=ANY($2::bigint[])',[storeId,products]);if(rows.length!==products.length)return 'One or more selected products do not belong to this store';}
  if(categories.length){const {rows}=await pool.query('SELECT id FROM categories WHERE store_id=$1 AND id=ANY($2::bigint[])',[storeId,categories]);if(rows.length!==categories.length)return 'One or more selected categories do not belong to this store';}
  return null;
}
function validate(coupon) {
  if (!/^[A-Z0-9_-]{3,40}$/.test(String(coupon.code || '').toUpperCase())) return 'Coupon code must be 3–40 letters, numbers, dashes, or underscores';
  if (!['percent','fixed'].includes(coupon.discount_type) || !Number.isFinite(Number(coupon.discount_value)) || Number(coupon.discount_value) <= 0) return 'Enter a positive percentage or fixed discount';
  if (coupon.discount_type === 'percent' && Number(coupon.discount_value) > 100) return 'Percent discount cannot exceed 100';
  for (const field of ['minimum_order','max_discount']) {
    const number = nullableNumber(coupon[field]);
    if (Number.isNaN(number) || (number !== null && number < 0) || (field === 'max_discount' && number === 0)) return `${field === 'minimum_order' ? 'Minimum order' : 'Maximum discount'} must be a positive amount`;
  }
  if (coupon.usage_limit !== undefined && coupon.usage_limit !== null && coupon.usage_limit !== '' && (!Number.isInteger(Number(coupon.usage_limit)) || Number(coupon.usage_limit) < 1)) return 'Usage limit must be a positive whole number';
  for (const field of ['starts_at','expires_at']) if (coupon[field] && Number.isNaN(new Date(coupon[field]).getTime())) return `Invalid ${field.replace('_',' ')} date`;
  if (coupon.starts_at && coupon.expires_at && new Date(coupon.starts_at) >= new Date(coupon.expires_at)) return 'Expiry must be after the start date';
  if (coupon.active !== undefined && typeof coupon.active !== 'boolean') return 'Active must be true or false';
  return null;
}
function discountFor(coupon, amount) {
  let discount = coupon.discount_type === 'percent' ? Math.round(amount * Number(coupon.discount_value) / 100) : Math.min(amount, Number(coupon.discount_value));
  if (coupon.max_discount !== null && coupon.max_discount !== undefined) discount = Math.min(discount, Number(coupon.max_discount));
  return Math.max(0, Math.min(amount, discount));
}
function isDuplicate(error) { return error.code === '23505' || error.code === 'ER_DUP_ENTRY'; }

router.get('/', auth, async (req,res) => {
  try { const store=await storeFor(req);if(!store)return res.status(404).json({error:'Store not found'});const {rows}=await pool.query('SELECT * FROM coupons WHERE store_id=$1 ORDER BY created_at DESC',[store.id]);res.json({coupons:rows}); }
  catch(error){return fail(res,error);}
});

router.get('/performance',auth,async(req,res)=>{
  try{
    const store=await storeFor(req);if(!store)return res.status(404).json({error:'Store not found'});
    const {rows}=await pool.query(`SELECT c.id,c.code,c.discount_type,c.discount_value,c.active,
        COUNT(o.id)::int AS all_redemptions,
        COUNT(CASE WHEN o.status NOT IN ('cancelled','returned','failed') AND (o.payment_status='paid' OR o.payment_method='cod') THEN 1 END)::int AS qualifying_orders,
        COALESCE(SUM(CASE WHEN o.status NOT IN ('cancelled','returned','failed') AND (o.payment_status='paid' OR o.payment_method='cod') THEN o.discount_amount ELSE 0 END),0)::numeric AS qualifying_discount,
        COALESCE(SUM(CASE WHEN o.status NOT IN ('cancelled','returned','failed') AND (o.payment_status='paid' OR o.payment_method='cod') THEN o.total_amount ELSE 0 END),0)::numeric AS qualifying_revenue
      FROM coupons c LEFT JOIN orders o ON o.store_id=c.store_id AND UPPER(o.coupon_code)=UPPER(c.code)
      WHERE c.store_id=$1 GROUP BY c.id ORDER BY qualifying_orders DESC,c.created_at DESC LIMIT 100`,[store.id]);
    res.json({coupons:rows.map(row=>({...row,all_redemptions:Number(row.all_redemptions)||0,qualifying_orders:Number(row.qualifying_orders)||0,qualifying_discount:Number(row.qualifying_discount)||0,qualifying_revenue:Number(row.qualifying_revenue)||0})),definition:'Qualifying orders exclude canceled, returned, and failed orders and include paid online or COD orders. Discount and revenue are gross order values before payment-provider fees or product costs.'});
  }catch(error){return fail(res,error);}
});

router.post('/', auth, async (req,res) => {
  try {
    const store=await storeFor(req);if(!store)return res.status(404).json({error:'Store not found'});
    const f={...req.body,code:String(req.body.code||'').trim().toUpperCase(),active:req.body.active===undefined?true:req.body.active};
    const products=idList(f.eligible_product_ids),categories=idList(f.eligible_category_ids),issue=validate(f)||await validateEligibility(store.id,products,categories);if(issue)return res.status(400).json({error:issue});
    const {rows}=await pool.query(`INSERT INTO coupons(store_id,code,discount_type,discount_value,minimum_order,max_discount,usage_limit,starts_at,expires_at,active,eligible_product_ids,eligible_category_ids)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,[store.id,f.code,f.discount_type,Number(f.discount_value),Number(f.minimum_order||0),nullableNumber(f.max_discount),f.usage_limit===''||f.usage_limit==null?null:Number(f.usage_limit),f.starts_at||null,f.expires_at||null,f.active,JSON.stringify(products),JSON.stringify(categories)]);
    res.status(201).json({coupon:rows[0]});
  } catch(error){return res.status(isDuplicate(error)?409:500).json({error:isDuplicate(error)?'Coupon code already exists for this store':'Unable to create coupon'});}
});

router.put('/:id', auth, async (req,res) => {
  try {
    const store=await storeFor(req),id=positiveId(req.params.id);if(!store)return res.status(404).json({error:'Store not found'});if(!id)return res.status(400).json({error:'Invalid coupon id'});
    const current=await pool.query('SELECT * FROM coupons WHERE id=$1 AND store_id=$2',[id,store.id]);if(!current.rows.length)return res.status(404).json({error:'Coupon not found'});
    const old=current.rows[0],f=req.body;
    const merged={code:f.code===undefined?old.code:String(f.code).trim().toUpperCase(),discount_type:f.discount_type===undefined?(old.discount_type==='percentage'?'percent':old.discount_type):f.discount_type,discount_value:f.discount_value===undefined?old.discount_value:f.discount_value,minimum_order:f.minimum_order===undefined?(old.minimum_order??old.min_order_amount??0):f.minimum_order,max_discount:f.max_discount===undefined?old.max_discount:f.max_discount,usage_limit:f.usage_limit===undefined?old.usage_limit:f.usage_limit,starts_at:f.starts_at===undefined?old.starts_at:f.starts_at,expires_at:f.expires_at===undefined?old.expires_at:f.expires_at,active:f.active===undefined?(old.active===true||old.active===1||old.active==='1'):f.active,eligible_product_ids:f.eligible_product_ids===undefined?old.eligible_product_ids:f.eligible_product_ids,eligible_category_ids:f.eligible_category_ids===undefined?old.eligible_category_ids:f.eligible_category_ids};
    const products=idList(merged.eligible_product_ids),categories=idList(merged.eligible_category_ids),issue=validate(merged)||await validateEligibility(store.id,products,categories);if(issue)return res.status(400).json({error:issue});
    const {rows}=await pool.query(`UPDATE coupons SET code=$3,discount_type=$4,discount_value=$5,minimum_order=$6,max_discount=$7,usage_limit=$8,starts_at=$9,expires_at=$10,active=$11,eligible_product_ids=$12,eligible_category_ids=$13 WHERE id=$1 AND store_id=$2 RETURNING *`,[id,store.id,merged.code,merged.discount_type,Number(merged.discount_value),Number(merged.minimum_order||0),nullableNumber(merged.max_discount),merged.usage_limit===''||merged.usage_limit==null?null:Number(merged.usage_limit),merged.starts_at||null,merged.expires_at||null,merged.active,JSON.stringify(products),JSON.stringify(categories)]);
    res.json({coupon:rows[0]});
  } catch(error){return res.status(isDuplicate(error)?409:500).json({error:isDuplicate(error)?'Coupon code already exists for this store':'Unable to update coupon'});}
});

router.delete('/:id', auth, async (req,res) => {
  try {const store=await storeFor(req),id=positiveId(req.params.id);if(!store)return res.status(404).json({error:'Store not found'});if(!id)return res.status(400).json({error:'Invalid coupon id'});const {rowCount}=await pool.query('DELETE FROM coupons WHERE id=$1 AND store_id=$2',[id,store.id]);if(!rowCount)return res.status(404).json({error:'Coupon not found'});res.json({deleted:true});}
  catch(error){return fail(res,error);}
});

router.post('/validate/:slug', async (req,res) => {
  try {
    const cartItems=Array.isArray(req.body.items)?req.body.items:[],code=String(req.body.code||'').trim(),amount=Number(req.body.subtotal),itemIds=idList(cartItems.map(item=>item.product_id));
    if(!code||!Number.isFinite(amount)||amount<0)return res.status(400).json({valid:false,error:'Coupon code and a non-negative subtotal are required'});
    const {rows}=await pool.query(`SELECT c.*,s.published_snapshot FROM coupons c JOIN stores s ON s.id=c.store_id WHERE s.slug=$1 AND s.status IN ('published','live') AND upper(c.code)=upper($2) AND c.active=true AND (c.starts_at IS NULL OR c.starts_at<=NOW()) AND (c.expires_at IS NULL OR c.expires_at>NOW()) AND (c.usage_limit IS NULL OR c.used_count<c.usage_limit)`,[req.params.slug,code]);
    if(!rows.length)return res.status(404).json({valid:false,error:'Coupon is invalid, expired, or its usage limit was reached'});
    const coupon=rows[0];if(amount<Number(coupon.minimum_order))return res.status(400).json({valid:false,error:`Minimum order amount is ₹${coupon.minimum_order}`});
    const products=Array.isArray(coupon.eligible_product_ids)?coupon.eligible_product_ids:JSON.parse(coupon.eligible_product_ids||'[]'),categories=Array.isArray(coupon.eligible_category_ids)?coupon.eligible_category_ids:JSON.parse(coupon.eligible_category_ids||'[]');
    let eligibleSubtotal=amount;
    if(products.length||categories.length){let snapshot=coupon.published_snapshot;if(typeof snapshot==='string')snapshot=JSON.parse(snapshot);const catalog=new Map((snapshot?.products||[]).map(product=>[String(product.id),product]));eligibleSubtotal=Number(cartItems.reduce((sum,item)=>{const product=catalog.get(String(item.product_id));if(!product)return sum;const eligible=products.includes(Number(item.product_id))||categories.includes(Number(product.category_id));return eligible?sum+Number(item.price||product.price||0)*Number(item.quantity||1):sum},0));if(eligibleSubtotal<=0)return res.status(400).json({valid:false,error:'This coupon does not apply to the products in your cart'});}
    res.json({valid:true,code:coupon.code,discount:discountFor(coupon,eligibleSubtotal)});
  } catch(error){return res.status(500).json({valid:false,error:'Unable to validate coupon'});}
});

module.exports=router;
