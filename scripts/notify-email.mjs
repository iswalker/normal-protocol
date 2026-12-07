/* notify-email.mjs -- a tiny SMTP client (no dependency) for "something needs your attention" emails, and where its settings live.

   Settings come from the environment or from `.dev.vars` (git-ignored, the file that already holds the database token). Nothing is stored in the repo:
     NOTIFY_EMAIL    who gets the mail                                  (required)
     SMTP_USER       the account that sends it, e.g. a Gmail address    (required)
     SMTP_PASSWORD   its APP PASSWORD (Google Account > Security > 2-Step Verification > App passwords), not the sign-in password  (required)
     SMTP_HOST       default smtp.gmail.com        SMTP_PORT   default 465 (TLS from the first byte)        NOTIFY_FROM   default SMTP_USER

   sendMail never throws: it answers { ok, detail }. A plain (non-TLS) connection is refused unless the host is this computer (that is for the tests). */
import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.normalize(path.join(fileURLToPath(import.meta.url), '..', '..'));

export function parseVars(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) { const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*"?([^"]*?)"?\s*$/); if (m) out[m[1]] = m[2]; }
  return out;
}
// null when the three required settings are not all there
export function readConfig(env = process.env, devVarsPath = path.join(ROOT, '.dev.vars')) {
  let file = {}; try { file = parseVars(fs.readFileSync(devVarsPath, 'utf8')); } catch { /* none */ }
  const v = (k) => (env[k] || file[k] || '').trim();
  const cfg = { to: v('NOTIFY_EMAIL'), user: v('SMTP_USER'), password: v('SMTP_PASSWORD'), host: v('SMTP_HOST') || 'smtp.gmail.com', port: Number(v('SMTP_PORT')) || 465, from: v('NOTIFY_FROM') || v('SMTP_USER') };
  return cfg.to && cfg.user && cfg.password ? cfg : null;
}
export const missingSettings = (env = process.env, devVarsPath = path.join(ROOT, '.dev.vars')) => {
  let file = {}; try { file = parseVars(fs.readFileSync(devVarsPath, 'utf8')); } catch { /* none */ }
  return ['NOTIFY_EMAIL', 'SMTP_USER', 'SMTP_PASSWORD'].filter((k) => !(env[k] || file[k] || '').trim());
};

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const encHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + b64(s) + '?=');

export function buildMessage({ from, to, subject, text, now = new Date() }) {
  const body = b64(text).replace(/(.{76})/g, '$1\r\n');
  return [
    'From: ' + from, 'To: ' + to, 'Subject: ' + encHeader(subject), 'Date: ' + now.toUTCString().replace('GMT', '+0000'),
    'Message-ID: <' + now.getTime().toString(36) + '.' + Math.random().toString(36).slice(2) + '@normal-protocol>',
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', body,
  ].join('\r\n');
}

export async function sendMail(cfg, { subject, text }) {
  if (!cfg) return { ok: false, detail: 'email is not configured' };
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(cfg.host);
  if (cfg.secure === false && !local) return { ok: false, detail: 'refusing a non-TLS connection to ' + cfg.host };
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; try { socket.destroy(); } catch { /* closed */ } resolve(r); } };
    const socket = cfg.secure === false ? net.connect(cfg.port, cfg.host) : tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host });
    socket.setEncoding('utf8');
    socket.setTimeout(30000, () => finish({ ok: false, detail: 'SMTP timeout' }));
    socket.on('error', (e) => finish({ ok: false, detail: 'SMTP connection: ' + e.message }));
    let buf = ''; const replies = []; let waiting = null; let pending = [];
    const pump = () => {
      for (let i; (i = buf.indexOf('\r\n')) >= 0;) { pending.push(buf.slice(0, i)); buf = buf.slice(i + 2); const last = pending[pending.length - 1]; if (/^\d{3} /.test(last) || /^\d{3}$/.test(last)) { replies.push({ code: Number(last.slice(0, 3)), text: pending.join('\n') }); pending = []; } }
      if (waiting && replies.length) { const w = waiting; waiting = null; w(replies.shift()); }
    };
    socket.on('data', (d) => { buf += d; pump(); });
    const reply = () => new Promise((r) => { waiting = r; pump(); });
    const step = async (line, ok) => { if (line != null) socket.write(line + '\r\n'); const r = await reply(); if (!ok.includes(r.code)) throw new Error('SMTP said ' + r.text.split('\n').pop().slice(0, 120) + (line && !/^AUTH/i.test(line) ? '' : '')); return r; };
    (async () => {
      await step(null, [220]);
      await step('EHLO localhost', [250]);
      await step('AUTH PLAIN ' + b64('\0' + cfg.user + '\0' + cfg.password), [235]);
      await step('MAIL FROM:<' + cfg.from + '>', [250]);
      await step('RCPT TO:<' + cfg.to + '>', [250, 251]);
      await step('DATA', [354]);
      const msg = buildMessage({ from: cfg.from, to: cfg.to, subject, text }).replace(/\r\n\./g, '\r\n..').replace(/^\./, '..');
      await step(msg + '\r\n.', [250]);
      try { socket.write('QUIT\r\n'); } catch { /* ignore */ }
      finish({ ok: true, detail: 'sent to ' + cfg.to });
    })().catch((e) => finish({ ok: false, detail: String(e.message || e) }));
  });
}
