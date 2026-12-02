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
     POST /api/score    {wave, kills, hero, won}   best run for the ranking (reported by the game, so not cheat-proof)
     GET  /api/board?range=week|all      -> {top, me, players}
     GET  /api/shop                      -> {pay, sale, products}     price / was in US dollars, idr = Rupiah charged
     POST /api/buy      {product}        -> {order, url}              opens a Midtrans payment page
     POST /api/pay/midtrans              (Midtrans calls this; checked by signature)
     GET  /api/grants                    -> {grants}                  paid items the game has not collected yet
     POST /api/claim    {ids}            -> {claimed}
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
/* ---------- shop: products, sale, payment (Midtrans Snap) ----------
   Prices are in US dollars (owner's choice) and live here, not in the game, so a player cannot change what they pay.
   Midtrans only charges Rupiah, so the charge is the dollar price x GW_USD_IDR (Rupiah per dollar, default 16500;
   the owner should keep it near the real rate). The shop shows both the dollar price and the Rupiah that will be charged.
   GW_MIDTRANS_SERVER_KEY turns payments on (GW_MIDTRANS_PROD=1 for the live key, otherwise the sandbox).
   GW_SALE_UNTIL (a date such as 2026-12-31, or "off") ends the launch sale: the sale price is charged until that
   date and the normal price comes back by itself afterwards.
   In the Midtrans dashboard set the payment notification URL to  <site>/api/pay/midtrans */
const PAY = {
  key: (process.env.GW_MIDTRANS_SERVER_KEY || '').trim(), prod: process.env.GW_MIDTRANS_PROD === '1',
  url: (process.env.GW_MIDTRANS_URL || '').replace(/\/+$/, ''), site: (process.env.GW_SITE_URL || 'https://gatewarden.fun').replace(/\/+$/, '')
};
/* PayPal (Orders v2): charges US dollars directly, so no Rupiah conversion. Used instead of Midtrans whenever both of
   GW_PAYPAL_CLIENT_ID and GW_PAYPAL_SECRET are set (GW_PAYPAL_LIVE=1 for real money, otherwise the sandbox).
   Flow: /api/buy creates a PayPal order and returns its approval page; PayPal sends the buyer back to
   /api/pay/paypal/return, where this server captures the money itself and only then grants the items. */
const PP = { id: (process.env.GW_PAYPAL_CLIENT_ID || '').trim(), secret: (process.env.GW_PAYPAL_SECRET || '').trim(), live: process.env.GW_PAYPAL_LIVE === '1', url: (process.env.GW_PAYPAL_URL || '').replace(/\/+$/, '') };
const PP_ON = !!(PP.id && PP.secret), PP_BASE = PP.url || (PP.live ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com');
let PP_TOK = { v: '', exp: 0 };
async function ppToken() {
  if (PP_TOK.v && Date.now() < PP_TOK.exp) return PP_TOK.v;
  const r = await fetch(PP_BASE + '/v1/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from(PP.id + ':' + PP.secret).toString('base64') }, body: 'grant_type=client_credentials' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('PayPal login failed: ' + JSON.stringify(j).slice(0, 200));
  PP_TOK = { v: j.access_token, exp: Date.now() + Math.max(60, (j.expires_in || 300) - 60) * 1000 };
  return PP_TOK.v;
}
async function ppCreate(order, p) {
  const r = await fetch(PP_BASE + '/v2/checkout/orders', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await ppToken(), 'PayPal-Request-Id': order.id },
    body: JSON.stringify({
      intent: 'CAPTURE',
      purchase_units: [{ reference_id: order.id, custom_id: order.id, description: ('Gatewarden ' + p.name).slice(0, 120), amount: { currency_code: 'USD', value: order.usd.toFixed(2) } }],
      payment_source: { paypal: { experience_context: { brand_name: 'Gatewarden', landing_page: (process.env.GW_PAYPAL_LANDING || 'GUEST_CHECKOUT'), user_action: 'PAY_NOW', shipping_preference: 'NO_SHIPPING', return_url: PAY.site + '/api/pay/paypal/return?o=' + order.id, cancel_url: PAY.site + '/play' } } }
    })
  });
  const j = await r.json().catch(() => ({}));
  const link = (j.links || []).find(l => l.rel === 'payer-action' || l.rel === 'approve');
  if (!r.ok || !j.id || !link) throw new Error('PayPal said: ' + JSON.stringify(j).slice(0, 300));
  order.pp = j.id; return link.href;
}
async function ppCapture(o) {                 // true only when PayPal confirms the full dollar amount was captured
  const r = await fetch(PP_BASE + '/v2/checkout/orders/' + encodeURIComponent(o.pp) + '/capture', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await ppToken(), 'PayPal-Request-Id': o.id + '-c' } });
  const j = await r.json().catch(() => ({}));
  const cap = (((j.purchase_units || [])[0] || {}).payments || {}).captures || [];
  const ok = j.status === 'COMPLETED' && cap.some(c => c.status === 'COMPLETED' && c.amount && c.amount.currency_code === 'USD' && Math.abs(parseFloat(c.amount.value) - o.usd) < 0.005);
  if (!ok) console.error('paypal capture not completed:', o.id, JSON.stringify(j).slice(0, 300));
  return ok;
}
const PAY_ON = !!PAY.key || PP_ON;
// The launch sale runs until GW_SALE_UNTIL (default 2026-12-31, Jakarta time; "off" = no sale). Each product has its normal
// price (usd) and its sale price (sale); the sale price is what is charged while the sale runs.
const SALE = { until: (process.env.GW_SALE_UNTIL || '').trim().toLowerCase() === 'off' ? 0 : (Date.parse((process.env.GW_SALE_UNTIL || '2026-12-31').trim() + 'T23:59:59+07:00') || 0) };
const ALL = ['captain', 'ranger', 'shade', 'arcanist', 'warden'];
const PRODUCTS = [
  { id: 'd100', name: 'Diamond Pouch', gems: 250, usd: 5.99, sale: 3.99, tier: 0, heroes: [] },
  { id: 's', name: 'Starter Bundle', gems: 600, usd: 9.99, sale: 6.99, tier: 0, heroes: ['captain', 'ranger'] },
  { id: 'm', name: 'Hero Bundle', gems: 1500, usd: 19.99, sale: 13.99, tier: 0, heroes: ALL, tag: 'POPULAR' },
  { id: 'l', name: 'Legend Bundle', gems: 4000, usd: 49.99, sale: 27.99, tier: 2, heroes: ALL, tag: 'BEST VALUE' },
  /* Gate Membership: 30 days, bought again by hand (no automatic renewal). The game gives the daily Diamonds and perks while it runs. */
  { id: 'vip', name: 'Gate Membership', gems: 100, usd: 6.99, tier: 0, heroes: [], vip: 30 }
];
const saleOn = () => Date.now() < SALE.until;
const USD_IDR = Math.max(1000, Math.round(+process.env.GW_USD_IDR || 16500));
const priceOf = p => saleOn() && p.sale ? p.sale : p.usd;                                                  // dollars
const idrOf = usd => Math.round(usd * USD_IDR / 100) * 100;                                                // Rupiah charged
async function snapCreate(order, u, p) {
  const base = PAY.url || (PAY.prod ? 'https://app.midtrans.com' : 'https://app.sandbox.midtrans.com');
  const r = await fetch(base + '/snap/v1/transactions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Basic ' + Buffer.from(PAY.key + ':').toString('base64') },
    body: JSON.stringify({
      transaction_details: { order_id: order.id, gross_amount: order.amount },
      item_details: [{ id: p.id, price: order.amount, quantity: 1, name: ('Gatewarden ' + p.name).slice(0, 50) }],
      customer_details: { email: u.email, first_name: u.name },
      callbacks: { finish: PAY.site + '/play?paid=' + order.id }
    })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.redirect_url) throw new Error('payment provider said: ' + JSON.stringify(j).slice(0, 200));
  return j.redirect_url;
}
function grantOrder(o) {                      // runs once per order, however often the provider repeats its notice
  if (o.status === 'paid') return;
  const u = DB.users[o.user], p = PRODUCTS.find(x => x.id === o.product);
  o.status = 'paid'; o.paidAt = Date.now();
  if (u && p) { u.grants = u.grants || []; u.grants.push({ id: o.id, product: p.id, name: p.name, gems: p.gems, tier: p.tier, heroes: p.heroes, vip: p.vip || 0, claimed: false }); }
}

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
let DB = { users: {}, ids: {}, tokens: {}, orders: {} };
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

/* Owner's gift: node server.js --gift GW-123456 5000  adds Diamonds to one account as a grant the game collects on its
   next visit. Run it through gift.sh, which stops the service first (the running service keeps the data in memory). */
if (process.argv[2] === '--gift') {
  const id = String(process.argv[3] || '').trim().toUpperCase(), isVip = String(process.argv[4] || '').toLowerCase() === 'vip', n = isVip ? 0 : Math.floor(+process.argv[4]);
  const u = Object.values(DB.users).find(x => x && x.id === id);
  if (!u) { console.log('FAILED: no account with ID ' + id); process.exit(1); }
  if (isVip) { u.grants = u.grants || []; u.grants.push({ id: 'gift_' + Date.now().toString(36), product: 'gift', name: 'Gate Membership', gems: 0, tier: 0, heroes: [], vip: 30, claimed: false });
    fs.writeFileSync(FILE + '.tmp', JSON.stringify(DB), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE);
    console.log('OK: 30 days of Gate Membership are waiting for ' + u.name + ' (' + id + ').'); process.exit(0); }
  if (!(n > 0) || n > 100000000) { console.log('FAILED: give a number of Diamonds between 1 and 100000000'); process.exit(1); }
  u.grants = u.grants || []; u.grants.push({ id: 'gift_' + Date.now().toString(36), product: 'gift', name: 'Gift', gems: n, tier: 0, heroes: [], claimed: false });
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(DB), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE);
  console.log('OK: ' + n + ' Diamonds are waiting for ' + u.name + ' (' + id + '). They arrive the next time that player opens the game.'); process.exit(0);
}

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
// the ranking week starts on Monday 00:00 Jakarta time
function weekKey(t) { const d = new Date((t || Date.now()) + 7 * 36e5), day = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - day); return d.toISOString().slice(0, 10); }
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
  const url = (req.url || '').split('?')[0].replace(/\/+$/, ''), query = (req.url || '').split('?')[1] || '';
  try {
    if (limited(ip, 'all', 240, 6e4)) return send(res, 429, { error: 'Too many requests. Try again in a minute.' });
    if (req.method === 'GET' && url === '/api/health') return send(res, 200, { ok: true, mail: MAIL_ON, pay: PAY_ON });
    if (req.method === 'GET' && url === '/api/board') {                    // ranking: best wave, then most kills; this week or all time
      const wk = /(^|&)range=all(&|$)/.test(query) ? null : weekKey(), me = auth(req), rows = [];
      for (const k in DB.users) { const u = DB.users[k], b = u.best && (wk ? (u.best.wk && u.best.wk.key === wk ? u.best.wk : null) : u.best.all); if (b) rows.push({ name: u.name, id: u.id, wave: b.wave, kills: b.kills, hero: b.hero, won: !!b.won }); }
      rows.sort((a, b) => b.wave - a.wave || b.kills - a.kills);
      rows.forEach((r, i) => { r.rank = i + 1; });
      const mine = me ? rows.find(r => r.id === me.u.id) || null : null;
      return send(res, 200, { range: wk ? 'week' : 'all', players: rows.length, top: rows.slice(0, 50), me: mine });
    }
    if (req.method === 'GET' && url === '/api/shop') return send(res, 200, {
      pay: PAY_ON, sale: saleOn() ? { pct: Math.max(...PRODUCTS.map(p => p.sale ? Math.round((1 - p.sale / p.usd) * 100) : 0)), until: SALE.until } : null,
      products: PRODUCTS.map(p => ({ id: p.id, name: p.name, gems: p.gems, tier: p.tier, heroes: p.heroes, tag: p.tag || '', vip: p.vip || 0, price: priceOf(p), was: p.usd, idr: PP_ON ? 0 : idrOf(priceOf(p)) })),
      via: PP_ON ? 'paypal' : 'midtrans'
    });
    if (req.method === 'GET' && url === '/api/pay/paypal/return') {      // the buyer's browser comes back here from PayPal
      const q = new URLSearchParams(query), o = DB.orders[String(q.get('o') || '')], back = c => { res.writeHead(302, { Location: PAY.site + '/play?' + c, 'Cache-Control': 'no-store' }); res.end(); };
      if (!PP_ON || !o || o.via !== 'paypal' || !o.pp || q.get('token') !== o.pp) return back('payfail=1');
      if (o.status === 'paid') return back('paid=' + o.id);
      if (o.busy) return back('paid=' + o.id);
      o.busy = true;
      try { if (await ppCapture(o)) grantOrder(o); } catch (e) { console.error('paypal capture failed:', e.message); }
      delete o.busy; persist();
      return back(o.status === 'paid' ? 'paid=' + o.id : 'payfail=1');
    }
    if (req.method === 'POST' && url === '/api/pay/midtrans') {          // the provider's notice; trusted only through its signature
      const b = await readBody(req), o = DB.orders[String(b.order_id || '')];
      const want = crypto.createHash('sha512').update(String(b.order_id) + String(b.status_code) + String(b.gross_amount) + PAY.key).digest('hex');
      const got = String(b.signature_key || '');
      if (!PAY.key || !o || got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) return send(res, 403, { error: 'bad signature' });
      if (Math.round(parseFloat(b.gross_amount)) !== o.amount) return send(res, 400, { error: 'amount mismatch' });
      const st = String(b.transaction_status);
      if (st === 'settlement' || (st === 'capture' && String(b.fraud_status || 'accept') === 'accept')) grantOrder(o);
      else if ((st === 'expire' || st === 'cancel' || st === 'deny') && o.status === 'pending') o.status = st;
      persist();
      return send(res, 200, { ok: true });
    }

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
    if (req.method === 'POST' && url === '/api/buy') {
      if (!PAY_ON) return send(res, 503, { error: 'Payments are not open yet' });
      if (limited(u.email, 'buy', 12, 36e5)) return send(res, 429, { error: 'Too many orders. Try again in an hour.' });
      const want = String((await readBody(req)).product || ''), p = PRODUCTS.find(x => x.id === want);
      if (!p) return send(res, 400, { error: 'Unknown product' });
      const o = { id: 'GW' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), user: u.email, product: p.id, amount: idrOf(priceOf(p)), usd: priceOf(p), status: 'pending', at: Date.now() };
      let link;
      try { if (PP_ON) { o.via = 'paypal'; o.amount = 0; link = await ppCreate(o, p); } else link = await snapCreate(o, u, p); } catch (e) { console.error('buy failed:', e.message); return send(res, 502, { error: 'Could not start the payment. Try again in a moment.' }); }
      DB.orders[o.id] = o; persist();
      return send(res, 200, { order: o.id, url: link, amount: o.amount });
    }
    if (req.method === 'POST' && url === '/api/score') {                  // sent by the game at the end of a run; kept only if it beats the stored best
      if (limited(u.email, 'score', 120, 36e5)) return send(res, 429, { error: 'Too many scores' });
      const b = await readBody(req), sc = { wave: Math.max(1, Math.min(500, Math.round(+b.wave) || 1)), kills: Math.max(0, Math.min(200000, Math.round(+b.kills) || 0)), hero: String(b.hero || '').replace(/[^a-z]/g, '').slice(0, 12), won: !!b.won, at: Date.now() };
      const better = (o) => !o || sc.wave > o.wave || (sc.wave === o.wave && sc.kills > o.kills), wk = weekKey();
      u.best = u.best || {};
      if (better(u.best.all)) u.best.all = sc;
      if (!u.best.wk || u.best.wk.key !== wk || better(u.best.wk)) u.best.wk = Object.assign({ key: wk }, sc);
      persist();
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET' && url === '/api/grants') return send(res, 200, { grants: (u.grants || []).filter(g => !g.claimed) });
    if (req.method === 'POST' && url === '/api/claim') {
      const ids = (await readBody(req)).ids; let n = 0;
      if (Array.isArray(ids)) for (const g of (u.grants || [])) if (!g.claimed && ids.includes(g.id)) { g.claimed = true; g.claimedAt = Date.now(); n++; }
      persist();
      return send(res, 200, { claimed: n });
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
/* Daily backup: users.json is copied to <data>/backups/users-YYYY-MM-DD.json (the first save of each day wins, the last 14 days are kept). */
function backup() {
  try {
    if (!fs.existsSync(FILE)) return;
    const dir = path.join(DIR, 'backups'); fs.mkdirSync(dir, { recursive: true });
    const day = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10), out = path.join(dir, `users-${day}.json`);
    if (!fs.existsSync(out)) fs.copyFileSync(FILE, out);
    const old = fs.readdirSync(dir).filter(f => /^users-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
    while (old.length > 14) fs.unlinkSync(path.join(dir, old.shift()));
  } catch (e) { console.error('backup failed:', e.message); }
}
backup(); setInterval(backup, 3600e3).unref();
server.listen(PORT, HOST, () => console.log(`Gatewarden account server on http://${HOST}:${PORT}  (data: ${FILE}, email ${MAIL_ON ? 'from ' + SMTP.user : 'NOT configured'})`));
