#!/usr/bin/env node
/* Gatewarden account server. No dependencies: Node 18+ only.
   Run:  node server.js      (listens on 127.0.0.1:8787; nginx forwards /api/ to it)
   Data: ./data/users.json   (override with GW_DATA_DIR).

   Players create an account with email + password; a 6-digit code sent to the email confirms it once.
   After that they log in with email + password. The code is used again only for a forgotten password.
   Sending needs an SMTP mailbox (port 465, TLS). The owner uses support@gatewarden.fun on Hostinger
   (GW_SMTP_HOST=smtp.hostinger.com, the mailbox password); Gmail with an App Password also works:
     GW_SMTP_USER=yourgame@gmail.com   GW_SMTP_PASS=<16-letter app password>
     GW_SMTP_HOST=smtp.gmail.com  GW_SMTP_PORT=465  GW_MAIL_NAME=Gatewarden
     GW_EMAIL_DOMAINS=gmail.com,googlemail.com   (which addresses may register; "*" = any)
   Test sending:  node server.js --test-mail someone@gmail.com

   API (JSON in, JSON out):
     GET  /api/health                    -> {ok, mail}      mail=false until SMTP is configured
     POST /api/otp      {email, password, mode}  -> {ok}    mode "register" or "reset"; sends the code
     POST /api/verify   {email, code}    -> {token, user, isNew}   creates the account / sets the new password
     POST /api/login    {email, password} -> {token, user}
     POST /api/logout                    (Authorization: Bearer <token>)
     GET  /api/me                        -> {user}
     POST /api/name     {name}           -> {user}
     GET  /api/save                      -> {save, savedAt}
     PUT  /api/save     {save}           -> {savedAt}
   user = {id:"GW-123456", email, name, created} */
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), tls = require('tls');

const PORT = +process.env.GW_PORT || 8787;
const HOST = process.env.GW_HOST || '127.0.0.1';
const DIR = process.env.GW_DATA_DIR || path.join(__dirname, 'data');
const FILE = path.join(DIR, 'users.json');
const TOKEN_DAYS = 60, MAX_SAVE = 400 * 1024, MAX_BODY = 450 * 1024;
const OTP_MIN = 10, OTP_TRIES = 5, OTP_WAIT = 60e3, OTP_PER_HOUR = 5;
const SMTP = {
  host: process.env.GW_SMTP_HOST || 'smtp.gmail.com', port: +process.env.GW_SMTP_PORT || 465,
  user: (process.env.GW_SMTP_USER || '').trim(), pass: /gmail\.com$/i.test(process.env.GW_SMTP_HOST || 'smtp.gmail.com') ? (process.env.GW_SMTP_PASS || '').replace(/\s+/g, '') : (process.env.GW_SMTP_PASS || ''),
  name: (process.env.GW_MAIL_NAME || 'Gatewarden').replace(/[^\w .-]/g, '')
};
const MAIL_ON = !!(SMTP.user && SMTP.pass);
const DOMAINS = (process.env.GW_EMAIL_DOMAINS || 'gmail.com,googlemail.com').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);

/* ---------- mail: a minimal SMTP client over TLS (AUTH LOGIN) ---------- */
function sendMail(to, subject, text) {
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host: SMTP.host, port: SMTP.port, servername: SMTP.host });
    let buf = '', step = 0, done = false;
    const b64 = s => Buffer.from(s, 'utf8').toString('base64');
    const body = [
      `From: ${SMTP.name} <${SMTP.user}>`, `To: <${to}>`, `Subject: ${subject}`,
      `Date: ${new Date().toUTCString()}`, `Message-ID: <${crypto.randomBytes(12).toString('hex')}@${SMTP.user.split('@')[1] || 'gatewarden'}>`,
      'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
      (b64(text).match(/.{1,76}/g) || []).join('\r\n')
    ].join('\r\n');
    const script = [
      [220, () => `EHLO gatewarden`], [250, () => 'AUTH LOGIN'], [334, () => b64(SMTP.user)], [334, () => b64(SMTP.pass)],
      [235, () => `MAIL FROM:<${SMTP.user}>`], [250, () => `RCPT TO:<${to}>`], [250, () => 'DATA'], [354, () => body + '\r\n.'], [250, () => 'QUIT']
    ];
    const fail = m => { if (done) return; done = true; sock.destroy(); reject(new Error(m)); };
    sock.setTimeout(15000, () => fail('mail server timed out'));
    sock.on('error', e => fail(e.message));
    sock.on('close', () => fail('mail server closed the connection'));
    sock.on('data', d => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (/^\d{3}-/.test(line)) continue;                       // multi-line reply, wait for the last line
        const code = +line.slice(0, 3), st = script[step];
        if (!st) return;
        if (code !== st[0]) return fail((step === 4 ? 'mail login refused (check the email address and its password). ' : '') + 'Mail server said: ' + line.slice(0, 160));
        sock.write(st[1]() + '\r\n'); step++;
        if (step === script.length) { done = true; resolve(); sock.end(); }
      }
    });
  });
}
function codeMail(code) {
  return {
    subject: `${code} is your Gatewarden code`,
    text: `Your Gatewarden login code is: ${code}\n\nIt works for ${OTP_MIN} minutes. If you did not ask for it, ignore this email.\n\n` +
      `Kode masuk Gatewarden kamu: ${code}\nBerlaku ${OTP_MIN} menit. Kalau kamu tidak memintanya, abaikan email ini.\n\nhttps://gatewarden.fun`
  };
}

if (process.argv[2] === '--test-mail') {
  const to = String(process.argv[3] || '').trim().toLowerCase();
  if (!MAIL_ON) { console.log('FAILED: GW_SMTP_USER / GW_SMTP_PASS are not set'); process.exit(1); }
  const m = codeMail('123456');
  sendMail(to, 'Gatewarden test: ' + m.subject, 'This is a test. Email sending works.\n\n' + m.text)
    .then(() => { console.log('OK: test email sent to ' + to); process.exit(0); })
    .catch(e => { console.log('FAILED: ' + e.message); process.exit(1); });
  return;
}

/* ---------- storage ---------- */
fs.mkdirSync(DIR, { recursive: true });
let DB = { users: {}, ids: {}, tokens: {} };
try { DB = Object.assign(DB, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) { /* first start */ }
let dirty = false, writing = false;
function persist() {
  if (writing) { dirty = true; return; }
  writing = true; dirty = false;
  const tmp = FILE + '.tmp';
  fs.writeFile(tmp, JSON.stringify(DB), { mode: 0o600 }, err => {
    if (err) { writing = false; console.error('save failed', err.message); return; }
    fs.rename(tmp, FILE, () => { writing = false; if (dirty) persist(); });
  });
}

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
const pwOk = p => typeof p === 'string' && p.length >= 8 && p.length <= 100;
function newId() { for (;;) { const id = 'GW-' + String(crypto.randomInt(100000, 1000000)); if (!DB.ids[id]) return id; } }
function pub(u) { return { id: u.id, email: u.email, name: u.name, created: u.created }; }
function cleanName(s) { return String(s || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16); }
function cleanEmail(s) {
  const e = String(s || '').trim().toLowerCase();
  return /^[a-z0-9._%+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(e) && e.length <= 120 ? e : '';
}
const domainOk = e => DOMAINS.includes('*') || DOMAINS.includes(e.split('@')[1]);
function issue(u) {
  const t = crypto.randomBytes(32).toString('hex');
  DB.tokens[sha(t)] = { u: u.email, exp: Date.now() + TOKEN_DAYS * 864e5 };
  return t;
}
function auth(req) {
  const m = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '');
  if (!m) return null;
  const k = sha(m[1]), t = DB.tokens[k];
  if (!t) return null;
  if (t.exp < Date.now()) { delete DB.tokens[k]; persist(); return null; }
  const u = DB.users[t.u];
  return u ? { u, k } : null;
}

/* codes live in memory only: {hash, exp, tries, sent:[times]} per email */
const OTP = new Map();
const hits = new Map();
function limited(ip, kind, max, windowMs) {
  const key = kind + ':' + ip, now = Date.now(), a = (hits.get(key) || []).filter(t => now - t < windowMs);
  a.push(now); hits.set(key, a);
  return a.length > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, a] of hits) if (!a.length || now - a[a.length - 1] > 36e5) hits.delete(k);
  for (const [k, o] of OTP) if (o.exp < now && (!o.sent.length || now - o.sent[o.sent.length - 1] > 36e5)) OTP.delete(k);
  for (const k in DB.tokens) if (DB.tokens[k].exp < now) delete DB.tokens[k];
}, 6e5).unref();

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let n = 0; const parts = [];
    req.on('data', c => { n += c.length; if (n > MAX_BODY) { reject(new Error('too large')); req.destroy(); } else parts.push(c); });
    req.on('end', () => { if (!parts.length) return resolve({}); try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8'))); } catch (e) { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const ip = (req.headers['x-real-ip'] || req.socket.remoteAddress || '').toString();
  const url = (req.url || '').split('?')[0].replace(/\/+$/, '');
  try {
    if (limited(ip, 'all', 240, 6e4)) return send(res, 429, { error: 'Too many requests. Try again in a minute.' });
    if (req.method === 'GET' && url === '/api/health') return send(res, 200, { ok: true, mail: MAIL_ON });

    if (req.method === 'POST' && url === '/api/otp') {
      if (!MAIL_ON) return send(res, 503, { error: 'Login is not available yet' });
      const b = await readBody(req), email = cleanEmail(b.email), mode = b.mode === 'reset' ? 'reset' : 'register';
      if (!email) return send(res, 400, { error: 'Type a valid email address' });
      if (!domainOk(email)) return send(res, 400, { error: 'Please use a Gmail address (name@gmail.com)' });
      if (!pwOk(b.password)) return send(res, 400, { error: 'Password: at least 8 characters' });
      const had = DB.users[email];
      if (mode === 'register' && had && had.hash) return send(res, 409, { error: 'This email already has an account. Log in instead.' });
      if (mode === 'reset' && !had) return send(res, 404, { error: 'No account uses this email. Create one first.' });
      const now = Date.now(), o = OTP.get(email) || { sent: [] };
      o.sent = o.sent.filter(t => now - t < 36e5);
      if (o.sent.length && now - o.sent[o.sent.length - 1] < OTP_WAIT) return send(res, 429, { error: 'A code was just sent. Wait a minute before asking again.' });
      if (o.sent.length >= OTP_PER_HOUR || limited(ip, 'otp', 12, 36e5)) return send(res, 429, { error: 'Too many codes requested. Try again in an hour.' });
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0'), m = codeMail(code);
      try { await sendMail(email, m.subject, m.text); }
      catch (e) { console.error('mail failed:', e.message); return send(res, 502, { error: 'Could not send the email. Try again in a moment.' }); }
      o.salt = crypto.randomBytes(16).toString('hex'); o.pw = hashPw(b.password, o.salt);   // applied when the code is confirmed
      o.hash = sha(email + ':' + code); o.exp = now + OTP_MIN * 6e4; o.tries = 0; o.sent.push(now); OTP.set(email, o);
      return send(res, 200, { ok: true });
    }

    if (req.method === 'POST' && url === '/api/verify') {
      if (limited(ip, 'auth', 30, 6e5)) return send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
      const b = await readBody(req), email = cleanEmail(b.email), code = String(b.code || '').replace(/\D/g, '');
      const o = email && OTP.get(email);
      if (!o || !o.hash || o.exp < Date.now()) return send(res, 400, { error: 'That code has expired. Ask for a new one.' });
      if (++o.tries > OTP_TRIES) { o.hash = null; return send(res, 400, { error: 'Too many wrong tries. Ask for a new code.' }); }
      if (code.length !== 6 || !crypto.timingSafeEqual(Buffer.from(sha(email + ':' + code)), Buffer.from(o.hash))) return send(res, 400, { error: 'Wrong code. Check the email and try again.' });
      o.hash = null;
      let u = DB.users[email], isNew = false;
      if (!u) {
        isNew = true;
        u = { id: newId(), email, name: '', created: Date.now(), save: null, savedAt: 0 };
        u.name = 'Warden ' + u.id.slice(3);
        DB.users[email] = u; DB.ids[u.id] = email;
      }
      if (o.pw) {
        u.salt = o.salt; u.hash = o.pw; o.pw = o.salt = null;
        for (const k in DB.tokens) if (DB.tokens[k].u === email) delete DB.tokens[k];   // a new password logs other devices out
      }
      const token = issue(u); persist();
      return send(res, 200, { token, user: pub(u), isNew });
    }

    if (req.method === 'POST' && url === '/api/login') {
      if (limited(ip, 'auth', 30, 6e5)) return send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
      const b = await readBody(req), email = cleanEmail(b.email), pw = String(b.password || '');
      if (!email || !pw || pw.length > 100) return send(res, 401, { error: 'Wrong email or password' });
      if (limited(email, 'pw', 10, 9e5)) return send(res, 429, { error: 'Too many attempts. Try again in 15 minutes.' });
      const u = DB.users[email];
      if (!u) return send(res, 404, { error: 'This email has no account yet. Create one.', code: 'noaccount' });
      if (u && !u.hash) return send(res, 401, { error: 'This account has no password yet. Use "Forgot password" to set one.' });
      const ok = u && crypto.timingSafeEqual(Buffer.from(hashPw(pw, u.salt), 'hex'), Buffer.from(u.hash, 'hex'));
      if (!ok) return send(res, 401, { error: 'Wrong password. Try again, or use "Forgot password".' });
      const token = issue(u); persist();
      return send(res, 200, { token, user: pub(u) });
    }

    const a = auth(req);
    if (!a) return send(res, 401, { error: 'Please log in again' });
    const u = a.u;
    if (req.method === 'GET' && url === '/api/me') return send(res, 200, { user: pub(u) });
    if (req.method === 'POST' && url === '/api/logout') { delete DB.tokens[a.k]; persist(); return send(res, 200, { ok: true }); }
    if (req.method === 'POST' && url === '/api/name') {
      const name = cleanName((await readBody(req)).name);
      if (name.length < 2) return send(res, 400, { error: 'Name: 2-16 characters' });
      u.name = name; persist();
      return send(res, 200, { user: pub(u) });
    }
    if (req.method === 'GET' && url === '/api/save') return send(res, 200, { save: u.save, savedAt: u.savedAt });
    if (req.method === 'PUT' && url === '/api/save') {
      const b = await readBody(req);
      if (typeof b.save !== 'string' || b.save.length > MAX_SAVE) return send(res, 400, { error: 'Save is missing or too large' });
      try { JSON.parse(b.save); } catch (e) { return send(res, 400, { error: 'Save is not valid' }); }
      u.save = b.save; u.savedAt = Date.now(); persist();
      return send(res, 200, { savedAt: u.savedAt });
    }
    return send(res, 404, { error: 'Not found' });
  } catch (e) {
    return send(res, e.message === 'too large' ? 413 : 400, { error: e.message === 'too large' ? 'Request too large' : 'Bad request' });
  }
});
server.listen(PORT, HOST, () => console.log(`Gatewarden account server on http://${HOST}:${PORT}  (data: ${FILE}, email ${MAIL_ON ? 'from ' + SMTP.user : 'NOT configured'})`));
