'use strict';

const { Client } = require('ldapts');
const config = require('./config');
const db = require('./db');
const { asArray, firstText } = require('./util');

function parseDescription(value) {
  const result = {};
  for (const item of asArray(value)) {
    const index = item.indexOf('=');
    if (index > 0) result[item.slice(0, index)] = item.slice(index + 1);
    else {
      const colon = item.indexOf(':');
      if (colon > 0) result[item.slice(0, colon)] = item.slice(colon + 1);
    }
  }
  return result;
}

function departmentNameFromEntry(entry) {
  return firstText(entry.cn) || firstText(entry.displayName) || '';
}

function parentPathFromDn(dn, groupsBaseDn) {
  const lowerDn = String(dn || '').toLowerCase();
  const lowerBase = String(groupsBaseDn || '').toLowerCase();
  const prefix = lowerDn.endsWith(`,${lowerBase}`) ? String(dn).slice(0, -(groupsBaseDn.length + 1)) : String(dn);
  const names = [];
  for (const part of prefix.split(/,(?=cn=)/i)) {
    if (/^cn=/i.test(part)) names.unshift(part.slice(3).replace(/\\,/g, ','));
  }
  return names.join(' / ');
}

function mapSnapshot(entries, groupEntries, syncedAt = new Date().toISOString()) {
  const groupsByDepartment = new Map();
  const uidToLegacyDepartment = new Map();
  const legacyDepartmentNames = new Map();
  for (const group of groupEntries || []) {
    const attrs = group;
    const meta = parseDescription(attrs.description);
    const memberUid = asArray(attrs.memberUid);
    const name = departmentNameFromEntry(attrs);
    const departmentId = meta.departmentId || meta.xrxsDepartmentId;
    const parentDepartmentId = meta.parentDepartmentId || meta.xrxsParentDepartmentId;
    if (departmentId) {
      const current = groupsByDepartment.get(departmentId);
      if (!current || memberUid.length > current.memberUid.length) {
        groupsByDepartment.set(departmentId, {
          id: departmentId,
          name,
          parentId: parentDepartmentId || null,
          path: parentPathFromDn(group.dn || group.entryDn, config.ldap.groupsBaseDn),
          memberUid,
        });
      }
    } else {
      for (const uid of memberUid) {
        uidToLegacyDepartment.set(uid, name);
        if (name) legacyDepartmentNames.set(name, name);
      }
    }
  }

  const byDisplayName = new Map();
  for (const entry of entries || []) {
    const displayName = firstText(entry.displayName) || firstText(entry.cn);
    const uid = firstText(entry.uid);
    if (displayName && uid) byDisplayName.set(displayName, uid);
  }

  const departments = [...groupsByDepartment.values()].map(group => ({
    id: group.id,
    name: group.name || group.id,
    parentId: group.parentId,
    path: group.path || group.name,
  }));
  const legacyNameToId = new Map();
  for (const group of departments) legacyNameToId.set(group.name, group.id);

  const employees = [];
  for (const entry of entries || []) {
    const employeeType = firstText(entry.employeeType).toLowerCase();
    if (employeeType && !['active', 'enabled'].includes(employeeType)) continue;
    const uid = firstText(entry.uid);
    const employeeNumber = firstText(entry.employeeNumber);
    const displayName = firstText(entry.displayName) || firstText(entry.cn);
    if (!uid || !displayName || !employeeNumber) continue;

    let departmentId = firstText(entry.departmentNumber);
    let departmentName = '';
    if (departmentId && groupsByDepartment.has(departmentId)) {
      departmentName = groupsByDepartment.get(departmentId).name;
    } else if (uidToLegacyDepartment.has(uid)) {
      departmentName = uidToLegacyDepartment.get(uid);
      departmentId = legacyNameToId.get(departmentName) || `legacy:${departmentName}`;
    }
    if (departmentId && !departments.some(d => d.id === departmentId)) {
      departments.push({ id: departmentId, name: departmentName || departmentId, parentId: null, path: departmentName || departmentId });
    }

    const meta = parseDescription(entry.description);
    const managerDn = firstText(entry.manager);
    const managerName = managerDn.replace(/^cn=/i, '').split(',')[0].replace(/\\,/g, ',');
    employees.push({
      uid,
      employeeNumber,
      displayName,
      email: firstText(entry.mail),
      departmentId: departmentId || null,
      departmentName: departmentName || (departments.find(d => d.id === departmentId)?.name || ''),
      departmentPath: departments.find(d => d.id === departmentId)?.path || departmentName || '',
      managerUid: byDisplayName.get(managerName) || null,
      entryDate: meta.entryDate || meta.entry || '',
    });
  }

  return { employees, departments, syncedAt };
}

async function fetchSnapshot() {
  if (!config.ldap.url || !config.ldap.baseDn || !config.ldap.bindDn || !config.ldap.bindPassword) {
    throw new Error('目录配置不完整，请检查目录连接设置');
  }
  const peopleBaseDn = `${config.ldap.peopleOu},${config.ldap.baseDn}`;
  const groupsBaseDn = `${config.ldap.groupsOu},${config.ldap.baseDn}`;
  config.ldap.peopleBaseDn = peopleBaseDn;
  config.ldap.groupsBaseDn = groupsBaseDn;
  const clientOptions = {
    url: config.ldap.url,
    timeout: config.ldap.timeoutMs,
    connectTimeout: config.ldap.timeoutMs,
  };
  if (/^ldaps:/i.test(config.ldap.url)) {
    clientOptions.tlsOptions = { rejectUnauthorized: config.ldap.tlsRejectUnauthorized };
  }
  const client = new Client(clientOptions);
  try {
    await client.bind(config.ldap.bindDn, config.ldap.bindPassword);
    const [peopleResult, groupsResult] = await Promise.all([
      client.search(peopleBaseDn, {
        scope: 'sub', filter: config.ldap.employeeFilter,
        attributes: ['employeeNumber', 'displayName', 'cn', 'uid', 'mail', 'employeeType', 'departmentNumber', 'description', 'manager'],
        paged: { pageSize: 500 },
      }),
      client.search(groupsBaseDn, {
        scope: 'sub', filter: '(objectClass=posixGroup)',
        attributes: ['cn', 'memberUid', 'gidNumber', 'description'],
        paged: { pageSize: 500 },
      }),
    ]);
    return mapSnapshot(peopleResult.searchEntries, groupsResult.searchEntries, new Date().toISOString());
  } finally {
    await client.unbind().catch(() => {});
  }
}

async function syncDirectory() {
  const runId = db.beginSync();
  try {
    const snapshot = await fetchSnapshot();
    if (!snapshot.employees.length) throw new Error('目录查询成功，但没有找到在职员工，已拒绝覆盖本地快照');
    db.saveDirectory(snapshot);
    db.finishSync(runId, {
      status: 'success',
      employeesFound: snapshot.employees.length,
      departmentsFound: snapshot.departments.length,
    });
    return { ok: true, employees: snapshot.employees.length, departments: snapshot.departments.length, syncedAt: snapshot.syncedAt };
  } catch (error) {
    const message = String(error && error.message ? error.message : error);
    db.finishSync(runId, { status: 'failed', error: message });
    return { ok: false, error: message };
  }
}

module.exports = { parseDescription, parentPathFromDn, mapSnapshot, fetchSnapshot, syncDirectory };
