'use strict';

const nodemailer = require('nodemailer');
const config = require('./config');
const { escapeHtml, formatDate } = require('./util');

let transporter = null;
function getTransporter() {
  if (transporter) return transporter;
  if (!config.notify.host || !config.notify.user || !config.notify.password) return null;
  transporter = nodemailer.createTransport({
    host: config.notify.host,
    port: config.notify.port,
    secure: config.notify.secure,
    auth: { user: config.notify.user, pass: config.notify.password },
  });
  return transporter;
}

function configured() {
  return config.notify.dryRun || Boolean(getTransporter());
}

function digestHtml(owner, events) {
  const cards = events.map(event => `
    <tr>
      <td style="padding:13px 0;border-bottom:1px solid #e7e1d7">
        <strong style="color:#18243b;font-size:15px">${escapeHtml(event.employeeName)}</strong>
        <span style="color:#6c746f"> · ${escapeHtml(event.departmentName)}</span><br>
        <span style="color:#b45b44;font-weight:700">${escapeHtml(event.labelDate)} · ${event.anniversaryYears}周年</span>
        <span style="color:#6c746f"> · 提前${event.leadDays}天提醒</span>
      </td>
    </tr>
  `).join('');
  return `<!doctype html><html lang="zh-CN"><body style="margin:0;background:#f3efe7;font-family:Arial,'PingFang SC',sans-serif;color:#18243b">
    <div style="max-width:620px;margin:28px auto;padding:28px;background:#fffdf9;border:1px solid #e4dccf">
      <div style="font-size:11px;letter-spacing:.16em;color:#b45b44;font-weight:700">承心同行</div>
      <h1 style="margin:12px 0 6px;font-size:25px">${escapeHtml(owner.displayName)}，你关注的周年提醒</h1>
      <p style="margin:0 0 20px;color:#6c746f">提前准备一句祝福，或安排一次小小的庆祝。</p>
      <table style="width:100%;border-collapse:collapse">${cards}</table>
      <p style="margin:22px 0 0;color:#6c746f;font-size:12px">你可以在周年提醒页面调整关注范围、提前天数和周末发送规则。</p>
    </div></body></html>`;
}

async function sendDigest(owner, events) {
  if (!events.length) return { ok: true, dryRun: config.notify.dryRun };
  const subject = `【入职周年提醒】${events.length === 1 ? events[0].employeeName : `${events.length}位同事`}即将迎来周年`;
  const text = events.map(event => `${event.employeeName}｜${event.departmentName}｜${formatDate(event.anniversaryDate)}｜${event.anniversaryYears}周年｜提前${event.leadDays}天`).join('\n');
  if (config.notify.dryRun) {
    console.log(`[notify:dry-run] ${owner.email} ${subject}`);
    return { ok: true, dryRun: true, subject };
  }
  const mailer = getTransporter();
  if (!mailer) return { ok: false, error: 'SMTP 未配置' };
  try {
    await mailer.sendMail({ from: config.notify.from, to: owner.email, subject, text, html: digestHtml(owner, events) });
    return { ok: true, subject };
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error) };
  }
}

async function sendTest(owner) {
  if (config.notify.dryRun) {
    console.log(`[notify:dry-run] test ${owner.email}`);
    return { ok: true, dryRun: true };
  }
  const mailer = getTransporter();
  if (!mailer) return { ok: false, error: 'SMTP 未配置' };
  try {
    await mailer.sendMail({
      from: config.notify.from,
      to: owner.email,
      subject: '【入职周年提醒】测试邮件',
      text: '这是一封入职周年提醒测试邮件。',
      html: '<p>这是一封入职周年提醒测试邮件。SMTP 配置已生效。</p>',
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error) };
  }
}

module.exports = { configured, sendDigest, sendTest };
