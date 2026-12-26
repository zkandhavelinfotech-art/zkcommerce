# Node runtime and health checks

## Deployment entry points

- **GoDaddy Node app at the repository root:** GoDaddy runs the root `package.json`. Its `npm start` explicitly selects `preview`, and the root `server.js` delegates to `zkc/api/server.js` after loading `zkc/.env.preview`. In that file, `NODE_ENV=production` gives production library behavior while `APP_ENV=preview` preserves the deployment identity.
- **The ZKCommerce API package directly:** from `zkc/`, `npm start` selects `production`; `npm run start:preview` selects `preview`. Both read the matching `zkc/.env.<environment>` file, while `zkc/.env` is local development only.
- **Build output:** `zkc-build/` is generated from `zkc/` with `npm run release:sync`; do not edit its API source independently.

## Health commands

Run from the repository root:

```powershell
npm run health:dev
npm run health:preview
npm run health:prod
npm run health:preview -- --url=https://zkcommerce.in/health
```

Or from `zkc/`:

```powershell
npm run health:dev
npm run health:preview
npm run health:prod
```

For preview and production, the checker reads `HEALTH_URL`, `PUBLIC_APP_URL`, `FRONTEND_URL`, or `API_URL` from the selected environment and requests its `/health` endpoint. `--url=` overrides that target. It checks the configured MySQL/MariaDB or PostgreSQL connection, confirms the core commerce tables exist, and verifies the HTTP health response reports both API and database as connected. It never prints database or JWT credentials.

If the app is hosted below a path, set `HEALTH_URL` to the full health endpoint, including that path. Example: `https://example.com/shop/health`.

The health check validates the environment loaded by the command. For GoDaddy’s live preview deployment, use `npm run health:preview` so the checker reads `zkc/.env.preview`.
