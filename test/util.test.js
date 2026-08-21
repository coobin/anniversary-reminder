'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseDate, formatDate } = require('../src/util');

test('parseDate rejects malformed or impossible dates', () => {
  assert.equal(parseDate('2020-02-29') instanceof Date, true);
  assert.equal(parseDate('2021-02-29'), null);
  assert.equal(parseDate('2021/02/01'), null);
});

test('formatDate uses Chinese month and day', () => {
  assert.match(formatDate('2026-08-21'), /8月21日/);
});
