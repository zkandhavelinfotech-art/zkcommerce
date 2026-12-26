'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const dotenv = require('dotenv');

const args = process.argv.slice(2);
const aliases = { dev: 'development', staging: 'stage', prod: 'production' };
const envArg = args.find(arg => !arg.startsWith('--'));
const requestedEnv = String(envArg || process.env.APP_ENV || process.env.NODE_ENV || 'development').trim().toLowerCase();
const env = aliases[requestedEnv] || requestedEnv;
if (!['development', 'stage', 'preview', 'production'].includes(env)) {
  console.error('Environment must be development, stage, preview or production.');
  process.exit(2);
}

const appRoot = path.resolve(__dirname, '../..');
const envFile = env === 'development' ? '.env' : '.env.' + env;
const envPath = path.join(appRoot, envFile);
if (fs.existsSync(envPath)) dotenv.config({ path: envPath });

const results = { pass: 0, fail: 0, warn: 0, info: 0 };
function record(type, label, detail) {
  results[type]++;
  const tag = type.toUpperCase();
  console.log('[' + tag + '] ' + label + (detail ? ' ? ' + detail : ''));
}
function mysqlMode() {
  const url = String(process.env.DATABASE_URL || process.env.MYSQL_URL || '').toLowerCase();
  return process.env.DB_DIALECT === 'mysql' || process.env.DB_TYPE === 'mysql' || url.startsWith('mysql://') || url.startsWith('mysql2://') || (!!(process.env.DB_HOST || process.env.MYSQL_HOST) && !url.startsWith('postgres://') && !url.startsWith('postgresql://'));
}
function healthTarget() {
  const supplied = args.find(arg => arg.startsWith('--url='));
  const raw = supplied ? supplied.slice('--url='.length) : (process.env.HEALTH_URL || process.env.PUBLIC_APP_URL || process.env.FRONTEND_URL || process.env.API_URL);
  if (!raw && env === 'development') return new URL('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health');
  if (!raw) throw new Error('Set HEALTH_URL or FRONTEND_URL to the hosted app base URL, or pass --url=https://your-domain/health.');
  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Health URL must use HTTP or HTTPS.');
  if (!url.pathname.replace(/\/+$/, '').endsWith('/health')) url.pathname = url.pathname.replace(/\/+$/, '') + '/health';
  url.search = '';
  url.hash = '';
  return url;
}
function requestHealth(url) {
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.get(url, { timeout: 10000, headers: { Accept: 'application/json' } }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; if (body.length > 65536) req.destroy(new Error('Health response was too large.')); });
      res.on('end', () => {
        let data = null;
        try { data = JSON.parse(body); } catch (_) {}
        resolve({ statusCode: res.statusCode || 0, data });
      });
    });
    req.on('timeout', () => req.destroy(new Error('Health request timed out.')));
    req.on('error', reject);
  });
}
async function checkDatabase() {
  const rawUrl = process.env.DATABASE_URL || process.env.MYSQL_URL || '';
  if (!rawUrl && !(process.env.DB_HOST || process.env.MYSQL_HOST)) {
    record('fail', 'Database configuration', 'DATABASE_URL or DB_HOST is missing.');
    return;
  }
  const mysql = mysqlMode();
  record('info', 'Database dialect', mysql ? 'MySQL/MariaDB' : 'PostgreSQL');
  try {
    if (mysql) {
      const driver = require('mysql2/promise');
      const options = { waitForConnections: true, connectionLimit: 1, queueLimit: 1 };
      if (/^mysql2?:\/\//i.test(rawUrl)) options.uri = rawUrl.replace(/^mysql2:\/\//i, 'mysql://');
      else Object.assign(options, {
        host: process.env.DB_HOST || process.env.MYSQL_HOST || 'localhost',
        port: Number(process.env.DB_PORT || process.env.MYSQL_PORT || 3306),
        user: process.env.DB_USER || process.env.MYSQL_USER || 'root',
        password: process.env.DB_PASS || process.env.DB_PASSWORD || process.env.MYSQL_PASSWORD || '',
        database: process.env.DB_NAME || process.env.MYSQL_DATABASE || 'smeram_store'
      });
      const pool = driver.createPool(options);
      try {
        await pool.query('SELECT 1');
        const [tables] = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('stores','merchants','products','orders')");
        const found = new Set(tables.map(row => String(row.table_name).toLowerCase()));
        const missing = ['stores','merchants','products','orders'].filter(name => !found.has(name));
        if (missing.length) record('fail', 'Database schema', 'Missing required tables: ' + missing.join(', '));
        else record('pass', 'Database', 'connected; core commerce tables are present.');
      } finally { await pool.end(); }
    } else {
      const { Client } = require('pg');
      const clientOptions = { connectionString: rawUrl || undefined, connectionTimeoutMillis: 8000 };
      if (!rawUrl && process.env.DB_HOST) Object.assign(clientOptions, {
        host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432),
        user: process.env.DB_USER, password: process.env.DB_PASS || process.env.DB_PASSWORD,
        database: process.env.DB_NAME
      });
      if (env !== 'development' && rawUrl && !/localhost|127\.0\.0\.1/i.test(rawUrl)) clientOptions.ssl = { rejectUnauthorized: false };
      const client = new Client(clientOptions);
      try {
        await client.connect();
        await client.query('SELECT 1');
        const result = await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema=current_schema() AND table_name IN ('stores','merchants','products','orders')");
        const found = new Set(result.rows.map(row => String(row.table_name).toLowerCase()));
        const missing = ['stores','merchants','products','orders'].filter(name => !found.has(name));
        if (missing.length) record('fail', 'Database schema', 'Missing required tables: ' + missing.join(', '));
        else record('pass', 'Database', 'connected; core commerce tables are present.');
      } finally { await client.end().catch(() => {}); }
    }
  } catch (error) {
    record('fail', 'Database', String(error.message || error).split('\n')[0]);
  }
}
async function checkApi() {
  let url;
  try { url = healthTarget(); }
  catch (error) { record('fail', 'HTTP health URL', error.message); return; }
  const displayUrl = url.origin + url.pathname;
  try {
    const response = await requestHealth(url);
    const payload = response.data || {};
    if (response.statusCode >= 200 && response.statusCode < 300 && payload.status === 'ok' && payload.db === 'connected') {
      record('pass', 'Application health', displayUrl + ' ? API and DB connected.');
    } else {
      record('fail', 'Application health', displayUrl + ' returned HTTP ' + response.statusCode + (payload.status ? ' (' + payload.status + ', DB ' + (payload.db || 'unknown') + ')' : '; expected JSON health response.'));
    }
  } catch (error) {
    record('fail', 'Application health', displayUrl + ' ? ' + String(error.message || error).split('\n')[0]);
  }
}

async function main() {
  console.log('ZKCommerce health check ? ' + env);
  if (env !== 'development' && String(process.env.NODE_ENV || '').toLowerCase() !== 'production') record('warn', 'NODE_ENV', 'Expected production semantics for preview/production deployments.');
  if (!process.env.JWT_SECRET) record('fail', 'JWT_SECRET', 'Missing. Configure a secret of at least 32 characters.');
  else if (String(process.env.JWT_SECRET).length < 32) record('fail', 'JWT_SECRET', 'Too short; use at least 32 characters.');
  else record('pass', 'JWT_SECRET', 'configured; value not displayed.');
  await checkDatabase();
  await checkApi();
  console.log('Result: ' + results.pass + ' passed, ' + results.warn + ' warnings, ' + results.fail + ' failed.');
  if (results.fail) process.exitCode = 1;
}
main().catch(error => { console.error('Health check crashed:', error.message); process.exitCode = 1; });
