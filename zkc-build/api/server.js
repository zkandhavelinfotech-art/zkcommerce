// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// ZKCommerce v4.4.0 â€” Main API Server
// ZKandavel Infotech Pvt Ltd Â· Smart Commerce. Limitless Growth.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const config       = require('./config');
const express      = require('express');
const cors         = require('cors');
const helmet       = require('helmet');
const rateLimit    = require('express-rate-limit');
const pool         = require('./db');
const { renderStore } = require('./store-renderer');
// Universal DB boot & schema migration (MySQL on GoDaddy cPanel / PostgreSQL on Neon)
const { initDatabase } = require('./services/db-boot');
initDatabase().catch(e => console.error('[ZKCommerce] Database boot notice:', e.message));
const path = require('path');
const fs   = require('fs');

const app  = express();
// Trust reverse proxy headers (GoDaddy Airo / Nginx / Cloudflare) so express-rate-limit reads X-Forwarded-For cleanly
app.set('trust proxy', 1);
// GoDaddy cPanel Phusion Passenger sets PORT as either a TCP port or a UNIX domain socket path
const PORT = process.env.PORT || 3000;

// â”€â”€ Middleware â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: '*', methods: ['GET','POST','PUT','DELETE','PATCH'] }));
app.use(express.json({ limit: '10mb', verify: (req, _res, buffer) => { req.rawBody = Buffer.from(buffer); } }));
app.use(express.urlencoded({ extended: true }));
app.use(rateLimit({ windowMs: 15*60*1000, max: 500, message: { error: 'Too many requests' } }));
// nodedev environment config (window.ZK / API_BASE) from .env, at any depth: /zk-env.js, /merchant/../zk-env.js, /clients/x/zk-env.js
const { nodeEnvScript } = require('./services/zk-env');
app.get(/\/zk-env\.js$/, (req, res) => res.type('application/javascript').set('Cache-Control', 'no-store').send(nodeEnvScript(req)));
app.use('/store-builder', express.static(path.join(__dirname, '..', 'store-builder')));
app.use('/storefront', express.static(path.join(__dirname, '..', 'storefront')));
app.use('/auth', express.static(path.join(__dirname, '..', 'auth')));
app.use('/admin', express.static(path.join(__dirname, '..', 'admin')));
app.use('/clients', express.static(path.join(__dirname, '..', 'clients')));
app.use('/merchant', express.static(path.join(__dirname, '..', 'merchant')));
app.use(express.static(path.join(__dirname, '..', 'storefront'), { index: false }));

// Meta Setup Wizard Direct Page Aliases (/admin/meta-setup, /merchant/meta-setup)
app.get(['/admin/meta-setup', '/admin/meta-setup/'], (req, res) => res.sendFile(path.join(__dirname, '..', 'admin', 'meta-setup.html')));
app.get(['/merchant/meta-setup', '/merchant/meta-setup/'], (req, res) => res.sendFile(path.join(__dirname, '..', 'merchant', 'meta-setup.html')));
app.get(['/clients/:client/merchant/meta-setup', '/clients/:client/merchant/meta-setup/'], (req, res) => {
  const customClientPath = path.join(__dirname, '..', 'clients', req.params.client, 'merchant', 'meta-setup.html');
  if (fs.existsSync(customClientPath)) return res.sendFile(customClientPath);
  res.sendFile(path.join(__dirname, '..', 'merchant', 'meta-setup.html'));
});

// Statutory Indian GST Tax Invoice Generator endpoint (/invoice.php, /invoice, /invoices/view, /invoices/print)
const invoiceGenerator = require('./services/invoice-generator');
app.get([
  '/invoice.php',
  '/invoice',
  '/invoices/view',
  '/invoices/print',
  '/clients/:client/invoice.php',
  '/store/:slug/invoice.php',
  '/api/orders/:id/invoice'
], async (req, res) => {
  try {
    const orderId = req.query.id || req.params.id || req.query.order_id || 1;
    const storeId = req.query.store_id;
    const data = await invoiceGenerator.fetchInvoiceData(orderId, storeId);
    const html = invoiceGenerator.generateInvoiceHtml({
      ...data,
      autoPrint: req.path.endsWith('/print') || req.query.print === '1',
      autoDownload: req.query.download === '1'
    });
    res.type('text/html').send(html);
  } catch (e) {
    res.status(500).send('Error rendering GST invoice: ' + e.message);
  }
});

app.get(['/publish-nodejs.html', '/publish-nodejs'], (req, res) => res.sendFile(path.join(__dirname, '..', 'merchant', 'publish-nodejs.html')));
app.get(['/storefront', '/storefront/'], (req, res) => res.sendFile(path.join(__dirname, '..', 'storefront', 'home.html')));
app.get(['/', '/index.html', '/index'], async (req, res, next) => {
  try {
    if (req.query.store) {
      return await serveStore(req, res, req.query.store, '/');
    }
    const host = String(req.hostname || '').toLowerCase().replace(/:\d+$/, '');
    const baseDomain = String(process.env.STORE_BASE_DOMAIN || 'zkcommerce.in').toLowerCase();
    const isSubdomain = host.endsWith(`.${baseDomain}`) && host !== `www.${baseDomain}`;
    const isCustomDomain = host.includes('.') && host !== baseDomain && host !== `www.${baseDomain}` && host !== 'localhost' && !host.endsWith('.localhost');
    if (isSubdomain || isCustomDomain) {
      return await serveStore(req, res, host, '/');
    }
    const rootIndex = path.join(__dirname, '..', 'index.html');
    if (fs.existsSync(rootIndex)) {
      return res.sendFile(rootIndex);
    }
    const storefrontHome = path.join(__dirname, '..', 'storefront', 'home.html');
    if (fs.existsSync(storefrontHome)) {
      return res.sendFile(storefrontHome);
    }
    next();
  } catch (err) {
    next(err);
  }
});
app.get(['/theme-1-dark.html', '/theme-1-dark'], (req, res) => res.sendFile(path.join(__dirname, '..', 'theme-1-dark.html')));
app.get(['/theme-2-light.html', '/theme-2-light'], (req, res) => res.sendFile(path.join(__dirname, '..', 'theme-2-light.html')));
app.get(['/theme-3-gradient.html', '/theme-3-gradient'], (req, res) => res.sendFile(path.join(__dirname, '..', 'theme-3-gradient.html')));
app.get(['/release-history.html', '/release_history.html', '/changelog'], (req, res) => res.sendFile(path.join(__dirname, '..', 'release-history.html')));
app.get(['/db-migrations.html', '/db-migrations', '/migrations', '/migrate.php', '/migrate'], (req, res) => res.sendFile(path.join(__dirname, '..', 'merchant', 'db-migrations.html')));
app.get(['/gap-analysis.html', '/gap-analysis', '/audit'], (req, res) => res.sendFile(path.join(__dirname, '..', 'gap-analysis.html')));
app.get(['/architecture-guide.html', '/architecture-guide', '/architecture', '/architecture-routes.html'], (req, res) => res.sendFile(path.join(__dirname, '..', 'architecture-guide.html')));
app.get(['/release-gap-comparison.html', '/release-gap-comparison', '/comparison-report', '/comparison-report.html'], (req, res) => res.sendFile(path.join(__dirname, '..', 'release-gap-comparison.html')));

// PWA Web App Manifest handler (serves manifest.json with 200 OK)
app.get('/manifest.json', (req, res) => {
  const candidateManifests = [
    path.join(__dirname, '..', 'manifest.json'),
    path.join(__dirname, 'manifest.json'),
    path.join(__dirname, '..', '..', 'manifest.json'),
    path.join(__dirname, '..', 'dist', 'manifest.json')
  ];
  for (const mPath of candidateManifests) {
    if (fs.existsSync(mPath)) {
      res.setHeader('Content-Type', 'application/manifest+json');
      return res.sendFile(mPath);
    }
  }
  res.setHeader('Content-Type', 'application/manifest+json');
  res.json({
    name: 'ZKCommerce',
    short_name: 'ZKCommerce',
    description: 'Smart Commerce. Limitless Growth. — ZKandavel Infotech Pvt Ltd',
    start_url: '/',
    display: 'standalone',
    background_color: '#0D1B3E',
    theme_color: '#1565C0',
    icons: [
      { src: '/assets/favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }
    ]
  });
});

app.use('/assets', express.static(path.join(__dirname, '..', 'assets'), { fallthrough: true, maxAge: '7d' }));

// â”€â”€ Health check â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// /api/health is the Railway health-check path (railway.toml); /health is kept for local scripts.
app.get(['/health', '/api/health'], async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'connected', version: '4.4.0', env: config.mode });
  } catch (e) {
    res.status(500).json({ status: 'error', db: 'disconnected', error: e.message });
  }
});

// â”€â”€ Route modules â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.use('/api/auth',        require('./routes/auth'));
app.use('/api/migrations',  require('./routes/migrations'));
// Catalogue changes (products, categories, pages, stock) go live at once; theme edits still wait for Publish.
const { liveCatalog } = require('./services/live-catalog');
app.use(['/api/products', '/api/categories', '/api/inventory'], liveCatalog);
app.use('/api/stores', (req, res, next) => (/^\/\d+\/(pages|scaffold-pages)(\/|$)/.test(req.path) ? liveCatalog(req, res, next) : next()));
app.use('/api/stores',      require('./routes/stores'));
app.use('/api/products',    require('./routes/products'));
app.use('/api/categories',  require('./routes/categories'));
app.use('/api/orders',      require('./routes/orders'));
app.use('/api/returns',     require('./routes/returns'));
app.use('/api/customers',   require('./routes/customers'));
app.use('/api/payments',    require('./routes/payments'));
app.use('/api/invoices',    require('./routes/invoices'));
app.use('/api/staff',       require('./routes/staff'));
app.use('/api/analytics',   require('./routes/analytics'));
app.use('/api/marketing',   require('./routes/marketing'));
app.use('/api/affiliates',  require('./routes/affiliates'));
app.use('/api/recurring',   require('./routes/recurring'));
app.use('/api/flash-sales', require('./routes/flashSales'));
app.use('/api/blog',        require('./routes/blog'));
app.use('/api/shipping',    require('./routes/shipping'));
app.use('/api/gst',         require('./routes/gst'));
app.use('/api/loyalty',     require('./routes/loyalty'));
app.use('/api/coupons',     require('./routes/coupons'));
app.use('/api/reviews',     require('./routes/reviews'));
app.use('/api/storefront',  require('./routes/storefront'));  // public
app.use('/api/meta',        require('./routes/meta'));
app.use('/api/cron',        require('./routes/cron'));
app.use('/api/billing',     require('./routes/billing').router);
app.use('/api/admin',       require('./routes/adminRoutes'));
app.use('/api/upload',      require('./routes/upload'));
app.use('/api/notify',      require('./routes/notify'));
app.use('/api/inventory',   require('./routes/inventory'));
app.use('/api/whatsapp',    require('./routes/whatsapp'));
app.use('/api/shipments',   require('./routes/shipments'));
app.use('/api/deployment',  require('./routes/deployment'));

async function serveStore(req, res, identifier, subpath = '/', basePathOverride = null) {
  const cleanId = String(identifier || '').toLowerCase().trim().replace(/^www\./, '');
  const wwwId = cleanId ? `www.${cleanId}` : '';
  const snapshotDomainExpr = pool.dialect === 'mysql'
    ? "lower(COALESCE(JSON_UNQUOTE(JSON_EXTRACT(published_snapshot, '$.store.custom_domain')), ''))"
    : "lower(COALESCE(published_snapshot->'store'->>'custom_domain', ''))";
  const { rows } = await pool.query(
    `SELECT * FROM stores
     WHERE lower(slug)=lower($1)
        OR lower(slug)=lower($2)
        OR lower(COALESCE(custom_domain, ''))=lower($1)
        OR lower(COALESCE(custom_domain, ''))=lower($2)
        OR lower(COALESCE(custom_domain, ''))=lower($3)
        OR ${snapshotDomainExpr}=lower($1)
        OR ${snapshotDomainExpr}=lower($2)
        OR ${snapshotDomainExpr}=lower($3)
     LIMIT 1`, [identifier, cleanId, wwwId]
  );
  if (!rows.length) return res.status(404).send('Store not found');
  const store = rows[0];
  let snapshot = store.published_snapshot;
  if (!snapshot) {
    const [products, pages, categories] = await Promise.all([
      pool.query('SELECT p.*, c.name AS category_name, c.image_url AS category_image FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.store_id=$1 AND (p.active IS NULL OR p.active=true) ORDER BY p.featured DESC, p.created_at DESC', [store.id]),
      pool.query("SELECT * FROM store_pages WHERE store_id=$1 ORDER BY sort_order, id", [store.id]).catch(() => ({ rows: [] })),
      pool.query("SELECT * FROM categories WHERE store_id=$1 AND (active IS NULL OR active=true) ORDER BY sort_order, name, id", [store.id]).catch(() => ({ rows: [] }))
    ]);
    snapshot = {
      version: 1,
      store: {
        store_name: store.store_name || store.name,
        name: store.name || store.store_name,
        slug: store.slug,
        custom_domain: store.custom_domain || store.domain,
        tagline: store.tagline || 'Finest Handlooms & Ethnic Wear',
        hero_headline: store.hero_headline || store.tagline || store.name,
        hero_subtext: store.hero_subtext || store.description || '',
        hero_cta_text: store.hero_cta_text || 'Shop now',
        primary_colour: store.primary_colour || store.primary_color || '#FF6B00',
        primary_color: store.primary_color || store.primary_colour || '#FF6B00',
        bg_colour: store.bg_colour || '#ffffff',
        accent_colour: store.accent_colour || '#1565C0',
        logo_url: store.logo_url,
        whatsapp_number: store.whatsapp_number || store.whatsapp,
        instagram_handle: store.instagram_handle,
        address: store.address,
        city: store.city,
        state: store.state
      },
      theme_config: store.theme_config || (store.settings && store.settings.theme_config) || {},
      products: products.rows,
      pages: pages.rows,
      categories: categories.rows
    };
  } else if (!snapshot.categories || snapshot.categories.length === 0) {
    const categories = await pool.query("SELECT * FROM categories WHERE store_id=$1 ORDER BY sort_order, name, id", [store.id]);
    snapshot.categories = categories.rows;
  }

  let page, product, collection, template = 'home';
  const cleanSubpath = subpath === '' ? '/' : subpath;
  const pageMatch = cleanSubpath.match(/^\/page\/([^/]+)\/?$/);
  const productMatch = cleanSubpath.match(/^\/products\/([^/]+)\/?$/);
  const collectionMatch = cleanSubpath.match(/^\/collections\/([^/]+)\/?$/);

  if (pageMatch) {
    page = (snapshot.pages || []).find(p => p.slug === decodeURIComponent(pageMatch[1]));
    if (!page) return res.status(404).send('Page not found: ' + decodeURIComponent(pageMatch[1]));
    template = 'page';
  } else if (productMatch) {
    product = (snapshot.products || []).find(p => p.slug === decodeURIComponent(productMatch[1]));
    if (!product) return res.status(404).send('Product not found: ' + decodeURIComponent(productMatch[1]));
    template = 'product';
  } else if (collectionMatch) {
    collection = decodeURIComponent(collectionMatch[1]);
    template = 'collection';
  }

  const basePath = basePathOverride != null ? basePathOverride : (req.path.startsWith('/store/' + identifier) ? '/store/' + identifier : '');
  const canonicalPath = `${basePath || ''}${cleanSubpath === '/' ? '/' : cleanSubpath}`;
  const canonicalUrl = `${req.protocol}://${req.get('host')}${canonicalPath}`;
  const {rows:flashSales}=await pool.query('SELECT product_ids,discount_percent,starts_at,ends_at FROM flash_sales WHERE store_id=$1 AND active=true AND starts_at<=NOW() AND ends_at>NOW()',[store.id]);
  let storeSettings=store.settings;if(typeof storeSettings==='string'){try{storeSettings=JSON.parse(storeSettings)}catch(_){storeSettings={}}}
  const metaPixelId=storeSettings?.meta?.pixel_id||process.env.META_PIXEL_ID||snapshot.meta_pixel_id||'';
  res.type('html').send(renderStore(snapshot, { page, product, collection, template, showContact: !page, basePath, canonicalUrl, flashSales, metaPixelId }));
}

const xmlEscape = value => String(value || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
async function serveStoreSitemap(req,res,identifier) {
  const host=String(req.hostname||'').toLowerCase().replace(/^www\./,'');
  const {rows}=await pool.query(`SELECT id,slug,custom_domain,published_snapshot,status FROM stores
    WHERE LOWER(slug)=LOWER($1) OR LOWER(COALESCE(custom_domain,'')) IN (LOWER($2),LOWER($3)) LIMIT 1`,[identifier||host,host,`www.${host}`]);
  if(!rows.length||!rows[0].published_snapshot)return res.status(404).type('text').send('Published store not found');
  const store=rows[0];let snapshot=store.published_snapshot;
  if(typeof snapshot==='string')snapshot=JSON.parse(snapshot);
  const baseDomain=String(process.env.STORE_BASE_DOMAIN||'zkcommerce.in').toLowerCase();
  const origin=store.custom_domain?`https://${String(store.custom_domain).replace(/^https?:\/\//i,'').replace(/\/$/,'')}`:`https://${store.slug}.${baseDomain}`;
  const locations=[`${origin}/`];
  (snapshot.products||[]).filter(product=>product.active!==false&&!product.unlisted&&product.slug).forEach(product=>locations.push(`${origin}/products/${encodeURIComponent(product.slug)}`));
  (snapshot.categories||[]).filter(category=>category.active!==false).forEach(category=>{const slug=category.slug||String(category.name||'').toLowerCase().trim().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');if(slug)locations.push(`${origin}/collections/${encodeURIComponent(slug)}`)});
  (snapshot.pages||[]).filter(page=>page.status==='published'&&page.slug).forEach(page=>locations.push(`${origin}/page/${encodeURIComponent(page.slug)}`));
  const xml='<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+locations.map(location=>`<url><loc>${xmlEscape(location)}</loc></url>`).join('')+'</urlset>';
  res.type('application/xml').set('Cache-Control','public, max-age=300').send(xml);
}
app.get(['/sitemap.xml','/store/:slug/sitemap.xml','/api/sitemap/:slug'],async(req,res,next)=>{
  try{await serveStoreSitemap(req,res,req.params.slug||null)}catch(error){next(error)}
});
app.get('/robots.txt',(req,res)=>res.type('text/plain').set('Cache-Control','public, max-age=300').send(`User-agent: *\nAllow: /\nSitemap: ${req.protocol}://${req.get('host')}/sitemap.xml\n`));

// Serve assets for nested store and client paths (prevents HTML interception)
app.use(['/store/:slug/assets', '/clients/:client/assets', '/clients/:client/merchant/assets', '/store/:slug/merchant/assets'], express.static(path.join(__dirname, '..', 'assets'), { fallthrough: true, maxAge: '7d' }));

// Store-specific and client-specific merchant admin access
app.get(['/store/:slug/merchant', '/clients/:client/merchant'], (req, res) => {
  res.redirect(301, req.originalUrl.split('?')[0] + '/dashboard.html' + (req.originalUrl.includes('?') ? '?' + req.originalUrl.split('?')[1] : ''));
});
app.get(['/store/:slug/merchant/*', '/clients/:client/merchant/*'], (req, res, next) => {
  let subpath = req.path.replace(/^\/(store|clients)\/[^/]+\/merchant\/?/, '');
  if (!subpath || subpath === '/' || subpath === 'index.html') subpath = 'dashboard.html';
  const target = path.join(__dirname, '..', 'merchant', subpath);
  if (fs.existsSync(target) && fs.statSync(target).isFile()) {
    return res.sendFile(target);
  }
  const indexTarget = path.join(__dirname, '..', 'merchant', 'dashboard.html');
  if (fs.existsSync(indexTarget)) return res.sendFile(indexTarget);
  next();
});

// Direct path-based store access: /store/:slug and /store/:slug/*
app.get('/store/:slug*', async (req, res, next) => {
  try {
    const slug = req.params.slug;
    const basePath = `/store/${slug}`;
    const subpath = req.path.slice(basePath.length) || '/';
    if (subpath.startsWith('/assets/')) return next();
    await serveStore(req, res, slug, subpath, basePath);
  } catch (e) { next(e); }
});

// Resolve wildcard subdomains, custom domains, or ?store=... query
app.get('*', async (req,res,next) => {
  try {
    if (req.path.startsWith('/api/') || req.path.startsWith('/store/') || req.path.startsWith('/merchant') || req.path.startsWith('/auth') || req.path.startsWith('/assets') || req.path.startsWith('/admin') || req.path.startsWith('/clients') || req.path.startsWith('/store-builder')) return next();
    if (req.query.store) {
      return await serveStore(req, res, req.query.store, req.path);
    }
    if (req.path !== '/' && !/^\/(page|products|collections)\//.test(req.path)) return next();
    const host = String(req.hostname || '').toLowerCase().replace(/:\d+$/,'');
    const baseDomain = String(process.env.STORE_BASE_DOMAIN || 'zkcommerce.in').toLowerCase();
    const storeBuilderHost = String(process.env.STORE_BUILDER_HOST || '').toLowerCase();
    if (storeBuilderHost && host === storeBuilderHost) return next();
    const isSubdomain = host.endsWith(`.${baseDomain}`) && host !== `www.${baseDomain}`;
    const isIpOrInternal = host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
    const isPreviewHost = host === 'airoapp.ai' || host.endsWith('.airoapp.ai');
    const isCustomDomain = host.includes('.') && host !== baseDomain && host !== `www.${baseDomain}` && !isIpOrInternal && !isPreviewHost;
    if (!isSubdomain && !isCustomDomain) {
      // Localhost or direct single-domain fallback for storefront subpaths (/page/*, /products/*, /collections/*)
      if (/^\/(page|products|collections)\//.test(req.path)) {
        let storeSlug = null;
        let basePath = '';
        const referer = String(req.headers.referer || '');
        const refMatch = referer.match(/\/store\/([a-z0-9_-]+)/i);
        if (refMatch) {
          storeSlug = refMatch[1];
          basePath = `/store/${storeSlug}`;
        } else {
          const { rows } = await pool.query("SELECT slug FROM stores WHERE status='published' OR slug='smeram' ORDER BY CASE WHEN slug='smeram' THEN 0 ELSE 1 END, id LIMIT 1");
          if (rows.length) storeSlug = rows[0].slug;
        }
        if (storeSlug) {
          return await serveStore(req, res, storeSlug, req.path, basePath);
        }
      }
      return next();
    }
    const identifier = isSubdomain ? host.slice(0,-baseDomain.length-1) : host;
    await serveStore(req, res, identifier, req.path);
  } catch(e) { next(e); }
});

// The marketing site is the default page on localhost and the platform domain.
// This route follows Host-based storefront resolution so store subdomains still render their stores.
app.get('/', (req,res) => {
  const host = String(req.hostname || '').toLowerCase().replace(/:\d+$/,'');
  const baseDomain = String(process.env.STORE_BASE_DOMAIN || 'zkcommerce.in').toLowerCase();
  const storeBuilderHost = String(process.env.STORE_BUILDER_HOST || '').toLowerCase();
  const isDedicatedBuilderHost = storeBuilderHost && storeBuilderHost !== baseDomain && storeBuilderHost !== `www.${baseDomain}` && host === storeBuilderHost;
  res.sendFile(path.join(__dirname, '..', isDedicatedBuilderHost ? 'store-builder/index.html' : 'index.html'));
});

// Root-level marketing/theme pages referenced by links inside index.html.
const publicPages = new Set(['index.html','theme-1-dark.html','theme-2-light.html','theme-3-gradient.html','customers.html']);
app.get('/:page', (req,res,next) => {
  if (!publicPages.has(req.params.page)) return next();
  res.sendFile(path.join(__dirname, '..', req.params.page));
});

// â”€â”€ 404 â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.use((req, res) => res.status(404).json({ error: 'Route not found', path: req.path }));

// â”€â”€ Error handler â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.use((err, req, res, next) => {
  console.error('[ZKCommerce]', err.message);
  res.status(500).json({ error: 'Internal server error', detail: err.message });
});

const server = app.listen(PORT, () => {
  console.log(`[ZKCommerce] v4.4.0 listening on port ${PORT}`);
  console.log(`[ZKCommerce] Environment: ${config.mode}`);
  if (config.mode === 'development') console.log(`[ZKCommerce] Health: http://localhost:${PORT}/health`);
  else if (process.env.FRONTEND_URL) console.log(`[ZKCommerce] Public app URL: ${process.env.FRONTEND_URL}`);
});
server.on('error', error => {
  if (error.code === 'EADDRINUSE') {
    console.error(`[ZKCommerce] Port ${PORT} is already in use. Stop the existing server or set PORT to a free port.`);
  } else {
    console.error('[ZKCommerce] Could not start the HTTP server:', error.message);
  }
  process.exitCode = 1;
});

module.exports = app;




