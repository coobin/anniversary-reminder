'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
const db = new Database(config.dbPath);
db.pragma('busy_timeout = 5000');
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS employees (
    uid TEXT PRIMARY KEY,
    employee_number TEXT UNIQUE,
    display_name TEXT NOT NULL,
    email TEXT,
    department_id TEXT,
    department_name TEXT,
    department_path TEXT,
    manager_uid TEXT,
    entry_date TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    synced_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_employees_active_name ON employees(active, display_name);
  CREATE INDEX IF NOT EXISTS idx_employees_department ON employees(department_id);

  CREATE TABLE IF NOT EXISTS departments (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    parent_id TEXT,
    path TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    synced_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_departments_active_name ON departments(active, name);

  CREATE TABLE IF NOT EXISTS subscriptions (
    owner_uid TEXT NOT NULL,
    target_type TEXT NOT NULL CHECK(target_type IN ('employee', 'department')),
    target_id TEXT NOT NULL,
    include_children INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(owner_uid, target_type, target_id)
  );

  CREATE TABLE IF NOT EXISTS preferences (
    owner_uid TEXT PRIMARY KEY,
    lead_days TEXT NOT NULL DEFAULT '[7,1]',
    send_hour INTEGER NOT NULL DEFAULT 9,
    send_minute INTEGER NOT NULL DEFAULT 0,
    timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    weekend_rule TEXT NOT NULL DEFAULT 'friday',
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS delivery_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_key TEXT NOT NULL UNIQUE,
    owner_uid TEXT NOT NULL,
    event_date TEXT NOT NULL,
    employee_uid TEXT NOT NULL,
    anniversary_years INTEGER NOT NULL,
    lead_days INTEGER NOT NULL,
    status TEXT NOT NULL,
    error TEXT,
    sent_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_delivery_owner_date ON delivery_logs(owner_uid, event_date DESC);

  CREATE TABLE IF NOT EXISTS sync_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL,
    employees_found INTEGER NOT NULL DEFAULT 0,
    departments_found INTEGER NOT NULL DEFAULT 0,
    error TEXT
  );

  CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS login_access (
    uid TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

function nowIso() { return new Date().toISOString(); }

function saveDirectory(snapshot) {
  const syncedAt = snapshot.syncedAt || nowIso();
  const tx = db.transaction(() => {
    db.prepare('UPDATE employees SET active = 0, synced_at = ?').run(syncedAt);
    db.prepare('UPDATE departments SET active = 0, synced_at = ?').run(syncedAt);
    const upsertDepartment = db.prepare(`
      INSERT INTO departments (id, name, parent_id, path, active, synced_at)
      VALUES (@id, @name, @parent_id, @path, 1, @synced_at)
      ON CONFLICT(id) DO UPDATE SET
        name=excluded.name, parent_id=excluded.parent_id, path=excluded.path,
        active=1, synced_at=excluded.synced_at
    `);
    for (const department of snapshot.departments) {
      upsertDepartment.run({
        id: department.id,
        name: department.name || department.id,
        parent_id: department.parentId || null,
        path: department.path || department.name || '',
        synced_at: syncedAt,
      });
    }
    const upsertEmployee = db.prepare(`
      INSERT INTO employees (
        uid, employee_number, display_name, email, department_id,
        department_name, department_path, manager_uid, entry_date, active, synced_at
      ) VALUES (
        @uid, @employee_number, @display_name, @email, @department_id,
        @department_name, @department_path, @manager_uid, @entry_date, 1, @synced_at
      )
      ON CONFLICT(uid) DO UPDATE SET
        employee_number=excluded.employee_number, display_name=excluded.display_name,
        email=excluded.email, department_id=excluded.department_id,
        department_name=excluded.department_name, department_path=excluded.department_path,
        manager_uid=excluded.manager_uid, entry_date=excluded.entry_date,
        active=1, synced_at=excluded.synced_at
    `);
    for (const employee of snapshot.employees) {
      upsertEmployee.run({
        uid: employee.uid,
        employee_number: employee.employeeNumber || null,
        display_name: employee.displayName,
        email: employee.email || null,
        department_id: employee.departmentId || null,
        department_name: employee.departmentName || '',
        department_path: employee.departmentPath || '',
        manager_uid: employee.managerUid || null,
        entry_date: employee.entryDate || null,
        synced_at: syncedAt,
      });
    }
    db.prepare(`INSERT INTO app_meta(key, value) VALUES('last_sync_at', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(syncedAt);
  });
  tx();
}

function beginSync(startedAt = nowIso()) {
  const result = db.prepare(`INSERT INTO sync_runs(started_at, status) VALUES(?, 'running')`).run(startedAt);
  return result.lastInsertRowid;
}

function finishSync(id, result) {
  db.prepare(`UPDATE sync_runs SET finished_at=?, status=?, employees_found=?, departments_found=?, error=? WHERE id=?`)
    .run(nowIso(), result.status, result.employeesFound || 0, result.departmentsFound || 0, result.error || null, id);
}

function setMeta(key, value) {
  db.prepare(`INSERT INTO app_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(key, String(value));
}

function getMeta(key) {
  const row = db.prepare('SELECT value FROM app_meta WHERE key=?').get(key);
  return row ? row.value : null;
}

function counts() {
  return {
    employees: db.prepare('SELECT COUNT(*) AS n FROM employees WHERE active=1').get().n,
    departments: db.prepare('SELECT COUNT(*) AS n FROM departments WHERE active=1').get().n,
    employeesTotal: db.prepare('SELECT COUNT(*) AS n FROM employees').get().n,
    departmentsTotal: db.prepare('SELECT COUNT(*) AS n FROM departments').get().n,
  };
}

function findUser(identity = {}) {
  const values = [identity.uid, identity.username, identity.email, identity.sub].filter(Boolean);
  if (!values.length) return null;
  const row = db.prepare(`
    SELECT * FROM employees WHERE active=1 AND (
      uid IN (${values.map(() => '?').join(',')})
      OR email IN (${values.map(() => '?').join(',')})
      OR employee_number IN (${values.map(() => '?').join(',')})
    ) ORDER BY CASE WHEN uid=? THEN 0 WHEN email=? THEN 1 ELSE 2 END LIMIT 1
  `).get(...values, ...values, ...values, identity.uid || '', identity.email || '');
  return row || null;
}

function getEmployee(uid) {
  return db.prepare('SELECT * FROM employees WHERE uid=? AND active=1').get(uid) || null;
}

function getLoginAccess() {
  const mode = getMeta('login_access_mode') === 'allowlist' ? 'allowlist' : 'all';
  const employees = db.prepare(`
    SELECT e.uid, e.display_name AS displayName, e.department_name AS departmentName,
           e.entry_date AS entryDate
    FROM login_access a
    INNER JOIN employees e ON e.uid=a.uid
    WHERE e.active=1
    ORDER BY e.display_name COLLATE NOCASE
  `).all();
  return { mode, employees };
}

function setLoginAccess(mode, uids) {
  const safeMode = mode === 'allowlist' ? 'allowlist' : 'all';
  const uniqueUids = [...new Set(uids)];
  const stamp = nowIso();
  const tx = db.transaction(() => {
    setMeta('login_access_mode', safeMode);
    db.prepare('DELETE FROM login_access').run();
    const insert = db.prepare('INSERT INTO login_access(uid,created_at,updated_at) VALUES(?,?,?)');
    for (const uid of uniqueUids) insert.run(uid, stamp, stamp);
  });
  tx();
  return getLoginAccess();
}

function isLoginAllowed(uid, admin = false) {
  if (admin || getMeta('login_access_mode') !== 'allowlist') return true;
  return Boolean(db.prepare('SELECT 1 FROM login_access WHERE uid=?').get(uid));
}

function searchEmployees(query = '', limit = 40) {
  const q = `%${String(query).trim()}%`;
  return db.prepare(`
    SELECT uid, employee_number AS employeeNumber, display_name AS displayName,
           entry_date AS entryDate,
           department_id AS departmentId, department_name AS departmentName
    FROM employees
    WHERE active=1 AND (display_name LIKE ? OR uid LIKE ? OR employee_number LIKE ? OR department_name LIKE ?)
    ORDER BY display_name COLLATE NOCASE LIMIT ?
  `).all(q, q, q, q, Math.min(100, Math.max(1, Number(limit) || 40)));
}

function listDepartments(query = '', limit = 200) {
  const q = `%${String(query).trim()}%`;
  return db.prepare(`
    SELECT id, name, parent_id AS parentId, path
    FROM departments
    WHERE active=1 AND (name LIKE ? OR path LIKE ?)
    ORDER BY path COLLATE NOCASE LIMIT ?
  `).all(q, q, Math.min(500, Math.max(1, Number(limit) || 200)));
}

function getSubscriptions(ownerUid) {
  return db.prepare(`
    SELECT s.target_type AS type, s.target_id AS id, s.include_children AS includeChildren,
           CASE WHEN s.target_type='employee' THEN e.display_name ELSE d.name END AS label,
           CASE WHEN s.target_type='employee' THEN e.department_name ELSE d.path END AS context
    FROM subscriptions s
    LEFT JOIN employees e ON s.target_type='employee' AND e.uid=s.target_id
    LEFT JOIN departments d ON s.target_type='department' AND d.id=s.target_id
    WHERE s.owner_uid=? ORDER BY s.target_type, label COLLATE NOCASE
  `).all(ownerUid).map(row => ({ ...row, includeChildren: Boolean(row.includeChildren) }));
}

function setSubscriptions(ownerUid, targets) {
  const stamp = nowIso();
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM subscriptions WHERE owner_uid=?').run(ownerUid);
    const insert = db.prepare(`INSERT INTO subscriptions(owner_uid,target_type,target_id,include_children,created_at,updated_at) VALUES(?,?,?,?,?,?)`);
    for (const target of targets) {
      insert.run(ownerUid, target.type, target.id, target.type === 'department' && target.includeChildren !== false ? 1 : 0, stamp, stamp);
    }
  });
  tx();
}

function getPreferences(ownerUid) {
  const row = db.prepare('SELECT * FROM preferences WHERE owner_uid=?').get(ownerUid);
  if (!row) {
    return { ownerUid, leadDays: [7, 1], sendHour: 9, sendMinute: 0, timezone: 'Asia/Shanghai', weekendRule: 'friday', enabled: true };
  }
  let leadDays = [7, 1];
  try { leadDays = JSON.parse(row.lead_days); } catch { /* keep default */ }
  return { ownerUid, leadDays, sendHour: row.send_hour, sendMinute: row.send_minute, timezone: row.timezone, weekendRule: row.weekend_rule, enabled: Boolean(row.enabled) };
}

function setPreferences(ownerUid, input) {
  const leadDays = [...new Set((Array.isArray(input.leadDays) ? input.leadDays : [7, 1]).map(Number).filter(v => [0, 1, 7, 14, 30].includes(v)))].sort((a, b) => b - a);
  const safeLeadDays = leadDays.length ? leadDays : [7, 1];
  const hour = Math.min(23, Math.max(0, Number(input.sendHour) || 9));
  const minute = Math.min(59, Math.max(0, Number(input.sendMinute) || 0));
  const weekendRule = ['friday', 'exact'].includes(input.weekendRule) ? input.weekendRule : 'friday';
  db.prepare(`
    INSERT INTO preferences(owner_uid,lead_days,send_hour,send_minute,timezone,weekend_rule,enabled,updated_at)
    VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(owner_uid) DO UPDATE SET lead_days=excluded.lead_days,send_hour=excluded.send_hour,
      send_minute=excluded.send_minute,timezone=excluded.timezone,weekend_rule=excluded.weekend_rule,
      enabled=excluded.enabled,updated_at=excluded.updated_at
  `).run(ownerUid, JSON.stringify(safeLeadDays), hour, minute, 'Asia/Shanghai', weekendRule, input.enabled === false ? 0 : 1, nowIso());
  return getPreferences(ownerUid);
}

function listActiveOwners() {
  return db.prepare(`SELECT e.uid,e.display_name AS displayName,e.email FROM employees e WHERE e.active=1 AND e.email IS NOT NULL AND e.email != ''`).all();
}

function deliveryExists(eventKey) {
  return Boolean(db.prepare('SELECT 1 FROM delivery_logs WHERE event_key=?').get(eventKey));
}

function deliveryStatus(eventKey) {
  const row = db.prepare('SELECT status FROM delivery_logs WHERE event_key=?').get(eventKey);
  return row ? row.status : null;
}

function recordDelivery(row) {
  db.prepare(`
    INSERT INTO delivery_logs(event_key,owner_uid,event_date,employee_uid,anniversary_years,lead_days,status,error,sent_at)
    VALUES(@eventKey,@ownerUid,@eventDate,@employeeUid,@anniversaryYears,@leadDays,@status,@error,@sentAt)
    ON CONFLICT(event_key) DO UPDATE SET status=excluded.status,error=excluded.error,sent_at=excluded.sent_at
  `).run({ ...row, sentAt: row.sentAt || nowIso(), error: row.error || null });
}

function listDeliveryLogs(limit = 80) {
  return db.prepare(`
    SELECT l.*, e.display_name AS employee_name, o.display_name AS owner_name
    FROM delivery_logs l
    LEFT JOIN employees e ON e.uid=l.employee_uid
    LEFT JOIN employees o ON o.uid=l.owner_uid
    ORDER BY l.id DESC LIMIT ?
  `).all(Math.min(200, Math.max(1, Number(limit) || 80)));
}

function latestSync() {
  return db.prepare('SELECT * FROM sync_runs ORDER BY id DESC LIMIT 1').get() || null;
}

module.exports = {
  db,
  saveDirectory,
  beginSync,
  finishSync,
  setMeta,
  getMeta,
  counts,
  findUser,
  getEmployee,
  getLoginAccess,
  setLoginAccess,
  isLoginAllowed,
  searchEmployees,
  listDepartments,
  getSubscriptions,
  setSubscriptions,
  getPreferences,
  setPreferences,
  listActiveOwners,
  deliveryExists,
  deliveryStatus,
  recordDelivery,
  listDeliveryLogs,
  latestSync,
};
