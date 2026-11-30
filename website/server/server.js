#!/usr/bin/env node
/* Gatewarden account server. No dependencies: Node 18+ only.
   Run:  node server.js      (listens on 127.0.0.1:8787; nginx forwards /api/ to it)
   Data: ./data/users.json   (override with GW_DATA_DIR). Passwords are stored as scrypt hashes, never in clear.

   API (JSON in, JSON out):
     POST /api/register {username, password, name}  -> {token, user}
     POST /api/login    {username, password}        -> {token, user}
     POST /api/logout                               (Authorization: Bearer <token>)
     GET  /api/me                                   -> {user}
     POST /api/name     {name}                      -> {user}
     GET  /api/save                                 -> {save, savedAt}
     PUT  /api/save     {save}                      -> {savedAt}
   user = {id:"GW-123456", username, name, created} */
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const PORT = +process.env.GW_PORT || 8787;
const HOST = process.env.GW_HOST || '127.0.0.1';
const DIR = process.env.GW_DATA_DIR || path.join(__dirname, 'data');
const FILE = path.join(DIR, 'users.json');
const TOKEN_DAYS = 60, MAX_SAVE = 400 * 1024, MAX_BODY = 450 * 1024;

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
function hashPw(pw, salt) { return crypto.scryptSync(pw, salt, 32).toString('hex'); }
function newId() { for (;;) { const id = 'GW-' + String(crypto.randomInt(100000, 1000000)); if (!DB.ids[id]) return id; } }
function pub(u) { return { id: u.id, username: u.username, name: u.name, created: u.created }; }
function cleanName(s) { return String(s || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16); }
function issue(u) {
  const t = crypto.randomBytes(32).toString('hex');
  DB.tokens[sha(t)] = { u: u.username, exp: Date.now() + TOKEN_DAYS * 864e5 };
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

// simple per-address limits: 12 login/register attempts per 10 minutes, 240 requests per minute
const hits = new Map();
function limited(ip, kind, max, windowMs) {
  const key = kind + ':' + ip, now = Date.now(), a = (hits.get(key) || []).filter(t => now - t < windowMs);
  a.push(now); hits.set(key, a);
  return a.length > max;
}
setInterval(() => { const now = Date.now(); for (const [k, a] of hits) if (!a.length || now - a[a.length - 1] > 6e5) hits.delete(k); for (const k in DB.tokens) if (DB.tokens[k].exp < now) delete DB.tokens[k]; }, 6e5).unref();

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
    if (req.method === 'GET' && url === '/api/health') return send(res, 200, { ok: true });

    if (req.method === 'POST' && (url === '/api/register' || url === '/api/login')) {
      if (limited(ip, 'auth', 12, 6e5)) return send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
      const b = await readBody(req);
      const username = String(b.username || '').trim().toLowerCase(), password = String(b.password || '');
      if (!/^[a-z0-9_]{3,20}$/.test(username)) return send(res, 400, { error: 'Username: 3-20 letters, numbers or _' });
      if (password.length < 6 || password.length > 100) return send(res, 400, { error: 'Password: at least 6 characters' });
      if (url === '/api/register') {
        if (DB.users[username]) return send(res, 409, { error: 'That username is taken' });
        const salt = crypto.randomBytes(16).toString('hex');
        const u = { id: newId(), username, name: cleanName(b.name) || username, salt, hash: hashPw(password, salt), created: Date.now(), save: null, savedAt: 0 };
        DB.users[username] = u; DB.ids[u.id] = username;
        const token = issue(u); persist();
        return send(res, 200, { token, user: pub(u) });
      }
      const u = DB.users[username];
      const ok = u && crypto.timingSafeEqual(Buffer.from(hashPw(password, u.salt), 'hex'), Buffer.from(u.hash, 'hex'));
      if (!ok) return send(res, 401, { error: 'Wrong username or password' });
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
server.listen(PORT, HOST, () => console.log(`Gatewarden account server on http://${HOST}:${PORT}  (data: ${FILE})`));
