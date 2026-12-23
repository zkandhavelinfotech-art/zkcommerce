const router = require('express').Router();
const pool   = require('../db');
const auth   = require('../middleware/auth');
const inventory = require('../services/inventory');
const { storeFor } = require('./routeHelpers');
const { storeEntitlement } = require('../services/plan-entitlements');

// Net weight / volume of the product, e.g. 100 ml or 450 g.
function netQuantity(body) {
  const value = body.net_quantity_value === '' || body.net_quantity_value === null || body.net_quantity_value === undefined ? null : Number(body.net_quantity_value);
  const unit = body.net_quantity_unit ? String(body.net_quantity_unit).toLowerCase() : null;
  if (value !== null && !(value > 0)) throw Object.assign(new Error('Net quantity must be a positive number'), { status: 400 });
  if (unit && !inventory.UNITS.includes(unit)) throw Object.assign(new Error(`Net quantity unit must be one of ${inventory.UNITS.join(', ')}`), { status: 400 });
  return value === null ? { value: null, unit: null } : { value, unit: unit || 'g' };
}
// Per-product low-stock level; empty = use the store default.
// Offer/discount display per product: true/false overrides the store setting, null follows it.
function showOffer(v) { return v === true || v === 'true' || v === 'show' ? true : v === false || v === 'false' || v === 'hide' ? false : null; }
function lowStockThreshold(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = parseInt(v, 10);
  if (!(n >= 0)) throw Object.assign(new Error('Low-stock level must be a whole number from 0'), { status: 400 });
  return n;
}


async function ownedStore(req) {
  return storeFor(req);
}

async function productLimitResponse(store, added) {
  const entitlement = await storeEntitlement(store.id);
  if (!entitlement || entitlement.limits.product_limit === null) return null;
  const { rows } = await pool.query('SELECT COUNT(*)::int AS count FROM products WHERE store_id=$1',[store.id]);
  const current = Number(rows[0].count), limit = entitlement.limits.product_limit;
  return current + added > limit ? { error: `Your ${entitlement.plan_code} plan allows ${limit} products. You have ${current}; upgrade the plan to add more.`, code: 'PRODUCT_LIMIT_REACHED', plan: entitlement.plan_code, current, limit } : null;
}

async function categoryForStore(categoryId, storeId) {
  if (categoryId === null || categoryId === undefined || categoryId === '') return null;
  const id = Number(categoryId);
  if (!Number.isInteger(id) || id < 1) return false;
  const { rowCount } = await pool.query('SELECT id FROM categories WHERE id=$1 AND store_id=$2', [id, storeId]);
  return rowCount ? id : false;
}

async function categoryAttributes(categoryId, value, storeId) {
  const attributes=value===undefined||value===null?{}:value;
  if(!attributes||typeof attributes!=='object'||Array.isArray(attributes))throw Object.assign(new Error('Product attributes must be an object'),{status:400});
  if(!categoryId)return Object.keys(attributes).length?(()=>{throw Object.assign(new Error('Choose a category before adding category-specific attributes'),{status:400});})():{};
  const {rows:[category]}=await pool.query('SELECT attribute_schema FROM categories WHERE id=$1 AND store_id=$2',[categoryId,storeId]);
  if(!category)throw Object.assign(new Error('Category does not belong to this store'),{status:400});
  const schema=Array.isArray(category.attribute_schema)?category.attribute_schema:(typeof category.attribute_schema==='string'?JSON.parse(category.attribute_schema||'[]'):[]);
  const allowed=new Set(schema.map(field=>field.key));
  for(const key of Object.keys(attributes))if(!allowed.has(key))throw Object.assign(new Error(`Attribute "${key}" is not defined for this category`),{status:400});
  const result={};
  for(const field of schema){const raw=attributes[field.key];if((raw===undefined||raw===null||raw==='')&&field.required)throw Object.assign(new Error(`${field.label} is required`),{status:400});if(raw===undefined||raw===null||raw==='')continue;
    if(field.type==='number'){const n=Number(raw);if(!Number.isFinite(n))throw Object.assign(new Error(`${field.label} must be a number`),{status:400});result[field.key]=n;}
    else if(field.type==='boolean'){if(raw!==true&&raw!==false&&raw!=='true'&&raw!=='false')throw Object.assign(new Error(`${field.label} must be true or false`),{status:400});result[field.key]=raw===true||raw==='true';}
    else {const text=String(raw).trim().slice(0,500);if(field.type==='select'&&!(field.options||[]).includes(text))throw Object.assign(new Error(`Choose a valid ${field.label}`),{status:400});result[field.key]=text;}
  }
  return result;
}

function normalizeImageAlt(images, imageAlt) {
  const urls=Array.isArray(images)?images:[];
  const values=Array.isArray(imageAlt)?imageAlt:(typeof imageAlt==='string'?imageAlt.split(/\r?\n/):[]);
  return urls.map((image,index)=>String(values[index]||'').trim().slice(0,250));
}

async function assertUniqueCatalogSkus(storeId, values, excludeProductId = null) {
  const skus = values.map(value => String(value || '').trim().slice(0,80)).filter(Boolean);
  const normalized = skus.map(value => value.toLowerCase());
  if (new Set(normalized).size !== normalized.length) throw Object.assign(new Error('Product and variant SKUs must be unique within this listing'), { status: 409, code: 'DUPLICATE_SKU' });
  if (!normalized.length) return;
  const { rows } = await pool.query(`WITH catalog_skus AS (
      SELECT p.id AS product_id,trim(p.sku) AS sku FROM products p WHERE p.store_id=$1 AND NULLIF(trim(p.sku),'') IS NOT NULL
      UNION ALL
      SELECT p.id AS product_id,trim(v.item->>'sku') AS sku
        FROM products p CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p.variants)='array' THEN p.variants ELSE '[]'::jsonb END) AS v(item)
        WHERE p.store_id=$1 AND NULLIF(trim(v.item->>'sku'),'') IS NOT NULL
    )
    SELECT product_id,sku FROM catalog_skus WHERE lower(sku)=ANY($2::text[])
      AND ($3::bigint IS NULL OR product_id<>$3::bigint) LIMIT 1`, [storeId, normalized, excludeProductId === null ? null : Number(excludeProductId)]);
  if (rows.length) throw Object.assign(new Error(`SKU "${rows[0].sku}" is already used by another product or variant in this store`), { status: 409, code: 'DUPLICATE_SKU' });
}

function normalizeBarcode(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const barcode=String(value).trim();
  if(!/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(barcode))throw Object.assign(new Error('Barcode must be an 8, 12, 13, or 14 digit GTIN'),{status:400});
  const digits=barcode.split('').map(Number),check=digits.pop();
  let sum=0,weight=3;
  for(let i=digits.length-1;i>=0;i--){sum+=digits[i]*weight;weight=weight===3?1:3;}
  if((10-(sum%10))%10!==check)throw Object.assign(new Error('Barcode check digit is invalid'),{status:400});
  return barcode;
}

async function assertUniqueBarcodes(storeId, values, excludeProductId = null) {
  const barcodes=values.map(value=>normalizeBarcode(value)).filter(Boolean);
  if(new Set(barcodes).size!==barcodes.length)throw Object.assign(new Error('Each product must have a different barcode'),{status:409,code:'DUPLICATE_BARCODE'});
  if(!barcodes.length)return;
  const {rows}=await pool.query('SELECT id,barcode FROM products WHERE store_id=$1 AND barcode=ANY($2::text[]) AND ($3::bigint IS NULL OR id<>$3::bigint) LIMIT 1',[storeId,barcodes,excludeProductId===null?null:Number(excludeProductId)]);
  if(rows.length)throw Object.assign(new Error(`Barcode "${rows[0].barcode}" is already assigned to another product in this store`),{status:409,code:'DUPLICATE_BARCODE'});
}

// GET /api/products
router.post('/bulk-update', auth, async (req,res) => {
  const client=await pool.connect();
  try {
    const store=await ownedStore(req);if(!store)return res.status(404).json({error:'Store not found'});
    const ids=Array.isArray(req.body.product_ids)?[...new Set(req.body.product_ids.map(Number).filter(id=>Number.isSafeInteger(id)&&id>0))]:[];
    if(!ids.length||ids.length>250)return res.status(400).json({error:'Select between 1 and 250 products'});
    const hasActive=Object.prototype.hasOwnProperty.call(req.body,'active'),hasCategory=Object.prototype.hasOwnProperty.call(req.body,'category_id'),hasPriceAdjustment=Object.prototype.hasOwnProperty.call(req.body,'price_adjust_percent'),hasQuantityDelta=Object.prototype.hasOwnProperty.call(req.body,'quantity_delta');
    if(!hasActive&&!hasCategory&&!hasPriceAdjustment&&!hasQuantityDelta)return res.status(400).json({error:'Choose a status, category, price, or stock update'});
    if(hasActive&&typeof req.body.active!=='boolean')return res.status(400).json({error:'Product status must be active or inactive'});
    const priceAdjustment=hasPriceAdjustment?Number(req.body.price_adjust_percent):null;
    if(hasPriceAdjustment&&(!Number.isFinite(priceAdjustment)||priceAdjustment < -90||priceAdjustment > 500||Math.round(priceAdjustment*100)!==priceAdjustment*100))return res.status(400).json({error:'Price adjustment must be between -90% and 500%, with up to two decimal places'});
    const quantityDelta=hasQuantityDelta?Number(req.body.quantity_delta):null;
    if(hasQuantityDelta&&(!Number.isSafeInteger(quantityDelta)||quantityDelta===0||Math.abs(quantityDelta)>100000))return res.status(400).json({error:'Stock change must be a non-zero whole number between -100,000 and 100,000'});
    let categoryId;
    if(hasCategory){categoryId=await categoryForStore(req.body.category_id,store.id);if(categoryId===false)return res.status(400).json({error:'Category does not belong to this store'});}
    await client.query('BEGIN');
    const {rows}=await client.query('SELECT id,price,compare_price,quantity,variants FROM products WHERE id=ANY($1::int[]) AND store_id=$2 FOR UPDATE',[ids,store.id]);
    if(rows.length!==ids.length){await client.query('ROLLBACK');return res.status(404).json({error:'One or more products do not belong to this store. No products were changed.'});}
    const plans=rows.map(product=>{
      let variants=product.variants;if(typeof variants==='string'){try{variants=JSON.parse(variants)}catch(_){variants=[]}}if(!Array.isArray(variants))variants=[];
      let price=null,comparePrice=null,variantJson=null,quantity=null,inStock=null,stockMovements=[];
      if(hasQuantityDelta){
        if(variants.length){
          variants=variants.map(variant=>{const before=Number(variant.quantity)||0,after=before+quantityDelta;if(after<0||after>100000000)return null;stockMovements.push({variant_id:variant.id||null,before,after});return {...variant,quantity:after}});
          if(variants.some(variant=>variant===null))return {error:`Stock change would create a negative or invalid variant quantity for product ${product.id}`};
          const derived=inventory.deriveFromVariants(variants);quantity=derived.quantity??0;inStock=derived.in_stock??quantity>0;variantJson=JSON.stringify(variants);
        }else{const before=Number(product.quantity)||0;quantity=before+quantityDelta;if(quantity<0||quantity>100000000)return {error:`Stock change would create an invalid quantity for product ${product.id}`};inStock=quantity>0;stockMovements.push({variant_id:null,before,after:quantity});}
      }
      if(hasPriceAdjustment){
        const adjust=value=>Math.round(Number(value)*(1+priceAdjustment/100)*100)/100;
        if(variants.length){
          variants=variants.map(variant=>{const nextPrice=Math.round(Number(variant.price)*(1+priceAdjustment/100));if(!Number.isFinite(nextPrice)||nextPrice<0||nextPrice>100000000)return null;const nextCompare=variant.compare_price?Math.round(Number(variant.compare_price)*(1+priceAdjustment/100)):null;return {...variant,price:nextPrice,compare_price:nextCompare&&nextCompare>nextPrice?nextCompare:null}});
          if(variants.some(variant=>variant===null))return {error:`Price adjustment would create an invalid variant price for product ${product.id}`};
          const derived=inventory.deriveFromVariants(variants,{compare_price:null});price=derived.price??adjust(product.price);comparePrice=derived.compare_price??null;variantJson=JSON.stringify(variants);
        }else{price=adjust(product.price);comparePrice=product.compare_price?adjust(product.compare_price):null;if(!Number.isFinite(price)||price<0||price>100000000)return {error:`Price adjustment would create an invalid price for product ${product.id}`};if(comparePrice!==null&&comparePrice<=price)comparePrice=null;}
      }
      return {id:product.id,price,comparePrice,variantJson,quantity,inStock,stockMovements};
    });
    const invalid=plans.find(plan=>plan.error);if(invalid){await client.query('ROLLBACK');return res.status(400).json({error:invalid.error+' No products were changed.'})}
    let changed=0;
    for(const plan of plans){const updates=[],params=[plan.id,store.id];let idx=3;
      if(hasActive){updates.push(`active=$${idx++}`);params.push(req.body.active);}
      if(hasCategory){updates.push(`category_id=$${idx++}`);params.push(categoryId);}
      if(hasPriceAdjustment){updates.push(`price=$${idx++}`,`compare_price=$${idx++}`);params.push(plan.price,plan.comparePrice);}
      if(hasQuantityDelta){updates.push(`quantity=$${idx++}`,`in_stock=$${idx++}`);params.push(plan.quantity,plan.inStock);}
      if(plan.variantJson!==null){updates.push(`variants=$${idx++}::jsonb`);params.push(plan.variantJson);}
      if(hasQuantityDelta)for(const movement of plan.stockMovements)await client.query('INSERT INTO inventory_movements(store_id,product_id,variant_id,change,quantity_after,reason,note) VALUES($1,$2,$3,$4,$5,$6,$7)',[store.id,plan.id,movement.variant_id,quantityDelta,movement.after,quantityDelta>0?'restock':'adjust',`Bulk stock adjustment (${quantityDelta>0?'+':''}${quantityDelta})`]);
      updates.push('updated_at=NOW()');const result=await client.query(`UPDATE products SET ${updates.join(',')} WHERE id=$1 AND store_id=$2 RETURNING id`,params);changed+=result.rowCount;
    }
    await client.query('COMMIT');res.json({updated:changed,ids:plans.map(row=>row.id),message:`Updated ${changed} product(s).`});
  }catch(e){await client.query('ROLLBACK').catch(()=>{});res.status(e.status||500).json({error:e.message});}finally{client.release();}
});

router.get('/quality', auth, async (req,res) => {
  try {
    const store = await ownedStore(req); if (!store) return res.status(404).json({ error: 'Store not found' });
    const { rows } = await pool.query(`SELECT id,name,sku,barcode,description,images,image_alt,attributes,variants,category_id,price,compare_price,quantity,active FROM products WHERE store_id=$1 ORDER BY name,id LIMIT 10000`,[store.id]);
    const { rows: [duplicates] } = await pool.query(`WITH catalog_skus AS (
        SELECT trim(p.sku) AS sku FROM products p WHERE p.store_id=$1 AND NULLIF(trim(p.sku),'') IS NOT NULL
        UNION ALL
        SELECT trim(v.item->>'sku') AS sku FROM products p CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p.variants)='array' THEN p.variants ELSE '[]'::jsonb END) AS v(item)
        WHERE p.store_id=$1 AND NULLIF(trim(v.item->>'sku'),'') IS NOT NULL
      ) SELECT COUNT(*)::int AS duplicate_groups,COALESCE(SUM(entries-1),0)::int AS extra_rows FROM (
        SELECT lower(trim(sku)) AS normalized,COUNT(*)::int AS entries FROM catalog_skus GROUP BY lower(trim(sku)) HAVING COUNT(*)>1
      ) duplicate_skus`,[store.id]);
    const { rows: [barcodeDuplicates] } = await pool.query('SELECT COUNT(*)::int AS groups,COALESCE(SUM(entries-1),0)::int AS extra_rows FROM (SELECT barcode,COUNT(*)::int AS entries FROM products WHERE store_id=$1 AND barcode IS NOT NULL GROUP BY barcode HAVING COUNT(*)>1) d',[store.id]);
    const products = rows.map(product => {
      const issues=[];
      const images=Array.isArray(product.images)?product.images:(typeof product.images==='string'?(()=>{try{return JSON.parse(product.images)}catch(_){return []}})():[]);
      const variants=Array.isArray(product.variants)?product.variants:(typeof product.variants==='string'?(()=>{try{return JSON.parse(product.variants)}catch(_){return []}})():[]);
      if(!images.length)issues.push('Add a product image');
      else if(images.some(image=>!String(typeof image==='string'?image:(image?.url||image?.src||'')).trim()))issues.push('Remove or replace an empty image entry');
      const alt=Array.isArray(product.image_alt)?product.image_alt:(typeof product.image_alt==='string'?(()=>{try{return JSON.parse(product.image_alt)}catch(_){return []}})():[]);
      if(images.length&&alt.filter(value=>String(value||'').trim()).length<images.length)issues.push('Add descriptive alt text to every product image');
      if(!String(product.description||'').trim()||String(product.description).trim().length<40)issues.push('Add a detailed description (40+ characters)');
      if(!String(product.category_id||''))issues.push('Choose a category');
      if(!String(product.sku||'').trim()&&(!variants.length||variants.some(variant=>!String(variant.sku||'').trim())))issues.push('Add a SKU to the product or each variant');
      if(!Number.isFinite(Number(product.price))||Number(product.price)<=0)issues.push('Set a selling price above zero');
      if(product.compare_price!==null&&product.compare_price!==undefined&&product.compare_price!==''&&Number(product.compare_price)<=Number(product.price))issues.push('Compare-at price should be higher than selling price');
      if(Number(product.quantity)<0)issues.push('Correct the negative stock quantity');
      variants.forEach((variant,index)=>{
        const label=String(variant.label||variant.name||variant.size_value||'').trim(),price=Number(variant.price),quantity=Number(variant.quantity);
        if(!label)issues.push(`Variant ${index+1}: add an option name or value`);
        if(!Number.isFinite(price)||price<=0)issues.push(`Variant ${index+1}: set a price above zero`);
        if(Number.isFinite(quantity)&&quantity<0)issues.push(`Variant ${index+1}: correct the negative stock quantity`);
      });
      return { id:product.id,name:product.name,active:product.active,issues };
    }).filter(product=>product.issues.length);
    res.json({ audited_count:rows.length,issue_count:products.length,duplicate_sku_groups:Number(duplicates.duplicate_groups)||0,duplicate_sku_extra_rows:Number(duplicates.extra_rows)||0,duplicate_barcode_groups:Number(barcodeDuplicates.groups)||0,duplicate_barcode_extra_rows:Number(barcodeDuplicates.extra_rows)||0,products:products.slice(0,100) });
  } catch(e) { res.status(500).json({ error:'Unable to check catalog quality' }); }
});

router.get('/', auth, async (req, res) => {
  try {
    const store = await ownedStore(req);
    if (!store) return res.status(404).json({error:'Store not found'});
    const { page=1, limit=20, category, search, status } = req.query;
    const offset = (page-1)*limit;
    let where = 'WHERE p.store_id=$1';
    const params = [store.id];
    let idx = 2;
    if (category) { where += ` AND c.slug=$${idx++}`; params.push(category); }
    if (search)   { where += ` AND p.name ILIKE $${idx++}`; params.push(`%${search}%`); }
    if (status)   { where += ` AND p.active=$${idx++}`; params.push(status==='active'); }
    const { rows } = await pool.query(
      `SELECT p.*,c.name AS category_name FROM products p
       LEFT JOIN categories c ON c.id=p.category_id ${where}
       ORDER BY p.created_at DESC LIMIT $${idx} OFFSET $${idx+1}`,
      [...params, limit, offset]
    );
    const { rows:[{count}] } = await pool.query(`SELECT COUNT(*) FROM products p LEFT JOIN categories c ON c.id=p.category_id ${where}`, params);
    res.json({ products: rows, pagination: { page:+page, limit:+limit, total:+count, pages:Math.ceil(count/limit) } });
  } catch(e){ res.status(e.status || 500).json({error:e.message}); }
});

// Import a validated product batch atomically. CSV parsing stays in the merchant UI;
// this endpoint accepts normalized rows and never creates a partial catalog silently.
router.post('/import', auth, async (req, res) => {
  const store = await ownedStore(req);
  if (!store) return res.status(404).json({ error: 'Store not found' });
  const input = req.body && req.body.products;
  if (!Array.isArray(input) || !input.length) return res.status(400).json({ error: 'Add at least one product row to import' });
  if (input.length > 250) return res.status(400).json({ error: 'Import up to 250 products per file' });

  try {
    const { rows: categories } = await pool.query('SELECT id,name FROM categories WHERE store_id=$1', [store.id]);
    const categoryByName = new Map(categories.map(c => [String(c.name).trim().toLowerCase(), c.id]));
    const seenSkus = new Set(), seenBarcodes = new Set();
    const products = [];
    const errors = [];
    for (let i = 0; i < input.length; i++) {
      const row = input[i] || {}, rowNumber = Number(row.row_number) || i + 2;
      const name = String(row.name || '').trim();
      const price = row.price === '' || row.price == null ? NaN : Number(row.price);
      const quantity = row.quantity === '' || row.quantity == null ? 0 : Number(row.quantity);
      const sku = String(row.sku || '').trim().slice(0, 80);
      let barcode = null;
      try { barcode=normalizeBarcode(row.barcode); } catch(error) { errors.push({row:rowNumber,issues:[error.message]}); }
      const categoryName = String(row.category || '').trim();
      const issues = [];
      if (!name || name.length > 200) issues.push('name is required (up to 200 characters)');
      if (!Number.isFinite(price) || price < 0) issues.push('price must be a non-negative number');
      if (!Number.isSafeInteger(quantity) || quantity < 0) issues.push('quantity must be a whole number from 0');
      if (categoryName && !categoryByName.has(categoryName.toLowerCase())) issues.push(`category "${categoryName}" was not found in this store`);
      if (sku) {
        const key = sku.toLowerCase();
        if (seenSkus.has(key)) issues.push(`SKU "${sku}" appears more than once in the file`);
        seenSkus.add(key);
      }
      if (barcode) { if(seenBarcodes.has(barcode))issues.push(`Barcode "${barcode}" appears more than once in the file`);seenBarcodes.add(barcode); }
      const comparePrice = row.compare_price === '' || row.compare_price == null ? null : Number(row.compare_price);
      if (comparePrice !== null && (!Number.isFinite(comparePrice) || comparePrice < price)) issues.push('compare_price must be a number equal to or greater than price');
      if (issues.length) errors.push({ row: rowNumber, issues });
      else products.push({ row: rowNumber, name, sku: sku || null, barcode, price, compare_price: comparePrice, quantity, category_id: categoryName ? categoryByName.get(categoryName.toLowerCase()) : null,
        description: String(row.description || '').trim(), product_size: String(row.product_size || '').trim(), images: String(row.images || '').split('|').map(x => x.trim()).filter(Boolean) });
    }
    if (errors.length) return res.status(422).json({ error: 'Fix the listed rows and import again. No products were created.', row_errors: errors });

    for (const p of products) {
      try { await assertUniqueCatalogSkus(store.id, [p.sku]); }
      catch (error) { return res.status(409).json({ error: 'Import stopped because a product or variant SKU already exists in this store. No products were created.', row_errors: [{ row: p.row, issues: [error.message] }] }); }
      try { await assertUniqueBarcodes(store.id,[p.barcode]); }
      catch (error) { return res.status(409).json({ error: 'Import stopped because a barcode already exists in this store. No products were created.', row_errors: [{ row: p.row, issues: [error.message] }] }); }
    }

    const limitError = await productLimitResponse(store, products.length);
    if (limitError) return res.status(409).json(limitError);

    const client = await pool.connect();
    const created = [];
    try {
      await client.query('BEGIN');
      for (const p of products) {
        if (p.sku) {
          const duplicate = await client.query('SELECT id FROM products WHERE store_id=$1 AND lower(trim(sku))=lower(trim($2)) LIMIT 1', [store.id, p.sku]);
          if (duplicate.rows.length) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Import stopped because a SKU already exists in this store. No products were created.', row_errors: [{ row: p.row, issues: [`SKU "${p.sku}" is already in use`] }] });
          }
        }
        const slugBase = p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 150) || 'product';
        const slug = `${slugBase}-${Date.now().toString(36)}-${p.row}`;
        const { rows } = await client.query(
          `INSERT INTO products (store_id,name,slug,sku,barcode,description,price,compare_price,images,variants,category_id,in_stock,active,quantity,product_size)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,'[]'::jsonb,$10,$11,TRUE,$12,$13) RETURNING id,name,sku,barcode,price,quantity`,
          [store.id, p.name, slug, p.sku, p.barcode, p.description || null, p.price, p.compare_price, JSON.stringify(p.images), p.category_id, p.quantity > 0, p.quantity, p.product_size || null]
        );
        if (p.quantity > 0) await client.query(
          "INSERT INTO inventory_movements (store_id,product_id,variant_id,change,quantity_after,reason,note) VALUES ($1,$2,NULL,$3,$3,'initial','Opening stock')",
          [store.id, rows[0].id, p.quantity]
        );
        created.push(rows[0]);
      }
      await client.query('COMMIT');
      res.status(201).json({ imported: created.length, products: created });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally { client.release(); }
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// GET /api/products/:id
router.get('/:id', auth, async (req,res) => {
  try {
    const store = await ownedStore(req); if (!store) return res.status(404).json({error:'Store not found'});
    const {rows} = await pool.query(`SELECT p.*,c.name AS category_name FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.id=$1 AND p.store_id=$2`,[req.params.id,store.id]);
    if(!rows.length) return res.status(404).json({error:'Product not found'});
    res.json({product:rows[0]});
  } catch(e){ res.status(e.status || 500).json({error:e.message}); }
});

// POST /api/products
router.post('/', auth, async (req,res) => {
  try {
    const store = await ownedStore(req); if (!store) return res.status(404).json({error:'Store not found'});
    const limitError = await productLimitResponse(store, 1);
    if (limitError) return res.status(409).json(limitError);
    const {
      name, sku, barcode, description, price, compare_price, images, variants, category_id,
      in_stock=true, active=true, featured=false, badge_text, ingredients,
      product_size, offer_text, user_instructions, benefits, additional_note,
      quantity=100, attributes={}, image_alt=[]
    } = req.body;
    if(!name||price===undefined||Number(price)<0) return res.status(400).json({error:'name and a non-negative price are required'});
    const categoryId=await categoryForStore(category_id,store.id);
    if(categoryId===false) return res.status(400).json({error:'Category does not belong to this store'});
    const normalizedAttributes=await categoryAttributes(categoryId,attributes,store.id);
    const normalizedAlt=normalizeImageAlt(images,image_alt);
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')+'-'+Date.now().toString(36);
    const parsedQty = quantity !== undefined && quantity !== null && !isNaN(Number(quantity)) ? Math.max(0, parseInt(quantity, 10)) : 100;
    let finalInStock = in_stock !== undefined ? (in_stock === true || in_stock === 'true') : (parsedQty > 0);
    // Variants (100 ml / 200 ml …) carry their own price and stock; the product row keeps the totals.
    const variantList = inventory.normalizeVariants(variants);
    await assertUniqueCatalogSkus(store.id, [sku, ...variantList.map(variant => variant.sku)]);
    const normalizedBarcode=normalizeBarcode(barcode);await assertUniqueBarcodes(store.id,[normalizedBarcode]);
    const fromVariants = inventory.deriveFromVariants(variantList, { compare_price });
    const net = netQuantity(req.body);
    const finalQty = fromVariants.quantity ?? parsedQty;
    if (fromVariants.quantity !== undefined) finalInStock = fromVariants.in_stock;
    const {rows} = await pool.query(
      `INSERT INTO products (store_id,name,slug,sku,barcode,description,price,compare_price,images,variants,category_id,in_stock,active,featured,badge_text,ingredients,product_size,offer_text,user_instructions,benefits,additional_note,quantity,net_quantity_value,net_quantity_unit,low_stock_threshold,show_offer,unlisted,attributes,image_alt)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28::jsonb,$29::jsonb) RETURNING *`,
      [store.id,name,slug,sku||null,normalizedBarcode,description||null,fromVariants.price ?? price,fromVariants.price !== undefined ? fromVariants.compare_price : (compare_price||null),JSON.stringify(images||[]),JSON.stringify(variantList),categoryId,finalInStock,active,featured,badge_text||null,ingredients||null,product_size||null,offer_text||null,user_instructions||null,benefits||null,additional_note||null,finalQty,net.value,net.unit,lowStockThreshold(req.body.low_stock_threshold),showOffer(req.body.show_offer),req.body.unlisted === true,JSON.stringify(normalizedAttributes),JSON.stringify(normalizedAlt)]
    );
    // New product → opening stock appears in the inventory history straight away.
    const opening = variantList.length ? variantList.filter(v => v.quantity > 0).map(v => [v.id, v.quantity]) : (finalQty > 0 ? [[null, finalQty]] : []);
    for (const [variantId, qty] of opening)
      await pool.query("INSERT INTO inventory_movements (store_id, product_id, variant_id, change, quantity_after, reason, note) VALUES ($1,$2,$3,$4,$4,'initial','Opening stock')", [store.id, rows[0].id, variantId, qty]);
    res.status(201).json({product:rows[0]});
  } catch(e){ res.status(e.status || 500).json({error:e.message}); }
});

// PUT /api/products/:id
router.put('/:id', auth, async (req,res) => {
  try {
    const f = req.body;
    const store = await ownedStore(req);
    if (!store) return res.status(404).json({error:'Store not found'});

    if (f.sku !== undefined || f.variants !== undefined) {
      const { rows: [current] } = await pool.query('SELECT sku,variants FROM products WHERE id=$1 AND store_id=$2',[req.params.id,store.id]);
      if (!current) return res.status(404).json({ error:'Product not found' });
      let currentVariants=current.variants;
      if (typeof currentVariants==='string') { try { currentVariants=JSON.parse(currentVariants); } catch (_) { currentVariants=[]; } }
      const candidateVariants=f.variants===undefined?(Array.isArray(currentVariants)?currentVariants:[]):inventory.normalizeVariants(f.variants||[]);
      await assertUniqueCatalogSkus(store.id,[f.sku===undefined?current.sku:f.sku,...candidateVariants.map(variant=>variant.sku)],req.params.id);
    }

    if(f.barcode!==undefined){const normalizedBarcode=normalizeBarcode(f.barcode);await assertUniqueBarcodes(store.id,[normalizedBarcode],req.params.id);}

    const {rows:[currentProduct]}=await pool.query('SELECT category_id,attributes,images,image_alt FROM products WHERE id=$1 AND store_id=$2',[req.params.id,store.id]);
    if(!currentProduct)return res.status(404).json({error:'Product not found'});
    const updates = [];
    const params = [];
    let idx = 1;
    if(f.attributes!==undefined||f.category_id!==undefined){const nextCategory=f.category_id===undefined?currentProduct.category_id:await categoryForStore(f.category_id,store.id);if(nextCategory===false)return res.status(400).json({error:'Category does not belong to this store'});let attrs=f.attributes;if(attrs===undefined)attrs=typeof currentProduct.attributes==='string'?JSON.parse(currentProduct.attributes||'{}'):(currentProduct.attributes||{});const normalized=await categoryAttributes(nextCategory,attrs,store.id);updates.push(`attributes=$${idx++}::jsonb`);params.push(JSON.stringify(normalized));}

    let variantTotals = null;
    if (f.variants !== undefined) {
      const variantList = inventory.normalizeVariants(f.variants || []);
      updates.push(`variants=$${idx++}`); params.push(JSON.stringify(variantList));
      variantTotals = inventory.deriveFromVariants(variantList, { compare_price: f.compare_price });
      if (variantTotals.quantity !== undefined) {
        // With variants, stock, availability and the "from" price follow the variants.
        updates.push(`quantity=$${idx++}`, `in_stock=$${idx++}`, `price=$${idx++}`, `compare_price=$${idx++}`);
        params.push(variantTotals.quantity, variantTotals.in_stock, variantTotals.price, variantTotals.compare_price);
        delete f.quantity; delete f.in_stock; delete f.price; delete f.compare_price;
      }
    }
    if (f.net_quantity_value !== undefined || f.net_quantity_unit !== undefined) {
      const net = netQuantity(f);
      updates.push(`net_quantity_value=$${idx++}`, `net_quantity_unit=$${idx++}`); params.push(net.value, net.unit);
    }
    if (f.unlisted !== undefined) { updates.push(`unlisted=$${idx++}`); params.push(f.unlisted === true); }
    if (f.show_offer !== undefined) { updates.push(`show_offer=$${idx++}`); params.push(showOffer(f.show_offer)); }
    if (f.low_stock_threshold !== undefined) { updates.push(`low_stock_threshold=$${idx++}`); params.push(lowStockThreshold(f.low_stock_threshold)); }
    if (f.name !== undefined) { updates.push(`name=$${idx++}`); params.push(f.name); }
    if (f.sku !== undefined) { updates.push(`sku=$${idx++}`); params.push(f.sku); }
    if (f.barcode !== undefined) { updates.push(`barcode=$${idx++}`); params.push(normalizeBarcode(f.barcode)); }
    if (f.description !== undefined) { updates.push(`description=$${idx++}`); params.push(f.description); }
    if (f.price !== undefined) { updates.push(`price=$${idx++}`); params.push(f.price); }
    if (f.compare_price !== undefined) { updates.push(`compare_price=$${idx++}`); params.push(f.compare_price); }
    if (f.images !== undefined) { updates.push(`images=$${idx++}`); params.push(JSON.stringify(f.images || [])); }
    if (f.image_alt !== undefined || f.images !== undefined) { const imageList=f.images===undefined?(Array.isArray(currentProduct.images)?currentProduct.images:JSON.parse(currentProduct.images||'[]')):(f.images||[]); const altList=normalizeImageAlt(imageList,f.image_alt===undefined?currentProduct.image_alt:f.image_alt); updates.push(`image_alt=$${idx++}::jsonb`); params.push(JSON.stringify(altList)); }
    if (f.quantity !== undefined && f.quantity !== null) {
      const qty = Math.max(0, parseInt(f.quantity, 10) || 0);
      updates.push(`quantity=$${idx++}`);
      params.push(qty);
      if (f.in_stock === undefined) {
        updates.push(`in_stock=$${idx++}`);
        params.push(qty > 0);
      }
    }
    if (f.in_stock !== undefined) { updates.push(`in_stock=$${idx++}`); params.push(f.in_stock); }
    if (f.active !== undefined) { updates.push(`active=$${idx++}`); params.push(f.active); }
    if (f.featured !== undefined) { updates.push(`featured=$${idx++}`); params.push(f.featured); }
    if (f.badge_text !== undefined) { updates.push(`badge_text=$${idx++}`); params.push(f.badge_text); }
    if (f.ingredients !== undefined) { updates.push(`ingredients=$${idx++}`); params.push(f.ingredients); }
    if (f.product_size !== undefined) { updates.push(`product_size=$${idx++}`); params.push(f.product_size); }
    if (f.offer_text !== undefined) { updates.push(`offer_text=$${idx++}`); params.push(f.offer_text); }
    if (f.user_instructions !== undefined) { updates.push(`user_instructions=$${idx++}`); params.push(f.user_instructions); }
    if (f.benefits !== undefined) { updates.push(`benefits=$${idx++}`); params.push(f.benefits); }
    if (f.additional_note !== undefined) { updates.push(`additional_note=$${idx++}`); params.push(f.additional_note); }

    if (Object.prototype.hasOwnProperty.call(f, 'category_id')) {
      const categoryId = await categoryForStore(f.category_id, store.id);
      if (categoryId === false) return res.status(400).json({error:'Category does not belong to this store'});
      updates.push(`category_id=$${idx++}`);
      params.push(categoryId);
    }

    if (!updates.length) return res.status(400).json({error:'No fields to update'});

    updates.push('updated_at=NOW()');
    params.push(req.params.id);
    const idIdx = idx++;
    params.push(store.id);
    const storeIdIdx = idx++;

    const { rows } = await pool.query(
      `UPDATE products SET ${updates.join(', ')} WHERE id=$${idIdx} AND store_id=$${storeIdIdx} RETURNING *`,
      params
    );
    if (!rows.length) return res.status(404).json({error:'Product not found'});
    res.json({product:rows[0]});
  } catch(e){ res.status(e.status || 500).json({error:e.message}); }
});

// DELETE /api/products/:id
router.delete('/:id', auth, async (req,res) => {
  try {
    const store = await ownedStore(req); if (!store) return res.status(404).json({error:'Store not found'});
    const {rowCount} = await pool.query('UPDATE products SET active=false WHERE id=$1 AND store_id=$2',[req.params.id,store.id]);
    if (!rowCount) return res.status(404).json({error:'Product not found'});
    res.json({message:'Product deactivated'});
  } catch(e){ res.status(e.status || 500).json({error:e.message}); }
});

module.exports = router;
