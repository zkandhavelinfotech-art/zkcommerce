const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

const envArg = process.argv.find(arg => arg.startsWith('--env='));
const aliases = { dev: 'development', staging: 'stage', prod: 'production' };
const requested = String((envArg && envArg.slice('--env='.length)) || process.env.APP_ENV || process.env.NODE_ENV || 'development').toLowerCase();
const mode = aliases[requested] || requested;
if (!['development','stage','preview','production'].includes(mode)) {
  throw new Error(`Unsupported APP_ENV "${mode}". Use development, stage, preview or production.`);
}

// Keep local secrets in .env and other environments in .env.stage / .env.preview /
// .env.production (or, preferably, the hosting provider's environment settings). Never mix them.
const envFile = mode === 'development' ? '.env' : `.env.${mode}`;
const envPath = path.join(__dirname, '..', envFile);
if (fs.existsSync(envPath)) dotenv.config({ path: envPath });
else if (mode === 'development') dotenv.config({ path: envPath });

process.env.APP_ENV = mode;
// Stage and preview behave like production for libraries (SSL, caching); APP_ENV keeps the real name.
process.env.NODE_ENV = mode === 'development' ? 'development' : 'production';

// Hosting panels sometimes inject the local development URL into production
// environments. Never publish a loopback URL to storefront/browser config.
if (mode !== 'development') {
  const domain = String(process.env.STORE_BASE_DOMAIN || 'zkcommerce.in')
    .trim().replace(/^https?:\/\//i, '').split('/')[0].replace(/:\d+$/, '');
  const publicOrigin = `https://${domain || 'zkcommerce.in'}`;
  const isLoopbackUrl = value => {
    try {
      const hostname = new URL(value).hostname.toLowerCase();
      return hostname === 'localhost' || hostname === '::1' || /^127(?:\.\d{1,3}){3}$/.test(hostname);
    } catch (_) {
      return false;
    }
  };
  if (isLoopbackUrl(process.env.FRONTEND_URL)) process.env.FRONTEND_URL = publicOrigin;
  if (isLoopbackUrl(process.env.API_URL)) process.env.API_URL = `${publicOrigin}/api`;
}

module.exports = { mode };
