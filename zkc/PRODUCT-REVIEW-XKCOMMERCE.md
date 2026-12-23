# XKCommerce product review

**Prepared:** 21 December 2026
**Scope:** ZKCommerce v4.1 source, merchant and super-admin portals, storefront templates, and competitive expectations for India-first commerce.

## Executive assessment

ZKCommerce has a credible foundation for a hosted, single-merchant storefront SaaS: authentication, store setup, catalog, orders, a storefront renderer, draft/publish concepts, payment integration, and an in-browser store builder are present. The current product is not yet at parity with a mature commerce SaaS. The largest risk is the gap between visible navigation/pages and operationally complete workflows: the roadmap explicitly calls customers, invoices/GST PDF, staff, marketing, affiliates, recurring orders, flash sales, blog, shipping, loyalty, coupons, reviews, Meta, upload, and notifications stub routes; it also describes the Store Builder as a prototype not yet wired to the API. Verify each area against current code before describing it as launch-ready.

The best near-term positioning is **simple branded storefronts and operations for Indian SMBs**, not a marketplace competitor to Amazon, Flipkart, or Meesho. Those marketplaces own demand and logistics. XKCommerce should help merchants build a brand, own customer relationships, and sell across channels, while borrowing marketplace-grade seller operations and action-oriented admin UX.

## Competitive frame

| Product | What sets the expectation | Product implication for XKCommerce |
|---|---|---|
| Amazon Seller Central | Workspaces organized around seller tasks, a persistent action center, dashboard KPIs, catalog/inventory/order operations, fulfillment, advertising, reporting, and support case tracking. | Give merchants one prioritized action queue (orders to fulfill, low stock, failed payments, setup blockers), not a flat collection of pages. Defer marketplace-scale ads and fulfillment until core operations work. |
| Flipkart Seller Hub | Sellers expect catalog/listing workflows, order and dispatch management, payments/reconciliation, returns, promotions, and support. | Complete order-to-dispatch-to-return and settlement visibility before adding more top-level feature links. The current source review needs direct workflow validation against Flipkart's current seller documentation before making detailed parity claims. |
| Meesho Supplier Panel | Low-friction onboarding and catalog upload, order processing, shipping/returns, payments, sales/inventory visibility, and seller support; its ecosystem increasingly includes creator/content and ads. | Optimize for low-tech merchants: guided bulk catalog import, clear shipping/return cost visibility, COD controls, and mobile-first action flows. Add creator/ads only after attribution and payout data are reliable. |
| Shopify | Theme catalog and visual editor, flexible pages/navigation, app ecosystem, checkout, multi-channel selling, POS, shipping, analytics, and automations. | Prioritize reliable theme customization, preview/publish, integrations, and extensibility. A template list alone is not a theme ecosystem; merchants need polished layouts, reusable sections, and safe customization. |

Sources: [Amazon India Seller Central redesigned experience](https://sellercentral.amazon.in/help/hub/reference/external/G78FETD7HXHVNCKG), [Amazon India seller tools](https://sell.amazon.in/grow-your-business/tools), [Amazon seller guide](https://sell.amazon.in/ss/beginners-guide), [Shopify online store](https://help.shopify.com/en/manual/online-store), [Shopify key features](https://help.shopify.com/en/manual/intro-to-shopify/overview), [Shopify design and themes](https://www.shopify.com/website/design), [Meesho annual report 2025–26](https://nsearchives.nseindia.in/annual_reports/AR_31078_MEESHO_2025_2026_A_8578643_02092026133711.pdf).

## Gap inventory

Status terms here reflect source/roadmap evidence, not an end-to-end QA certification: **Missing/stub** means the roadmap calls it a stub or TODO; **Partial** means UI or foundation exists but the full product loop is absent or unverified; **Present** means a concrete implementation is visible in source.

| Area | Status | Evidence and product gap | Priority |
|---|---|---|---|
| Store builder and publish | Partial | Builder drafts save independently from the published storefront; preview uses the server renderer. The frontend publish flow opens the current preview and requires an explicit review acknowledgment; publish API routes reject requests without it. Publishing records immutable, store-scoped versions; the Versions panel compares store/theme settings and product/page/category additions, removals, and changes before restoring a prior published snapshot while retaining the working draft. Authenticated product/theme media upload is available. Independent staff approval workflows remain open. | P0 |
| Catalog and bulk operations | Partial | Product/category CRUD, size/price/stock variants, validated CSV import/export, and bulk category/status updates for up to 250 selected products are present. Merchants can apply a validated percentage price change from -90% to +500% to product and variant prices, or a whole-unit stock delta to each selected product/variant stock row, in one transaction with per-row inventory ledger entries. Product and variant SKUs are checked against each other across the store during create/edit/import. Optional GTIN-8/12/13/14 product barcodes validate check digits and uniqueness through both product editors and CSV import/export. The catalog page audits up to 10,000 listings for missing or empty images, detailed description, category, SKU, invalid selling/compare-at price, invalid variant option/price, and negative stock, and reports duplicate SKU/barcode groups. Listing media accessibility and category-specific attributes remain. | P0 |
| Order lifecycle | Partial | Order list/status and checkout exist. This branch supports pre-dispatch cancellation with idempotent refund work, merchant COD confirmation gates, A4 itemized packing slips, and package-level partial fulfillment. Merchants can assign line quantities to separate courier packages, track each package independently, and mark individual packages delivered; order status advances only when all quantities are shipped or delivered. Direct full-order shipment updates are blocked after package fulfillment begins. Permanent deletion rejects captured/refunded, COD, shipped, delivered, and returned orders. The store-scoped activity timeline records placement, payment, status, COD verification, cancellation, refund, package dispatch/delivery, internal notes, and merchant-logged contact outcomes. Merchants can assign fulfillment ownership to active staff with order and shipping permissions. | P0 |
| Payments and settlements | Partial | Razorpay order/verify/webhook code now includes merchant-initiated full refunds, idempotent retries, settlement/failure webhook tracking, and reconciliation. Merchant checkout now exposes a secret-free config readiness check and a read-only credential check. Live account KYC, payout/settlement dates, contracted fees, disputes, and an end-to-end real payment remain unverified. | P0 |
| Shipping and returns | Partial | Shipping has Ekart/manual AWB, labels, and tracking paths. Package-level fulfillment supports split tracking and delivery; merchants can record delivery failure, unreachable customer, address issue, or refusal against a package, assign contact/retry/address-correction/RTO follow-up, and set a follow-up time. Actual carrier cost can be entered per package or legacy shipment, with selected-period shipping charged, recorded cost, contribution, and cost-coverage metrics in analytics. Carrier booking, live NDR/RTO status synchronization, and automated carrier cost imports remain. This branch also adds store-scoped customer return requests, merchant approval/rejection and restocking, manual bank-refund recording, and idempotent full Razorpay refunds with webhook settlement/failure tracking and reconciliation. | P0 |
| Customer management | Partial | Merchant CRM search, pagination, order history, and CSV export are connected. Customers can verify with an order number and checkout phone to opt out of future WhatsApp order updates from that store; confirmation and shipment messages respect the saved opt-out. Merchants can tag customers, save reusable any-tag audiences, filter the CRM server-side, export the selected segment with tags, and maintain support notes plus up to five saved customer addresses. WhatsApp campaign copy can be drafted against a saved audience; consent-aware delivery and delivery reporting remain open. | P1 |
| Discounts and promotions | Partial | Store scoped coupons support percentage/fixed values, minimum and maximum discount, schedules, usage caps, checkout validation, and enable/pause/edit/delete. Merchants can restrict coupons to selected products or categories; discount value is calculated only over eligible cart items, and final checkout rechecks against the published catalog. Coupon management reports qualifying paid/COD orders and associated gross discount value, excluding canceled, returned, and failed orders. Scheduled flash sales show the highest active product discount in storefront cards and product pricing, and checkout recalculates the sale price from the active server-side schedule. Coupon stacking and product-cost margin reporting remain open. | P1 |
| Analytics | Partial | Dashboard and daily revenue CSV now use paid Razorpay and confirmed COD orders, include GST/shipping in gross collected, and exclude pending/canceled/returned orders. Top product units and collected value are order-backed. Checkout now persists UTM source, medium, campaign, content, and external referring hostname; analytics shows source/campaign order share and collected revenue with CSV export. Older orders without captured attribution stay marked not recorded rather than being counted as direct. The analytics customer card now reports new customers, returning customers, and repeat-buyer share for the selected 7-day, 30-day, 90-day, or calendar-month period using qualifying orders. Revenue, orders, customers, and average order value compare against the immediately preceding equal-length period. The returns portal reconciles captured/COD totals with completed refunds and exposes pending refund activity, with CSV export. | P1 |
| Merchant action center | Partial | Dashboard queue prioritizes draft-store publishing, failed payments, COD confirmation, paid/COD fulfillment, low stock, held orders, and unread requests, with role-filtered actions. Merchants can set a per-store target of 1 to 168 working hours, warning stage of 25% to 90%, IANA timezone, working days, up to two daily intervals, and up to 100 holiday dates. At-risk and overdue actions each list up to 10 oldest orders with time left/overdue, schedule-adjusted due time, status, and assigned owner, linking directly to each order. Seasonal exceptions and public holiday calendars remain open. | P1 |
| Support and notifications | Partial | Contact and back-in-stock requests are persisted in the store inbox with search, unread counts, and triage states; WhatsApp delivery has a provider-backed outbox. Customer replies, email/SMS delivery, automated retries, and platform-wide support cases remain open. | P1 |
| Staff and permissions | Partial | Store scoped invitations, staff sign in, and API enforced manager/operator/support roles are available. Deactivation and removal revoke access on the next request. Store owners can review a store-scoped history of invitations, role/permission changes, activation, and removals, with before/after details and actor identity. | P1 |
| Super-admin controls | Partial | This branch adds store/merchant search, suspension/reactivation, and a reasoned status-event audit trail visible from the admin dashboard. A platform-wide operations queue now counts draft and suspended stores, overdue billing, empty catalogs, and failed payments; admins can open recent failed-payment details with store, merchant, amount, time, and provider reason. Platform health signals, support history, and incident management remain open. | P1 |
| Billing and SaaS plans | Partial | Super-admin can assign Starter/Growth/Enterprise, set billing status, and extend trials. Product and staff quotas are enforced; expired trials and canceled/overdue plans receive Starter limits, with a seven-day past-due grace period. Subscription payments, invoices, automated recovery, and merchant self-service plan changes remain open. | P1 |
| Store templates | Partial | All eight catalog entries open previews using the production renderer. The first general-purpose concepts now have distinct storefront treatments: Studio uses a light clean hero, Atelier uses a warm editorial hero, Market uses a compact catalog-led hero, and Playful uses a brighter rounded-brand hero. Hero text now chooses a readable default for light and dark backgrounds while preserving merchant-provided hero imagery and color settings. Sample imagery and merchant testing remain open. | P1 |
| SEO, performance, accessibility | Partial | Live storefront pages emit page-specific title and description metadata, Open Graph/Twitter title and description, canonical URL, and Open Graph URL. Product detail pages also include Product/Offer JSON-LD with price, availability, store brand, and available SKU/GTIN/image fields. Public sitemap and robots.txt endpoints advertise published store, product, collection, and content URLs while excluding unlisted products and unpublished pages. Below-fold product, gallery, and content images use lazy loading and async decoding; store navigation and add-to-cart controls have accessible labels and keyboard focus has a visible outline. Validate metadata content and length, mobile Core Web Vitals, contrast, and screen-reader behavior. | P1 |
| Marketplace/channel integrations | Partial | Meta setup/shop screens exist, but roadmap calls Meta APIs unfinished. No demonstrated Amazon/Flipkart/Meesho sync. Keep marketplace connectors as a later, scoped channel-management capability. | P2 |
| POS, subscriptions, B2B | Missing / roadmap | Roadmap puts POS and broader B2B/international features in later versions; recurring/subscriptions are listed among stubs. | P2 |

## UI/UX review and design direction

### Merchant portal

- Collapse the long menu into task-based workspaces: **Home, Orders, Products, Customers, Marketing, Store, Finance, Settings**. Keep an always-visible action queue with counts and next steps.
- Make dashboard KPIs explainable and actionable: net sales, orders, conversion, average order value, refunds, and fulfillment SLA, with date range, comparison, source, and drill-down.
- Use consistent list patterns: search, filters, saved views, bulk actions, column controls, pagination, empty/loading/error states, and export. Status labels must map to the same lifecycle across list, detail, and notifications.
- Replace setup checklists that merely point to pages with guided tasks and completion checks: add products, configure payment, set shipping, preview mobile, connect domain, publish, place a test order.
- Clarify builder mental model with persistent **Draft / Preview / Publish** state, undo/redo, responsive preview, section ordering, autosave indicator, and recovery after navigation. Do not silently make draft edits live.
- Provide inline help and field examples for Indian workflows (GSTIN, HSN, invoice numbering, COD, pincode serviceability, return policy, shipping weight/dimensions).

### Super-admin portal

- Treat operations as a queue: pending merchant verification, stores blocked from publishing, webhook/payment failures, high-risk activity, support tickets, and platform incidents.
- Add merchant/store search, filters, plan/payment state, onboarding progress, last activity, order volume, integration health, and support history.
- Require a reason for suspension or manual status changes; log actor, timestamp, before/after values, and merchant notification.
- Separate platform-wide settings from per-merchant overrides. Show the effect and scope of an override before applying it.
- Add plan configuration and usage visibility only when backed by server-side entitlements and billing events.

### Storefront template catalog to build

Each should be a real demo with desktop/mobile screenshots, editable sections, and sample product data, not just a color preset.

1. **D2C beauty and skincare:** editorial hero, ingredients, routine bundles, reviews, replenishment.
2. **Fashion and accessories:** image-first collection, size/color variants, size guide, filters, returns prominence.
3. **Grocery and food:** dense categories, pack sizes, delivery area/pincode, freshness and allergen details.
4. **Home and lifestyle:** room/lifestyle photography, dimensions/materials, bundles, delivery expectations.
5. **Electronics:** comparison/spec tables, warranty, compatibility, accessories, trust and service info.
6. **Handmade/local brand:** maker story, craft provenance, small catalog, gifting and personalization.
7. **Wholesale/B2B:** MOQ, tiered pricing, inquiry/reorder, GST/business account capture.
8. **Digital products/services:** delivery/access model, booking or download, policy and payment states.

All templates need accessible contrast, mobile-first product cards, fast image loading, predictable cart/checkout, policy/footer slots, SEO defaults, and configurable navigation. For Indian shoppers, design for UPI/card/net banking/COD choice (based on merchant configuration), pincode serviceability, transparent delivery/return terms, GST-inclusive price clarity, and WhatsApp support with consent.

## Recommended sequence

### P0 — Make one store truly sellable

1. Complete builder save, preview, publish, rollback, and media upload.
2. Complete product variants and bulk import/export with validation.
3. Complete payment status, cancellation, refunds, and reconciliation visibility. Merchant returns can issue full refunds to captured Razorpay payments; safe retries reuse a stable idempotency key, and signed `refund.processed` / `refund.failed` webhooks update the merchant return and order payment state.
4. Complete ship/dispatch/tracking/return/refund loops with one courier integration and explicit manual fallback.
5. Run a full merchant journey from signup through a real test order and post-order support; block launch on unresolved security or payment findings.

### P1 — Make the product manageable and supportable

1. Customer records, coupons, staff roles, notifications, and support tickets.
2. Super-admin operations queue.
3. Replace generic presets with the first four differentiated templates and real previews.
4. Add analytics definitions, exports, and source attribution; implement subscription entitlements and billing recovery if SaaS plans are sold.

### P2 — Grow distribution

Add marketplace/social channel sync, marketing automation, loyalty, affiliates, POS, subscriptions, and B2B after core order and settlement data is dependable.

## Definition of done for a launch-ready workflow

- Merchant can complete the flow without hand-editing HTML or database rows.
- API, persistence, permission checks, error handling, auditability, and user feedback all work together.
- Empty, loading, validation, network failure, and success states are designed for desktop and mobile.
- A real operator can answer “what happened, what is next, and who owns it?” from the relevant detail screen.
- Metrics reconcile with orders, refunds, discounts, shipping, and tax; external integrations expose retries and failure reasons.

## Repository evidence used

- `README.md`: `zkc/` is the source of truth; `zkc-build/` is generated.
- `ROADMAP.md`: v4.1 implementation status and stub/next work.
- `zkc/api/store-templates.js`: current template catalog, descriptions, and demo snapshots.
- `zkc/api/routes/adminRoutes.js`: admin store list, status changes, and preview endpoints.
- `zkc/admin/dashboard.html`: current admin store list and preview UI.
- `zkc/store-builder/setup.html` and `zkc/store-builder/index.html`: template setup and builder implementation.

This is a source review, not a runtime acceptance test. Existing gap-analysis pages include dated and internally inconsistent completion claims; treat route/page counts and percentage-complete claims there as unverified until regenerated from live checks.
