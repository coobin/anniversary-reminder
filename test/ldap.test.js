'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mapSnapshot, parseDescription } = require('../src/ldap');

test('LDAP descriptions preserve entry date and department identity', () => {
  assert.deepEqual(parseDescription(['entryDate:2020-02-29', 'departmentId=dept-1']), { entryDate: '2020-02-29', departmentId: 'dept-1' });
  const snapshot = mapSnapshot([
    {
      uid: 'demo-user', employeeNumber: 'E001', displayName: 'Demo User', mail: 'demo@example.com',
      employeeType: 'active', departmentNumber: 'dept-1', description: 'entryDate:2020-02-29', manager: '',
    },
  ], [
    { dn: 'cn=Engineering,ou=groups,dc=example,dc=com', cn: 'Engineering', memberUid: ['demo-user'], description: ['departmentId=dept-1', 'parentDepartmentId='] },
  ], '2026-08-21T00:00:00.000Z');
  assert.equal(snapshot.employees[0].entryDate, '2020-02-29');
  assert.equal(snapshot.employees[0].departmentName, 'Engineering');
  assert.equal(snapshot.departments[0].id, 'dept-1');
});

test('legacy metadata keys remain compatible', () => {
  const snapshot = mapSnapshot([
    {
      uid: 'legacy-user', employeeNumber: 'E002', displayName: 'Legacy User', mail: 'legacy@example.com',
      employeeType: 'active', departmentNumber: 'dept-legacy', description: 'entry:2021-03-01', manager: '',
    },
  ], [
    { dn: 'cn=Legacy,ou=groups,dc=example,dc=com', cn: 'Legacy', memberUid: ['legacy-user'], description: ['xrxsDepartmentId=dept-legacy'] },
  ]);
  assert.equal(snapshot.employees[0].entryDate, '2021-03-01');
  assert.equal(snapshot.departments[0].id, 'dept-legacy');
});
