'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { anniversaryForYear, shiftWeekend, isLeapYear } = require('../src/anniversary');

test('leap-day anniversaries fall back to February 28 in non-leap years', () => {
  assert.equal(isLeapYear(2028), true);
  assert.equal(anniversaryForYear('2020-02-29', 2028).toISOString().slice(0, 10), '2028-02-29');
  assert.equal(anniversaryForYear('2020-02-29', 2027).toISOString().slice(0, 10), '2027-02-28');
});

test('weekend reminders move to the previous Friday', () => {
  assert.equal(shiftWeekend(new Date('2026-08-22T00:00:00Z')).toISOString().slice(0, 10), '2026-08-21');
  assert.equal(shiftWeekend(new Date('2026-08-23T00:00:00Z')).toISOString().slice(0, 10), '2026-08-21');
  assert.equal(shiftWeekend(new Date('2026-08-24T00:00:00Z')).toISOString().slice(0, 10), '2026-08-24');
});
