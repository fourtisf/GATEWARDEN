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
const BUSY = new Set();                       // orders being settled right now (memory only, never saved)
async function ppSettle(o) {                 // asks PayPal about an order whose buyer never came back; captures it if it was approved
  if (!PP_ON || !o || o.via !== 'paypal' || !o.pp || o.status !== 'pending' || BUSY.has(o.id)) return false;
  BUSY.add(o.id); o.chk = Date.now();
  try {
    const r = await fetch(PP_BASE + '/v2/checkout/orders/' + encodeURIComponent(o.pp), { headers: { Authorization: 'Bearer ' + await ppToken() }, signal: AbortSignal.timeout(8000) });
    const j = await r.json().catch(() => ({}));
    if (j.status === 'APPROVED') { if (await ppCapture(o)) grantOrder(o); }
    else if (j.status === 'COMPLETED') {
      const cap = (((j.purchase_units || [])[0] || {}).payments || {}).captures || [];
      if (cap.some(c => c.status === 'COMPLETED' && c.amount && c.amount.currency_code === 'USD' && Math.abs(parseFloat(c.amount.value) - o.usd) < 0.005)) grantOrder(o);
    }
  } catch (e) { console.error('paypal check failed:', o.id, e.message); }
  BUSY.delete(o.id);
  if (o.status === 'paid') { persist(); return true; }
  return false;
}
/* Every minute: orders from the last 6 hours that are still unpaid are checked with PayPal (each at most once per 50 s,
   then once per 10 minutes after the first half hour), so a buyer who paid and closed the tab still gets the purchase. */
function ppSweep() {
  if (!PP_ON) return; const now = Date.now();
  const L = [];
  for (const k in DB.orders) { const o = DB.orders[k];
    if (o.via !== 'paypal' || o.status !== 'pending' || !o.pp || now - o.at > 6 * 36e5 || now - o.at < 45e3) continue;
    if (now - (o.chk || 0) < (now - o.at < 18e5 ? 5e4 : 6e5)) continue;
    L.push(o); }
  L.sort((a, b) => (a.chk || 0) - (b.chk || 0));                          // the one checked longest ago goes first
  for (const o of L.slice(0, 8)) ppSettle(o).catch(e => console.error('sweep:', e.message));
}
const PAY_ON = !!PAY.key || PP_ON;
// The launch sale runs until GW_SALE_UNTIL (default 2026-12-31, Jakarta time; "off" = no sale). Each product has its normal
// price (usd) and its sale price (sale); the sale price is what is charged while the sale runs.
const SALE = { until: (process.env.GW_SALE_UNTIL || '').trim().toLowerCase() === 'off' ? 0 : (Date.parse((process.env.GW_SALE_UNTIL || '2026-12-31').trim() + 'T23:59:59+07:00') || 0) };
const ALL = ['captain', 'ranger', 'shade', 'arcanist', 'warden', 'valk', 'oath', 'deadeye', 'reaver', 'glacia', 'seraph', 'pyra'];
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
  if (u && p) { u.grants = u.grants || []; u.grants.push({ id: o.id, product: p.id, name: p.name, gems: p.gems, tier: p.tier, heroes: p.heroes, vip: p.vip || 0, claimed: false });
    if (MAIL_ON) { const m = receiptMail(u, o, p); sendMail(u.email, m.subject, m.text).catch(e => console.error('receipt mail failed:', e.message)); } }
}
function receiptMail(u, o, p) {
  const what = [p.gems ? p.gems + ' Diamonds' : '', p.heroes && p.heroes.length ? p.heroes.length + ' hero skins' : '', p.vip ? p.vip + ' days of Gate Membership' : ''].filter(Boolean).join(', ');
  return { subject: 'Your Gatewarden purchase: ' + p.name, text: ['Thank you for your purchase!', '', 'Item:     ' + p.name + ' (' + what + ')', 'Price:    US$' + (o.usd || 0).toFixed(2) + (o.amount ? '  (charged as Rp ' + o.amount.toLocaleString('en-US') + ')' : ''), 'Order:    ' + o.id, 'Account:  ' + u.name + ' (' + u.id + ')', 'Date:     ' + new Date(o.paidAt).toISOString().slice(0, 16).replace('T', ' ') + ' UTC', '', 'Your items are added the next time you open the game at ' + PAY.site + '/play', 'Questions or a refund request: reply to this email. Refund policy: ' + PAY.site + '/refund', '', 'Gatewarden'].join('\n') };
}
/* Diamond audit. The save is written by the browser, so the server checks every uploaded save: the Diamonds a save holds plus
   the Diamond price of what it owns may not exceed what the account could have (its total when the audit began, everything
   bought or gifted since, and a generous allowance for Diamonds earned by playing). Anything above that is taken off the
   Diamond balance. Membership days are checked the same way against what was bought. */
const HERO_GEM = { shade: 80, arcanist: 100, valk: 120, deadeye: 130, pyra: 130, warden: 140, reaver: 140, oath: 150, seraph: 150, glacia: 160 };
const SKIN_KEYS = { valk: ['glacier', 'ember', 'prism'], captain: ['ember', 'glacier', 'prism'], ranger: ['neon', 'ember', 'phantom'], shade: ['royal', 'phantom', 'prism'], arcanist: ['glacier', 'neon', 'prism'], warden: ['ember', 'royal', 'phantom'], oath: ['ember', 'glacier', 'prism'], deadeye: ['neon', 'royal', 'prism'], reaver: ['ember', 'royal', 'prism'], glacia: ['glacier', 'royal', 'prism'], seraph: ['ember', 'neon', 'phantom'], pyra: ['ember', 'royal', 'prism'] };
const SKIN_GEM = [60, 110, 170], PASS_GEM = 500, FREE_START = 300, FREE_DAY = 150;
function worth(s) {
  let v = Math.max(0, Math.floor(+s.gems || 0));
  for (const h in HERO_GEM) if (s.heroes && s.heroes[h]) v += HERO_GEM[h];
  for (const k in (s.own || {})) { const a = k.split(':'), i = (SKIN_KEYS[a[0]] || []).indexOf(a[1]); if (i >= 0 && s.own[k]) v += SKIN_GEM[i] * 0.8; }   // 80%: a full set is sold 20% cheaper
  if (s.pass && s.pass.premium) v += PASS_GEM;
  return v;
}
const grantWorth = g => (g.gems || 0) + (g.heroes || []).length * (SKIN_GEM[g.tier] || 0);
function wallet(u) {
  if (!u.w) {
    let s = null; try { s = u.save ? JSON.parse(u.save) : null; } catch (e) {}
    const old = u.created < DB.walletAt;                                   // accounts from before the audit keep what they have
    u.w = { base: old && s ? worth(s) : 0, t0: Date.now(), credit: 0, vip: old && s && s.vip ? +s.vip.until || 0 : 0 };
    for (const g of (u.grants || [])) if (g.claimed) g.w = true;           // already inside the save
  }
  for (const g of (u.grants || [])) if (!g.w) { g.w = true; u.w.credit += grantWorth(g); }
  return u.w;
}
const OLD_SHARD_HEROES = ['shade', 'arcanist', 'valk', 'warden'];   // could once be bought with Soul Shards
function audit(u, s) {                         // returns what had to be corrected (and corrects s), or null
  const w = wallet(u), now = Date.now(), fix = {};
  if (!u.save && !w.seeded) { w.seeded = 1; for (const h of OLD_SHARD_HEROES) if (s.heroes && s.heroes[h]) w.base += HERO_GEM[h]; }   // first save from a browser that played before accounts
  const allowed = w.base + w.credit + FREE_START + FREE_DAY * Math.ceil((now - w.t0) / 864e5), have = worth(s);
  if (have > allowed + 0.5) { fix.gems = Math.max(0, Math.floor(+s.gems || 0) - Math.ceil(have - allowed)); console.error('audit: ' + u.id + ' had ' + Math.round(have) + ' Diamonds worth, allowed ' + Math.round(allowed) + '; balance set to ' + fix.gems); s.gems = fix.gems; w.flags = (w.flags || 0) + 1; }
  if (worth(s) > allowed + 0.5) {              // even with no Diamonds left the save owns more than the account can have:
    let prev = null; try { prev = u.save ? JSON.parse(u.save) : null; } catch (e) {}   // take back what was added since the last accepted save, dearest first
    const C = [];
    for (const h in HERO_GEM) if (s.heroes && s.heroes[h] && !(prev && prev.heroes && prev.heroes[h])) C.push({ k: 'h:' + h, v: HERO_GEM[h] });
    for (const k in (s.own || {})) { const a = k.split(':'), i = (SKIN_KEYS[a[0]] || []).indexOf(a[1]); if (i >= 0 && s.own[k] && !(prev && prev.own && prev.own[k])) C.push({ k: 's:' + k, v: SKIN_GEM[i] * 0.8 }); }
    if (s.pass && s.pass.premium && !(prev && prev.pass && prev.pass.premium && prev.pass.season === s.pass.season)) C.push({ k: 'pass', v: PASS_GEM });
    C.sort((a, b) => b.v - a.v); fix.drop = [];
    for (const c of C) { if (worth(s) <= allowed + 0.5) break;
      if (c.k === 'pass') s.pass.premium = false; else if (c.k[0] === 'h') delete s.heroes[c.k.slice(2)]; else { delete s.own[c.k.slice(2)]; const a = c.k.slice(2).split(':'); if (s.skin && s.skin[a[0]] === a[1]) s.skin[a[0]] = 'default'; }
      fix.drop.push(c.k); }
    if (fix.drop.length) console.error('audit: ' + u.id + ' unpaid items removed: ' + fix.drop.join(', ')); else delete fix.drop;
  }
  const vipWait = (u.grants || []).reduce((n, g) => n + (!g.claimed && g.vip ? g.vip * 864e5 : 0), 0);   // bought, not collected yet
  if (s.vip && +s.vip.until > Math.max(w.vip || 0, now) + vipWait + 36e5 && +s.vip.until > now) { fix.vip = w.vip || 0; console.error('audit: ' + u.id + ' membership end corrected'); s.vip.until = fix.vip; }
  return fix.gems != null || fix.vip != null || fix.drop ? fix : null;
}

const DOMAINS = (process.env.GW_EMAIL_DOMAINS || 'gmail.com,googlemail.com').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);

/* ---------- mail: a minimal SMTP client over TLS (AUTH LOGIN) ---------- */
function sendMail(to, subject, text, att) {      // att (optional): { name, data: Buffer } sent as an attachment
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host: SMTP.host, port: SMTP.port, servername: SMTP.host });
    let buf = '', step = 0, done = false;
    const b64 = s => Buffer.from(s, 'utf8').toString('base64');
    const body = [
      `From: ${SMTP.name} <${SMTP.user}>`, `To: <${to}>`, `Subject: ${subject}`,
      `Date: ${new Date().toUTCString()}`, `Message-ID: <${crypto.randomBytes(12).toString('hex')}@${SMTP.user.split('@')[1] || 'gatewarden'}>`,
      'MIME-Version: 1.0'
    ].concat(att ? (() => { const bd = 'gw' + crypto.randomBytes(10).toString('hex'); return [
      `Content-Type: multipart/mixed; boundary="${bd}"`, '', '--' + bd,
      'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', (b64(text).match(/.{1,76}/g) || []).join('\r\n'), '--' + bd,
      `Content-Type: application/gzip; name="${att.name}"`, 'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${att.name}"`, '',
      (att.data.toString('base64').match(/.{1,76}/g) || []).join('\r\n'), '--' + bd + '--']; })() : [
      'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
      (b64(text).match(/.{1,76}/g) || []).join('\r\n')
    ]).join('\r\n');
    const script = [
      [220, () => `EHLO gatewarden`], [250, () => 'AUTH LOGIN'], [334, () => b64(SMTP.user)], [334, () => b64(SMTP.pass)],
      [235, () => `MAIL FROM:<${SMTP.user}>`], [250, () => `RCPT TO:<${to}>`], [250, () => 'DATA'], [354, () => body + '\r\n.'], [250, () => 'QUIT']
    ];
    const fail = m => { if (done) return; done = true; sock.destroy(); reject(new Error(m)); };
    sock.setTimeout(att ? 90000 : 15000, () => fail('mail server timed out'));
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
try { DB = Object.assign(DB, JSON.parse(fs.readFileSync(FILE, 'utf8'))); }
catch (e) {                                   // only a missing file means "first start"; a damaged file must never be replaced by an empty one
  if (e.code !== 'ENOENT') { console.error('STOP: cannot read ' + FILE + ' (' + e.message + '). Nothing was changed. Restore a copy from ' + path.join(DIR, 'backups') + ' or fix the file, then start again.'); process.exit(1); }
}
for (const k in (DB.orders || {})) delete DB.orders[k].busy;
if (!DB.walletAt) DB.walletAt = Date.now();
DB.stats = DB.stats || {}; DB.feedback = DB.feedback || [];
let dirty = false, writing = false;
function persist() {
  if (writing) { dirty = true; return; }
  writing = true; dirty = false;
  const tmp = FILE + '.tmp';
  fs.writeFile(tmp, JSON.stringify(DB), { mode: 0o600 }, err => {
    if (err) { writing = false; console.error('save failed', err.message); setTimeout(persist, 5000).unref(); return; }
    fs.rename(tmp, FILE, () => { writing = false; if (dirty) persist(); });
  });
}

function flushNow() { try { fs.writeFileSync(FILE + '.tmp2', JSON.stringify(DB), { mode: 0o600 }); fs.renameSync(FILE + '.tmp2', FILE); } catch (e) { console.error('final save failed', e.message); } }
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

if (process.argv[2] === '--stats') {
  const days = Object.keys(DB.stats || {}).sort().slice(-(+process.argv[3] || 14)), pad = (v, n) => String(v).padStart(n);
  console.log('Accounts: ' + Object.keys(DB.users).length + '   Paid orders: ' + Object.values(DB.orders || {}).filter(o => o.status === 'paid').length + '   Income: US$' + Object.values(DB.orders || {}).filter(o => o.status === 'paid').reduce((a, o) => a + (o.usd || 0), 0).toFixed(2));
  console.log('\nday         visits  title  runs  finished  median wave  shop  buy clicks');
  for (const d of days) { const s = DB.stats[d], W = []; for (const k in s) if (k.startsWith('wave_')) for (let i = 0; i < s[k]; i++) W.push(+k.slice(5)); W.sort((a, b) => a - b);
    console.log(d + pad(s.visit || 0, 8) + pad(s.title || 0, 7) + pad(s.start || 0, 6) + pad(s.end || 0, 10) + pad(W.length ? W[W.length >> 1] : '-', 13) + pad(s.shop || 0, 6) + pad(s.buyclick || 0, 12)); }
  const tot = {}; for (const d of days) for (const k in DB.stats[d]) tot[k] = (tot[k] || 0) + DB.stats[d][k];
  const list = pre => Object.keys(tot).filter(k => k.startsWith(pre)).sort((a, b) => tot[b] - tot[a]).map(k => k.slice(pre.length) + ' ' + tot[k]).join(', ') || '-';
  console.log('\nRuns ended at wave: ' + (Object.keys(tot).filter(k => k.startsWith('wave_')).sort((a, b) => +a.slice(5) - +b.slice(5)).map(k => k.slice(5) + '→' + tot[k]).join('  ') || '-'));
  console.log('Heroes: ' + list('hero_')); console.log('Modes: ' + list('mode_')); console.log('Screens opened: ' + list('scr_'));
  console.log('Diamond audit corrections: ' + (Object.values(DB.users).filter(u => u.w && u.w.flags).map(u => u.id + ' ×' + u.w.flags).join(', ') || '-'));
  process.exit(0);
}
if (process.argv[2] === '--feedback') {
  const L = (DB.feedback || []).slice(-(+process.argv[3] || 30));
  if (!L.length) console.log('No feedback yet.');
  for (const f of L) console.log('--- ' + new Date(f.at + 7 * 36e5).toISOString().slice(0, 16).replace('T', ' ') + '  ' + (f.id || 'not logged in') + (f.where ? '  · ' + f.where : '') + '\n' + f.text + '\n');
  process.exit(0);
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

const EVENTS = ['visit', 'title', 'start', 'end', 'screen', 'shop', 'buyclick'];
let statDirty = false;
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

const APP_ORIGINS = ['https://localhost', 'capacitor://localhost', 'http://localhost'];
const server = http.createServer(async (req, res) => {
  const ip = (req.headers['x-real-ip'] || req.socket.remoteAddress || '').toString();
  const url = (req.url || '').split('?')[0].replace(/\/+$/, ''), query = (req.url || '').split('?')[1] || '';
  /* The Android / iOS app (Capacitor) runs on its own origin and calls this API across origins. Only those origins are allowed. */
  const origin = String(req.headers.origin || '');
  if (APP_ORIGINS.includes(origin)) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization'); res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS'); res.setHeader('Access-Control-Max-Age', '86400'); }
  if (req.method === 'OPTIONS') { res.writeHead(APP_ORIGINS.includes(origin) ? 204 : 403); return res.end(); }
  try {
    if (limited(ip, 'all', 900, 6e4)) return send(res, 429, { error: 'Too many requests. Try again in a minute.' });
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
      if (BUSY.has(o.id)) return back('paid=' + o.id);
      BUSY.add(o.id);
      try { if (await ppCapture(o)) grantOrder(o); } catch (e) { console.error('paypal capture failed:', e.message); }
      BUSY.delete(o.id); persist();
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
      if (limited(ip, 'auth', 60, 6e5)) return send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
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
      if (limited(ip, 'auth', 60, 6e5)) return send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
      const b = await readBody(req), email = cleanEmail(b.email), pw = String(b.password || '');
      if (!email || !pw || pw.length > 100) return send(res, 401, { error: 'Wrong email or password' });
      if (limited(email + '|' + ip, 'pw', 10, 9e5)) return send(res, 429, { error: 'Too many attempts. Try again in 15 minutes.' });
      const u = DB.users[email];
      if (!u) return send(res, 404, { error: 'This email has no account yet. Create one.', code: 'noaccount' });
      if (u && !u.hash) return send(res, 401, { error: 'This account has no password yet. Use "Forgot password" to set one.' });
      const ok = u && crypto.timingSafeEqual(Buffer.from(hashPw(pw, u.salt), 'hex'), Buffer.from(u.hash, 'hex'));
      if (!ok) return send(res, 401, { error: 'Wrong password. Try again, or use "Forgot password".' });
      const token = issue(u); persist();
      return send(res, 200, { token, user: pub(u) });
    }

    if (req.method === 'POST' && url === '/api/ev') {                     // anonymous counters: no account, no IP, no cookie is stored
      if (limited(ip, 'ev', 90, 36e5)) return send(res, 200, { ok: true });
      const b = await readBody(req), e = String(b.e || ''), day = new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10);
      if (!EVENTS.includes(e)) return send(res, 200, { ok: true });
      const d = DB.stats[day] = DB.stats[day] || {}, inc = (k) => { d[k] = (d[k] || 0) + 1; };
      inc(e);
      if (e === 'start' || e === 'end') { const h = String(b.hero || '').replace(/[^a-z]/g, '').slice(0, 12), m = String(b.mode || 'classic').replace(/[^a-z]/g, '').slice(0, 10) || 'classic'; if (e === 'start') { if (h) inc('hero_' + h); inc('mode_' + m); } else { inc('wave_' + Math.max(1, Math.min(60, Math.round(+b.wave) || 1))); if (b.won) inc('won'); } }
      if (e === 'screen') { const sc = String(b.s || '').replace(/[^a-z]/g, '').slice(0, 14); if (sc) inc('scr_' + sc); }
      const days = Object.keys(DB.stats).sort(); while (days.length > 120) delete DB.stats[days.shift()];
      statDirty = true;
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url === '/api/feedback') {
      if (limited(ip, 'fb', 5, 36e5)) return send(res, 429, { error: 'Thank you, we already got your messages. Try again later.' });
      const b = await readBody(req), text = String(b.text || '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, 1500), me = auth(req);
      if (text.length < 5) return send(res, 400, { error: 'Please write a little more' });
      const f = { at: Date.now(), id: me ? me.u.id : '', text, where: String(b.where || '').replace(/[^a-z0-9 ·-]/gi, '').slice(0, 60) };
      DB.feedback.push(f); while (DB.feedback.length > 3000) DB.feedback.shift(); persist();
      if (MAIL_ON) sendMail(SMTP.user, 'Gatewarden feedback' + (f.id ? ' from ' + f.id : ''), text + '\n\n— ' + (f.id || 'not logged in') + (f.where ? ' · ' + f.where : '')).catch(() => {});
      return send(res, 200, { ok: true });
    }

    const a = auth(req);
    if (!a) return send(res, 401, { error: 'Please log in again' });
    const u = a.u;
    if (req.method === 'GET' && url === '/api/me') return send(res, 200, { user: pub(u) });
    if (req.method === 'POST' && url === '/api/logout') { delete DB.tokens[a.k]; persist(); return send(res, 200, { ok: true }); }
    if (req.method === 'POST' && url === '/api/delete') {               // the player deletes their own account (required by the app stores)
      if (limited(u.email, 'del', 10, 36e5)) return send(res, 429, { error: 'Too many attempts. Try again later.' });
      const pw = String((await readBody(req)).password || '');
      if (!u.hash || !pw || pw.length > 100 || !crypto.timingSafeEqual(Buffer.from(hashPw(pw, u.salt), 'hex'), Buffer.from(u.hash, 'hex'))) return send(res, 401, { error: 'Wrong password' });
      const email = u.email;
      for (const k in DB.tokens) if (DB.tokens[k].u === email) delete DB.tokens[k];
      delete DB.ids[u.id]; delete DB.users[email];
      for (const k in DB.orders) if (DB.orders[k].user === email) DB.orders[k].user = 'deleted:' + u.id;   // paid orders stay for the books, without the email
      DB.deleted = (DB.deleted || 0) + 1; persist();
      console.log('account deleted: ' + u.id);
      return send(res, 200, { ok: true });
    }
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
    if (req.method === 'GET' && url === '/api/grants') {
      wallet(u);
      const now = Date.now(); let got = false;                              // a buyer who is back in the game but skipped PayPal's return page
      for (const k in DB.orders) { const o = DB.orders[k]; if (o.user === u.email && o.via === 'paypal' && o.status === 'pending' && now - o.at < 6 * 36e5 && now - (o.chk || 0) > 15e3) got = (await ppSettle(o)) || got; }
      if (got) wallet(u);
      return send(res, 200, { grants: (u.grants || []).filter(g => !g.claimed) });
    }
    if (req.method === 'POST' && url === '/api/claim') {
      const ids = (await readBody(req)).ids; let n = 0;
      if (Array.isArray(ids)) for (const g of (u.grants || [])) if (!g.claimed && ids.includes(g.id)) { g.claimed = true; g.claimedAt = Date.now(); n++; if (g.vip) { const w = wallet(u); w.vip = Math.max(Date.now(), w.vip || 0) + g.vip * 864e5; } }
      persist();
      return send(res, 200, { claimed: n });
    }
    if (req.method === 'GET' && url === '/api/save') return send(res, 200, { save: u.save, savedAt: u.savedAt });
    if (req.method === 'PUT' && url === '/api/save') {
      const b = await readBody(req);
      if (typeof b.save !== 'string' || b.save.length > MAX_SAVE) return send(res, 400, { error: 'Save is missing or too large' });
      let sv; try { sv = JSON.parse(b.save); } catch (e) { return send(res, 400, { error: 'Save is not valid' }); }
      if (!sv || typeof sv !== 'object' || Array.isArray(sv)) return send(res, 400, { error: 'Save is not valid' });
      const fix = audit(u, sv);
      u.save = fix ? JSON.stringify(sv) : b.save; u.savedAt = Date.now(); persist();
      return send(res, 200, fix ? { savedAt: u.savedAt, fix } : { savedAt: u.savedAt });
    }
    return send(res, 404, { error: 'Not found' });
  } catch (e) {
    return send(res, e.message === 'too large' ? 413 : 400, { error: e.message === 'too large' ? 'Request too large' : 'Bad request' });
  }
});
/* Off-server copy: once a day the new backup file is gzipped and emailed to GW_BACKUP_TO (default: the sending mailbox itself; "off" = no email),
   so the accounts survive the loss of this machine. Files over 18 MB zipped are not sent (the log says so). */
const BACKUP_TO = (process.env.GW_BACKUP_TO || SMTP.user || '').trim();
function mailBackup(file, day) {
  if (!MAIL_ON || !BACKUP_TO || BACKUP_TO.toLowerCase() === 'off') return;
  try {
    const gz = require('zlib').gzipSync(fs.readFileSync(file));
    if (gz.length > 18 * 1024 * 1024) { console.error('backup email skipped: ' + Math.round(gz.length / 1048576) + ' MB is too large for email'); return; }
    const n = Object.keys(DB.users).length, paid = Object.values(DB.orders || {}).filter(o => o.status === 'paid').length;
    sendMail(BACKUP_TO, 'Gatewarden backup ' + day + ' (' + n + ' accounts)', ['Daily copy of the Gatewarden account data.', '', 'Accounts: ' + n, 'Paid orders: ' + paid, 'File: users-' + day + '.json.gz (' + Math.round(gz.length / 1024) + ' KB)', '', 'Keep this email. To restore: unzip the file and put it on the server as /var/lib/gatewarden/users.json while the service is stopped.', 'Do not forward it: it contains player email addresses.'].join('\n'), { name: 'users-' + day + '.json.gz', data: gz })
      .then(() => console.log('backup emailed to ' + BACKUP_TO)).catch(e => console.error('backup email failed:', e.message));
  } catch (e) { console.error('backup email failed:', e.message); }
}
/* Daily backup: users.json is copied to <data>/backups/users-YYYY-MM-DD.json (the first save of each day wins, the last 14 days are kept). */
function backup() {
  try {
    if (!fs.existsSync(FILE)) return;
    const dir = path.join(DIR, 'backups'); fs.mkdirSync(dir, { recursive: true });
    const day = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10), out = path.join(dir, `users-${day}.json`);
    if (!fs.existsSync(out)) { fs.copyFileSync(FILE, out); mailBackup(out, day); }
    const old = fs.readdirSync(dir).filter(f => /^users-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
    while (old.length > 14) fs.unlinkSync(path.join(dir, old.shift()));
  } catch (e) { console.error('backup failed:', e.message); }
}
backup(); setInterval(backup, 3600e3).unref();
setInterval(ppSweep, 60e3).unref();
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { flushNow(); process.exit(0); });   // nothing queued is lost on a restart
setInterval(() => { if (statDirty) { statDirty = false; persist(); } }, 60e3).unref();
server.listen(PORT, HOST, () => console.log(`Gatewarden account server on http://${HOST}:${PORT}  (data: ${FILE}, email ${MAIL_ON ? 'from ' + SMTP.user : 'NOT configured'})`));
