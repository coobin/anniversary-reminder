'use strict';

function firstText(value) {
  const item = Array.isArray(value) ? value[0] : value;
  if (Buffer.isBuffer(item)) return item.toString('utf8').trim();
  return item == null ? '' : String(item).trim();
}

function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value.map(firstText).filter(Boolean) : [firstText(value)].filter(Boolean);
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

function parseDate(value) {
  const text = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const [year, month, day] = text.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? date
    : null;
}

function addDays(date, days) {
  const result = new Date(date.getTime());
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

function daysBetween(from, to) {
  return Math.round((to.getTime() - from.getTime()) / 86400000);
}

function formatDate(value) {
  const date = parseDate(value) || value;
  if (!(date instanceof Date)) return String(value || '');
  return new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', timeZone: 'UTC' }).format(date);
}

function localDateParts(now = new Date(), timezone = 'Asia/Shanghai') {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now).reduce((out, p) => { out[p.type] = p.value; return out; }, {});
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day) };
}

function localHourMinute(now = new Date(), timezone = 'Asia/Shanghai') {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).reduce((out, p) => { out[p.type] = p.value; return out; }, {});
  return { hour: Number(parts.hour), minute: Number(parts.minute) };
}

function dateFromParts(year, month, day) {
  return new Date(Date.UTC(year, month - 1, day));
}

module.exports = {
  firstText,
  asArray,
  escapeHtml,
  isoDate,
  parseDate,
  addDays,
  daysBetween,
  formatDate,
  localDateParts,
  localHourMinute,
  dateFromParts,
};
