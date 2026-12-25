/**
 * ZKCommerce — Root Entry Point Proxy
 * Loads environment and boots API server
 */
'use strict';
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

// Prefer the matching environment file (for example .env.preview), then fall back to .env.
// Process-manager variables retain precedence because dotenv does not override existing values.
const nodeEnv = String(process.env.NODE_ENV || '').trim();
const candidates = nodeEnv ? [path.join(__dirname, `.env.${nodeEnv}`), path.join(__dirname, '.env')] : [path.join(__dirname, '.env')];
const envPath = candidates.find(candidate => fs.existsSync(candidate));
if (envPath) dotenv.config({ path: envPath });

if (fs.existsSync(path.join(__dirname, 'zkc', 'api', 'server.js'))) {
  module.exports = require('./zkc/api/server.js');
} else if (fs.existsSync(path.join(__dirname, 'zkc-build', 'api', 'server.js'))) {
  module.exports = require('./zkc-build/api/server.js');
} else if (fs.existsSync(path.join(__dirname, 'api', 'server.js'))) {
  module.exports = require('./api/server.js');
} else {
  console.error('❌ Cannot find server.js in zkc/api, zkc-build/api or api directory');
}
