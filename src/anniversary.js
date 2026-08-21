'use strict';

const config = require('./config');
const db = require('./db');
const {
  addDays, dateFromParts, daysBetween, formatDate, isoDate, localDateParts, parseDate,
} = require('./util');

function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function anniversaryForYear(entryDate, year) {
  const parsed = parseDate(entryDate);
  if (!parsed) return null;
  const month = parsed.getUTCMonth() + 1;
  const originalDay = parsed.getUTCDate();
  const day = month === 2 && originalDay === 29 && !isLeapYear(year) ? 28 : originalDay;
  return dateFromParts(year, month, day);
}

function departmentAncestors(departmentId, parents) {
  const ids = [];
  let current = departmentId;
  const seen = new Set();
  while (current && !seen.has(current)) {
    ids.push(current);
    seen.add(current);
    current = parents.get(current) || null;
  }
  return ids;
}

function shiftWeekend(date) {
  const day = date.getUTCDay();
  if (day === 6) return addDays(date, -1);
  if (day === 0) return addDays(date, -2);
  return date;
}

function selectedEmployees(ownerUid) {
  const targets = db.db.prepare('SELECT target_type AS type,target_id AS id,include_children AS includeChildren FROM subscriptions WHERE owner_uid=?').all(ownerUid);
  const employees = db.db.prepare('SELECT * FROM employees WHERE active=1 AND entry_date IS NOT NULL').all();
  const departments = db.db.prepare('SELECT id,parent_id FROM departments WHERE active=1').all();
  const parents = new Map(departments.map(d => [d.id, d.parent_id]));
  return employees.filter(employee => targets.some(target => {
    if (target.type === 'employee') return target.id === employee.uid;
    if (target.id === employee.department_id) return true;
    return Boolean(target.includeChildren) && departmentAncestors(employee.department_id, parents).includes(target.id);
  }));
}

function eventForEmployee(employee, targetYear) {
  const date = anniversaryForYear(employee.entry_date, targetYear);
  if (!date) return null;
  const entryYear = Number(String(employee.entry_date).slice(0, 4));
  const years = targetYear - entryYear;
  if (years < 1) return null;
  return {
    employeeUid: employee.uid,
    employeeName: employee.display_name,
    departmentName: employee.department_name || '未分配部门',
    anniversaryDate: isoDate(date),
    anniversaryYears: years,
    labelDate: formatDate(date),
  };
}

function upcomingForOwner(ownerUid, horizonDays = 30, now = new Date()) {
  const parts = localDateParts(now, config.timezone);
  const today = dateFromParts(parts.year, parts.month, parts.day);
  const end = addDays(today, Math.max(1, Math.min(366, Number(horizonDays) || 30)));
  const employees = selectedEmployees(ownerUid);
  const events = [];
  for (const employee of employees) {
    for (const year of [parts.year, parts.year + 1]) {
      const event = eventForEmployee(employee, year);
      if (!event) continue;
      const date = parseDate(event.anniversaryDate);
      if (date < today || date > end) continue;
      events.push({ ...event, daysUntil: daysBetween(today, date) });
    }
  }
  return events.sort((a, b) => a.anniversaryDate.localeCompare(b.anniversaryDate) || a.employeeName.localeCompare(b.employeeName, 'zh-CN'));
}

function reminderCandidates(ownerUid, now = new Date()) {
  const prefs = db.getPreferences(ownerUid);
  const parts = localDateParts(now, prefs.timezone || config.timezone);
  const today = dateFromParts(parts.year, parts.month, parts.day);
  const events = upcomingForOwner(ownerUid, 45, now);
  const candidates = [];
  for (const event of events) {
    const eventDate = parseDate(event.anniversaryDate);
    for (const leadDays of prefs.leadDays) {
      let sendDate = addDays(eventDate, -leadDays);
      if (prefs.weekendRule === 'friday') sendDate = shiftWeekend(sendDate);
      if (isoDate(sendDate) !== isoDate(today)) continue;
      candidates.push({
        ...event,
        leadDays,
        eventKey: `${ownerUid}|${event.employeeUid}|${event.anniversaryDate}|${leadDays}`,
      });
    }
  }
  return candidates;
}

module.exports = {
  isLeapYear,
  anniversaryForYear,
  shiftWeekend,
  upcomingForOwner,
  reminderCandidates,
};
