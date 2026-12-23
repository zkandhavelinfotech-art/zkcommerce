// Versioned MySQL schema for PHP / Node.js deployments.
//
// Every database records the migrations it has run in `schema_migrations`, so each one runs exactly once
// whether it is applied through phpMyAdmin (guarded SQL) or migrate.php.
//
// To change the schema: APPEND a new entry. Never edit or reorder an entry that has shipped.
// A step is a SQL string, or a self-checking helper:
//   { addColumn: { table: 'orders', column: 'notes', definition: 'TEXT DEFAULT NULL' } }
//   { addIndex:  { table: 'orders', name: 'idx_orders_phone', columns: '`customer_phone`' } }
// Use the helpers for ALTERs so databases created by older full SQL files (which already have the column) are not broken.

const TABLE_OPTS = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';

const MIGRATIONS = [
  {
    id: '001_core_tables',
    version: '1.0.1',
    description: 'Stores, categories, products, orders and pages',
    steps: [
      `CREATE TABLE IF NOT EXISTS \`stores\` (
  \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
  \`store_name\` VARCHAR(150) NOT NULL,
  \`slug\` VARCHAR(100) NOT NULL UNIQUE,
  \`custom_domain\` VARCHAR(150) DEFAULT NULL,
  \`tagline\` VARCHAR(255) DEFAULT NULL,
  \`hero_headline\` VARCHAR(255) DEFAULT NULL,
  \`hero_subtext\` TEXT DEFAULT NULL,
  \`hero_cta_text\` VARCHAR(100) DEFAULT 'Shop now',
  \`primary_colour\` VARCHAR(20) DEFAULT '#ED6375',
  \`bg_colour\` VARCHAR(20) DEFAULT '#FFFFFF',
  \`accent_colour\` VARCHAR(20) DEFAULT '#A3B545',
  \`logo_url\` TEXT DEFAULT NULL,
  \`whatsapp_number\` VARCHAR(30) DEFAULT NULL,
  \`instagram_handle\` VARCHAR(100) DEFAULT NULL,
  \`address\` TEXT DEFAULT NULL,
  \`city\` VARCHAR(100) DEFAULT NULL,
  \`state\` VARCHAR(100) DEFAULT NULL,
  \`theme_config\` LONGTEXT DEFAULT NULL,
  \`status\` VARCHAR(30) DEFAULT 'published',
  \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ${TABLE_OPTS}`,
      `CREATE TABLE IF NOT EXISTS \`categories\` (
  \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
  \`store_id\` BIGINT NOT NULL,
  \`name\` VARCHAR(120) NOT NULL,
  \`slug\` VARCHAR(120) NOT NULL,
  \`image_url\` TEXT DEFAULT NULL,
  \`sort_order\` INT DEFAULT 0,
  \`active\` BOOLEAN DEFAULT TRUE,
  \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX \`idx_cat_store\` (\`store_id\`)
) ${TABLE_OPTS}`,
      `CREATE TABLE IF NOT EXISTS \`products\` (
  \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
  \`store_id\` BIGINT NOT NULL,
  \`category_id\` BIGINT DEFAULT NULL,
  \`name\` VARCHAR(255) NOT NULL,
  \`slug\` VARCHAR(200) DEFAULT NULL,
  \`sku\` VARCHAR(100) DEFAULT NULL,
  \`price\` DECIMAL(12,2) NOT NULL,
  \`compare_price\` DECIMAL(12,2) DEFAULT NULL,
  \`cost_price\` DECIMAL(12,2) DEFAULT NULL,
  \`gst_rate\` VARCHAR(10) DEFAULT '12',
  \`product_size\` VARCHAR(60) DEFAULT NULL,
  \`offer_text\` VARCHAR(120) DEFAULT NULL,
  \`badge_text\` VARCHAR(60) DEFAULT NULL,
  \`description\` TEXT DEFAULT NULL,
  \`ingredients\` TEXT DEFAULT NULL,
  \`user_instructions\` TEXT DEFAULT NULL,
  \`benefits\` TEXT DEFAULT NULL,
  \`additional_note\` VARCHAR(255) DEFAULT 'Inclusive of GST and free shipping.',
  \`images\` LONGTEXT DEFAULT NULL,
  \`in_stock\` BOOLEAN DEFAULT TRUE,
  \`active\` BOOLEAN DEFAULT TRUE,
  \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX \`idx_prod_store\` (\`store_id\`),
  INDEX \`idx_prod_cat\` (\`category_id\`)
) ${TABLE_OPTS}`,
      `CREATE TABLE IF NOT EXISTS \`orders\` (
  \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
  \`store_id\` BIGINT NOT NULL,
  \`order_number\` VARCHAR(50) NOT NULL UNIQUE,
  \`customer_name\` VARCHAR(120) NOT NULL,
  \`customer_phone\` VARCHAR(30) NOT NULL,
  \`customer_email\` VARCHAR(120) DEFAULT NULL,
  \`shipping_address\` TEXT NOT NULL,
  \`city\` VARCHAR(100) DEFAULT NULL,
  \`state\` VARCHAR(100) DEFAULT NULL,
  \`pincode\` VARCHAR(20) DEFAULT NULL,
  \`items_json\` LONGTEXT NOT NULL,
  \`total_amount\` DECIMAL(12,2) NOT NULL,
  \`payment_method\` VARCHAR(30) DEFAULT 'cod',
  \`payment_status\` VARCHAR(30) DEFAULT 'pending',
  \`order_status\` VARCHAR(30) DEFAULT 'new',
  \`whatsapp_opt_in\` TINYINT(1) NOT NULL DEFAULT 0,
  \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ${TABLE_OPTS}`,
      `CREATE TABLE IF NOT EXISTS \`store_pages\` (
  \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
  \`store_id\` BIGINT NOT NULL,
  \`title\` VARCHAR(150) NOT NULL,
  \`slug\` VARCHAR(150) NOT NULL,
  \`content\` LONGTEXT DEFAULT NULL,
  \`status\` VARCHAR(30) DEFAULT 'published',
  \`sort_order\` INT DEFAULT 0,
  \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ${TABLE_OPTS}`
    ]
  },
  {
    id: '002_inquiries',
    version: '1.0.2',
    description: 'Contact form and restock requests',
    steps: [
      `CREATE TABLE IF NOT EXISTS \`inquiries\` (
  \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
  \`store_id\` BIGINT NOT NULL,
  \`kind\` VARCHAR(30) NOT NULL DEFAULT 'contact',
  \`name\` VARCHAR(120) DEFAULT NULL,
  \`email\` VARCHAR(120) DEFAULT NULL,
  \`phone\` VARCHAR(30) DEFAULT NULL,
  \`message\` TEXT DEFAULT NULL,
  \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ${TABLE_OPTS}`
    ]
  },
  {
    id: '003_order_tracking',
    version: '1.0.3',
    description: 'Order updated_at, tracking number and store/date index for the order dashboard',
    steps: [
      { addColumn: { table: 'orders', column: 'updated_at', definition: 'DATETIME NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP' } },
      { addColumn: { table: 'orders', column: 'tracking_number', definition: 'VARCHAR(80) DEFAULT NULL' } },
      { addIndex: { table: 'orders', name: 'idx_orders_store_created', columns: '`store_id`, `created_at`' } }
    ]
  },
  {
    id: '004_razorpay_payments',
    version: '1.0.4',
    description: 'Razorpay order / payment ids on orders for online payment',
    steps: [
      { addColumn: { table: 'orders', column: 'razorpay_order_id', definition: 'VARCHAR(64) DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'razorpay_payment_id', definition: 'VARCHAR(64) DEFAULT NULL' } },
      { addIndex: { table: 'orders', name: 'idx_orders_rzp_order', columns: '`razorpay_order_id`' } }
    ]
  },
  {
    id: '005_product_quantity',
    version: '1.0.5',
    description: 'Stock quantity per product',
    steps: [
      { addColumn: { table: 'products', column: 'quantity', definition: 'INT DEFAULT 100' } }
    ]
  },
  {
    id: '006_commerce',
    version: '1.0.6',
    description: 'Sizes and stock, coupons, shipping rates, GST totals, invoices, Ekart tracking and WhatsApp log',
    steps: [
      { addColumn: { table: 'products', column: 'variants', definition: 'LONGTEXT DEFAULT NULL' } },
      { addColumn: { table: 'products', column: 'net_quantity_value', definition: 'DECIMAL(10,2) DEFAULT NULL' } },
      { addColumn: { table: 'products', column: 'net_quantity_unit', definition: 'VARCHAR(10) DEFAULT NULL' } },
      { addColumn: { table: 'products', column: 'low_stock_threshold', definition: 'INT DEFAULT NULL' } },
      { addColumn: { table: 'products', column: 'show_offer', definition: 'TINYINT(1) DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'subtotal', definition: 'DECIMAL(12,2) DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'discount_amount', definition: 'DECIMAL(12,2) NOT NULL DEFAULT 0' } },
      { addColumn: { table: 'orders', column: 'gst_rate', definition: 'DECIMAL(5,2) NOT NULL DEFAULT 0' } },
      { addColumn: { table: 'orders', column: 'gst_amount', definition: 'DECIMAL(12,2) NOT NULL DEFAULT 0' } },
      { addColumn: { table: 'orders', column: 'shipping_amount', definition: 'DECIMAL(12,2) NOT NULL DEFAULT 0' } },
      { addColumn: { table: 'orders', column: 'shipping_rate_id', definition: 'BIGINT DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'coupon_code', definition: 'VARCHAR(40) DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'stock_deducted', definition: 'TINYINT(1) NOT NULL DEFAULT 0' } },
      { addColumn: { table: 'orders', column: 'paid_at', definition: 'DATETIME DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'courier', definition: 'VARCHAR(40) DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'tracking_url', definition: 'TEXT DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'shipped_at', definition: 'DATETIME DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'delivered_at', definition: 'DATETIME DEFAULT NULL' } },
      { addIndex: { table: 'orders', name: 'idx_orders_tracking', columns: '`store_id`, `tracking_number`' } },
      { addIndex: { table: 'orders', name: 'idx_orders_phone', columns: '`store_id`, `customer_phone`' } },
      `CREATE TABLE IF NOT EXISTS \`product_stock\` (
  \`store_id\` BIGINT NOT NULL,
  \`product_id\` BIGINT NOT NULL,
  \`variant_id\` VARCHAR(40) NOT NULL DEFAULT '',
  \`quantity\` INT NOT NULL DEFAULT 0,
  \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`product_id\`, \`variant_id\`)
) ${TABLE_OPTS}`,
      `CREATE TABLE IF NOT EXISTS \`inventory_movements\` (
  \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
  \`store_id\` BIGINT NOT NULL,
  \`product_id\` BIGINT NOT NULL,
  \`variant_id\` VARCHAR(40) NOT NULL DEFAULT '',
  \`delta\` INT NOT NULL,
  \`quantity_after\` INT NOT NULL,
  \`reason\` VARCHAR(20) NOT NULL,
  \`order_id\` BIGINT DEFAULT NULL,
  \`note\` VARCHAR(200) DEFAULT NULL,
  \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX \`idx_mov_product\` (\`product_id\`, \`created_at\`)
) ${TABLE_OPTS}`,
      `CREATE TABLE IF NOT EXISTS \`coupons\` (
  \`id\` BIGINT PRIMARY KEY,
  \`store_id\` BIGINT NOT NULL,
  \`code\` VARCHAR(40) NOT NULL,
  \`discount_type\` VARCHAR(10) NOT NULL,
  \`discount_value\` DECIMAL(10,2) NOT NULL,
  \`minimum_order\` INT NOT NULL DEFAULT 0,
  \`usage_limit\` INT DEFAULT NULL,
  \`used_count\` INT NOT NULL DEFAULT 0,
  \`starts_at\` DATETIME DEFAULT NULL,
  \`expires_at\` DATETIME DEFAULT NULL,
  \`active\` TINYINT(1) NOT NULL DEFAULT 1,
  UNIQUE KEY \`uq_coupon_code\` (\`store_id\`, \`code\`)
) ${TABLE_OPTS}`,
      `CREATE TABLE IF NOT EXISTS \`shipping_rates\` (
  \`id\` BIGINT PRIMARY KEY,
  \`store_id\` BIGINT NOT NULL,
  \`name\` VARCHAR(120) NOT NULL,
  \`rate\` INT NOT NULL DEFAULT 0,
  \`free_above\` INT DEFAULT NULL,
  \`postal_prefix\` VARCHAR(12) DEFAULT NULL,
  \`estimated_days\` VARCHAR(60) DEFAULT NULL,
  \`courier\` VARCHAR(60) DEFAULT NULL,
  \`active\` TINYINT(1) NOT NULL DEFAULT 1,
  INDEX \`idx_rates_store\` (\`store_id\`)
) ${TABLE_OPTS}`,
      `CREATE TABLE IF NOT EXISTS \`invoices\` (
  \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
  \`store_id\` BIGINT NOT NULL,
  \`order_id\` BIGINT NOT NULL UNIQUE,
  \`invoice_number\` VARCHAR(50) NOT NULL UNIQUE,
  \`issued_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ${TABLE_OPTS}`,
      `CREATE TABLE IF NOT EXISTS \`whatsapp_outbox\` (
  \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
  \`store_id\` BIGINT NOT NULL,
  \`kind\` VARCHAR(30) NOT NULL,
  \`to_phone\` VARCHAR(20) NOT NULL,
  \`message\` TEXT NOT NULL,
  \`provider\` VARCHAR(20) DEFAULT NULL,
  \`status\` VARCHAR(20) NOT NULL DEFAULT 'pending',
  \`error\` TEXT DEFAULT NULL,
  \`order_id\` BIGINT DEFAULT NULL,
  \`product_id\` BIGINT DEFAULT NULL,
  \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  \`sent_at\` DATETIME DEFAULT NULL,
  INDEX \`idx_outbox_store\` (\`store_id\`, \`status\`, \`created_at\`)
) ${TABLE_OPTS}`
      // Older orders keep stock_deducted = 0: they predate stock tracking, so cancelling them puts nothing back.
    ]
  },
  {
    id: '007_store_pages_and_categories_meta',
    version: '1.0.7',
    description: 'Categories image, sort order and active status, and store pages sort order and status (v1.0.7)',
    steps: [
      { addColumn: { table: 'categories', column: 'image_url', definition: 'TEXT DEFAULT NULL' } },
      { addColumn: { table: 'categories', column: 'sort_order', definition: 'INT DEFAULT 0' } },
      { addColumn: { table: 'categories', column: 'active', definition: 'TINYINT(1) DEFAULT 1' } },
      { addColumn: { table: 'store_pages', column: 'sort_order', definition: 'INT DEFAULT 0' } },
      { addColumn: { table: 'store_pages', column: 'status', definition: "VARCHAR(30) DEFAULT 'published'" } }
    ]
  },
  {
    id: '008_product_sku_and_pricing_meta',
    version: '1.0.8',
    description: 'Product SKU, compare price, cost tracking and GST rate (v1.0.8)',
    steps: [
      { addColumn: { table: 'products', column: 'sku', definition: 'VARCHAR(100) DEFAULT NULL' } },
      { addColumn: { table: 'products', column: 'compare_price', definition: 'DECIMAL(12,2) DEFAULT NULL' } },
      { addColumn: { table: 'products', column: 'cost_price', definition: 'DECIMAL(12,2) DEFAULT NULL' } },
      { addColumn: { table: 'products', column: 'gst_rate', definition: "VARCHAR(10) DEFAULT '12'" } }
    ]
  },
  {
    id: '009_order_payment_meta',
    version: '1.0.9',
    description: 'Razorpay signature, payment gateway and invoice audit tracking (v1.0.9)',
    steps: [
      { addColumn: { table: 'orders', column: 'razorpay_signature', definition: 'VARCHAR(255) DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'payment_gateway', definition: "VARCHAR(40) DEFAULT 'razorpay'" } }
    ]
  },
  {
    id: '010_store_branding_and_announcements',
    version: '1.0.10',
    description: 'Store banner, announcement bar and brand tagline settings (v1.0.10)',
    steps: [
      { addColumn: { table: 'stores', column: 'banner_url', definition: 'TEXT DEFAULT NULL' } },
      { addColumn: { table: 'stores', column: 'announcement_enabled', definition: 'TINYINT(1) DEFAULT 0' } }
    ]
  },
  {
    id: '011_packaging_manifests_and_awb',
    version: '1.0.11',
    description: 'Ekart Logistics AWB and packaging manifests table (v1.0.11)',
    steps: [
      { addColumn: { table: 'orders', column: 'awb_number', definition: 'VARCHAR(100) DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'delivery_status', definition: "VARCHAR(50) DEFAULT 'unassigned'" } },
      { addColumn: { table: 'orders', column: 'courier_assigned_at', definition: 'DATETIME DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'label_printed', definition: 'TINYINT(1) DEFAULT 0' } },
      `CREATE TABLE IF NOT EXISTS \`packaging_manifests\` (
        \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
        \`store_id\` BIGINT NOT NULL,
        \`manifest_number\` VARCHAR(50) NOT NULL UNIQUE,
        \`carrier\` VARCHAR(50) DEFAULT 'Ekart Logistics',
        \`total_orders\` INT DEFAULT 0,
        \`order_ids\` TEXT DEFAULT NULL,
        \`status\` VARCHAR(30) DEFAULT 'generated',
        \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX \`idx_manifest_store\` (\`store_id\`)
      ) ${TABLE_OPTS}`
    ]
  },
  {
    id: '012_order_hold_synchronization',
    version: '1.0.12',
    description: 'Order hold status and Ekart courier pause (v1.0.12)',
    steps: [
      { addColumn: { table: 'orders', column: 'on_hold', definition: 'TINYINT(1) DEFAULT 0' } },
      { addColumn: { table: 'orders', column: 'hold_reason', definition: 'VARCHAR(255) DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'hold_at', definition: 'DATETIME DEFAULT NULL' } }
    ]
  },
  {
    id: '013_fiscal_year_statutory_invoices',
    version: '1.0.13',
    description: 'Statutory Indian Fiscal Year sequential invoices SMR/26-27/0001 (v1.0.13)',
    steps: [
      { addColumn: { table: 'invoices', column: 'fy_year', definition: 'VARCHAR(20) DEFAULT NULL' } },
      { addColumn: { table: 'invoices', column: 'invoice_sequence', definition: 'INT DEFAULT NULL' } },
      { addColumn: { table: 'invoices', column: 'place_of_supply', definition: 'VARCHAR(100) DEFAULT NULL' } },
      { addColumn: { table: 'invoices', column: 'hsn_summary_json', definition: 'LONGTEXT DEFAULT NULL' } },
      `CREATE TABLE IF NOT EXISTS \`smeram_invoices\` (
        \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
        \`order_id\` BIGINT NOT NULL UNIQUE,
        \`invoice_number\` VARCHAR(100) NOT NULL UNIQUE,
        \`issued_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ${TABLE_OPTS}`
    ]
  },
  {
    id: '014_coupons_and_cart_promo_control',
    version: '1.0.14',
    description: 'Cart promo code box and discount coupons rules (v1.0.14)',
    steps: [
      { addColumn: { table: 'stores', column: 'cart_promo_enabled', definition: 'TINYINT(1) DEFAULT 0' } },
      `CREATE TABLE IF NOT EXISTS \`coupons\` (
        \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
        \`store_id\` BIGINT NOT NULL,
        \`code\` VARCHAR(50) NOT NULL,
        \`discount_type\` VARCHAR(20) NOT NULL DEFAULT 'percentage',
        \`discount_value\` DECIMAL(10,2) NOT NULL DEFAULT 0.00,
        \`min_order_amount\` DECIMAL(10,2) DEFAULT 0.00,
        \`max_discount\` DECIMAL(10,2) DEFAULT NULL,
        \`active\` TINYINT(1) DEFAULT 1,
        \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX \`idx_coupon_store\` (\`store_id\`)
      ) ${TABLE_OPTS}`
    ]
  },
  {
    id: '015_gst_audit_and_eway_bill',
    version: '1.0.26',
    description: 'Statutory GST Tax Audit & E-Way Bill Advisory (v1.0.26 / v4.10)',
    steps: [
      { addColumn: { table: 'orders', column: 'eway_bill_number', definition: 'VARCHAR(50) DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'eway_bill_required', definition: 'TINYINT(1) DEFAULT 0' } },
      `CREATE TABLE IF NOT EXISTS \`gst_settings\` (
        \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
        \`store_id\` BIGINT NOT NULL UNIQUE,
        \`gstin\` VARCHAR(20) DEFAULT NULL,
        \`legal_name\` VARCHAR(150) DEFAULT NULL,
        \`trade_name\` VARCHAR(150) DEFAULT NULL,
        \`state_code\` VARCHAR(10) DEFAULT '33',
        \`enabled\` TINYINT(1) DEFAULT 1,
        \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ${TABLE_OPTS}`
    ]
  },
  {
    id: '016_return_requests',
    version: '1.0.27',
    description: 'Merchant return requests and manual refund tracking',
    steps: [`CREATE TABLE IF NOT EXISTS \`return_requests\` (
      \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
      \`store_id\` BIGINT NOT NULL,
      \`order_id\` BIGINT NOT NULL,
      \`reason\` VARCHAR(120) NOT NULL,
      \`customer_note\` TEXT DEFAULT NULL,
      \`refund_amount\` DECIMAL(12,2) NOT NULL DEFAULT 0,
      \`status\` VARCHAR(30) NOT NULL DEFAULT 'requested',
      \`rejection_reason\` TEXT DEFAULT NULL,
      \`requested_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      \`received_at\` DATETIME DEFAULT NULL,
      \`refunded_at\` DATETIME DEFAULT NULL,
      UNIQUE KEY \`uq_return_order\` (\`order_id\`),
      INDEX \`idx_return_requests_store_status\` (\`store_id\`,\`status\`,\`requested_at\`)
    ) ${TABLE_OPTS}`]
  },
  {
    id: '017_admin_store_events',
    version: '1.0.28',
    description: 'Auditable platform-admin store status changes',
    steps: [`CREATE TABLE IF NOT EXISTS \`admin_store_events\` (
      \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
      \`store_id\` BIGINT NOT NULL,
      \`actor_id\` BIGINT DEFAULT NULL,
      \`previous_status\` VARCHAR(30) NOT NULL,
      \`new_status\` VARCHAR(30) NOT NULL,
      \`reason\` TEXT NOT NULL,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX \`idx_admin_store_events_store_date\` (\`store_id\`,\`created_at\`)
    ) ${TABLE_OPTS}`]
  },
  {
    id: '018_staff_accounts',
    version: '1.0.29',
    description: 'Store scoped staff sign in, invitation tokens and role permissions',
    steps: [`CREATE TABLE IF NOT EXISTS \`store_staff\` (
      \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
      \`store_id\` BIGINT NOT NULL,
      \`name\` VARCHAR(150) NOT NULL,
      \`email\` VARCHAR(255) NOT NULL,
      \`role\` VARCHAR(40) NOT NULL DEFAULT 'operator',
      \`permissions\` JSON NOT NULL,
      \`active\` TINYINT(1) NOT NULL DEFAULT 1,
      \`password_hash\` VARCHAR(255) DEFAULT NULL,
      \`invite_token_hash\` VARCHAR(64) DEFAULT NULL,
      \`invite_expires_at\` DATETIME DEFAULT NULL,
      \`invited_at\` DATETIME DEFAULT NULL,
      \`last_login\` DATETIME DEFAULT NULL,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY \`uq_store_staff_email\` (\`store_id\`,\`email\`),
      INDEX \`idx_store_staff_invite_hash\` (\`invite_token_hash\`)
    ) ${TABLE_OPTS}`,
      { addColumn: { table: 'store_staff', column: 'password_hash', definition: 'VARCHAR(255) DEFAULT NULL' } },
      { addColumn: { table: 'store_staff', column: 'invite_token_hash', definition: 'VARCHAR(64) DEFAULT NULL' } },
      { addColumn: { table: 'store_staff', column: 'invite_expires_at', definition: 'DATETIME DEFAULT NULL' } },
      { addColumn: { table: 'store_staff', column: 'invited_at', definition: 'DATETIME DEFAULT NULL' } },
      { addColumn: { table: 'store_staff', column: 'last_login', definition: 'DATETIME DEFAULT NULL' } }
    ]
  },
  {
    id: '019_coupon_rules',
    version: '1.0.30',
    description: 'Checkout compatible coupon limits, scheduling, usage counts and unique store codes',
    steps: [
      { addColumn: { table: 'coupons', column: 'minimum_order', definition: 'DECIMAL(10,2) NOT NULL DEFAULT 0.00' } },
      { addColumn: { table: 'coupons', column: 'usage_limit', definition: 'INT DEFAULT NULL' } },
      { addColumn: { table: 'coupons', column: 'used_count', definition: 'INT NOT NULL DEFAULT 0' } },
      { addColumn: { table: 'coupons', column: 'starts_at', definition: 'DATETIME DEFAULT NULL' } },
      { addColumn: { table: 'coupons', column: 'expires_at', definition: 'DATETIME DEFAULT NULL' } },
      'UPDATE `coupons` SET `minimum_order`=`min_order_amount` WHERE `minimum_order`=0 AND `min_order_amount`>0',
      "UPDATE `coupons` SET `discount_type`='percent' WHERE `discount_type`='percentage'",
      'CREATE UNIQUE INDEX `uq_coupons_store_code` ON `coupons` (`store_id`,`code`)'
    ]
  },
  {
    id: '020_support_inbox',
    version: '1.0.31',
    description: 'Persist public contact messages and back-in-stock requests for the merchant inbox',
    steps: [
      `CREATE TABLE IF NOT EXISTS \`contact_messages\` (
        \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
        \`store_id\` BIGINT NOT NULL,
        \`name\` VARCHAR(150) NOT NULL,
        \`email\` VARCHAR(255) DEFAULT NULL,
        \`phone\` VARCHAR(30) DEFAULT NULL,
        \`reason\` VARCHAR(40) NOT NULL DEFAULT 'general',
        \`message\` TEXT NOT NULL,
        \`inbox_status\` VARCHAR(20) NOT NULL DEFAULT 'unread',
        \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX \`idx_contact_messages_store_status_date\` (\`store_id\`,\`inbox_status\`,\`created_at\`)
      ) ${TABLE_OPTS}`,
      `CREATE TABLE IF NOT EXISTS \`notify_requests\` (
        \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
        \`store_id\` BIGINT NOT NULL,
        \`email\` VARCHAR(255) NOT NULL,
        \`product_label\` VARCHAR(100) DEFAULT NULL,
        \`product_id\` BIGINT DEFAULT NULL,
        \`inbox_status\` VARCHAR(20) NOT NULL DEFAULT 'unread',
        \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX \`idx_notify_requests_store_status_date\` (\`store_id\`,\`inbox_status\`,\`created_at\`)
      ) ${TABLE_OPTS}`,
      { addColumn: { table: 'contact_messages', column: 'inbox_status', definition: "VARCHAR(20) NOT NULL DEFAULT 'unread'" } },
      { addColumn: { table: 'notify_requests', column: 'product_id', definition: 'BIGINT DEFAULT NULL' } },
      { addColumn: { table: 'notify_requests', column: 'inbox_status', definition: "VARCHAR(20) NOT NULL DEFAULT 'unread'" } }
    ]
  },
  {
    id: '021_saas_entitlements',
    version: '1.0.32',
    description: 'Store plan, billing state, trial deadline and plan change timestamp',
    steps: [
      { addColumn: { table: 'stores', column: 'plan_code', definition: "VARCHAR(30) NOT NULL DEFAULT 'growth'" } },
      { addColumn: { table: 'stores', column: 'billing_status', definition: "VARCHAR(30) NOT NULL DEFAULT 'active'" } },
      { addColumn: { table: 'stores', column: 'trial_ends_at', definition: 'DATETIME DEFAULT NULL' } },
      { addColumn: { table: 'stores', column: 'billing_period_end', definition: 'DATETIME DEFAULT NULL' } },
      { addColumn: { table: 'stores', column: 'billing_due_at', definition: 'DATETIME DEFAULT NULL' } },
      { addColumn: { table: 'stores', column: 'plan_updated_at', definition: 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP' } }
    ]
  },
  {
    id: '022_staff_audit',
    version: '1.0.33',
    description: 'Audit store staff invitations, access changes, and removals',
    steps: [`CREATE TABLE IF NOT EXISTS \`store_staff_events\` (
      \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
      \`store_id\` BIGINT NOT NULL,
      \`actor_id\` BIGINT DEFAULT NULL,
      \`actor_name\` VARCHAR(150) DEFAULT NULL,
      \`actor_email\` VARCHAR(255) DEFAULT NULL,
      \`staff_id\` BIGINT DEFAULT NULL,
      \`staff_email\` VARCHAR(255) DEFAULT NULL,
      \`action\` VARCHAR(40) NOT NULL,
      \`before_data\` JSON DEFAULT NULL,
      \`after_data\` JSON DEFAULT NULL,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX \`idx_store_staff_events_store_date\` (\`store_id\`,\`created_at\`)
    ) ${TABLE_OPTS}`]
  },
  {
    id: '023_order_attribution',
    version: '1.0.34',
    description: 'Persist first-party checkout campaign and referrer attribution on orders',
    steps: [
      { addColumn: { table: 'orders', column: 'attribution_source', definition: 'VARCHAR(120) DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'attribution_medium', definition: 'VARCHAR(120) DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'attribution_campaign', definition: 'VARCHAR(120) DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'attribution_content', definition: 'VARCHAR(120) DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'attribution_referrer', definition: 'VARCHAR(255) DEFAULT NULL' } },
      { addIndex: { table: 'orders', name: 'idx_orders_store_attribution', columns: '`store_id`,`attribution_source`' } }
    ]
  },
  {
    id: '024_provider_refunds',
    version: '1.0.35',
    description: 'Track idempotent Razorpay refunds and provider settlement state',
    steps: [
      { addColumn: { table: 'return_requests', column: 'provider_refund_id', definition: 'VARCHAR(80) DEFAULT NULL' } },
      { addColumn: { table: 'return_requests', column: 'provider_refund_status', definition: 'VARCHAR(30) DEFAULT NULL' } },
      { addColumn: { table: 'return_requests', column: 'refund_receipt', definition: 'VARCHAR(40) DEFAULT NULL' } },
      { addIndex: { table: 'return_requests', name: 'idx_return_requests_refund_receipt', columns: '`refund_receipt`' } },
      { addIndex: { table: 'return_requests', name: 'idx_return_requests_provider_refund', columns: '`provider_refund_id`' } }
    ]
  },
  {
    id: '025_cod_verification',
    version: '1.0.36',
    description: 'Track merchant confirmation of COD orders before packing',
    steps: [
      { addColumn: { table: 'orders', column: 'cod_verification_status', definition: "VARCHAR(20) NOT NULL DEFAULT 'not_required'" } },
      { addColumn: { table: 'orders', column: 'cod_verified_at', definition: 'DATETIME DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'cod_verification_note', definition: 'VARCHAR(500) DEFAULT NULL' } },
      "UPDATE orders SET cod_verification_status='pending' WHERE payment_method='cod' AND order_status<>'cancelled' AND cod_verification_status='not_required'",
      { addIndex: { table: 'orders', name: 'idx_orders_store_cod_verification', columns: '`store_id`,`cod_verification_status`,`created_at`' } }
    ]
  },
  {
    id: '026_order_events',
    version: '1.0.37',
    description: 'Persist order status, payment, communication, and merchant note timeline events',
    steps: [`CREATE TABLE IF NOT EXISTS \`order_events\` (
      \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
      \`store_id\` BIGINT NOT NULL,
      \`order_id\` BIGINT NOT NULL,
      \`actor_id\` BIGINT DEFAULT NULL,
      \`actor_name\` VARCHAR(150) DEFAULT NULL,
      \`actor_type\` VARCHAR(20) NOT NULL DEFAULT 'system',
      \`event_type\` VARCHAR(50) NOT NULL,
      \`title\` VARCHAR(150) NOT NULL,
      \`detail\` TEXT DEFAULT NULL,
      \`metadata\` JSON DEFAULT NULL,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX \`idx_order_events_store_order_date\` (\`store_id\`,\`order_id\`,\`created_at\`)
    ) ${TABLE_OPTS}`]
  },
  {
    id: '027_order_fulfillment_assignment',
    version: '1.0.38',
    description: 'Assign fulfillment orders to active store staff',
    steps: [
      { addColumn: { table: 'orders', column: 'assigned_staff_id', definition: 'BIGINT DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'assigned_at', definition: 'DATETIME DEFAULT NULL' } },
      { addColumn: { table: 'orders', column: 'assigned_by', definition: 'BIGINT DEFAULT NULL' } },
      { addIndex: { table: 'orders', name: 'idx_orders_store_assigned_status', columns: '`store_id`,`assigned_staff_id`,`order_status`' } }
    ]
  },
  {
    id: '028_partial_fulfillments',
    version: '1.0.39',
    description: 'Track package-level partial shipments and delivery status',
    steps: [`CREATE TABLE IF NOT EXISTS \`order_fulfillments\` (
      \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
      \`store_id\` BIGINT NOT NULL,
      \`order_id\` BIGINT NOT NULL,
      \`package_number\` INT NOT NULL,
      \`courier\` VARCHAR(100) DEFAULT NULL,
      \`tracking_number\` VARCHAR(100) NOT NULL,
      \`tracking_url\` TEXT DEFAULT NULL,
      \`items\` JSON NOT NULL,
      \`status\` VARCHAR(20) NOT NULL DEFAULT 'shipped',
      \`shipped_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`delivered_at\` DATETIME DEFAULT NULL,
      \`created_by\` BIGINT DEFAULT NULL,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY \`uq_order_fulfillment_package\` (\`order_id\`,\`package_number\`),
      UNIQUE KEY \`uq_order_fulfillment_tracking\` (\`store_id\`,\`tracking_number\`),
      INDEX \`idx_order_fulfillments_store_order\` (\`store_id\`,\`order_id\`,\`package_number\`)
    ) ${TABLE_OPTS}`]
  },
  {
    id: '029_fulfillment_exceptions',
    version: '1.0.40',
    description: 'Record delivery exceptions and merchant follow-up actions',
    steps: [`CREATE TABLE IF NOT EXISTS \`fulfillment_exceptions\` (
      \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
      \`store_id\` BIGINT NOT NULL,
      \`order_id\` BIGINT NOT NULL,
      \`fulfillment_id\` BIGINT NOT NULL,
      \`event_type\` VARCHAR(40) NOT NULL,
      \`action\` VARCHAR(40) NOT NULL,
      \`note\` TEXT NOT NULL,
      \`follow_up_at\` DATETIME DEFAULT NULL,
      \`created_by\` BIGINT DEFAULT NULL,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX \`idx_fulfillment_exceptions_package\` (\`store_id\`,\`fulfillment_id\`,\`created_at\`)
    ) ${TABLE_OPTS}`]
  },
  {
    id: '030_actual_shipping_costs',
    version: '1.0.41',
    description: 'Track actual carrier costs by order and fulfillment package',
    steps: [
      'ALTER TABLE `orders` ADD COLUMN `actual_shipping_cost` DECIMAL(12,2) NULL',
      'ALTER TABLE `order_fulfillments` ADD COLUMN `actual_shipping_cost` DECIMAL(12,2) NULL'
    ]
  },
  {
    id: '031_store_fulfillment_sla',
    version: '1.0.42',
    description: 'Configure per-store fulfillment target hours',
    steps: ['ALTER TABLE `stores` ADD COLUMN `fulfillment_sla_hours` SMALLINT NOT NULL DEFAULT 24']
  },
  {
    id: '032_store_fulfillment_warning',
    version: '1.0.43',
    description: 'Configure the warning stage before fulfillment SLA is overdue',
    steps: ['ALTER TABLE `stores` ADD COLUMN `fulfillment_sla_warning_percent` SMALLINT NOT NULL DEFAULT 75']
  },
  {
    id: '033_store_publish_history',
    version: '1.0.44',
    description: 'Keep immutable published storefront snapshots for rollback',
    steps: [
      { addColumn: { table: 'stores', column: 'published_snapshot', definition: 'JSON DEFAULT NULL' } },
      { addColumn: { table: 'stores', column: 'published_at', definition: 'DATETIME DEFAULT NULL' } },
      `CREATE TABLE IF NOT EXISTS \`store_publish_snapshots\` (
      \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
      \`store_id\` BIGINT NOT NULL,
      \`published_snapshot\` JSON NOT NULL,
      \`published_by\` BIGINT DEFAULT NULL,
      \`rollback_of\` BIGINT DEFAULT NULL,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX \`idx_store_publish_snapshots_store_created\` (\`store_id\`,\`created_at\`,\`id\`)
    ) ${TABLE_OPTS}`,
      'INSERT INTO `store_publish_snapshots` (`store_id`,`published_snapshot`,`created_at`) SELECT `id`,`published_snapshot`,COALESCE(`published_at`,CURRENT_TIMESTAMP) FROM `stores` WHERE `published_snapshot` IS NOT NULL'
    ]
  },
  {
    id: '034_product_gtin_barcode',
    version: '1.0.45',
    description: 'Store optional validated product GTIN barcodes',
    steps: [{ addColumn: { table: 'products', column: 'barcode', definition: 'VARCHAR(14) DEFAULT NULL' } }]
  },
  {
    id: '035_coupon_eligibility',
    version: '1.0.46',
    description: 'Scope coupon discounts to selected products or categories',
    steps: [
      { addColumn: { table: 'coupons', column: 'eligible_product_ids', definition: 'JSON DEFAULT NULL' } },
      { addColumn: { table: 'coupons', column: 'eligible_category_ids', definition: 'JSON DEFAULT NULL' } }
    ]
  },
  {
    id: '036_fulfillment_hours',
    version: '1.0.47',
    description: 'Configure store timezone and weekly working hours for fulfillment SLA',
    steps: [
      { addColumn: { table: 'stores', column: 'fulfillment_timezone', definition: "VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata'" } },
      { addColumn: { table: 'stores', column: 'fulfillment_working_hours', definition: 'JSON DEFAULT NULL' } }
    ]
  },
  {
    id: '037_customer_whatsapp_optout',
    version: '1.0.48',
    description: 'Let customers opt out of WhatsApp order updates',
    steps: [`CREATE TABLE IF NOT EXISTS \`customer_contact_preferences\` (
      \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
      \`store_id\` BIGINT NOT NULL,
      \`phone_digits\` VARCHAR(20) NOT NULL,
      \`whatsapp_updates\` TINYINT(1) NOT NULL DEFAULT 1,
      \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY \`uq_customer_contact_pref\` (\`store_id\`,\`phone_digits\`)
    ) ${TABLE_OPTS}`]
  },
  {
    id: '038_fulfillment_holidays',
    version: '1.0.49',
    description: 'Support split fulfillment shifts and store holidays',
    steps: [{ addColumn: { table: 'stores', column: 'fulfillment_holidays', definition: 'JSON DEFAULT NULL' } }]
  },
  {
    id: '039_customer_tags',
    version: '1.0.50',
    description: 'Store merchant-defined customer tags and CRM notes',
    steps: [`CREATE TABLE IF NOT EXISTS \`customer_profiles\` (
      \`store_id\` BIGINT NOT NULL,
      \`customer_key\` VARCHAR(255) NOT NULL,
      \`tags\` JSON DEFAULT NULL,
      \`note\` TEXT,
      \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`store_id\`,\`customer_key\`)
    ) ${TABLE_OPTS}`]
  },
  {
    id: '040_customer_segments',
    version: '1.0.51',
    description: 'Save reusable customer tag segments',
    steps: [`CREATE TABLE IF NOT EXISTS \`customer_segments\` (
      \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
      \`store_id\` BIGINT NOT NULL,
      \`name\` VARCHAR(80) NOT NULL,
      \`tags\` JSON DEFAULT NULL,
      \`match_mode\` VARCHAR(8) NOT NULL DEFAULT 'any',
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY \`uq_customer_segment_name\` (\`store_id\`,\`name\`)
    ) ${TABLE_OPTS}`]
  },
  {
    id: '041_customer_address_book',
    version: '1.0.52',
    description: 'Save merchant-managed customer addresses',
    steps: ['ALTER TABLE `customer_profiles` ADD COLUMN `address_book` JSON NULL']
  },
  {
    id: '042_whatsapp_campaign_drafts',
    version: '1.0.53',
    description: 'Save WhatsApp campaign drafts for customer segments',
    steps: [`CREATE TABLE IF NOT EXISTS \`whatsapp_campaign_drafts\` (
      \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
      \`store_id\` BIGINT NOT NULL,
      \`segment_id\` BIGINT NOT NULL,
      \`name\` VARCHAR(100) NOT NULL,
      \`message\` TEXT NOT NULL,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX \`idx_wa_campaign_store\` (\`store_id\`,\`updated_at\`)
    ) ${TABLE_OPTS}`]
  }
  ,{
    id: '043_carrier_webhook_events',
    description: 'Idempotent carrier status, NDR, RTO and cost event imports',
    steps: [`CREATE TABLE IF NOT EXISTS \`carrier_webhook_events\` (
      \`id\` BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      \`store_id\` INT NOT NULL,
      \`event_id\` VARCHAR(160) NOT NULL,
      \`awb\` VARCHAR(64) NOT NULL,
      \`event_type\` VARCHAR(32) NOT NULL,
      \`payload\` JSON NOT NULL,
      \`received_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY \`uq_carrier_webhook_event\` (\`store_id\`,\`event_id\`),
      INDEX \`idx_carrier_webhook_awb\` (\`store_id\`,\`awb\`,\`received_at\`)
    ) ${TABLE_OPTS}`,
    { addColumn: { table: 'stores', column: 'shipping_webhook_secret', definition: 'TEXT NULL' } },
    { addColumn: { table: 'order_fulfillments', column: 'actual_shipping_cost_source', definition: 'VARCHAR(16) NULL' } },
    { addColumn: { table: 'orders', column: 'actual_shipping_cost_source', definition: 'VARCHAR(16) NULL' } }]
  },
  {
    id: '044_catalog_accessibility_publish_approvals',
    description: 'Independent staff publish approvals and structured catalog accessibility attributes',
    steps: [`CREATE TABLE IF NOT EXISTS \`store_publish_requests\` (
      \`id\` BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      \`store_id\` INT NOT NULL,
      \`requested_by\` BIGINT NOT NULL,
      \`status\` VARCHAR(16) NOT NULL DEFAULT 'pending',
      \`snapshot\` JSON NOT NULL,
      \`reviewed_by\` BIGINT NULL,
      \`reviewed_at\` DATETIME NULL,
      \`review_note\` TEXT NULL,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX \`idx_store_publish_requests_pending\` (\`store_id\`,\`status\`,\`created_at\`)
    ) ${TABLE_OPTS}`,
    { addColumn: { table: 'categories', column: 'attribute_schema', definition: "JSON NOT NULL DEFAULT ('[]')" } },
    { addColumn: { table: 'products', column: 'attributes', definition: "JSON NOT NULL DEFAULT ('{}')" } },
    { addColumn: { table: 'products', column: 'image_alt', definition: "JSON NOT NULL DEFAULT ('[]')" } }]
  },
  {
    id: '045_whatsapp_campaign_delivery_reporting',
    description: 'Explicit WhatsApp marketing consent and campaign recipient delivery reporting',
    steps: [`CREATE TABLE IF NOT EXISTS \`whatsapp_campaign_deliveries\` (
      \`id\` BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      \`store_id\` INT NOT NULL,
      \`campaign_id\` BIGINT NOT NULL,
      \`customer_key\` VARCHAR(300) NOT NULL,
      \`phone_digits\` VARCHAR(20) NULL,
      \`consent_status\` VARCHAR(24) NOT NULL,
      \`status\` VARCHAR(20) NOT NULL,
      \`outbox_id\` BIGINT NULL,
      \`error\` TEXT NULL,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY \`uq_wa_campaign_customer\` (\`campaign_id\`,\`customer_key\`),
      INDEX \`idx_wa_campaign_report\` (\`store_id\`,\`campaign_id\`,\`status\`)
    ) ${TABLE_OPTS}`,
    { addColumn: { table: 'whatsapp_campaign_drafts', column: 'status', definition: "VARCHAR(20) NOT NULL DEFAULT 'draft'" } },
    { addColumn: { table: 'whatsapp_campaign_drafts', column: 'started_at', definition: 'DATETIME NULL' } },
    { addColumn: { table: 'whatsapp_campaign_drafts', column: 'completed_at', definition: 'DATETIME NULL' } },
    { addColumn: { table: 'customer_contact_preferences', column: 'whatsapp_marketing', definition: 'TINYINT(1) NOT NULL DEFAULT 0' } }]
  },
  {
    id: '046_support_cases_and_whatsapp_replies',
    version: '1.0.46',
    description: 'Platform support case management and inbound WhatsApp reply inbox',
    steps: [`CREATE TABLE IF NOT EXISTS \`support_cases\` (
      \`id\` BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, \`store_id\` BIGINT NULL,
      \`created_by\` BIGINT NULL, \`subject\` VARCHAR(200) NOT NULL, \`description\` TEXT NOT NULL,
      \`priority\` VARCHAR(16) NOT NULL DEFAULT 'normal', \`status\` VARCHAR(20) NOT NULL DEFAULT 'open',
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX \`idx_support_cases_platform\` (\`status\`,\`priority\`,\`updated_at\`)
    ) ${TABLE_OPTS}`,
    `CREATE TABLE IF NOT EXISTS \`support_case_messages\` (
      \`id\` BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, \`case_id\` BIGINT NOT NULL,
      \`actor_role\` VARCHAR(20) NOT NULL, \`actor_id\` BIGINT NULL, \`message\` TEXT NOT NULL,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX \`idx_support_case_messages\` (\`case_id\`,\`created_at\`)
    ) ${TABLE_OPTS}`,
    `CREATE TABLE IF NOT EXISTS \`whatsapp_inbound_messages\` (
      \`id\` BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, \`store_id\` BIGINT NOT NULL,
      \`provider_message_id\` VARCHAR(200) NOT NULL, \`from_phone\` VARCHAR(30) NOT NULL, \`message\` TEXT NOT NULL,
      \`received_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, \`inbox_status\` VARCHAR(20) NOT NULL DEFAULT 'unread',
      UNIQUE KEY \`uq_wa_inbound_message\` (\`provider_message_id\`), INDEX \`idx_wa_inbound_store_date\` (\`store_id\`,\`inbox_status\`,\`received_at\`)
    ) ${TABLE_OPTS}`]
  },
  {
    id: '047_saas_subscription_invoices',
    version: '1.0.47',
    description: 'Merchant SaaS plan payment links, invoice ledger and recovery state',
    steps: [`CREATE TABLE IF NOT EXISTS \`saas_invoices\` (
      \`id\` BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, \`store_id\` BIGINT NOT NULL,
      \`plan_code\` VARCHAR(30) NOT NULL, \`amount\` DECIMAL(10,2) NOT NULL, \`currency\` VARCHAR(3) NOT NULL DEFAULT 'INR',
      \`status\` VARCHAR(20) NOT NULL DEFAULT 'pending', \`period_key\` VARCHAR(80) NOT NULL,
      \`payment_link_id\` VARCHAR(100) NULL, \`payment_url\` TEXT NULL, \`payment_id\` VARCHAR(100) NULL,
      \`due_at\` DATETIME NOT NULL, \`paid_at\` DATETIME NULL, \`recovery_attempts\` INT NOT NULL DEFAULT 0,
      \`last_recovery_at\` DATETIME NULL, \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY \`uq_saas_invoice_period\` (\`store_id\`,\`period_key\`), INDEX \`idx_saas_invoice_recovery\` (\`status\`,\`due_at\`,\`last_recovery_at\`)
    ) ${TABLE_OPTS}`]
  }
];

const SCHEMA_TABLE_SQL = `CREATE TABLE IF NOT EXISTS \`schema_migrations\` (
  \`id\` VARCHAR(100) NOT NULL PRIMARY KEY,
  \`description\` VARCHAR(255) DEFAULT NULL,
  \`applied_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ${TABLE_OPTS}`;

const sqlString = val => val == null ? 'NULL'
  : "'" + String(val).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r') + "'";
const ident = name => {
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error('Invalid SQL identifier: ' + name);
  return '`' + name + '`';
};

// Normalise a step to { sql, check } where check (optional) says what must NOT exist yet.
function compileStep(step) {
  if (typeof step === 'string') return { sql: step };
  if (step.addColumn) {
    const { table, column, definition } = step.addColumn;
    return { sql: `ALTER TABLE ${ident(table)} ADD COLUMN ${ident(column)} ${definition}`, check: { kind: 'column', table, name: column } };
  }
  if (step.addIndex) {
    const { table, name, columns } = step.addIndex;
    return { sql: `ALTER TABLE ${ident(table)} ADD INDEX ${ident(name)} (${columns})`, check: { kind: 'index', table, name } };
  }
  throw new Error('Unknown migration step: ' + JSON.stringify(step));
}

function checkCondition(check) {
  if (!check) return '';
  const source = check.kind === 'column'
    ? `information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${sqlString(check.table)} AND COLUMN_NAME = ${sqlString(check.name)}`
    : `information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${sqlString(check.table)} AND INDEX_NAME = ${sqlString(check.name)}`;
  return ` AND (SELECT COUNT(*) FROM ${source}) = 0`;
}

// Plain SQL (phpMyAdmin / mysql CLI) that skips anything already applied, so the file is safe to import twice.
function guardedSql(migrations) {
  let sql = `-- Migration ledger\n${SCHEMA_TABLE_SQL};\n`;
  for (const m of migrations) {
    sql += `\n-- ── ${m.id}: ${m.description}\nSET @zkc_pending = (SELECT COUNT(*) = 0 FROM \`schema_migrations\` WHERE \`id\` = ${sqlString(m.id)});\n`;
    for (const step of m.steps.map(compileStep)) {
      sql += `SET @zkc_sql = IF(@zkc_pending${checkCondition(step.check)}, ${sqlString(step.sql)}, 'DO 0');\nPREPARE zkc_stmt FROM @zkc_sql; EXECUTE zkc_stmt; DEALLOCATE PREPARE zkc_stmt;\n`;
    }
    sql += `INSERT IGNORE INTO \`schema_migrations\` (\`id\`, \`description\`) VALUES (${sqlString(m.id)}, ${sqlString(m.description)});\n`;
  }
  return sql;
}

const latestId = () => MIGRATIONS[MIGRATIONS.length - 1].id;
const latestVersion = () => MIGRATIONS[MIGRATIONS.length - 1].version || '1.0.9';

// Migrations newer than `fromId` (all of them when fromId is empty or unknown).
function migrationsAfter(fromId) {
  const idx = MIGRATIONS.findIndex(m => m.id === fromId);
  return idx < 0 ? MIGRATIONS.slice() : MIGRATIONS.slice(idx + 1);
}

module.exports = { MIGRATIONS, SCHEMA_TABLE_SQL, compileStep, guardedSql, migrationsAfter, latestId, latestVersion, sqlString };
