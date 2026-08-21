'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const config = require('./config');
const db = require('./db');
const auth = require('./auth').createAuth(config.oidc);
const ldap = require('./ldap');
const anniversary = require('./anniversary');
const notifier = require('./notifier');
const { escapeHtml, localHourMinute } = require('./util');

const PUBLIC_DIR = path.resolve(__dirname, '../public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};
let syncRunning = false;
let lastReminderRun = new Set();

function setSecurityHeaders(res) {
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
}

function sendJson(res, code, body) {
  const payload = JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(payload);
}

function sendError(res, code, message) { return sendJson(res, code, { ok: false, error: message }); }

function serveStatic(req, res) {
  let rel = req.url.split('?')[0];
  if (rel === '/') rel = '/index.html';
  const safe = path.normalize(rel).replace(/^[/\\]+/, '');
  const file = path.join(PUBLIC_DIR, safe);
  if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 1024 * 1024) reject(new Error('请求内容过大'));
      else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  try { return JSON.parse(raw || '{}'); } catch { throw new Error('请求格式不是有效JSON'); }
}

function currentUser(req) {
  const session = auth.currentUser(req);
  if (!session) return null;
  const employee = db.findUser({ uid: session.username, email: session.email, sub: session.sub });
  if (!employee) return null;
  const admin = config.adminUids.has(employee.uid) || (session.groups || []).some(group => /anniversary-admin/i.test(group));
  return {
    ...session,
    uid: employee.uid,
    displayName: employee.display_name,
    email: employee.email,
    departmentName: employee.department_name,
    employee,
    admin,
    accessDenied: !db.isLoginAllowed(employee.uid, admin),
  };
}

function requireUser(req, res) {
  const user = currentUser(req);
  if (user && user.accessDenied) {
    sendError(res, 403, '当前账号未被允许登录此系统');
    return null;
  }
  if (!user) {
    sendJson(res, 401, { ok: false, error: 'unauthorized', loginUrl: `/auth/login?next=${encodeURIComponent(req.url)}` });
    return null;
  }
  return user;
}

function requireCsrf(req, res, user) {
  if (req.method === 'GET' || !config.oidc.enabled) return true;
  if (!user || !user.csrf || req.headers['x-csrf-token'] !== user.csrf) {
    sendError(res, 403, '请求校验已失效，请刷新页面后重试');
    return false;
  }
  return true;
}

function validateTargets(targets) {
  if (!Array.isArray(targets) || targets.length > 300) throw new Error('提醒范围格式不正确');
  const seen = new Set();
  const result = [];
  for (const target of targets) {
    const type = target && target.type;
    const id = String(target && target.id || '').trim();
    if (!['employee', 'department'].includes(type) || !id) throw new Error('提醒范围包含无效项目');
    const key = `${type}:${id}`;
    if (seen.has(key)) continue;
    if (type === 'employee' && !db.db.prepare('SELECT 1 FROM employees WHERE uid=? AND active=1').get(id)) throw new Error('所选员工已不在职或不存在');
    if (type === 'department' && !db.db.prepare('SELECT 1 FROM departments WHERE id=? AND active=1').get(id)) throw new Error('所选部门已不存在');
    seen.add(key);
    result.push({ type, id, includeChildren: type === 'department' && target.includeChildren !== false });
  }
  return result;
}

function validateLoginAccess(input) {
  const mode = input && input.mode === 'allowlist' ? 'allowlist' : input && input.mode === 'all' ? 'all' : null;
  if (!input || !mode || !Array.isArray(input.uids) || input.uids.length > 2000) throw new Error('登录范围设置格式不正确');
  const uids = [...new Set(input.uids.map(uid => String(uid || '').trim()).filter(Boolean))];
  for (const uid of uids) {
    if (!db.db.prepare('SELECT 1 FROM employees WHERE uid=? AND active=1').get(uid)) {
      throw new Error('登录范围包含不存在或已离职员工');
    }
  }
  return { mode, uids };
}

function publicConfig() {
  return {
    notifyConfigured: notifier.configured(),
    notifyDryRun: config.notify.dryRun,
    reminderHour: config.reminderHour,
    reminderMinute: config.reminderMinute,
    timezone: config.timezone,
  };
}

async function syncOnce() {
  if (syncRunning) return { ok: false, error: '目录更新正在进行' };
  syncRunning = true;
  try {
    const result = await ldap.syncDirectory();
    console.log(`[ldap] ${result.ok ? 'synced' : 'failed'}`, result);
    return result;
  } finally {
    syncRunning = false;
  }
}

async function runReminders(now = new Date()) {
  const owners = db.listActiveOwners();
  const sentSummary = { owners: 0, events: 0, failed: 0 };
  const local = localHourMinute(now, config.timezone);
  for (const owner of owners) {
    const preferences = db.getPreferences(owner.uid);
    if (!preferences.enabled || preferences.sendHour !== local.hour || preferences.sendMinute !== local.minute) continue;
    const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: config.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
    const runKey = `${owner.uid}|${localDate}|${local.hour}:${local.minute}`;
    if (lastReminderRun.has(runKey)) continue;
    lastReminderRun.add(runKey);
    if (lastReminderRun.size > 5000) lastReminderRun = new Set([...lastReminderRun].slice(-2500));
    const candidates = anniversary.reminderCandidates(owner.uid, now).filter(event => !['sent', 'dry_run'].includes(db.deliveryStatus(event.eventKey)));
    if (!candidates.length) continue;
    sentSummary.owners += 1;
    sentSummary.events += candidates.length;
    const result = await notifier.sendDigest(owner, candidates);
    for (const event of candidates) {
      db.recordDelivery({
        eventKey: event.eventKey,
        ownerUid: owner.uid,
        eventDate: event.anniversaryDate,
        employeeUid: event.employeeUid,
        anniversaryYears: event.anniversaryYears,
        leadDays: event.leadDays,
        status: result.ok ? (result.dryRun ? 'dry_run' : 'sent') : 'failed',
        error: result.error || null,
      });
    }
    if (!result.ok) sentSummary.failed += candidates.length;
  }
  if (sentSummary.events) console.log('[reminders]', sentSummary);
  return sentSummary;
}

async function schedulerTick() {
  try {
    const last = db.getMeta('last_sync_at');
    if (!last || Date.now() - Date.parse(last) >= config.ldap.syncIntervalMs) await syncOnce();
    await runReminders();
  } catch (error) {
    console.error('[scheduler]', error && error.stack ? error.stack : error);
  }
}

async function handle(req, res) {
  setSecurityHeaders(res);
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;

  if (p === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, oidcConfigured: auth.configured(), lastSyncAt: db.getMeta('last_sync_at'), latestSync: db.latestSync(), counts: db.counts(), ...publicConfig() });
  }
  if (p === '/auth/login' && req.method === 'GET') {
    if (!config.oidc.enabled) { res.writeHead(302, { Location: '/' }); return res.end(); }
    if (!auth.configured()) return sendError(res, 503, 'OIDC 已启用但配置不完整');
    return auth.begin(req, res, url);
  }
  if (p === '/auth/callback' && req.method === 'GET') {
    if (!config.oidc.enabled) return sendError(res, 404, 'OIDC 未启用');
    return auth.callback(req, res, url);
  }
  if (p === '/auth/logout' && req.method === 'GET') return auth.logout(req, res);

  if (p === '/styles.css' || p === '/app.js' || p === '/favicon.svg') return serveStatic(req, res);

  if (p === '/' && !currentUser(req)) {
    if (config.oidc.enabled) {
      res.writeHead(302, { Location: `/auth/login?next=${encodeURIComponent('/')}` });
      return res.end();
    }
    return serveStatic(req, res);
  }

  const user = requireUser(req, res);
  if (!user) return;
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !requireCsrf(req, res, user)) return;

  if (p === '/api/me' && req.method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      user: { uid: user.uid, displayName: user.displayName, email: user.email, departmentName: user.departmentName, admin: user.admin, csrf: user.csrf },
      subscriptions: db.getSubscriptions(user.uid), preferences: db.getPreferences(user.uid), counts: db.counts(), lastSyncAt: db.getMeta('last_sync_at'), config: publicConfig(),
    });
  }
  if (p === '/api/directory/employees' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, employees: db.searchEmployees(url.searchParams.get('q') || '', url.searchParams.get('limit')) });
  }
  if (p === '/api/directory/departments' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, departments: db.listDepartments(url.searchParams.get('q') || '', url.searchParams.get('limit')) });
  }
  if (p === '/api/subscriptions' && req.method === 'GET') return sendJson(res, 200, { ok: true, subscriptions: db.getSubscriptions(user.uid) });
  if (p === '/api/subscriptions' && req.method === 'PUT') {
    try {
      const body = await readJson(req);
      const targets = validateTargets(body.targets);
      db.setSubscriptions(user.uid, targets);
      return sendJson(res, 200, { ok: true, subscriptions: db.getSubscriptions(user.uid) });
    } catch (error) { return sendError(res, 400, error.message || '保存失败'); }
  }
  if (p === '/api/preferences' && req.method === 'PUT') {
    try { return sendJson(res, 200, { ok: true, preferences: db.setPreferences(user.uid, await readJson(req)) }); }
    catch (error) { return sendError(res, 400, error.message || '设置保存失败'); }
  }
  if (p === '/api/upcoming' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, events: anniversary.upcomingForOwner(user.uid, url.searchParams.get('days') || 30) });
  }
  if (p === '/api/test-reminder' && req.method === 'POST') {
    const result = await notifier.sendTest(user);
    return sendJson(res, result.ok ? 200 : 503, result);
  }
  if (p === '/api/admin/sync' && req.method === 'POST') {
    if (!user.admin) return sendError(res, 403, '仅管理员可更新目录');
    return sendJson(res, 200, await syncOnce());
  }
  if (p === '/api/admin/login-access' && req.method === 'GET') {
    if (!user.admin) return sendError(res, 403, '仅管理员可设置登录范围');
    return sendJson(res, 200, { ok: true, ...db.getLoginAccess() });
  }
  if (p === '/api/admin/login-access' && req.method === 'PUT') {
    if (!user.admin) return sendError(res, 403, '仅管理员可设置登录范围');
    try {
      const input = validateLoginAccess(await readJson(req));
      return sendJson(res, 200, { ok: true, ...db.setLoginAccess(input.mode, input.uids) });
    } catch (error) { return sendError(res, 400, error.message || '登录范围保存失败'); }
  }
  if (p === '/api/admin/logs' && req.method === 'GET') {
    if (!user.admin) return sendError(res, 403, '仅管理员可查看发送日志');
    return sendJson(res, 200, { ok: true, logs: db.listDeliveryLogs(url.searchParams.get('limit')) });
  }
  if (p === '/api/admin/sync-runs' && req.method === 'GET') {
    if (!user.admin) return sendError(res, 403, '仅管理员可查看同步日志');
    return sendJson(res, 200, { ok: true, latest: db.latestSync() });
  }
  if (p === '/api/health' && req.method === 'GET') return sendJson(res, 200, { ok: true });
  return serveStatic(req, res);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(error => {
    console.error('[request]', error && error.stack ? error.stack : error);
    if (!res.headersSent) sendError(res, 500, '服务暂时无法完成请求');
    else res.end();
  });
});

server.listen(config.port, config.host, () => {
  console.log(`anniversary-reminder listening on ${config.host}:${config.port}`);
  setTimeout(schedulerTick, 5000);
  setInterval(schedulerTick, 60000);
});

module.exports = { server, validateTargets, runReminders };
