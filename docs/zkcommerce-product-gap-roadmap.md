# ZKCommerce Product Review and Release Roadmap

## P0-R2 implementation update

The publish portal now runs a non-secret readiness report for catalog, MySQL configuration, domain, policy pages, shipping, online payment, and target-database verification status. The release endpoint rejects unsupported technology/provider and incomplete MySQL configuration, creates the PHP package before changing the published snapshot, and compares the captured draft against the current draft before activation. For FTP activation, it holds the release lock while uploading and commits the snapshot only after upload succeeds. FTP uploads create a protected per-release backup, automatically restore files after a failed upload, and expose a restore action in Store Builder. Staff cannot bypass independent owner approval through the portal endpoint. The Store Builder portal presents GoDaddy/cPanel/Plesk and MySQL as the supported target, with unsupported GitHub Pages and PostgreSQL choices hidden.

The PHP packages now generate `setup.php` from the current migration registry, with `/setup` rewrite aliases for Apache and IIS. The Smeram full GoDaddy bundle includes its client-specific merchant portal and Store Builder, shared production API configuration, and the current migration setup page. New Smeram full releases also include the client-specific portal and setup page; backend-only releases include the same portal plus the latest database migration package. Target database reachability still needs to be confirmed with `test-db.php` after upload.

## P0-R1 implementation update

The setup page now creates a private draft from the selected category and template, persists onboarding progress in the store's draft theme configuration, supports brand logo upload and tagline, offers an optional first product, records checkout/shipping/tax/policy review choices, and shows an authenticated draft preview with a launch checklist. It resumes incomplete onboarding for the merchant's existing store. Provider credentials and legal settings remain explicit follow-up tasks in the merchant portal; the wizard does not claim to configure them.

## Product goal

ZKCommerce has two connected products:

1. The ZKCommerce marketing site and SaaS super-admin portal.
2. A self-serve merchant journey: register, create a store, choose and customize a theme, preview a draft, then publish a customer-ready PHP + MySQL site package.

Smeram is an existing live client. New-client onboarding and publishing must be generic and tenant-scoped; the Smeram deployment must remain independent.

## What already works

- Registration creates a merchant account and defers store creation until template selection (`zkc/api/routes/auth.js`).
- The setup endpoint creates an owned draft store, assigns a unique slug, applies a selected template and creates starter pages (`zkc/api/routes/stores.js`).
- Store Builder can save draft theme configuration and render an authenticated preview from that draft (`GET /stores/:id/preview`).
- Publishing can create a store snapshot and the deployment exporter can produce PHP + MySQL frontend/backend packages, SQL seed data and a ZIP (`zkc/api/services/deployment-exporter.js`).
- Existing publish controls include review acknowledgement, version history and staff publish approval.

### P0-R0 implementation update

The current working tree now makes the root GoDaddy entry point explicitly load the preview environment, gives the direct `zkc/` app explicit production/preview starts, aligns both manifests to health commands that read the selected environment, checks either supported DB dialect, and generates a random JWT value in the Publish environment preview. The direct `zkc` manifest also now declares `mysql2`, which the API database adapter already requires.

## Gaps found

### P0 — Runtime and launch health

- There are two Node app manifests with different launch behavior. The repository root `package.json` starts the wrapper in `preview`; `zkc/package.json` starts the v4.4 API in `production`. GoDaddy logs previously identified the root v4.1 package, while the main app code and package scripts are under `zkc/`. This needs one documented and verified deployment entry point so a redeploy cannot select the wrong app or environment.
- `zkc/package.json` exposes only `health:dev` and hard-codes `http://localhost:3000/health`. There is no first-class live URL check for GoDaddy or another hosted Node service.
- The legacy health checker loads a separate `deployment/environments/.env.*` convention, assumes PostgreSQL, and probes localhost. It does not match the current `zkc/.env.preview` setup or a MySQL deployment.
- Store Builder’s generated environment preview currently constructs a predictable JWT secret from store slug and ID. Production secrets must be generated securely and must not be predictable.

### P0 — Store creation and first-run onboarding

- Registration requires a store name, then sends the merchant to `store-builder/setup.html`. That page is labeled “Step 1 of 3” but only gathers the name and a template choice before creating the store and opening the builder.
- The first-run journey does not guide a merchant through industry/category, logo and brand assets, first products/variants, domain, payments, shipping, tax, policies or a launch checklist. These are available in separate tools or later screens, so a new merchant can reach publishing with major setup incomplete.
- There is no clear saved-progress/resume path for a multi-step setup or an onboarding completion state for the merchant and super-admin.

### P0 — Generic, safe publishing

- The portal is labeled “PHP + MySQL only” and separates frontend and backend/API builds. That matches the current GoDaddy target, but the provider card also offers GitHub Pages while `PROVIDER_TECH` maps both GoDaddy and GitHub to PHP. The UI promise and package type do not agree.
- The portal offers `phpdev` and `prod` tabs, while preview and stage environments exist elsewhere. Environment naming and the user’s live GoDaddy preview setup are not consistently represented.
- Frontend deployment and backend/API deployment are separate actions. A merchant must understand which package to build, download, upload and update; the UI does not provide a single preflight/readiness report for the complete release.
- `/stores/:id/publish-portal` commits the published snapshot before package generation completes. If package generation fails after the commit, the store snapshot may be published without the requested release artifact.
- Production readiness checks need to block or clearly warn on missing database host/credentials, untested database connection, missing payment configuration, invalid domain/URLs, or a missing migration/seed step. Current defaults such as `localhost` and `root` are development-shaped.
- FTP deploy overwrites matching remote files after confirmation, but the publish flow does not establish a backup/rollback point or clearly separate artifact creation from activation.
- Build the store, generated PHP/MySQL package and database schema from one immutable release record, then show the exact files, version and post-deploy health check.

### P1 — Premium theme catalog and storefront quality

- The current catalog has ten entries, including two named for specific brands/designs and several general style presets (`zkc/api/store-templates.js`). It is a useful starter set, but it is not yet an industry-led premium theme catalog for fashion, beauty, grocery, electronics, home, jewelry, food and other store types.
- Template selection uses a miniature generic mock for some entries and an iframe preview for others. The first impression should show realistic mobile and desktop storefronts with representative category, product, cart and product-detail states.
- A paid/premium theme marketplace needs theme metadata, responsive screenshots, feature lists, install/preview states, versioning and licensing/plan entitlements. None is clearly represented in the current onboarding catalog.
- Validate templates for mobile layout, keyboard operation, contrast, image accessibility, loading performance, SEO metadata and checkout consistency before they are marked launch-ready.

### P1 — SaaS product operations and UX

- Keep platform super-admin, merchant portal, Store Builder and customer storefront clearly named and navigable. The builder currently labels a merchant dashboard link “ZKCommerce Admin,” which can confuse platform administration with a client’s store operations.
- Provide platform-level onboarding status, release health, failed package/build visibility, store suspension/recovery and support handoff so operations can help a merchant without relying on logs.
- Make the Publish screen a guided release checklist with clear environment, frontend/backend/database steps, validation results and final live URL. The current modal exposes many raw database, URL, FTP and credential fields in one dense screen.

## Priority release order

### P0-R0 — Deployment truth and health checks (implemented in the working tree)

**Scope:** identify the canonical GoDaddy Node entry point; align the wrapper and `zkc` package behavior; add health checks that accept a hosted base URL and use the app’s configured database dialect; remove predictable generated JWT secrets.

**Acceptance:** the documented GoDaddy start command loads the intended live environment; local, preview and production health checks probe the right URL; MySQL and PostgreSQL results are reported accurately; production package generation never emits a predictable secret.

### P0-R1 — Guided store onboarding

**Scope:** a resumable, tenant-safe wizard after registration: store identity and category, template, logo/brand, first products, checkout/shipping/tax basics, policy defaults, then a real draft preview and a launch checklist.

**Acceptance:** a new merchant can complete or resume onboarding without manual URL/API knowledge; the draft remains private; each step has validation and a clear next action; the Smeram account and live site are unaffected.

### P0-R2 — Publish release workflow

**Scope:** redesign Publish around the current supported target (PHP + MySQL on GoDaddy), make GitHub/static and Node targets truthful or hide them until supported, add package/database preflight, build a versioned frontend + backend/API + SQL release, and activate only after artifacts are successfully built. Add safe backup/rollback and post-deploy health verification.

**Acceptance:** previewing a draft does not publish it; failed builds do not change the live snapshot; package contents and DB steps are visible before upload; one client’s release cannot overwrite another client; the release has a recorded version and rollback path.

### P1-R3 — Premium theme system

**Scope:** industry-specific templates, improved desktop/mobile previews, theme quality checks, theme catalog metadata and premium entitlements.

**Acceptance:** merchants can choose a relevant polished design, preview their own brand/products, and see which features are included before applying it.

### P1-R4 — SaaS operations and UX

**Scope:** separate super-admin/merchant terminology and navigation; central onboarding and release health; incident, support and recovery tools; accessibility/mobile performance review.

**Acceptance:** platform staff can identify and resolve a merchant’s onboarding or deployment issue from the portal with a visible audit trail.

## Approval gate

Start with **P0-R0**. After its review, continue through P0-R1 and P0-R2 in order; bring the next release’s concrete result back for review before moving into P1 work.
