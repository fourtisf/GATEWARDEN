// Builds mobile/www from game/ : the same single-file game, marked as the mobile build (window.GW_MOBILE).
// Run from anywhere: node mobile/build-www.js
const fs = require('fs'), path = require('path');
const SRC = path.join(__dirname, '..', 'game'), OUT = path.join(__dirname, 'www');
fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync(SRC, OUT, { recursive: true });
let html = fs.readFileSync(path.join(OUT, 'index.html'), 'utf8');
const mark = '<meta charset';
if (!html.includes(mark)) throw new Error('game/index.html: <meta charset> not found');
const head = '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">\n' +
  '<script>window.GW_MOBILE=1;</script>\n';
html = html.replace(/<meta name="viewport"[^>]*>\s*/i, '');
html = html.replace(mark, head + mark);
if (!/window\.GW_MOBILE/.test(html.split('</head>')[1] || '')) throw new Error('game/index.html does not read window.GW_MOBILE: the mobile build would show desktop behaviour');
// the desktop page only talks to itself (connect-src 'self'); the app also talks to the account server
const API = 'https://gatewarden.fun';
if (!/connect-src 'self'/.test(html)) throw new Error('game/index.html: Content-Security-Policy connect-src not found');
html = html.replace(/connect-src 'self'/, "connect-src 'self' " + API);
fs.writeFileSync(path.join(OUT, 'index.html'), html);
const size = fs.readdirSync(OUT, { recursive: true }).reduce((n, f) => { const p = path.join(OUT, f); return n + (fs.statSync(p).isFile() ? fs.statSync(p).size : 0); }, 0);
console.log('mobile/www ready: ' + (size / 1048576).toFixed(1) + ' MB');
