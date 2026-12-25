/**
 * ZKCommerce — Root Entry Point Proxy
 * Loads environment and boots API server
 */
'use strict';
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

// Resolve the requested app environment before loading values. The deployable API
// source lives under zkc/, while this entry point lives at the repository root.
// Process-manager variables retain precedence because dotenv does not override them.
const envArg = process.argv.find(arg => arg.startsWith('--env='));
const aliases = { dev: 'development', staging: 'stage', prod: 'production' };
const requestedEnv = String((envArg && envArg.slice('--env='.length)) || process.env.APP_ENV || process.env.NODE_ENV || 'development').trim().toLowerCase();
const appEnv = aliases[requestedEnv] || requestedEnv;
if (!['development', 'stage', 'preview', 'production'].includes(appEnv)) {
  throw new Error(`Unsupported APP_ENV "${appEnv}". Use development, stage, preview or production.`);
}
const envFile = appEnv === 'development' ? '.env' : `.env.${appEnv}`;
const candidates = [
  path.join(__dirname, 'zkc', envFile),
  path.join(__dirname, 'zkc-build', envFile),
  path.join(__dirname, envFile),
  ...(appEnv === 'development' ? [] : [path.join(__dirname, '.env')])
];
const envPath = candidates.find(candidate => fs.existsSync(candidate));
if (envPath) dotenv.config({ path: envPath });
process.env.APP_ENV = appEnv;

if (fs.existsSync(path.join(__dirname, 'zkc', 'api', 'server.js'))) {
  module.exports = require('./zkc/api/server.js');
} else if (fs.existsSync(path.join(__dirname, 'zkc-build', 'api', 'server.js'))) {
  module.exports = require('./zkc-build/api/server.js');
} else if (fs.existsSync(path.join(__dirname, 'api', 'server.js'))) {
  module.exports = require('./api/server.js');
} else {
  console.error('❌ Cannot find server.js in zkc/api, zkc-build/api or api directory');
}
