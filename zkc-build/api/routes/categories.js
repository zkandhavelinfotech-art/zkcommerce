const router = require('express').Router();
const pool = require('../db');
const auth = require('../middleware/auth');
const { storeFor } = require('./routeHelpers');

async function ownedStore(req) {
  if(req.user.kind==='staff')return storeFor(req);
  const storeId = Number((req.body || {}).store_id || req.query.store_id || req.user.store_id);
  if (!Number.isInteger(storeId) || storeId < 1) return null;
  const { rows } = await pool.query('SELECT id FROM stores WHERE id=$1 AND merchant_id=$2', [storeId, req.user.id]);
  return rows[0] || null;
}

function categorySlug(name) {
  return String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function normalizeAttributeSchema(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 40) throw Object.assign(new Error('Category attributes must be a list of up to 40 field definitions'),{status:400});
  const keys=new Set();
  return value.map(field=>{
    const key=String(field?.key||'').trim().toLowerCase().replace(/[^a-z0-9_]+/g,'_').slice(0,48);
    const label=String(field?.label||'').trim().slice(0,80),type=String(field?.type||'text');
    if(!key||!label||keys.has(key)||!['text','number','select','boolean'].includes(type))throw Object.assign(new Error('Each category attribute needs a unique key, label and supported type'),{status:400});
    keys.add(key);
    const options=Array.isArray(field.options)?field.options.map(v=>String(v).trim().slice(0,80)).filter(Boolean).slice(0,50):[];
    if(type==='select'&&!options.length)throw Object.assign(new Error(`Select attribute "${label}" needs at least one option`),{status:400});
    return {key,label,type,required:field.required===true,options,unit:String(field.unit||'').trim().slice(0,16)};
  });
}

router.get('/', async (req, res) => {
  try {
    const slug = (req.query.slug || req.query.store_slug || req.query.store || '').trim();
    if (slug) {
      const { rows: stores } = await pool.query(
        'SELECT id FROM stores WHERE LOWER(slug)=LOWER($1) OR LOWER(COALESCE(custom_domain,\'\'))=LOWER($1) LIMIT 1',
        [slug]
      );
      if (!stores.length) return res.status(404).json({ error: 'Store not found' });
      const { rows } = await pool.query(
        'SELECT * FROM categories WHERE store_id=$1 AND (active IS NULL OR active=true) ORDER BY sort_order,name,id',
        [stores[0].id]
      );
      return res.json({ categories: rows });
    }

    if (req.query.store_id && Number.isInteger(Number(req.query.store_id)) && !req.headers.authorization) {
      const { rows } = await pool.query(
        'SELECT * FROM categories WHERE store_id=$1 AND (active IS NULL OR active=true) ORDER BY sort_order,name,id',
        [Number(req.query.store_id)]
      );
      return res.json({ categories: rows });
    }

    auth(req, res, async () => {
      try {
        const store = await ownedStore(req);
        if (!store) return res.status(404).json({ error: 'Store not found' });
        const { rows } = await pool.query(
          'SELECT * FROM categories WHERE store_id=$1 ORDER BY sort_order,name,id',
          [store.id]
        );
        res.json({ categories: rows });
      } catch (err) {
        res.status(500).json({ error: err.message });
      }
    });
  } catch (e) { res.status(e.status||500).json({ error: e.message }); }
});

router.post('/', auth, async (req, res) => {
  try {
    const store = await ownedStore(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const name = String(req.body.name || '').trim();
    const slug = categorySlug(name);
    const imageUrl = req.body.image_url ? String(req.body.image_url).trim() : null;
    const attributeSchema=normalizeAttributeSchema(req.body.attribute_schema)||[];
    if (!name || name.length > 120 || !slug) return res.status(400).json({ error: 'A category name up to 120 characters is required' });
    const exists = await pool.query('SELECT id FROM categories WHERE store_id=$1 AND slug=$2', [store.id, slug]);
    if (exists.rowCount) return res.status(409).json({ error: 'A category with this name already exists' });
    const { rows } = await pool.query('INSERT INTO categories (store_id,name,slug,image_url,attribute_schema) VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING *', [store.id, name, slug, imageUrl,JSON.stringify(attributeSchema)]);
    res.status(201).json({ category: rows[0] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/:id', auth, async (req, res) => {
  try {
    const store = await ownedStore(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const current = await pool.query('SELECT * FROM categories WHERE id=$1 AND store_id=$2', [req.params.id, store.id]);
    if (!current.rows.length) return res.status(404).json({ error: 'Category not found' });
    const cat = current.rows[0];

    let name = cat.name;
    let slug = cat.slug;
    if (req.body.name !== undefined) {
      name = String(req.body.name || '').trim();
      slug = categorySlug(name);
      if (!name || name.length > 120 || !slug) return res.status(400).json({ error: 'A category name up to 120 characters is required' });
      const exists = await pool.query('SELECT id FROM categories WHERE store_id=$1 AND slug=$2 AND id<>$3', [store.id, slug, req.params.id]);
      if (exists.rowCount) return res.status(409).json({ error: 'A category with this name already exists' });
    }

    let imageUrl = cat.image_url;
    if (req.body.image_url !== undefined) {
      imageUrl = req.body.image_url ? String(req.body.image_url).trim() : null;
    }

    const attributeSchema=normalizeAttributeSchema(req.body.attribute_schema);

    const { rows } = await pool.query('UPDATE categories SET name=$3,slug=$4,image_url=$5,attribute_schema=COALESCE($6::jsonb,attribute_schema) WHERE id=$1 AND store_id=$2 RETURNING *', [req.params.id, store.id, name, slug, imageUrl,attributeSchema===undefined?null:JSON.stringify(attributeSchema)]);
    if (!rows.length) return res.status(404).json({ error: 'Category not found' });
    res.json({ category: rows[0] });
  } catch (e) { res.status(e.status||500).json({ error: e.message }); }
});

router.delete('/:id', auth, async (req, res) => {
  try {
    const store = await ownedStore(req);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    const { rowCount } = await pool.query('DELETE FROM categories WHERE id=$1 AND store_id=$2', [req.params.id, store.id]);
    if (!rowCount) return res.status(404).json({ error: 'Category not found' });
    res.json({ message: 'Category deleted. Products were kept and are now uncategorized.' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
