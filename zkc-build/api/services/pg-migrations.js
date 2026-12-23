// Tracked PostgreSQL migrations for the main ZKCommerce database, run once at server start.
// Each migration runs in a transaction and is recorded in zkc_pg_migrations, so it runs exactly once.
// To change the schema: APPEND an entry (never edit one that has shipped). Keep statements idempotent
// (IF NOT EXISTS) so databases that already got a column from older runtime code are not broken.
const pool = require('../db');

const MIGRATIONS = [
  {
    id: '001_product_content_fields',
    description: 'Product instructions, benefits, note and stock quantity (moved from products.js)',
    sql: [
      'ALTER TABLE products ADD COLUMN IF NOT EXISTS user_instructions TEXT',
      'ALTER TABLE products ADD COLUMN IF NOT EXISTS benefits TEXT',
      'ALTER TABLE products ADD COLUMN IF NOT EXISTS additional_note TEXT',
      'ALTER TABLE products ADD COLUMN IF NOT EXISTS quantity INTEGER DEFAULT 100'
    ]
  },
  {
    id: '002_store_settings_columns',
    description: 'Per-store deployment, WhatsApp and inventory settings',
    sql: [
      "ALTER TABLE stores ADD COLUMN IF NOT EXISTS deployment_settings JSONB NOT NULL DEFAULT '{}'::jsonb",
      "ALTER TABLE stores ADD COLUMN IF NOT EXISTS whatsapp_settings JSONB NOT NULL DEFAULT '{}'::jsonb",
      "ALTER TABLE stores ADD COLUMN IF NOT EXISTS inventory_settings JSONB NOT NULL DEFAULT '{}'::jsonb"
    ]
  },
  {
    id: '003_inventory',
    description: 'Net quantity, low-stock threshold, stock movements, order stock flag, WhatsApp outbox',
    sql: [
      'ALTER TABLE products ADD COLUMN IF NOT EXISTS net_quantity_value NUMERIC(10,2)',
      'ALTER TABLE products ADD COLUMN IF NOT EXISTS net_quantity_unit VARCHAR(10)',
      'ALTER TABLE products ADD COLUMN IF NOT EXISTS low_stock_threshold INTEGER',
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS stock_deducted BOOLEAN NOT NULL DEFAULT false',
      `CREATE TABLE IF NOT EXISTS inventory_movements (
        id SERIAL PRIMARY KEY,
        store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        product_id INT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        variant_id VARCHAR(40),
        change INT NOT NULL,
        quantity_after INT NOT NULL,
        reason VARCHAR(30) NOT NULL,
        order_id INT,
        note TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      'CREATE INDEX IF NOT EXISTS idx_inventory_movements_product ON inventory_movements(store_id, product_id, created_at DESC)',
      `CREATE TABLE IF NOT EXISTS whatsapp_outbox (
        id SERIAL PRIMARY KEY,
        store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        kind VARCHAR(30) NOT NULL,
        to_phone VARCHAR(20) NOT NULL,
        message TEXT NOT NULL,
        provider VARCHAR(20),
        status VARCHAR(20) NOT NULL DEFAULT 'pending',
        error TEXT,
        order_id INT,
        product_id INT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        sent_at TIMESTAMPTZ
      )`,
      'CREATE INDEX IF NOT EXISTS idx_whatsapp_outbox_store ON whatsapp_outbox(store_id, status, created_at DESC)'
    ]
  },
  {
    id: '004_product_display',
    description: 'Per-product offer display override (NULL = follow the store setting)',
    sql: ['ALTER TABLE products ADD COLUMN IF NOT EXISTS show_offer BOOLEAN']
  },
  {
    id: '005_shipping',
    description: 'Ekart shipping settings, tracking link and shipped/delivered times on orders',
    sql: [
      'ALTER TABLE stores ADD COLUMN IF NOT EXISTS shipping_settings JSONB',
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS tracking_url TEXT',
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipped_at TIMESTAMPTZ',
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ',
      'CREATE INDEX IF NOT EXISTS idx_orders_store_tracking ON orders(store_id, tracking_number)'
    ]
  },
  {
    id: '006_product_unlisted',
    description: 'Hidden (link-only) products: sold from their own page, left out of listings and search',
    sql: ['ALTER TABLE products ADD COLUMN IF NOT EXISTS unlisted BOOLEAN NOT NULL DEFAULT false']
  },
  {
    id: '007_store_pages_and_categories_meta',
    description: 'Ensures categories have image_url, sort_order and active, and store_pages have status and sort_order (v1.0.7)',
    sql: [
      'ALTER TABLE categories ADD COLUMN IF NOT EXISTS image_url TEXT',
      'ALTER TABLE categories ADD COLUMN IF NOT EXISTS sort_order INT DEFAULT 0',
      'ALTER TABLE categories ADD COLUMN IF NOT EXISTS active BOOLEAN DEFAULT TRUE',
      'ALTER TABLE store_pages ADD COLUMN IF NOT EXISTS sort_order INT DEFAULT 0',
      "ALTER TABLE store_pages ADD COLUMN IF NOT EXISTS status VARCHAR(30) DEFAULT 'published'"
    ]
  },
  {
    id: '008_product_sku_and_pricing_meta',
    description: 'Adds sku, compare_price, cost_price, and gst_rate columns to products table (v1.0.8)',
    sql: [
      'ALTER TABLE products ADD COLUMN IF NOT EXISTS sku VARCHAR(100)',
      'ALTER TABLE products ADD COLUMN IF NOT EXISTS compare_price NUMERIC(12,2)',
      'ALTER TABLE products ADD COLUMN IF NOT EXISTS cost_price NUMERIC(12,2)',
      "ALTER TABLE products ADD COLUMN IF NOT EXISTS gst_rate VARCHAR(10) DEFAULT '12'"
    ]
  },
  {
    id: '009_order_payment_meta',
    description: 'Adds payment_gateway column to orders table (v1.0.9)',
    sql: [
      "ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_gateway VARCHAR(40) DEFAULT 'razorpay'"
    ]
  },
  {
    id: '010_store_branding_and_announcements',
    description: 'Store banner and announcement bar settings (v1.0.10)',
    sql: [
      'ALTER TABLE stores ADD COLUMN IF NOT EXISTS banner_url TEXT',
      'ALTER TABLE stores ADD COLUMN IF NOT EXISTS announcement_enabled BOOLEAN DEFAULT FALSE'
    ]
  },
  {
    id: '011_packaging_manifests_and_awb',
    description: 'Ekart Logistics AWB and packaging manifests table (v1.0.11)',
    sql: [
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS awb_number VARCHAR(100)',
      "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_status VARCHAR(50) DEFAULT 'unassigned'",
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS courier_assigned_at TIMESTAMPTZ',
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS label_printed BOOLEAN DEFAULT FALSE',
      `CREATE TABLE IF NOT EXISTS packaging_manifests (
        id SERIAL PRIMARY KEY,
        store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        manifest_number VARCHAR(50) NOT NULL UNIQUE,
        carrier VARCHAR(50) DEFAULT 'Ekart Logistics',
        total_orders INT DEFAULT 0,
        order_ids TEXT,
        status VARCHAR(30) DEFAULT 'generated',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      'CREATE INDEX IF NOT EXISTS idx_manifests_store ON packaging_manifests(store_id, created_at DESC)'
    ]
  },
  {
    id: '012_order_hold_synchronization',
    description: 'Order hold status and Ekart courier pause (v1.0.12)',
    sql: [
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS on_hold BOOLEAN NOT NULL DEFAULT FALSE',
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS hold_reason VARCHAR(255)',
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS hold_at TIMESTAMPTZ'
    ]
  },
  {
    id: '013_fiscal_year_statutory_invoices',
    description: 'Statutory Indian Fiscal Year sequential invoices SMR/26-27/0001 (v1.0.13)',
    sql: [
      'ALTER TABLE invoices ADD COLUMN IF NOT EXISTS fy_year VARCHAR(20)',
      'ALTER TABLE invoices ADD COLUMN IF NOT EXISTS invoice_sequence INT',
      'ALTER TABLE invoices ADD COLUMN IF NOT EXISTS place_of_supply VARCHAR(100)',
      "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS hsn_summary_json JSONB DEFAULT '{}'::jsonb",
      `CREATE TABLE IF NOT EXISTS smeram_invoices (
        id SERIAL PRIMARY KEY,
        order_id INT NOT NULL UNIQUE,
        invoice_number VARCHAR(100) NOT NULL UNIQUE,
        issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`
    ]
  },
  {
    id: '014_coupons_and_cart_promo_control',
    description: 'Cart promo code box and discount coupons rules (v1.0.14)',
    sql: [
      'ALTER TABLE stores ADD COLUMN IF NOT EXISTS cart_promo_enabled BOOLEAN NOT NULL DEFAULT FALSE',
      `CREATE TABLE IF NOT EXISTS coupons (
        id SERIAL PRIMARY KEY,
        store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        code VARCHAR(50) NOT NULL,
        discount_type VARCHAR(20) NOT NULL DEFAULT 'percentage',
        discount_value NUMERIC(10,2) NOT NULL DEFAULT 0.00,
        min_order_amount NUMERIC(10,2) DEFAULT 0.00,
        max_discount NUMERIC(10,2),
        active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      'CREATE INDEX IF NOT EXISTS idx_coupons_store ON coupons(store_id, code)'
    ]
  },
  {
    id: '015_gst_audit_and_eway_bill',
    description: 'Statutory GST Tax Audit & E-Way Bill Advisory (v1.0.26 / v4.10)',
    sql: [
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS eway_bill_number VARCHAR(50)',
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS eway_bill_required BOOLEAN DEFAULT FALSE',
      `CREATE TABLE IF NOT EXISTS gst_settings (
        id SERIAL PRIMARY KEY,
        store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE UNIQUE,
        gstin VARCHAR(20),
        legal_name VARCHAR(150),
        trade_name VARCHAR(150),
        state_code VARCHAR(10) DEFAULT '33',
        enabled BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`
    ]
  },
  {
    id: '016_return_requests',
    description: 'Merchant return requests and manual refund tracking',
    sql: [`CREATE TABLE IF NOT EXISTS return_requests (
      id SERIAL PRIMARY KEY,
      store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      order_id INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      reason VARCHAR(120) NOT NULL,
      customer_note TEXT,
      refund_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      status VARCHAR(30) NOT NULL DEFAULT 'requested',
      rejection_reason TEXT,
      requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      received_at TIMESTAMPTZ,
      refunded_at TIMESTAMPTZ,
      UNIQUE(order_id)
    )`,
      'CREATE INDEX IF NOT EXISTS idx_return_requests_store_status ON return_requests(store_id,status,requested_at DESC)'
    ]
  },
  {
    id: '017_admin_store_events',
    description: 'Auditable platform-admin store status changes',
    sql: [`CREATE TABLE IF NOT EXISTS admin_store_events (
      id SERIAL PRIMARY KEY,
      store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      actor_id INT,
      previous_status VARCHAR(30) NOT NULL,
      new_status VARCHAR(30) NOT NULL,
      reason TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
      'CREATE INDEX IF NOT EXISTS idx_admin_store_events_store_date ON admin_store_events(store_id,created_at DESC)'
    ]
  },
  {
    id: '018_staff_accounts',
    description: 'Store scoped staff sign in, invitation tokens and role permissions',
    sql: [`CREATE TABLE IF NOT EXISTS store_staff (
      id SERIAL PRIMARY KEY,
      store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      name VARCHAR(150) NOT NULL,
      email VARCHAR(255) NOT NULL,
      role VARCHAR(40) NOT NULL DEFAULT 'operator',
      permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
      active BOOLEAN NOT NULL DEFAULT true,
      password_hash VARCHAR(255),
      invite_token_hash VARCHAR(64),
      invite_expires_at TIMESTAMPTZ,
      invited_at TIMESTAMPTZ,
      last_login TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(store_id,email)
    )`,
      'ALTER TABLE store_staff ADD COLUMN IF NOT EXISTS password_hash VARCHAR(255)',
      'ALTER TABLE store_staff ADD COLUMN IF NOT EXISTS invite_token_hash VARCHAR(64)',
      'ALTER TABLE store_staff ADD COLUMN IF NOT EXISTS invite_expires_at TIMESTAMPTZ',
      'ALTER TABLE store_staff ADD COLUMN IF NOT EXISTS invited_at TIMESTAMPTZ',
      'ALTER TABLE store_staff ADD COLUMN IF NOT EXISTS last_login TIMESTAMPTZ',
      'CREATE INDEX IF NOT EXISTS idx_store_staff_invite_hash ON store_staff(invite_token_hash)'
    ]
  },
  {
    id: '019_coupon_rules',
    description: 'Checkout compatible coupon limits, scheduling, usage counts and unique store codes',
    sql: [
      'ALTER TABLE coupons ADD COLUMN IF NOT EXISTS minimum_order NUMERIC(10,2) NOT NULL DEFAULT 0',
      'ALTER TABLE coupons ADD COLUMN IF NOT EXISTS usage_limit INT',
      'ALTER TABLE coupons ADD COLUMN IF NOT EXISTS used_count INT NOT NULL DEFAULT 0',
      'ALTER TABLE coupons ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ',
      'ALTER TABLE coupons ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ',
      'UPDATE coupons SET minimum_order=min_order_amount WHERE minimum_order=0 AND min_order_amount>0',
      "UPDATE coupons SET discount_type='percent' WHERE discount_type='percentage'",
      'CREATE UNIQUE INDEX IF NOT EXISTS uq_coupons_store_code ON coupons(store_id,code)'
    ]
  },
  {
    id: '020_support_inbox',
    description: 'Persist public contact messages and back-in-stock requests for the merchant inbox',
    sql: [`CREATE TABLE IF NOT EXISTS contact_messages (
      id SERIAL PRIMARY KEY,
      store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      name VARCHAR(150) NOT NULL,
      email VARCHAR(255),
      phone VARCHAR(30),
      reason VARCHAR(40) NOT NULL DEFAULT 'general',
      message TEXT NOT NULL,
      inbox_status VARCHAR(20) NOT NULL DEFAULT 'unread',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
      'ALTER TABLE contact_messages ADD COLUMN IF NOT EXISTS inbox_status VARCHAR(20) NOT NULL DEFAULT \'unread\'',
      `CREATE TABLE IF NOT EXISTS notify_requests (
      id SERIAL PRIMARY KEY,
      store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      email VARCHAR(255) NOT NULL,
      product_label VARCHAR(100),
      product_id INT,
      inbox_status VARCHAR(20) NOT NULL DEFAULT 'unread',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
      'ALTER TABLE notify_requests ADD COLUMN IF NOT EXISTS product_id INT',
      'ALTER TABLE notify_requests ADD COLUMN IF NOT EXISTS inbox_status VARCHAR(20) NOT NULL DEFAULT \'unread\'',
      'CREATE INDEX IF NOT EXISTS idx_contact_messages_store_status_date ON contact_messages(store_id,inbox_status,created_at DESC)',
      'CREATE INDEX IF NOT EXISTS idx_notify_requests_store_status_date ON notify_requests(store_id,inbox_status,created_at DESC)'
    ]
  },
  {
    id: '021_saas_entitlements',
    description: 'Store plan, billing state, trial deadline and plan change timestamp',
    sql: [
      "ALTER TABLE stores ADD COLUMN IF NOT EXISTS plan_code VARCHAR(30) NOT NULL DEFAULT 'growth'",
      "ALTER TABLE stores ADD COLUMN IF NOT EXISTS billing_status VARCHAR(30) NOT NULL DEFAULT 'active'",
      'ALTER TABLE stores ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ',
      'ALTER TABLE stores ADD COLUMN IF NOT EXISTS billing_period_end TIMESTAMPTZ',
      'ALTER TABLE stores ADD COLUMN IF NOT EXISTS billing_due_at TIMESTAMPTZ',
      'ALTER TABLE stores ADD COLUMN IF NOT EXISTS plan_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()'
    ]
  },
  {
    id: '022_staff_audit',
    description: 'Audit store staff invitations, access changes, and removals',
    sql: [`CREATE TABLE IF NOT EXISTS store_staff_events (
      id SERIAL PRIMARY KEY,
      store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      actor_id INT,
      actor_name VARCHAR(150),
      actor_email VARCHAR(255),
      staff_id INT,
      staff_email VARCHAR(255),
      action VARCHAR(40) NOT NULL,
      before_data JSONB,
      after_data JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
      'CREATE INDEX IF NOT EXISTS idx_store_staff_events_store_date ON store_staff_events(store_id,created_at DESC)'
    ]
  },
  {
    id: '023_order_attribution',
    description: 'Persist first-party checkout campaign and referrer attribution on orders',
    sql: [
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS attribution_source VARCHAR(120)',
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS attribution_medium VARCHAR(120)',
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS attribution_campaign VARCHAR(120)',
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS attribution_content VARCHAR(120)',
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS attribution_referrer VARCHAR(255)',
      'CREATE INDEX IF NOT EXISTS idx_orders_store_attribution ON orders(store_id,attribution_source)'
    ]
  },
  {
    id: '024_provider_refunds',
    description: 'Track idempotent Razorpay refunds and provider settlement state',
    sql: [
      'ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS provider_refund_id VARCHAR(80)',
      'ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS provider_refund_status VARCHAR(30)',
      'ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS refund_receipt VARCHAR(40)',
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_return_requests_refund_receipt ON return_requests(refund_receipt) WHERE refund_receipt IS NOT NULL',
      'CREATE INDEX IF NOT EXISTS idx_return_requests_provider_refund ON return_requests(provider_refund_id) WHERE provider_refund_id IS NOT NULL'
    ]
  },
  {
    id: '025_cod_verification',
    description: 'Track merchant confirmation of COD orders before packing',
    sql: [
      "ALTER TABLE orders ADD COLUMN IF NOT EXISTS cod_verification_status VARCHAR(20) NOT NULL DEFAULT 'not_required'",
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS cod_verified_at TIMESTAMPTZ',
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS cod_verification_note VARCHAR(500)',
      "UPDATE orders SET cod_verification_status='pending' WHERE payment_method='cod' AND status<>'cancelled' AND cod_verification_status='not_required'",
      'CREATE INDEX IF NOT EXISTS idx_orders_store_cod_verification ON orders(store_id,cod_verification_status,created_at DESC)'
    ]
  },
  {
    id: '026_order_events',
    description: 'Persist order status, payment, communication, and merchant note timeline events',
    sql: [`CREATE TABLE IF NOT EXISTS order_events (
      id BIGSERIAL PRIMARY KEY,
      store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      order_id INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      actor_id INT,
      actor_name VARCHAR(150),
      actor_type VARCHAR(20) NOT NULL DEFAULT 'system',
      event_type VARCHAR(50) NOT NULL,
      title VARCHAR(150) NOT NULL,
      detail TEXT,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
      'CREATE INDEX IF NOT EXISTS idx_order_events_store_order_date ON order_events(store_id,order_id,created_at DESC)'
    ]
  },
  {
    id: '027_order_fulfillment_assignment',
    description: 'Assign fulfillment orders to active store staff',
    sql: [
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS assigned_staff_id INT',
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ',
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS assigned_by INT',
      'CREATE INDEX IF NOT EXISTS idx_orders_store_assigned_status ON orders(store_id,assigned_staff_id,status)'
    ]
  },
  {
    id: '028_partial_fulfillments',
    description: 'Track package-level partial shipments and delivery status',
    sql: [`CREATE TABLE IF NOT EXISTS order_fulfillments (
      id BIGSERIAL PRIMARY KEY,
      store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      order_id INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      package_number INT NOT NULL,
      courier VARCHAR(100),
      tracking_number VARCHAR(100) NOT NULL,
      tracking_url TEXT,
      items JSONB NOT NULL DEFAULT '[]'::jsonb,
      status VARCHAR(20) NOT NULL DEFAULT 'shipped',
      shipped_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      delivered_at TIMESTAMPTZ,
      created_by INT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(order_id,package_number),
      UNIQUE(store_id,tracking_number)
    )`,
      'CREATE INDEX IF NOT EXISTS idx_order_fulfillments_store_order ON order_fulfillments(store_id,order_id,package_number)'
    ]
  },
  {
    id: '029_fulfillment_exceptions',
    description: 'Record delivery exceptions and merchant follow-up actions',
    sql: [`CREATE TABLE IF NOT EXISTS fulfillment_exceptions (
      id BIGSERIAL PRIMARY KEY,
      store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      order_id INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      fulfillment_id BIGINT NOT NULL REFERENCES order_fulfillments(id) ON DELETE CASCADE,
      event_type VARCHAR(40) NOT NULL,
      action VARCHAR(40) NOT NULL,
      note TEXT NOT NULL,
      follow_up_at TIMESTAMPTZ,
      created_by INT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
      'CREATE INDEX IF NOT EXISTS idx_fulfillment_exceptions_package ON fulfillment_exceptions(store_id,fulfillment_id,created_at DESC)'
    ]
  },
  {
    id: '030_actual_shipping_costs',
    description: 'Track actual carrier costs by order and fulfillment package',
    sql: [
      'ALTER TABLE orders ADD COLUMN IF NOT EXISTS actual_shipping_cost NUMERIC(12,2)',
      'ALTER TABLE order_fulfillments ADD COLUMN IF NOT EXISTS actual_shipping_cost NUMERIC(12,2)'
    ]
  },
  {
    id: '031_store_fulfillment_sla',
    description: 'Configure per-store fulfillment target hours',
    sql: [
      'ALTER TABLE stores ADD COLUMN IF NOT EXISTS fulfillment_sla_hours SMALLINT NOT NULL DEFAULT 24',
      'ALTER TABLE stores DROP CONSTRAINT IF EXISTS stores_fulfillment_sla_hours_check',
      'ALTER TABLE stores ADD CONSTRAINT stores_fulfillment_sla_hours_check CHECK (fulfillment_sla_hours BETWEEN 1 AND 168)'
    ]
  },
  {
    id: '032_store_fulfillment_warning',
    description: 'Configure the warning stage before fulfillment SLA is overdue',
    sql: [
      'ALTER TABLE stores ADD COLUMN IF NOT EXISTS fulfillment_sla_warning_percent SMALLINT NOT NULL DEFAULT 75',
      'ALTER TABLE stores DROP CONSTRAINT IF EXISTS stores_fulfillment_sla_warning_percent_check',
      'ALTER TABLE stores ADD CONSTRAINT stores_fulfillment_sla_warning_percent_check CHECK (fulfillment_sla_warning_percent BETWEEN 25 AND 90)'
    ]
  },
  {
    id: '033_store_publish_history',
    description: 'Keep immutable published storefront snapshots for rollback',
    sql: [
      'ALTER TABLE stores ADD COLUMN IF NOT EXISTS published_snapshot JSONB',
      'ALTER TABLE stores ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ',
      `CREATE TABLE IF NOT EXISTS store_publish_snapshots (
      id BIGSERIAL PRIMARY KEY,
      store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      published_snapshot JSONB NOT NULL,
      published_by INT,
      rollback_of BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
      'CREATE INDEX IF NOT EXISTS idx_store_publish_snapshots_store_created ON store_publish_snapshots(store_id,created_at DESC,id DESC)',
      'INSERT INTO store_publish_snapshots(store_id,published_snapshot,created_at) SELECT id,published_snapshot,COALESCE(published_at,NOW()) FROM stores WHERE published_snapshot IS NOT NULL'
    ]
  },
  {
    id: '034_product_gtin_barcode',
    description: 'Store optional validated product GTIN barcodes',
    sql: ['ALTER TABLE products ADD COLUMN IF NOT EXISTS barcode VARCHAR(14)']
  },
  {
    id: '035_coupon_eligibility',
    description: 'Scope coupon discounts to selected products or categories',
    sql: [
      'ALTER TABLE coupons ADD COLUMN IF NOT EXISTS eligible_product_ids JSONB NOT NULL DEFAULT \'[]\'::jsonb',
      'ALTER TABLE coupons ADD COLUMN IF NOT EXISTS eligible_category_ids JSONB NOT NULL DEFAULT \'[]\'::jsonb'
    ]
  },
  {
    id: '036_fulfillment_hours',
    description: 'Configure store timezone and weekly working hours for fulfillment SLA',
    sql: [
      'ALTER TABLE stores ADD COLUMN IF NOT EXISTS fulfillment_timezone VARCHAR(64) NOT NULL DEFAULT \'Asia/Kolkata\'',
      'ALTER TABLE stores ADD COLUMN IF NOT EXISTS fulfillment_working_hours JSONB NOT NULL DEFAULT \'{"mon":[[9,17]],"tue":[[9,17]],"wed":[[9,17]],"thu":[[9,17]],"fri":[[9,17]],"sat":[],"sun":[]}\'::jsonb'
    ]
  },
  {
    id: '037_customer_whatsapp_optout',
    description: 'Let customers opt out of WhatsApp order updates',
    sql: [`CREATE TABLE IF NOT EXISTS customer_contact_preferences (
      id BIGSERIAL PRIMARY KEY,
      store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      phone_digits VARCHAR(20) NOT NULL,
      whatsapp_updates BOOLEAN NOT NULL DEFAULT TRUE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(store_id,phone_digits)
    )`]
  },
  {
    id: '038_fulfillment_holidays',
    description: 'Support split fulfillment shifts and store holidays',
    sql: ["ALTER TABLE stores ADD COLUMN IF NOT EXISTS fulfillment_holidays JSONB NOT NULL DEFAULT '[]'::jsonb"]
  },
  {
    id: '039_customer_tags',
    description: 'Store merchant-defined customer tags and CRM notes',
    sql: [`CREATE TABLE IF NOT EXISTS customer_profiles (
      store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      customer_key VARCHAR(255) NOT NULL,
      tags JSONB NOT NULL DEFAULT '[]'::jsonb,
      note TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(store_id,customer_key)
    )`]
  },
  {
    id: '040_customer_segments',
    description: 'Save reusable customer tag segments',
    sql: [`CREATE TABLE IF NOT EXISTS customer_segments (
      id BIGSERIAL PRIMARY KEY,
      store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      name VARCHAR(80) NOT NULL,
      tags JSONB NOT NULL DEFAULT '[]'::jsonb,
      match_mode VARCHAR(8) NOT NULL DEFAULT 'any',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(store_id,name)
    )`]
  },
  {
    id: '041_customer_address_book',
    description: 'Save merchant-managed customer addresses',
    sql: ["ALTER TABLE customer_profiles ADD COLUMN IF NOT EXISTS address_book JSONB NOT NULL DEFAULT '[]'::jsonb"]
  },
  {
    id: '042_whatsapp_campaign_drafts',
    description: 'Save WhatsApp campaign drafts for customer segments',
    sql: [`CREATE TABLE IF NOT EXISTS whatsapp_campaign_drafts (
      id BIGSERIAL PRIMARY KEY,
      store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      segment_id BIGINT NOT NULL REFERENCES customer_segments(id) ON DELETE CASCADE,
      name VARCHAR(100) NOT NULL,
      message TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`]
  }
  ,{
    id: '043_carrier_webhook_events',
    description: 'Idempotent carrier status, NDR, RTO and cost event imports',
    sql: [`CREATE TABLE IF NOT EXISTS carrier_webhook_events (
      id BIGSERIAL PRIMARY KEY,
      store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      event_id VARCHAR(160) NOT NULL,
      awb VARCHAR(64) NOT NULL,
      event_type VARCHAR(32) NOT NULL,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(store_id,event_id)
    )`,
    'CREATE INDEX IF NOT EXISTS idx_carrier_webhook_awb ON carrier_webhook_events(store_id,awb,received_at DESC)',
    'ALTER TABLE stores ADD COLUMN IF NOT EXISTS shipping_webhook_secret TEXT',
    'ALTER TABLE order_fulfillments ADD COLUMN IF NOT EXISTS actual_shipping_cost_source VARCHAR(16)',
    'ALTER TABLE orders ADD COLUMN IF NOT EXISTS actual_shipping_cost_source VARCHAR(16)']
  },
  {
    id: '044_catalog_accessibility_publish_approvals',
    description: 'Independent staff publish approvals and structured catalog accessibility attributes',
    sql: [`CREATE TABLE IF NOT EXISTS store_publish_requests (
      id BIGSERIAL PRIMARY KEY,
      store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      requested_by BIGINT NOT NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'pending',
      snapshot JSONB NOT NULL,
      reviewed_by BIGINT,
      reviewed_at TIMESTAMPTZ,
      review_note TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    'CREATE INDEX IF NOT EXISTS idx_store_publish_requests_pending ON store_publish_requests(store_id,status,created_at DESC)',
    "ALTER TABLE categories ADD COLUMN IF NOT EXISTS attribute_schema JSONB NOT NULL DEFAULT '[]'::jsonb",
    "ALTER TABLE products ADD COLUMN IF NOT EXISTS attributes JSONB NOT NULL DEFAULT '{}'::jsonb",
    "ALTER TABLE products ADD COLUMN IF NOT EXISTS image_alt JSONB NOT NULL DEFAULT '[]'::jsonb"]
  },
  {
    id: '045_whatsapp_campaign_delivery_reporting',
    description: 'Explicit WhatsApp marketing consent and campaign recipient delivery reporting',
    sql: [`CREATE TABLE IF NOT EXISTS whatsapp_campaign_deliveries (
      id BIGSERIAL PRIMARY KEY,
      store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      campaign_id BIGINT NOT NULL REFERENCES whatsapp_campaign_drafts(id) ON DELETE CASCADE,
      customer_key VARCHAR(300) NOT NULL,
      phone_digits VARCHAR(20),
      consent_status VARCHAR(24) NOT NULL,
      status VARCHAR(20) NOT NULL,
      outbox_id BIGINT,
      error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(campaign_id,customer_key)
    )`,
    'CREATE INDEX IF NOT EXISTS idx_whatsapp_campaign_delivery_report ON whatsapp_campaign_deliveries(store_id,campaign_id,status)',
    "ALTER TABLE whatsapp_campaign_drafts ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'draft'",
    'ALTER TABLE whatsapp_campaign_drafts ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ',
    'ALTER TABLE whatsapp_campaign_drafts ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ',
    'ALTER TABLE customer_contact_preferences ADD COLUMN IF NOT EXISTS whatsapp_marketing BOOLEAN NOT NULL DEFAULT FALSE']
  },
  {
    id: '046_support_cases_and_whatsapp_replies',
    description: 'Platform support case management and inbound WhatsApp reply inbox',
    sql: [`CREATE TABLE IF NOT EXISTS support_cases (
      id BIGSERIAL PRIMARY KEY, store_id INT REFERENCES stores(id) ON DELETE SET NULL,
      created_by BIGINT, subject VARCHAR(200) NOT NULL, description TEXT NOT NULL,
      priority VARCHAR(16) NOT NULL DEFAULT 'normal', status VARCHAR(20) NOT NULL DEFAULT 'open',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS support_case_messages (
      id BIGSERIAL PRIMARY KEY, case_id BIGINT NOT NULL REFERENCES support_cases(id) ON DELETE CASCADE,
      actor_role VARCHAR(20) NOT NULL, actor_id BIGINT, message TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS whatsapp_inbound_messages (
      id BIGSERIAL PRIMARY KEY, store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      provider_message_id VARCHAR(200) NOT NULL UNIQUE, from_phone VARCHAR(30) NOT NULL,
      message TEXT NOT NULL, received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), inbox_status VARCHAR(20) NOT NULL DEFAULT 'unread'
    )`,
    'CREATE INDEX IF NOT EXISTS idx_support_cases_platform ON support_cases(status,priority,updated_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_wa_inbound_store_date ON whatsapp_inbound_messages(store_id,inbox_status,received_at DESC)']
  },
  {
    id: '047_saas_subscription_invoices',
    description: 'Merchant SaaS plan payment links, invoice ledger and recovery state',
    sql: [`CREATE TABLE IF NOT EXISTS saas_invoices (
      id BIGSERIAL PRIMARY KEY, store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      plan_code VARCHAR(30) NOT NULL, amount NUMERIC(10,2) NOT NULL, currency VARCHAR(3) NOT NULL DEFAULT 'INR',
      status VARCHAR(20) NOT NULL DEFAULT 'pending', period_key VARCHAR(80) NOT NULL,
      payment_link_id VARCHAR(100), payment_url TEXT, payment_id VARCHAR(100),
      due_at TIMESTAMPTZ NOT NULL, paid_at TIMESTAMPTZ, recovery_attempts INT NOT NULL DEFAULT 0,
      last_recovery_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(store_id,period_key)
    )`,
    'CREATE INDEX IF NOT EXISTS idx_saas_invoice_recovery ON saas_invoices(status,due_at,last_recovery_at)']
  }
];

let running = null;

async function runMigrations() {
  const client = await pool.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS zkc_pg_migrations (
      id VARCHAR(100) PRIMARY KEY, description TEXT, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    const { rows } = await client.query('SELECT id FROM zkc_pg_migrations');
    const done = new Set(rows.map(r => r.id));
    const applied = [];
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue;
      await client.query('BEGIN');
      try {
        for (const sql of m.sql) await client.query(sql);
        await client.query('INSERT INTO zkc_pg_migrations (id, description) VALUES ($1, $2)', [m.id, m.description]);
        await client.query('COMMIT');
        applied.push(m.id);
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${m.id} failed: ${e.message}`);
      }
    }
    if (applied.length) console.log('[ZKCommerce] Applied database migrations:', applied.join(', '));
    return applied;
  } finally {
    client.release();
  }
}

// Start once; callers that need the new columns await ready().
function ready() {
  if (!running) running = runMigrations().catch(e => { running = null; throw e; });
  return running;
}

module.exports = { MIGRATIONS, ready };
