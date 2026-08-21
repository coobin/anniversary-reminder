'use strict';

const path = require('path');

function bool(name, fallback = false) {
  const value = process.env[name];
  if (value == null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function number(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
}

function list(name) {
  return String(process.env[name] || '').split(',').map(v => v.trim()).filter(Boolean);
}

const root = path.resolve(__dirname, '..');

module.exports = {
  port: number('PORT', 8092),
  host: process.env.HOST || '0.0.0.0',
  dbPath: path.resolve(root, process.env.DB_PATH || 'data/anniversary.db'),
  ldap: {
    url: process.env.LDAP_URI || '',
    baseDn: process.env.LDAP_BASE_DN || '',
    bindDn: process.env.LDAP_BIND_DN || '',
    bindPassword: process.env.LDAP_BIND_PASSWORD || '',
    peopleOu: process.env.LDAP_PEOPLE_OU || 'ou=people',
    groupsOu: process.env.LDAP_GROUPS_OU || 'ou=groups',
    employeeFilter: process.env.LDAP_EMPLOYEE_FILTER || '(&(objectClass=inetOrgPerson)(employeeType=active))',
    syncIntervalMs: number('LDAP_SYNC_INTERVAL_MS', 3600000),
    timeoutMs: number('LDAP_TIMEOUT_MS', 10000),
    tlsRejectUnauthorized: bool('LDAP_TLS_REJECT_UNAUTHORIZED', true),
  },
  oidc: {
    enabled: bool('OIDC_ENABLED', true),
    issuer: process.env.OIDC_ISSUER || '',
    clientId: process.env.OIDC_CLIENT_ID || '',
    clientSecret: process.env.OIDC_CLIENT_SECRET || '',
    callbackUrls: list('OIDC_CALLBACK_URLS'),
    scopes: process.env.OIDC_SCOPES || 'openid profile email groups',
    logoutUrl: process.env.OIDC_LOGOUT_URL || '/',
    sessionSecret: process.env.SESSION_SECRET || '',
    sessionMaxAgeSeconds: number('SESSION_MAX_AGE_SECONDS', 28800),
    devUserUid: process.env.DEV_USER_UID || '',
  },
  adminUids: new Set(list('ADMIN_UIDS')),
  devUserUid: process.env.DEV_USER_UID || '',
  notify: {
    host: process.env.SMTP_HOST || '',
    port: number('SMTP_PORT', 465),
    secure: bool('SMTP_SECURE', true),
    user: process.env.SMTP_USER || '',
    password: process.env.SMTP_PASSWORD || '',
    from: process.env.SMTP_FROM || '周年提醒 <noreply@localhost>',
    dryRun: bool('NOTIFY_DRY_RUN', true),
  },
  reminderHour: number('REMINDER_HOUR', 9),
  reminderMinute: number('REMINDER_MINUTE', 0),
  timezone: process.env.TZ || 'Asia/Shanghai',
};
