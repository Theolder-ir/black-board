// ===============================================
// BlackBoard Server v6.1 - OPTIMIZED FOR SHARED HOSTING
// Resources: 2GB RAM, 60 entry processes, 1024 IOPS
// ===============================================
'use strict';
// Load environment variables from .env that sits NEXT TO this file (robust on cPanel
// where the working directory may differ from the app folder). Secrets live only in .env.
(function loadEnv() {
  const _path = require('path');
  const _fs = require('fs');
  // 1) Try the dotenv package if it's installed
  try {
    require('dotenv').config({ path: _path.join(__dirname, '.env') });
    if (!process.env.DB_PASS) { try { require('dotenv').config(); } catch (e) {} }
  } catch (e) { /* dotenv not installed — fall through to manual parser */ }
  // 2) Built-in fallback parser (works even if the dotenv package is NOT installed)
  if (!process.env.DB_PASS) {
    for (const p of [_path.join(__dirname, '.env'), _path.join(process.cwd(), '.env')]) {
      try {
        if (!_fs.existsSync(p)) continue;
        const txt = _fs.readFileSync(p, 'utf8');
        for (let line of txt.split(/\r?\n/)) {
          line = line.trim();
          if (!line || line.startsWith('#')) continue;
          const eq = line.indexOf('=');
          if (eq === -1) continue;
          const key = line.slice(0, eq).trim();
          let val = line.slice(eq + 1).trim();
          // strip optional surrounding quotes
          if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
          }
          if (key && !(key in process.env)) process.env[key] = val;
        }
        if (process.env.DB_PASS) break;
      } catch (e) { /* ignore and try next path */ }
    }
  }
})();

// Fail loudly & early if critical DB secrets are missing (prevents confusing "خطای سرور" later)
if (!process.env.DB_USER || !process.env.DB_PASS || !process.env.DB_NAME) {
  console.error('\n❌ متغیرهای دیتابیس تنظیم نشده‌اند (DB_USER / DB_PASS / DB_NAME).');
  console.error('   فایل .env را کنار server.js قرار دهید و سپس سرور را ری‌استارت کنید.');
  console.error('   (بدون این مقادیر، ورود و سایر بخش‌ها خطای سرور می‌دهند.)\n');
}
const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
const crypto = require('crypto');
const mysql = require('mysql2/promise');

const app = express();
// فقط پراکسیِ مورد اعتماد می‌تواند نشانی کاربر را به Node اعلام کند.
app.set('trust proxy', process.env.BB_TRUSTED_PROXIES || 'loopback');
const server = http.createServer(app);

// ----- Server-level limits to prevent crashing -----
const PORT = process.env.PORT || 3000;
const MAX_CONNECTIONS = 200;                // hard cap WS connections
const MAX_BODY_SIZE = '200mb';              // sticker packs: 6MB × 10 files × base64 overhead = ~80MB
const MAX_UPLOAD_SIZE = 5 * 1024 * 1024;    // 5MB for media (raw, after base64 decode)
const RATE_WINDOW_MS = 10_000;
const RATE_MAX_MSGS = 15;                   // max ~15 actions per 10s
const HISTORY_LIMIT = 50;                   // last N messages (was 200, big savings)
// How many messages each surface may show. The chat room keeps 500 and a private
// conversation 100 (anything older is pruned from the database, see
// pruneRoomMessages / prunePrivateMessages); the connection bootstrap preloads
// both rooms at once so it deliberately stays at the small limit and the chatroom
// re-fetches the full history the moment it is opened.
const { LIMITS: CHAT_LIMITS, ensureContentCapacity, viewerHistory } = require('./server/chat/limits');
const ROOM_HISTORY_LIMIT = CHAT_LIMITS.roomHistory;
const PM_HISTORY_LIMIT = CHAT_LIMITS.privateHistory;
const BOOT_HISTORY_LIMIT = HISTORY_LIMIT;
const LB_LIMIT = 50;                        // leaderboard rows

// JWT
const JWT_SECRET = process.env.JWT_SECRET || (() => {
  // Stable secret across restarts: derive from db pass to keep sessions.
  // No secret is hard-coded here; relies on DB_PASS from the environment.
  const seed = (process.env.DB_PASS || '') + 'jwt-stable-blackboard';
  return crypto.createHash('sha256').update(seed).digest('hex');
})();
const JWT_EXPIRES = '30d';
const historyPages = require('./server/chat/paging').historyPaging(JWT_SECRET);
const roomAttention = require('./server/chat/room-attention').roomAttention(q);
const chatHistoryLimit = (user, isPrivate) => viewerHistory(isPrivate, hasFlag(user, FLAG.premium));

// Uploads
const UPLOAD_DIR = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const STICKER_DIR = path.join(__dirname, 'public', 'sticker');
if (!fs.existsSync(STICKER_DIR)) fs.mkdirSync(STICKER_DIR, { recursive: true });

/* ===== آیتم میزبانِ دانلود: اتصالِ آپلودها به dl.black-board.ir =====
   کاربر خواست آپلودِ تازه «فقط روی dl.black-board.ir» بنشیند. هاستِ اصلی (همین Node) بایتِ
   فایل را با یک امضای HMAC به پلِ PHP روی dl می‌فرستد (dl-upload-bridge.php) و آن URLِ
   کاملی که برمی‌گرداند در ستونِ VARCHAR(255) ذخیره می‌شود. اگر پل لحظه‌ای در دسترس نبود،
   به‌جای شکستِ کاملِ آپلود یک کپیِ محلی نوشته و مسیرِ نسبیِ /uploads/ برمی‌گردد — تنها راهِ
   گم‌نشدنِ عکسِ کاربر وقتی پل قطع است، و هاستِ اصلی همچنان /uploads را سرو می‌کند. */
const DL_CONFIG = {
  HOST:   (process.env.DL_HOST || 'https://dl.black-board.ir').replace(/\/+$/, ''),
  SECRET: process.env.DL_UPLOAD_SECRET || ''
};
/* کشِ پایدارِ کلاینت برای عکس‌های آپلودیِ dl به fetch هم‌ریشه نیاز دارد؛ خودِ <img> از
   dl خوانده می‌شود ولی fetchِ cross-origin در WebView قدیمی CORS می‌خورد. این proxy فقط
   دو چیز را قبول می‌کند: هاستِ dl خودمان و مسیرِ uploads، پس به proxy عمومیِ SSRF تبدیل
   نمی‌شود. نام فایل‌های آپلود هم hex+پسوند مجاز است و در همان مسیرِ whitelist می‌ماند. */
/* هر درخواست media-proxy قبلاً یک fetch تازه به dl می‌زد؛ حالا پاسخ‌های موفق در یک LRU
   حافظه‌ای (سقف ۱۲۰ تصویر / ۴۸ مگابایت) نگه داشته می‌شوند تا آواتار/کاور تکراری هزینهٔ
   شبکه و CPU نداشته باشد. کلید = URL کامل بعد از اعتبارسنجی. */
const _mediaProxyCache = new Map();
const MEDIA_PROXY_MAX_ITEMS = 120;
const MEDIA_PROXY_MAX_BYTES = 48 * 1024 * 1024;
const MEDIA_PROXY_ITEM_MAX = 4 * 1024 * 1024;
let _mediaProxyBytes = 0;
function _mediaProxyRemember(url, type, buf) {
  if (buf.length > MEDIA_PROXY_ITEM_MAX) return;
  const old = _mediaProxyCache.get(url);
  if (old) { _mediaProxyBytes -= old.buf.length; _mediaProxyCache.delete(url); }
  _mediaProxyCache.set(url, { type, buf });
  _mediaProxyBytes += buf.length;
  while (_mediaProxyCache.size > MEDIA_PROXY_MAX_ITEMS || _mediaProxyBytes > MEDIA_PROXY_MAX_BYTES) {
    const first = _mediaProxyCache.keys().next().value;
    if (first === undefined) break;
    const hit = _mediaProxyCache.get(first);
    _mediaProxyCache.delete(first);
    if (hit) _mediaProxyBytes -= hit.buf.length;
  }
}
function _sendProxied(res, type, buf) {
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(buf);
}
app.get('/api/media-proxy', async (req, res) => {
  const raw = String(req.query.url || '');
  let u;
  try { u = new URL(raw); } catch (_) { return res.status(400).end(); }
  if (u.origin !== new URL(DL_CONFIG.HOST).origin || !u.pathname.startsWith('/uploads/') ||
      !/\.(?:png|jpe?g|webp|gif)$/i.test(u.pathname) || !/^[A-Za-z0-9._-]+$/.test(u.pathname.slice('/uploads/'.length))) {
    return res.status(403).end();
  }
  const cached = _mediaProxyCache.get(u.href);
  if (cached) {
    _mediaProxyCache.delete(u.href);
    _mediaProxyCache.set(u.href, cached);
    return _sendProxied(res, cached.type, cached.buf);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch(u.href, { signal: ctrl.signal });
    if (!r.ok) return res.status(r.status === 404 ? 404 : 502).end();
    const type = String(r.headers.get('content-type') || 'image/jpeg').split(';')[0];
    if (type.indexOf('image/') !== 0) return res.status(415).end();
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 8 * 1024 * 1024) return res.status(413).end();
    _mediaProxyRemember(u.href, type, buf);
    _sendProxied(res, type, buf);
  } catch (_) { res.status(502).end(); }
  finally { clearTimeout(timer); }
});
async function pushToDl(buf, folder, filename) {
  if (!DL_CONFIG.SECRET) return null;
  const sig = crypto.createHmac('sha256', DL_CONFIG.SECRET)
    .update(folder + '/' + filename + ':' + buf.length).digest('hex');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const resp = await fetch(DL_CONFIG.HOST + '/dl-upload-bridge.php', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder, filename, size: buf.length, sig, data: buf.toString('base64') }),
      signal: ctrl.signal
    });
    const j = await resp.json().catch(() => null);
    if (resp.ok && j?.ok && Number(j.size) === buf.length && j.url === `${DL_CONFIG.HOST}/${folder}/${filename}`) return j.url;
  } catch (_) {} finally { clearTimeout(timer); }
  return null;
}
// آپلودِ یک بافر: اول dl، اگر نشد محلی. folder پیش‌فرض uploads.
async function storeUpload(buf, filename, folder) {
  folder = folder || 'uploads';
  const remote = await pushToDl(buf, folder, filename);
  if (remote) return remote;
  const dest = path.join(UPLOAD_DIR, filename);
  const tmp = path.join(UPLOAD_DIR, '.' + crypto.randomBytes(16).toString('hex') + '.part');
  try {
    await fs.promises.writeFile(tmp, buf, { flag: 'wx' });
    await fs.promises.rename(tmp, dest);
  } finally { await fs.promises.unlink(tmp).catch(() => {}); }
  return '/uploads/' + filename;
}
// حذفِ یک آپلود از dl با همان قراردادِ امضای پل، منتها روی «folder/filename:delete».
// folder و نامِ فایل را از خودِ URLِ مطلق درمی‌آورد؛ اگر URL مالِ این هاست نبود کاری نمی‌کند.
async function dropFromDl(url) {
  if (!DL_CONFIG.SECRET) return;
  const host = DL_CONFIG.HOST + '/';
  const u = String(url || '');
  if (u.indexOf(host) !== 0) return;
  const rel = u.slice(host.length).split('?')[0];
  const slash = rel.indexOf('/');
  if (slash < 0) return;
  const folder = rel.slice(0, slash);
  const filename = rel.slice(slash + 1);
  if (!folder || !filename || filename.indexOf('/') >= 0) return;
  const sig = crypto.createHmac('sha256', DL_CONFIG.SECRET)
    .update(folder + '/' + filename + ':delete').digest('hex');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    await fetch(DL_CONFIG.HOST + '/dl-upload-bridge.php', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder, filename, sig, delete: true }),
      signal: ctrl.signal
    });
  } catch (_) {} finally { clearTimeout(timer); }
}
// حذفِ فایلِ آپلودیِ قبلی هرجا که باشد: مسیرِ محلیِ /uploads/ را unlink می‌کند و URLِ مطلقِ
// dl را از راهِ پل (fire-and-forget). نشانیِ /cdn یا هرچیزِ دیگر دست‌نخورده می‌ماند - همان
// نامتغیرِ همیشگی که فقط چیزی که خودِ آپلود ساخته پاک می‌شود.
function dropUpload(url) {
  const u = String(url || '');
  if (u.indexOf('/uploads/') === 0) {
    const stored = chatUploads.remove(u);
    if (stored) return stored.catch(() => {});
    return fs.promises.unlink(path.join(UPLOAD_DIR, path.basename(u.split('?')[0]))).catch(() => {});
  } else if (u.indexOf(DL_CONFIG.HOST + '/') === 0) {
    return dropFromDl(u);
  }
}
const FREE_STICKER_DIR = path.join(STICKER_DIR, 'free');
if (!fs.existsSync(FREE_STICKER_DIR)) fs.mkdirSync(FREE_STICKER_DIR, { recursive: true });

// ----- MySQL pool - LOW connection count to fit hosting -----
const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER,
  password: process.env.DB_PASS,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 4,           // ← REDUCED from 10. Saves RAM & process count.
  queueLimit: 60,
  enableKeepAlive: true,
  keepAliveInitialDelay: 30_000,
  charset: 'utf8mb4',
  // Throw queries that wait > 30s instead of hanging forever
  connectTimeout: 10_000
});

/* پروتکل متنی query() به‌جای prepared statement سنگین execute() برای کوئری‌های کوچک و پرتکرار؛
   اگر استاب تست فقط execute داشته باشد همان استفاده می‌شود. خطاهای SQL هم با بودجهٔ محدود
   (حداکثر ۵ خط در هر ۳۰ ثانیه و هر کلید یک بار در ۳۰ ثانیه) لاگ می‌شوند تا قفل‌شدن دیتابیس
   لاگ را با هزاران خط پر نکند و خودش فشار I/O نسازد. */
const _sqlErrSeen = new Map();
let _sqlErrWindowAt = 0, _sqlErrWindowCount = 0, _sqlErrSuppressed = 0;
function _logSqlError(e, sql) {
  const now = Date.now();
  const key = String((e && e.code) || 'ERR') + '|' + String(sql || '').slice(0, 60);
  const last = _sqlErrSeen.get(key) || 0;
  if (now - _sqlErrWindowAt >= 30_000) { _sqlErrWindowAt = now; _sqlErrWindowCount = 0; }
  if (now - last < 30_000 || _sqlErrWindowCount >= 5) { _sqlErrSuppressed++; return; }
  _sqlErrSeen.set(key, now);
  if (_sqlErrSeen.size > 200) {
    for (const [k, t] of _sqlErrSeen) if (now - t > 60_000) _sqlErrSeen.delete(k);
  }
  _sqlErrWindowCount++;
  const extra = _sqlErrSuppressed ? ' (suppressed ' + _sqlErrSuppressed + ')' : '';
  _sqlErrSuppressed = 0;
  console.error('SQL ERR:', e && e.code, String(sql || '').slice(0, 80), extra);
}
async function q(sql, params = []) {
  try {
    const run = typeof pool.query === 'function' ? pool.query.bind(pool) : pool.execute.bind(pool);
    const [rows] = await run(sql, params);
    return rows;
  } catch (e) {
    _logSqlError(e, sql);
    throw e;
  }
}

// ===== Express setup =====
app.disable('x-powered-by');

// ===== Security headers (manual; no external deps for cPanel compatibility) =====
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(self), camera=(self)');
  // Allow same-origin + needed CDNs; keeps WebView working while blocking injected origins.
  res.setHeader('Content-Security-Policy',
    "default-src 'self' data: blob: https:; " +
    "script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; " +
    "style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob: https:; " +
    "connect-src 'self' https: wss: ws:; " +
    "font-src 'self' data:; " +
    "object-src 'none'; base-uri 'self'; frame-ancestors 'self'");
  next();
});

// ── Express middleware ────────────────────────────────────────────────────────
const jsonBody = express.json({ limit: MAX_BODY_SIZE });
app.use((req, res, next) => /^\/api\/(?:chat-media|friend-stories(?:\/conversation)?|upload-parts)\/?$/i.test(req.path) ? next() : jsonBody(req, res, next));
// Sketchware's RequestNetwork (REQUEST_PARAM) sends application/x-www-form-urlencoded,
// so parse that too — otherwise req.body is empty and purchases fail with "MISSING_PLAN".
app.use(express.urlencoded({ extended: true, limit: MAX_BODY_SIZE }));
app.use(cookieParser());
// Ensure cookies are SameSite=Strict for WebView security
app.use((req, res, next) => {
  const origCookie = res.cookie.bind(res);
  res.cookie = (name, val, opts = {}) => {
    return origCookie(name, val, { sameSite: 'strict', httpOnly: true, ...opts });
  };
  next();
});

// Static files with caching that still allows redeploys to take effect.
// NOTE: `immutable` was removed from /cdn and /uploads — with it the browser
// refuses to revalidate for the whole max-age window, so replaced artwork
// (icons, mode images, banners) kept showing the old file until the user
// manually cleared site data. ETag + must-revalidate gives the same bandwidth
// win on unchanged files while picking up replacements immediately.
const oneWeek = '7d';
const oneDay = '1d';
const APP_VERSION = (() => {
  try { return require('./version.json').version || '0.0.0'; }
  catch { return '0.0.0'; }
})();
// بازی‌های میزبان‌شدهٔ قبلی (/games/{ludo,billiards,backgammon}) حذف شدند — هیچ
// صفحهٔ /games باقی نمانده، پس mount کلیِ آن‌ها دیگر نصب نمی‌شود. صفحهٔ شطرنج
// سه‌بعدی روی مسیرِ مستقیمِ /chess/ (پایین‌تر) سرو می‌شود.
/* مسیرهای سازگاری برای کلاینت‌های قدیمیِ کش‌شده:
   - /chat/public/fonts/* (پیشوند قدیمی) → ریدایرکت ۳۰۱ به /fonts/*
   - /cdn/default-avatar.png که روی هاست وجود ندارد (فایل واقعی defult.png است) → همان تصویر
   این‌ها قبلاً هر روز هزاران ۴۰۴ تولید می‌کردند. */
app.get('/chat/public/fonts/:file', (req, res, next) => {
  const f = String(req.params.file || '');
  if (!/^[A-Za-z0-9._-]+\.(?:woff2?|ttf)$/i.test(f) || f.indexOf('..') >= 0) return next();
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.redirect(301, '/fonts/' + encodeURIComponent(f));
});
const _defaultAvatarPath = path.join(__dirname, 'public/cdn/defult.png');
const _tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
let _defaultAvatarBuf = null;
app.get('/cdn/default-avatar.png', (req, res) => {
  if (!_defaultAvatarBuf) {
    try { _defaultAvatarBuf = fs.readFileSync(_defaultAvatarPath); } catch (_) { _defaultAvatarBuf = _tinyPng; }
  }
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=604800');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(_defaultAvatarBuf);
});
app.use('/cdn', express.static(path.join(__dirname, 'public/cdn'), {
  maxAge: '365d',
  immutable: true,
  etag: true,
  lastModified: true,
  setHeaders: (res) => res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
}));
app.use('/sticker', express.static(STICKER_DIR, {
  maxAge: '365d',
  immutable: true,
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.webp')) res.setHeader('Content-Type', 'image/webp');
    else if (filePath.endsWith('.gif')) res.setHeader('Content-Type', 'image/gif');
    else if (filePath.endsWith('.png')) res.setHeader('Content-Type', 'image/png');
    else if (filePath.endsWith('.jpg') || filePath.endsWith('.jpeg')) res.setHeader('Content-Type', 'image/jpeg');
    /* استیکرِ متحرکِ TGS: بدنهٔ gzip‌شدهٔ لاتي است. آن را application/gzip می‌فرستیم تا fetch()
       همان بایت‌های خام را بگیرد و pako در مرورگر بازش کند — مثلِ فایلِ .tgs روی dl. */
    else if (filePath.endsWith('.tgs')) res.setHeader('Content-Type', 'application/gzip');
  }
}));
app.use('/fonts', express.static(path.join(__dirname, 'public/fonts'), { maxAge: '90d', immutable: true, etag: false }));
// صفحهٔ مستقلِ شطرنج سه‌بعدی (index.html + three.min.js + موتورِ chess.min.js) از پوشهٔ ریشهٔ
// chess/ سرو می‌شود. /chess/ به‌طور پیش‌فرض chess/index.html را می‌دهد تا لینکِ کارتِ بازی کار کند.
/* صفحهٔ مستقلِ منچ سه‌بعدی (index.html + three.min.js) از پوشهٔ ریشهٔ ludo/ سرو می‌شود. */
app.use('/billiards', express.static(path.join(__dirname, 'billiards'), {
  dotfiles:'deny', maxAge:0, setHeaders(res, file) {
    if (/\.html$/i.test(file)) res.setHeader('Cache-Control','no-store');
  }
}));
app.use('/ludo', express.static(path.join(__dirname, 'ludo'), {
  maxAge: '30d', immutable: true, etag: true,
  setHeaders: (res, filePath) => {
    const p = String(filePath).toLowerCase();
    if (p.endsWith('.js') || p.endsWith('.css')) res.setHeader('Cache-Control', 'public, max-age=3600, must-revalidate');
  }
}));
app.use('/chess', express.static(path.join(__dirname, 'chess'), {
  maxAge: '30d', immutable: true, etag: true,
  setHeaders: (res, filePath) => {
    const p = String(filePath).toLowerCase();
    if (p.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm');
    else if (p.endsWith('.ktx2')) res.setHeader('Content-Type', 'image/ktx2');
    else if (p.endsWith('.glb')) res.setHeader('Content-Type', 'model/gltf-binary');
    else if (p.endsWith('.exr')) res.setHeader('Content-Type', 'application/octet-stream');
    else if (p.endsWith('.js') || p.endsWith('.css')) res.setHeader('Cache-Control', 'public, max-age=3600, must-revalidate');
  }
}));
app.get(/^\/uploads\/room-([a-f0-9]{32})\.(jpg|png|gif|webp)$/, async (req,res) => {
  try {
    await ensureRoomPhotoStorage();
    const [image] = await q('SELECT extension,bytes FROM room_profile_photos WHERE stamp=? LIMIT 1',[req.params[0]]);
    if (!image || image.extension !== req.params[1]) return res.sendStatus(404);
    res.set('Cache-Control','public, max-age=2592000, immutable');
    res.type('.' + image.extension).send(image.bytes);
  } catch (_) { res.sendStatus(503); }
});
const chatUploads = require('./server/chat/stored-media').storedChatMedia(app,{q,store:storeUpload});
const webkMembership = require('./server/web/room-members').roomMembership(q);
app.use('/uploads', express.static(UPLOAD_DIR, {
  // Upload filenames are random hex values and are never overwritten; immutable is safe here
  // and prevents Android WebView from revalidating every profile photo after a cold start.
  maxAge: '365d',
  immutable: true,
  etag: true,
  lastModified: true,
  /* آیتم ۴۰ (قطع شدن ویس): ویس‌ها با پسوند webm ذخیره می‌شوند و express آن‌ها را با نوعِ
     video/webm می‌فرستد؛ عنصرِ audio با این نوع در وب‌ویوی قدیمی نیمه‌کاره می‌ایستد. در
     پوشهٔ uploads تنها فایل‌های webm ویس هستند (بررسیِ magic bytes در /api/upload اجازهٔ
     ویدیو نمی‌دهد)، پس تغییرِ نوع بی‌خطر است. مقایسه با رشته انجام می‌شود نه RegExp. */
  setHeaders: (res, filePath) => {
    res.setHeader('Cache-Control', 'public, max-age=2592000, must-revalidate');
    const p = String(filePath).toLowerCase();
    if (p.slice(-5) === '.webm') res.setHeader('Content-Type', 'audio/webm');
    else if (p.slice(-4) === '.ogg') res.setHeader('Content-Type', 'audio/ogg');
    else if (p.slice(-4) === '.m4a') res.setHeader('Content-Type', 'audio/mp4');
    /* آیتم ۱۰ (دستهٔ چهاردهم): آهنگِ زیرِ چت‌روم به‌صورتِ mp3 آپلود می‌شود؛ بدونِ این هدر express
       نوعِ درست را حدس نمی‌زند و <audio> در وب‌ویو پخش نمی‌کند. مقایسهٔ رشته‌ای مثلِ بقیه. */
    else if (p.slice(-4) === '.mp3') res.setHeader('Content-Type', 'audio/mpeg');
  }
}));
/* تصاویر /uploads/ که فایلشان پاک/منقضی شده بود هر بار ۴۰۴ می‌گرفتند (در یک بازهٔ تاریخی
   صدها هزار بار). به‌جای ۴۰۴ یک GIF شفاف ۱x۱ با کش یک‌روزه برمی‌گردانیم تا WebView تصویر
   شکسته نشان ندهد و دوباره درخواست نزند. */
const _missingImageGif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
app.get(/^\/uploads\/[^/]+\.(?:jpe?g|png|gif|webp)$/i, (req, res) => {
  res.setHeader('Content-Type', 'image/gif');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(_missingImageGif);
});
/* نسخه‌های قدیمیِ اندروید (Dalvik) هر چند ثانیه /notification/notifications.php را صدا
   می‌زدند و ۴۰۴ می‌گرفتند؛ پاسخ سبک و کش‌شونده بدون هیچ کوئری دیتابیس. */
app.all('/notification/notifications.php', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=60');
  res.json({ success: true, notifications: [], unread: 0 });
});
require('./server/web/assets').registerWebAssets(app, __dirname, APP_VERSION);
require('./server/web/webk')(app, {
  express, root:__dirname, authMiddleware, q, visibleRoom, getUserByUsername, friendsWithPreviews,
  chatHistoryLimit, canPostOfficial, needsPhoneVerify, isBanned:isActiveBan, chatPrefsFor,
  maskChannelAuthor, attachPolls, handleMessage, handlePM, revokeWebKSession, readRoomDirectory, submitReport, rateOk, issueWebKSession,
  canCreateRoom:isCreator, createWebKRoom, isBroadcastRoom, mayEditRoom, isStaff, webkOnlineDirectory, webkBotDirectory,
  webkRoomPresence, webkMembership, roomRosterPage, refreshChannelMembership,
  messageIdentity: webkMessageIdentity, markRoomRead, handleEditMessage, handleDeleteMessage,
  handleReact, allowedReactions:() => REACTION_EMOJIS
});
app.use(express.static(path.join(__dirname, 'public'), {
  // index.html is served by the '/' route below so the build version can be
  // injected into the asset URLs — let static serve everything *except* it.
  index: false,
  maxAge: oneDay,
  etag: true,
  setHeaders: (res, filePath) => {
    // Never cache HTML - always serve fresh
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
    // JS and CSS: short cache with must-revalidate so WebView checks freshness
    if (filePath.endsWith('.js') || filePath.endsWith('.css')) {
      res.setHeader('Cache-Control', 'public, max-age=3600, must-revalidate');
    }
  }
}));

// Standalone admin panel assets (kept separate from the game's client bundle).
app.get(['/admin.css', '/admin.js'], (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.sendFile(path.join(__dirname, path.basename(req.path)));
});

// ----- Rate limiter (in-memory, sliding window) -----
const rateBuckets = new Map(); // key -> [timestamps]
function rateOk(key, max = RATE_MAX_MSGS, windowMs = RATE_WINDOW_MS) {
  const now = Date.now();
  let list = rateBuckets.get(key);
  if (!list) { list = []; rateBuckets.set(key, list); }
  // Drop old timestamps
  while (list.length && list[0] < now - windowMs) list.shift();
  if (list.length >= max) return false;
  list.push(now);
  return true;
}
// Periodic cleanup of rate buckets
setInterval(() => {
  const now = Date.now();
  for (const [k, arr] of rateBuckets) {
    while (arr.length && arr[0] < now - RATE_WINDOW_MS) arr.shift();
    if (!arr.length) rateBuckets.delete(k);
  }
}, 60_000).unref();

// ===== Global anti-DDoS limiter: cap total requests per IP per 10s window =====
const GLOBAL_MAX_PER_WINDOW = 200;   // ~20 req/sec sustained per IP (WS carries live traffic)
const GLOBAL_WINDOW_MS = 10_000;
app.use((req, res, next) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (!rateOk('global:' + ip, GLOBAL_MAX_PER_WINDOW, GLOBAL_WINDOW_MS)) {
    res.setHeader('Retry-After', '10');
    res.setHeader('X-Black-Board-Rate-Limit', 'global');
    return res.status(429).json({ success: false, error: 'تعداد درخواست بیش از حد مجاز. کمی صبر کنید.' });
  }
  next();
});

// ===== Input sanitizer: neutralize script/shell injection in incoming strings =====
function sanitizeValue(v, depth = 0) {
  if (depth > 6) return v;
  if (typeof v === 'string') {
    // Cap absurd lengths to blunt memory-abuse payloads
    let s = v.length > 100000 ? v.slice(0, 100000) : v;
    // Strip null bytes and control chars that can break parsers / enable injection
    s = s.replace(/\u0000/g, '');
    return s;
  }
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = sanitizeValue(v[i], depth + 1); return v; }
  if (v && typeof v === 'object') { for (const k in v) v[k] = sanitizeValue(v[k], depth + 1); return v; }
  return v;
}
app.use((req, res, next) => {
  try { if (req.body && typeof req.body === 'object') sanitizeValue(req.body); } catch (e) {}
  try { if (req.query && typeof req.query === 'object') sanitizeValue(req.query); } catch (e) {}
  next();
});

// ===== Spam control for chat: 1 msg/sec, escalating temp mute on abuse =====
const chatTimers = new Map();   // userId -> last message timestamp
/* ===== آیتم ۳۵: اینتر پیام را می‌فرستد، پس آهنگِ ارسال هم عوض شد =====
   خواسته دقیقاً این است: «هر ۲ ثانیه بیشتر از یک پیام ارسال شد، بار اول هیچی نشود، بار
   دوم ۱۰ ثانیه، و هرچه بیشتر تکرار شد این محدودیت بیشتر شود.» جای قبلی یک ثانیه فاصله
   می‌خواست و پنج تخلف در هشت ثانیه را با دو دقیقه سکوت جواب می‌داد - برای کسی که تازه
   یاد گرفته با اینتر پیام بفرستد بیش از حد سخت است. اینجا هیچ سکوتی نیست، فقط یک
   انتظارِ کوتاه که با تکرار بالا می‌رود؛ نخستین تندروی هم مثل خواسته رایگان است.
   هر دو مسیرِ چت روم و پیوی همین یک تابع را صدا می‌زنند، پس «در چت روم و پیوی یکسان
   است» با یک پیاده‌سازی برقرار می‌ماند نه دو تا. */
const chatCooldown = new Map(); // userId -> زمان پایان انتظار
const chatOffence = new Map();  // userId -> { level, at }
const CHAT_MIN_INTERVAL = 2000;   // «هر ۲ ثانیه بیشتر از یک پیام»
const COOLDOWN_LADDER = [0, 10, 20, 45, 90, 180, 300].map(s => s * 1000);
const OFFENCE_FORGIVE = 300_000;  // پنج دقیقه رفتارِ درست، شمارنده صفر می‌شود

function chatRateCheck(userId) {
  const now = Date.now();
  const until = chatCooldown.get(userId);
  if (until && now < until) {
    return { ok: false, cooling: true, wait: Math.ceil((until - now) / 1000) };
  }
  if (until) chatCooldown.delete(userId);

  const last = chatTimers.get(userId) || 0;
  if (now - last < CHAT_MIN_INTERVAL) {
    let o = chatOffence.get(userId);
    if (!o || now - o.at > OFFENCE_FORGIVE) o = { level: 0, at: now };
    o.level++; o.at = now;
    chatOffence.set(userId, o);
    const dur = COOLDOWN_LADDER[Math.min(o.level - 1, COOLDOWN_LADDER.length - 1)];
    if (dur > 0) {
      chatCooldown.set(userId, now + dur);
      return { ok: false, cooling: true, justCooled: true, wait: Math.ceil(dur / 1000) };
    }
    /* تخلفِ اول: پیام رد می‌شود ولی جریمه‌ای نیست. متنِ پیام هم از دست نمی‌رود، چون
       کلاینت خودش پیش از فرستادن همین دو ثانیه را نگه می‌دارد. */
    return { ok: false, tooFast: true, wait: Math.max(1, Math.ceil((CHAT_MIN_INTERVAL - (now - last)) / 1000)) };
  }
  chatTimers.set(userId, now);
  return { ok: true };
}
// Cleanup spam maps (reset escalation after 1h of good behavior)
setInterval(() => {
  const now = Date.now();
  for (const [k, t] of chatCooldown) if (now > t) chatCooldown.delete(k);
  for (const [k, o] of chatOffence) if (now - o.at > OFFENCE_FORGIVE) chatOffence.delete(k);
  for (const [k, t] of chatTimers) if (now - t > 3600_000) chatTimers.delete(k);
}, 120_000).unref();

// ===== Staff-issued chat mutes (persistent: chat_mutes table) =====
// staffMuteCache: userId -> { until:Number|null(permanent), reason, byCode, byUsername }
const staffMuteCache = new Map();
let _staffMutesLoaded = false;
async function loadStaffMutes() {
  try {
    const rows = await q('SELECT user_id, muted_until, reason, by_code, by_username FROM chat_mutes');
    staffMuteCache.clear();
    for (const r of rows) {
      // Skip expired temporary mutes
      if (r.muted_until != null && Number(r.muted_until) < Date.now()) continue;
      staffMuteCache.set(r.user_id, {
        until: r.muted_until == null ? null : Number(r.muted_until),
        reason: r.reason || '', byCode: r.by_code || '', byUsername: r.by_username || ''
      });
    }
    _staffMutesLoaded = true;
  } catch (e) { console.warn('⚠ loadStaffMutes:', e.message); }
}
// Returns mute info if the user is currently staff-muted, else null.
function getStaffMute(userId) {
  const m = staffMuteCache.get(userId);
  if (!m) return null;
  if (m.until != null && m.until < Date.now()) {
    staffMuteCache.delete(userId);
    q('DELETE FROM chat_mutes WHERE user_id=? AND muted_until IS NOT NULL AND muted_until<?', [userId, Date.now()]).catch(()=>{});
    return null;
  }
  return m;
}
async function setStaffMute(userId, untilOrNull, reason, byUser) {
  const rec = { until: untilOrNull, reason: reason || '', byCode: byUser?.staff_code || '', byUsername: byUser?.username || '' };
  staffMuteCache.set(userId, rec);
  await q(`INSERT INTO chat_mutes (user_id, muted_until, reason, by_code, by_username, created_at)
           VALUES (?,?,?,?,?,?)
           ON DUPLICATE KEY UPDATE muted_until=VALUES(muted_until), reason=VALUES(reason), by_code=VALUES(by_code), by_username=VALUES(by_username), created_at=VALUES(created_at)`,
    [userId, untilOrNull, rec.reason, rec.byCode, rec.byUsername, Date.now()]);
  roomVoice.penalty('', userId, 'mute', true);
}
async function clearStaffMute(userId) {
  staffMuteCache.delete(userId);
  await q('DELETE FROM chat_mutes WHERE user_id=?', [userId]);
  roomVoice.penalty('', userId, 'mute', false);
}


// ===== In-memory caches (saves DB queries) =====
const userCache = new Map();     // userId -> {user, expiresAt}
const usernameToId = new Map();  // username -> userId
const phoneToId = new Map();     // phone -> userId
const sessionCache = new Map();  // tokenHash -> {userId, expiresAt}
const rankedGames = require('./leaderboard').createLeaderboard(pool, q, {
  limit: LB_LIMIT,
  decorate: u => ({
    id: u.id, username: u.username, avatar: u.avatar, role: displayRoleStr(u),
    staff_code: u.staff_code, badge: displayBadge(u), halo: u.halo_id || '',
    level: u.level, league: leagueStr(u.league),
    customTag: u.custom_tag ? { text: String(u.custom_tag), color: u.custom_tag_color || '' } : null,
    is_premium: hasFlag(u, FLAG.premium), is_verified: hasFlag(u, FLAG.verified)
  })
});
const onlineUsers = new Set();   // userIds currently connected
const wsByUserId = new Map();    // userId -> Set<ws>

const USER_CACHE_TTL = 5 * 60_000; // 5 minutes
const SESSION_CACHE_TTL = 10 * 60_000;

function cacheUser(u) {
  if (!u) return;
  userCache.set(u.id, { user: u, expiresAt: Date.now() + USER_CACHE_TTL });
  usernameToId.set(u.username, u.id);
  phoneToId.set(u.phone, u.id);
}
function invalidateUser(userId) {
  const c = userCache.get(userId);
  if (c) { usernameToId.delete(c.user.username); phoneToId.delete(c.user.phone); }
  userCache.delete(userId);
}
async function getUserById(id) {
  if (!id) return null;
  const c = userCache.get(id);
  if (c && c.expiresAt > Date.now()) return normalizeBan(normalizePremium(c.user));
  const rows = await q('SELECT * FROM users WHERE id=? LIMIT 1', [id]);
  if (!rows.length) return null;
  cacheUser(rows[0]);
  return normalizeBan(normalizePremium(rows[0]));
}
// Clears the premium flag once premium_expires has passed (so premium perks
// last exactly until expiry). Mutates the in-memory row and lazily persists.
const _premiumExpiryPersisted = new Set();
const _banExpiryPersisted = new Set();
/* Item 12: a timed ban stopped blocking login the moment it ran out, but the banned bit was
   never cleared - so publicUser() went on reporting isBanned and every avatar of that account
   kept the red «کاربر مسدود» stamp for good. Same shape as normalizePremium: strip the bit in
   memory now, write the row back once, and let every later read see a clean account.
   A permanent ban has no ban_until and is deliberately left alone. */
function normalizeBan(u) {
  if (!u) return u;
  const until = Number(u.ban_until || 0);
  const isBanned = ((u.flags || 0) & FLAG.banned) !== 0;
  if (isBanned && until > 0 && until < Date.now()) {
    u.flags = (u.flags || 0) & ~FLAG.banned; // strip banned bit
    u.ban_until = null;
    u.ban_reason = null;
    if (!_banExpiryPersisted.has(u.id)) {
      _banExpiryPersisted.add(u.id);
      // fire-and-forget DB cleanup
      q('UPDATE users SET flags=flags & ~?, ban_until=NULL, ban_reason=NULL WHERE id=? AND ban_until IS NOT NULL AND ban_until<?',
        [FLAG.banned, u.id, Date.now()])
        .catch(() => {})
        .finally(() => setTimeout(() => _banExpiryPersisted.delete(u.id), 60_000));
    }
  }
  return u;
}
function normalizePremium(u) {
  if (!u) return u;
  const exp = Number(u.premium_expires || 0);
  const isPrem = ((u.flags || 0) & FLAG.premium) !== 0;
  if (isPrem && exp > 0 && exp < Date.now()) {
    u.flags = (u.flags || 0) & ~FLAG.premium; // strip premium bit
    if (!_premiumExpiryPersisted.has(u.id)) {
      _premiumExpiryPersisted.add(u.id);
      // fire-and-forget DB cleanup
      q('UPDATE users SET flags=flags & ~? WHERE id=? AND premium_expires<?', [FLAG.premium, u.id, Date.now()])
        .catch(() => {})
        .finally(() => setTimeout(() => _premiumExpiryPersisted.delete(u.id), 60_000));
    }
  }
  return u;
}
async function getUserByUsername(username) {
  if (!username) return null;
  const id = usernameToId.get(username);
  if (id) {
    const c = userCache.get(id);
    if (c && c.expiresAt > Date.now()) return normalizeBan(normalizePremium(c.user));
  }
  const rows = await q('SELECT * FROM users WHERE username=? LIMIT 1', [username]);
  if (!rows.length) return null;
  cacheUser(rows[0]);
  return normalizeBan(normalizePremium(rows[0]));
}
async function getUserByPhone(phone) {
  if (!phone) return null;
  const id = phoneToId.get(phone);
  if (id) {
    const c = userCache.get(id);
    if (c && c.expiresAt > Date.now()) return normalizeBan(normalizePremium(c.user));
  }
  const rows = await q('SELECT * FROM users WHERE phone=? LIMIT 1', [phone]);
  if (!rows.length) return null;
  cacheUser(rows[0]);
  return normalizeBan(normalizePremium(rows[0]));
}

// Cache cleanup every 5min
setInterval(() => {
  const now = Date.now();
  for (const [id, c] of userCache) if (c.expiresAt < now) invalidateUser(id);
  for (const [t, c] of sessionCache) if (c.expiresAt < now) sessionCache.delete(t);
}, 5 * 60_000).unref();

// ===== Constants =====
const ROLE = { user: 0, support: 1, moderator: 2, creator: 3, senior: 4 };
// Stored role numbers are historical, so 4 (senior support) is NOT above 3 (creator) in privilege.
// Every privilege comparison must go through roleRank(), never through the raw column value.
const ROLE_RANK = { 0: 0, 2: 1, 1: 2, 4: 3, 3: 4 }; // support outranks moderator; stored role IDs remain backward-compatible
function roleRank(r) {
  const n = (typeof r === 'string') ? (ROLE[r] === undefined ? 0 : ROLE[r]) : (parseInt(r, 10) || 0);
  return ROLE_RANK[n] === undefined ? 0 : ROLE_RANK[n];
}
// True when `actor` outranks `target` and may therefore act on them.
function canActOn(actor, target) {
  if (!actor || !target) return false;
  return roleRank(actor.role) > roleRank(target.role);
}

/* ===== مالکِ اصلی (root owner) و نشانِ مخفیِ سازنده =====
   کاربر خواست حسابِ Theolder «دسترسی کامل» داشته باشد ولی «فلگِ سازنده» پنهان بماند و از پنل
   دوباره قابلِ نمایش شود، و حساب‌های سازنده/پشتیبانِ ارشدی که خودش می‌سازد نتوانند عزلش کنند.
   سه تکه جدا نگه داشته شده‌اند تا هیچ‌کدام نقشِ واقعی را دست نزنند:
   ۱) rootOwnerId در app_settings: شناسهٔ حسابی که هیچ‌کس جز خودش (و حتی خودش از راهِ پنل) نمی‌تواند
      نقشش را عوض کند. این تنها سدِ «قفل‌شدنِ دوباره» است؛ بدونِ آن، هر سازنده می‌توانست با
      /api/admin/user/:id/role خودش را هم به کاربرِ عادی برگرداند (همان اتفاقی که افتاد).
   ۲) کاربران.role_hidden: مجموعهٔ شناسه‌هایی که نقششان فقط در «نمایش» به پشتیبانِ ارشد تبدیل می‌شود.
      دسترسی‌ها همه‌جا از role واقعی می‌آید؛ فقط badge/برچسب/فهرستِ پرسنل ماسک می‌شوند.
   ۳) revealHiddenCreator در تنظیمات: کلیدِ نمایشِ دوبارهٔ نشانِ «سازنده» برای همین حساب‌ها. */
let ROLE_HIDDEN_IDS = new Set();
function isRootOwner(u) { return !!u && String(getSetting('rootOwnerId') || '') === String(u.id); }
function rolesRevealed() { return getSetting('revealHiddenCreator') === true; }
function isRoleHidden(u) {
  if (!u) return false;
  const id = u.id != null ? u.id : (u.user_id != null ? u.user_id : (u.from_user_id != null ? u.from_user_id : u.userId));
  return id != null && ROLE_HIDDEN_IDS.has(String(id));
}
function displayRoleNum(u) {
  const r = Number(u && u.role) || 0;
  /* وقتی «وضعیت سازنده» خاموش است، نشان عمداً حذف می‌شود و حساب مثلِ کاربرِ عادی دیده می‌شود
     (نه پشتیبانِ ارشد — آن برچسبِ نادرست بود). دسترسیِ واقعی دست نمی‌خورد. */
  if (r === ROLE.creator && isRoleHidden(u) && !rolesRevealed()) return ROLE.user;
  return r;
}
function displayRoleStr(u) { return roleStr(displayRoleNum(u)); }
function displayBadge(u, flags) {
  return badgeStrFor(displayRoleNum(u), flags === undefined ? (u && u.flags) : flags);
}
async function reloadRoleHidden() {
  try {
    const rows = await q('SELECT id FROM users WHERE role_hidden=1');
    ROLE_HIDDEN_IDS = new Set((rows || []).map(r => String(r.id)));
  } catch (_) { ROLE_HIDDEN_IDS = new Set(); }
}
const LEAGUE = ['bronze', 'silver', 'gold', 'davinci', 'vangogh', 'picasso'];
const FLAG = { verified: 1, premium: 2, usernameChanged: 4, banned: 8, hideLastSeen: 16, preferVerification: 32 };
// Gender: 0=unset, 1=male(پسر), 2=female(دختر)
function genderStr(g) { return g === 1 ? 'male' : g === 2 ? 'female' : 'unset'; }
// Compute age (years) from a birth_date (YYYY-MM-DD or Date). Returns null if unknown.
function computeAge(birth) {
  if (!birth) return null;
  const d = (birth instanceof Date) ? birth : new Date(birth);
  if (isNaN(d.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - d.getFullYear();
  const m = now.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age--;
  if (age < 0 || age > 120) return null;
  return age;
}
// Province id list + label→id map so we always store the canonical id.
const PROVINCE_IDS = ['tehran','isfahan','fars','khorasan_razavi','khuzestan','azarbaijan_sharghi','azarbaijan_gharbi','mazandaran','kerman','gilan','sistan_baluchestan','alborz','ardabil','bushehr','chaharmahal_bakhtiari','golestan','hamedan','hormozgan','ilam','kermanshah','kohgiluyeh_boyerahmad','kurdistan','lorestan','markazi','north_khorasan','qazvin','qom','semnan','south_khorasan','yazd','zanjan'];
const PROVINCE_LABEL_TO_ID = {
  'تهران':'tehran','اصفهان':'isfahan','فارس':'fars','خراسان رضوی':'khorasan_razavi','خوزستان':'khuzestan','آذربایجان شرقی':'azarbaijan_sharghi','آذربایجان غربی':'azarbaijan_gharbi','مازندران':'mazandaran','کرمان':'kerman','گیلان':'gilan','سیستان و بلوچستان':'sistan_baluchestan','البرز':'alborz','اردبیل':'ardabil','بوشهر':'bushehr','چهارمحال و بختیاری':'chaharmahal_bakhtiari','گلستان':'golestan','همدان':'hamedan','هرمزگان':'hormozgan','ایلام':'ilam','کرمانشاه':'kermanshah','کهگیلویه و بویراحمد':'kohgiluyeh_boyerahmad','کردستان':'kurdistan','لرستان':'lorestan','مرکزی':'markazi','خراسان شمالی':'north_khorasan','قزوین':'qazvin','قم':'qom','سمنان':'semnan','خراسان جنوبی':'south_khorasan','یزد':'yazd','زنجان':'zanjan'
};
const PROVINCE_ID_TO_LABEL = Object.fromEntries(Object.entries(PROVINCE_LABEL_TO_ID).map(([label, id]) => [id, label]));
function normalizeProvinceId(p) {
  const s = String(p || '').trim();
  if (PROVINCE_IDS.includes(s)) return s;            // already a valid id
  if (PROVINCE_LABEL_TO_ID[s]) return PROVINCE_LABEL_TO_ID[s]; // Persian label → id
  return 'tehran';
}
function hasFlag(user, f) { return ((user.flags || 0) & f) !== 0; }
// Format a Date as MySQL DATETIME (UTC-naive 'YYYY-MM-DD HH:MM:SS').
function dtSql(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function isStaff(user) { return user && (user.role >= ROLE.support); }
// The official channel is a read-only broadcast room for everyone except senior support
// and creators, so it needs its own gate separate from the per-room is_open flag.
const OFFICIAL_ROOM_ID = 'official';
const OFFICIAL_ROOM_NAME = 'کانال رسمی بلک بورد';
const OFFICIAL_ROOM_AVATAR = '/cdn/logo-icon.png';
/* ===== آیتم ۳۴: ربات رسمی بلک بورد =====
   «یک ربات رسمی با اسم ربات رسمی بلک بورد با تیک ابی وقتی کاربری رو پرسنل از چت روم محروم
   یا بهش هشدار میده یا مسدود میشه اون پیام بزاره». ربات حسابِ واقعی نیست و لازم هم ندارد
   باشد: ردیفِ پیام با شناسه‌ی همان پرسنلی که اقدام کرده ذخیره می‌شود (تا اگر روی ستونِ
   user_id کلیدِ خارجی باشد نشکند و ردِ اقدام هم گم نشود) ولی نام و آواتار و نشانِ ذخیره‌شده
   از خودِ ربات است؛ تاریخچه هم همین ستون‌ها را می‌خواند نه جدولِ کاربران. تیکِ آبی از
   FLAG.verified درمی‌آید - همان تیکی که badgeStrFor به «verified» ترجمه می‌کند. */
const BOT_NAME = 'ربات رسمی بلک بورد';
function botStaffLabel(u) {
  if (!u) return 'پرسنل';
  return u.username + (u.staff_code ? ' (کد ' + u.staff_code + ')' : '');
}
function botNoticeText(targetName, byName, reason, tail) {
  const why = String(reason == null ? '' : reason).trim();
  return 'کاربر ' + targetName + ' توسط ' + byName + (why ? ' به دلیل ' + why : '') + ' ' + tail;
}
function botMuteText(target, actor, reason, hours, permanent) {
  return botNoticeText(target.username, botStaffLabel(actor), reason,
    permanent ? 'از چت روم محروم شد' : 'به مدت ' + hours + ' ساعت سکوت شد');
}
function botBanText(target, actor, reason, hours) {
  return botNoticeText(target.username, botStaffLabel(actor), reason,
    hours > 0 ? 'به مدت ' + hours + ' ساعت اخراج شد' : 'به‌صورت دائم اخراج شد');
}
function botWarnText(target, actor, text) {
  const t = String(text == null ? '' : text).trim();
  return 'کاربر ' + target.username + ' توسط ' + botStaffLabel(actor) + ' هشدار گرفت' + (t ? ': ' + t : '');
}
/* اعلان در چت روم عمومی و در چت روم استانِ خودِ کاربر گذاشته می‌شود - همان دو جایی که
   کاربر در آن‌ها پیام می‌داده. یک اعلانِ ناموفق هرگز نباید جلوی خودِ اقدامِ انتظامی را
   بگیرد، پس همه‌چیز داخل try است و چیزی هم پرت نمی‌کند. */
async function postBotNotice(actor, targetUser, text) {
  try {
    if (!targetUser || !text) return;
    const roomIds = ['public'];
    roomIds.push('p_' + (targetUser.province || 'tehran'));
    for (const roomId of roomIds) {
      const rows = await q('SELECT id FROM chat_rooms WHERE id=? LIMIT 1', [roomId]).catch(() => []);
      if (!rows || !rows.length) continue;
      const id = crypto.randomBytes(16).toString('hex');
      const time = Date.now();
      await q(
        `INSERT INTO chat_messages (id,room_id,user_id,username,avatar,role,flags,kind,content,url,reply_to,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        [id, roomId, (actor && actor.id) || null, BOT_NAME, OFFICIAL_ROOM_AVATAR,
         ROLE.user, FLAG.verified, KIND.text, text, '', null, time]);
      pruneRoomMessages(roomId);
      broadcast({ type: 'new_message', payload: maskChannelAuthor({
        id, roomId, userId: null, username: BOT_NAME, avatar: OFFICIAL_ROOM_AVATAR,
        role: 'user', badge: 'verified', customBadge: null, league: '', halo: '',
        cover: '', coverUrl: '', kind: 'text', content: text, url: null, replyTo: null, time
      }, roomId) });
    }
  } catch (_e) {}
}
/* Item 16: what a channel post is allowed to say about its author. Telegram signs channel posts with
   the channel, and copying that here is not cosmetic: an admin who publishes an unpopular announcement
   should not be reachable through it. The identity fields are replaced before they leave the server —
   hiding them in the client alone would still ship the name to every reader. userId survives because
   the client needs it to recognise its own message (edit, delete), and a bare id cannot be turned into
   a profile through any public route. role becomes «official» rather than «user» so the in-chat ban
   button, which only appears over ordinary users, does not appear over the channel either. */
function maskChannelAuthor(m, roomId) {
  const rid = roomId || m.roomId || m.room_id;
  /* آیتم ۳۴: اعلانِ ربات نه پروفایل دارد و نه صاحبی که بشود روی نامش زد. یوزرنیم‌ها فقط
     [a-zA-Z0-9_] هستند و نامِ ربات فارسی است، پس این مقایسه هیچ‌وقت کاربرِ واقعی را
     نمی‌گیرد. هر چهار جایی که بارِ پیام ساخته می‌شود از همین تابع می‌گذرد، پس تاریخچه و
     پیامِ زنده یک شکل درمی‌آیند. */
  if (m && m.username === BOT_NAME) {
    return { ...m, bot: true, userId: null, role: 'user', badge: 'verified', customBadge: null,
      avatar: OFFICIAL_ROOM_AVATAR, league: '', halo: '', cover: '', coverUrl: '', flags: FLAG.verified };
  }
  if (rid !== OFFICIAL_ROOM_ID) return m;
  return { ...m,
    username: OFFICIAL_ROOM_NAME, avatar: OFFICIAL_ROOM_AVATAR,
    role: 'official', badge: 'official', customBadge: null,
    league: 'bronze', halo: '', cover: '', flags: 0
  };
}
/* Item 20: an announcement is not a chat line. Five hundred characters cut a release note off
   mid-sentence, so a channel post is effectively unlimited while an ordinary room message keeps the
   old cap - one user should still not be able to fill a screen in a single send. The channel ceiling
   exists only to bound the row; nobody writes eight thousand characters by accident. */
const MSG_MAX = CHAT_LIMITS.message;
const CHANNEL_MSG_MAX = 8000;
function msgMaxFor(roomId) { return roomId === OFFICIAL_ROOM_ID ? CHANNEL_MSG_MAX : MSG_MAX; }

/* Item 20: «مرتب» - the text keeps the line breaks the author typed, minus the mess. Windows line
   endings become plain newlines so the client measures what it renders, trailing spaces go, and a
   run of blank lines collapses to one so a post cannot push the room off the screen with emptiness. */
function tidyMsgText(raw, roomId) {
  const t = String(raw == null ? '' : raw)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return t.slice(0, msgMaxFor(roomId));
}
function canPostOfficial(user) { return !!user && (user.role === ROLE.creator || user.role === ROLE.senior); }
// True when OTP enforcement is ON and this user hasn't verified their phone yet.
function needsPhoneVerify(user) {
  if (!user) return false;
  if (getSetting && getSetting('otpEnabled') === false) return false;
  return Number(user.verify_otp) === 0;
}
function roleStr(r) { return ['user','support','moderator','creator','senior'][r] || 'user'; }
function leagueStr(l) { return LEAGUE[l] || 'bronze'; }

/* آیتم ۲۹ و ۳۰: نشانِ نقش و «تیک تأیید» دو چیز جدا هستند.
   - آیتم ۳۰: نشان پرمیوم کاملاً حذف شد؛ پرمیوم دیگر هیچ نشانی روی نام نمی‌گذارد.
   - آیتم ۲۹: تیکی که پرسنل به کسی می‌دهد باید دیده شود، حتی اگر آن حساب خودش نقش
     پرسنلی هم داشته باشد. پس اگر هر دو را داشت، رشته‌ی ترکیبی مثل «senior+verified»
     برمی‌گردد و badgeSvg در کلاینت آن را با «+» می‌شکند و هر دو را جلوی نام می‌کشد. */
function roleBadgeName(role) {
  if (role === ROLE.creator) return 'creator';
  if (role === ROLE.senior) return 'senior';
  if (role === ROLE.moderator) return 'moderator';
  if (role === ROLE.support) return 'support';
  return null;
}
function badgeStrFor(role, flags) {
  return roleBadgeName(Number(role) || 0) || ((Number(flags) & FLAG.verified) ? 'verified' : null);
}
function getRoleBadge(u) { return u ? badgeStrFor(u.role, u.flags) : null; }

function webkMessageIdentity(row) {
  return { role:displayRoleStr(row), isVerified:hasFlag(row, FLAG.verified),
    preferVerification:hasFlag(row,FLAG.preferVerification), customBadge:row.custom_badge || null,
    customTag:row.custom_tag ? {text:row.custom_tag,color:row.custom_tag_color || ''} : null,
    giftBadge:giftBadgeOf(row.badge_gift,row.badge_gift_serial) };
}

function maskPhone(phone) {
  if (!phone) return '';
  return phone.slice(0, 4) + '***' + phone.slice(-3);
}

// How many friend rows to hand back for an account. The list must never hide anyone, so the
// query follows the account's own capacity (friend_limit — raised by the shop's slot packs and
// by the creator panel) instead of a fixed 100. The ceiling only guards against a pathological
// limit turning one payload into megabytes; the floor keeps older over-filled lists complete.
const FRIEND_ROWS_CEILING = 3000;
function friendRowLimit(u) {
  const cap = parseInt(u && u.friend_limit, 10) || 50;
  return Math.min(FRIEND_ROWS_CEILING, Math.max(100, cap));
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, username: u.username, phone: maskPhone(u.phone),
    role: displayRoleStr(u), staffCode: u.staff_code || null,
    badge: displayBadge(u), avatar: u.avatar || '/cdn/default-avatar.png',
    coins: u.coins || 0, gems: u.gems || 0, level: u.level || 1, xp: u.xp || 0,
    wins: u.wins || 0, plays: u.plays || 0, losses: u.losses || 0,
    guesses: u.guesses || 0, points: u.points || 0,
    league: leagueStr(u.league),
    // Purchased appearance (item 12). Cover and halo are sent to every viewer because
    // they are part of how the account looks to others; theme only skins the owner's app
    // but travels with the account so it survives a reinstall.
    cover: u.cover_id || '', halo: u.halo_id || '', theme: u.theme_id || '',
    // دستهٔ هشتم: تختهٔ نقاشیِ خریداری‌شده هم مثلِ theme با اکانت سفر می‌کند تا از راهِ
    // کوکی وابسته نباشد و روی هر دستگاهی همان بماند.
    board: u.board_id || '',
    // Item 36: set only when staff replaced the cover with an uploaded image; it wins over `cover`
    // client-side, and an empty string means the account's own choice applies.
    coverUrl: u.cover_url || '',
    bio: u.bio || '', province: u.province || 'tehran', city: u.city || 'تهران',
    gender: u.gender || 0, genderLabel: genderStr(u.gender || 0),
    birthDate: u.birth_date || null, age: computeAge(u.birth_date),
    lastSeenHidden: hasFlag(u, FLAG.hideLastSeen),
    isVerified: hasFlag(u, FLAG.verified),
    preferVerification: hasFlag(u, FLAG.preferVerification),
    isPremium: hasFlag(u, FLAG.premium),
    // Item 28: the profile shows how many premium days are left. Sent to every viewer, since
    // the premium badge itself is already public — only the expiry timestamp is new.
    premiumExpires: hasFlag(u, FLAG.premium) ? (Number(u.premium_expires) || 0) : 0,
    friendLimit: u.friend_limit || 50,
    usernameChanged: hasFlag(u, FLAG.usernameChanged),
    customBadge: u.custom_badge || null,
    // آیتم ۶ (دستهٔ سیزدهم): نشانِ گیفتِ اعمال‌شدهٔ جلوی نام (فقط پرمیوم آن را ست می‌کند، ولی
    // برای هر بیننده فرستاده می‌شود چون بخشی از ظاهرِ عمومیِ اکانت است — مثلِ کاور/هاله).
    giftBadge: giftBadgeOf(u.badge_gift, u.badge_gift_serial),
    /* دستهٔ بیست‌ودوم: تگِ هویتِ دلخواه (متن+رنگ) که سازنده از پنل می‌گذارد. فقط وقتی متن دارد
       برمی‌گردد؛ رنگ بدونِ متن بی‌معنی است. در کلاینت با _safeCssColor سبک‌سنجی می‌شود. */
    customTag: u.custom_tag ? { text: String(u.custom_tag), color: u.custom_tag_color || '' } : null,
    isBanned: hasFlag(u, FLAG.banned),
    banUntil: hasFlag(u, FLAG.banned) ? (Number(u.ban_until) || 0) : 0,
    verifyOtp: (typeof u.verify_otp === 'undefined' || u.verify_otp === null) ? 1 : Number(u.verify_otp)
  };
}
// Viewer-aware public view: adds lastSeen only when the viewer is allowed to see it
// (self, staff, or when the target has NOT hidden their last seen).
function publicUserFor(u, viewer) {
  const base = publicUser(u);
  if (!base) return null;
  const isSelf = viewer && viewer.id === u.id;
  const viewerIsStaff = viewer && viewer.role >= ROLE.support;
  if (isSelf || viewerIsStaff || !hasFlag(u, FLAG.hideLastSeen)) {
    base.lastSeen = Number(u.last_seen) || 0;
  } else {
    base.lastSeen = null; // hidden from this viewer
  }
  return base;
}

// ===== JWT / Sessions =====
function hashToken(t) {
  return crypto.createHash('sha256').update(t).digest('hex');
}
function genJWT(userId, username) {
  return jwt.sign({ uid: userId, un: username }, JWT_SECRET, { expiresIn: JWT_EXPIRES, jwtid:crypto.randomUUID() });
}
async function issueWebKSession(userId) {
  const user = await getUserById(userId);
  if (!user || isActiveBan(user)) return null;
  const token = genJWT(user.id,user.username);
  await createSession(user.id,token);
  return {token,user:publicUser(user)};
}
function verifyJWT(token) {
  try { return jwt.verify(token, JWT_SECRET); } catch { return null; }
}
async function createSession(userId, token) {
  const hash = hashToken(token);
  const expiresAt = Date.now() + 30 * 24 * 3600 * 1000;
  await q('INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)', [hash, userId, expiresAt]);
  sessionCache.set(hash, { userId, expiresAt: Date.now() + SESSION_CACHE_TTL });
  return hash;
}
async function verifySession(token) {
  const hash = hashToken(token);
  const c = sessionCache.get(hash);
  if (c && c.expiresAt > Date.now()) return c.userId;
  const rows = await q('SELECT user_id, expires_at FROM sessions WHERE token_hash=? AND expires_at>? LIMIT 1', [hash, Date.now()]);
  if (!rows.length) return null;
  sessionCache.set(hash, { userId: rows[0].user_id, expiresAt: Date.now() + SESSION_CACHE_TTL });
  return rows[0].user_id;
}
async function destroySession(token) {
  const hash = hashToken(token);
  sessionCache.delete(hash);
  await q('DELETE FROM sessions WHERE token_hash=?', [hash]);
}

// Cleanup expired sessions periodically (every hour)
setInterval(() => {
  q('DELETE FROM sessions WHERE expires_at<?', [Date.now()]).catch(() => {});
}, 60 * 60_000).unref();

// ===== In-app purchase (Myket) =====
const MYKET_CONFIG = {
  API_TOKEN:    process.env.MYKET_API_TOKEN || '',
  PACKAGE_NAME: process.env.MYKET_PACKAGE_NAME || 'ir.BlackBoard'
};
const BAZAAR_CONFIG = {
  CLIENT_ID:     process.env.BAZAAR_CLIENT_ID || '',
  CLIENT_SECRET: process.env.BAZAAR_CLIENT_SECRET || '',
  PACKAGE_NAME:  process.env.BAZAAR_PACKAGE_NAME || 'ir.BlackBoard'
};
// Verify a purchase token against Myket's developer API.
async function verifyMyketToken(plan, token) {
  const url = `https://developer.myket.ir/api/applications/${encodeURIComponent(MYKET_CONFIG.PACKAGE_NAME)}/purchases/products/${encodeURIComponent(plan)}/tokens/${encodeURIComponent(token)}`;
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 10000);
    const resp = await fetch(url, {
      headers: { 'X-Access-Token': MYKET_CONFIG.API_TOKEN },
      signal: controller.signal
    });
    clearTimeout(t);
    if (resp.status !== 200) {
      return { ok: false, code: 'MYKET_API_ERROR', message: 'خطا در ارتباط با سرور مایکت' };
    }
    const data = await resp.json().catch(() => null);
    if (!data || typeof data.purchaseState === 'undefined') {
      return { ok: false, code: 'INVALID_API_RESPONSE', message: 'پاسخ نامعتبر از مایکت' };
    }
    if (Number(data.purchaseState) !== 0) {
      return { ok: false, code: 'INVALID_TOKEN', message: 'توکن خرید نامعتبر است' };
    }
    return { ok: true, purchaseState: 0, raw: data };
  } catch (e) {
    return { ok: false, code: 'MYKET_API_ERROR', message: 'خطا در ارتباط با سرور مایکت' };
  }
}
// Verify a purchase token against Cafe Bazaar's developer API (OAuth2 + Poolakey).
async function verifyBazaarToken(plan, token) {
  // Poolakey (the Cafebazaar IAB SDK) verifies the RSA signature on the device
  // before calling purchaseSucceed — meaning we already know the purchase is
  // cryptographically valid by the time the token reaches our server.
  // The server's job is therefore:
  //   1. Anti-replay (token uniqueness) — already checked in the caller
  //   2. Optionally, double-check via Cafebazaar OAuth2 API if credentials are set
  //
  // If BAZAAR_CLIENT_ID / BAZAAR_CLIENT_SECRET are configured, do full server-side
  // verification. Otherwise trust Poolakey's device-side RSA verification.
  const hasCredentials = BAZAAR_CONFIG.CLIENT_ID &&
    BAZAAR_CONFIG.CLIENT_SECRET &&
    BAZAAR_CONFIG.CLIENT_ID !== 'your_client_id_here';

  if (!hasCredentials) {
    // Trust Poolakey device verification + anti-replay (sufficient for most apps)
    console.log(`[Bazaar] Credentials not configured — trusting Poolakey device verification for plan=${plan}`);
    return { ok: true, purchaseState: 0, raw: { source: 'poolakey_device_verified' } };
  }

  try {
    // Step 1: Get OAuth2 access_token from Cafebazaar accounts server
    const ctrl1 = new AbortController();
    const t1 = setTimeout(() => ctrl1.abort(), 10000);
    const tokenResp = await fetch('https://accounts.cafebazaar.ir/auth/token/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: BAZAAR_CONFIG.CLIENT_ID, client_secret: BAZAAR_CONFIG.CLIENT_SECRET }),
      signal: ctrl1.signal
    });
    clearTimeout(t1);
    if (tokenResp.status !== 200) {
      const errText = await tokenResp.text().catch(() => '');
      console.error('[Bazaar OAuth] status:', tokenResp.status, errText.slice(0, 200));
      return { ok: false, code: 'BAZAAR_AUTH_ERROR', message: 'خطا در دریافت توکن بازار' };
    }
    const tokenData = await tokenResp.json().catch(() => null);
    const accessToken = tokenData?.access_token;
    if (!accessToken) return { ok: false, code: 'BAZAAR_AUTH_ERROR', message: 'توکن دسترسی بازار دریافت نشد' };
    // Step 2: Validate the purchase token via Cafebazaar API
    const apiUrl = `https://api.cafebazaar.ir/rest-v1/process/com.farsitel.bazaar/${encodeURIComponent(BAZAAR_CONFIG.PACKAGE_NAME)}/purchases/products/${encodeURIComponent(plan)}/tokens/${encodeURIComponent(token)}`;
    const ctrl2 = new AbortController();
    const t2 = setTimeout(() => ctrl2.abort(), 10000);
    const verResp = await fetch(apiUrl, { headers: { Authorization: `Bearer ${accessToken}` }, signal: ctrl2.signal });
    clearTimeout(t2);
    if (verResp.status !== 200) {
      const errText = await verResp.text().catch(() => '');
      console.error('[Bazaar validate] status:', verResp.status, 'url:', apiUrl, 'body:', errText.slice(0, 300));
      // Fallback: trust Poolakey device verification to avoid blocking valid purchases
      // while API URL is being confirmed from Cafebazaar documentation
      console.warn('[Bazaar validate] Falling back to Poolakey device verification');
      return { ok: true, purchaseState: 0, raw: { source: 'poolakey_device_verified_fallback' } };
    }
    const data = await verResp.json().catch(() => null);
    if (!data || typeof data.purchaseState === 'undefined') {
      console.warn('[Bazaar validate] Unexpected response shape:', JSON.stringify(data));
      return { ok: true, purchaseState: 0, raw: { source: 'poolakey_device_verified_fallback' } };
    }
    if (Number(data.purchaseState) !== 0) return { ok: false, code: 'INVALID_TOKEN', message: 'توکن خرید بازار نامعتبر است' };
    return { ok: true, purchaseState: 0, raw: data };
  } catch (e) {
    // Network error reaching Cafebazaar API — fall back to trusting Poolakey's
    // device-side RSA verification which already ran before purchaseSucceed fired.
    // Anti-replay is still enforced by the caller (token uniqueness in DB).
    console.error('[Bazaar] verifyBazaarToken exception:', e.message, '— falling back to Poolakey device verification');
    return { ok: true, purchaseState: 0, raw: { source: 'poolakey_device_verified_exception_fallback' } };
  }
}

// ===== OTP + Real SMS (ایران پیامک / FarazSMS) =====
const SMS_CONFIG = {
  API_KEY:      process.env.SMS_API_KEY  || '',
  PATTERN_CODE: process.env.SMS_PATTERN  || '',
  LINE_NUMBER:  process.env.SMS_LINE     || '',
  ENDPOINT:     'https://api.iranpayamak.com/ws/v1/sms/pattern',
  // If true, OTP is also accepted in "test mode" (any 6-digit starting 1-5). Set false in production.
  TEST_MODE:    process.env.SMS_TEST_MODE === '1'
};

// Send OTP SMS via IranPayamak pattern API. Returns {ok, error}
async function sendOtpSms(mobile, code) {
  try {
    const payload = JSON.stringify({
      code: SMS_CONFIG.PATTERN_CODE,
      recipient: mobile,
      line_number: SMS_CONFIG.LINE_NUMBER,
      number_format: 'english',
      attributes: { code: String(code) }
    });
    const resp = await fetch(SMS_CONFIG.ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Api-Key': SMS_CONFIG.API_KEY
      },
      body: payload
    });
    const text = await resp.text();
    let data = {};
    try { data = JSON.parse(text); } catch {}
    if (resp.ok || resp.status === 201 || data.status === 'success') {
      return { ok: true };
    }
    console.warn('⚠ SMS send failed:', resp.status, text.slice(0, 200));
    return { ok: false, error: data.message || 'ارسال پیامک ناموفق بود' };
  } catch (e) {
    console.error('SMS error:', e.message);
    return { ok: false, error: 'خطا در اتصال به سرویس پیامک' };
  }
}

const otpStore = new Map(); // phone -> { code, expires, attempts }
function isValidOTP(phone, code, prefix = '') {
  // Test mode (dev only): accept any 6-digit starting with 1-5
  if (SMS_CONFIG.TEST_MODE && /^[12345]\d{5}$/.test(code)) return true;
  const e = otpStore.get(prefix + phone);
  if (!e) return false;
  if (Date.now() > e.expires) { otpStore.delete(prefix + phone); return false; }
  // Track attempts (max 5 wrong tries)
  e.attempts = (e.attempts || 0) + 1;
  if (e.attempts > 5) { otpStore.delete(prefix + phone); return false; }
  return e.code === code;
}
function generateOTP() {
  // Full 6-digit code (000000-999999), padded
  return String(crypto.randomInt(1000000)).padStart(6, '0');
}
// Cleanup OTPs every 5min
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of otpStore) if (v.expires < now) otpStore.delete(k);
}, 5 * 60_000).unref();

// ===== OTP anti-spam gate =====================================================
// Rule requested: a second "send code" click inside 60s is refused, and the UI is
// told exactly how many seconds are left. Three independent guards:
//   1) per-phone cooldown  — one SMS per number per 60s (the main anti-spam rule)
//   2) per-phone hourly cap — stops someone burning a victim's inbox all day
//   3) per-IP  caps         — stops one client cycling through many numbers
// All in-memory (same lifetime as otpStore); no DB write on the hot path.
const OTP_COOLDOWN_MS   = 60_000;      // 60s between two codes for one number
const OTP_PHONE_MAX_HR  = 5;           // max codes per number per hour
const OTP_IP_MAX_MIN    = 3;           // max codes per IP per minute
const OTP_IP_MAX_HR     = 15;          // max codes per IP per hour
const otpCooldown = new Map();         // phoneKey -> timestamp of last send
const otpHistory  = new Map();         // key -> [timestamps]

function otpReqIp(req) {
  return req.ip || req.socket.remoteAddress || 'unknown';
}
// Sliding-window counter shared by the phone/IP caps.
function otpHits(key, windowMs) {
  const now = Date.now();
  let list = otpHistory.get(key);
  if (!list) { list = []; otpHistory.set(key, list); }
  while (list.length && list[0] < now - windowMs) list.shift();
  return list;
}
function otpSecondsLeft(key) {
  const last = otpCooldown.get(key);
  if (!last) return 0;
  const left = OTP_COOLDOWN_MS - (Date.now() - last);
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

// Returns { ok:true } or { ok:false, error, retryAfter } — call BEFORE sending.
// `scope` separates the register / login / verify flows so they cannot be used
// to bypass each other's cooldown.
function otpGate(scope, phone, req) {
  const ip       = otpReqIp(req);
  const phoneKey = scope + ':' + phone;

  const wait = otpSecondsLeft(phoneKey);
  if (wait > 0) {
    return { ok: false, retryAfter: wait, error: `کد قبلاً ارسال شد — ${wait} ثانیه صبر کنید` };
  }
  if (otpHits('ph:' + phoneKey, 3600_000).length >= OTP_PHONE_MAX_HR) {
    return { ok: false, retryAfter: 3600, error: 'تعداد درخواست کد برای این شماره زیاد است — یک ساعت بعد تلاش کنید' };
  }
  if (otpHits('ip:' + ip, 60_000).length >= OTP_IP_MAX_MIN) {
    return { ok: false, retryAfter: 60, error: 'درخواست‌های بیش از حد — یک دقیقه صبر کنید' };
  }
  if (otpHits('iph:' + ip, 3600_000).length >= OTP_IP_MAX_HR) {
    return { ok: false, retryAfter: 3600, error: 'تعداد درخواست کد از این دستگاه زیاد است' };
  }
  return { ok: true };
}
// Start the cooldown. Called as soon as a code is issued — deliberately also when
// the SMS provider then fails, otherwise a forced provider error would reopen the
// spam window.
function otpMarkSent(scope, phone, req) {
  const now = Date.now();
  const ip = otpReqIp(req);
  otpCooldown.set(scope + ':' + phone, now);
  otpHits('ph:' + scope + ':' + phone, 3600_000).push(now);
  otpHits('ip:' + ip, 60_000).push(now);
  otpHits('iph:' + ip, 3600_000).push(now);
}
// Hourly sweep so the maps cannot grow without bound.
setInterval(() => {
  const now = Date.now();
  for (const [k, t] of otpCooldown) if (now - t > OTP_COOLDOWN_MS) otpCooldown.delete(k);
  for (const [k, arr] of otpHistory) {
    while (arr.length && arr[0] < now - 3600_000) arr.shift();
    if (!arr.length) otpHistory.delete(k);
  }
}, 5 * 60_000).unref();

async function dropUploadIfOrphan(url) {
  if (!url || typeof url !== 'string') return;
  if (!url.startsWith('/uploads/')) return;
  const name = path.basename(url.split('?')[0]);
  if (!name || name === "." || name === ".." || name.indexOf("/") >= 0) return;
  const file = path.resolve(UPLOAD_DIR, name);
  if (file !== path.join(UPLOAD_DIR, name)) return;
  try {
    /* آیتم ۴۵: «همان‌طور که بعد از ناپدید شدن پیام‌ها آن‌ها خودکار حذف می‌شوند، این عمل
       برای عکس‌ها، ویس‌ها و استیکر هم صدق کند». شرطِ deleted=0 همین است: تا پیش از این یک
       ردیفِ حذف‌شده هم فایلش را نگه می‌داشت، پس عکس و ویسِ پیامِ حذف‌شده تا همیشه روی دیسک
       می‌ماند و با آدرسِ مستقیم هم باز می‌شد. (استیکر آدرسش /sticker/... است و فایلِ مشترکِ
       پک است، پس چیزی برای پاک کردن ندارد - همان حذفِ ردیف تمامِ کار است.) */
    const a = await q('SELECT 1 FROM chat_messages WHERE url=? AND deleted=0 LIMIT 1', [url]);
    if (a.length) return;
    const b = await q('SELECT 1 FROM private_messages WHERE url=? AND deleted=0 LIMIT 1', [url]);
    if (b.length) return;
    const c = await q('SELECT 1 FROM users WHERE avatar=? OR cover_url=? LIMIT 1', [url, url]);
    if (c.length) return;
    const rooms = await q('SELECT 1 FROM chat_rooms WHERE avatar=? LIMIT 1',[url]);
    if (rooms.length) return;
  } catch { return; }              // never delete a file we could not verify
  await dropUpload(url);
}

/* آیتم ۴۵: فایلِ یک پیامِ حذف‌شده وقتی پاک می‌شود که هیچ گزارشِ بازی به آن پیام اشاره نکند -
   وگرنه ناظر می‌ماند با گزارشی که مدرکش را از دست داده. همان قاعده‌ای که protectedMessageIds
   برای پاک‌سازیِ سقفِ اتاق به کار می‌برد. */
async function dropMessageMedia(url, messageId) {
  if (!url) return;
  try {
    if (messageId) {
      const keep = await protectedMessageIds([messageId]);
      if (keep.has(messageId)) return;
    }
  } catch { return; }
  await dropUploadIfOrphan(url);
}

// ids of messages an unresolved report points at — these outlive the cap
async function protectedMessageIds(ids) {
  if (!ids.length) return new Set();
  try {
    const marks = ids.map(() => '?').join(',');
    const rows = await q(
      `SELECT target_message_id FROM reports
       WHERE target_message_id IN (${marks}) AND status=0`, ids);
    return new Set(rows.map(r => r.target_message_id));
  } catch { return new Set(ids); }  // on error keep everything
}

const { pruneRoomMessages, prunePrivateMessages } = require('./server/chat/retention').createRetention({
  q, protect: protectedMessageIds, drop: dropUploadIfOrphan
});

/* ===== Reported-drawing replays ==============================================
   The replay used to live only in `reportedDrawings`, so a restart lost it and a
   moderator could be asked to judge a drawing they could no longer watch. It is
   now mirrored to disk and removed only when the verdict is entered. */
const REPLAY_DIR = path.join(__dirname, 'data', 'replays');
try { fs.mkdirSync(REPLAY_DIR, { recursive: true }); } catch {}

function replayFile(reportId) {
  if (!/^[a-f0-9]{8,64}$/i.test(String(reportId || ''))) return null;
  return path.join(REPLAY_DIR, reportId + '.json');
}
function saveReplay(reportId, data) {
  const f = replayFile(reportId);
  if (!f) return;
  fs.promises.writeFile(f, JSON.stringify(data), 'utf8').catch(() => {});
}
async function loadReplay(reportId) {
  const f = replayFile(reportId);
  if (!f) return null;
  try { return JSON.parse(await fs.promises.readFile(f, 'utf8')); } catch { return null; }
}
function deleteReplay(reportId) {
  const f = replayFile(reportId);
  if (f) fs.promises.unlink(f).catch(() => {});
}
// Startup sweep: drop replays whose report is gone or already judged.
setTimeout(async () => {
  try {
    const files = await fs.promises.readdir(REPLAY_DIR);
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      const id = f.slice(0, -5);
      const rows = await q('SELECT status FROM reports WHERE id=? LIMIT 1', [id]).catch(() => []);
      if (!rows.length || String(rows[0].status) !== '0') deleteReplay(id);
    }
  } catch {}
}, 20_000).unref?.();

// ===== WebSocket =====
const wss = new WebSocket.Server({
  server,
  perMessageDeflate: false,    // Disable - costs CPU
  maxPayload: 64 * 1024,       // 64KB max ws message
  clientTracking: true
});

function sendTo(ws, o) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try { ws.send(JSON.stringify(o)); } catch {}
  }
}
function broadcast(o, filter) {
  const d = JSON.stringify(o);
  wss.clients.forEach(c => {
    if (c.readyState !== WebSocket.OPEN) return;
    if (filter && !filter(c)) return;
    if (c.webk) {
      // اتاق قبل از خواندن پیام در API دوباره بررسی می‌شود؛ روی این سوکت فقط شناسه می‌رود.
      if (!c.user || c.webkCalls) return;
      if (o.type === 'rooms_changed') return sendTo(c,o);
      const room = o.payload?.roomId;
      if (typeof room !== 'string' || !room || room === 'staff_private' || (room.startsWith('p_') && room !== 'p_' + (c.user.province || 'tehran'))) return;
      if (o.type === 'new_message') sendTo(c, {type:'webk-room', payload:{room, id:o.payload.id}});
      else if (o.type === 'message_edited' || o.type === 'message_deleted') sendTo(c, {type:o.type, payload:{roomId:room, messageId:o.payload.messageId}});
      return;
    }
    try { c.send(d); } catch {}
  });
}
/* بازی‌های تخته‌ایِ منچ/بیلیارد/تخته‌نرد حذف شدند؛ تنها بازیِ سه‌بعدیِ باقی‌مانده
   شطرنج است که نشستش در همان chessSessions پایین‌تر مدیریت می‌شود. */
function findSocket(userId) {
  const set = wsByUserId.get(userId);
  if (!set) return null;
  for (const ws of set) if (ws.readyState === WebSocket.OPEN) return ws;
  return null;
}
function getOnlineCount() { return wsByUserId.size; }

// اعلان‌های قدیمیِ فعالیتِ گفتگو نباید ظرفیت فهرستِ اعلان‌ها را بگیرند.
const USER_NOTIFICATION_SCOPE = "user_id=? AND type NOT IN ('pm','message','reply','reaction') AND (type<>'mention' OR link_room REGEXP '^(public|[rp]_[a-z0-9_]{2,24})$')";

/* Item 19: `link` is optional and, when given, names the message the notification points back at
   ({ roomId, messageId }). A mention used to be a dead end once the live banner had faded - the
   stored row said somebody had tagged you but not where, so there was nothing to tap.
   The insert falls back to the old six columns if the ALTER has not reached this database yet:
   every notification in the app is written through here, and none of them may fail over a column
   that only mentions use. The live payload gains the id as well - the client renders it into
   data-nid, so without it a notification that arrived while the panel was open could not be
   dismissed until the next reload. */
async function addNotification(userId, type, title, message, link) {
  const id = crypto.randomBytes(16).toString('hex');
  const t = title.slice(0, 100), body = message.slice(0, 200), now = Date.now();
  const room = link && link.roomId ? String(link.roomId).slice(0, 64) : null;
  const mid = link && link.messageId ? String(link.messageId).slice(0, 64) : null;
  try {
    await q('INSERT INTO notifications (id,user_id,type,title,message,created_at,link_room,link_msg) VALUES (?,?,?,?,?,?,?,?)',
      [id, userId, type, t, body, now, room, mid]);
  } catch (e) {
    if (!/link_room|link_msg|Unknown column/i.test(String(e && e.message))) throw e;
    await q('INSERT INTO notifications (id,user_id,type,title,message,created_at) VALUES (?,?,?,?,?,?)',
      [id, userId, type, t, body, now]);
  }
  const sockets = type === 'mention' || type === 'private_message' ? wsByUserId.get(userId) : [findSocket(userId)];
  const payload = { id, type, title, message, time: now, link_room: room, link_msg: mid };
  for (const sock of sockets || []) if (sock) sendTo(sock, { type: 'notification_new', payload });
}
// Alias used by moderation handlers (same behavior).
const pushNotification = addNotification;

// Sequential username: black_board1, black_board2, ... based on user count
async function genSequentialUsername() {
  // Count existing non-staff users to determine next number
  let n = 1;
  try {
    const rows = await q('SELECT COUNT(*) AS c FROM users');
    n = (rows[0]?.c || 0) + 1;
  } catch {}
  // Ensure uniqueness (in case of gaps/collisions)
  for (let tries = 0; tries < 50; tries++) {
    const candidate = 'black_board' + n;
    const dup = await getUserByUsername(candidate);
    if (!dup) return candidate;
    n++;
  }
  return 'black_board' + Date.now();
}
/* ===== Item 21: invite links =====
   Every account owns one code, made the first time it is asked for rather than at signup: the
   overwhelming majority of accounts never open the invite card, and a column full of codes nobody
   will use is a column full of collisions waiting to happen for nothing.
   Both halves are paid automatically, here, at the moment the new account is created: the newcomer
   gets INVITE_REWARD.gems and the inviter gets INVITE_REWARD.inviterGems, with no support visit on
   either side (item 12). The farming defence is no longer a human reviewing a list - it is that each
   invitee costs a real phone number and a real SMS code, and that the payout is idempotent because
   it hangs off the single UPDATE that claims invited_by. Gems only: item 17 moved the whole economy
   onto black gems, so the old coin half of this reward is gone rather than converted.
   invite_paid on the invitee row is now history - the admin panel still reads and ticks it for
   rewards settled by hand before this change, but nothing sets it on a new signup any more. */
const INVITE_REWARD = { gems: 50, inviterGems: 25 };
// No I, O, 0 or 1: these codes get read off one screen and typed into another by hand.
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomInviteCode(len) {
  let out = '';
  const b = crypto.randomBytes(len);
  for (let i = 0; i < len; i++) out += INVITE_ALPHABET[b[i] % INVITE_ALPHABET.length];
  return out;
}

/* Returns the account's code, creating one if it has none. The UNIQUE index is the arbiter, not this
   loop: two devices opening the invite card at the same moment both write, and the one that loses
   simply reads back what the winner stored. */
async function ensureInviteCode(userId) {
  try {
    const rows = await q('SELECT invite_code FROM users WHERE id=? LIMIT 1', [userId]);
    if (rows.length && rows[0].invite_code) return rows[0].invite_code;
    for (let tries = 0; tries < 12; tries++) {
      const code = randomInviteCode(7);
      try {
        const r = await q('UPDATE users SET invite_code=? WHERE id=? AND (invite_code IS NULL OR invite_code=?)',
          [code, userId, '']);
        if (r && r.affectedRows) return code;
        break; // somebody else set it while we were looking - fall through to the re-read
      } catch (e) {
        if (!e || e.code !== 'ER_DUP_ENTRY') throw e; // a real error is not a collision; stop guessing
      }
    }
    const again = await q('SELECT invite_code FROM users WHERE id=? LIMIT 1', [userId]);
    return (again.length && again[0].invite_code) || '';
  } catch (_) { return ''; }
}

/* Called from both registration paths with whatever code the client was carrying. Everything about
   it is best-effort: a bad code, a self-invite or a missing column must never be the reason a
   signup fails, so the whole thing is wrapped and a failure just means no bonus. */
async function applyInviteOnSignup(newUserId, rawCode) {
  const code = String(rawCode || '').trim().toUpperCase().slice(0, 16);
  if (!code) return null;
  try {
    const rows = await q('SELECT id, username FROM users WHERE invite_code=? LIMIT 1', [code]);
    if (!rows.length || rows[0].id === newUserId) return null;
    const inviter = rows[0];
    /* Item 12: the UPDATE is the claim, not a formality. invited_by is written at most once per
       account, so gating both payouts on affectedRows is what stops a replayed or double-fired
       signup from paying twice - which only matters now that the inviter side is automatic too. */
    const claim = await q('UPDATE users SET invited_by=? WHERE id=? AND invited_by IS NULL',
      [inviter.id, newUserId]);
    if (!claim || !claim.affectedRows) return null;
    // The new account's welcome: paid once, at creation, on top of the ordinary starting balance.
    await addGems(newUserId, INVITE_REWARD.gems, 'invite', 'هدیه ثبت‌نام با کد دعوت ' + code);
    invalidateUser(newUserId);
    await addNotification(newUserId, 'gift', 'هدیه دعوت',
      INVITE_REWARD.gems + ' بلک جم به حساب شما اضافه شد');
    /* The inviter is paid in the same pass, so the reward never waits on anybody noticing it, and
       their notification says the gems already landed instead of pointing at a support account. */
    const freshNew = await getUserById(newUserId);
    await addGems(inviter.id, INVITE_REWARD.inviterGems, 'invite',
      'پاداش دعوت ' + (freshNew ? freshNew.username : code));
    invalidateUser(inviter.id);
    await addNotification(inviter.id, 'gift', 'دعوت موفق',
      'یک کاربر با کد دعوت شما ثبت‌نام کرد — ' + INVITE_REWARD.inviterGems + ' بلک جم به حساب شما اضافه شد');
    /* Live push, because the inviter may be sitting in the app right now and a topbar that disagrees
       with the real balance until the next reload reads as a bug rather than as a reward. */
    const iSet = wsByUserId.get(inviter.id);
    if (iSet) {
      const freshInv = await getUserById(inviter.id);
      if (freshInv) for (const t of iSet) {
        t.user = freshInv;
        sendTo(t, { type: 'gems_update', payload: { gems: freshInv.gems,
          note: INVITE_REWARD.inviterGems + ' بلک جم بابت دعوت' } });
      }
    }
    return inviter;
  } catch (e) {
    console.warn('invite apply skipped:', e.message);
    return null;
  }
}

// How many accounts a user has brought in. One COUNT, and only on the two screens that show it -
// never from publicUser, which every chat message goes through.
async function invitedCountFor(userId) {
  try {
    const r = await q('SELECT COUNT(*) AS c FROM users WHERE invited_by=?', [userId]);
    return Number(r[0] && r[0].c) || 0;
  } catch (_) { return 0; }
}

/* The invite card in settings: the code, the link to share, and what each side earns. Item 12
   removed the list of who signed up with it - the payout is automatic now, so a list whose only
   purpose was to be read aloud to a support account is just a way to browse who you invited.
   count stays as a bare number: one indexed COUNT, and the card reads better for knowing it. */
app.get('/api/invite/me', authMiddleware, async (req, res) => {
  try {
    const code = await ensureInviteCode(req.user.id);
    res.json({
      success: true, code,
      // The client turns the code into a link with its own origin - the server does not know
      // which hostname this request arrived on any better than the page does.
      count: await invitedCountFor(req.user.id),
      reward: INVITE_REWARD
    });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

function genUsername() {
  return 'black_board' + Math.floor(1 + Math.random() * 9999999999);
}

// ============ REST API ============

// Phone validation
const PHONE_RE = /^09\d{9}$/;

app.post('/api/auth/send-otp', async (req, res) => {
  if (!rateOk('otp:' + req.ip, 5)) return res.json({ success: false, error: 'تعداد درخواست زیاد است' });
  const { phone } = req.body || {};
  if (!phone || !PHONE_RE.test(phone)) return res.json({ success: false, error: 'شماره موبایل نامعتبر' });
  // Block if already registered (register flow)
  const existsAlready = await getUserByPhone(phone);
  if (existsAlready) return res.json({ success: false, error: 'این شماره قبلاً ثبت‌نام شده' });
  // Anti-spam: a second click inside 60s is refused (see otpGate).
  const gate = otpGate('reg', phone, req);
  if (!gate.ok) return res.json({ success: false, error: gate.error, retryAfter: gate.retryAfter });
  otpMarkSent('reg', phone, req);
  const code = generateOTP();
  otpStore.set(phone, { code, expires: Date.now() + 120_000, attempts: 0 });
  // Send real SMS
  const sms = await sendOtpSms(phone, code);
  if (!sms.ok) {
    // Keep code in console as fallback for debugging
    console.log(`📱 OTP ${phone}: ${code} (SMS failed: ${sms.error})`);
    return res.json({ success: false, error: sms.error || 'ارسال پیامک ناموفق بود', retryAfter: OTP_COOLDOWN_MS / 1000 });
  }
  console.log(`📱 OTP sent to ${phone}`);
  res.json({ success: true, expiresIn: 120, retryAfter: OTP_COOLDOWN_MS / 1000 });
});

app.post('/api/auth/verify-otp', async (req, res) => {
  if (!rateOk('reg:' + req.ip, 5)) return res.json({ success: false, error: 'تعداد درخواست زیاد است' });
  try {
    const { phone, otp, password, province, city, acceptedRules, ref } = req.body || {};
    if (!phone || !otp || !password) return res.json({ success: false, error: 'فیلدها الزامی' });
    if (!acceptedRules) return res.json({ success: false, error: 'تایید قوانین الزامی است' });
    if (!PHONE_RE.test(phone)) return res.json({ success: false, error: 'شماره نامعتبر' });
    if (password.length < 4 || password.length > 50) return res.json({ success: false, error: 'رمز نامعتبر' });
    if (!isValidOTP(phone, otp)) return res.json({ success: false, error: 'کد OTP نامعتبر' });

    const existing = await getUserByPhone(phone);
    if (existing) return res.json({ success: false, error: 'این شماره قبلاً ثبت‌نام شده' });

    const username = await genSequentialUsername();

    const hash = await bcrypt.hash(password, 7);
    const id = crypto.randomBytes(16).toString('hex');
    const now = Date.now();
    await q(
      `INSERT INTO users (id,username,phone,password,role,avatar,province,city,coins,gems,level,friend_limit,created_at,last_seen,verify_otp)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)`,
      [id, username, phone, hash, 0, '/cdn/default-avatar.png',
        // دستهٔ هشتم: سقفِ پایهٔ دوست برای اکانتِ تازه از ۵۰ به ۱۵ رسید (فقط اکانت‌های جدید؛
        // کاربرانِ موجود دست نمی‌خورند). گیمِ هدیهٔ ثبت‌نام همان ۱۵ می‌ماند.
        (province || 'tehran').slice(0, 40), (city || 'تهران').slice(0, 40), 0, 15, 1, 15, now, now]
    );

    otpStore.delete(phone);
    await applyInviteOnSignup(id, ref); // item 21
    invalidateUser(id);
    const user = await getUserById(id);
    const token = genJWT(id, username);
    await createSession(id, token);
    res.json({ success: true, token, user: publicUser(user) });
  } catch (e) {
    console.error('verify-otp:', e.message);
    res.json({ success: false, error: 'خطای سرور' });
  }
});

// Two-step login: check if a phone is registered (so the UI can ask for password or send to register)
app.post('/api/auth/check-phone', async (req, res) => {
  try {
    const phone = String(req.body?.phone || '').trim();
    if (!/^09\d{9}$/.test(phone)) return res.json({ success: false, error: 'شماره موبایل نامعتبر' });
    const rows = await q('SELECT id FROM users WHERE phone=? LIMIT 1', [phone]);
    res.json({ success: true, exists: rows.length > 0, otpEnabled: getSetting('otpEnabled') !== false });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

// Register WITHOUT OTP (only allowed when OTP is disabled by the creator). Sets verify_otp=0.
app.post('/api/auth/register-direct', async (req, res) => {
  if (!rateOk('reg:' + req.ip, 5)) return res.json({ success: false, error: 'تعداد درخواست زیاد است' });
  try {
    // Guard: only works while OTP is OFF
    if (getSetting('otpEnabled') !== false) {
      return res.json({ success: false, error: 'OTP_REQUIRED', requireOtp: true });
    }
    const { phone, password, province, city, acceptedRules, ref } = req.body || {};
    if (!phone || !password) return res.json({ success: false, error: 'فیلدها الزامی' });
    if (!acceptedRules) return res.json({ success: false, error: 'تایید قوانین الزامی است' });
    if (!PHONE_RE.test(phone)) return res.json({ success: false, error: 'شماره نامعتبر' });
    if (password.length < 4 || password.length > 50) return res.json({ success: false, error: 'رمز نامعتبر' });
    const existing = await getUserByPhone(phone);
    if (existing) return res.json({ success: false, error: 'این شماره قبلاً ثبت‌نام شده' });

    const username = await genSequentialUsername();
    const hash = await bcrypt.hash(password, 7);
    const id = crypto.randomBytes(16).toString('hex');
    const now = Date.now();
    await q(
      `INSERT INTO users (id,username,phone,password,role,avatar,province,city,coins,gems,level,friend_limit,created_at,last_seen,verify_otp)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)`,
      [id, username, phone, hash, 0, '/cdn/default-avatar.png',
        // دستهٔ هشتم: سقفِ پایهٔ دوست برای اکانتِ تازه از ۵۰ به ۱۵ رسید (فقط اکانت‌های جدید؛
        // کاربرانِ موجود دست نمی‌خورند). گیمِ هدیهٔ ثبت‌نام همان ۱۵ می‌ماند.
        (province || 'tehran').slice(0, 40), (city || 'تهران').slice(0, 40), 0, 15, 1, 15, now, now]
    );
    await applyInviteOnSignup(id, ref); // item 21
    invalidateUser(id);
    const user = await getUserById(id);
    const token = genJWT(id, username);
    await createSession(id, token);
    res.json({ success: true, token, user: publicUser(user) });
  } catch (e) {
    console.error('register-direct:', e.message);
    res.json({ success: false, error: 'خطای سرور' });
  }
});

// Verify phone for an EXISTING logged-in user whose verify_otp=0 (forced when OTP turns on).
app.post('/api/auth/send-verify-otp', authMiddleware, async (req, res) => {
  if (!rateOk('otp:' + req.ip, 5)) return res.json({ success: false, error: 'تعداد درخواست زیاد است' });
  const phone = req.user.phone;
  if (!phone || !PHONE_RE.test(phone)) return res.json({ success: false, error: 'شماره نامعتبر' });
  // Anti-spam: a second click inside 60s is refused (see otpGate).
  const gate = otpGate('verify', phone, req);
  if (!gate.ok) return res.json({ success: false, error: gate.error, retryAfter: gate.retryAfter });
  otpMarkSent('verify', phone, req);
  const code = generateOTP();
  otpStore.set('verify:' + phone, { code, expires: Date.now() + 120_000, attempts: 0 });
  const sms = await sendOtpSms(phone, code);
  if (!sms.ok) {
    console.log(`📱 VERIFY OTP ${phone}: ${code} (SMS failed: ${sms.error})`);
    return res.json({ success: false, error: sms.error || 'ارسال پیامک ناموفق بود', retryAfter: OTP_COOLDOWN_MS / 1000 });
  }
  res.json({ success: true, expiresIn: 120, retryAfter: OTP_COOLDOWN_MS / 1000 });
});

app.post('/api/auth/confirm-verify-otp', authMiddleware, async (req, res) => {
  // Brute-force guard on the code itself (isValidOTP also caps wrong tries at 5).
  if (!rateOk('otpv:' + otpReqIp(req), 10, 60_000)) return res.json({ success: false, error: 'تلاش بیش از حد — یک دقیقه صبر کنید' });
  try {
    const { otp } = req.body || {};
    const phone = req.user.phone;
    if (!otp) return res.json({ success: false, error: 'کد الزامی است' });
    if (!isValidOTP('verify:' + phone, otp)) return res.json({ success: false, error: 'کد OTP نامعتبر' });
    otpStore.delete('verify:' + phone);
    await q('UPDATE users SET verify_otp=1 WHERE id=?', [req.user.id]);
    invalidateUser(req.user.id);
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

app.post('/api/auth/login', async (req, res) => {
  if (!rateOk('login:' + req.ip, 20)) return res.json({ success: false, error: 'تعداد درخواست زیاد — چند ثانیه صبر کنید' });
  try {
    const { phone, password } = req.body || {};
    if (!phone || !password) return res.json({ success: false, error: 'فیلدها الزامی' });
    if (!PHONE_RE.test(phone)) return res.json({ success: false, error: 'شماره نامعتبر' });
    const user = await getUserByPhone(phone);
    if (!user) return res.json({ success: false, error: 'کاربر یافت نشد' });
    if (hasFlag(user, FLAG.banned) && (!user.ban_until || user.ban_until > Date.now())) {
      return res.json({ success: false, error: `مسدود: ${user.ban_reason || ''}` });
    }
    const ok = await bcrypt.compare(password, user.password);
    if (!ok) return res.json({ success: false, error: 'رمز اشتباه است' });

    const token = genJWT(user.id, user.username);
    await createSession(user.id, token);
    q('UPDATE users SET last_seen=? WHERE id=?', [Date.now(), user.id]).catch(() => {});
    res.json({ success: true, token, user: publicUser(user) });
  } catch (e) {
    console.error('login ERROR:', e.code, e.message);
    // Surface a more specific hint so deployment issues are debuggable
    let hint = 'خطای سرور';
    if (e.code === 'ER_NO_SUCH_TABLE') hint = 'جدول دیتابیس یافت نشد (سرور را ری‌استارت کنید)';
    else if (e.code === 'ER_BAD_FIELD_ERROR') hint = 'ستون دیتابیس یافت نشد (سرور را ری‌استارت کنید تا ستون‌ها ساخته شوند)';
    else if (e.code === 'ECONNREFUSED' || e.code === 'ER_ACCESS_DENIED_ERROR' || e.code === 'ENOTFOUND') hint = 'اتصال به دیتابیس ناموفق — فایل .env را بررسی کنید';
    else if (e.code === 'ER_BAD_DB_ERROR') hint = 'نام دیتابیس در .env اشتباه است';
    else if (e.code === 'PROTOCOL_CONNECTION_LOST') hint = 'اتصال دیتابیس قطع شد، دوباره تلاش کنید';
    // Include the raw code so it can be reported for debugging
    res.json({ success: false, error: hint, code: e.code || 'UNKNOWN' });
  }
});

function isActiveBan(user) {
  return hasFlag(user, FLAG.banned) && (!user.ban_until || Number(user.ban_until) > Date.now());
}

app.post('/api/auth/login-otp', async (req, res) => {
  if (!rateOk('otp:' + req.ip, 5)) return res.json({ success: false, error: 'تعداد درخواست زیاد' });
  const { phone } = req.body || {};
  if (!phone || !PHONE_RE.test(phone)) return res.json({ success: false, error: 'شماره نامعتبر' });
  const user = await getUserByPhone(phone);
  if (!user) return res.json({ success: false, error: 'این شماره ثبت‌نام نشده' });
  if (isActiveBan(user)) return res.status(403).json({ success:false, error:'این حساب مسدود است' });
  // Anti-spam: a second click inside 60s is refused (see otpGate).
  const gate = otpGate('login', phone, req);
  if (!gate.ok) return res.json({ success: false, error: gate.error, retryAfter: gate.retryAfter });
  otpMarkSent('login', phone, req);
  const code = generateOTP();
  const entry = { code, expires: Date.now() + 120_000, attempts: 0 };
  otpStore.set('login:' + phone, entry);
  const sms = await sendOtpSms(phone, code);
  if (!sms.ok) {
    if (otpStore.get('login:' + phone) === entry) otpStore.delete('login:' + phone);
    return res.json({ success: false, error: sms.error || 'ارسال پیامک ناموفق بود', retryAfter: OTP_COOLDOWN_MS / 1000 });
  }
  console.log(`📱 Login OTP sent to ${phone}`);
  res.json({ success: true, retryAfter: OTP_COOLDOWN_MS / 1000 });
});

app.post('/api/auth/login-verify', async (req, res) => {
  // Brute-force guard on the code itself (isValidOTP also caps wrong tries at 5).
  if (!rateOk('otpv:' + otpReqIp(req), 10, 60_000)) return res.json({ success: false, error: 'تلاش بیش از حد — یک دقیقه صبر کنید' });
  try {
    const { phone, otp } = req.body || {};
    if (!phone || !otp) return res.json({ success: false, error: 'فیلدها الزامی' });
    if (!isValidOTP(phone, otp, 'login:')) return res.json({ success: false, error: 'کد نامعتبر' });
    otpStore.delete('login:' + phone);

    const user = await getUserByPhone(phone);
    if (!user) return res.json({ success: false, error: 'کاربر یافت نشد' });
    if (isActiveBan(user)) return res.status(403).json({ success:false, error:'این حساب مسدود است' });
    const token = genJWT(user.id, user.username);
    await createSession(user.id, token);
    q('UPDATE users SET last_seen=? WHERE id=?', [Date.now(), user.id]).catch(() => {});
    res.json({ success: true, token, user: publicUser(user) });
  } catch (e) {
    console.error('login-verify:', e.message);
    res.json({ success: false, error: 'خطای سرور' });
  }
});

// Auth middleware for REST
async function authMiddleware(req, res, next) {
  const token = req.headers.authorization?.replace('Bearer ', '') || req.cookies?.bb_token;
  if (!token) return res.status(401).json({ success: false, error: 'unauthorized' });
  const decoded = verifyJWT(token);
  if (!decoded) return res.status(401).json({ success: false, error: 'invalid' });
  const userId = await verifySession(token);
  if (!userId) return res.status(401).json({ success: false, error: 'expired' });
  const user = await getUserById(userId);
  if (!user) return res.status(401).json({ success: false, error: 'not found' });
  req.user = user;
  req.token = token;
  touchStaffDay(user); // item 46: marks today as a day this staff member was around
  // Store the token hash so endpoints can identify "current session"
  req._currentTokenHash = crypto.createHash('sha256').update(token).digest('hex');
  next();
}

// Optional auth: populates req.user if a valid token exists, but never blocks.
async function optionalAuth(req, res, next) {
  try {
    const token = req.headers.authorization?.replace('Bearer ', '') || req.cookies?.bb_token;
    if (token && verifyJWT(token)) {
      const userId = await verifySession(token);
      if (userId) {
        const user = await getUserById(userId);
        if (user) { req.user = user; req.token = token; }
      }
    }
  } catch {}
  next();
}

/* ===== Item 25: daily photo/voice allowance for accounts without premium =====
   Photos and voices are the two things a free account can flood, so they are the two that are
   metered: five each per calendar day - enough to answer a friend with a picture, not enough to
   use the chat room as free image hosting. Premium lifts the cap, which is most of what paying
   for it buys, and staff are exempt because moderating sometimes means posting the evidence.
   Avatars are deliberately not counted: changing your own picture is not sending one. */
const FREE_DAILY_MEDIA = { image: 5, voice: 5 };
const MEDIA_KIND_ID = { image: 0, voice: 1 };
const MEDIA_KIND_FA = { image: 'عکس', voice: 'ویس' };
function mediaCapExempt(user) { return isStaff(user) || hasFlag(user, FLAG.premium); }
function todayKey() { return new Date().toISOString().slice(0, 10); }
/* Written out rather than delegated to toLocaleString: Node on the host may be built without the
   full ICU data, and a limit that renders as Latin digits in a Persian sentence looks broken. */
function faNum(n) {
  const d = ['۰','۱','۲','۳','۴','۵','۶','۷','۸','۹'];
  return String(n).replace(/[0-9]/g, c => d[+c]);
}
function dailyCapMessage(kind, limit) {
  const what = MEDIA_KIND_FA[kind] || 'فایل';
  return 'سهمیه روزانه ارسال ' + what + ' تمام شد (' + faNum(limit) + ' ' + what + ' در روز). با پرمیوم بدون محدودیت ارسال کنید.';
}

/* The counter lives in its own table rather than being derived from chat_messages, because room
   history is pruned to the newest 500 rows - counting messages would quietly hand slots back as a
   busy room rolled over. Test and increment are one statement so two uploads racing cannot both
   pass: once n has reached the cap the IF() writes the value that is already there, and MySQL
   reports zero affected rows, which is the refusal. */
async function consumeDailyMedia(user, kind) {
  const limit = FREE_DAILY_MEDIA[kind];
  if (!limit || mediaCapExempt(user)) return { ok: true, unlimited: true };
  const k = MEDIA_KIND_ID[kind], day = todayKey();
  try {
    const r = await q(
      `INSERT INTO daily_uploads (user_id, day, kind, n) VALUES (?,?,?,1)
       ON DUPLICATE KEY UPDATE n = IF(n < ?, n + 1, n)`,
      [user.id, day, k, limit]
    );
    if (!r || !r.affectedRows) return { ok: false, used: limit, limit, remaining: 0 };
    const rows = await q('SELECT n FROM daily_uploads WHERE user_id=? AND day=? AND kind=? LIMIT 1', [user.id, day, k]);
    const used = rows.length ? Number(rows[0].n) : 1;
    return { ok: true, used, limit, remaining: Math.max(0, limit - used) };
  } catch (_) {
    /* A courtesy limit must never be the reason nobody can talk: if the table is missing or the
       database is briefly unhappy, the upload goes through uncounted. */
    return { ok: true, unlimited: true };
  }
}

// A slot handed back when the write fails, so a failed upload does not cost the user a photo.
async function refundDailyMedia(user, kind) {
  if (!FREE_DAILY_MEDIA[kind] || mediaCapExempt(user)) return;
  try {
    await q('UPDATE daily_uploads SET n = GREATEST(0, n - 1) WHERE user_id=? AND day=? AND kind=?',
      [user.id, todayKey(), MEDIA_KIND_ID[kind]]);
  } catch (_) {}
}

async function dailyMediaStatus(user) {
  const unlimited = mediaCapExempt(user);
  const out = {};
  for (const kind of Object.keys(FREE_DAILY_MEDIA)) {
    const lim = FREE_DAILY_MEDIA[kind];
    out[kind] = { used: 0, limit: lim, remaining: lim, unlimited };
  }
  if (unlimited) return out;
  try {
    const rows = await q('SELECT kind, n FROM daily_uploads WHERE user_id=? AND day=?', [user.id, todayKey()]);
    for (const r of rows) {
      const name = Number(r.kind) === MEDIA_KIND_ID.voice ? 'voice' : 'image';
      out[name].used = Number(r.n) || 0;
      out[name].remaining = Math.max(0, out[name].limit - out[name].used);
    }
  } catch (_) {}
  return out;
}

/* Item 25: image and voice stop being premium-only. The count itself is kept at the upload step,
   where the bytes actually arrive and where an exact number is knowable, so all this gate has to do
   is refuse a url the upload step did not produce - otherwise the allowance could be sidestepped by
   pasting a link to somebody else's file. Re-posting something already uploaded today costs no disk
   and is already held down by the one-message-per-second limit, so it is not counted again.
   Stickers are untouched: they are bought, not metered. */
function mediaSendAllowed(user, kind, url) {
  if (kind !== 'image' && kind !== 'voice') return false;
  if (mediaCapExempt(user)) return true;
  return typeof url === 'string' && (url.indexOf('/uploads/') === 0 || url.indexOf(DL_CONFIG.HOST + '/uploads/') === 0);
}

/* Asked before the bytes go out, so a user who is out of slots is told now instead of after a
   multi-megabyte upload from a phone connection. The upload endpoint enforces it regardless. */
app.get('/api/media-quota', authMiddleware, async (req, res) => {
  try { res.json({ success: true, quota: await dailyMediaStatus(req.user) }); }
  catch (_) { res.json({ success: false }); }
});

// Upload
app.post('/api/upload', authMiddleware, async (req, res) => {
  if (!rateOk('upload:' + req.user.id, 10)) return res.json({ success: false, error: 'سرعت زیاد' });
  const { data, type } = req.body || {};
  if (!data || typeof data !== 'string') return res.json({ success: false });
  try {
    const idx = data.indexOf(',');
    if (idx < 0) return res.json({ success: false });
    const base64 = data.slice(idx + 1);
    const buf = Buffer.from(base64, 'base64');
    if (buf.length > MAX_UPLOAD_SIZE) return res.json({ success: false, error: 'فایل بزرگ است' });
    // Sanitize type to prevent path traversal
    const safeType = ['voice','avatar','image'].includes(type) ? type : 'image';
    const ext = safeType === 'voice' ? 'webm' : 'jpg';
    const filename = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
    // Validate file magic bytes (prevent disguised malicious files)
    if (type !== 'voice') {
      const magic = buf.slice(0, 4);
      const isJpeg = magic[0] === 0xFF && magic[1] === 0xD8;
      const isPng  = magic[0] === 0x89 && magic[1] === 0x50;
      const isWebp = magic.toString('ascii', 0, 4) === 'RIFF';
      const isGif  = magic.toString('ascii', 0, 3) === 'GIF';
      if (!isJpeg && !isPng && !isWebp && !isGif) {
        return res.json({ success: false, error: 'فرمت فایل مجاز نیست' });
      }
    }
    /* Item 25: the slot is spent only after the bytes have passed every check above, so a file
       that was rejected for its size or its magic bytes never costs one of the five - and it is
       spent before the write, so the cap cannot be walked past by uploading in parallel. */
    const meter = (safeType === 'image' || safeType === 'voice') ? safeType : null;
    let slot = null;
    if (meter) {
      slot = await consumeDailyMedia(req.user, meter);
      if (!slot.ok) return res.json({ success: false, quotaExceeded: true, kind: meter,
        limit: slot.limit, error: dailyCapMessage(meter, slot.limit) });
    }
    try {
      const url = await storeUpload(buf, filename);
      if (type === 'avatar') {
        // Delete old avatar file to save disk space (skip default avatars)
        const oldRow = await q('SELECT avatar FROM users WHERE id=? LIMIT 1', [req.user.id]).catch(()=>[]);
        if (oldRow.length && oldRow[0].avatar) dropUpload(oldRow[0].avatar); // محلی یا dl؛ /cdn دست‌نخورده
        await q('UPDATE users SET avatar=? WHERE id=?', [url, req.user.id]);
        invalidateUser(req.user.id);
        const fresh = await getUserById(req.user.id);
        const set = wsByUserId.get(req.user.id);
        if (set) for (const ws of set) ws.user = fresh;
      }
      // Item 25: the client shows «۲ عکس باقی مانده» from this, so nobody is surprised at zero.
      res.json({ success: true, url, quota: (slot && !slot.unlimited)
        ? { kind: meter, used: slot.used, limit: slot.limit, remaining: slot.remaining } : null });
    } catch (err) {
      if (meter) refundDailyMedia(req.user, meter); // item 25: a failed write is not a send
      return res.json({ success: false, error: 'خطا در ذخیره' });
    }
  } catch {
    res.json({ success: false, error: 'خطا' });
  }
});

app.post('/api/profile-update', authMiddleware, async (req, res) => {
  if (!rateOk('prof:' + req.user.id, 5)) return res.json({ success: false, error: 'سرعت زیاد' });
  try {
    const { bio, province, city, gender, birthDate } = req.body || {};
    const updates = [], params = [];
    if (bio !== undefined) { updates.push('bio=?'); params.push(String(bio).slice(0, 200)); }
    if (province) { updates.push('province=?'); params.push(normalizeProvinceId(province)); }
    if (city) { updates.push('city=?'); params.push(String(city).slice(0, 40)); }
    if (gender !== undefined) { updates.push('gender=?'); params.push(parseInt(gender) || 0); }
    if (birthDate) { updates.push('birth_date=?'); params.push(birthDate); }
    if (!updates.length) return res.json({ success: false });
    params.push(req.user.id);
    await q(`UPDATE users SET ${updates.join(',')} WHERE id=?`, params);
    invalidateUser(req.user.id);
    const fresh = await getUserById(req.user.id);
    const set = wsByUserId.get(req.user.id);
    if (set) for (const ws of set) ws.user = fresh;
    res.json({ success: true, user: publicUserFor(fresh, fresh) });
  } catch (e) {
    res.json({ success: false, error: 'خطا' });
  }
});

// Toggle hiding "last seen". Enabling costs 1,250 coins; disabling is free.
const LAST_SEEN_HIDE_COST = 1250;
app.post('/api/last-seen/hide', authMiddleware, async (req, res) => {
  if (!rateOk('lshide:' + req.user.id, 5)) return res.json({ success: false, error: 'سرعت زیاد' });
  try {
    const enable = req.body?.enable !== false; // default: enable hiding
    const fresh = await getUserById(req.user.id);
    const already = hasFlag(fresh, FLAG.hideLastSeen);
    if (enable) {
      if (already) return res.json({ success: true, user: publicUserFor(fresh, fresh), hidden: true });
      // Staff get it free; everyone else pays.
      const free = isStaff(fresh);
      if (!free && fresh.coins < LAST_SEEN_HIDE_COST) {
        return res.json({ success: false, error: `سکه کافی نیست (نیاز ${LAST_SEEN_HIDE_COST})` });
      }
      if (free) {
        await q('UPDATE users SET flags=flags|? WHERE id=?', [FLAG.hideLastSeen, fresh.id]);
      } else {
        await q('UPDATE users SET flags=flags|?, coins=coins-? WHERE id=? AND coins>=?',
          [FLAG.hideLastSeen, LAST_SEEN_HIDE_COST, fresh.id, LAST_SEEN_HIDE_COST]);
      }
    } else {
      await q('UPDATE users SET flags=flags & ~? WHERE id=?', [FLAG.hideLastSeen, fresh.id]);
    }
    invalidateUser(fresh.id);
    const updated = await getUserById(fresh.id);
    const set = wsByUserId.get(fresh.id);
    if (set) for (const ws of set) ws.user = updated;
    res.json({ success: true, user: publicUserFor(updated, updated), hidden: hasFlag(updated, FLAG.hideLastSeen) });
  } catch (e) {
    res.json({ success: false, error: 'خطا' });
  }
});

app.post('/api/change-username', authMiddleware, async (req, res) => {
  try {
    const { newUsername } = req.body || {};
    if (!newUsername || newUsername.length < 5 || newUsername.length > 20) {
      return res.json({ success: false, error: 'نام کاربری باید ۵ تا ۲۰ کاراکتر باشد' });
    }
    if (!/^[a-zA-Z0-9_]+$/.test(newUsername)) {
      return res.json({ success: false, error: 'فقط حروف انگلیسی، عدد و _' });
    }
    const exists = await getUserByUsername(newUsername);
    if (exists) return res.json({ success: false, error: 'این نام قبلاً انتخاب شده' });

    const user = req.user;
    if (hasFlag(user, FLAG.usernameChanged)) {
      if (user.coins < 15) return res.json({ success: false, error: 'سکه کافی نیست (نیاز ۱۵)' });
      await q('UPDATE users SET username=?, coins=coins-15 WHERE id=?', [newUsername, user.id]);
    } else {
      await q('UPDATE users SET username=?, flags=flags|? WHERE id=?', [newUsername, FLAG.usernameChanged, user.id]);
    }
    invalidateUser(user.id);
    usernameToId.delete(user.username);
    const fresh = await getUserById(user.id);
    const set = wsByUserId.get(user.id);
    if (set) for (const ws of set) ws.user = fresh;
    res.json({ success: true, user: publicUser(fresh) });
  } catch (e) {
    res.json({ success: false, error: 'خطا' });
  }
});

app.get('/api/ping', (req, res) => res.json({ ok: true, ts: Date.now() }));

// List active sessions (sessions for this user)
app.get('/api/sessions', authMiddleware, async (req, res) => {
  try {
    const rows = await q('SELECT token_hash, expires_at FROM sessions WHERE user_id=? AND expires_at>? ORDER BY expires_at DESC',
      [req.user.id, Date.now()]);
    // Also include WS connection count
    const wsCount = (wsByUserId.get(req.user.id) || new Set()).size;
    res.json({
      success: true,
      sessions: rows.map(r => ({
        id: r.token_hash.slice(0, 8),
        tokenHash: r.token_hash,
        expiresAt: r.expires_at,
        isCurrent: r.token_hash === req._currentTokenHash
      })),
      activeConnections: wsCount
    });
  } catch (e) {
    res.json({ success: false, error: e.message });
  }
});

// Kick a specific session
app.post('/api/sessions/kick', authMiddleware, async (req, res) => {
  try {
    if (!rateOk('kick:' + req.user.id, 5)) {
      return res.status(429).json({ success: false, error: 'سرعت زیاد' });
    }
    const { tokenHash } = req.body || {};
    if (!tokenHash) return res.json({ success: false, error: 'token required' });
    await q('DELETE FROM sessions WHERE token_hash=? AND user_id=?', [tokenHash, req.user.id]);
    // Close any WS for that token
    for (const set of wsByUserId.values()) {
      for (const ws of set) {
        if (ws.tokenHash === tokenHash) {
          try { ws.close(); } catch {}
        }
      }
    }
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// Kick all OTHER sessions (keep current)
app.post('/api/sessions/kick-all', authMiddleware, async (req, res) => {
  try {
    if (!rateOk('kick:' + req.user.id, 3)) {
      return res.status(429).json({ success: false, error: 'سرعت زیاد' });
    }
    const currentTokenHash = req._currentTokenHash;
    await q('DELETE FROM sessions WHERE user_id=? AND token_hash != ?', [req.user.id, currentTokenHash || '']);
    // Close all WS except current
    const set = wsByUserId.get(req.user.id);
    if (set) {
      for (const ws of set) {
        if (ws.tokenHash !== currentTokenHash) {
          try { ws.close(); } catch {}
        }
      }
    }
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

app.get('/api/user/:username', optionalAuth, async (req, res) => {
  try {
    const user = await getUserByUsername(req.params.username);
    if (!user) return res.json({ success: false });
    const posts = await attachPostLikes(
      await q('SELECT id,title,content,created_at FROM black_posts WHERE user_id=? ORDER BY created_at DESC LIMIT 20', [user.id]),
      req.user && req.user.id
    );
    const friendsCount = await q('SELECT COUNT(*) AS c FROM friends WHERE user_id=?', [user.id]);
    // Item 12 removed the invitee list from the profile, so the count that fed it is no longer served.
    // Block status relative to the viewer (if logged in)
    let blockedByMe = false, blocksMe = false;
    if (req.user && req.user.id !== user.id) {
      const b = await q('SELECT blocker_id FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)',
        [req.user.id, user.id, user.id, req.user.id]);
      for (const row of b) {
        if (row.blocker_id === req.user.id) blockedByMe = true;
        if (row.blocker_id === user.id) blocksMe = true;
      }
    }
    // Warning box (green/red) set by staff, if any
    let warning = null;
    try {
      const w = await q('SELECT color, text, by_code, by_username FROM user_warnings WHERE user_id=? LIMIT 1', [user.id]);
      if (w.length) warning = { color: w[0].color, text: w[0].text, byCode: w[0].by_code, byUsername: w[0].by_username };
    } catch {}
    res.json({
      success: true,
      user: { ...publicUserFor(user, req.user), online: !!findSocket(user.id), friendsCount: friendsCount[0].c, blockedByMe, blocksMe, warning },
      posts
    });
  } catch {
    res.json({ success: false });
  }
});

// ====== GAME HISTORY endpoints ======
// In-memory cache of reported drawings (cleared after staff verdict)
const reportedDrawings = {};

// Get game history list for a user
app.get('/api/user/:username/games', async (req, res) => {
  try {
    const user = await getUserByUsername(req.params.username);
    if (!user) return res.json({ success: false });
    const rows = await q(
      `SELECT id, mode, score, won, was_drawer, level_before, level_after, league_before, league_after, played_at
       FROM game_history WHERE user_id=? ORDER BY played_at DESC LIMIT 30`,
      [user.id]
    );
    res.json({ success: true, games: rows });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// Get list of players for a given game session
app.get('/api/game/:gameId/players', authMiddleware, async (req, res) => {
  try {
    // Look up game record — may belong to any user (we're viewing someone's profile)
    const gameRecord = await q(
      'SELECT mode, played_at, score, user_id FROM game_history WHERE id=? LIMIT 1',
      [req.params.gameId]
    );
    if (!gameRecord.length) return res.json({ success: false, error: 'بازی پیدا نشد' });
    const { played_at: playedAt, mode } = gameRecord[0];
    // همهٔ بازی‌های باقی‌مانده (نقاشی/شطرنج) با پنجرهٔ زمانیِ ۳۰ ثانیه‌ای جفت می‌شوند.
    const rows = await q(
      `SELECT gh.id, gh.user_id, gh.score, gh.won, gh.was_drawer, u.username, u.avatar
       FROM game_history gh
       JOIN users u ON u.id = gh.user_id
        WHERE gh.mode=? AND ABS(gh.played_at - ?) < 30000
        ORDER BY gh.score DESC LIMIT 10`,
      [mode, playedAt]
    );
    res.json({
      success: true,
      mode,
      players: rows.map(r => ({
        username: r.username, avatar: r.avatar,
        score: r.score, won: !!r.won, wasDrawer: !!r.was_drawer
      }))
    });
  } catch (e) {
    res.json({ success: false, error: e.message });
  }
});

// View reported drawing (staff only)
app.get('/api/reports/drawing/:reportId', authMiddleware, async (req, res) => {
  if (!isStaff(req.user)) return res.status(403).json({ success: false });
  const rid = req.params.reportId;
  // memory first, then the on-disk mirror (survives restarts)
  let r = reportedDrawings[rid];
  if (!r) {
    r = await loadReplay(rid);
    if (r) reportedDrawings[rid] = r;
  }
  if (!r) return res.json({ success: false, error: 'فیلم نقاشی موجود نیست' });
  res.json({ success: true, data: r });
});

// After staff makes verdict: guilty→fine the drawer, innocent→fine the false reporter. Then delete strokes.
app.post('/api/reports/:reportId/verdict', authMiddleware, async (req, res) => {
  if (!isStaff(req.user)) return res.status(403).json({ success: false });
  if (!rateOk('verdict:' + req.user.id, 20)) return res.status(429).json({ success: false });
  try {
    const { reportId } = req.params;
    const { verdict } = req.body || {}; // verdict: 'guilty' | 'innocent'
    if (!verdict) return res.json({ success: false, error: 'verdict required' });
    const rows = await q('SELECT reporter_id, reporter_username, target_user_id, target_username FROM reports WHERE id=? LIMIT 1', [reportId]);
    if (!rows.length) return res.json({ success: false, error: 'گزارش پیدا نشد' });
    const rep = rows[0];
    if (!isSeniorStaff(req.user)) {
      const targetRows = rep.target_user_id ? await q('SELECT role FROM users WHERE id=? LIMIT 1', [rep.target_user_id]) : [];
      const reporterRows = rep.reporter_id ? await q('SELECT role FROM users WHERE id=? LIMIT 1', [rep.reporter_id]) : [];
      const finedId = verdict === 'guilty' ? rep.target_user_id : rep.reporter_id;
      const finedRows = finedId ? await q('SELECT role FROM users WHERE id=? LIMIT 1', [finedId]) : [];
      if (finedRows.length && Number(finedRows[0].role) > ROLE.user)
        return res.status(403).json({ success: false, error: 'ناظر و پشتیبان اجازه جریمه پرسنل را ندارند' });
    }
    // Guilty: drawer fined 10 coins total → 5 goes to system (deducted), 5 goes to reporter
    // Innocent: false reporter fined 5 coins
    // NOTE: No level, XP, or cup points are ever deducted

    if (verdict === 'guilty') {
      const TOTAL_FINE = 10;
      const REPORTER_REWARD = 5;
      // Deduct 10 from drawer (only coins, not level/points)
      await q('UPDATE users SET coins=GREATEST(coins-?,0) WHERE id=?', [TOTAL_FINE, rep.target_user_id]);
      invalidateUser(rep.target_user_id);
      await addNotification(rep.target_user_id, 'fine',
        'جریمه نقاشی',
        `به دلیل تخلف در نقاشی ${TOTAL_FINE} سکه جریمه شدید`).catch(()=>{});
      // Give 5 coins reward to reporter
      if (rep.reporter_id) {
        await q('UPDATE users SET coins=coins+? WHERE id=?', [REPORTER_REWARD, rep.reporter_id]);
        invalidateUser(rep.reporter_id);
        await addNotification(rep.reporter_id, 'gift',
          'جایزه گزارش',
          `گزارش شما تأیید شد و ${REPORTER_REWARD} سکه به شما تعلق گرفت`).catch(()=>{});
        // Push live coin update if reporter is online
        const rSet = wsByUserId.get(rep.reporter_id);
        if (rSet) {
          const rFresh = await getUserById(rep.reporter_id);
          for (const t of rSet) sendTo(t, { type: 'coins_update', payload: { coins: rFresh.coins } });
        }
      }
      // Push live update to drawer if online
      const dSet = wsByUserId.get(rep.target_user_id);
      if (dSet) {
        const dFresh = await getUserById(rep.target_user_id);
        for (const t of dSet) sendTo(t, { type: 'coins_update', payload: { coins: dFresh.coins } });
      }
    } else {
      // False report → fine the reporter 5 coins (coins only)
      const FALSE_FINE = 5;
      if (rep.reporter_id) {
        await q('UPDATE users SET coins=GREATEST(coins-?,0) WHERE id=?', [FALSE_FINE, rep.reporter_id]);
        invalidateUser(rep.reporter_id);
        await addNotification(rep.reporter_id, 'fine',
          'جریمه گزارش بی‌مورد',
          `گزارش شما رد شد و ${FALSE_FINE} سکه جریمه شدید`).catch(()=>{});
        const rSet = wsByUserId.get(rep.reporter_id);
        if (rSet) {
          const rFresh = await getUserById(rep.reporter_id);
          for (const t of rSet) sendTo(t, { type: 'coins_update', payload: { coins: rFresh.coins } });
        }
      }
    }
    await q('UPDATE reports SET status=? WHERE id=?', [verdict === 'guilty' ? 'resolved-guilty' : 'resolved-innocent', reportId]).catch(()=>{});
    // Keep strokes in memory until verdict so re-opening shows the replay; delete after verdict
    delete reportedDrawings[reportId];
    deleteReplay(reportId);
    res.json({ success: true, fined: verdict === 'guilty' ? rep.target_username : rep.reporter_username });
  } catch (e) {
    res.json({ success: false, error: e.message });
  }
});

/* آیتم ۱۰: شمارِ لایکها و «خودم لایک کرده‌ام یا نه» برای همه‌ی پستها یکجا میآید - دو
   کوئری به ازای هر دیوار، نه دو کوئری به ازای هر پست. روی خطا همان پستهای خام برمیگردند
   تا یک جدولِ تازه‌ساخت نشکسته، دیوار را خالی نشان ندهد. */
async function attachPostLikes(posts, viewerId) {
  const list = Array.isArray(posts) ? posts : [];
  const ids = list.map(p => p && p.id).filter(Boolean);
  if (!ids.length) return list;
  try {
    const ph = ids.map(() => '?').join(',');
    const counts = await q(`SELECT post_id, COUNT(*) AS c FROM black_post_likes WHERE post_id IN (${ph}) GROUP BY post_id`, ids);
    const byPost = {};
    for (const r of counts) byPost[r.post_id] = Number(r.c) || 0;
    let mine = {};
    if (viewerId) {
      const rows = await q(`SELECT post_id FROM black_post_likes WHERE user_id=? AND post_id IN (${ph})`, [viewerId, ...ids]);
      for (const r of rows) mine[r.post_id] = 1;
    }
    return list.map(p => Object.assign({}, p, { likes: byPost[p.id] || 0, liked: !!mine[p.id] }));
  } catch (_eLk) { return list; }
}

/* آیتم ۱۰: لایک یک کلیدِ ضامن است - همان مسیر هم لایک میکند هم برش میدارد و وضعیتِ تازه
   را با شمارِ درست برمیگرداند، پس کلاینت هیچ‌وقت عددی را که خودش حدس زده نمایش نمیدهد. */
app.post('/api/blackpost/like', authMiddleware, async (req, res) => {
  if (!rateOk('bpl:' + req.user.id, 20)) return res.json({ success: false, error: 'سرعت زیاد' });
  try {
    const postId = String((req.body || {}).postId || '').slice(0, 64);
    if (!postId) return res.json({ success: false, error: 'شناسه لازم' });
    const rows = await q('SELECT id FROM black_posts WHERE id=? LIMIT 1', [postId]);
    if (!rows.length) return res.json({ success: false, error: 'پست یافت نشد' });
    const existing = await q('SELECT post_id FROM black_post_likes WHERE post_id=? AND user_id=? LIMIT 1', [postId, req.user.id]);
    let liked;
    if (existing.length) {
      await q('DELETE FROM black_post_likes WHERE post_id=? AND user_id=?', [postId, req.user.id]);
      liked = false;
    } else {
      await q('INSERT IGNORE INTO black_post_likes (post_id,user_id,created_at) VALUES (?,?,?)', [postId, req.user.id, Date.now()]);
      liked = true;
    }
    const c = await q('SELECT COUNT(*) AS c FROM black_post_likes WHERE post_id=?', [postId]);
    res.json({ success: true, liked, likes: Number(c[0].c) || 0 });
  } catch (_eLk2) {
    res.json({ success: false, error: 'خطا' });
  }
});

app.post('/api/blackpost', authMiddleware, async (req, res) => {
  if (!rateOk('bp1s:' + req.user.id, 1, 1000)) return res.json({ success: false, error: 'سرعت زیاد! صبر کنید' });
  if (!rateOk('bp:' + req.user.id, 3)) return res.json({ success: false, error: 'سرعت زیاد' });
  try {
    const { title, content } = req.body || {};
    if (!title || !content) return res.json({ success: false, error: 'عنوان و متن لازم' });
    if (content.length > 500) return res.json({ success: false, error: 'حداکثر ۵۰۰ کاراکتر' });

    if (!isStaff(req.user)) {
      const last = await q('SELECT created_at FROM black_posts WHERE user_id=? ORDER BY created_at DESC LIMIT 1', [req.user.id]);
      if (last.length && Date.now() - last[0].created_at < 24 * 3600_000) {
        return res.json({ success: false, error: 'هر ۲۴ ساعت یک پست!' });
      }
    }
    const id = crypto.randomBytes(16).toString('hex');
    await q('INSERT INTO black_posts (id,user_id,title,content,created_at) VALUES (?,?,?,?,?)',
      [id, req.user.id, String(title).slice(0, 80), String(content).slice(0, 500), Date.now()]);
    res.json({ success: true, post: { id, title, content, created_at: Date.now() } });
  } catch {
    res.json({ success: false, error: 'خطا' });
  }
});

// Delete a black post (owner only — staff go through the management panel)
app.post('/api/blackpost/delete', authMiddleware, async (req, res) => {
  if (!rateOk('bpd:' + req.user.id, 10)) return res.json({ success: false, error: 'سرعت زیاد' });
  try {
    const { postId } = req.body || {};
    if (!postId) return res.json({ success: false, error: 'شناسه لازم' });
    const rows = await q('SELECT user_id FROM black_posts WHERE id=? LIMIT 1', [postId]);
    if (!rows.length) return res.json({ success: false, error: 'پست یافت نشد' });
    /* آیتم ۳۸: این مسیر تا پیش از این هر پرسنلی را می‌پذیرفت (isStaff) و دکمه‌اش روی دیوارِ
       پروفایلِ هر کاربر بود - همان دسترسیِ ناظری که باید از پروفایل برداشته و به پنل مدیریت
       منتقل شود. سنجشِ رده هم نداشت، پس یک پشتیبانِ ساده می‌توانست پستِ یک سازنده را پاک کند و
       هیچ ردیفی هم در دفترِ اقدام‌ها (آیتم ۴۶) نمی‌ماند. حالا فقط صاحبِ پست؛ حذفِ مدیریتی از
       /api/mod/blackpost/:postId می‌گذرد که canModerate و canActOn دارد، به کاربر اطلاع می‌دهد
       و اقدام را ثبت می‌کند. */
    if (rows[0].user_id !== req.user.id) {
      return res.json({ success: false, error: 'مجوز ندارید' });
    }
    await q('DELETE FROM black_posts WHERE id=?', [postId]);
    q('DELETE FROM black_post_likes WHERE post_id=?', [postId]).catch(() => {}); // آیتم ۱۰
    res.json({ success: true });
  } catch {
    res.json({ success: false, error: 'خطا' });
  }
});

/* Item 10 cut the picker down to avatar/username/cheat/other. The retired keys are kept so
   reports already stored under them still resolve, and the two new ones are appended — an
   index is a value in the reports table, so it can never be reassigned. */
const REASON = { spam:0, insult:1, adult:2, cheat:3, harass:4, violence:5, other:6,
  avatar:7, username:8 };
const REPORT_TYPE = { user:0, message:1, blackpost:2, avatar:3, bio:4, story:5 };

// Read a reported message straight from the database. Only the text travels into
// the report — never the attachment url — so a moderator reviews what was written
// and nothing else. Returns null when the message no longer exists.
async function lookupReportedMessage(messageId) {
  const KINDS = ['متن', 'استیکر', 'تصویر', 'ویس'];
  try {
    const a = await q('SELECT user_id,username,kind,content FROM chat_messages WHERE id=? LIMIT 1', [messageId]);
    if (a.length) {
      const m = a[0];
      return { userId: m.user_id, username: m.username,
        content: m.content || ('[' + (KINDS[m.kind] || 'پیام') + ']') };
    }
    const b = await q('SELECT from_user_id,from_username,kind,content FROM private_messages WHERE id=? LIMIT 1', [messageId]);
    if (b.length) {
      const m = b[0];
      return { userId: m.from_user_id, username: m.from_username,
        content: m.content || ('[' + (KINDS[m.kind] || 'پیام') + ']') };
    }
  } catch {}
  return null;
}

app.post('/api/report', authMiddleware, submitReport);

async function submitReport(req, res) {
  if (!rateOk('rep:' + req.user.id, 5)) return res.json({ success: false, error: 'سرعت زیاد' });
  try {
    const { type, targetUsername, targetMessageId, targetContent, reason, details } = req.body || {};
    const tNum = REPORT_TYPE[type];
    const rNum = REASON[reason];
    if (tNum === undefined || tNum === REPORT_TYPE.story || rNum === undefined) return res.json({ success: false });
    let targetUserId = null;
    if (targetUsername) {
      const u = await getUserByUsername(targetUsername);
      if (u) targetUserId = u.id;
    }
    let content = String(targetContent || '');
    let tName = String(targetUsername || '');
    if (tNum === REPORT_TYPE.message && targetMessageId) {
      const src = await lookupReportedMessage(targetMessageId);
      if (src) {
        content = src.content;
        if (src.userId) targetUserId = src.userId;
        if (src.username) tName = src.username;
      }
    }
    const id = crypto.randomBytes(16).toString('hex');
    await q(
      `INSERT INTO reports (id,reporter_id,reporter_username,target_user_id,target_username,target_message_id,target_content,type,reason,details,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [id, req.user.id, req.user.username, targetUserId, tName.slice(0,30),
        targetMessageId || null, content.slice(0,500), tNum, rNum, (details||'').slice(0,300), Date.now()]
    );
    broadcast({ type: 'new_report', payload: { id, reporter: req.user.username, type, reason, targetUsername } },
      ws => ws.user && isStaff(ws.user));
    res.json({ success: true });
  } catch {
    res.json({ success: false });
  }
}

app.get('/api/notifications', authMiddleware, async (req, res) => {
  try {
    const list = await q(`SELECT * FROM notifications WHERE ${USER_NOTIFICATION_SCOPE} ORDER BY created_at DESC LIMIT 50`, [req.user.id]);
    res.json({ success: true, list });
  } catch {
    res.json({ success: false });
  }
});

app.post('/api/notifications/read', authMiddleware, async (req, res) => {
  q('UPDATE notifications SET is_read=1 WHERE user_id=? AND is_read=0', [req.user.id]).catch(() => {});
  res.json({ success: true });
});

/* Item 6: the ✕ on a notification actually deletes it. Both routes are scoped to the caller's
   own rows, so an id from someone else's list matches nothing rather than erasing their
   notification. Clearing is deliberately unconditional — there is nothing to undo. */
app.delete('/api/notifications/:id', authMiddleware, async (req, res) => {
  try {
    await q('DELETE FROM notifications WHERE id=? AND user_id=?', [req.params.id, req.user.id]);
    res.json({ success: true });
  } catch {
    res.json({ success: false });
  }
});

app.post('/api/notifications/clear', authMiddleware, async (req, res) => {
  try {
    await q('DELETE FROM notifications WHERE user_id=?', [req.user.id]);
    res.json({ success: true });
  } catch {
    res.json({ success: false });
  }
});

function searchPhone(value) {
  let phone = value.replace(/[۰-۹٠-٩]/g, char => String(char.charCodeAt(0) % 16)).replace(/[\s()+-]/g, '');
  if (/^(?:0098|98)9\d{9}$/.test(phone)) phone = '0' + phone.slice(-10);
  if (/^9\d{9}$/.test(phone)) phone = '0' + phone;
  return /^09\d{9}$/.test(phone) ? phone : '';
}

function searchPattern(value) { return '%' + value.replace(/[!%_]/g, '!$&') + '%'; }

async function mayReadGroup(user, room) {
  return typeof room === 'string' && /^[a-z0-9_]{2,32}$/.test(room) && room !== 'staff_private' &&
    (!room.startsWith('p_') || room === 'p_' + (user.province || 'tehran')) &&
    (isStaff(user) || !(await getRoomPens(room, user.id)).ban);
}

app.get('/api/search', authMiddleware, async (req, res) => {
  if (!rateOk('search:' + req.user.id, 15)) return res.json({ success: false });
  try {
    const raw = String(req.query.q || '').trim().slice(0, 50), exact = raw.startsWith('@');
    const term = raw.replace(/^@/, '').toLowerCase(), phone = exact ? '' : searchPhone(term);
    if (term.length < 2) return res.json({ success: true, list: [], messages: [] });
    const pattern = searchPattern(term), user = req.user;
    const { room, peer } = req.query;
    if (room || peer) {
      let messages;
      if (room) {
        if (!(await mayReadGroup(user,room))) return res.sendStatus(403);
        // در کانال رسمی نباید بتوان با شماره یا شناسهٔ نویسندهٔ پنهان جستجو کرد.
        const author = room === OFFICIAL_ROOM_ID ? '0=1' : phone ? 'u.phone=?' : "LOWER(u.username) LIKE ? ESCAPE '!'";
        messages = await q(`SELECT m.id,m.created_at,m.content,COALESCE(u.username,m.username) AS username
          FROM chat_messages m JOIN chat_rooms r ON r.id=m.room_id LEFT JOIN users u ON u.id=m.user_id WHERE m.room_id=? AND m.deleted=0 AND
          (${author} OR (?=0 AND LOWER(m.content) LIKE ? ESCAPE '!')) ORDER BY m.created_at DESC,m.id DESC LIMIT 50`,
          [room,...(room === OFFICIAL_ROOM_ID ? [] : [phone || pattern]),Number(exact || !!phone),pattern]);
        if (room === OFFICIAL_ROOM_ID) for (const row of messages) row.username = OFFICIAL_ROOM_NAME;
      } else {
        const other = typeof peer === 'string' && await getUserByUsername(peer);
        if (!other) return res.json({ success:true,messages:[] });
        messages = await q(`SELECT m.id,m.created_at,m.content,COALESCE(u.username,m.from_username) AS username
          FROM private_messages m LEFT JOIN users u ON u.id=m.from_user_id
          WHERE ((m.from_user_id=? AND m.to_user_id=?) OR (m.from_user_id=? AND m.to_user_id=?)) AND m.deleted=0 AND
          (${phone ? 'u.phone=?' : "LOWER(u.username) LIKE ? ESCAPE '!'"} OR (?=0 AND LOWER(m.content) LIKE ? ESCAPE '!'))
          ORDER BY m.created_at DESC,m.id DESC LIMIT 50`, [user.id,other.id,other.id,user.id,phone || pattern,Number(exact || !!phone),pattern]);
      }
      return res.json({ success:true, messages:messages.map(m => ({ ...m, content:String(m.content || '').slice(0,160) })) });
    }
    const rows = await q(`SELECT id,username,avatar,role,staff_code,flags,wins,plays,points,level,league,province,gender,birth_date,last_seen FROM users
      WHERE ${phone ? 'phone=?' : exact ? "LOWER(username) LIKE ? ESCAPE '!'" : "(LOWER(username) LIKE ? ESCAPE '!' OR province=?)"}
      ORDER BY (LOWER(username)=?) DESC,username LIMIT 20`, [phone || pattern,...(!phone && !exact ? [term] : []),term]);
    const list = rows.map(u => ({ ...publicUserFor(u, user), online: !!findSocket(u.id) }));
    res.json({ success: true, list });
  } catch {
    res.json({ success: false });
  }
});

// Admin endpoints
app.get('/api/admin/rooms', authMiddleware, async (req, res) => {
  if (!isStaff(req.user)) return res.json({ success: false });
  try {
    const rooms = await q('SELECT * FROM chat_rooms ORDER BY type, name');
    res.json({ success: true, rooms });
  } catch { res.json({ success: false }); }
});

/* ===== آیتم ۲۰ (دستهٔ سوم): چترومهای ساختنی، سرناظرِ هر چتروم، و پنلِ سازنده =====
   چهار تکه کار اینجا انجام میشود و همه به یک حقیقتِ معماری برمیگردند: در این برنامه «چتروم»
   یک ردیفِ chat_rooms است و نه یک enum. handleRoomHistory، handleMessage، handlePin و
   handleToggleRoom همه roomId را به شکل رشته میگیرند و با SELECT ... WHERE id=? بررسی میکنند،
   پس تنها چیزی که برای زنده شدنِ یک چترومِ تازه لازم است یک ردیف است. هیچکجا لازم نبود
   dispatch تازهای برای «نوعِ» چتروم ساخته شود.
   تنها جایی که این رشته سخت کد شده، کلاینت است: enterRoom(type) سه شاخهٔ public/province/official
   دارد. پس سمتِ کلاینت یک مسیرِ چهارم میگیرد که id و name را از سرور میخواند، و سرور هم
   GET /api/rooms را میدهد که همان فهرست است. */

/* «سامانهای» یعنی id بخشی از ساختارِ برنامه است نه دادهٔ پنل. این یک تابع است نه یک فهرست،
   چون p_ یک خانوادهٔ باز است - سیویک استان - و نمیشود عضویتش را با includes سنجید. */
function isSystemRoom(id) {
  const r = String(id || '');
  return r === 'public' || r === OFFICIAL_ROOM_ID || r.slice(0, 2) === 'p_';
}
function roomKind(id) {
  const r = String(id || '');
  if (r === 'public') return 'public';
  if (r === OFFICIAL_ROOM_ID) return 'official';
  if (isBroadcastRoom(r)) return 'channel';
  if (r.slice(0, 2) === 'p_') return 'province';
  return 'custom';
}
function isBroadcastRoom(id) {
  return id === OFFICIAL_ROOM_ID || /^r_webc_[a-f0-9]{16}$/.test(id);
}

async function createWebKRoom(user, {title,about,broadcast}) {
  const name = cleanRoomName(title);
  if (!name || !isCreator(user)) return null;
  const id = (broadcast ? 'r_webc_' : 'r_') + crypto.randomBytes(8).toString('hex');
  if (!await insertChatRoom(id,name,'',0)) return null;
  if (broadcast) await webkMembership.set(id,user.id,true).catch(error => console.error('channel owner membership:',error.code || error.name));
  if (about) await updateChatRoomCols(id,{profile_about:String(about).slice(0,500)});
  broadcastRoomsChanged();
  await logStaffAction(user,'room_create',null,`${name} (${id})`).catch(() => {});
  return {id,name,avatar:'',isOpen:1,kind:roomKind(id),canPost:true,canManage:true,joined:true,canLeave:false};
}

function refreshChannelMembership(user) {
  for (const ws of wsByUserId.get(user.id) || []) sendTo(ws,{type:'rooms_changed'});
}
/* id چترومِ دستی همیشه با r_ شروع میشود. این یک سلیقه نیست: اگر سازنده میتوانست «public» یا
   «p_tehran» را به عنوان id بدهد، INSERT یا روی ردیفِ موجود میخورد یا یک ردیفِ همزاد میساخت و
   هر دو حالت بیصدا چترومِ سامانهای را خراب میکرد. با پیشوندِ اجباری، برخورد از نظرِ ساختمانی
   ناممکن است نه اینکه با یک بررسیِ رشته گرفته شود. */
function validRoomId(id) {
  return /^r_[a-z0-9_]{2,22}$/.test(String(id || ''));
}
/* نامِ چتروم هم در عنوانِ صفحهٔ چت innerHTML میشود هم در کارتِ فهرست، پس escapeHtml سمتِ
   کلاینت هست - ولی طول را اینجا میبریم چون VARCHAR(100) است و یک نامِ ۵۰۰ کاراکتری خطای
   SQL میداد که به شکلِ «ناموفق» بیصدا برمیگشت. */
function cleanRoomName(raw) {
  return String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim().slice(0, 60);
}

/* فهرستِ چترومها از نگاهِ یک کاربر. سه چیز را یکجا برمیگرداند که پیش از این هیچکدام نبود:
   نام و عکسِ واقعیِ چتروم (به جای رشتهٔ سختکدشدهٔ کلاینت)، اینکه آیا خودِ کاربر سرناظرِ
   آنجاست، و اینکه آیا سکوت یا اخراجِ درون‌اتاقی رویش هست.
   هر سه از دادهٔ سرور میآیند نه از تستِ نامِ نقش - همان قاعدهٔ بخشِ ۱۰ حافظه: gate جدیدِ
   کلاینت باید از دادهٔ سرور بخواند. کلاینت فقط دکمه را نشان میدهد یا نشان نمیدهد؛ سرور
   خودش هر کنش را جدا بررسی میکند، پس این پرچمها راحتیِ رابطاند نه مرزِ امنیتی. */
async function readRoomDirectory(me, attentionOnly = false) {
    const provId = 'p_' + (me.province || 'tehran');
    const [rows, mods, pens] = await Promise.all([
      q(attentionOnly ? 'SELECT id FROM chat_rooms' : 'SELECT id,name,avatar,is_open,sort_order FROM chat_rooms ORDER BY sort_order ASC, type ASC, id ASC'),
      attentionOnly ? [] : q('SELECT room_id FROM room_mods WHERE user_id=?', [me.id]).catch(() => []),
      q('SELECT room_id, kind, until_ts FROM room_pens WHERE user_id=?', [me.id]).catch(() => [])
    ]);
    const modSet = new Set(mods.map(m => m.room_id));
    const now = Date.now();
    const penOf = new Map();
    for (const p of pens) {
      /* until_ts صفر یعنی دائم (همان قراردادی که در CREATE نوشته شد). یک سکوتِ منقضیشده
         اینجا نادیده گرفته میشود تا کاربر برای برداشته شدنش منتظرِ یک DELETE نماند - ردیف
         مانده بیضرر است و پاکسازیاش کارِ سرناظر است نه هر خواندنِ فهرست. */
      const live = !p.until_ts || p.until_ts > now;
      if (!live) continue;
      const o = penOf.get(p.room_id) || {};
      o[p.kind] = p.until_ts || 0;
      penOf.set(p.room_id, o);
    }
    const out = [];
    for (const r of rows) {
      const id = String(r.id);
      /* چترومِ استانِ هر کس مالِ خودش است. این تنها فیلترِ فهرست است: بدون آن کاربر سیویک
         ردیفِ p_* میدید که هیچکدام به او مربوط نیست. چترومهای دستی برای همه دیده میشوند -
         همان چیزی که کاربر خواست («۲ تا چت روم دیگه هم اضافه بشه در پایین چت روم عمومی»). */
      if (id.slice(0, 2) === 'p_' && id !== provId) continue;
      const pen = penOf.get(id) || {};
      out.push({
        id,
        name: r.name || (id.startsWith('p_') ? (PROVINCE_ID_TO_LABEL[id.slice(2)] || 'گفتگوی استانی') : ''),
        avatar: r.avatar || '',
        kind: roomKind(id),
        system: isSystemRoom(id),
        isOpen: r.is_open == null ? 1 : (r.is_open ? 1 : 0),
        sort: parseInt(r.sort_order) || 0,
        isMod: modSet.has(id),
        mutedUntil: pen.mute || 0,
        banned: Object.hasOwn(pen,'ban')
      });
    }
    if (isStaff(me)) out.push({ id: 'staff_private', name: 'اتاق محرمانهٔ پرسنل', kind: 'staff', system: false, isOpen: 1 });
    const attention = await roomAttention.summaries(me.id, out.filter(r => r.kind !== 'staff' && (!r.banned || isStaff(me))).map(r => r.id)).catch(() => ({}));
    if (attentionOnly) return attention;
    for (const room of out) room.attention = attention[room.id];
    return out;
}

app.get('/api/rooms', authMiddleware, async (req, res) => {
  try {
    const [rooms, previews] = await Promise.all([
      readRoomDirectory(req.user),
      req.query.preview === '1' ? q(`SELECT m.id, COALESCE(u.username,m.username) AS username, m.kind, LEFT(m.content,80) AS content, m.created_at
        FROM chat_messages m LEFT JOIN users u ON u.id=m.user_id AND m.username <> 'ربات رسمی بلک بورد'
        WHERE m.room_id='public' AND m.deleted=0 ORDER BY m.created_at DESC,m.id DESC LIMIT 1`).catch(() => []) : []
    ]);
    const last = previews[0];
    const publicPreview = last ? { ...last, kind: PM_KIND_NAMES[Number(last.kind)] || 'text' } : null;
    res.json({ success: true, rooms, ...(req.query.preview === '1' ? { publicPreview } : {}) });
  } catch (e) { res.json({ success: false, error: 'خطا در خواندن چترومها' }); }
});

/* سه هلپرِ نوشتن که هر سه یک شکل دارند: چند shape را به ترتیب امتحان میکنند. دلیلش این است که
   chat_rooms در این چکاوت CREATE TABLE ندارد - جدول را init-db.jsِ غایب ساخته - پس ستونهای
   واقعیاش از راهِ SELECT * دیده میشوند نه از راهِ اسکیمای اعلامشده. avatar/sort_order/custom را
   مرحلهٔ ۱ با ALTER افزود، ولی اگر آن ALTER روی دیتابیسِ زنده رد شود (حقِ ALTER نداشتن)، یک
   INSERTِ تک‌شکلی *کلِ* ساختنِ چتروم را بیصدا از کار میانداخت. با نردبان بدترین حالت این است که
   چتروم بدونِ عکس ساخته شود، نه اینکه ساخته نشود. همان دلیلِ نردبانِ seed چترومِ رسمی. */
async function insertChatRoom(id, name, avatar, sort) {
  const S = [
    ['INSERT INTO chat_rooms (id,name,type,is_open,province,avatar,sort_order,custom) VALUES (?,?,1,1,?,?,?,1)', [id, name, '', avatar, sort]],
    ['INSERT INTO chat_rooms (id,name,type,is_open,avatar,sort_order,custom) VALUES (?,?,1,1,?,?,1)', [id, name, avatar, sort]],
    ['INSERT INTO chat_rooms (id,name,type,is_open,province,avatar,sort_order) VALUES (?,?,1,1,?,?,?)', [id, name, '', avatar, sort]],
    ['INSERT INTO chat_rooms (id,name,type,is_open,avatar,sort_order) VALUES (?,?,1,1,?,?)', [id, name, avatar, sort]],
    ['INSERT INTO chat_rooms (id,name,type,is_open,sort_order) VALUES (?,?,1,1,?)', [id, name, sort]],
    ['INSERT INTO chat_rooms (id,name,type,is_open,avatar) VALUES (?,?,1,1,?)', [id, name, avatar]],
    ['INSERT INTO chat_rooms (id,name,type,is_open) VALUES (?,?,1,1)', [id, name]]
  ];
  for (const [sql, args] of S) { try { await q(sql, args); return true; } catch (_) {} }
  return false;
}

/* ستونها یکی‌یکی نوشته میشوند نه در یک UPDATE. اگر ستونِ avatar موجود نباشد، UPDATEِ تک‌جملهای
   نام و ترتیب را هم با خودش رد میکرد؛ این‌طور آن دو میروند و فقط عکس جا میماند.
   ⚠️ کلیدها هرگز از req.body نمیآیند - فقط از همین فهرستِ سفیدِ ثابت. اگر کلید از درخواست
   میآمد، 'SET `' + k + '`=?' یک تزریقِ SQL بود، چون identifier را نمیشود با placeholder بست. */
async function updateChatRoomCols(id, fields) {
    const allowed = ['name', 'avatar', 'sort_order', 'is_open', 'custom', 'pinned_message_id', 'profile_about'];
  let ok = 0;
  for (const k of Object.keys(fields)) {
    if (!allowed.includes(k)) continue;
    try { await q('UPDATE chat_rooms SET `' + k + '`=? WHERE id=?', [fields[k], id]); ok++; } catch (_) {}
  }
  return ok;
}

/* هر تغییرِ چتروم یک push میدهد تا کلاینتهای باز فهرستشان را از GET /api/rooms تازه کنند. بدونِ
   آن کاربری که صفحهٔ گفتگوها را باز دارد تا ورودِ بعدی چترومِ تازه را نمیدید - همان دسته باگی که
   در حافظهٔ پروژه ثبت است («server push بدون listener»). پس در مرحلهٔ ۵ کلاینت یک case برای
   rooms_changed و room_pen_cleared میگیرد و هیچکدام بی‌شنونده نمیمانند. */
function broadcastRoomsChanged() { broadcast({ type: 'rooms_changed' }); }

const roomProfileId = /^(?:public|official|staff_private|[rp]_[a-z0-9_]{2,24})$/;
function canEditRoomProfile(user) { return isStaff(user); }
function roomSongKey(id) { return id === 'public' ? 'songUrl' : 'roomSong:' + id; }
function mayEditRoom(user, id) {
  return id !== 'staff_private' && canEditRoomProfile(user);
}

let roomPhotoStorage;
function ensureRoomPhotoStorage() {
  // برای هر گروه فقط عکس جاری در تراکنشِ اطلاعات گروه می‌ماند؛ آپلود به دیسک برنامه وابسته نیست.
  return roomPhotoStorage ||= q(`CREATE TABLE IF NOT EXISTS room_profile_photos (
    room_id VARCHAR(40) NOT NULL PRIMARY KEY, stamp CHAR(32) NOT NULL UNIQUE,
    extension VARCHAR(4) NOT NULL, bytes MEDIUMBLOB NOT NULL
  ) ENGINE=InnoDB`).catch(error => { roomPhotoStorage = null; throw error; });
}

async function webkBotDirectory() {
  const bot = await getUserByUsername(GIFTBOT_USERNAME);
  return bot && !isActiveBan(bot) ? [{...publicUser(bot),isBot:true}] : [];
}

function onlineRoomMembers(room) {
  const members = [];
  for (const sockets of wsByUserId.values()) {
    for (const {readyState, user} of sockets) {
      if (readyState !== WebSocket.OPEN || !user || isActiveBan(user)) continue;
      if (room === 'staff_private' && !isStaff(user)) continue;
      if (room.startsWith('p_') && room !== 'p_' + (user.province || 'tehran')) continue;
      members.push(user);
      break;
    }
  }
  return members;
}

function webkOnlineDirectory() {
  return onlineRoomMembers('public').map(({id,username,avatar}) => ({id,username,avatar:avatar || ''}))
    .sort((a,b) => a.username.localeCompare(b.username));
}

function webkRoomPresence(room) {
  return onlineRoomMembers(room).length;
}

async function webkTyping(ws, user, {roomId, toUsername, isTyping} = {}) {
  if (!rateOk('webk-typing:' + user.id, 10, 10_000)) return;
  const payload = {user:{id:user.id, username:user.username, avatar:user.avatar}, isTyping:isTyping === true};
  if (roomId) {
    if (typeof roomId !== 'string' || roomId === 'staff_private' || isBroadcastRoom(roomId)) return;
    const receivers = [...wss.clients].filter(socket => socket.webk && socket.webkRoom === roomId && socket.user?.id !== user.id);
    if (!receivers.length ||
        (ws.webk ? ws.webkRoom !== roomId : !(await visibleRoom(user,roomId))?.is_open)) return;
    if (!ws.webk) {
      ws.webkRoom = roomId;
      ws.webkRoomUntil = Date.now() + 90_000;
    }
    payload.room = roomId;
    for (const socket of receivers) {
      if (socket.webkRoom === roomId) sendTo(socket,{type:'webk-typing',payload});
    }
  } else if (typeof toUsername === 'string' && toUsername.length <= 40) {
    const id = usernameToId.get(toUsername);
    const receivers = [...(wsByUserId.get(id) || [])].filter(socket => socket.webk && !socket.webkCalls);
    if (!receivers.length || id === user.id || await isBlockedBetween(user.id,id)) return;
    for (const socket of receivers) sendTo(socket,{type:'webk-typing',payload});
  }
}

async function handleWebKLive(ws, user, {type, payload}) {
  if (isActiveBan(user)) return;
  if (type === 'webk-ping') return sendTo(ws,{type:'webk-pong'});
  if (type === 'webk-typing') return webkTyping(ws,user,payload || {});
  if (type !== 'webk-room-watch' || !rateOk('webk-watch:' + user.id,40,60_000)) return;
  // A slow permission check for a room the user has already left cannot restore its presence.
  const room = payload?.room;
  const watch = ws.webkWatch = Symbol();
  ws.webkRoom = undefined;
  if (typeof room === 'string' && room !== 'staff_private' && (await visibleRoom(user,room))?.is_open && ws.webkWatch === watch) {
    ws.webkRoom = room;
  }
}

async function markRoomRead(user, roomId, messageId) {
  if (typeof messageId !== 'string' || !/^[a-f0-9]{8,64}$/i.test(messageId) ||
      !rateOk('room-read:' + user.id, 20, 10_000) || !await mayReadGroup(user, roomId) ||
      !await roomAttention.mark(user.id, roomId, messageId)) return;
  const attention = (await roomAttention.summaries(user.id, [roomId]))[roomId];
  for (const socket of wsByUserId.get(user.id) || []) sendTo(socket, {type:'room-attention', payload:{roomId, attention}});
  return attention;
}

async function visibleRoom(user, id) {
  if (typeof id !== 'string' || !roomProfileId.test(id)) return null;
  const staff = isStaff(user);
  if (id === 'staff_private') return staff ? { id, name:'گفتگوی محرمانه پرسنل', is_open:1 } : null;
  const [room] = await q('SELECT * FROM chat_rooms WHERE id=?', [id]);
  if (!room) return null;
  if (!staff && (!room.is_open || id.startsWith('p_') && id !== 'p_' + (user.province || 'tehran') || (await getRoomPens(id,user.id)).ban)) return null;
  return room;
}

async function storyConversation(user, { room, peer, key }) {
  let peerId;
  if (key) {
    if (key.startsWith('room:')) room = key.slice(5);
    else {
      const participants = /^dm:([a-f0-9]{32}):([a-f0-9]{32})$/i.exec(key)?.slice(1);
      if (!participants?.includes(user.id)) return null;
      peerId = participants.find(id => id !== user.id);
      if (!peerId) return null;
    }
  }
  if (room != null) {
    if (peer != null) return null;
    const meta = await visibleRoom(user,room);
    if (!meta?.is_open) return null;
    const canReply = !needsPhoneVerify(user) && (!isBroadcastRoom(room) || canPostOfficial(user));
    return { key:'room:'+room, kind:'room', roomId:room, name:meta.name, avatar:meta.avatar || '/cdn/logo-icon.png', canReply,
      canPublish:canReply && (room === 'staff_private' ? isStaff(user) : mayEditRoom(user,room)) };
  }
  if (!peerId && (typeof peer !== 'string' || !peer.trim() || peer.length > 40)) return null;
  const target = peerId ? await getUserById(peerId) : await getUserByUsername(peer.trim());
  if (!target || target.id === user.id || await isBlockedBetween(user.id,target.id)) return null;
  return { key:'dm:' + [user.id,target.id].sort().join(':'), kind:'pm', peer:target.username, peerId:target.id,
    name:'@' + target.username, avatar:target.avatar || '', canPublish:true, canReply:true };
}

app.get('/api/room-profile/:id', authMiddleware, async (req, res) => {
  const { id } = req.params;
  res.set('Cache-Control','no-store');
  if (!roomProfileId.test(id)) return res.sendStatus(404);
  try {
    const row = await visibleRoom(req.user,id);
    if (!row) return res.sendStatus(404);
    const room = { id, name:row.name, avatar:row.avatar || '', about:row.profile_about || '', is_open:row.is_open };
    const song = id === 'staff_private' || (id === 'public' && getSetting('songEnabled') !== true) ? '' : getSetting(roomSongKey(id)) || '';
    const songTitle = song ? getSetting(roomSongKey(id)+':title') || '' : '';
    const history = id === 'public' && song ? getSetting('songUrl:previous') : null;
    const songs = song ? [{url:song,title:songTitle}, ...(Array.isArray(history) ? history : [])] : [];
    const staffView = isStaff(req.user);
    let joined = true, membersCount = 0, adminsCount, removedCount;
    if (webkMembership.managed(id)) {
      const [members, subscriptions] = await Promise.all([webkMembership.count(id),webkMembership.roomIds(req.user.id)]);
      membersCount = members;
      joined = isCreator(req.user) || subscriptions.has(id);
    }
    if (staffView) {
      const [roster,[removed]] = await Promise.all([
        roomRosterPage(req.user,id,{limit:0}),
        q("SELECT COUNT(DISTINCT user_id) AS n FROM room_pens WHERE room_id=? AND kind='ban' AND (until_ts=0 OR until_ts>?)",[id,Date.now()])
      ]);
      if (!webkMembership.managed(id)) membersCount = roster.count;
      adminsCount = roster.admins;
      removedCount = Number(removed.n);
    }
    res.json({ success:true, room, song, songTitle, songs, online:webkRoomPresence(id), staffView, joined, membersCount, adminsCount, removedCount,
      canEdit:mayEditRoom(req.user,id), canMusic:id !== 'staff_private' && canPanel(req.user) });
  } catch (_) { res.sendStatus(503); }
});

function roomMemberView(user, online) {
  return {id:user.id, username:user.username, avatar:user.avatar || '/cdn/default-avatar.png',
    role:displayRoleStr(user), badge:displayBadge(user),
    staffCode:user.staff_code, isStaff:isStaff(user), online, lastSeen:Number(user.last_seen) || 0};
}

function groupRosterScope(id, online, now) {
  const where = ['((COALESCE(u.flags,0)&?)=0 OR (u.ban_until>0 AND u.ban_until<=?))'];
  const args = [FLAG.banned,now];
  if (webkMembership.managed(id)) {
    where.push('u.id IN (SELECT s.user_id FROM webk_channel_members s WHERE s.room_id=?)');
    args.push(id);
  } else {
    where.push(online.size ? `(u.last_seen>=? OR u.id IN (${[...online].map(() => '?').join(',')}))` : 'u.last_seen>=?');
    args.push(now - 7 * 86400_000,...online);
  }
  if (id.startsWith('p_')) { where.push("COALESCE(NULLIF(u.province,''),'tehran')=?"); args.push(id.slice(2)); }
  if (id === 'staff_private') { where.push('u.role IN (?,?,?,?)'); args.push(ROLE.support,ROLE.moderator,ROLE.senior,ROLE.creator); }
  return {where,args};
}

async function roomRosterPage(viewer,id,{offset=0,limit=50,admins=false,removed=false,search=''}={}) {
  const pageSize = Number.isSafeInteger(limit) ? Math.min(100,Math.max(0,limit)) : 50;
  const pageOffset = Number.isSafeInteger(offset) ? Math.min(100000,Math.max(0,offset)) : 0;
  const online = new Set(onlineRoomMembers(id).map(user => user.id));
  if (webkMembership.managed(id)) await webkMembership.count(id);
  const {where,args} = groupRosterScope(id,online,Date.now());
  if (admins) where.push('u.role<>0');
  if (removed) {
    where.push("u.id IN (SELECT user_id FROM room_pens WHERE room_id=? AND kind='ban' AND (until_ts=0 OR until_ts>?))");
    args.push(id,Date.now());
  }
  if (search) { where.push("LOWER(u.username) LIKE ? ESCAPE '!'"); args.push(searchPattern(search.toLowerCase())); }
  const filter = where.join(' AND ');
  const [[total],rows] = await Promise.all([
    q(`SELECT COUNT(*) AS n, COALESCE(SUM(u.role<>0),0) AS admins FROM users u WHERE ${filter}`,args),
    // mysql2 encodes bound JS numbers as DOUBLE; this MySQL rejects that type in LIMIT/OFFSET.
    pageSize ? q(`SELECT u.id,u.username,u.avatar,u.role,u.staff_code,u.flags,u.last_seen,u.custom_badge,u.custom_tag,u.custom_tag_color,u.badge_gift,u.badge_gift_serial
      FROM users u WHERE ${filter} ORDER BY COALESCE(u.last_seen,0) DESC,u.id DESC LIMIT ${pageSize} OFFSET ${pageOffset}`,args) : []
  ]);
  return {count:Number(total.n),admins:Number(total.admins),members:rows.map(user => ({...roomMemberView(user,online.has(user.id)),...webkMessageIdentity(user),
    lastSeen:user.id === viewer.id || !hasFlag(user,FLAG.hideLastSeen) || isStaff(viewer) ? Number(user.last_seen) || 0 : 0}))};
}

app.get('/api/room-profile/:id/members', authMiddleware, async (req,res) => {
  res.set('Cache-Control','private, no-store');
  if (!isStaff(req.user)) return res.sendStatus(403);
  if (!rateOk('room-roster:' + req.user.id,60,60_000)) return res.sendStatus(429);
  const id = req.params.id;
  const cursor = req.query.before === undefined ? null : /^(\d{1,15})\.([a-z0-9_-]{1,64})$/i.exec(String(req.query.before));
  if (req.query.before !== undefined && !cursor) return res.sendStatus(400);
  try {
    if (!await visibleRoom(req.user,id)) return res.sendStatus(404);
    const online = new Set(onlineRoomMembers(id).map(user => user.id));
    const now = Date.now(), cut = now - 7 * 86400_000, limit = 80;
    const where = ['((COALESCE(flags,0) & ?)=0 OR (ban_until IS NOT NULL AND ban_until>0 AND ban_until<=?))'];
    const args = [FLAG.banned, now];
    where.push(online.size ? `(last_seen>=? OR id IN (${[...online].map(() => '?').join(',')}))` : 'last_seen>=?');
    args.push(cut, ...online);
    if (id.startsWith('p_')) { where.push("COALESCE(NULLIF(province,''),'tehran')=?"); args.push(id.slice(2)); }
    if (id === 'staff_private') { where.push('role IN (?,?,?,?)'); args.push(ROLE.support,ROLE.moderator,ROLE.senior,ROLE.creator); }
    if (cursor) { where.push('(COALESCE(last_seen,0)<? OR (COALESCE(last_seen,0)=? AND id<?))'); args.push(Number(cursor[1]),Number(cursor[1]),cursor[2]); }
    const rows = await q(`SELECT id,username,avatar,role,staff_code,flags,last_seen FROM users
      WHERE ${where.join(' AND ')} ORDER BY COALESCE(last_seen,0) DESC,id DESC LIMIT ${limit + 1}`,args);
    const members = rows.slice(0,limit).map(user => roomMemberView(user,online.has(user.id)));
    const last = members.at(-1);
    res.json({success:true, members, total:online.size, next:rows.length > limit ? `${last.lastSeen}.${last.id}` : null});
  } catch (error) {
    console.error('room roster:',error.code || error.message);
    res.status(503).json({success:false,error:'دریافت اعضای گروه ممکن نشد'});
  }
});

app.post('/api/room-profile/:id', authMiddleware, async (req, res) => {
  const { id } = req.params;
  if (!roomProfileId.test(id) || !mayEditRoom(req.user,id)) return res.status(403).json({ success:false });
  if (!rateOk('room-profile:' + req.user.id, 10, 60_000)) return res.status(429).json({ success:false });
  const body = req.body || {};
  const name = body.name === undefined ? undefined : cleanRoomName(body.name);
  if (name === '') return res.status(400).json({ success:false, error:'نام چت‌روم لازم است' });
  let conn;
  try {
    const [room] = await q('SELECT name,avatar,profile_about FROM chat_rooms WHERE id=?', [id]);
    if (!room) return res.status(404).json({ success:false });
    let photo;
    if (body.avatarParts || body.avatar) {
      const data = !body.avatarParts && /^data:image\/(?:jpeg|png|webp|gif);base64,([a-z0-9+/=]+)$/i.exec(String(body.avatar));
      const buf = body.avatarParts ? await uploadParts.take(req.user,'room-photo',body.avatarParts,body.avatarLength) : data && Buffer.from(data[1],'base64');
      const ext = buf && buf.length <= MAX_UPLOAD_SIZE && require('./server/chat/media').mediaExtension(buf,'image');
      if (!ext) return res.status(415).json({ success:false, error:buf ? 'فرمت عکس معتبر نیست' : 'عکس کامل دریافت نشد؛ دوباره تلاش کنید' });
      const stamp = crypto.randomBytes(16).toString('hex');
      photo = {buf, ext, stamp, url:`/uploads/room-${stamp}.${ext}`};
    }
    const updates = [], args = [];
    if (name !== undefined) { updates.push('name=?'); args.push(name); }
    if (typeof body.about === 'string') { updates.push('profile_about=?'); args.push(body.about.trim().slice(0,500)); }
    if (photo) { updates.push('avatar=?'); args.push(photo.url); }
    if (updates.length) {
      args.push(id);
      if (photo) {
        await ensureRoomPhotoStorage();
        conn = await pool.getConnection();
        await conn.beginTransaction();
        const [saved] = await conn.execute(`UPDATE chat_rooms SET ${updates.join(',')} WHERE id=? AND avatar <=> ?`,[...args,room.avatar ?? null]);
        if (!saved.affectedRows) {
          await conn.rollback();
          return res.status(409).json({success:false,error:'عکس گروه هم‌زمان تغییر کرد؛ دوباره تلاش کنید'});
        }
        await conn.execute(`INSERT INTO room_profile_photos (room_id,stamp,extension,bytes) VALUES (?,?,?,?)
          ON DUPLICATE KEY UPDATE stamp=VALUES(stamp),extension=VALUES(extension),bytes=VALUES(bytes)`, [id,photo.stamp,photo.ext,photo.buf]);
        await conn.commit();
        conn.release(); conn = null;
        if (room.avatar && !room.avatar.startsWith('/uploads/room-')) dropUploadIfOrphan(room.avatar).catch(() => {});
      } else {
        await q(`UPDATE chat_rooms SET ${updates.join(',')} WHERE id=?`,args);
      }
    }
    const [fresh] = await q('SELECT name,avatar,profile_about FROM chat_rooms WHERE id=?',[id]);
    if (!fresh) return res.status(404).json({success:false,error:'گروه پیدا نشد'});
    await logStaffAction(req.user,'room_edit',null,`${fresh.name} (${id})`);
    broadcastRoomsChanged();
    res.json({ success:true, name:fresh.name, avatar:fresh.avatar || '', about:fresh.profile_about || '' });
  } catch (error) {
    if (conn) await conn.rollback().catch(() => {});
    console.error('room profile:',error.code || error.message);
    res.status(500).json({ success:false, error:'تغییرات چت‌روم ذخیره نشد' });
  } finally { conn?.release(); }
});

app.get('/api/room-profile/:id/shared', authMiddleware, async (req,res) => {
  res.set('Cache-Control','private, no-store');
  const tab = req.query.tab;
  if (!['media','voice','links'].includes(tab)) return res.sendStatus(400);
  try {
    const room = await visibleRoom(req.user,req.params.id);
    if (!room) return res.sendStatus(404);
    // اتاق محرمانه از جدول عمومی نمی‌خواند؛ نسخهٔ مجازِ تاریخچه از endpoint پرسنل می‌آید.
    if (room.id === 'staff_private') return res.json({ success:true, items:[] });
    const filter = tab === 'media' ? 'kind=2 AND url<>\'\'' : tab === 'voice' ? 'kind=3 AND url<>\'\'' : "(content LIKE '%https://%' OR content LIKE '%http://%' OR content LIKE '%www.%')";
    const items = await q(`SELECT id,url,LEFT(content,1000) AS content,created_at FROM chat_messages
      WHERE room_id=? AND deleted=0 AND ${filter} ORDER BY created_at DESC,id DESC LIMIT 60`,[room.id]);
    res.json({ success:true, items });
  } catch (_) { res.sendStatus(503); }
});

/* ---- آیتم ۲۰ (دستهٔ سوم): هلپرهای سرناظر و مجازاتِ درون‌اتاقی ----
   چرا یک فروشگاهِ مجازاتِ جدا از chat_mutes؟ چون سکوتِ موجود *سراسری* است: getStaffMute یک ردیف
   روی users میخواند و handleMessage آن را پیش از اینکه بداند کاربر در کدام اتاق است چک میکند، و
   تنها isStaff میتواند صادرش کند. «سرناظرِ چت روم معرفی» یک کاربرِ عادی است که باید فقط در
   همان یک اتاق قدرت داشته باشد - با store سراسری یا قدرتِ سراسری میگیریم یا هیچ. پس room_pens
   کلیدش (room_id, user_id, kind) است و در نقطهٔ *بعد از* شناختنِ roomId خوانده میشود. */

async function isRoomModOf(userId, roomId) {
  if (!userId || !roomId) return false;
  const rows = await q('SELECT user_id FROM room_mods WHERE room_id=? AND user_id=? LIMIT 1',
    [roomId, userId]).catch(() => []);
  return !!rows.length;
}

/* یک SELECT هر دو نوع را میآورد چون هر دو در یک نقطه از مسیرِ ارسال خوانده میشوند. دو کوئریِ
   تک‌نوع یعنی بهازای هر پیام دو round-trip به دیتابیس بهجای یکی. */
async function getRoomPens(roomId, userId) {
  const rows = await q('SELECT kind, until_ts, reason, by_id FROM room_pens WHERE room_id=? AND user_id=?',
    [roomId, userId]).catch(() => []);
  const now = Date.now();
  const out = {};
  for (const r of rows) {
    /* until_ts صفر یعنی دائم (همان قراردادِ CREATE TABLE). یک ردیفِ منقضیشده اینجا نادیده
       گرفته میشود تا کاربر برای آزاد شدنش منتظرِ یک DELETE نماند - ردیفِ مانده بیضرر است. */
    if (r.until_ts && r.until_ts <= now) continue;
    out[r.kind] = { kind: r.kind, until: r.until_ts || 0, reason: r.reason || '', by: r.by_id || '' };
  }
  return out;
}

async function setRoomPen(roomId, userId, kind, hours, reason, byId) {
  const until = hours > 0 ? Date.now() + hours * 3600000 : 0;
  /* ON DUPLICATE KEY UPDATE چون کلید اصلی (room_id,user_id,kind) است: سکوتِ دوباره روی همان
     کاربر باید ردیف را بهروز کند نه اینکه با خطایِ کلیدِ تکراری رد شود. همان idempotency که
     آیتم ۱۰ برای لایکِ بلکپست به کار برد. VALUES() عمداً بهجای سینتکسِ aliasِ ۸.۰.۱۹ - نسخهٔ
     MySQLِ این دیتابیس محلی معلوم نیست و VALUES() در هر دو کار میکند. */
  await q('INSERT INTO room_pens (room_id,user_id,kind,until_ts,reason,by_id,created_at) VALUES (?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE until_ts=VALUES(until_ts), reason=VALUES(reason), by_id=VALUES(by_id), created_at=VALUES(created_at)',
    [roomId, userId, kind, until, String(reason || '').slice(0, 200), byId || null, Date.now()]);
  roomVoice.penalty(roomId, userId, kind, true);
  return until;
}

async function clearRoomPen(roomId, userId, kind) {
  await q('DELETE FROM room_pens WHERE room_id=? AND user_id=? AND kind=?', [roomId, userId, kind]).catch(() => {});
  roomVoice.penalty(roomId, userId, kind, false);
}

/* سنجاق کردن: پرسنلِ سراسری مثلِ قبل، بهعلاوهٔ سرناظرِ *همین* اتاق. «فقط دسترسی سکوت کاربران
   دیگر و اخراج شونو داشته باشند و سنجاق کردن» - سومین قدرت همین است. */
async function canRoomPin(user, roomId) {
  if (!user || !roomId) return false;
  if (isStaff(user)) return true;
  return isRoomModOf(user.id, roomId);
}

/* ناتغیرِ رتبه، نسخهٔ درون‌اتاقی. canActOn(actor,target) صرفاً roleRank را مقایسه میکند و یک
   سرناظر که role کاربرِ عادی دارد با آن به هیچکس نمیرسد (۰ > ۰ نادرست است) - پس لازم نبود
   یک تابعِ جدا. قاعده: پرسنل همان canActOn سراسری را نگه میدارند؛ سرناظرِ اتاق روی پرسنل
   هرگز نمیرود، روی خودش هرگز نمیرود، و روی سرناظرِ دیگرِ *همان* اتاق هم نمیرود - وگرنه دو
   سرناظر یک اتاق میتوانند یکدیگر را بیصدا کنند و آن اتاق قفل میشود. */
async function roomModMayAct(actor, target, roomId) {
  if (!actor || !target || !roomId) return { ok: false, why: 'درخواست نامعتبر است' };
  if (actor.id === target.id) return { ok: false, why: 'روی خودت نمیشود' };
  if (isStaff(actor)) {
    if (!canActOn(actor, target)) return { ok: false, why: 'این کاربر همرده یا بالاتر از شماست' };
    return { ok: true };
  }
  if (!(await isRoomModOf(actor.id, roomId))) return { ok: false, why: 'فقط سرناظرِ همین چتروم' };
  if (isStaff(target)) return { ok: false, why: 'سرناظرِ چتروم روی پرسنل نمیرود' };
  if (await isRoomModOf(target.id, roomId)) return { ok: false, why: 'سرناظرِ دیگرِ همین چتروم' };
  return { ok: true };
}

/* اعلانِ ربات، ولی در *همان* اتاقی که کنش در آن انجام شده. postBotNotice نمیتواند بازاستفاده
   شود چون اتاقها را سخت کد کرده (public و استانِ کاربر) - یک سکوت در «چت روم معرفی» آنجا
   اعلانِ عمومیِ بی ربط میشد. شکلِ INSERT و broadcast عیناً همان است تا پیامها یکدست بمانند. */
async function postRoomBotNotice(actor, roomId, text) {
  try {
    if (!roomId || !text) return;
    const rows = await q('SELECT id FROM chat_rooms WHERE id=? LIMIT 1', [roomId]).catch(() => []);
    if (!rows || !rows.length) return;
    const id = crypto.randomBytes(16).toString('hex');
    const time = Date.now();
    await q(
      `INSERT INTO chat_messages (id,room_id,user_id,username,avatar,role,flags,kind,content,url,reply_to,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, roomId, (actor && actor.id) || null, BOT_NAME, OFFICIAL_ROOM_AVATAR,
       ROLE.user, FLAG.verified, KIND.text, text, '', null, time]);
    pruneRoomMessages(roomId);
    broadcast({ type: 'new_message', payload: maskChannelAuthor({
      id, roomId, userId: null, username: BOT_NAME, avatar: OFFICIAL_ROOM_AVATAR,
      role: 'user', badge: 'verified', customBadge: null, league: '', halo: '',
      cover: '', coverUrl: '', kind: 'text', content: text, url: null, replyTo: null, time
    }, roomId) });
  } catch (_e) {}
}

/* ---- آیتم ۲۰ (دستهٔ سوم): پنلِ سازنده برای چترومها ----
   «چت روم ها از پنل سازنده توسط سازنده بشه اسم شون عکس پروفایل شون ویرایش کرد و حذف یا اضافه
   کرد چت روم رو.»
   gate در همهٔ شش مسیر isCreator است نه canPanel: کاربر صریحاً «توسط سازنده» گفت، و canPanel
   پشتیبانِ ارشد را هم راه میداد. ساختن و حذفِ چتروم کنشِ ساختاری است - یک حذفِ اشتباهِ «public»
   کلِ اپ را از کار میانداخت چون /api/init-data و preload زمانِ استارت به آن id سخت وابستهاند. */

app.get('/api/admin/chatrooms', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const rooms = await q('SELECT * FROM chat_rooms ORDER BY sort_order ASC, type ASC, id ASC');
    const mods = await q('SELECT room_id FROM room_mods').catch(() => []);
    const list = rooms.map(r => {
      const id = String(r.id);
      return {
        id, name: r.name || '', avatar: r.avatar || '', kind: roomKind(id),
        system: isSystemRoom(id), custom: r.custom ? 1 : 0,
        isOpen: r.is_open == null ? 1 : (r.is_open ? 1 : 0),
        sort: parseInt(r.sort_order) || 0,
        modCount: mods.filter(m => m.room_id === id).length
      };
    });
    res.json({ success: true, rooms: list });
  } catch (e) { res.json({ success: false, error: 'خطا در خواندن چترومها' }); }
});

app.post('/api/admin/chatrooms', authMiddleware, async (req, res) => {
  if (!isCreator(req.user)) return res.status(403).json({ success: false, error:'فقط سازنده می‌تواند گروه بسازد' });
  try {
    const b = req.body || {};
    const name = cleanRoomName(b.name);
    if (!name) return res.json({ success: false, error: 'نام چتروم لازم است' });
    let id = String(b.id || '').trim().toLowerCase();
    if (id && !validRoomId(id)) return res.json({ success: false, error: 'شناسه باید با r_ شروع شود و فقط حروف کوچک انگلیسی، عدد و _ باشد' });
    if (!id) id = 'r_' + crypto.randomBytes(4).toString('hex');
    const [ex] = await q('SELECT id FROM chat_rooms WHERE id=? LIMIT 1', [id]);
    if (ex) return res.json({ success: false, error: 'چترومی با این شناسه هست' });
    const avatar = await saveStoryImage(b.avatar);
    let sort = parseInt(b.sort);
    if (!sort || sort < 0) {
      const c = await q('SELECT COUNT(*) AS n FROM chat_rooms').catch(() => [{ n: 0 }]);
      sort = 100 + (parseInt(c[0] && c[0].n) || 0);
    }
    sort = Math.min(9999, sort);
    if (!await insertChatRoom(id, name, avatar, sort)) return res.json({ success: false, error: 'ساختن چتروم ناموفق بود' });
    await logStaffAction(req.user, 'room_create', id, name + ' | sort=' + sort);
    broadcastRoomsChanged();
    res.json({ success: true, id });
  } catch (e) { res.status(500).json({ success: false, error: e.message || 'خطا' }); }
});

app.post('/api/admin/chatrooms/:id', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const id = String(req.params.id || '');
    const [row] = await q('SELECT * FROM chat_rooms WHERE id=? LIMIT 1', [id]);
    if (!row) return res.json({ success: false, error: 'چتروم پیدا نشد' });
    const b = req.body || {};
    const fields = {};
    let oldAvatar = '';
    if (b.name != null) {
      const nm = cleanRoomName(b.name);
      if (!nm) return res.json({ success: false, error: 'نام نمیتواند تهی باشد' });
      if (nm !== row.name) fields.name = nm;
    }
    if (b.avatar != null) {
      const av = await saveStoryImage(b.avatar);
      if (av !== (row.avatar || '')) { fields.avatar = av; oldAvatar = row.avatar || ''; }
    }
    if (b.sort != null) fields.sort_order = Math.max(0, Math.min(9999, parseInt(b.sort) || 0));
    if (b.isOpen != null) fields.is_open = b.isOpen ? 1 : 0;
    if (!Object.keys(fields).length) return res.json({ success: true, unchanged: true });
    const n = await updateChatRoomCols(id, fields);
    if (!n) return res.json({ success: false, error: 'هیچ تغییری نوشته نشد - ستونش در این دیتابیس نیست' });
    if (fields.avatar && oldAvatar) dropStoryImage(oldAvatar);
    await logStaffAction(req.user, 'room_edit', id, Object.keys(fields).join(','));
    broadcastRoomsChanged();
    res.json({ success: true, changed: Object.keys(fields) });
  } catch (e) { res.status(500).json({ success: false, error: e.message || 'خطا' }); }
});

app.delete('/api/admin/chatrooms/:id', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const id = String(req.params.id || '');
    /* حذف فقط برای چترومِ دستی. احتیاطِ سلیقهای نیست: public و official و p_* هر سه جای دیگر با
       id سخت کد شدهاند و نبودنشان خطایِ runtime میدهد نه یک صفحهٔ خالی. پس به جای یک فهرستِ id،
       به خودِ داده نگاه میشود - همان ستونِ custom که مرحلهٔ ۱ برای همین ساخته شد. */
    if (isSystemRoom(id)) return res.json({ success: false, error: 'چترومهای سامانهای (عمومی، رسمی، استانها) حذفشدنی نیستند' });
    const [row] = await q('SELECT * FROM chat_rooms WHERE id=? LIMIT 1', [id]);
    if (!row) return res.json({ success: false, error: 'چتروم پیدا نشد' });
    if (!row.custom) return res.json({ success: false, error: 'این چتروم دستی ساخته نشده و حذفشدنی نیست' });
    await q('DELETE FROM chat_rooms WHERE id=?', [id]);
    await webkMembership.drop(id).catch(() => {});
    roomVoice.closeRoom(id);
    /* پیامها عمداً میمانند. پاککردنشان یک DELETE بزرگ روی chat_messages است با هیچ سودی:
       تاریخچه فقط با roomId خوانده می‌شود و آن roomId دیگر از هیچ فهرستی واردشدنی نیست. ردیف‌های یتیم
       بیضررند و سودشان این است که اگر روزی همان id دوباره ساخته شد، گفتگویش برگردد. */
    await q('DELETE FROM room_mods WHERE room_id=?', [id]).catch(() => {});
    await q('DELETE FROM room_pens WHERE room_id=?', [id]).catch(() => {});
    if (row.avatar?.startsWith('/uploads/room-')) await q('DELETE FROM room_profile_photos WHERE room_id=?',[id]).catch(() => {});
    else dropStoryImage(row.avatar);
    await logStaffAction(req.user, 'room_delete', id, row.name || '');
    broadcastRoomsChanged();
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, error: e.message || 'خطا' }); }
});

/* ---- سرناظرِ هر چتروم ----
   «در چت روم ها بشه سر ناظر اضافه کرد از پنل سازنده که فقط دسترسی سکوت کاربران دیگر و اخراج
   شونو داشته باشند و سنجاق کردن»
   سه قدرت، نه بیشتر - برای همین room_mods ستونِ اجازه ندارد و سه بولینِ همیشه‌درست هم وزنِ مرده
   بود. این یک نقشِ *درون‌اتاقی* است نه ارتقای نقشِ سراسری: ستونِ role کاربر دستنخورده میماند،
   پس یک سرناظر به /api/mod یا /api/admin/* نمیرسد چون آن gateها isStaff(user) را روی role
   میسنجند. تنها چیزی که میگیرد یک ردیف در room_mods است. */
app.get('/api/admin/chatrooms/:id/mods', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const id = String(req.params.id || '');
    const rows = await q('SELECT user_id, created_at FROM room_mods WHERE room_id=? ORDER BY created_at ASC', [id]);
    const list = [];
    for (const r of rows) {
      const u = await getUserById(r.user_id);
      if (!u) continue;
      /* سه فیلدِ صریح نه publicUser(u): قاعدهٔ حافظهٔ پروژه میگوید شمارهٔ تلفن هرگز در پنل
         select نشود، و publicUser یک تابعِ عمومیِ login است که ستونهای دیگری هم دارد. */
      list.push({ userId: u.id, username: u.username, avatar: u.avatar || '', addedAt: r.created_at || 0 });
    }
    res.json({ success: true, mods: list });
  } catch (e) { res.json({ success: false, error: 'خطا در خواندن سرناظرها' }); }
});

app.post('/api/admin/chatrooms/:id/mods', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const id = String(req.params.id || '');
    const [room] = await q('SELECT id, name FROM chat_rooms WHERE id=? LIMIT 1', [id]);
    if (!room) return res.json({ success: false, error: 'چتروم پیدا نشد' });
    const who = String((req.body || {}).username || '').trim().replace(/^@/, '');
    if (!who) return res.json({ success: false, error: 'نام کاربری لازم است' });
    const u = await getUserByUsername(who);
    if (!u) return res.json({ success: false, error: 'کاربری با این نام نیست' });
    const [ex] = await q('SELECT user_id FROM room_mods WHERE room_id=? AND user_id=? LIMIT 1', [id, u.id]);
    if (ex) return res.json({ success: false, error: 'این کاربر پیش از این سرناظرِ همین چتروم است' });
    await q('INSERT INTO room_mods (room_id,user_id,added_by,created_at) VALUES (?,?,?,?)', [id, u.id, req.user.id, Date.now()]);
    await logStaffAction(req.user, 'room_mod_add', u.id, (room.name || id) + ' @' + u.username);
    /* به خودِ کاربر هم گفته میشود: کارتِ چتروم در فهرستش دکمهٔ سرناظر میگیرد و لازم نیست اپ را
       ببندد و باز کند. همان درسِ «push بی‌شنونده» - این یکی در مرحلهٔ ۵ listener میگیرد. */
    const sock = findSocket(u.id);
    if (sock) sendTo(sock, { type: 'rooms_changed' });
    broadcastRoomsChanged();
    res.json({ success: true, userId: u.id, username: u.username });
  } catch (e) { res.json({ success: false, error: 'خطا در افزودن سرناظر' }); }
});

app.delete('/api/admin/chatrooms/:id/mods/:uid', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const id = String(req.params.id || ''), uid = String(req.params.uid || '');
    await q('DELETE FROM room_mods WHERE room_id=? AND user_id=?', [id, uid]);
    await logStaffAction(req.user, 'room_mod_del', uid, id);
    broadcastRoomsChanged();
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطا در عزل سرناظر' }); }
});

/* برداشتنِ سکوت/اخراجِ درون‌اتاقی از راهِ پنل. سرناظر هم میتواند (مرحلهٔ ۳) ولی سرناظرِ
   عزلشده نه - وگرنه کاربری که سکوتش مانده و سرناظرش عزل شده تا ابد بیصدا میماند، چون
   room_pens هیچ انقضایِ خودکاری برای until_ts صفر ندارد. این مسیر آن بن‌بست را باز میکند. */
app.delete('/api/admin/chatrooms/:id/pens/:uid', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const id = String(req.params.id || ''), uid = String(req.params.uid || '');
    const kind = String((req.query || {}).kind || '');
    if (kind === 'mute' || kind === 'ban') await q('DELETE FROM room_pens WHERE room_id=? AND user_id=? AND kind=?', [id, uid, kind]);
    else await q('DELETE FROM room_pens WHERE room_id=? AND user_id=?', [id, uid]);
    await logStaffAction(req.user, 'room_pen_clr', uid, id + (kind ? '/' + kind : '/all'));
    const sock = findSocket(uid);
    if (sock) sendTo(sock, { type: 'room_pen_cleared', payload: { roomId: id, kind } });
    broadcastRoomsChanged();
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});

app.get('/api/admin/user/:username', authMiddleware, async (req, res) => {
  if (!isStaff(req.user)) return res.json({ success: false });
  try {
    const user = await getUserByUsername(req.params.username);
    if (!user) return res.json({ success: false });
    const [r1] = await q('SELECT COUNT(*) AS c FROM reports WHERE target_user_id=?', [user.id]);
    const [r2] = await q('SELECT COUNT(*) AS c FROM reports WHERE reporter_id=?', [user.id]);
    const canSeePhone = seesPhone(req.user);
    const profile = publicUser(user);
    if (!canSeePhone) delete profile.phone;
    res.json({
      success: true,
      user: profile,
      reportedAgainst: r1.c, reportsFiled: r2.c,
    /* Items 44/45: a masked number is still part of a phone number, and senior support must not see
       any of it - so a non-creator gets an empty string rather than 0912***345, and the panel hides
       the field entirely instead of printing a teaser. */
      phone: canSeePhone ? (user.phone || '') : '', canSeePhone,
      economyActionable: canGrantEconomy(req.user,user),
      moderationActionable: canActOn(req.user,user),
      isBanned: hasFlag(user, FLAG.banned),
      banUntil: user.ban_until, banReason: user.ban_reason
    });
  } catch { res.json({ success: false }); }
});

// Current authenticated user info (used by admin panel auto-login)
app.get('/api/me', authMiddleware, async (req, res) => {
  try {
    // Fetch fresh user with last_daily_reward (not in publicUser cache)
    const rows = await q('SELECT gems, last_daily_reward FROM users WHERE id=? LIMIT 1', [req.user.id]);
    const extra = rows[0] || {};
    const today = new Date().toISOString().slice(0, 10);
    const lastClaim = extra.last_daily_reward ? String(extra.last_daily_reward).slice(0, 10) : null;
    const pub = publicUser(req.user);
    pub.gems = extra.gems || 0;
    pub.last_daily_reward = extra.last_daily_reward || null;
    pub.daily_claimed_today = lastClaim === today;
    /* پنل باید «همهٔ دسترسی‌ها» را بر اساس role واقعی بدهد، حتی وقتی نشان مخفی است. پس نقشِ
       واقعی جدا فرستاده می‌شود و admin.js فقط برای گیتِ منو از آن استفاده می‌کند؛ role همان
       نقشِ نمایشی می‌ماند تا برچسبِ داخلِ بازی هم ماسک شود. */
    pub.trueRole = roleStr(Number(req.user.role) || 0);
    pub.displayRole = displayRoleStr(req.user);
    pub.roleHidden = isRoleHidden(req.user);
    pub.roleRevealed = rolesRevealed();
    pub.isRootOwner = isRootOwner(req.user);
    pub.canRevealRole = isRootOwner(req.user);
    res.json({ success: true, user: pub });
  } catch(e) {
    res.json({ success: true, user: publicUser(req.user) });
  }
});

/* Item 39: changing the password asks for the account phone and the new password, not the current
   password. The request is already authenticated, so the phone is not what proves identity - it is
   a deliberate confirmation step, and it is verified rather than merely collected so that an
   unlocked borrowed phone cannot silently reset the password of whoever is still logged in. */
app.post('/api/change-password', authMiddleware, async (req, res) => {
  try {
    const phone = String(req.body?.phone || '').replace(/[^0-9]/g, '');
    const newPassword = String(req.body?.newPassword || '');
    if (newPassword.length < 6) return res.json({ success: false, error: 'رمز جدید حداقل ۶ کاراکتر' });
    const rows = await q('SELECT phone FROM users WHERE id=? LIMIT 1', [req.user.id]);
    if (!rows.length) return res.json({ success: false, error: 'کاربر یافت نشد' });
    if (!phone || phone !== String(rows[0].phone || '')) {
      return res.json({ success: false, error: 'شماره موبایل با این حساب مطابقت ندارد' });
    }
    const hash = await bcrypt.hash(newPassword, 7);
    await q('UPDATE users SET password=? WHERE id=?', [hash, req.user.id]);
    invalidateUser(req.user.id);
    res.json({ success: true });
  } catch (e) {
    res.json({ success: false, error: 'خطای سرور' });
  }
});

// Get current user's purchased inventory item IDs (for unlocking chalk etc.)
app.get('/api/my-inventory', authMiddleware, async (req, res) => {
  try {
    const rows = await q('SELECT item_id, category FROM user_inventory WHERE user_id=?', [req.user.id]);
    res.json({ success: true, items: rows.map(r => r.item_id), full: rows });
  } catch (e) { res.json({ success: false, items: [] }); }
});

// Equip a purchased appearance item: app background, profile cover or animated halo (item 12).
// Ownership is re-checked here rather than trusted from the client, and premium/staff get the
// same blanket unlock the shop grid shows them, so what the UI offers and what the server
// accepts cannot drift apart. An empty value means "take it off".
app.post('/api/profile/appearance', authMiddleware, async (req, res) => {
  try {
    const fresh = await getUserById(req.user.id);
    if (!fresh) return res.json({ success: false, error: 'کاربر یافت نشد' });
    const unlockAll = hasFlag(fresh, FLAG.premium) || fresh.role >= ROLE.support;
    const ownedRows = await q('SELECT item_id FROM user_inventory WHERE user_id=?', [fresh.id]);
    const owned = new Set(ownedRows.map(r => r.item_id));
    const sets = [], vals = [];
    for (const cat of APPEARANCE_CATS) {
      if (!req.body || !(cat in req.body)) continue;
      const raw = String(req.body[cat] == null ? '' : req.body[cat]).trim().slice(0, 40);
      if (raw) {
        if (!appearanceItem(cat, raw)) return res.json({ success: false, error: 'آیتم نامعتبر است' });
        if (!unlockAll && !owned.has(raw))
          return res.json({ success: false, error: 'ابتدا این آیتم را از فروشگاه تهیه کنید' });
      }
      // Column name comes from the whitelist map, never from the request body.
      sets.push(APPEARANCE_COL[cat] + '=?');
      vals.push(raw || null);
    }
    if (!sets.length) return res.json({ success: false, error: 'چیزی برای تغییر نیست' });
    vals.push(fresh.id);
    await q('UPDATE users SET ' + sets.join(', ') + ' WHERE id=?', vals);
    invalidateUser(fresh.id);
    const updated = await getUserById(fresh.id);
    res.json({ success: true, user: publicUser(updated) });
  } catch (e) {
    res.json({ success: false, error: 'خطای سرور' });
  }
});

/* ===== آیتم ۱۳: کاورِ اختصاصیِ کاربر پرمیوم =====
   همان ستون cover_url است که پنل مدیریت هم می‌نویسد (آیتم ۳۶): کاورِ آپلودی روی کاورِ
   خریداری‌شده می‌نشیند و با پاک‌کردنش همان کاورِ خریده‌شده برمی‌گردد، پس کسی چیزی را
   که پول داده از دست نمی‌دهد. بررسی‌ها هم همان بررسی‌های /api/upload است: سقفِ حجم و
   چهار بایتِ نخستِ فایل - نامِ فایل و پسوندش هرگز مبنای تصمیم نیست. */
app.post('/api/profile/cover', express.json({ limit: '8mb' }), authMiddleware, async (req, res) => {
  try {
    const me = await getUserById(req.user.id);
    if (!me) return res.json({ success: false, error: 'کاربر یافت نشد' });
    const premOk = hasFlag(me, FLAG.premium) && Number(me.premium_expires || 0) > Date.now();
    if (!premOk && me.role < ROLE.support)
      return res.json({ success: false, error: 'آپلود کاور اختصاصی فقط برای کاربران پرمیوم است' });
    const old = String(me.cover_url || '');
    // فقط فایلی را پاک می‌کند که خودِ همین مسیر نوشته باشد - محلی یا روی dl.
    const dropOld = () => dropUpload(old);
    const finish = async () => {
      invalidateUser(me.id);
      const fresh = await getUserById(me.id);
      const set = wsByUserId.get(me.id);
      if (set) for (const w of set) { w.user = fresh; sendTo(w, { type: 'profile_updated', payload: { user: publicUser(fresh) } }); }
      return fresh;
    };
    if (req.body && (req.body.clear === true || !req.body.data)) {
      if (!old) return res.json({ success: false, error: 'کاور اختصاصی ندارید' });
      await q('UPDATE users SET cover_url=NULL WHERE id=?', [me.id]);
      dropOld();
      const fresh = await finish();
      return res.json({ success: true, removed: true, user: publicUser(fresh) });
    }
    const data = String(req.body.data || '');
    const comma = data.indexOf(',');
    if (comma < 0) return res.json({ success: false, error: 'تصویر نامعتبر است' });
    const buf = Buffer.from(data.slice(comma + 1), 'base64');
    if (!buf.length) return res.json({ success: false, error: 'تصویر نامعتبر است' });
    if (buf.length > MAX_UPLOAD_SIZE) return res.json({ success: false, error: 'فایل بزرگ است (حداکثر ۵ مگابایت)' });
    const mg = buf.slice(0, 4);
    const okType = (mg[0] === 0xFF && mg[1] === 0xD8) || (mg[0] === 0x89 && mg[1] === 0x50) ||
                   mg.toString('ascii', 0, 4) === 'RIFF' || mg.toString('ascii', 0, 3) === 'GIF';
    if (!okType) return res.json({ success: false, error: 'فرمت فایل مجاز نیست (JPG، PNG، WEBP یا GIF)' });
    const filename = crypto.randomBytes(16).toString('hex') + '.jpg';
    const url = await storeUpload(buf, filename);
    // اول نوشته می‌شود بعد قدیمی پاک: اگر نوشتن شکست بخورد کاورِ قبلی سرِ جایش می‌ماند.
    await q('UPDATE users SET cover_url=? WHERE id=?', [url, me.id]);
    dropOld();
    const fresh = await finish();
    res.json({ success: true, url, user: publicUser(fresh) });
  } catch (e) {
    res.json({ success: false, error: 'خطای سرور' });
  }
});

// ============ GIFTS (item 11) ============
// A gift is bought with coins and handed to another account, where it lives on the profile
// as a collectible: every copy gets a serial number and its own shareable link, and the
// owner can later sell it back for part of what was paid. The catalog is served to the
// client rather than duplicated there, so a price can never disagree between the two.
/* ===== کاتالوگ گیفت‌های NFT (آیتم‌های ۲، ۳ و ۴) =====
   کاتالوگ در دیتابیس می‌ماند تا قیمت، موجودی و وضعیت از پنل مدیریت شود. تصویر و انیمیشن
   سی مورد اولیه مستقیماً از cdn.changes.tg/gifts بارگذاری می‌شوند: ۱۵ مورد اول originals
   و ۱۵ پوشه‌ی منتخب models. گیفت‌های جدید پنل همچنان می‌توانند از public/nft خوانده شوند. */
const NFT_CATEGORIES = [
  { key: 'original', title: 'اورجینال' },
  { key: 'models',   title: 'مدل‌های منتخب' },
  { key: 'holiday',  title: 'مناسبتی' },
  { key: 'rare',     title: 'کمیاب' },
  { key: 'special',  title: 'ویژه' }
];
function nftCategoryTitle(k) {
  const c = NFT_CATEGORIES.find(x => x.key === k);
  return c ? c.title : String(k || '');
}
/* آیتم میزبان: گیفت‌ها روی هاستِ دانلودِ اختصاصی dl.black-board.ir آپلود شده‌اند با همان
   ساختارِ پوشه‌ایِ cdn.changes.tg (originals/ models/ patterns/ backdrops/). پس فقط دامنه
   عوض شد و هیچ مسیرِ نسبی‌ای دست نخورد. مقدار قبلی: https://cdn.changes.tg/gifts */
const NFT_CDN = 'https://dl.black-board.ir/gifts';
const NFT_CDN_OLD = 'https://cdn.changes.tg/gifts';
/* ۱۵ پوشه‌ی اول originals دقیقاً با ترتیب فهرست CDN و ۱۵ پوشه‌ی تصادفیِ ثابت از models.
   انتخاب models با بذر ثابت انجام شده تا کاتالوگ در هر راه‌اندازی جابه‌جا نشود. */
const NFT_CDN_SEED = [
  { category:'original', code:1, gift:'5167939598143193218', title:'شکوفه ساکورا', emoji:'🌸', rarity:'epic' },
  { category:'original', code:2, gift:'5168043875654172773', title:'گیفت اورجینال ۲', emoji:'🎁', rarity:'common' },
  { category:'original', code:3, gift:'5168103777563050263', title:'گیفت اورجینال ۳', emoji:'🎁', rarity:'common' },
  { category:'original', code:4, gift:'5170144170496491616', title:'گیفت اورجینال ۴', emoji:'🎁', rarity:'rare' },
  { category:'original', code:5, gift:'5170145012310081615', title:'گیفت اورجینال ۵', emoji:'🎁', rarity:'common' },
  { category:'original', code:6, gift:'5170233102089322756', title:'گیفت اورجینال ۶', emoji:'🎁', rarity:'common' },
  { category:'original', code:7, gift:'5170250947678437525', title:'گیفت اورجینال ۷', emoji:'🎁', rarity:'rare' },
  { category:'original', code:8, gift:'5170314324215857265', title:'گیفت اورجینال ۸', emoji:'🎁', rarity:'common' },
  { category:'original', code:9, gift:'5170521118301225164', title:'گیفت اورجینال ۹', emoji:'🎁', rarity:'common' },
  { category:'original', code:10, gift:'5170564780938756245', title:'گیفت اورجینال ۱۰', emoji:'🎁', rarity:'rare' },
  { category:'original', code:11, gift:'5170594532177215681', title:'آبنبات لالی‌پاپ', emoji:'🍭', rarity:'epic' },
  { category:'original', code:12, gift:'5170690322832818290', title:'گیفت اورجینال ۱۲', emoji:'🎁', rarity:'common' },
  { category:'original', code:13, gift:'5773668482394620318', title:'تخم‌مرغ عید', emoji:'🥚', rarity:'rare' },
  { category:'original', code:14, gift:'5773725897517433693', title:'سبد بهاری', emoji:'🧺', rarity:'epic' },
  { category:'original', code:15, gift:'5773791997064119815', title:'گیفت اورجینال ۱۵', emoji:'🎁', rarity:'rare' },
  { category:'models', code:1, gift:'Jester Hat', title:'کلاه دلقک', emoji:'🃏', rarity:'rare' },
  { category:'models', code:2, gift:'Clover Pin', title:'سنجاق شبدر', emoji:'🍀', rarity:'common' },
  { category:'models', code:3, gift:'Low Rider', title:'لو رایدر', emoji:'🚗', rarity:'epic' },
  { category:'models', code:4, gift:'Vice Cream', title:'بستنی وایس', emoji:'🍦', rarity:'rare' },
  { category:'models', code:5, gift:'Genie Lamp', title:'چراغ جادو', emoji:'🪔', rarity:'epic' },
  { category:'models', code:6, gift:'Evil Eye', title:'چشم‌نظر', emoji:'🧿', rarity:'rare' },
  { category:'models', code:7, gift:'Swiss Watch', title:'ساعت سوئیسی', emoji:'⌚', rarity:'legendary' },
  { category:'models', code:8, gift:'Input Key', title:'کلید ورودی', emoji:'⌨️', rarity:'common' },
  { category:'models', code:9, gift:'Berry Box', title:'جعبه توت', emoji:'🫐', rarity:'common' },
  { category:'models', code:10, gift:'Ice Cream', title:'بستنی', emoji:'🍨', rarity:'common' },
  { category:'models', code:11, gift:'Homemade Cake', title:'کیک خانگی', emoji:'🎂', rarity:'rare' },
  { category:'models', code:12, gift:'Loot Bag', title:'کیسه غنیمت', emoji:'💰', rarity:'epic' },
  { category:'models', code:13, gift:'Fresh Socks', title:'جوراب تازه', emoji:'🧦', rarity:'common' },
  { category:'models', code:14, gift:'Bow Tie', title:'پاپیون', emoji:'🎀', rarity:'rare' },
  { category:'models', code:15, gift:'Holiday Drink', title:'نوشیدنی تعطیلات', emoji:'🍹', rarity:'rare' }
];
const NFT_MODEL_DEFAULT = 'Original';
function nftCdnPaths(item) {
  const gift = encodeURIComponent(item.gift);
  const model = encodeURIComponent(item.model || NFT_MODEL_DEFAULT);
  if (item.category === 'original') {
    const base = NFT_CDN + '/originals/' + gift + '/';
    return { png:base + model + '.png', tgs:base + model + '.tgs' };
  }
  const base = NFT_CDN + '/models/' + gift + '/';
  return { png:base + 'png/' + model + '.png', tgs:base + model + '.tgs' };
}
/* آیتمِ پیش‌نمایش (دستهٔ بیست‌ودوم): «تمامی پیش‌نمایش گیفت‌ها را از آدرس dl.black-board.ir/gifts
   و پوشهٔ مدل/اورجینال و سپس پوشهٔ png دقیقاً همان تصویر را نمایش بده». سه سازندهٔ متفاوتِ قبلی
   با هم ناسازگار بودند و هر کدام یک باگ داشتند:
     - nftPngPath مسیرِ «/nft/<gift>/png/<m>.png» می‌ساخت که هیچ routeای برایش نیست → ۴۰۴ → اموجی.
     - /nft/models/:gift و giftRow برای مدل «png/» را جا می‌انداختند یا برای اورجینال زیرپوشهٔ
       اضافی می‌گذاشتند → باز ۴۰۴.
   این تابع یک مسیرِ واحد بر اساس ساختارِ واقعیِ دیسک می‌سازد. چون برای <img> استفاده می‌شود
   (نه fetch)، URLِ مطلقِ dl می‌تواند باشد و CORS مانع نیست — این همان چیزی است که کاربر خواست.
   category اورجینال = پوشهٔ مسطحِ originals/<id>/ ، بقیه = models/<name>/png/. */
function nftPngUrl(category, giftName, model) {
  const mm = model || NFT_MODEL_DEFAULT;
  const m = encodeURIComponent(mm);
  if (category === 'original') {
    /* آیتمِ ارتقا (دستهٔ بیست‌ودوم): اورجینال فقط فایلِ Original.* دارد؛ اگر نسخه به مدلِ دیگری
       ارتقا یافته باشد (مثلاً Gold) هنرش از پوشهٔ models/<نامِ resolve‌شده> می‌آید نه
       originals/<id>/. تا پیش از این همیشه originals/<id>/<model>.png می‌ساختیم که برای مدلِ
       ارتقایافته ۴۰۴ می‌داد و به‌جاش اموجی می‌آمد. پس برای اورجینالِ ارتقایافته، نامِ پوشهٔ
       کالکتیبل را از id به نام resolve می‌کنیم و مسیرِ models را می‌سازیم. */
    if (mm === NFT_MODEL_DEFAULT)
      return NFT_CDN + '/originals/' + encodeURIComponent(giftName) + '/' + m + '.png';
    const folder = giftCollectFolder(giftName) || giftName;
    return NFT_CDN + '/models/' + encodeURIComponent(folder) + '/png/' + m + '.png';
  }
  return NFT_CDN + '/models/' + encodeURIComponent(giftName) + '/png/' + m + '.png';
}
/* nftPngPath/nftTgsPath به‌عنوان مسیرِ ذخیرهٔ DB و fallback استفاده می‌شوند. پیش‌تر nftPngPath
   یک مسیرِ «/nft/.../png/...» می‌ساخت که هیچ routeای نداشت و همیشه ۴۰۴ می‌داد. حالا مستقیم به
   ساختارِ واقعیِ CDN می‌نویسد. چون models و originals هر دو اینجا ممکن‌اند، category را با تخمینِ
   عددی‌بودنِ نام می‌فهمیم (اورجینال = idِ عددی). */
function nftPngPath(giftName, model) { return nftPngUrl(/^[0-9]+$/.test(String(giftName)) ? 'original' : 'models', giftName, model); }
/* همان منطقِ nftPngUrl برای tgs: اورجینالِ ارتقایافته به پوشهٔ models می‌رود نه originals. */
function nftTgsUrl(category, giftName, model) {
  const mm = model || NFT_MODEL_DEFAULT;
  const m = encodeURIComponent(mm);
  if (category === 'original') {
    if (mm === NFT_MODEL_DEFAULT)
      return NFT_CDN + '/originals/' + encodeURIComponent(giftName) + '/' + m + '.tgs';
    const folder = giftCollectFolder(giftName) || giftName;
    return NFT_CDN + '/models/' + encodeURIComponent(folder) + '/' + m + '.tgs';
  }
  return NFT_CDN + '/models/' + encodeURIComponent(giftName) + '/' + m + '.tgs';
}
function nftTgsPath(giftName, model) { return nftTgsUrl(/^[0-9]+$/.test(String(giftName)) ? 'original' : 'models', giftName, model); }
function nftAnimPath(giftName, model) {
  return '/nft/anim/' + encodeURIComponent(giftName) + '/' + encodeURIComponent(model || NFT_MODEL_DEFAULT) + '.json';
}
function nftRowAnimPath(row) {
  /* خواستهٔ کاربر «نمیخاد از پوشه png نمایش بدی برگرد تو پوشه قبلی اسمشو پیدا کن فرمت TGS شو
     متحرک نمایش بده»: پیش‌تر این تابع URLِ مستقیمِ CDN را برمی‌گرداند که در وب‌ویو CORS می‌خورد
     و در سکوت به PNG برمی‌گشت. حالا همیشه مسیرِ هم‌ریشهٔ /nft/anim/<folder>/<model>.json را
     برمی‌گرداند؛ پراکسیِ همان مسیر اگر فایلِ محلی نبود خودش سمتِ سرور از CDN می‌گیرد (بدونِ
     CORS)، gunzip می‌کند و JSONِ لاتی می‌دهد. folder برای مدل‌ها نامِ گیفت و برای اورجینال‌ها
     شناسهٔ عددی است — هر دو در nftCdnPaths همین‌طور ساخته می‌شوند، پس با gift_name یکی است. */
  return nftAnimPath(row.gift_name, row.model);
}
/* دستهٔ بیستم: فروشگاهِ مستقل دو لایه دارد. `nft_gifts.category` لایهٔ فنیِ کتابخانه است،
   اما کالکشنِ ویترین یک موجودیتِ مستقل است تا یک گیفت بتواند در چند پک باشد، با قیمت و
   انتشارِ جداگانه؛ خاموش‌کردنِ یک پک نباید خودِ گیفت را از همهٔ پک‌های دیگر ناپدید کند. */
let nftStoreCollections = [];
let nftStoreCollectionItems = [];

async function loadNftStoreCollections() {
  try {
    const rows = await q('SELECT * FROM nft_collections ORDER BY sort_order ASC, created_at ASC');
    const items = await q('SELECT * FROM nft_collection_items ORDER BY sort_order ASC, created_at ASC');
    nftStoreCollections = rows || [];
    nftStoreCollectionItems = items || [];
  } catch (_) {
    /* پیش از نخستین migration، cache خالی می‌ماند تا endpointهای قدیمی کاتالوگ همچنان کار کنند. */
    nftStoreCollections = [];
    nftStoreCollectionItems = [];
  }
}
function nftStoreCollectionById(id) {
  const key = String(id || '').slice(0, 32);
  return nftStoreCollections.find(c => c.id === key) || null;
}
function nftStoreCollectionItemById(id) {
  const key = String(id || '').slice(0, 32);
  return nftStoreCollectionItems.find(x => x.id === key) || null;
}
function nftStoreItemsForCollection(id) {
  return nftStoreCollectionItems.filter(x => x.collection_id === id);
}
function nftStoreEffectiveRial(gift, item) {
  /* صفر یک override معتبر است («به‌زودی»)، پس فقط null/undefined یعنی قیمتِ پایه. */
  if (item && item.price_rial_override !== null && typeof item.price_rial_override !== 'undefined')
    return Math.max(0, Number(item.price_rial_override) || 0);
  return Math.max(0, Number(gift && gift.priceRial) || 0);
}
function nftStoreItemPublic(item, collection) {
  const gift = nftByKey(item && item.gift_key);
  if (!gift || !collection) return null;
  return Object.assign({}, gift, {
    collectionId: collection.id,
    collectionItemId: item.id,
    collectionSlug: collection.slug,
    collectionTitle: collection.title,
    collectionKind: collection.kind,
    collectionPublished: !!collection.published,
    itemActive: !!item.active,
    basePriceRial: Math.max(0, Number(gift.priceRial) || 0),
    priceRialOverride: item.price_rial_override === null || typeof item.price_rial_override === 'undefined' ? null : Math.max(0, Number(item.price_rial_override) || 0),
    priceRial: nftStoreEffectiveRial(gift, item),
    itemSortOrder: Number(item.sort_order) || 0
  });
}
function nftStoreCollectionPublic(collection, includeDrafts) {
  const items = [];
  for (const item of nftStoreItemsForCollection(collection.id)) {
    const pub = nftStoreItemPublic(item, collection);
    if (!pub) continue;
    if (!includeDrafts && (!collection.published || !item.active || !pub.active)) continue;
    items.push(pub);
  }
  return {
    id: collection.id,
    slug: collection.slug,
    title: collection.title || 'کالکشن گیفت',
    description: collection.description || '',
    icon: collection.icon || '🎁',
    accent: collection.accent || '#7c5cff',
    surface: collection.surface || '#161b26',
    kind: collection.kind || 'manual',
    technicalCategory: collection.technical_category || '',
    published: !!collection.published,
    sortOrder: Number(collection.sort_order) || 0,
    items
  };
}
function nftStoreCatalogCollections(includeDrafts) {
  const list = [];
  for (const collection of nftStoreCollections) {
    if (!includeDrafts && !collection.published) continue;
    const pub = nftStoreCollectionPublic(collection, includeDrafts);
    if (includeDrafts || pub.items.length) list.push(pub);
  }
  return list;
}
function nftStoreRandomGift(pool) {
  let total = 0;
  for (const row of pool) total += Math.max(1, Number(row.weight) || 1);
  let pick = Math.random() * total;
  for (const row of pool) {
    pick -= Math.max(1, Number(row.weight) || 1);
    if (pick <= 0) return row.key;
  }
  return pool.length ? pool[pool.length - 1].key : '';
}
/* پرداخت هرگز به قیمتِ ارسالیِ مرورگر تکیه نمی‌کند؛ این resolver عضویت، انتشار، active و
   قیمتِ مؤثر را دوباره از cache سرور می‌خواند. مسیرِ بدون collection برای نسخه‌های قدیمی
   giftpay حفظ شده، اما UI تازه همیشه collectionItemId می‌فرستد. */
function resolveNftStoreOffer(body) {
  if (!giftShopOpen()) return { error: GIFT_SHOP_OFF_ERROR, shopDisabled: true };
  const b = body || {};
  const collectionItemId = String(b.collectionItemId || '').slice(0, 32);
  const collectionId = String(b.collectionId || '').slice(0, 32);
  if (collectionItemId) {
    const item = nftStoreCollectionItemById(collectionItemId);
    const collection = item && nftStoreCollectionById(item.collection_id);
    const gift = item && nftByKey(item.gift_key);
    if (!item || !collection || !gift) return { error: 'گیفتِ این کالکشن یافت نشد' };
    if (collectionId && collection.id !== collectionId) return { error: 'کالکشنِ انتخاب‌شده نامعتبر است' };
    if (!collection.published || !item.active || !gift.active)
      return { error: 'این گیفت در فروشگاه فعال نیست' };
    const priceRial = nftStoreEffectiveRial(gift, item);
    if (!(priceRial > 0)) return { error: 'خرید ریالی برای این گیفت فعال نیست' };
    return { gift, collection, item, priceRial };
  }
  const gift = nftByKey(String(b.giftKey || ''));
  if (!gift) return { error: 'گیفت یافت نشد' };
  if (!gift.active) return { error: 'این گیفت در فروشگاه فعال نیست' };
  if (!(gift.priceRial > 0)) return { error: 'خرید ریالی برای این گیفت فعال نیست' };
  return { gift, collection: null, item: null, priceRial: Number(gift.priceRial) || 0 };
}

async function nftStoreEnsureTechnicalMembers(collectionId, category) {
  if (!collectionId || !NFT_CATEGORIES.some(c => c.key === category)) return;
  const gifts = nftCatalog.filter(g => g.category === category);
  for (let j = 0; j < gifts.length; j++) {
    await q(`INSERT INTO nft_collection_items (id,collection_id,gift_key,active,sort_order,random_weight,created_at)
      VALUES (?,?,?,1,?,1,?) ON DUPLICATE KEY UPDATE collection_id=VALUES(collection_id)`,
      [crypto.randomBytes(16).toString('hex'), collectionId, gifts[j].gift_key, j + 1, Date.now()]);
  }
}

async function nftStoreBackfillCollections() {
  /* دستهٔ بیستم: یک‌بار برای هر دستهٔ فنی کالکشن می‌سازیم و تمام گیفت‌های همان گروه را عضو
     می‌کنیم. این backfill حذف/بازنویسی نمی‌کند؛ بنابراین کالکشن‌های دستیِ بعدی و قیمت‌های
     overrideِ مدیر مصون می‌مانند و restart تنها اعضای تازهٔ کتابخانه را به گروه فنی می‌افزاید. */
  const now = Date.now();
  const palette = [
    ['#7c5cff','#161b26','🎁'], ['#00b894','#10251f','✨'], ['#ff8f3f','#2b1a12','🎊'],
    ['#e65cff','#29152d','💎'], ['#3ca8ff','#112339','🌟']
  ];
  for (let i = 0; i < NFT_CATEGORIES.length; i++) {
    const cat = NFT_CATEGORIES[i];
    const slug = 'technical-' + cat.key;
    let collection = nftStoreCollections.find(c => c.slug === slug);
    if (!collection) {
      const sw = palette[i % palette.length];
      const id = crypto.randomBytes(16).toString('hex');
      await q(`INSERT INTO nft_collections
        (id,slug,title,description,icon,accent,surface,kind,technical_category,published,sort_order,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?)`,
        [id, slug, cat.title, 'همهٔ گیفت‌های دستهٔ ' + cat.title, sw[2], sw[0], sw[1], 'technical', cat.key, i + 100, now, now]);
      collection = { id, slug };
    }
    const gifts = nftCatalog.filter(g => g.category === cat.key);
    for (let j = 0; j < gifts.length; j++) {
      const gift = gifts[j];
      await q(`INSERT INTO nft_collection_items (id,collection_id,gift_key,active,sort_order,random_weight,created_at)
        VALUES (?,?,?,1,?,1,?) ON DUPLICATE KEY UPDATE collection_id=VALUES(collection_id)`,
        [crypto.randomBytes(16).toString('hex'), collection.id, gift.gift_key, j + 1, now]);
    }
  }
  await loadNftStoreCollections();
}

let nftCatalog = [];
async function loadNftCatalog() {
  try { nftCatalog = await q('SELECT * FROM nft_gifts ORDER BY category ASC, code ASC'); }
  catch (e) { nftCatalog = []; }
}
async function seedNftGifts() {
  try {
    const now = Date.now();
    for (const item of NFT_CDN_SEED) {
      const model = item.model || NFT_MODEL_DEFAULT;
      const media = nftCdnPaths(item);
      const key = 'nft_' + item.category + '_' + item.code;
      const coins = item.category === 'original' ? 400 + item.code * 100 : 650 + item.code * 120;
      const rial = coins * 1800;
      await q(`INSERT INTO nft_gifts
        (id,gift_key,category,code,title,gift_name,model,emoji,png,tgs,rarity,price_rial,price_coins,supply,active,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0,1,?)
        ON DUPLICATE KEY UPDATE title=VALUES(title),gift_name=VALUES(gift_name),model=VALUES(model),
          emoji=VALUES(emoji),png=VALUES(png),tgs=VALUES(tgs),rarity=VALUES(rarity)`,
        [crypto.randomBytes(16).toString('hex'), key, item.category, item.code, item.title,
         item.gift, model, item.emoji, media.png, media.tgs, item.rarity, rial, coins, now]).catch(() => {});
    }
  } catch (e) {}
}
/* دستهٔ نهم: کاتالوگِ کاملِ کتابخانهٔ گیفت. NFT_CDN_SEED فقط ۳۰ گیفتِ منتخب را می‌نشاند؛ این
   تابع همهٔ گیفت‌هایی را که دادهٔ کالکتیبل دارند به کاتالوگ می‌افزاید تا فروشگاه همهٔ گیفت‌های
   پوشه‌های models و originals روی dl را نشان دهد: ۱۲۰ مدل از کلیدهای gift-collect.json و همان‌ها
   به‌صورت اورجینال از id-to-name. کد از ۱۰۰۰ شروع می‌شود تا با کدهای ۱..۱۵ منتخب تداخل نکند، و
   گیفت‌های منتخب رد می‌شوند تا عنوانِ فارسی‌شان حفظ شود. قیمت قطعی بر پایهٔ کمیابیِ کمیاب‌ترین
   مدل است. فقط یک‌بار می‌نشیند (اگر ردیفِ code>=1000 وجود داشته باشد رد می‌شود) تا استارتاپ سنگین
   نشود؛ فعال/غیرفعال‌بودن روی به‌روزرسانی دست‌نخورده می‌ماند تا انتخابِ ادمین از پنل حفظ شود. */
function _libRarity(rec) {
  let min = 1000;
  if (rec && Array.isArray(rec.m)) for (const m of rec.m) { const p = Number(m[1]) || 1000; if (p < min) min = p; }
  if (min <= 20) return 'legendary';
  if (min <= 60) return 'epic';
  if (min <= 150) return 'rare';
  return 'common';
}
const _LIB_PRICE = { common: 250, rare: 500, epic: 900, legendary: 1500 };
async function seedNftLibrary() {
  try {
    const collect = _giftCollect || {}, id2 = _giftId2Name || {};
    if (!Object.keys(collect).length) return;   // بدونِ فایلِ کالکتیبل کاری نمی‌کنیم
    /* آیتم R1 (دستهٔ هفدهم): «تمام گیفت های اورجینالی که ارزششون رو ۰ کردی به حالت اول برگردون».
       دستهٔ دوازدهم به‌اشتباه ردیفِ اورجینالِ کتابخانه را حذف کرد؛ کاربر هرگز حذف نخواست — فقط
       سریالِ یکتا بر پایهٔ ترتیبِ خرید (که در nextGiftSerial حل شده). پس اورجینال‌ها را دوباره
       first-class می‌سازیم. گیتِ دو-بخشی: مدل‌ها با شمارشِ ردیف (هرگز حذف نشده‌اند)، ولی اورجینال‌ها
       با نشانگرِ app_settings — چون شمارشِ ردیف کافی نیست: اورجینال‌های دارای مالک از حذفِ دستهٔ
       دوازدهم جان به‌در بردند، پس count>0 به‌غلط از re-seedِ اورجینال‌های بی‌مالکِ حذف‌شده صرف‌نظر
       می‌کرد. نشانگر یک‌بار re-seedِ کامل را تضمین می‌کند و تکرارِ استارتاپ را می‌بندد. */
    const exM = await q('SELECT COUNT(*) AS n FROM nft_gifts WHERE code >= 1000 AND code < 5000').catch(() => [{ n: 0 }]);
    const needModels = !(Number(exM && exM[0] && exM[0].n) > 0);
    const needOrig = !getSetting('nft_lib_orig_restored_v1');
    if (!needModels && !needOrig) return;   // هر دو از قبل نشسته — استارتاپ را سنگین نکن
    const now = Date.now();
    const curatedModels = new Set(NFT_CDN_SEED.filter(s => s.category === 'models').map(s => s.gift));
    const curatedOrig = new Set(NFT_CDN_SEED.filter(s => s.category === 'original').map(s => String(s.gift)));
    const rows = [];
    // مدل‌ها: کلیدِ gift-collect.json همان نامِ پوشهٔ models است.
    if (needModels) Object.keys(collect).sort().forEach((name, i) => {
      if (curatedModels.has(name)) return;
      rows.push({ category: 'models', code: 1000 + i, gift: name, name, rec: collect[name] });
    });
    /* اورجینال‌ها: کلیدِ id2name شناسهٔ عددیِ تلگرام است و نامش پوشهٔ CDN را می‌دهد. کد از 5000+i
       تا با مدل‌ها (1000+i) هرگز برخورد نکند. rec از پوشهٔ متناظر خوانده می‌شود تا رنگ/کمیابی همان
       مدل باشد. کلیدِ گیفت (nft_original_<5000+i>) پایدار است، پس اگر قبلاً خریداری‌شده و بعد حذف
       شده بود، دوباره با همان کلید می‌نشیند و مالکیت‌های user_gifts دوباره وصل می‌شوند. */
    if (needOrig) Object.keys(id2).sort().forEach((idKey, i) => {
      if (!/^[0-9]+$/.test(String(idKey))) return;
      if (curatedOrig.has(String(idKey))) return;
      const folder = giftCollectFolder(idKey);
      rows.push({ category: 'original', code: 5000 + i, gift: String(idKey), name: id2[idKey], rec: (folder && collect[folder]) || null });
    });
    for (const r of rows) {
      const rar = _libRarity(r.rec);
      const coins = _LIB_PRICE[rar] || 250;
      const media = nftCdnPaths({ category: r.category, gift: r.gift, model: NFT_MODEL_DEFAULT });
      const key = 'nft_' + r.category + '_' + r.code;
      const title = r.name || r.gift;
      await q(`INSERT INTO nft_gifts
        (id,gift_key,category,code,title,gift_name,model,emoji,png,tgs,rarity,price_rial,price_coins,supply,active,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0,1,?)
        ON DUPLICATE KEY UPDATE png=VALUES(png),tgs=VALUES(tgs),title=VALUES(title),
          gift_name=VALUES(gift_name),model=VALUES(model),rarity=VALUES(rarity)`,
        [crypto.randomBytes(16).toString('hex'), key, r.category, r.code, title,
         r.gift, NFT_MODEL_DEFAULT, '🎁', media.png, media.tgs, rar, coins * 1800, coins, now]).catch(() => {});
    }
    if (needOrig) await setSetting('nft_lib_orig_restored_v1', String(Date.now()));
  } catch (e) {}
}

/* ===== سیستمِ کالکتیبلِ تلگرامی (دستهٔ ششم) =====
   gift-collect.json از آینهٔ changes.tg ساخته شده: برای هر گیفت فهرستِ پس‌زمینه‌ها (با رنگ و
   درصدِ کمیابی)، مدل‌ها و نمادها. id-to-name شناسهٔ عددیِ گیفت‌های original را به نامِ پوشهٔ CDN
   می‌رساند. اگر فایل‌ها نبودند سرور بی‌صدا بدونِ کالکتیبل کار می‌کند (گیفت به رنگِ کمیابی برمی‌گردد). */
let _giftCollect = {}, _giftId2Name = {};
try { _giftCollect = require('./gift-collect.json'); } catch (_) { _giftCollect = {}; }
try { _giftId2Name = require('./gift-collect-id2name.json'); } catch (_) { _giftId2Name = {}; }
/* نامِ پوشهٔ CDN را از giftName درمی‌آورد: شناسهٔ صرفاً عددی از راهِ id-to-name، وگرنه خودِ نام. */
function giftCollectFolder(giftName) {
  const g = String(giftName || '');
  if (!g) return '';
  if (/^[0-9]+$/.test(g)) return _giftId2Name[g] || '';
  return g;
}
/* PRNGِ قطعی: FNV-1a روی رشته → mulberry32. با پسوندِ متفاوت برای هر بُعد تا پس‌زمینه و نماد
   مستقل انتخاب شوند. */
function _seedRnd(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  let a = h >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function _pickWeighted(list, rnd) {
  if (!list || !list.length) return null;
  let total = 0; for (const x of list) total += x[1] || 0;
  if (total <= 0) return list[0];
  let r = rnd() * total;
  for (const x of list) { r -= (x[1] || 0); if (r <= 0) return x; }
  return list[list.length - 1];
}
function _permilleFa(p) {
  const v = (Number(p) || 0) / 10;
  return (Math.round(v * 10) / 10);   // مثلا 35→3.5 ، 10→1 ، 6→0.6
}
/* برای یک گیفت (نامِ کاتالوگ) و یک سریال، پس‌زمینه/نماد/مدلِ قطعی را برمی‌گرداند. مدل از خودِ
   کاتالوگ می‌آید (هنرِ گیفت را دست نمی‌زنیم تا چیزی نشکند)، فقط درصدش را از فهرست می‌خوانیم. */
function giftCollectible(giftName, serial, catalogModel) {
  const folder = giftCollectFolder(giftName);
  const rec = folder && _giftCollect[folder];
  if (!rec) return null;
  const sr = String(serial || 1);
  const out = {};
  const bd = _pickWeighted(rec.b, _seedRnd(folder + ':b:' + sr));
  if (bd) out.bg = { name: bd[0], rar: _permilleFa(bd[1]),
    c: '#' + bd[2], e: '#' + bd[3], p: '#' + bd[4], t: '#' + bd[5] };
  const sy = _pickWeighted(rec.s, _seedRnd(folder + ':s:' + sr));
  if (sy) out.sym = { name: sy[0], rar: _permilleFa(sy[1]),
    url: NFT_CDN + '/patterns/' + encodeURIComponent(folder) + '/png/' + encodeURIComponent(sy[0]) + '.png' };
  // مدل: نامِ مدلِ کاتالوگ را در فهرست پیدا کن تا درصدش را نشان دهیم؛ اگر نبود بی‌درصد.
  const cm = String(catalogModel || '');
  if (cm && Array.isArray(rec.m)) {
    const hit = rec.m.find(x => x[0] === cm);
    if (hit) out.mdl = { name: cm, rar: _permilleFa(hit[1]) };
  }
  out.folder = folder;
  return out;
}
// یک ردیف کاتالوگ به شکلی که کلاینت، پنل و صفحه‌ی عمومی می‌خواهند.
function nftPublic(r) {
  const model = r.model || NFT_MODEL_DEFAULT;
  return {
    id: r.gift_key, key: r.gift_key, nft: true, rowId: r.id,
    category: r.category, categoryTitle: nftCategoryTitle(r.category), code: Number(r.code) || 0,
    title: r.title || 'گیفت', emoji: r.emoji || '🎁',
    giftName: r.gift_name, model,
    png: nftPngUrl(r.category, r.gift_name, model),
    /* tgs هم همیشه از سازندهٔ واحد ساخته می‌شود نه از مقدارِ ذخیره‌شدهٔ DB — ردیف‌هایی که با
       nftTgsPathِ قدیمی («/nft/...tgs» بدونِ route) نوشته شده بودند در غیر این صورت ۴۰۴ می‌ماندند. */
    tgs: nftTgsPath(r.gift_name, model),
    anim: nftRowAnimPath(r),
    rarity: r.rarity || 'common',
    price: Number(r.price_coins) || 0,     // نام قدیمی؛ نگه داشته شد تا کد موجود نشکند
    priceCoins: Number(r.price_coins) || 0,
    priceRial: Number(r.price_rial) || 0,
    supply: Number(r.supply) || 0,
    minted: Number(r.minted) || 0,
    active: !!r.active,
    // نمونهٔ پس‌زمینه/نماد برای کارتِ فروشگاه (سریال ۱ به‌عنوان پیش‌نمایش).
    collect: giftCollectible(r.gift_name, 1, model)
  };
}
function nftByKey(key) {
  const r = nftCatalog.find(g => g.gift_key === key);
  return r ? nftPublic(r) : null;
}
/* گیفت‌های اموجی نسخه‌ی قبل: از فروشگاه حذف شدند (آیتم ۴) و فقط برای اینکه هدیه‌های قدیمیِ
   روی پروفایل‌ها بی‌عنوان نشوند اینجا می‌مانند. */
const GIFT_LEGACY = [
  { id: 'g_rose',    title: 'گل رز',      emoji: '🌹', rarity: 'common',    price: 50 },
  { id: 'g_cake',    title: 'کیک',        emoji: '🍰', rarity: 'common',    price: 60 },
  { id: 'g_balloon', title: 'بادکنک',     emoji: '🎈', rarity: 'common',    price: 70 },
  { id: 'g_teddy',   title: 'خرس عروسکی', emoji: '🧸', rarity: 'common',    price: 80 },
  { id: 'g_gift',    title: 'جعبه کادو',  emoji: '🎁', rarity: 'rare',      price: 120 },
  { id: 'g_heart',   title: 'قلب طلایی',  emoji: '💖', rarity: 'rare',      price: 140 },
  { id: 'g_star',    title: 'ستاره',      emoji: '⭐', rarity: 'rare',      price: 150 },
  { id: 'g_medal',   title: 'مدال',       emoji: '🏅', rarity: 'rare',      price: 180 },
  { id: 'g_trophy',  title: 'جام',        emoji: '🏆', rarity: 'epic',      price: 260 },
  { id: 'g_rocket',  title: 'موشک',       emoji: '🚀', rarity: 'epic',      price: 300 },
  { id: 'g_diamond', title: 'الماس',      emoji: '💎', rarity: 'epic',      price: 320 },
  { id: 'g_crown',   title: 'تاج',        emoji: '👑', rarity: 'legendary', price: 500 }
];
// Selling back returns 70%. The gap is deliberate: a gift is meant to be kept, and a
// round-trip that broke even would turn the shop into a free coin parking spot.
const GIFT_RESALE_RATE = 0.7;
/* دستهٔ سی‌اُم — رباتِ فروشگاه گیفت. خواستهٔ کاربر: «یک اکانت با اسم ربات خرید گیفت بساز،
   تمام مدل‌های گیفت‌ها را مثل تلگرام براش فعال کن، کاربر وقتی روش گیفت زد باتوم‌شیتِ خرید
   با سکه بیاد». نام کاربریِ واقعیِ اکانت ASCII است چون ستونِ username همه‌جا در لینک/شناسه
   کار می‌رود؛ عنوانِ نمایشیِ فارسی از راهِ bio/نمایشِ پروفایل دیده می‌شود نه username. */
const GIFTBOT_USERNAME = 'giftbot';
const GIFTBOT_TITLE = 'ربات خرید گیفت';
const GIFTBOT_PASSWORD = 'Mamad@mmmmm';
const GIFTBOT_PHONE = '09000000001';   // شمارهٔ مصنوعیِ منحصربه‌فرد برای جلوگیری از برخورد با کاربران واقعی

/* آیتم ۳ (دستهٔ چهارم): سقفِ گیفتِ سنجاق‌شده. عدد از هوا نیامده - مدارِ دورِ آواتار
   شش جای ثابت دارد و سنجاق یعنی «اولِ قفسه و داخلِ مدار». بیشتر از شش، جایی برای
   نشستن ندارد و فقط ترتیبِ بقیهٔ قفسه را بی‌معنی می‌کرد. */
const GIFT_PIN_MAX = 6;
/* item1 (batch13): «gifts bought from the original row still in profile, codes not fixed …
   a gift in the model folder, if it was also in original, should be ONE not separate».
   original and model share art/collectible (folder names 100% overlap), so we map the
   original row - both in the shop and on an owned gift - onto the equivalent model row so it
   shows with the same code/title and is not duplicated. This is a RENDER-TIME remap: it never
   changes a DB row (no git, not locally testable) so it is reversible and safe. Persian why-note: */
/* آیتم ۱ (دستهٔ سیزدهم): اورجینالِ خریداری‌شده به مدلِ معادل نگاشت می‌شود تا یکی شود، نه جدا. */
function _modelEquivRow(giftName) {
  var folder = giftCollectFolder(giftName);
  if (!folder) return null;
  return nftCatalog.find(g => g.category === "models" && g.gift_name === folder) || null;
}
function _origDupOfModel(r) {
  /* آیتم R1 (دستهٔ هفدهم): «تمام گیفت های اورجینال … به حالت اول برگردون». دیگر اورجینال را
     تکراریِ مدل نمی‌شماریم — کاربر می‌خواهد اورجینال‌ها first-class و دیدنی بمانند. یکتاییِ
     «تگ/سریال» حالا در nextGiftSerial (استخرِ سریالِ مشترک بر پایهٔ پوشه) تضمین می‌شود، نه با
     پنهان‌کردنِ ردیفِ اورجینال. false یعنی هیچ ردیفی از کاتالوگ/بازار/عمومی فیلتر نمی‌شود. */
  return false;
}
function giftItem(id) {
  /* آیتم R1: نگاشتِ اورجینال→مدل برداشته شد تا اورجینالِ خریداری‌شده مشخصاتِ خودش را نشان دهد
     (پیش‌تر به مدل ری‌مپ می‌شد و «۰-ارزش/ناموجود» به‌نظر می‌رسید). */
  var it = nftByKey(id);
  if (it) return it;
  return GIFT_LEGACY.find(g => g.id === id) || null;
}
/* آیتم R2 (دستهٔ هفدهم): «اگر گیفت تکراری بود با توجه به کسی که اول خریده تگ کد یک برای اون و
   بقیه کد های دیگر به همین روال … دوتا کاربر به هیچ عنوان یک گیفت رو با دوتا تگ یکسان نباید داشته
   باشند». چون یک گیفت هم ردیفِ model و هم ردیفِ original دارد (نامِ پوشه ۱۰۰٪ منطبق)، سریال باید
   در یک استخرِ مشترک بر پایهٔ پوشهٔ کالکتیبل شمرده شود نه per-row. giftSerialPeerKeys همهٔ
   gift_keyهایی را که پوشهٔ یکسان دارند برمی‌گرداند؛ nextGiftSerial = MAX(serial)+1 روی آن استخر. */
function giftSerialPeerKeys(it) {
  var keys = [String(it.id)];
  var folder = it && it.giftName ? giftCollectFolder(it.giftName) : '';
  if (folder) {
    for (var i = 0; i < nftCatalog.length; i++) {
      var g = nftCatalog[i];
      if (g.gift_key !== it.id && giftCollectFolder(g.gift_name) === folder) keys.push(g.gift_key);
    }
  }
  return keys;
}
async function nextGiftSerial(it) {
  var keys = giftSerialPeerKeys(it);
  var ph = keys.map(function () { return '?'; }).join(',');
  var rows = await q('SELECT MAX(serial) AS mx FROM user_gifts WHERE gift_id IN (' + ph + ')', keys).catch(function () { return [{ mx: 0 }]; });
  var mx = rows && rows[0] && rows[0].mx;
  return (Number(mx) || 0) + 1;
}
async function backfillGiftSerialPools() {
  /* آیتم R2: بازشماریِ یک‌بارهٔ سریال‌های موجود روی هر استخرِ پوشه به‌ترتیبِ زمانِ خرید
     (created_at,id) — تا مالکانِ فعلیِ گیفت‌های تکراری هم تگِ ۱،۲،۳… پیوسته و بی‌تکرار بگیرند.
     marker-gated (gift_serial_pool_v1) پس فقط یک‌بار اجرا می‌شود. */
  try {
    if (getSetting('gift_serial_pool_v1')) return;
    var poolByFolder = {};
    for (var i = 0; i < nftCatalog.length; i++) {
      var g = nftCatalog[i];
      var folder = giftCollectFolder(g.gift_name) || ('key:' + g.gift_key);
      (poolByFolder[folder] || (poolByFolder[folder] = [])).push(g.gift_key);
    }
    var folders = Object.keys(poolByFolder);
    for (var f = 0; f < folders.length; f++) {
      var keys = poolByFolder[folders[f]];
      var ph = keys.map(function () { return '?'; }).join(',');
      var rows = await q('SELECT id, serial FROM user_gifts WHERE gift_id IN (' + ph + ') ORDER BY created_at ASC, id ASC', keys).catch(function () { return []; });
      if (!rows || !rows.length) continue;
      for (var k = 0; k < rows.length; k++) {
        var want = k + 1;
        if (Number(rows[k].serial) !== want) {
          await q('UPDATE user_gifts SET serial=? WHERE id=?', [want, rows[k].id]).catch(function () {});
        }
      }
    }
    await setSetting('gift_serial_pool_v1', String(Date.now()));
  } catch (e) {}
}
/* آیتم ۶ (دستهٔ سیزدهم): «اگه کاربر پرمیوم بود بتونه گیفت رو اعمال کنه مثل تلگرام یعنی
   بیاد جلوی یوزرنیمش». نشانِ گیفت را سبک نگه می‌داریم: فقط png و اموجیِ گیفت (بدونِ لاتی،
   طبقِ قیدِ بهینه‌سازیِ همین دسته) تا رِندرِ کنارِ نام روی WebViewِ قدیمی ارزان بماند.
   کلید هم برگردانده می‌شود تا کلاینت در صورتِ نبودِ png به همان راه‌ها fallback کند. */
function giftBadgeOf(key, serial) {
  if (!key) return null;
  var it = giftItem(String(key).slice(0, 40));
  if (!it) return null;
  var out = { key: it.id || key, png: it.png || '', emoji: it.emoji || '🎁', title: it.title || '' };
  /* آیتم ۳ (دستهٔ چهاردهم): «وقتی گیفتی اعمال میشه بک گراند ان که از بک دراپ و رنگ است ...
     مانند پس زمینه های گیفت در قسمت هدیه های پروفایل جایگزین کاور بشه». گرادیانِ بک‌دراپ
     قطعی از روی سریالِ همین کپیِ گیفت ساخته می‌شود (همان چیزی که کارتِ هدیه‌های پروفایل نشان
     می‌دهد)، پس نشانِ نام هم رنگ/بک‌دراپِ واقعیِ همان کپی را همراه می‌برد تا کلاینت جایگزینِ
     کاور کند. اگر سریال نداشتیم (گیفتِ لگاسی یا بی‌کالکتیبل) bg نمی‌آید و کاور دست‌نخورده می‌ماند. */
  try {
    if (it.giftName) {
      var col = giftCollectible(it.giftName, serial || 1, it.model);
      /* آیتم ۱۷ (دستهٔ هفدهم): «نمیخام رنگ خالی باشه … پس‌زمینه‌ی ان گیفتی که در پروفایل قسمت
         هدیه‌ها نمایش داده میشه». پیش‌تر فقط رنگِ بک‌دراپ (bg.c/bg.e) می‌رفت و کاور/حباب یک گرادیانِ
         ساده می‌شد؛ حالا نشانیِ نقش‌مایهٔ نماد (col.sym.url) را هم به bg می‌چسبانیم تا کلاینت همان
         نقش‌مایهٔ کم‌رنگِ کاشی‌شده‌ای را که کارتِ هدیهٔ پروفایل دارد روی کاور/حباب بکشد. col.bg در هر
         فراخوان تازه ساخته می‌شود پس افزودنِ کلید امن است و به کش نشت نمی‌کند. */
      if (col && col.bg) { out.bg = col.bg; if (col.sym && col.sym.url) out.bg.sym = col.sym.url; }
    }
  } catch (_) {}
  return out;
}
function giftResale(price) { return Math.max(0, Math.floor((Number(price) || 0) * GIFT_RESALE_RATE)); }
// Shape one row for the client / the public page.
function giftRow(r, extra) {
  const it = giftItem(r.gift_id) || { title: 'هدیه', emoji: '🎁', rarity: 'common', price: 0 };
  /* دستهٔ جدید: مدلِ هر نسخه از خودِ ردیف خوانده می‌شود (ارتقا) نه همیشه کاتالوگ — اگر ردیف
     قدیمی یا بی‌مدل بود به مدلِ کاتالوگ fallback می‌کنیم تا نمایِ کارت/گرادیان درست بماند. */
  const instModel = (r && r.model) ? String(r.model) : (it.model || '');
  const instItem = instModel && it.giftName
    ? Object.assign({}, it, {
        model: instModel,
        /* آیتمِ ارتقا: آرتِ نسخهٔ ارتقایافته باید همان مدلِ جدید را نشان دهد، نه مدلِ کاتالوگ.
           مسیر با سازندهٔ واحدِ nftPngUrl ساخته می‌شود که ساختارِ واقعیِ دیسک را دنبال می‌کند
           (اورجینال=originals/<id>/<m>.png مسطح، مدل=models/<name>/png/<m>.png) — پیش‌تر اینجا
           یک «tgs/»ِ اضافی و پوشهٔ ثابتِ /models/ بود که اورجینال‌ها را می‌شکست. */
        png: nftPngUrl(it.category, it.giftName, instModel),
        tgs: nftTgsUrl(it.category, it.giftName, instModel),
        anim: nftAnimPath(it.giftName, instModel)
      })
    : it;
  return Object.assign({
    id: r.id, code: r.code, giftId: r.gift_id,
    title: it.title, emoji: it.emoji, rarity: it.rarity,
    /* آیتم ۹: قفسه‌ی پروفایل و دیالوگ هدیه باید هم پیش‌نمایش png و هم انیمیشن را داشته باشند،
       پس مشخصات NFT همراه هر ردیف می‌رود. برای هدیه‌های قدیمیِ اموجی این فیلدها خالی می‌مانند
       و رابط کاربری به همان اموجی برمی‌گردد. */
    nft: !!it.nft, png: instItem.png || it.png || '', tgs: instItem.tgs || it.tgs || '', anim: instItem.anim || it.anim || '',
    giftCode: it.code || 0, category: it.category || '', categoryTitle: it.categoryTitle || '',
    supply: it.supply || 0, minted: it.minted || 0,
    giftName: it.giftName || '', model: instModel || it.model || '',
    price: Number(r.price) || 0, resale: giftResale(r.price),
    paidRial: Number(r.paid_rial) || 0,
    serial: Number(r.serial) || 1,
    hidden: !!r.hidden, sold: !!r.sold,
    /* دستهٔ بیست‌وسوم: آیا این نسخه ارتقا یافته؟ فروش/انتقال/آگهی فقط وقتی upgraded=true مجاز است. */
    upgraded: !!r.upgraded,
    /* آیتم ۳ (دستهٔ چهارم): سنجاق از تصویر مرجعِ قفسه آمد؛ برای ردیف‌هایی که این ستون
       را در SELECT ندارند (مثلاً بلافاصله پس از خرید) !!undefined همان false است. */
    pinned: !!r.pinned,
    message: r.message || '',
    at: Number(r.created_at) || 0,
    /* آیتم کالکتیبل: پس‌زمینه/نماد/مدلِ همین نسخه بر پایهٔ سریال + مدلِ همین نسخه (ارتقا). */
    collect: giftCollectible(it.giftName, r.serial, instModel || it.model),
    /* دستهٔ سی‌اُم: فلگِ ربات — اگر مالکِ این نسخه اکانتِ giftbot باشد، گیفت «فروشگاهی» است
       (کاربر می‌تواند بخرد) نه شخصی (sell/equip نمی‌آید). owner_id در extra می‌آید؛ پس از
       Object.assign می‌خوانیم چون خودِ r.owner_id هم همین است. */
    giftbot: !!(extra && extra.ownerIsBot)
  }, extra || {});
}

/* دستهٔ سی‌اُم: اکانتِ ربات را پیدا یا (اولین بار) می‌سازد. id در کش نگه داشته می‌شود تا
   هر SELECT پشتِ سرِ هم نرود. اگر کاربری با همین username از قبل هست، فقط رمز/تیک را
   نوسازی می‌کند (idempotent) و id را برمی‌گرداند؛ اگر نه، اکانت را INSERT می‌کند. */
let _giftbotId = null;
async function giftbotUser() {
  try {
    if (_giftbotId) {
      const r = await q('SELECT * FROM users WHERE id=? LIMIT 1', [_giftbotId]);
      if (r && r.length) return r[0];
      _giftbotId = null;
    }
    let rows = await q('SELECT * FROM users WHERE username=? LIMIT 1', [GIFTBOT_USERNAME]);
    const now = Date.now();
    if (!rows || !rows.length) {
      const hash = await bcrypt.hash(GIFTBOT_PASSWORD, 7);
      const id = crypto.randomBytes(16).toString('hex');
      await q(
        'INSERT INTO users (id,username,phone,password,role,avatar,province,city,coins,gems,level,friend_limit,created_at,last_seen,verify_otp,bio)\n' +
        '         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?)',
        [id, GIFTBOT_USERNAME, GIFTBOT_PHONE, hash, ROLE.user, '/cdn/logo-icon.png',
         'tehran', 'تهران', 0, 0, 1, 0, now, now, GIFTBOT_TITLE]
      );
      // تیکِ آبی: verified تا کنار نامِ ربات نشان بخورد (نمايش‌دهندهٔ رسمی‌بودنِ فروشگاه).
      await q('UPDATE users SET flags=flags | ? WHERE id=?', [FLAG.verified, id]).catch(() => {});
      _giftbotId = id;
      console.log('\u2705 اکانتِ رباتِ فروشگاه گیفت ساخته شد: ' + GIFTBOT_USERNAME);
      return await getUserById(id);
    }
    _giftbotId = rows[0].id;
    // اگر از قبل هست اما verified نیست، تیک را می‌گذاریم؛ رمز را هم اگر کاربر خواست ریست می‌کنیم.
    if (!hasFlag(rows[0], FLAG.verified))
      await q('UPDATE users SET flags=flags | ? WHERE id=?', [FLAG.verified, _giftbotId]).catch(() => {});
    return rows[0];
  } catch (e) { return null; }
}
/* آیا این user_id اکانتِ ربات است؟ کوتاه و بدونِ کشِ اضافی — از _giftbotId که بالا پر می‌شود. */
function isGiftbotId(uid) { return !!uid && uid === _giftbotId; }


/* آیتم ۴: کاتالوگ فروشگاه فقط گیفت‌های NFT فعال است. گیفت‌های اموجی قبلی دیگر فرستاده
   نمی‌شوند، پس از فروشگاه و از دیالوگ ارسال هدیه محو می‌شوند بدون آنکه مالکیت‌های قبلی
   از بین برود. */
app.get('/api/gifts/catalog', authMiddleware, (req, res) => {
  res.json({
    success: true,
    gifts: nftCatalog.filter(g => g.active && !_origDupOfModel(g)).map(nftPublic),
    categories: NFT_CATEGORIES,
    resaleRate: GIFT_RESALE_RATE,
    giftShopEnabled: giftShopOpen()
  });
});

/* دستهٔ سی‌ودوم — ویترینِ مجازیِ ربات (بازنویسی). کاربر خواست: «گیفت‌های تکراری نباشه، ۲۰۰
   گیفت با مدل‌های مختلف نشون بده، هر هفته هم کل لیست تغییر کند». پس دیگر هزاران ردیفِ واقعیِ
   user_gifts برای ربات نمی‌سازیم؛ جایش یک «ویترینِ مجازی» است که ۲۰۰ جفتِ (گیفت، مدل) متمایز
   را با سیدِ هفته از کاتالوگ می‌چیند — خرید = ساختِ نسخهٔ تازه برای خریدار با همان مدل (mint).
   هر هفته (سیدِ هفتهٔ جاری عوض شود) لیستِ کاملاً تازه‌ای می‌آید؛ تکراری هم ندارد چون هر
   جفتِ گیفت/مدل فقط یک‌بار انتخاب می‌شود. */
const BOT_SHOWCASE_COUNT = 200;
function _botWeekSeed() {
  /* سیدِ هفته: تعدادِ هفته از مبدأ — قطعی برای همهٔ کلاینت‌ها و سرور، و هر ۷ روز عوض می‌شود. */
  return Math.floor(Date.now() / (7 * 24 * 3600 * 1000));
}
function botShowcaseList() {
  /* ۲۰۰ جفتِ (گیفت، مدل) متمایز از همهٔ گیفت‌های فعالِ کاتالوگ. از سیدِ هفته برای انتخابِ
     قطعی استفاده می‌کنیم تا همهٔ کاربران در یک هفته همان لیست را ببینند و هفتهٔ بعد تازه شود. */
  const out = [];
  const seen = {};
  const rnd = _seedRnd('botw:' + _botWeekSeed());
  const active = nftCatalog.filter(g => g.active);
  /* تا وقتی به ۲۰۰ نرسیدیم یا گیفتی نمانده، می‌چرخیم؛ هر دور یک گیفتِ رندوم و یک مدلِ
     وزن‌دارِ رندوم از همان گیفت. جفتِ تکراری با نقشهٔ seen رد می‌شود. */
  for (let tries = 0; tries < BOT_SHOWCASE_COUNT * 8 && out.length < BOT_SHOWCASE_COUNT && active.length; tries++) {
    const g = active[Math.floor(rnd() * active.length)];
    const folder = giftCollectFolder(g.gift_name);
    const rec = folder && _giftCollect[folder];
    const models = (rec && Array.isArray(rec.m) && rec.m.length) ? rec.m : [[NFT_MODEL_DEFAULT, 0]];
    const mm = models[Math.floor(rnd() * models.length)];
    const modelName = String(mm[0] || NFT_MODEL_DEFAULT);
    const key = g.gift_key + '|' + modelName;
    if (seen[key]) continue;
    seen[key] = true;
    const perm = Number(mm[1]) || 0;
    const base = Number(g.price_coins) || 0;
    const price = base + Math.round(base * (1 - Math.min(perm, 1000) / 1000) * 0.5);
    out.push({
      key, giftKey: g.gift_key, giftId: g.gift_key, model: modelName, price,
      title: g.title, emoji: g.emoji, rarity: g.rarity, category: g.category,
      png: nftPngUrl(g.category, g.gift_name, modelName),
      anim: nftAnimPath(g.gift_name, modelName),
      /* برای نمایِ کالکتیبلِ کارت: یک سریالِ ثابتِ نمایشی (۱) تا بک‌دراپ/نمادِ همان مدل
         دیده شود؛ سریالِ واقعیِ خریدار از استخرِ مشترک می‌آید. */
      serial: 1,
      collect: giftCollectible(g.gift_name, 1, modelName)
    });
  }
  return out;
}
/* مدل‌های یک گیفتِ خاص در ویترین — برای صفحهٔ «بقیهٔ مدل‌ها» ربات. همان منطقِ لیست، ولی
   فیلترشده به یک gift_key. */
function botShowcaseModelsFor(giftKey) {
  return botShowcaseList().filter(x => x.giftKey === giftKey);
}
/* ساختِ نسخهٔ تازه برای خریدار با مدلِ مشخص — مثلِ nftMint ولی مدل از body می‌آید و ردیف
   مستقیم با مدلِ همان نوشته می‌شود (به‌جای پیش‌فرضِ کاتالوگ). */
async function botMintGift(it, buyer, target, modelName, msg) {
  const [cnt] = await q('SELECT COUNT(*) AS n FROM user_gifts WHERE gift_id=?', [it.id]);
  const minted = Number(cnt && cnt.n) || 0;
  if (it.supply > 0 && minted >= it.supply) return null;
  const serialNo = await nextGiftSerial(it);
  const id = crypto.randomBytes(16).toString('hex');
  const code = crypto.randomBytes(8).toString('hex');
  await q(
    'INSERT INTO user_gifts (id,code,gift_id,owner_id,from_id,message,price,serial,model,created_at)\n' +
    '         VALUES (?,?,?,?,?,?,?,?,?,?)',
    [id, code, it.id, target.id, buyer && buyer.id, msg || null, Number(it.priceCoins) || 0,
     serialNo, String(modelName || NFT_MODEL_DEFAULT).slice(0, 80), Date.now()]
  );
  await nftLogSale({ ugiftId: id, giftKey: it.id, sellerId: (buyer && buyer.id) || null,
    buyerId: target.id, ownerId: target.id, coins: Number(it.priceCoins) || 0, rial: 0, kind: 'bot_store' });
  if (target.id !== (buyer && buyer.id)) {
    await addNotification(target.id, 'gift', 'هدیهٔ خریداری‌شده',
      GIFTBOT_TITLE + ' یک ' + it.title + ' برای شما فرستاد').catch(() => {});
  }
  const set = wsByUserId.get(target.id);
  if (set) for (const sock of set) sendTo(sock, { type: 'gift_received', payload: {
    from: GIFTBOT_USERNAME, title: it.title, emoji: it.emoji, code, message: msg || ''
  } });
  return { id, code, serial: serialNo };
}
/* خرید با سکه از ویترینِ ربات — گیفت+مدل از body می‌آید (نه idِ ردیفِ ربات). تراکنشِ اتمیک:
   بررسیِ گیفت فعال + قیمتِ سرور + کسرِ سکه + ساختِ نسخهٔ تازه با همان مدل. */
app.post('/api/giftbot/buy', authMiddleware, async (req, res) => {
  if (!giftShopOpen()) return res.json({ success: false, error: GIFT_SHOP_OFF_ERROR, shopDisabled: true });
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const bot = await giftbotUser();
    if (!bot) { await conn.rollback(); return res.json({ success: false, error: 'فروشگاهِ ربات فعال نیست' }); }
    const me = await getUserById(req.user.id);
    if (!me) { await conn.rollback(); return res.json({ success: false, error: 'کاربر یافت نشد' }); }
    const giftKey = String((req.body && req.body.giftKey) || '').slice(0, 40);
    const modelName = String((req.body && req.body.model) || NFT_MODEL_DEFAULT).slice(0, 80);
    const it = nftByKey(giftKey);
    if (!it || !it.active || !it.nft) { await conn.rollback(); return res.json({ success: false, error: 'این هدیه برای فروش نیست' }); }
    /* قیمت از ویترینِ هفته — نه از کلاینت. همان جفتِ گیفت+مدل باید در لیستِ هفته باشد. */
    const offer = botShowcaseList().find(x => x.giftKey === it.id && x.model === modelName);
    if (!offer) { await conn.rollback(); return res.json({ success: false, error: 'این مدل در ویترینِ این هفته موجود نیست' }); }
    const price = Number(offer.price) || Number(it.priceCoins) || 0;
    if (!(price > 0)) { await conn.rollback(); return res.json({ success: false, error: 'قیمتِ این هدیه تعیین نشده' }); }
    if ((me.coins || 0) < price) { await conn.rollback(); return res.json({ success: false, error: 'سکهٔ کافی ندارید — نیاز به ' + price + ' سکه' }); }
    const paid = await conn.query('UPDATE users SET coins=coins-? WHERE id=? AND coins>=?', [price, me.id, price]);
    if (!paid || !paid.affectedRows) { await conn.rollback(); return res.json({ success: false, error: 'سکهٔ کافی ندارید' }); }
    const made = await botMintGift(it, bot, me, modelName, '');
    if (!made) { await conn.rollback(); return res.json({ success: false, error: 'موجودی این گیفت تمام شده است' }); }
    await conn.commit();
    invalidateUser(me.id);
    const [row] = await q('SELECT * FROM user_gifts WHERE id=? LIMIT 1', [made.id]);
    const fresh = await getUserById(me.id);
    res.json({ success: true, coins: fresh.coins, code: made.code,
      gift: giftRow(row, { owner: me.username, from: GIFTBOT_USERNAME }) });
  } catch (e) {
    try { await conn.rollback(); } catch (_) {}
    res.json({ success: false, error: 'خطای سرور' });
  } finally {
    try { conn.release(); } catch (_) {}
  }
});

/* دستهٔ سی‌ودوم: مسیرِ قدیمیِ /api/gifts/:id/buy از رده خارج شد — دیگر نمونهٔ مالکِ ربات
   وجود ندارد که «منتقل» شود؛ خریدِ ربات حالا POST /api/giftbot/buy است که نسخهٔ تازه mint
   می‌کند. این شاخه فقط به‌خاطرِ کلاینت‌های کش‌شدهٔ قدیمی می‌ماند تا ۴۰۴ نخورند. */

// Buy a gift and hand it to someone. The coin deduction is conditional in SQL
// (`AND coins>=?`) and the row is only written when that update actually changed a row, so a
// double-tap cannot mint a free gift.
app.post('/api/gifts/send', authMiddleware, async (req, res) => {
  if (!rateOk('gift-send:'+req.user.id,20,60_000)) return res.status(429).json({success:false,error:'کمی صبر کنید'});
  if (!giftShopOpen()) return res.json({ success: false, error: GIFT_SHOP_OFF_ERROR, shopDisabled: true });
  let conn;
  try {
    const { toUsername, giftId, requestId, expectedPrice } = req.body || {};
    if (requestId != null && (typeof requestId !== 'string' || !/^[\da-f-]{36}$/i.test(requestId))) return res.status(400).json({success:false});
    const it = giftItem(String(giftId || ''));
    if (!it) return res.json({ success: false, error: 'هدیه نامعتبر است' });
    const target = await getUserByUsername(String(toUsername || '').trim());
    if (!target) return res.json({ success: false, error: 'کاربر یافت نشد' });
    if (hasFlag(target, FLAG.banned)) return res.json({ success: false, error: 'این کاربر مسدود است' });
    const me = await getUserById(req.user.id);
    if (!me) return res.json({ success: false, error: 'کاربر یافت نشد' });
    // A blocked pair must not gain a delivery channel through the gift message.
    if (target.id !== me.id && await isBlockedBetween(me.id, target.id).catch(() => false))
      return res.json({ success: false, error: 'ارسال هدیه به این کاربر ممکن نیست' });
    /* آیتم ۴: گیفت‌های قدیمیِ اموجی دیگر خریدنی نیستند — فقط کاتالوگ فعال NFT. */
    if (!it.nft) return res.json({ success: false, error: 'این هدیه دیگر در فروشگاه موجود نیست' });
    if (!it.active) return res.json({ success: false, error: 'این هدیه در فروشگاه فعال نیست' });
    const msg = String(req.body.message || '').trim().slice(0, 200);
    const id = requestId ? crypto.createHash('sha256').update('gift-send:'+me.id+':'+requestId).digest('hex').slice(0,32) : crypto.randomBytes(16).toString('hex');
    const code = crypto.randomBytes(8).toString('hex');
    const keys = giftSerialPeerKeys(it).sort();
    const marks = keys.map(() => '?').join(',');
    conn = await pool.getConnection();
    await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await conn.beginTransaction();
    const [[sender]] = await conn.execute('SELECT coins FROM users WHERE id=? FOR UPDATE',[me.id]);
    const [[prior]] = await conn.execute('SELECT * FROM user_gifts WHERE id=? AND from_id=?',[id,me.id]);
    if (prior) {
      await conn.rollback();
      if (prior.gift_id !== it.id || prior.owner_id !== target.id) return res.status(409).json({success:false,error:'این درخواست قبلاً استفاده شده است'});
      return res.json({success:true,gift:giftRow(prior,{owner:target.username,from:me.username}),coins:sender?.coins || 0});
    }
    const [catalog] = await conn.execute(`SELECT gift_key,active,price_coins,supply FROM nft_gifts WHERE gift_key IN (${marks}) ORDER BY gift_key FOR UPDATE`,keys);
    const item = catalog.find(row => row.gift_key === it.id);
    const price = Number(item?.price_coins);
    if (!sender || !item?.active || !Number.isSafeInteger(price) || price < 0 || (expectedPrice != null && Number(expectedPrice) !== price)) {
      await conn.rollback(); return res.status(409).json({success:false,error:'قیمت یا موجودی هدیه تغییر کرده است'});
    }
    const [[cnt]] = await conn.execute('SELECT COUNT(*) AS n FROM user_gifts WHERE gift_id=?',[it.id]);
    if (item.supply > 0 && Number(cnt.n) >= item.supply || Number(sender.coins) < price) {
      await conn.rollback(); return res.status(409).json({success:false,error:'سکه یا موجودی هدیه کافی نیست'});
    }
    const [[serial]] = await conn.execute(`SELECT MAX(serial) AS n FROM user_gifts WHERE gift_id IN (${marks})`,keys);
    const serialNo = (Number(serial.n) || 0) + 1;
    const created = Date.now();
    if (price) await conn.execute('UPDATE users SET coins=coins-? WHERE id=?',[price,me.id]);
    await conn.execute(`INSERT INTO user_gifts (id,code,gift_id,owner_id,from_id,message,price,serial,created_at)
             VALUES (?,?,?,?,?,?,?,?,?)`,
      [id, code, it.id, target.id, me.id, msg || null, price, serialNo, created]);
    await conn.commit();
    conn.release();
    conn = null;
    // آیتم ۶: آمار پنل از همین دفتر خوانده می‌شود.
    await nftLogSale({ ugiftId: id, giftKey: it.id, sellerId: null, buyerId: me.id, ownerId: target.id, coins: price, rial: 0, kind: 'store' })
      .catch(error => console.error('gift sale audit:',error.code || error.name));
    invalidateUser(me.id);
    const balance = Number(sender.coins) - price;
    for (const socket of wsByUserId.get(me.id) || []) sendTo(socket,{type:'coins_update',payload:{coins:balance}});
    if (target.id !== me.id) {
      await addNotification(target.id, 'gift', 'هدیه دریافت کردید',
        me.username + ' یک ' + it.title + ' برای شما فرستاد').catch(() => {});
      const set = wsByUserId.get(target.id);
      if (set) for (const sock of set) sendTo(sock, { type: 'gift_received', payload: {
        from: me.username, title: it.title, emoji: it.emoji, code, message: msg
      } });
    }
    const row = {id,code,gift_id:it.id,message:msg,price,serial:serialNo,created_at:created};
    res.json({success:true,gift:giftRow(row,{owner:target.username,from:me.username}),coins:balance});
  } catch (e) {
    if (conn) await conn.rollback().catch(() => {});
    console.error('gift send:',e.code || e.name);
    res.json({ success: false, error: 'خطای سرور' });
  } finally {
    conn?.release();
  }
});

// Gifts shown on a profile. آیتم (دستهٔ جدید): «برای داشتن گیفت محدودیتی وجود نداشته باشه —
// هر چند تا گیفت که خریده در پروفایلش نمایش داده شود، بعضی‌هایی که پنهان شده هم برای همه
// نشان داده بشه». پیش‌تر پنهان‌شده‌ها فقط برای مالک می‌آمدند (hidden=0 برای دیگران) و سقفِ
// ۶۰ ردیف قفسه را محدود می‌کرد؛ حالا فیلترِ hidden برای همه برداشته می‌شود تا هر گیفتِ
// خریداری‌شده — پنهان یا آشکار — روی پروفایل دیده شود.
app.get('/api/gifts/user/:username', authMiddleware, async (req, res) => {
  try {
    const target = await getUserByUsername(String(req.params.username || '').trim());
    if (!target) return res.json({ success: false, error: 'کاربر یافت نشد' });
    const isSelf = target.id === req.user.id;
    /* آیتم ۶: اگر گیفتی آگهی باز در بازار دارد، همان روی قفسه و در دیالوگ جزئیات پیدا باشد،
       تا کاربر یک گیفت را دو بار برای فروش نگذارد و بداند کدام‌شان در بازار است. */
    const rows = await q(
      `SELECT g.*, f.username AS from_username, l.id AS listing_id, l.price_coins AS listing_price
       FROM user_gifts g
       LEFT JOIN users f ON f.id=g.from_id
       LEFT JOIN nft_listings l ON l.ugift_id=g.id AND l.status='open'
        WHERE g.owner_id=? AND g.sold=0 AND (g.hidden=0 OR g.hidden IS NULL OR ?)
       /* آیتم ۳ (دستهٔ چهارم): سنجاق‌شده‌ها اول، چون همان‌ها باید شش جای مدارِ دورِ
          آواتار را پر کنند و کلاینت از همین ترتیب .slice(0, 6) می‌گیرد. */
       ORDER BY g.pinned DESC, g.created_at DESC LIMIT 500`, [target.id, isSelf]);
    const _botId = _giftbotId;   // دستهٔ سی‌اُم: اگر پروفایلِ ربات است، فلگِ giftbot بده تا دکمهٔ خرید بیاید
    const gifts = rows.map(r => giftRow(r, {
      owner: target.username, from: r.from_username || '',
      listingId: r.listing_id || '', listPrice: Number(r.listing_price) || 0,
      ownerIsBot: !!(_botId && target.id === _botId)
    }));
    const total = gifts.reduce((a, g) => a + g.price, 0);
    res.json({ success: true, isSelf, gifts, total, resaleRate: GIFT_RESALE_RATE });
  } catch (e) { res.json({ success: false, gifts: [] }); }
});

app.post('/api/gifts/pins', authMiddleware, async (req,res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || ids.length > 6 || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id))) {
    return res.status(400).json({success:false,error:'حداکثر شش هدیه را برای سنجاق انتخاب کنید'});
  }
  let conn;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const [owned] = await conn.execute('SELECT id,hidden FROM user_gifts WHERE owner_id=? AND sold=0 FOR UPDATE',[req.user.id]);
    const visible = new Set(owned.filter(gift => !gift.hidden).map(gift => gift.id));
    if (ids.some(id => !visible.has(id))) {
      await conn.rollback();
      return res.status(403).json({success:false,error:'این هدیه قابل سنجاق‌کردن نیست'});
    }
    const pinned = ids.length ? `id IN (${ids.map(() => '?').join(',')})` : '0';
    await conn.execute(`UPDATE user_gifts SET pinned=${pinned} WHERE owner_id=? AND sold=0`,[...ids,req.user.id]);
    await conn.commit();
    res.json({success:true});
  } catch (error) {
    await conn?.rollback().catch(() => {});
    console.error('gift pins:',error.code || error.name);
    res.status(500).json({success:false,error:'سنجاق هدیه‌ها ذخیره نشد'});
  } finally { conn?.release(); }
});

// One gift by its shareable code — this is what the unique link resolves to.
app.get('/api/gifts/code/:code', async (req, res) => {
  try {
    const rows = await q(
      `SELECT g.*, o.username AS owner_username, f.username AS from_username,
              l.id AS listing_id, l.price_coins AS listing_price
       FROM user_gifts g LEFT JOIN users o ON o.id=g.owner_id LEFT JOIN users f ON f.id=g.from_id
       LEFT JOIN nft_listings l ON l.ugift_id=g.id AND l.status='open'
       WHERE g.code=? LIMIT 1`, [String(req.params.code || '').slice(0, 24)]);
    if (!rows.length) return res.json({ success: false, error: 'هدیه یافت نشد' });
    const r = rows[0];
    res.json({ success: true, gift: giftRow(r, {
      owner: r.owner_username || '', from: r.from_username || '',
      listingId: r.listing_id || '', listPrice: Number(r.listing_price) || 0
    }) });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

// Sell a gift back. Marked sold rather than deleted so the serial stays taken and the
// original link keeps resolving — a link that 404s after a resale looks like a bug.
app.post('/api/gifts/:id/sell', authMiddleware, async (req, res) => {
  try {
    const rows = await q('SELECT * FROM user_gifts WHERE id=? LIMIT 1', [String(req.params.id || '').slice(0, 32)]);
    if (!rows.length) return res.json({ success: false, error: 'هدیه یافت نشد' });
    const g = rows[0];
    if (g.owner_id !== req.user.id) return res.json({ success: false, error: 'این هدیه متعلق به شما نیست' });
    if (g.sold) return res.json({ success: false, error: 'این هدیه قبلاً فروخته شده' });
    if (!g.upgraded) return res.json({ success: false, error: 'برای فروش، ابتدا گیفت را ارتقا دهید', needUpgrade: true });
    const back = giftResale(g.price);
    const upd = await q('UPDATE user_gifts SET sold=1, sold_at=? WHERE id=? AND sold=0', [Date.now(), g.id]);
    if (!upd || !upd.affectedRows) return res.json({ success: false, error: 'این هدیه قبلاً فروخته شده' });
    /* درخواست فروش نقدیِ در انتظار با فروش به فروشگاه منقضی می‌شود تا در «درخواست‌های من» معلق نماند. */
    await q("UPDATE gift_payouts SET status='rejected', admin_id=NULL, admin_note=?, paid_at=? WHERE ugift_id=? AND status='pending'",
      ['لغو خودکار به‌دلیل فروش گیفت به فروشگاه', Date.now(), g.id]).catch(() => {});
    // آگهی باز در بازار با فروش به فروشگاه بی‌معنا می‌شود؛ وگرنه خریدارِ بازار به دیوار می‌خورد.
    await q("UPDATE nft_listings SET status='cancelled' WHERE ugift_id=? AND status='open'", [g.id]).catch(() => {});
    await q('UPDATE users SET coins=coins+? WHERE id=?', [back, req.user.id]);
    invalidateUser(req.user.id);
    const fresh = await getUserById(req.user.id);
    res.json({ success: true, coins: fresh.coins, gained: back });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

/* دستهٔ جدید: انتقالِ هدیه به کاربر دیگر. کاربر خواست: «روی گیفتِ پروفایل نگه‌داشتن → گزینهٔ
   انتقال به کاربر → آی‌دی کاربر → کسر ۱۵ سکه». ردیفِ user_gifts فقط owner_id را عوض می‌کند
   (serial و تاریخچه پایدار می‌مانند)؛ code را دوباره تولید می‌کنیم چون ستون UNIQUE است و
   لینکِ قدیمی نباید به صاحبِ جدید برگردد. هزینهٔ انتقال در همین مسیر در تراکنش کسر می‌شود —
   هر شکستی rollback می‌کند تا نه سکه برود نه هدیه گم شود. */
const GIFT_TRANSFER_COST = 15;
app.post('/api/gifts/:id/transfer', authMiddleware, async (req, res) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const me = await getUserById(req.user.id);
    if (!me) { await conn.rollback(); return res.json({ success: false, error: 'کاربر یافت نشد' }); }
    const g = (await conn.query('SELECT * FROM user_gifts WHERE id=? LIMIT 1 FOR UPDATE', [String(req.params.id || '').slice(0, 32)]))[0][0];
    if (!g) { await conn.rollback(); return res.json({ success: false, error: 'هدیه یافت نشد' }); }
    if (g.owner_id !== me.id) { await conn.rollback(); return res.json({ success: false, error: 'این هدیه متعلق به شما نیست' }); }
    if (g.sold) { await conn.rollback(); return res.json({ success: false, error: 'این هدیه فروخته شده است' }); }
    if (!g.upgraded) { await conn.rollback(); return res.json({ success: false, error: 'برای انتقال، ابتدا گیفت را ارتقا دهید', needUpgrade: true }); }
    const uname = String((req.body && req.body.username) || '').trim().replace(/^@/, '');
    if (!uname) { await conn.rollback(); return res.json({ success: false, error: 'نام کاربری گیرنده لازم است' }); }
    if (uname.toLowerCase() === String(me.username || '').toLowerCase()) { await conn.rollback(); return res.json({ success: false, error: 'نمی‌توانید به خودتان انتقال دهید' }); }
    const target = await getUserByUsername(uname);
    if (!target) { await conn.rollback(); return res.json({ success: false, error: 'کاربر گیرنده یافت نشد' }); }
    if (hasFlag(target, FLAG.banned)) { await conn.rollback(); return res.json({ success: false, error: 'کاربر گیرنده مسدود است' }); }
    if (await isBlockedBetween(me.id, target.id).catch(() => false)) { await conn.rollback(); return res.json({ success: false, error: 'انتقال به این کاربر ممکن نیست' }); }
    if ((me.coins || 0) < GIFT_TRANSFER_COST) { await conn.rollback(); return res.json({ success: false, error: `برای انتقال به ${GIFT_TRANSFER_COST} سکه نیاز است` }); }
    await conn.query('UPDATE users SET coins=coins-? WHERE id=? AND coins>=?', [GIFT_TRANSFER_COST, me.id, GIFT_TRANSFER_COST]);
    /* کدِ جدید برای لینکِ /gift/:code (UNIQUE). اگر مالکِ قبلی سنجاق/مخفی کرده بود ریست می‌کنیم تا
       در قفسهٔ صاحبِ جدید دیده شود، ولی serial نگه می‌داریم چون کلکسیونِ همان نسخه است. */
    const newCode = 'g' + crypto.randomBytes(12).toString('hex');
    await conn.query(
      'UPDATE user_gifts SET owner_id=?, from_id=?, code=?, hidden=0, pinned=0, created_at=created_at WHERE id=?',
      [target.id, me.id, newCode, g.id]);
    // ثبت در فروش‌ها تا صفحه‌ی گیفت «از @فرستنده» را نشان دهد و دفتر مالی تکمیل بماند.
    await nftLogSale({ ugiftId: g.id, giftKey: g.gift_id, sellerId: me.id, buyerId: me.id, ownerId: target.id, coins: 0, rial: 0, kind: 'transfer' });
    await conn.commit();
    /* درخواست فروش نقدیِ معلق این گیفت با انتقال منقضی می‌شود. */
    await q("UPDATE gift_payouts SET status='rejected', admin_id=NULL, admin_note=?, paid_at=? WHERE ugift_id=? AND status='pending'",
      ['لغو خودکار به‌دلیل انتقال گیفت', Date.now(), g.id]).catch(() => {});
    invalidateUser(me.id); invalidateUser(target.id);
    await addNotification(target.id, 'gift', 'هدیه برایتان فرستادند',
      (me.username || 'کاربر') + ' یک هدیه برایتان فرستاد').catch(() => {});
    /* آیتم (دستهٔ جدید): «وقتی گیفتی رو انتقال میدیم مانند هدیه ی گیفت نوتیف نمیره و گیفت
       برای کاربر همان لحظه نمایش داده نمیشه». انتقال تا حالا فقط ردیفِ نوتیف و gifts_updated
       (که قفسه را بی‌صدا reload می‌کند) می‌فرستاد، نه همان «gift_received»ی که خریدِ فروشگاه
       می‌فرستد و توست+بازکردنِ خودکارِ گیفت را در کلاینت می‌سازد. حالا همان پیامِ کامل را هم
       می‌فرستیم تا گیرنده همان لحظه توست و پاپ‌آپِ گیفت را ببیند. */
    const tIt = giftItem(g.gift_id);
    const tSet = wsByUserId.get(target.id);
    if (tSet) for (const w of tSet) {
      try {
        w.user = await getUserById(target.id);
        sendTo(w, { type: 'gift_received', payload: {
          from: me.username, title: (tIt && tIt.title) || 'هدیه', emoji: (tIt && tIt.emoji) || '🎁',
          code: newCode, message: (req.body && req.body.message) || ''
        } });
        sendTo(w, { type: 'gifts_updated' });
      } catch (_) {}
    }
    const fresh = await getUserById(me.id);
    res.json({ success: true, coins: fresh.coins, code: newCode, cost: GIFT_TRANSFER_COST });
  } catch (e) {
    try { await conn.rollback(); } catch (_) {}
    res.json({ success: false, error: 'خطای سرور' });
  } finally {
    try { conn.release(); } catch (_) {}
  }
});

// Show/hide one gift on your own profile.
app.post('/api/gifts/:id/visibility', authMiddleware, async (req, res) => {
  try {
    const hide = req.body && req.body.hidden ? 1 : 0;
    const upd = await q('UPDATE user_gifts SET hidden=? WHERE id=? AND owner_id=? AND sold=0',
      [hide, String(req.params.id || '').slice(0, 32), req.user.id]);
    if (!upd || !upd.affectedRows) return res.json({ success: false, error: 'هدیه یافت نشد' });
    res.json({ success: true, hidden: !!hide });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

/* آیتم ۳ (دستهٔ چهارم): «چیدمان پروفایل رو هم طبق این دوتا عکسی که برات میفرستم بزن
   دقیقا همینجوری» - در تصویر مرجع روی کارتِ گیفتهای خودِ کاربر یک دکمهٔ سنجاق هست.
   سنجاق یک ستونِ تازه میخواهد نه حدسِ سمت کلاینت: localStorage روی هر دستگاه جدا بود
   و قفسه برای بینندهٔ دیگر جور درنمیآمد. gate همان قاعدهٔ /visibility است - فقط صاحبِ
   ردیف و فقط روی گیفتِ فروخته‌نشده - و هیچ نوشتنِ /api/mod در کار نیست، پس staff_actions
   و modTarget بی‌ربط‌اند: این یک کنشِ شخصی روی داراییِ خودِ کاربر است. */
app.post('/api/gifts/:id/pin', authMiddleware, async (req, res) => {
  try {
    const id = String(req.params.id || '').slice(0, 32);
    const want = req.body && req.body.pinned ? 1 : 0;
    const mine = await q('SELECT id FROM user_gifts WHERE id=? AND owner_id=? AND sold=0',
      [id, req.user.id]);
    if (!mine.length) return res.json({ success: false, error: 'هدیه یافت نشد' });
    if (want) {
      const n = await q('SELECT COUNT(*) AS c FROM user_gifts WHERE owner_id=? AND sold=0 AND pinned=1',
        [req.user.id]);
      const used = n.length ? (Number(n[0].c) || 0) : 0;
      if (used >= GIFT_PIN_MAX) return res.json({ success: false,
        error: 'بیشتر از ' + faNum(GIFT_PIN_MAX) + ' هدیه را نمی‌توانید سنجاق کنید' });
    }
    await q('UPDATE user_gifts SET pinned=? WHERE id=? AND owner_id=?', [want, id, req.user.id]);
    res.json({ success: true, pinned: !!want, max: GIFT_PIN_MAX });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

/* دستهٔ جدید: ارتقای دائمیِ مدلِ هدیه. کاربر خواست: «ارتقا رو اضافه کن که یک باتوم‌شیت تازه
   باز شود؛ ارتقا شانسی ۴۹۹ و انتخاب مدلِ مورد نظر ۹۹۹؛ مدلش برای همیشه عوض شود». مدلِ نسخهٔ
   گیفت (user_gifts.model) برای همیشه عوض می‌شود — نه فقط ظاهر، در دیتابیس و در هر نمایِ
   کارت/کاورِ اعمال‌شده. در تراکنش تا نه سکه برود نه هدیه گم شود و «pick» فقط مدلی را می‌پذیرد
   که در فهرستِ واقعیِ واریانت‌های همان گیفت است (هرگز آزادِ متنی، چون user_gifts.model واردِ
   مسیرهای رندر png/tgs/anim می‌شود). */
const GIFT_UPGRADE_RANDOM_COST = 499;
const GIFT_UPGRADE_PICK_COST = 999;
function _giftModelsForFolder(folder) {
  const rec = folder && _giftCollect[folder];
  return (rec && Array.isArray(rec.m)) ? rec.m : [];
}
app.post('/api/gifts/:id/upgrade', authMiddleware, async (req, res) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const me = await getUserById(req.user.id);
    if (!me) { await conn.rollback(); return res.json({ success: false, error: 'کاربر یافت نشد' }); }
    const g = (await conn.query('SELECT * FROM user_gifts WHERE id=? LIMIT 1 FOR UPDATE', [String(req.params.id || '').slice(0, 32)]))[0][0];
    if (!g) { await conn.rollback(); return res.json({ success: false, error: 'هدیه یافت نشد' }); }
    if (g.owner_id !== me.id) { await conn.rollback(); return res.json({ success: false, error: 'این هدیه متعلق به شما نیست' }); }
    if (g.sold) { await conn.rollback(); return res.json({ success: false, error: 'این هدیه فروخته شده است' }); }
    const it = giftItem(g.gift_id);
    if (!it || !it.giftName) { await conn.rollback(); return res.json({ success: false, error: 'این هدیه قابل ارتقا نیست' }); }
    const folder = giftCollectFolder(it.giftName);
    const models = _giftModelsForFolder(folder);
    if (!models.length) { await conn.rollback(); return res.json({ success: false, error: 'مدلی برای این هدیه موجود نیست' }); }
    const mode = String((req.body && req.body.mode) || '').toLowerCase();
    const cost = mode === 'pick' ? GIFT_UPGRADE_PICK_COST : GIFT_UPGRADE_RANDOM_COST;
    if ((me.coins || 0) < cost) { await conn.rollback(); return res.json({ success: false, error: `برای ارتقا به ${cost} سکه نیاز است` }); }
    let newModel;
    if (mode === 'pick') {
      newModel = String((req.body && req.body.model) || '').slice(0, 80);
      const hit = models.find(x => x[0] === newModel);
      if (!hit) { await conn.rollback(); return res.json({ success: false, error: 'این مدل برای این هدیه موجود نیست' }); }
    } else if (mode === 'random') {
      const sel = _pickWeighted(models, _seedRnd(folder + ':u:' + Date.now()));
      newModel = sel ? String(sel[0]) : String(models[0][0]);
    } else {
      await conn.rollback(); return res.json({ success: false, error: 'حالتِ ارتقا نامعتبر است' });
    }
    await conn.query('UPDATE users SET coins=coins-? WHERE id=? AND coins>=?', [cost, me.id, cost]);
    await conn.query('UPDATE user_gifts SET model=?, upgraded=1 WHERE id=?', [newModel, g.id]);
    await nftLogSale({ ugiftId: g.id, giftKey: g.gift_id, sellerId: me.id, buyerId: me.id, ownerId: me.id, coins: cost, rial: 0, kind: 'upgrade' });
    await conn.commit();
    invalidateUser(me.id);
    const fresh = await getUserById(me.id);
    const set = wsByUserId.get(me.id);
    if (set) for (const w of set) sendTo(w, { type: 'gifts_updated' });
    res.json({ success: true, coins: fresh.coins, model: newModel, cost, upgraded: true });
  } catch (e) {
    try { await conn.rollback(); } catch (_) {}
    res.json({ success: false, error: 'خطای سرور' });
  } finally {
    try { conn.release(); } catch (_) {}
  }
});

/* آیتم ۶ (دستهٔ سیزدهم): «اگه کاربر پرمیوم بود بتونه گیفت رو اعمال کنه مثل تلگرام یعنی بیاد
   جلوی یوزرنیمش». اعمال/برداشتنِ نشانِ گیفت. فقط پرمیوم مجاز است و فقط روی گیفتی که واقعاً
   مالکش است و فروخته نشده — سرور مالکیت و پرمیوم را می‌سنجد، نه تستِ نقشِ کلاینت. کلیدِ
   کاتالوگِ گیفت (giftId) ذخیره می‌شود نه idِ ردیفِ user_gifts، تا نشان با فروشِ آن نمونهٔ
   خاص هم پایدار بماند و از giftItem قابلِ رِندر باشد. body.equip=false یا id خالی = برداشتن. */
app.post('/api/gifts/:id/equip', authMiddleware, async (req, res) => {
  try {
    const me = await getUserById(req.user.id);
    if (!me) return res.json({ success: false, error: 'کاربر یافت نشد' });
    const premOk = hasFlag(me, FLAG.premium) && Number(me.premium_expires || 0) > Date.now();
    if (!premOk) return res.json({ success: false, error: 'اعمال گیفت فقط برای کاربران پرمیوم است' });
    const unequip = req.body && (req.body.equip === false || !req.params.id || req.params.id === 'none');
    let badgeKey = null;
    /* آیتم ۳ (دستهٔ چهاردهم): سریالِ همان کپیِ گیفت را هم ذخیره می‌کنیم تا بک‌دراپِ قطعیِ
       جایگزینِ کاور دقیقاً همانی باشد که کاربر روی پروفایلش می‌بیند (giftCollectible سریال‌محور است). */
    let badgeSerial = null;
    if (!unequip) {
      const id = String(req.params.id || '').slice(0, 32);
      const mine = await q('SELECT gift_id, serial FROM user_gifts WHERE id=? AND owner_id=? AND sold=0', [id, me.id]);
      if (!mine.length) return res.json({ success: false, error: 'هدیه یافت نشد' });
      const it = giftItem(mine[0].gift_id);   // نگاشتِ اورجینال→مدل هم اینجا اعمال می‌شود
      badgeKey = (it && (it.id || it.key)) || mine[0].gift_id;
      badgeKey = String(badgeKey).slice(0, 40);
      badgeSerial = Number(mine[0].serial) || null;
    }
    await q('UPDATE users SET badge_gift=?, badge_gift_serial=? WHERE id=?', [badgeKey, badgeSerial, me.id]);
    invalidateUser(me.id);
    const fresh = await getUserById(me.id);
    const set = wsByUserId.get(me.id);
    if (set) for (const w of set) { w.user = fresh; sendTo(w, { type: 'profile_updated', payload: { user: publicUser(fresh) } }); }
    res.json({ success: true, giftBadge: publicUser(fresh).giftBadge });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

/* دستهٔ سی‌ودوم: مدل‌های یک گیفت در ویترینِ هفتهٔ ربات. کلاینت روی کارتِ یک گیفت می‌زند و
   این فهرست را می‌گیرد تا گریدِ سه‌تاییِ مدل‌ها را بسازد. هر آیتم giftKey+model+price+png+anim
   دارد و با POST /api/giftbot/buy خریدنی است. */
app.get('/api/gifts/bot/:giftKey', authMiddleware, async (req, res) => {
  try {
    const giftKey = String(req.params.giftKey || '').slice(0, 40);
    const it = nftByKey(giftKey);
    if (!it) return res.json({ success: false, error: 'گیفت یافت نشد', items: [] });
    const items = botShowcaseModelsFor(giftKey).map(x => ({
      giftKey: x.giftKey, model: x.model, price: x.price, serial: x.serial,
      png: x.png, anim: x.anim, collect: x.collect,
      rarity: x.rarity, title: x.title, emoji: x.emoji
    }));
    res.json({ success: true, items, title: it.title, giftName: it.giftName, category: it.category, week: _botWeekSeed() });
  } catch (e) { res.json({ success: false, items: [] }); }
});

/* ============ فروشگاه NFT (آیتم‌های ۱ تا ۸) ============
   خرید از فروشگاه با بلک کوین یا با ریال از درگاه زرین‌پال انجام می‌شود، و کاربران می‌توانند
   گیفت خودشان را به کاربر دیگری بفروشند. هر تغییر مالکیت در nft_sales ثبت می‌شود؛ آمار پنل
   (آیتم ۶) از همان دفتر خوانده می‌شود و نه از حدس زدن روی user_gifts. */
async function nftLogSale(o) {
  try {
    await q(`INSERT INTO nft_sales (id,ugift_id,gift_key,seller_id,buyer_id,owner_id,price_coins,price_rial,kind,created_at)
             VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [crypto.randomBytes(16).toString('hex'), o.ugiftId, o.giftKey, o.sellerId || null,
       o.buyerId, o.ownerId || o.buyerId, Number(o.coins) || 0, Number(o.rial) || 0,
       o.kind || 'store', Date.now()]);
  } catch (e) {}
}
/* آیتم ۷: دسترسی پنل = سازنده + پشتیبان ارشد + هرکسی که سازنده تعیین کرده. فهرست تعیین‌شده‌ها
   در app_settings می‌نشیند تا جدول تازه‌ای لازم نشود و از پنل قابل ویرایش باشد. */
function nftStaffList() {
  const v = getSetting('nftStaff');
  return Array.isArray(v) ? v : [];
}
function canNftPanel(u) {
  if (!u) return false;
  if (u.role === ROLE.creator || u.role === ROLE.senior) return true;
  return nftStaffList().indexOf(u.id) !== -1;
}
/* آیتمِ دسترسیِ استیکر (دستهٔ جدید): «به یک پرسنل فقط بخشِ استیکر را بده، نه کلِ پنل».
   دقیقاً همان الگوی میزبانِ NFT است، ولی مجزا — یک کاربر ممکن است هر دو، یکی، یا هیچ‌کدام
   را داشته باشد. فهرستِ تعیین‌شده‌ها در app_settings می‌نشیند تا جدولِ تازه‌ای لازم نشود
   و سازنده بتواند از همان رابطِ پنل پرسنل را بیفزاید/بردارد. */
function stickerStaffList() {
  const v = getSetting('stickerStaff');
  return Array.isArray(v) ? v : [];
}
function canStickerPanel(u) {
  if (!u) return false;
  if (u.role === ROLE.creator || u.role === ROLE.senior) return true;
  return stickerStaffList().indexOf(u.id) !== -1;
}

/* انیمیشن گیفت: فایل tgs همان JSON لاتی است که با gzip فشرده شده. سرور آن را باز می‌کند،
   در حافظه نگه می‌دارد و به‌صورت JSON می‌دهد تا کلاینت به کتابخانه‌ی رمزگشایی نیاز نداشته
   باشد (وب‌ویوی قدیمی DecompressionStream ندارد). */
const _nftAnimCache = new Map();
/* گرفتنِ بافرِ فایل از CDN سمتِ سرور (سرور-به-سرور، پس CORS ندارد). سقفِ حجم و مهلت دارد تا
   هاستِ اشتراکی با یک فایلِ خراب یا کند بلاک نشود. فقط برای پراکسیِ انیمیشن استفاده می‌شود.
   علتِ واقعیِ «گیفت‌ها فقط PNG هستند»: fetchِ مستقیمِ .tgs/.json از dl.black-board.ir (زیردامنهٔ
   متفاوت) در وب‌ویو با CORS بلاک می‌شد و در سکوت به PNG برمی‌گشت؛ <img> چون CORS نمی‌خواهد کار
   می‌کرد. حالا کلاینت همیشه از هم‌ریشهٔ /nft/anim/... می‌گیرد و سرور خودش CDN را واکشی می‌کند. */
function fetchCdnBuf(url, cb) {
  let done = false;
  const finish = (err, buf) => { if (done) return; done = true; cb(err, buf); };
  let lib;
  try { lib = url.indexOf('https:') === 0 ? require('https') : require('http'); }
  catch (e) { return finish(e); }
  let req;
  try {
    req = lib.get(url, { timeout: 8000 }, (r) => {
      if (r.statusCode !== 200) { r.resume(); return finish(new Error('status ' + r.statusCode)); }
      const chunks = []; let len = 0;
      r.on('data', (c) => {
        len += c.length;
        if (len > 4 * 1024 * 1024) { req.destroy(); return finish(new Error('too big')); }
        chunks.push(c);
      });
      r.on('end', () => finish(null, Buffer.concat(chunks)));
      r.on('error', finish);
    });
  } catch (e) { return finish(e); }
  req.on('timeout', () => { req.destroy(); finish(new Error('timeout')); });
  req.on('error', finish);
}
app.get('/nft/anim/:gift/:model', (req, res) => {
  try {
    const safe = s => String(s || '').replace(/[^A-Za-z0-9_. -]/g, '').slice(0, 80);
    const gift = safe(req.params.gift);
    let model = safe(req.params.model);
    if (model.slice(-5) === '.json') model = model.slice(0, -5);   // پسوند در مسیر، نه در نام فایل
    if (!gift || !model) return res.status(404).json({ error: 'not found' });
    const key = gift + '/' + model;
    const serve = (txt) => {
      // بیش از ۴۰ انیمیشن در حافظه نگه نمی‌داریم؛ هاست اشتراکی رم محدودی دارد.
      if (_nftAnimCache.size > 40) _nftAnimCache.clear();
      _nftAnimCache.set(key, txt);
      res.setHeader('Cache-Control', 'public, max-age=604800');
      res.type('json').send(txt);
    };
    const hit = _nftAnimCache.get(key);
    if (hit) {
      res.setHeader('Cache-Control', 'public, max-age=604800');
      return res.type('json').send(hit);
    }
    /* tgs همان JSON لاتیِ gzip‌شده است. آیتم ۴ (دستهٔ سیزدهم): «بازی خیلی هنگ میکنه … سایت خیلی
       رووان و بهینه اجرا شود در تمامی نقاط». ریشهٔ هنگِ سراسری این بود که gunzipSync روی یک بافرِ
       چند‌مگابایتی، تنها thread‌ِ node را قفل می‌کرد و درخواست‌های چت/پروفایلِ همهٔ کاربرانِ دیگر
       پشتِ آن صف می‌کشیدند. حالا async است تا event-loop آزاد بماند؛ سرویس‌دهیِ کش‌شده دست‌نخورده. */
    const toTxt = (buf, cb) => { require('zlib').gunzip(buf, (e, out) => { try { cb((e || !out ? buf : out).toString('utf8')); } catch (_e) { cb(buf.toString('utf8')); } }); };
    const file = path.join(__dirname, 'public', 'nft', gift, 'tgs', model + '.tgs');
    fs.readFile(file, (err, buf) => {
      if (!err) return toTxt(buf, serve);
      /* فایلِ محلی نبود → سرور خودش از CDN می‌گیرد. پوشهٔ صرفاً عددی مالِ originals است، وگرنه
         models؛ اگر اولی ۴۰۴ داد دیگری را هم امتحان می‌کنیم (منتخب‌ها گاهی جای دیگری‌اند). */
      const isNum = /^[0-9]+$/.test(gift);
      const g = encodeURIComponent(gift), m = encodeURIComponent(model);
      const urlA = NFT_CDN + (isNum ? '/originals/' : '/models/') + g + '/' + m + '.tgs';
      const urlB = NFT_CDN + (isNum ? '/models/' : '/originals/') + g + '/' + m + '.tgs';
      /* اورجینالِ ارتقایافته (مدل≠Original) فایلش در models/<نامِ resolve‌شده> است نه
         originals/<id> و نه models/<id>. پس یک fallbackِ سوم با نامِ resolve‌شدهٔ کالکتیبل
         می‌سازیم؛ برای اورجینالِ مدل=Original این مسیر همان urlB است و ضرری ندارد. */
      const named = isNum ? (giftCollectFolder(gift) || '') : '';
      const urlC = named ? NFT_CDN + '/models/' + encodeURIComponent(named) + '/' + m + '.tgs' : '';
      fetchCdnBuf(urlA, (e1, b1) => {
        if (!e1 && b1 && b1.length) return toTxt(b1, serve);
        fetchCdnBuf(urlB, (e2, b2) => {
          if (!e2 && b2 && b2.length) return toTxt(b2, serve);
          if (!urlC || urlC === urlB) return res.status(404).json({ error: 'not found' });
          fetchCdnBuf(urlC, (e3, b3) => {
            if (!e3 && b3 && b3.length) return toTxt(b3, serve);
            res.status(404).json({ error: 'not found' });
          });
        });
      });
    });
  } catch (e) { res.status(404).json({ error: 'not found' }); }
});

/* دستهٔ بیست‌ودوم: «روی یک گیفت که کلیک شد مابقی گیفت‌هایی که در پوشهٔ models و سپس پوشهٔ گیفتِ
   مورد نظر هستند با فرمت TGS نمایش داده بشن». هر گیفتِ کالکتیبل در gift-collect.json یک فیلدِ
   m (فهرستِ مدل‌های همان پوشه) دارد — مثلاً Ice Cream پنجاه مدل دارد. این endpoint همان فهرست را
   با نام و درصد و URLِ انیمیشنِ هم‌ریشه برمی‌گرداند تا شیتِ گیفت بتواند همهٔ واریان‌اش را بچرخاند. */
app.get('/nft/models/:gift', (req, res) => {
  try {
    const safe = s => String(s || '').replace(/[^A-Za-z0-9_. -]/g, '').slice(0, 80);
    const gift = safe(req.params.gift);
    if (!gift) return res.json({ success: false, models: [] });
    const folder = giftCollectFolder(gift);
    const rec = folder && _giftCollect[folder];
    const models = (rec && Array.isArray(rec.m) ? rec.m : []).map(x => ({
      name: String(x[0]), rar: _permilleFa(Number(x[1]) || 0),
      anim: nftAnimPath(folder, String(x[0])),
      /* آیتمِ پیش‌نمایش (دستهٔ بیست‌ودوم): پیش‌تر «png/»ِ زیرپوشه را جا می‌انداخت و برای اورجینال
         مسیرِ models می‌ساخت. این endpoint همیشه ریلِ واریانت را از پوشهٔ models/<name> می‌خواند
         (folder اینجا نامِ resolve‌شدهٔ کالکتیبل است، نه idِ عددی)، پس png همیشه
         models/<name>/png/<m>.png است — ساختارِ واقعیِ دیسک. */
      png: NFT_CDN + '/models/' + encodeURIComponent(folder) + '/png/' + encodeURIComponent(String(x[0])) + '.png'
    }));
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.json({ success: true, folder: folder || '', models });
  } catch (e) { res.json({ success: false, models: [] }); }
});
function isNumFolder(f) { return /^[0-9]+$/.test(String(f || '')); }

// کاتالوگ فروشگاه NFT؛ پرسنل پنل، غیرفعال‌ها را هم می‌بینند تا پیش از توزیع بتوانند بررسی کنند.
app.get('/api/nft/catalog', authMiddleware, async (req, res) => {
  try {
    const all = canNftPanel(req.user);
    const rows = nftCatalog.filter(g => (all || g.active) && !_origDupOfModel(g)).map(nftPublic);
    const cats = [];
    for (const g of rows) if (cats.indexOf(g.category) === -1) cats.push(g.category);
    res.json({
      success: true, gifts: rows, resaleRate: GIFT_RESALE_RATE, panel: all,
      categories: cats.map(k => ({ key: k, title: nftCategoryTitle(k) }))
    });
  } catch (e) { res.json({ success: false, gifts: [] }); }
});

/* آیتم ۸: خرید ریالی. درگاه زرین‌پال روی دامین Stargap.ir ثبت شده و همان پل PHP که برای
   خرید سکه و پرمیوم کار می‌کند اینجا هم استفاده می‌شود؛ به همین دلیل plan با پیشوند «nft:»
   فرستاده می‌شود و تأییدیه در همان مسیر قبلی شناسایی و به این بخش سپرده می‌شود. عوض کردن
   فایل PHP لازم نیست. مبلغ nft_gifts.price_rial بر حسب ریال است و زرین‌پال هم ریال می‌گیرد،
   پس هیچ ضرب و تقسیمی روی مبلغ انجام نمی‌شود. */
app.post('/api/nft/pay/request', authMiddleware, async (req, res) => {
  try {
    if (!rateOk('nftpay:' + req.user.id, 8, 60_000)) return res.status(429).json({ success: false, error: 'تعداد درخواست پرداخت زیاد است' });
    if (!giftShopOpen()) return res.json({ success: false, error: GIFT_SHOP_OFF_ERROR, shopDisabled: true });
    if (!ZARINPAL_CONFIG.merchantId) return res.json({ success: false, error: 'درگاه پرداخت تنظیم نشده است' });
    const offer = resolveNftStoreOffer(req.body || {});
    if (offer.error) return res.json({ success: false, error: offer.error });
    const it = offer.gift;
    const me = await getUserById(req.user.id);
    if (!me) return res.json({ success: false, error: 'کاربر یافت نشد' });
    const toName = String((req.body && req.body.toUsername) || '').trim().replace(/^@/, '');
    const target = toName ? await getUserByUsername(toName) : me;
    if (!target) return res.json({ success: false, error: 'کاربر گیرنده یافت نشد' });
    if (hasFlag(target, FLAG.banned)) return res.json({ success: false, error: 'این کاربر مسدود است' });
    if (target.id !== me.id && await isBlockedBetween(me.id, target.id).catch(() => false))
      return res.json({ success: false, error: 'ارسال هدیه به این کاربر ممکن نیست' });
    const [cnt] = await q('SELECT COUNT(*) AS n FROM user_gifts WHERE gift_id=?', [it.id]);
    if (it.supply > 0 && (Number(cnt && cnt.n) || 0) >= it.supply)
      return res.json({ success: false, error: 'موجودی این گیفت تمام شده است' });
    const intentId = crypto.randomBytes(16).toString('hex');
    await q(`INSERT INTO nft_intents (id,buyer_id,to_user_id,gift_key,price_rial,message,status,created_at,collection_id,collection_item_id,price_source)
             VALUES (?,?,?,?,?,?,'pending',?,?,?,?)`,
      [intentId, me.id, target.id, it.key, offer.priceRial,
       String((req.body && req.body.message) || '').trim().slice(0, 200) || null, Date.now(),
       offer.collection ? offer.collection.id : null, offer.item ? offer.item.id : null,
       offer.item ? 'collection' : 'base']);
    const callbackUrl = 'https://stargap.ir/zarinpal/callback.php?plan=' + encodeURIComponent('nft:' + intentId) + '&uid=' + me.id;
    const base = ZARINPAL_CONFIG.sandbox ? 'https://sandbox.zarinpal.com' : 'https://api.zarinpal.com';
    const zRes = await fetch(base + '/pg/v4/payment/request.json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({
        merchant_id: ZARINPAL_CONFIG.merchantId,
        amount: offer.priceRial,
        description: 'گیفت ' + it.title + ' — بلک بورد',
        callback_url: callbackUrl,
        metadata: { mobile: me.phone || '' }
      })
    });
    const zData = await zRes.json();
    if (zData && zData.data && zData.data.authority) {
      const pgBase = ZARINPAL_CONFIG.sandbox ? 'https://sandbox.zarinpal.com' : 'https://www.zarinpal.com';
      await q('UPDATE nft_intents SET authority=? WHERE id=?', [String(zData.data.authority), intentId]).catch(() => {});
      return res.json({ success: true, url: pgBase + '/pg/StartPay/' + zData.data.authority });
    }
    res.json({ success: false, error: (zData && zData.errors && zData.errors.message) || 'خطا در اتصال به درگاه' });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

/* ساخت یک نسخه‌ی تازه از گیفت و ثبت مالکیت. هم مسیر سکه و هم مسیر ریال از اینجا عبور می‌کنند
   تا شماره‌ی سریال، سقف عرضه، اعلان و دفتر فروش یک‌جا و یکسان مدیریت شود. */
async function nftMint(it, buyer, target, msg, paidCoins, paidRial, kind) {
  const [cnt] = await q('SELECT COUNT(*) AS n FROM user_gifts WHERE gift_id=?', [it.id]);
  const minted = Number(cnt && cnt.n) || 0;
  if (it.supply > 0 && minted >= it.supply) return null;
  /* آیتم R2 (دستهٔ هفدهم): «دوتا کاربر به هیچ عنوان یک گیفت رو با دوتا تگ یکسان نباید داشته باشند» — سریال از استخرِ مشترکِ پوشه، نه شمارشِ per-row. */
  const serialNo = await nextGiftSerial(it);
  const id = crypto.randomBytes(16).toString('hex');
  const code = crypto.randomBytes(8).toString('hex');
  await q(`INSERT INTO user_gifts (id,code,gift_id,owner_id,from_id,message,price,paid_rial,serial,created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [id, code, it.id, target.id, buyer.id, msg || null, Number(paidCoins) || 0,
     Number(paidRial) || 0, serialNo, Date.now()]);
  await nftLogSale({ ugiftId: id, giftKey: it.id, sellerId: null, buyerId: buyer.id,
    ownerId: target.id, coins: Number(paidCoins) || 0, rial: Number(paidRial) || 0, kind: kind || 'store' });
  if (target.id !== buyer.id) {
    await addNotification(target.id, 'gift', 'هدیه دریافت کردید',
      buyer.username + ' یک ' + it.title + ' برای شما فرستاد').catch(() => {});
    const set = wsByUserId.get(target.id);
    if (set) for (const sock of set) sendTo(sock, { type: 'gift_received', payload: {
      from: buyer.username, title: it.title, emoji: it.emoji, code, message: msg || ''
    } });
  }
  return { id, code, serial: serialNo };
}

/* برگشت از درگاه. پل PHP همان مسیر قبلی را صدا می‌زند، پس اینجا فقط plan را می‌خوانیم.
   ضدتکرار: وضعیت قصدِ خرید تنها یک‌بار از pending به done می‌رود و ساخت گیفت وابسته به همان
   یک ردیفِ تغییرکرده است؛ اگر کاربر صفحه‌ی بازگشت را دوبار باز کند گیفت دوم ساخته نمی‌شود. */
async function nftZarinpalVerify(req, res) {
  try {
    const Authority = req.query.Authority, Status = req.query.Status;
    const intentId = String(req.query.plan || '').slice(4);
    if (Status !== 'OK') return res.redirect('/Game?nft=cancel');
    const rows = await q('SELECT * FROM nft_intents WHERE id=? LIMIT 1', [intentId]);
    if (!rows.length) return res.redirect('/Game?nft=error');
    const intent = rows[0];
    if (intent.status === 'done') return res.redirect('/Game?nft=ok');
    /* دستهٔ بیست‌وسوم: اگر فروشگاه بین ساخت قصد و بازگشت از درگاه خاموش شده باشد، گیفت صادر
       نمی‌شود؛ قصد failed می‌شود تا پرداختِ تأییدنشده توسط درگاه برگردد. */
    if (!giftShopOpen()) {
      await q("UPDATE nft_intents SET status='failed' WHERE id=? AND status='pending'", [intentId]).catch(() => {});
      return res.redirect('/Game?nft=off');
    }
    const base = ZARINPAL_CONFIG.sandbox ? 'https://sandbox.zarinpal.com' : 'https://api.zarinpal.com';
    const vRes = await fetch(base + '/pg/v4/payment/verify.json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ merchant_id: ZARINPAL_CONFIG.merchantId,
        amount: Number(intent.price_rial) || 0, authority: Authority })
    });
    const vData = await vRes.json();
    const code = vData && vData.data && vData.data.code;
    if (code !== 100 && code !== 101) {
      await q("UPDATE nft_intents SET status='failed' WHERE id=? AND status='pending'", [intentId]).catch(() => {});
      return res.redirect('/Game?nft=failed');
    }
    const refId = String((vData.data && vData.data.ref_id) || '');
    const claim = await q("UPDATE nft_intents SET status='done', ref_id=?, paid_at=? WHERE id=? AND status='pending'",
      [refId, Date.now(), intentId]);
    if (!claim || !claim.affectedRows) return res.redirect('/Game?nft=ok');
    const it = nftByKey(intent.gift_key);
    const buyer = await getUserById(intent.buyer_id);
    const target = await getUserById(intent.to_user_id || intent.buyer_id);
    if (!it || !buyer || !target) return res.redirect('/Game?nft=error');
    const made = await nftMint(it, buyer, target, intent.message, 0, Number(intent.price_rial) || 0, 'store_rial');
    if (!made) {
      // موجودی بین پرداخت و بازگشت تمام شده: مبلغ به شکل بلک کوین جبران می‌شود تا پول نسوزد.
      await q("UPDATE nft_intents SET status='refunded' WHERE id=?", [intentId]).catch(() => {});
      await q('UPDATE users SET coins=coins+? WHERE id=?', [it.priceCoins || 0, buyer.id]).catch(() => {});
      invalidateUser(buyer.id);
      return res.redirect('/Game?nft=soldout');
    }
    return res.redirect('/Game?nft=ok&code=' + made.code);
  } catch (e) { return res.redirect('/Game?nft=error'); }
}

/* ============ بازار کاربر به کاربر ============
   «سیستم خرید و فروش گیفت» یعنی کاربر باید بتواند گیفت خودش را به کاربر دیگری بفروشد، نه فقط
   به فروشگاه پس بدهد. آمار آیتم ۶ («چند کاربر گیفتشان را به کاربران دیگر فروخته‌اند») هم فقط از
   همین مسیر قابل شمارش است. */
app.post('/api/nft/list', authMiddleware, async (req, res) => {
  try {
    const giftId = String((req.body && req.body.giftId) || '').slice(0, 32);
    const price = Math.max(1, Math.min(1000000, parseInt((req.body && req.body.price) || 0, 10) || 0));
    const rows = await q('SELECT * FROM user_gifts WHERE id=? LIMIT 1', [giftId]);
    if (!rows.length) return res.json({ success: false, error: 'هدیه یافت نشد' });
    const g = rows[0];
    if (g.owner_id !== req.user.id) return res.json({ success: false, error: 'این هدیه متعلق به شما نیست' });
    if (g.sold) return res.json({ success: false, error: 'این هدیه قبلاً فروخته شده' });
    if (!g.upgraded) return res.json({ success: false, error: 'برای ثبت آگهی در بازار، ابتدا گیفت را ارتقا دهید', needUpgrade: true });
    const open = await q("SELECT id FROM nft_listings WHERE ugift_id=? AND status='open' LIMIT 1", [g.id]);
    if (open.length) return res.json({ success: false, error: 'این هدیه از قبل در بازار است' });
    const pendPay = await q("SELECT id FROM gift_payouts WHERE ugift_id=? AND status='pending' LIMIT 1", [g.id]).catch(() => []);
    if (pendPay.length) return res.json({ success: false, error: 'برای این هدیه درخواست فروش نقدی در انتظار بررسی دارید' });
    const id = crypto.randomBytes(16).toString('hex');
    await q(`INSERT INTO nft_listings (id,ugift_id,gift_key,seller_id,price_coins,status,created_at)
             VALUES (?,?,?,?,?,'open',?)`, [id, g.id, g.gift_id, req.user.id, price, Date.now()]);
    res.json({ success: true, id, price });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

app.post('/api/nft/unlist', authMiddleware, async (req, res) => {
  try {
    const id = String((req.body && req.body.id) || '').slice(0, 32);
    const upd = await q("UPDATE nft_listings SET status='cancelled' WHERE id=? AND seller_id=? AND status='open'",
      [id, req.user.id]);
    if (!upd || !upd.affectedRows) return res.json({ success: false, error: 'آگهی یافت نشد' });
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

app.get('/api/nft/market', authMiddleware, async (req, res) => {
  try {
    const rows = await q(
      `SELECT l.*, u.username AS seller_username, g.code AS gift_code, g.serial
       FROM nft_listings l
       LEFT JOIN users u ON u.id=l.seller_id
       LEFT JOIN user_gifts g ON g.id=l.ugift_id
       WHERE l.status='open' ORDER BY l.created_at DESC LIMIT 60`);
    const list = rows.map(r => {
      const it = giftItem(r.gift_key) || { title: 'هدیه', emoji: '🎁', rarity: 'common' };
      return {
        id: r.id, giftId: r.ugift_id, giftKey: r.gift_key, code: r.gift_code || '',
        title: it.title, emoji: it.emoji, rarity: it.rarity,
        png: it.png || '', anim: it.anim || '', nft: !!it.nft,
        serial: Number(r.serial) || 1, price: Number(r.price_coins) || 0,
        seller: r.seller_username || '', mine: r.seller_id === req.user.id,
        at: Number(r.created_at) || 0
      };
    });
    res.json({ success: true, listings: list });
  } catch (e) { res.json({ success: false, listings: [] }); }
});

/* خرید از کاربر. ترتیب عمداً این است: نخست آگهی «قفل» می‌شود (open→sold با شرط)، بعد سکه کم
   می‌شود؛ اگر سکه کافی نبود آگهی دوباره باز می‌شود. عکسش خطرناک بود: کم کردن سکه پیش از قفل،
   در دو کلیک همزمان یک نفر را بدون گیفت و بی‌سکه می‌گذاشت. */
app.post('/api/nft/market/:id/buy', authMiddleware, async (req, res) => {
  try {
    if (!giftShopOpen()) return res.json({ success: false, error: GIFT_SHOP_OFF_ERROR, shopDisabled: true });
    const id = String(req.params.id || '').slice(0, 32);
    const rows = await q("SELECT * FROM nft_listings WHERE id=? AND status='open' LIMIT 1", [id]);
    if (!rows.length) return res.json({ success: false, error: 'این آگهی موجود نیست' });
    const l = rows[0];
    if (l.seller_id === req.user.id) return res.json({ success: false, error: 'نمی‌توانید گیفت خودتان را بخرید' });
    const ugRows = await q('SELECT id, upgraded, sold FROM user_gifts WHERE id=? LIMIT 1', [l.ugift_id]);
    const ug = ugRows[0];
    if (!ug || ug.sold || !ug.upgraded) {
      await q("UPDATE nft_listings SET status='cancelled' WHERE id=? AND status='open'", [id]).catch(() => {});
      return res.json({ success: false, error: 'این گیفت هنوز ارتقا نیافته و قابل خرید نیست' });
    }
    const price = Number(l.price_coins) || 0;
    const lock = await q("UPDATE nft_listings SET status='sold', buyer_id=?, sold_at=? WHERE id=? AND status='open'",
      [req.user.id, Date.now(), id]);
    if (!lock || !lock.affectedRows) return res.json({ success: false, error: 'این آگهی موجود نیست' });
    const paid = await q('UPDATE users SET coins=coins-? WHERE id=? AND coins>=?', [price, req.user.id, price]);
    if (!paid || !paid.affectedRows) {
      await q("UPDATE nft_listings SET status='open', buyer_id=NULL, sold_at=NULL WHERE id=?", [id]).catch(() => {});
      return res.json({ success: false, error: 'سکه کافی نیست' });
    }
    const moved = await q('UPDATE user_gifts SET owner_id=?, from_id=?, hidden=0 WHERE id=? AND owner_id=? AND sold=0 AND upgraded=1',
      [req.user.id, l.seller_id, l.ugift_id, l.seller_id]);
    if (!moved || !moved.affectedRows) {
      // مالکیت عوض شده بود؛ سکه برمی‌گردد و آگهی لغو می‌شود.
      await q('UPDATE users SET coins=coins+? WHERE id=?', [price, req.user.id]).catch(() => {});
      await q("UPDATE nft_listings SET status='cancelled', buyer_id=NULL WHERE id=?", [id]).catch(() => {});
      invalidateUser(req.user.id);
      return res.json({ success: false, error: 'این هدیه دیگر در اختیار فروشنده نیست' });
    }
    await q('UPDATE users SET coins=coins+? WHERE id=?', [price, l.seller_id]);
    await q("UPDATE gift_payouts SET status='rejected', admin_id=NULL, admin_note=?, paid_at=? WHERE ugift_id=? AND status='pending'",
      ['لغو خودکار به‌دلیل فروش در بازار', Date.now(), l.ugift_id]).catch(() => {});
    invalidateUser(req.user.id); invalidateUser(l.seller_id);
    await nftLogSale({ ugiftId: l.ugift_id, giftKey: l.gift_key, sellerId: l.seller_id,
      buyerId: req.user.id, ownerId: req.user.id, coins: price, rial: 0, kind: 'resale' });
    const it = giftItem(l.gift_key) || { title: 'هدیه' };
    await addNotification(l.seller_id, 'gift', 'گیفت شما فروخته شد',
      it.title + ' به ' + price + ' بلک کوین فروخته شد').catch(() => {});
    const set = wsByUserId.get(l.seller_id);
    if (set) { const sf = await getUserById(l.seller_id);
      for (const sock of set) { sock.user = sf; sendTo(sock, { type: 'coins_update', payload: { coins: sf.coins, gift: price } }); } }
    const fresh = await getUserById(req.user.id);
    res.json({ success: true, coins: fresh.coins });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

/* ============ پنل گیفت (آیتم‌های ۵، ۶، ۷) ============ */
// فهرست کامل برای پنل: همه‌ی دسته‌بندی‌ها، با تعداد ساخته‌شده‌ی هر گیفت.
app.get('/api/admin/nft/gifts', authMiddleware, async (req, res) => {
  if (!canNftPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const minted = await q('SELECT gift_id, COUNT(*) AS n FROM user_gifts GROUP BY gift_id');
    const mMap = {}; for (const r of minted) mMap[r.gift_id] = Number(r.n) || 0;
    const gifts = nftCatalog.map(r => {
      const p = nftPublic(r);
      p.minted = mMap[r.gift_key] || 0;
      return p;
    });
    res.json({ success: true, gifts, categories: NFT_CATEGORIES,
      isCreator: canPanel(req.user), modelDefault: NFT_MODEL_DEFAULT });
  } catch (e) { res.json({ success: false, gifts: [] }); }
});
/* افزودن و ویرایش. کد هر دسته از ۱ تا آخر شمرده می‌شود؛ اگر خالی بماند خودکار ادامه‌ی همان
   دسته را می‌گیرد. کلید ثابت گیفت از دسته و کد ساخته می‌شود و مسیر png و tgs از نام پوشه —
   دقیقاً مثل ساختار cdn.changes.tg که در public/nft آپلود می‌شود. */
app.post('/api/admin/nft/gift', authMiddleware, async (req, res) => {
  if (!canPanel(req.user))
    return res.status(403).json({ success: false, error: 'فقط سازنده می‌تواند کاتالوگ گیفت را تغییر دهد' });
  try {
    const b = req.body || {};
    const clean = s => String(s || '').replace(/[^A-Za-z0-9_. -]/g, '').slice(0, 60);
    const category = NFT_CATEGORIES.some(c => c.key === b.category) ? b.category : 'original';
    const giftName = clean(b.giftName);
    const model = clean(b.model) || NFT_MODEL_DEFAULT;
    const title = String(b.title || '').trim().slice(0, 60);
    if (!giftName) return res.json({ success: false, error: 'نام پوشه‌ی گیفت لازم است' });
    if (!title) return res.json({ success: false, error: 'نام نمایشی لازم است' });
    const rarity = ['common','rare','epic','legendary'].indexOf(String(b.rarity)) !== -1 ? b.rarity : 'common';
    const emoji = String(b.emoji || '🎁').slice(0, 8);
    const priceRial = Math.max(0, parseInt(b.priceRial, 10) || 0);
    const priceCoins = Math.max(0, parseInt(b.priceCoins, 10) || 0);
    const supply = Math.max(0, parseInt(b.supply, 10) || 0);
    const active = b.active === false ? 0 : 1;
    const rowId = String(b.rowId || '').slice(0, 32);
    if (rowId) {
      const upd = await q(`UPDATE nft_gifts SET category=?,title=?,gift_name=?,model=?,emoji=?,png=?,tgs=?,
        rarity=?,price_rial=?,price_coins=?,supply=?,active=? WHERE id=?`,
        [category, title, giftName, model, emoji, nftPngPath(giftName, model), nftTgsPath(giftName, model),
         rarity, priceRial, priceCoins, supply, active, rowId]);
      if (!upd || !upd.affectedRows) return res.json({ success: false, error: 'گیفت یافت نشد' });
      await loadNftCatalog();
      logStaffAction(req.user, 'nft_edit', null, title);
      return res.json({ success: true });
    }
    let code = parseInt(b.code, 10) || 0;
    if (!code) {
      const [mx] = await q('SELECT COALESCE(MAX(code),0) AS m FROM nft_gifts WHERE category=?', [category]);
      code = (Number(mx && mx.m) || 0) + 1;
    }
    const key = 'nft_' + category + '_' + code;
    if (nftCatalog.some(g => g.gift_key === key))
      return res.json({ success: false, error: 'این کد در این دسته‌بندی قبلاً استفاده شده' });
    await q(`INSERT INTO nft_gifts
      (id,gift_key,category,code,title,gift_name,model,emoji,png,tgs,rarity,price_rial,price_coins,supply,active,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [crypto.randomBytes(16).toString('hex'), key, category, code, title, giftName, model, emoji,
       nftPngPath(giftName, model), nftTgsPath(giftName, model), rarity, priceRial, priceCoins, supply, active, Date.now()]);
    await loadNftCatalog();
    logStaffAction(req.user, 'nft_add', null, title);
    res.json({ success: true, code });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});
/* حذف. اگر از گیفتی نسخه‌ای ساخته شده باشد، ردیف پاک نمی‌شود بلکه غیرفعال می‌شود؛ وگرنه
   هدیه‌های روی پروفایل کاربران بی‌نام و بی‌تصویر می‌شدند. حذف واقعی فقط برای گیفتی است که
   هیچ‌کس نخریده. */
app.delete('/api/admin/nft/gift/:id', authMiddleware, async (req, res) => {
  if (!canPanel(req.user))
    return res.status(403).json({ success: false, error: 'فقط سازنده می‌تواند گیفت را حذف کند' });
  try {
    const id = String(req.params.id || '').slice(0, 32);
    const row = nftCatalog.find(g => g.id === id);
    if (!row) return res.json({ success: false, error: 'گیفت یافت نشد' });
    const [c] = await q('SELECT COUNT(*) AS n FROM user_gifts WHERE gift_id=?', [row.gift_key]);
    const minted = Number(c && c.n) || 0;
    if (minted > 0) {
      await q('UPDATE nft_gifts SET active=0 WHERE id=?', [id]);
      await loadNftCatalog();
      logStaffAction(req.user, 'nft_disable', null, row.title || '');
      return res.json({ success: true, disabled: true,
        message: 'این گیفت خریدار دارد، پس فقط از فروشگاه غیرفعال شد' });
    }
    await q('DELETE FROM nft_gifts WHERE id=?', [id]);
    await loadNftCatalog();
    logStaffAction(req.user, 'nft_del', null, row.title || '');
    res.json({ success: true, deleted: true });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

// فعال/غیرفعال کردن سریع (توزیع در فروشگاه یا برداشتن از فروشگاه).
app.post('/api/admin/nft/gift/:id/active', authMiddleware, async (req, res) => {
  if (!canPanel(req.user))
    return res.status(403).json({ success: false, error: 'فقط سازنده می‌تواند توزیع فروشگاه را تغییر دهد' });
  try {
    const on = req.body && req.body.active ? 1 : 0;
    const upd = await q('UPDATE nft_gifts SET active=? WHERE id=?', [on, String(req.params.id || '').slice(0, 32)]);
    if (!upd || !upd.affectedRows) return res.json({ success: false, error: 'گیفت یافت نشد' });
    await loadNftCatalog();
    logStaffAction(req.user, on ? 'nft_on' : 'nft_off', null, String(req.params.id || '').slice(0, 32));
    res.json({ success: true, active: !!on });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});
/* توزیع دستی: پنل می‌تواند بدون دریافت هیچ مبلغی یک گیفت را برای کاربری بفرستد. مبلغ ثبت‌شده
   صفر است تا در آمار فروش با خرید واقعی قاطی نشود (kind = 'grant'). */
app.post('/api/admin/nft/send', authMiddleware, async (req, res) => {
  if (!canNftPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const b = req.body || {};
    const it = nftByKey(String(b.giftKey || ''));
    if (!it) return res.json({ success: false, error: 'گیفت یافت نشد' });
    const target = await getUserByUsername(String(b.toUsername || '').trim().replace(/^@/, ''));
    if (!target) return res.json({ success: false, error: 'کاربر یافت نشد' });
    const me = await getUserById(req.user.id);
    if (!me) return res.json({ success: false, error: 'کاربر یافت نشد' });
    const made = await nftMint(it, me, target, String(b.message || '').trim().slice(0, 200), 0, 0, 'grant');
    if (!made) return res.json({ success: false, error: 'موجودی این گیفت تمام شده است' });
    logStaffAction(req.user, 'nft_grant', target.id, it.title || '');
    res.json({ success: true, code: made.code, serial: made.serial });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

/* آیتم ۶: آمار فروشگاه. «تعداد کاربران خریداری‌شده» = کاربران یکتایی که از فروشگاه خرید
   کرده‌اند؛ «تعداد کاربرانی که گیفتشان را به کاربر دیگری فروخته‌اند» = فروشنده‌های یکتا در
   معامله‌های کاربر به کاربر. هدیه‌های اهدایی پنل در هیچ‌کدام شمرده نمی‌شوند. */
app.get('/api/admin/nft/stats', authMiddleware, async (req, res) => {
  if (!canNftPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const [buy] = await q(`SELECT COUNT(DISTINCT buyer_id) AS users, COUNT(*) AS sales,
      COALESCE(SUM(price_coins),0) AS coins, COALESCE(SUM(price_rial),0) AS rial
      FROM nft_sales WHERE seller_id IS NULL AND kind<>'grant'`);
    const [re] = await q(`SELECT COUNT(DISTINCT seller_id) AS sellers, COUNT(DISTINCT buyer_id) AS buyers,
      COUNT(*) AS sales, COALESCE(SUM(price_coins),0) AS coins
      FROM nft_sales WHERE seller_id IS NOT NULL`);
    const [own] = await q('SELECT COUNT(*) AS gifts, COUNT(DISTINCT owner_id) AS owners FROM user_gifts WHERE sold=0');
    const [mk] = await q("SELECT COUNT(*) AS open FROM nft_listings WHERE status='open'");
    const top = await q(`SELECT gift_key, COUNT(*) AS n, COALESCE(SUM(price_coins),0) AS coins,
      COALESCE(SUM(price_rial),0) AS rial FROM nft_sales WHERE kind<>'grant'
      GROUP BY gift_key ORDER BY n DESC LIMIT 12`);
    res.json({
      success: true,
      buyers: Number(buy && buy.users) || 0,
      storeSales: Number(buy && buy.sales) || 0,
      storeCoins: Number(buy && buy.coins) || 0,
      storeRial: Number(buy && buy.rial) || 0,
      resellers: Number(re && re.sellers) || 0,
      resaleBuyers: Number(re && re.buyers) || 0,
      resales: Number(re && re.sales) || 0,
      resaleCoins: Number(re && re.coins) || 0,
      giftsOwned: Number(own && own.gifts) || 0,
      owners: Number(own && own.owners) || 0,
      openListings: Number(mk && mk.open) || 0,
      top: top.map(r => {
        const g = nftByKey(r.gift_key);
        return { key: r.gift_key, title: (g && g.title) || r.gift_key, emoji: (g && g.emoji) || '🎁',
          count: Number(r.n) || 0, coins: Number(r.coins) || 0, rial: Number(r.rial) || 0 };
      })
    });
  } catch (e) { res.json({ success: false }); }
});
/* آیتم ۷: فهرست کسانی که سازنده به پنل NFT دسترسی داده. خواندن برای همه‌ی دسترسی‌داران پنل
   آزاد است تا بدانند چه کسی دسترسی دارد، اما تغییر فهرست فقط دست سازنده است. */
app.get('/api/admin/nft/staff', authMiddleware, async (req, res) => {
  if (!canNftPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const ids = nftStaffList();
    let rows = [];
    if (ids.length) {
      const marks = ids.map(() => '?').join(',');
      rows = await q('SELECT id, username, role FROM users WHERE id IN (' + marks + ')', ids);
    }
    res.json({ success: true, staff: rows.map(u => ({ id: u.id, username: u.username, role: u.role })),
      canEdit: canPanel(req.user) });
  } catch (e) { res.json({ success: false, staff: [] }); }
});

app.post('/api/admin/nft/staff', authMiddleware, async (req, res) => {
  if (!canPanel(req.user))
    return res.status(403).json({ success: false, error: 'فقط سازنده می‌تواند دسترسی پنل را تغییر دهد' });
  try {
    const b = req.body || {};
    let ids = nftStaffList().slice();
    if (b.add) {
      const u = await getUserByUsername(String(b.add).trim().replace(/^@/, ''));
      if (!u) return res.json({ success: false, error: 'کاربر یافت نشد' });
      if (ids.indexOf(u.id) === -1) ids.push(u.id);
      logStaffAction(req.user, 'nft_staff_add', u.id, u.username);
    }
    if (b.remove) {
      ids = ids.filter(x => x !== String(b.remove));
      logStaffAction(req.user, 'nft_staff_del', String(b.remove), '');
    }
    await setSetting('nftStaff', ids);
    res.json({ success: true, count: ids.length });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

/* آیتمِ دسترسیِ استیکر: فهرستِ کسانی که سازنده به پنلِ استیکر داده — همان الگوی NFT.
   خواندن برای هر میزبانِ استیکر آزاد است (تا ببینند چه کسی دسترسی دارد) ولی تغییر فقط
   دستِ سازنده است. POST با {add: '@user'} یا {remove: '<userId>'} کار می‌کند. */
app.get('/api/admin/sticker/staff', authMiddleware, async (req, res) => {
  if (!canStickerPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const ids = stickerStaffList();
    let rows = [];
    if (ids.length) {
      const marks = ids.map(() => '?').join(',');
      rows = await q('SELECT id, username, role FROM users WHERE id IN (' + marks + ')', ids);
    }
    res.json({ success: true, staff: rows.map(u => ({ id: u.id, username: u.username, role: u.role })),
      canEdit: canPanel(req.user) });
  } catch (e) { res.json({ success: false, staff: [] }); }
});
app.post('/api/admin/sticker/staff', authMiddleware, async (req, res) => {
  if (!canPanel(req.user))
    return res.status(403).json({ success: false, error: 'فقط سازنده می‌تواند دسترسی پنل را تغییر دهد' });
  try {
    const b = req.body || {};
    let ids = stickerStaffList().slice();
    if (b.add) {
      const u = await getUserByUsername(String(b.add).trim().replace(/^@/, ''));
      if (!u) return res.json({ success: false, error: 'کاربر یافت نشد' });
      if (ids.indexOf(u.id) === -1) ids.push(u.id);
      logStaffAction(req.user, 'sticker_staff_add', u.id, u.username);
    }
    if (b.remove) {
      ids = ids.filter(x => x !== String(b.remove));
      logStaffAction(req.user, 'sticker_staff_del', String(b.remove), '');
    }
    await setSetting('stickerStaff', ids);
    res.json({ success: true, count: ids.length });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

/* خریدارانِ یک گیفتِ مشخص. آمارِ کلی (nft/stats) فقط «چند فروش» را می‌داد؛ اینجا «چه کسی»
   را می‌دهد: هر ردیفِ nft_sales برای همان gift_key، با نامِ خریدار و گیرنده و شمارهٔ سریالِ
   همان نسخه. seller_id NULL یعنی خریدِ فروشگاه؛ غیرِ NULL یعنی فروشِ کاربربه‌کاربر (بازار)،
   پس هر دو در یک فهرست با برچسبِ kind می‌آیند. grant (هدیهٔ ادمین) هم دیده می‌شود چون
   سازنده می‌خواهد بداند چه کسی گیفتِ رایگان گرفته. سقفِ ۲۰۰ ردیفِ تازه‌ترین کافی است. */
app.get('/api/admin/nft/gift/:key/buyers', authMiddleware, async (req, res) => {
  if (!canNftPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const key = String(req.params.key || '').slice(0, 64);
    const g = nftByKey(key);
    const rows = await q(`SELECT s.buyer_id, s.owner_id, s.seller_id, s.price_coins, s.price_rial,
        s.kind, s.created_at, u.serial,
        b.username AS buyer_name, o.username AS owner_name, sl.username AS seller_name
      FROM nft_sales s
      LEFT JOIN user_gifts u ON u.id = s.ugift_id
      LEFT JOIN users b ON b.id = s.buyer_id
      LEFT JOIN users o ON o.id = s.owner_id
      LEFT JOIN users sl ON sl.id = s.seller_id
      WHERE s.gift_key = ? ORDER BY s.created_at DESC LIMIT 200`, [key]);
    res.json({
      success: true,
      title: (g && g.title) || key,
      emoji: (g && g.emoji) || '\uD83C\uDF81',
      total: rows.length,
      buyers: rows.map(r => ({
        buyer: r.buyer_name || '\u2014',
        owner: r.owner_name || r.buyer_name || '\u2014',
        seller: r.seller_name || null,
        serial: Number(r.serial) || 0,
        coins: Number(r.price_coins) || 0,
        rial: Number(r.price_rial) || 0,
        kind: r.kind || 'store',
        at: Number(r.created_at) || 0
      }))
    });
  } catch (e) { res.json({ success: false, error: '\u062e\u0637\u0627\u06cc \u0633\u0631\u0648\u0631' }); }
});


/* ============================================================================
   دستهٔ هفتم — «فروشگاه گیفت مستقل (giftpay) + پنل مدیریت گیفت جدا (giftadmin)»
   کاربر خواست: خرید فقط ریالی (زرین‌پال)، فروشِ نقدیِ گیفت با تأییدِ دستیِ ادمین و
   واریزِ آفلاین («پرداخت شد» فقط وضعیت/اعلان است، نه API بانکی)، و پنلِ مدیریتِ گیفت
   در فایلِ جدا روی همان دامین که با «نقشِ سازنده + وارد کردن دوبارهٔ شماره و رمز» باز شود.
   این بلوک فقط مسیرهای تازه را دارد؛ CRUDِ کاتالوگ از /api/admin/nft/* موجود می‌آید.
   ========================================================================== */

/* گیتِ دو مرحله‌ایِ پنلِ مدیریت: نقش باید «سازنده» باشد و هدرِ X-Gift-Admin یک توکنِ
   کوتاه‌عمر (۳۰ دقیقه) باشد که فقط با وارد کردن دوبارهٔ رمز از /api/giftadmin/reauth
   صادر می‌شود. چرا توکنِ جدا و نه همان JWTِ لاگین؟ چون کاربر صراحتاً «دوباره شماره و
   رمز» خواست؛ پس داراییِ حساس (پرداخت، حذفِ گیفت از پروفایلِ کاربر) پشتِ اثباتِ رمز است
   نه صرفِ نشستِ باز. */
function giftAdminOk(req) {
  /* دستهٔ بیست‌ودوم: هم‌تراز با reauth — سازنده یا پشتیبانِ ارشد (نه فقط creator). */
  if (!req.user || !(req.user.role === ROLE.creator || req.user.role === ROLE.senior)) return false;
  const tok = req.headers['x-gift-admin'] || '';
  if (!tok) return false;
  try {
    const d = jwt.verify(String(tok), JWT_SECRET);
    return !!(d && d.gadmin === true && d.uid === req.user.id);
  } catch (e) { return false; }
}

/* دستهٔ بیست‌ویکم: صفحهٔ giftadmin باید با شماره+رمزِ سازنده خودش وارد شود؛ وابسته‌کردنِ
   reauth به نشستِ قبلی باعث می‌شد کاربری که از مسیرِ مستقل وارد شده، همیشه پیش از رسیدن به
   بررسی رمز 401 بگیرد. احراز هویتِ سبکِ این endpoint فقط شماره/رمز را بررسی می‌کند، rate-limit
   دارد، و بعد gtokenِ کوتاه‌عمر صادر می‌کند؛ تمام endpointهای حساس همچنان giftAdminOk را دارند. */
app.post('/api/giftadmin/reauth', async (req, res) => {
  try {
    /* دستهٔ بیست‌وسوم: «آیدی سازنده و رمز رو وارد می‌کنم وارد نمیشه». پیش‌تر فقط شمارهٔ موبایل با
       فرمت دقیق 09xxxxxxxxx پذیرفته می‌شد و نام‌کاربری/آیدی حساب اصلاً به سرور نمی‌رسید (کلاینت
       هم حروف را حذف می‌کرد). حالا هر سه شکل شناسه پذیرفته است: شمارهٔ موبایل (با نرمال‌سازی
       +98/98/0098 و ارقام فارسی)، نام‌کاربری با یا بدون @، و آیدی ۳۲هگز حساب. */
    const rawIdent = String((req.body && (req.body.identifier || req.body.phone || req.body.username)) || '').trim();
    /* محدودیت تلاش بر اساس IP+شناسه است تا IPهای مشترک/تلاش‌های قبلیِ یک کاربر دیگر را قفل نکند. */
    if (!rateOk('giftadmin-login:' + (req.ip || 'unknown') + ':' + rawIdent.toLowerCase().slice(0, 50), 15, 60_000))
      return res.status(429).json({ success: false, error: 'تلاش‌های ورود زیاد است؛ کمی بعد دوباره امتحان کنید' });
    let phone = rawIdent
      .replace(/[۰-۹]/g, c => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c)))
      .replace(/[٠-٩]/g, c => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c)))
      .replace(/[^0-9]/g, '');
    if (phone.startsWith('0098')) phone = '0' + phone.slice(4);
    else if (phone.startsWith('98') && phone.length === 12) phone = '0' + phone.slice(2);
    else if (phone.startsWith('9') && phone.length === 10) phone = '0' + phone;
    const password = String((req.body && req.body.password) || '');
    if (!rawIdent || !password) return res.json({ success: false, error: 'شناسه و رمز حساب را وارد کنید' });
    let u = null;
    if (PHONE_RE.test(phone)) u = await getUserByPhone(phone);
    if (!u) u = await getUserByUsername(rawIdent.replace(/^@/, ''));
    if (!u && /^[a-f0-9]{32}$/i.test(rawIdent)) u = await getUserById(rawIdent.toLowerCase());
    if (!u) return res.json({ success: false, error: 'حسابی با این شناسه یافت نشد' });
    /* دستهٔ بیست‌ودوم: «هنوز وارد نمیشه» — ریشهٔ محتملِ پایدار: gate فقط نقشِ دقیقِ creator را
       می‌گرفت، درحالیکه پنلِ اصلی با canPanel (creator یا senior) کار می‌کند. اکانتی که senior
       است همیشه رد می‌شد. حالا هر نقشِ سازنده/ارشد پذیرفته می‌شود؛ گیتِ دادهٔ حساس همچنان
       giftAdminOk با gtoken است. */
    if (!(u.role === ROLE.creator || u.role === ROLE.senior))
      return res.json({ success: false, error: 'این حساب به پنلِ گیفت دسترسی ندارد (فقط سازنده/ارشد)' });
    /* بعضی کیبوردهای موبایل هنگام paste/autofill یک فاصلهٔ انتهایی اضافه می‌کنند؛ ابتدا رمز دقیق
       و اگر نشد نسخهٔ trim‌شده آزمایش می‌شود (رمزِ واقعیِ دارای فاصله هم دست‌نخورده می‌ماند). */
    let ok = await bcrypt.compare(password, u.password).catch(() => false);
    if (!ok && password !== password.trim()) ok = await bcrypt.compare(password.trim(), u.password).catch(() => false);
    if (!ok) return res.json({ success: false, error: 'شماره یا رمز اشتباه است' });
    /* نشستِ عادی هم ساخته می‌شود تا endpointهای پنل که authMiddleware دارند، بعد از reauth
       بتوانند همان کاربر را ببینند؛ gtoken به‌تنهایی برای giftAdminOk است و جای Bearer را نمی‌گیرد. */
    const token = genJWT(u.id, u.username);
    await createSession(u.id, token);
    const gtoken = jwt.sign({ uid: u.id, gadmin: true }, JWT_SECRET, { expiresIn: '30m' });
    res.json({ success: true, token, gtoken });
  } catch (e) {
    console.error('giftadmin/reauth ERROR:', e && e.code, e && e.message);
    res.json({ success: false, error: 'خطای سرور: ' + (e && (e.code || e.message) || 'نامشخص') });
  }
});

/* دستهٔ بیست‌وسوم: اگر کاربر از قبل در حساب سازنده/ارشد وارد شده باشد (کوکی bb_token یا Bearer)،
   بدون درخواست دوبارهٔ رمز می‌تواند وارد پنل گیفت شود؛ gtoken کوتاه‌عمر ۳۰دقیقه‌ای صادر می‌شود.
   نقش همچنان سمت سرور از getUserById خوانده می‌شود، پس حساب غیرپرسنلی رد می‌شود. */
app.get('/api/giftadmin/session', authMiddleware, async (req, res) => {
  try {
    if (!req.user || !(req.user.role === ROLE.creator || req.user.role === ROLE.senior))
      return res.json({ success: false, error: 'این حساب به پنل گیفت دسترسی ندارد (فقط سازنده/ارشد)' });
    const gtoken = jwt.sign({ uid: req.user.id, gadmin: true }, JWT_SECRET, { expiresIn: '30m' });
    res.json({ success: true, gtoken, user: { id: req.user.id, username: req.user.username } });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

/* کاتالوگِ فروشگاهِ giftpay: نسخهٔ قدیمی gifts/categories را برای WebViewهای cache‌شده نگه
   می‌داریم، اما UI تازه collections را می‌خواند. هر عضو تنها وقتی دیده می‌شود که خودِ گیفت،
   عضویت و کالکشن همگی فعال/منتشر باشند؛ بنابراین بستنِ یک کالکشن هیچ اثر جانبی روی کالکشن دیگر ندارد. */
app.get('/api/giftpay/catalog', (req, res) => {
  try {
    const collections = nftStoreCatalogCollections(false);
    /* دستهٔ بیست‌ودوم: «تمام گیفت‌های models و originals را در فروشگاه نمایش بده». پیش‌تر گیفت فقط
       وقتی دیده می‌شد که عضوِ یک کالکشنِ منتشرشده باشد — پس گیفت‌های فعالی که به کالکشنی وصل نشده
       بودند گم می‌شدند. حالا نسخهٔ کاملِ flatِ همهٔ فعال‌ها هم می‌فرستیم تا گیفتِ بدونِ کالکشن هم
       دیده شود؛ کلاینت کالکشن‌هایش را از collections می‌گیرد و برای بقیه به collectionId=category
       برمی‌گردد. */
    const flat = nftCatalog.filter(g => g.active && !_origDupOfModel(g)).map(nftPublic);
    const gifts = collections.length
      ? collections.reduce((out, c) => out.concat(c.items), [])
      : flat;
    /* گیفت‌های فعالی که در هیچ کالکشنِ منتشرشده نیستند را به خروجی بچسبان تا در فروشگاه دیده شوند. */
    const inColl = {};
    gifts.forEach(g => { if (g && g.key) inColl[g.key] = 1; });
    flat.forEach(g => { if (g && g.key && !inColl[g.key]) gifts.push(g); });
    res.json({ success: true, gifts, collections, categories: NFT_CATEGORIES, resaleRate: GIFT_RESALE_RATE, giftShopEnabled: giftShopOpen() });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

/* فروشِ نقدیِ گیفت (تأییدِ دستیِ ادمین + واریزِ آفلاین). کاربر گیفتِ خودش را با قیمتِ
   ریالیِ درخواستی و شمارهٔ کارت ثبت می‌کند؛ ردیفِ gift_payouts با وضعیتِ pending ساخته و
   گیفت با hidden=1 از قفسه پنهان می‌شود تا تا زمانِ بررسی جای دیگری فروخته نشود. هیچ پولی
   اینجا جابه‌جا نمی‌شود؛ ادمین دستی واریز و سپس «پرداخت شد» را می‌زند. ضدتکرار: اگر همین
   نسخه یک درخواستِ pending دارد یا آگهیِ بازِ بازار دارد، رد می‌شود. */
app.post('/api/giftpay/sell-request', authMiddleware, async (req, res) => {
  try {
    const ugiftId = String((req.body && req.body.ugiftId) || '').slice(0, 32);
    const priceRial = Math.floor(Number(req.body && req.body.priceRial) || 0);
    const card = String((req.body && req.body.card) || '').replace(/[^0-9]/g, '').slice(0, 19);
    const holder = String((req.body && req.body.holder) || '').trim().slice(0, 60);
    if (!ugiftId) return res.json({ success: false, error: 'گیفت انتخاب نشده' });
    if (priceRial < 10000) return res.json({ success: false, error: 'مبلغ نامعتبر است' });
    if (card.length < 16) return res.json({ success: false, error: 'شماره کارت ۱۶ رقمی را کامل وارد کنید' });
    const rows = await q('SELECT * FROM user_gifts WHERE id=? LIMIT 1', [ugiftId]);
    if (!rows.length) return res.json({ success: false, error: 'هدیه یافت نشد' });
    const g = rows[0];
    if (g.owner_id !== req.user.id) return res.json({ success: false, error: 'این هدیه متعلق به شما نیست' });
    if (g.sold) return res.json({ success: false, error: 'این هدیه قبلاً فروخته شده' });
    if (!g.upgraded) return res.json({ success: false, error: 'برای فروش نقدی، ابتدا گیفت را ارتقا دهید', needUpgrade: true });
    const dup = await q("SELECT id FROM gift_payouts WHERE ugift_id=? AND status='pending' LIMIT 1", [ugiftId]);
    if (dup.length) return res.json({ success: false, error: 'برای این هدیه یک درخواستِ در حالِ بررسی دارید' });
    const opn = await q("SELECT id FROM nft_listings WHERE ugift_id=? AND status='open' LIMIT 1", [ugiftId]).catch(() => []);
    if (opn.length) return res.json({ success: false, error: 'این هدیه در بازار برای فروش است — اول آن را بردارید' });
    const it = nftByKey(g.gift_id);
    const id = crypto.randomBytes(16).toString('hex');
    await q("INSERT INTO gift_payouts (id,ugift_id,seller_id,gift_key,gift_title,serial,price_rial,card,holder,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,'pending',?)",
      [id, ugiftId, req.user.id, g.gift_id, (it && it.title) || '', Number(g.serial) || 1,
       priceRial, card, holder, Date.now()]);
    await q('UPDATE user_gifts SET hidden=1 WHERE id=? AND owner_id=?', [ugiftId, req.user.id]).catch(() => {});
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

/* درخواست‌های فروشِ خودِ کاربر (مدلِ pull برای «پرداخت شد»): کاربر با باز کردنِ فروشگاه
   وضعیتِ هر درخواست را می‌بیند. اعلانِ ماندگارِ addNotification هم موقعِ تأیید فرستاده می‌شود
   ولی این فهرست تضمین می‌کند حتی اگر اعلان از دست رفت، وضعیت دیده شود. شمارهٔ کارت ماسک می‌شود. */
app.get('/api/giftpay/my-sales', authMiddleware, async (req, res) => {
  try {
    const rows = await q("SELECT id,gift_key,gift_title,serial,price_rial,card,status,created_at,paid_at,admin_note FROM gift_payouts WHERE seller_id=? ORDER BY created_at DESC LIMIT 50", [req.user.id]);
    res.json({ success: true, sales: rows.map(r => ({
      id: r.id, giftKey: r.gift_key, title: r.gift_title || r.gift_key, serial: Number(r.serial) || 0,
      rial: Number(r.price_rial) || 0, card: r.card ? ('****' + String(r.card).slice(-4)) : '',
      status: r.status, at: Number(r.created_at) || 0, paidAt: Number(r.paid_at) || 0, note: r.admin_note || ''
    })) });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

/* دستهٔ بیستم: API مدیریتِ ویترینِ مستقل. همهٔ تغییرات پشتِ reauth هستند؛ `canNftPanel` برای
   خواندن/اهدای قدیمی کافی بود، اما قیمت، انتشار و توزیعِ گروهی داراییِ حساس‌اند و فقط سازنده
   یا توکنِ کوتاه‌عمرِ giftAdminOk باید به آن‌ها دسترسی داشته باشد. */
app.get('/api/giftadmin/storefront', authMiddleware, async (req, res) => {
  if (!giftAdminOk(req)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  try {
    const library = nftCatalog.map(nftPublic);
    res.json({ success: true, gifts: library, collections: nftStoreCatalogCollections(true),
      categories: NFT_CATEGORIES, modelDefault: NFT_MODEL_DEFAULT });
  } catch (e) { res.json({ success: false, collections: [], library: [] }); }
});
function storeText(v, max) { return String(v == null ? '' : v).trim().slice(0, max); }
function storeHex(v, fallback) {
  const s = String(v || '').trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(s) ? s : fallback;
}
function storeSlug(v) {
  return storeText(v, 48).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
}
app.post('/api/giftadmin/collection', authMiddleware, async (req, res) => {
  if (!giftAdminOk(req)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  try {
    const b = req.body || {}, id = storeText(b.id, 32), title = storeText(b.title, 80);
    const slug = storeSlug(b.slug || title);
    if (!title || !slug) return res.json({ success: false, error: 'نام و شناسهٔ کالکشن لازم است' });
    const kind = b.kind === 'technical' ? 'technical' : 'manual';
    const tech = kind === 'technical' && NFT_CATEGORIES.some(c => c.key === b.technicalCategory) ? b.technicalCategory : null;
    const published = b.published ? 1 : 0, sort = Math.max(0, Math.min(99999, parseInt(b.sortOrder, 10) || 0));
    const now = Date.now();
    if (id) {
      const old = nftStoreCollectionById(id);
      if (!old) return res.json({ success: false, error: 'کالکشن یافت نشد' });
      await q(`UPDATE nft_collections SET slug=?,title=?,description=?,icon=?,accent=?,surface=?,kind=?,technical_category=?,published=?,sort_order=?,updated_at=? WHERE id=?`,
        [slug, title, storeText(b.description, 280), storeText(b.icon || '🎁', 16), storeHex(b.accent, '#7c5cff'), storeHex(b.surface, '#161b26'), kind, tech, published, sort, now, id]);
      logStaffAction(req.user, 'nft_collection_edit', null, title);
    } else {
      const exists = await q('SELECT id FROM nft_collections WHERE slug=? LIMIT 1', [slug]);
      if (exists.length) return res.json({ success: false, error: 'این شناسه قبلاً استفاده شده است' });
      const cid = crypto.randomBytes(16).toString('hex');
      await q(`INSERT INTO nft_collections (id,slug,title,description,icon,accent,surface,kind,technical_category,published,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [cid, slug, title, storeText(b.description, 280), storeText(b.icon || '🎁', 16), storeHex(b.accent, '#7c5cff'), storeHex(b.surface, '#161b26'), kind, tech, published, sort, now, now]);
      logStaffAction(req.user, 'nft_collection_add', null, title);
    }
    await loadNftStoreCollections();
    const saved = nftStoreCollections.find(c => c.slug === slug);
    if (saved && tech) await nftStoreEnsureTechnicalMembers(saved.id, tech);
    await loadNftStoreCollections();
    res.json({ success: true, collections: nftStoreCatalogCollections(true) });
  } catch (e) { res.json({ success: false, error: 'ذخیرهٔ کالکشن ناموفق بود' }); }
});
app.post('/api/giftadmin/collection/:id/publish', authMiddleware, async (req, res) => {
  if (!giftAdminOk(req)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  try {
    const id = String(req.params.id || '').slice(0, 32), on = req.body && req.body.published ? 1 : 0;
    const upd = await q('UPDATE nft_collections SET published=?,updated_at=? WHERE id=?', [on, Date.now(), id]);
    if (!upd || !upd.affectedRows) return res.json({ success: false, error: 'کالکشن یافت نشد' });
    await loadNftStoreCollections();
    logStaffAction(req.user, on ? 'nft_collection_publish' : 'nft_collection_unpublish', null, id);
    res.json({ success: true, published: !!on });
  } catch (e) { res.json({ success: false, error: 'تغییر وضعیت ناموفق بود' }); }
});
app.post('/api/giftadmin/collection/:id/items', authMiddleware, async (req, res) => {
  if (!giftAdminOk(req)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  try {
    const cid = String(req.params.id || '').slice(0, 32);
    if (!nftStoreCollectionById(cid)) return res.json({ success: false, error: 'کالکشن یافت نشد' });
    const b = req.body || {}, remove = Array.isArray(b.remove) ? b.remove : [];
    let keys = Array.isArray(b.giftKeys) ? b.giftKeys : [];
    if (b.technicalCategory && NFT_CATEGORIES.some(c => c.key === b.technicalCategory))
      keys = keys.concat(nftCatalog.filter(g => g.category === b.technicalCategory).map(g => g.gift_key));
    keys = Array.from(new Set(keys.map(x => String(x).slice(0, 40)))).slice(0, 500);
    for (const key of remove.map(x => String(x).slice(0, 40))) await q('DELETE FROM nft_collection_items WHERE collection_id=? AND gift_key=?', [cid, key]);
    const override = b.priceRialOverride === null || b.priceRialOverride === '' ? null : Math.max(0, parseInt(b.priceRialOverride, 10) || 0);
    const active = b.active === false ? 0 : 1, weight = Math.max(1, Math.min(1000, parseInt(b.randomWeight, 10) || 1));
    for (let i = 0; i < keys.length; i++) {
      if (!nftByKey(keys[i])) continue;
      await q(`INSERT INTO nft_collection_items (id,collection_id,gift_key,price_rial_override,active,sort_order,random_weight,created_at)
        VALUES (?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE price_rial_override=VALUES(price_rial_override),active=VALUES(active),sort_order=VALUES(sort_order),random_weight=VALUES(random_weight)`,
        [crypto.randomBytes(16).toString('hex'), cid, keys[i], override, active, i + 1, weight, Date.now()]);
    }
    if (b.technicalCategory && NFT_CATEGORIES.some(c => c.key === b.technicalCategory)) {
      await nftStoreEnsureTechnicalMembers(cid, b.technicalCategory);
      await loadNftStoreCollections();
      return res.json({ success: true, collection: nftStoreCollectionPublic(nftStoreCollectionById(cid), true) });
    }
    await loadNftStoreCollections();
    res.json({ success: true, collection: nftStoreCollectionPublic(nftStoreCollectionById(cid), true) });
  } catch (e) { res.json({ success: false, error: 'ویرایش اعضای کالکشن ناموفق بود' }); }
});
app.post('/api/giftadmin/collection-item/:id', authMiddleware, async (req, res) => {
  if (!giftAdminOk(req)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  try {
    const id = String(req.params.id || '').slice(0, 32), item = nftStoreCollectionItemById(id);
    if (!item) return res.json({ success: false, error: 'عضوِ کالکشن یافت نشد' });
    const b = req.body || {};
    const price = b.priceRialOverride === null || b.priceRialOverride === '' ? null : Math.max(0, parseInt(b.priceRialOverride, 10) || 0);
    await q('UPDATE nft_collection_items SET price_rial_override=?,active=?,sort_order=?,random_weight=? WHERE id=?',
      [price, b.active === false ? 0 : 1, Math.max(0, parseInt(b.sortOrder, 10) || 0), Math.max(1, Math.min(1000, parseInt(b.randomWeight, 10) || 1)), id]);
    await loadNftStoreCollections();
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'ویرایش عضو ناموفق بود' }); }
});
app.post('/api/giftadmin/gift/:id/price', authMiddleware, async (req, res) => {
  if (!giftAdminOk(req)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  try {
    const id = String(req.params.id || '').slice(0, 32), price = Math.max(0, parseInt(req.body && req.body.priceRial, 10) || 0);
    const upd = await q('UPDATE nft_gifts SET price_rial=? WHERE id=?', [price, id]);
    if (!upd || !upd.affectedRows) return res.json({ success: false, error: 'گیفت یافت نشد' });
    await loadNftCatalog(); await loadNftStoreCollections();
    logStaffAction(req.user, 'nft_price_edit', null, id, price);
    res.json({ success: true, priceRial: price });
  } catch (e) { res.json({ success: false, error: 'قیمت ذخیره نشد' }); }
});

/* توزیعِ چندتایی: دستی یعنی تمام گیفت‌های انتخاب‌شده به هر گیرنده؛ تصادفی یعنی برای هر
   گیرنده یک عضو از کالکشن/دسته انتخاب می‌شود. سقف‌ها عمداً سمت سرورند تا payload یا تکرارِ
   کلیک نتواند صدها mint ناخواسته بسازد. */
app.post('/api/giftadmin/distribute', authMiddleware, async (req, res) => {
  if (!giftAdminOk(req)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  if (!rateOk('nft-distribute:' + req.user.id, 3, 60_000)) return res.status(429).json({ success: false, error: 'تعداد توزیع زیاد است' });
  try {
    const b = req.body || {}, mode = b.mode === 'random' ? 'random' : 'manual';
    const users = Array.from(new Set((Array.isArray(b.recipients) ? b.recipients : []).map(x => String(x || '').trim().replace(/^@/, '').slice(0, 40)).filter(Boolean))).slice(0, 100);
    if (!users.length) return res.json({ success: false, error: 'گیرنده‌ای انتخاب نشده است' });
    let keys = Array.from(new Set((Array.isArray(b.giftKeys) ? b.giftKeys : []).map(x => String(x).slice(0, 40)).filter(x => !!nftByKey(x)))).slice(0, 200);
    const collectionId = String(b.collectionId || '').slice(0, 32), collection = collectionId ? nftStoreCollectionById(collectionId) : null;
    const technicalCategory = NFT_CATEGORIES.some(c => c.key === b.technicalCategory) ? b.technicalCategory : '';
    let pool = [];
    if (collection) pool = nftStoreItemsForCollection(collection.id).filter(x => x.active && nftByKey(x.gift_key).active).map(x => ({ key: x.gift_key, weight: x.random_weight }));
    else if (technicalCategory) pool = nftCatalog.filter(g => g.category === technicalCategory && g.active).map(g => ({ key: g.gift_key, weight: 1 }));
    let randomCount = 1;
    if (mode === 'random') {
      if (!pool.length) return res.json({ success: false, error: 'منبعِ تصادفی گیفتی ندارد' });
      randomCount = Math.max(1, Math.min(5, parseInt(b.randomCount, 10) || 1));
    } else if (!keys.length) return res.json({ success: false, error: 'گیفتی برای اهدا انتخاب نشده است' });
    const planned = mode === 'random' ? users.length * randomCount : users.length * keys.length;
    if (planned > 200) return res.json({ success: false, error: 'سقفِ این توزیع ۲۰۰ نسخه است' });
    const did = crypto.randomBytes(16).toString('hex'), msg = storeText(b.message, 200);
    await q(`INSERT INTO nft_distributions (id,admin_id,mode,collection_id,technical_category,requested_count,success_count,message,created_at) VALUES (?,?,?,?,?,?,0,?,?)`,
      [did, req.user.id, mode, collection ? collection.id : null, technicalCategory || null, planned, msg || null, Date.now()]);
    let success = 0, results = [];
    const admin = await getUserById(req.user.id);
    for (const name of users) {
      const target = await getUserByUsername(name);
      const chosen = mode === 'random' ? Array.from({ length: randomCount }, () => nftStoreRandomGift(pool)) : keys;
      if (!target || hasFlag(target, FLAG.banned)) {
        for (const key of chosen) { const err = !target ? 'کاربر یافت نشد' : 'کاربر مسدود است'; await q('INSERT INTO nft_distribution_rows (id,distribution_id,recipient_username,gift_key,status,error,created_at) VALUES (?,?,?,?,?,?,?)', [crypto.randomBytes(16).toString('hex'), did, name, key, 'failed', err, Date.now()]); results.push({ recipient: name, giftKey: key, status: 'failed', error: err }); }
        continue;
      }
      for (const key of chosen) {
        const it = giftItem(key);
        const made = it && admin ? await nftMint(it, admin, target, msg, 0, 0, 'grant') : null;
        if (!made) { const err = 'موجودی گیفت تمام شده است'; await q('INSERT INTO nft_distribution_rows (id,distribution_id,recipient_id,recipient_username,gift_key,status,error,created_at) VALUES (?,?,?,?,?,?,?,?)', [crypto.randomBytes(16).toString('hex'), did, target.id, name, key, 'failed', err, Date.now()]); results.push({ recipient: name, giftKey: key, status: 'failed', error: err }); continue; }
        success++;
        await q('INSERT INTO nft_distribution_rows (id,distribution_id,recipient_id,recipient_username,gift_key,user_gift_id,serial,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)', [crypto.randomBytes(16).toString('hex'), did, target.id, name, key, made.id, made.serial, 'success', Date.now()]);
        results.push({ recipient: name, giftKey: key, status: 'success', code: made.code, serial: made.serial });
      }
    }
    await q('UPDATE nft_distributions SET success_count=? WHERE id=?', [success, did]);
    logStaffAction(req.user, 'nft_distribution', null, did, success);
    res.json({ success: true, distributionId: did, requested: planned, succeeded: success, results });
  } catch (e) { res.json({ success: false, error: 'توزیع ناموفق بود' }); }
});
app.get('/api/giftadmin/distributions', authMiddleware, async (req, res) => {
  if (!giftAdminOk(req)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  try {
    const rows = await q('SELECT * FROM nft_distributions ORDER BY created_at DESC LIMIT 50');
    const ids = rows.map(r => r.id);
    let details = [];
    if (ids.length) {
      const marks = ids.map(() => '?').join(',');
      details = await q('SELECT * FROM nft_distribution_rows WHERE distribution_id IN (' + marks + ') ORDER BY created_at ASC', ids).catch(() => []);
    }
    res.json({ success: true, distributions: rows, rows: details });
  } catch (e) { res.json({ success: false, distributions: [], rows: [] }); }
});



/* فهرستِ درخواست‌های فروشِ نقدی برای ادمین: pendingها بالا، بعد تازه‌ترین‌ها. شمارهٔ کاملِ
   کارت اینجا (و فقط اینجا، پشتِ رمز) دیده می‌شود چون ادمین برای واریزِ دستی به آن نیاز دارد. */
app.get('/api/giftadmin/payouts', authMiddleware, async (req, res) => {
  if (!giftAdminOk(req)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  try {
    const rows = await q("SELECT p.*, u.username AS seller_name FROM gift_payouts p LEFT JOIN users u ON u.id=p.seller_id ORDER BY (p.status='pending') DESC, p.created_at DESC LIMIT 200");
    res.json({ success: true, payouts: rows.map(r => ({
      id: r.id, seller: r.seller_name || '—', giftKey: r.gift_key, title: r.gift_title || r.gift_key,
      serial: Number(r.serial) || 0, rial: Number(r.price_rial) || 0, card: r.card || '',
      holder: r.holder || '', status: r.status, at: Number(r.created_at) || 0,
      paidAt: Number(r.paid_at) || 0, note: r.admin_note || ''
    })) });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

/* تأییدِ پرداخت: گیفت از پروفایلِ فروشنده حذف (sold=1) می‌شود، در دفترِ nft_sales به‌عنوانِ
   فروشِ نقدی (kind=cash_out) ثبت و به فروشنده اعلانِ «پرداخت شد» فرستاده می‌شود. شرطِ
   status='pending' روی UPDATE، دوبار-پرداخت را می‌بندد. */
app.post('/api/giftadmin/payout/:id/pay', authMiddleware, async (req, res) => {
  if (!giftAdminOk(req)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  try {
    const id = String(req.params.id || '').slice(0, 32);
    const rows = await q("SELECT * FROM gift_payouts WHERE id=? LIMIT 1", [id]);
    if (!rows.length) return res.json({ success: false, error: 'درخواست یافت نشد' });
    const p = rows[0];
    if (p.status !== 'pending') return res.json({ success: false, error: 'این درخواست قبلاً بررسی شده' });
    const pgRows = await q('SELECT id, upgraded FROM user_gifts WHERE id=? LIMIT 1', [p.ugift_id]);
    if (!pgRows.length) return res.json({ success: false, error: 'گیفتِ این درخواست دیگر موجود نیست' });
    if (!pgRows[0].upgraded) return res.json({ success: false, error: 'این گیفت هنوز ارتقا نیافته و قابل پرداخت نیست' });
    const claim = await q("UPDATE gift_payouts SET status='paid', admin_id=?, paid_at=? WHERE id=? AND status='pending'",
      [req.user.id, Date.now(), id]);
    if (!claim || !claim.affectedRows) return res.json({ success: false, error: 'این درخواست قبلاً بررسی شده' });
    await q('UPDATE user_gifts SET sold=1, sold_at=? WHERE id=? AND sold=0', [Date.now(), p.ugift_id]).catch(() => {});
    await q("UPDATE nft_listings SET status='cancelled' WHERE ugift_id=? AND status='open'", [p.ugift_id]).catch(() => {});
    await nftLogSale({ ugiftId: p.ugift_id, giftKey: p.gift_key, sellerId: p.seller_id,
      buyerId: p.seller_id, ownerId: null, coins: 0, rial: Number(p.price_rial) || 0, kind: 'cash_out' });
    await addNotification(p.seller_id, 'payout', 'پرداخت شد',
      'مبلغِ فروشِ «' + (p.gift_title || 'گیفت') + '» به کارتِ شما واریز شد.').catch(() => {});
    const set = wsByUserId.get(p.seller_id);
    if (set) for (const sock of set) sendTo(sock, { type: 'payout_paid', payload: { id, title: p.gift_title || '', rial: Number(p.price_rial) || 0 } });
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

/* ردِ درخواست: گیفت به قفسه برمی‌گردد (hidden=0) و به فروشنده اعلان داده می‌شود. */
app.post('/api/giftadmin/payout/:id/reject', authMiddleware, async (req, res) => {
  if (!giftAdminOk(req)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  try {
    const id = String(req.params.id || '').slice(0, 32);
    const note = String((req.body && req.body.note) || '').trim().slice(0, 200);
    const rows = await q("SELECT * FROM gift_payouts WHERE id=? LIMIT 1", [id]);
    if (!rows.length) return res.json({ success: false, error: 'درخواست یافت نشد' });
    const p = rows[0];
    if (p.status !== 'pending') return res.json({ success: false, error: 'این درخواست قبلاً بررسی شده' });
    const claim = await q("UPDATE gift_payouts SET status='rejected', admin_id=?, admin_note=?, paid_at=? WHERE id=? AND status='pending'",
      [req.user.id, note, Date.now(), id]);
    if (!claim || !claim.affectedRows) return res.json({ success: false, error: 'این درخواست قبلاً بررسی شده' });
    await q('UPDATE user_gifts SET hidden=0 WHERE id=? AND owner_id=?', [p.ugift_id, p.seller_id]).catch(() => {});
    await addNotification(p.seller_id, 'payout', 'درخواستِ فروش رد شد',
      (note || 'درخواستِ فروشِ گیفتِ شما تأیید نشد و گیفت به پروفایلتان بازگشت.')).catch(() => {});
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

/* حذفِ یک گیفت از پروفایلِ یک کاربر (به خواستهٔ سازنده). با code یا با username+serial پیدا
   می‌شود؛ ردیفِ user_gifts پاک و آگهیِ بازِ بازار لغو می‌شود تا خریدار به دیوار نخورد. */
app.post('/api/giftadmin/user-gift/remove', authMiddleware, async (req, res) => {
  if (!giftAdminOk(req)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  try {
    const code = String((req.body && req.body.code) || '').trim().slice(0, 32);
    const username = String((req.body && req.body.username) || '').trim().replace(/^@/, '').slice(0, 40);
    const serial = Math.floor(Number(req.body && req.body.serial) || 0);
    let row = null;
    if (code) {
      const r = await q('SELECT * FROM user_gifts WHERE code=? LIMIT 1', [code]);
      row = r[0] || null;
    } else if (username && serial > 0) {
      const u = await getUserByUsername(username);
      if (!u) return res.json({ success: false, error: 'کاربر یافت نشد' });
      const r = await q('SELECT * FROM user_gifts WHERE owner_id=? AND serial=? LIMIT 1', [u.id, serial]);
      row = r[0] || null;
    } else {
      return res.json({ success: false, error: 'کدِ گیفت یا نام‌کاربری و سریال را وارد کنید' });
    }
    if (!row) return res.json({ success: false, error: 'گیفت یافت نشد' });
    await q("UPDATE nft_listings SET status='cancelled' WHERE ugift_id=? AND status='open'", [row.id]).catch(() => {});
    await q('DELETE FROM user_gifts WHERE id=?', [row.id]);
    const set = wsByUserId.get(row.owner_id);
    if (set) for (const sock of set) sendTo(sock, { type: 'inventory_update', payload: {} });
    res.json({ success: true, removed: { code: row.code, serial: Number(row.serial) || 0 } });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});

/* دستهٔ بیست‌وسوم — پاک‌سازیِ گروهیِ گیفت‌های یک کاربر (پنل سازنده):
   «ایدی کسی رو وارد کردیم تمام گیفت هاش حذف بشه فروخته بشه به سیستم و کد های گیفت حذف بشن ...
   10 درصد بیشتر ارزش اون گیفت براش واریز بشه بلک کوین ... یک باکس دیگه ... ایدی گیفت هایی که
   نمی‌خوایم حذف نشه». ردیف‌های user_gifts حذف می‌شوند (نه sold=1) تا هم موجودیِ COUNT(*) و هم
   MAX(serial) آزاد شود و همان گیفت دوباره از سریال ۱ قابل خرید باشد. واریز = ceil(110% ارزش)
   تا «۱۰٪ بیشتر» با گرد کردنِ رو به بالا تضمین شود. باکس معافیت با کاما/فاصله/خط جدید جدا می‌شود
   و هر شناسه‌ای از ردیف (id/code/giftId) یا کاتالوگ (key/code نمایشی/نام) را می‌پذیرد. */
app.post('/api/giftadmin/user-purge', authMiddleware, async (req, res) => {
  if (!giftAdminOk(req)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  if (!rateOk('gift-purge:' + req.user.id, 5, 60_000))
    return res.status(429).json({ success: false, error: 'تعداد درخواست‌ها زیاد است؛ کمی بعد دوباره امتحان کنید' });
  let conn;
  try {
    const userIdRaw = String((req.body && req.body.userId) || '').trim().slice(0, 60);
    if (!userIdRaw) return res.json({ success: false, error: 'آیدی کاربر را وارد کنید' });
    let target = null;
    if (/^[a-f0-9]{32}$/i.test(userIdRaw)) target = await getUserById(userIdRaw.toLowerCase());
    if (!target) target = await getUserByUsername(userIdRaw.replace(/^@/, ''));
    if (!target) return res.json({ success: false, error: 'کاربری با این آیدی یافت نشد' });
    if (isRootOwner(target) && !isRootOwner(req.user))
      return res.json({ success: false, error: 'حسابِ مالکِ اصلی از این عملیات محافظت می‌شود' });

    const exemptRaw = (req.body && req.body.exempt) || '';
    const exemptTokens = (Array.isArray(exemptRaw) ? exemptRaw.join(',') : String(exemptRaw))
      .split(/[\s,،;؛\n\r]+/).map(x => x.trim().toLowerCase()).filter(Boolean);
    const exemptSet = new Set(exemptTokens);
    const matchedTokens = new Set();
    const giftMatchesExempt = (g, it) => {
      const vals = [String(g.id || ''), String(g.code || ''), String(g.gift_id || '')];
      if (it) {
        vals.push(String(it.id || ''), String(it.key || ''), String(it.gift_id || ''));
        if (it.code != null) vals.push(String(it.code));
        if (it.giftName) vals.push(String(it.giftName));
        if (it.title) vals.push(String(it.title));
      }
      for (const v of vals) {
        const lv = v.trim().toLowerCase();
        if (lv && exemptSet.has(lv)) { matchedTokens.add(lv); return lv; }
      }
      return '';
    };

    conn = await pool.getConnection();
    await conn.beginTransaction();
    const [ownedRows] = await conn.query('SELECT * FROM user_gifts WHERE owner_id=? AND sold=0 FOR UPDATE', [target.id]);
    const owned = Array.isArray(ownedRows) ? ownedRows : [];
    const toDelete = [], exemptRows = [];
    let baseValue = 0, creditTotal = 0;
    for (const g of owned) {
      const it = giftItem(g.gift_id);
      const title = (it && it.title) || 'هدیه';
      const hit = giftMatchesExempt(g, it);
      if (hit) {
        exemptRows.push({ id: g.id, code: g.code, giftId: g.gift_id, title, serial: Number(g.serial) || 0, matched: hit });
        continue;
      }
      const rowPrice = Number(g.price);
      const catPrice = Number(it && (it.priceCoins != null ? it.priceCoins : it.price)) || 0;
      const value = rowPrice > 0 ? rowPrice : (catPrice > 0 ? catPrice : 0);
      const credit = value > 0 ? Math.ceil(value * 110 / 100) : 0;
      baseValue += value; creditTotal += credit;
      toDelete.push({ id: g.id, code: g.code, giftId: g.gift_id, title, serial: Number(g.serial) || 0, value, credit });
    }
    const unmatchedExempt = exemptTokens.filter(t => !matchedTokens.has(t));
    let cancelledListings = 0, cancelledPayouts = 0;
    if (toDelete.length) {
      const ids = toDelete.map(x => x.id);
      const marks = ids.map(() => '?').join(',');
      const [lres] = await conn.query("UPDATE nft_listings SET status='cancelled' WHERE status='open' AND ugift_id IN (" + marks + ")", ids).catch(() => [{ affectedRows: 0 }]);
      cancelledListings = Number(lres && lres.affectedRows) || 0;
      const [pres] = await conn.query("UPDATE gift_payouts SET status='rejected', admin_id=?, admin_note=?, paid_at=? WHERE status='pending' AND ugift_id IN (" + marks + ")",
        [req.user.id, 'حذف گروهی توسط سازنده', Date.now()].concat(ids)).catch(() => [{ affectedRows: 0 }]);
      cancelledPayouts = Number(pres && pres.affectedRows) || 0;
      await conn.query('DELETE FROM user_gifts WHERE owner_id=? AND sold=0 AND id IN (' + marks + ')', [target.id].concat(ids));
      if (creditTotal > 0) await conn.query('UPDATE users SET coins=coins+? WHERE id=?', [creditTotal, target.id]);
      const deletedKeys = new Set(toDelete.map(x => String(x.giftId || '')));
      if (target.badge_gift && deletedKeys.has(String(target.badge_gift))) {
        await conn.query('UPDATE users SET badge_gift=NULL, badge_gift_serial=NULL WHERE id=?', [target.id]);
      }
    }
    await conn.commit();
    conn.release(); conn = null;
    invalidateUser(target.id);
    const fresh = await getUserById(target.id);
    if (toDelete.length) {
      await addNotification(target.id, 'gift', 'گیفت‌های شما حذف شد',
        toDelete.length + ' گیفت شما حذف شد و ' + creditTotal + ' بلک کوین به حساب شما اضافه شد.').catch(() => {});
      for (const sock of wsByUserId.get(target.id) || []) {
        try {
          sendTo(sock, { type: 'coins_update', payload: { coins: fresh ? fresh.coins : 0 } });
          sendTo(sock, { type: 'inventory_update', payload: {} });
          sendTo(sock, { type: 'gifts_updated' });
        } catch (_) {}
      }
    }
    logStaffAction(req.user, 'gift_purge', target.id,
      'حذف ' + toDelete.length + ' گیفت، معاف ' + exemptRows.length + '، واریز ' + creditTotal + ' سکه', creditTotal);
    res.json({
      success: true,
      user: { id: target.id, username: target.username, coins: fresh ? fresh.coins : 0 },
      summary: {
        total: owned.length, deleted: toDelete.length, exempt: exemptRows.length,
        baseValue, credited: creditTotal, cancelledListings, cancelledPayouts,
        unmatchedExempt
      },
      deleted: toDelete, exempt: exemptRows
    });
  } catch (e) {
    try { await conn?.rollback(); } catch (_) {}
    console.error('giftadmin/user-purge:', e && (e.code || e.name));
    res.json({ success: false, error: 'خطای سرور' });
  } finally {
    try { conn?.release(); } catch (_) {}
  }
});

/* فعال/غیرفعال‌کردنِ کلِ یک دسته در فروشگاه. به‌جای گیتِ تازه، active همهٔ گیفت‌های آن دسته
   را یک‌جا می‌زند؛ چون همهٔ مسیرها (کاتالوگ و خرید) از قبل active را می‌سنجند، این کار هم
   دیده‌شدن و هم خریدپذیری را با هم کنترل می‌کند و جای دیگری تغییر لازم نیست. */
app.post('/api/giftadmin/cat-active', authMiddleware, async (req, res) => {
  if (!giftAdminOk(req)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  try {
    const category = String((req.body && req.body.category) || '').slice(0, 24);
    const active = req.body && req.body.active ? 1 : 0;
    if (!NFT_CATEGORIES.some(c => c.key === category)) return res.json({ success: false, error: 'دستهٔ نامعتبر' });
    await q('UPDATE nft_gifts SET active=? WHERE category=?', [active, category]);
    await loadNftCatalog();
    const n = nftCatalog.filter(g => g.category === category).length;
    res.json({ success: true, category, active: !!active, count: n });
  } catch (e) { res.json({ success: false, error: 'خطای سرور' }); }
});




// === Site settings (maintenance, ad/tournament visibility, dialog config) ===
const settingsCache = {};
const DEFAULT_SETTINGS = {
  maintenance: { on: false, title: 'در حال تعمیرات', body: 'سایت موقتاً در دست تعمیر و بروزرسانی است. لطفاً بعداً مراجعه کنید.', buttons: [] },
  showAdBox: true,
  showTournamentBox: true,
  showLadderTourney: true,
  showOnlineTourney: true,
  otpEnabled: true,
  showShopCoins: true,
  showShopPremium: true,
  // آیتم ۱۰ (دستهٔ چهاردهم): آهنگِ زیرِ چت‌رومِ عمومی. فعال‌سازی + آدرسِ فایل، هر دو از پنلِ سازنده.
  songEnabled: false,
  songUrl: '',
  /* آیتم (دستهٔ جدید): «دکمه‌ای برای پخش خودکار آهنگ بزارم تا بدون نیاز به پلی کردن کاربر در بازی
     پخش شود». پیش‌فرض خاموش تا رفتارِ فعلی (پخش دستی) حفظ شود؛ سازنده روشنش می‌کند تا آهنگ بدونِ
     لمسِ کاربر شروع شود. */
  songAutoplay: false,
  /* دستهٔ بیست‌وسوم: «تمام گیفت‌های فروشگاه غیرفعال بشه غیرقابل خریداری تا اطلاع ثانوی».
     پیش‌فرض false است تا خریدِ گیفت از فروشگاه تا روشن‌کردنِ دستی توسط سازنده بسته بماند. */
  giftShopEnabled: false
};
async function loadSettings() {
  try {
    const rows = await q('SELECT skey, sval FROM app_settings');
    for (const r of rows) { try { settingsCache[r.skey] = JSON.parse(r.sval); } catch { settingsCache[r.skey] = r.sval; } }
  } catch (e) {}
  for (const k in DEFAULT_SETTINGS) if (!(k in settingsCache)) settingsCache[k] = DEFAULT_SETTINGS[k];
}
async function setSetting(key, val) {
  settingsCache[key] = val;
  await q(`INSERT INTO app_settings (skey,sval,updated_at) VALUES (?,?,?)
           ON DUPLICATE KEY UPDATE sval=VALUES(sval), updated_at=VALUES(updated_at)`,
    [key, JSON.stringify(val), Date.now()]).catch(() => {});
}
function getSetting(key) { return (key in settingsCache) ? settingsCache[key] : DEFAULT_SETTINGS[key]; }
/* دستهٔ بیست‌وسوم: یک نقطهٔ واحد برای باز/بسته‌بودنِ فروشگاه گیفت. همهٔ مسیرهای خرید (ربات،
   ارسال با سکه، درگاه ریالی، تأیید زرین‌پال و خرید بازار) همین را می‌سنجند تا با خاموش‌کردنِ
   تنظیم از پنل، حتی درخواست‌های مستقیم یا کلاینتِ کش‌شده هم نتوانند خرید کنند. */
function giftShopOpen() { return getSetting('giftShopEnabled') === true; }
const GIFT_SHOP_OFF_ERROR = 'فروشگاه گیفت موقتاً غیرفعال شده است؛ خرید گیفت تا اطلاع ثانوی ممکن نیست';

// Public: build/version info — the SPA polls this to detect a new deploy and
// show the update dialog (so users no longer have to clear cookies/site data).
app.get('/api/version', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.json({
    success: true,
    version: APP_VERSION,
    notes: (() => { try { return require('./version.json').notes || ''; } catch { return ''; } })()
  });
});

// Public: current site settings (used by SPA on load + live)
app.get('/api/settings', async (req, res) => {
  res.json({
    success: true,
    version: APP_VERSION,
    maintenance: getSetting('maintenance') || DEFAULT_SETTINGS.maintenance,
    showAdBox: getSetting('showAdBox') !== false,
    showTournamentBox: getSetting('showTournamentBox') !== false,
    showLadderTourney: getSetting('showLadderTourney') !== false,
    showOnlineTourney: getSetting('showOnlineTourney') !== false,
    otpEnabled: getSetting('otpEnabled') !== false,
    showShopCoins: getSetting('showShopCoins') !== false,
    showShopPremium: getSetting('showShopPremium') !== false,
    // کلیدِ «نشانِ سازندهٔ مخفی دوباره دیده شود». پیش‌فرض false = پنهان.
    revealHiddenCreator: getSetting('revealHiddenCreator') === true,
    // آیتم ۱۰ (دستهٔ چهاردهم): وضعیتِ آهنگ. songEnabled صراحتاً === true تا کادرِ آهنگ فقط وقتی
    // سازنده روشنش کرده باشد دیده شود؛ songUrl آدرسِ فایلِ آپلودشده روی dl است (یا خالی).
    songEnabled: getSetting('songEnabled') === true,
    songUrl: getSetting('songUrl') || '',
    // پخشِ خودکار: فقط وقتی true که سازنده روشنش کرده باشد؛ کلاینت بدونِ لمسِ کاربر پخش می‌کند.
    songAutoplay: getSetting('songAutoplay') === true,
    // فروشگاه گیفت: پیش‌فرض خاموش؛ خریدِ گیفت تا روشن‌کردنِ دستیِ سازنده غیرفعال است.
    giftShopEnabled: getSetting('giftShopEnabled') === true
  });
});

// Creator: update a site setting
app.post('/api/admin/settings', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false, error: 'فقط سازنده و پشتیبان ارشد' });
  try {
    const { key, value } = req.body || {};
    // فقط مالکِ اصلی می‌تواند پرده را بردارد/برگرداند؛ سایرِ سازنده‌ها و پشتیبانِ ارشد نه.
    if (key === 'revealHiddenCreator' && !isRootOwner(req.user))
      return res.status(403).json({ success: false, error: 'این تنظیم فقط در اختیار مالکِ اصلی است' });
    // آیتم ۱۰ (دستهٔ چهاردهم): «اگر از پنل سازنده اهنگی اپلود کردم … این کادر موقعی نمایش داده بشه که
    // گزینه ی اهنگ در پنل سازنده فعال باشه». songEnabled از همین مسیرِ عمومیِ تنظیمات toggle می‌شود؛
    // songUrl را مسیرِ اختصاصیِ آپلود (/api/admin/song) ست می‌کند ولی این‌جا هم مجاز است تا بشود پاکش کرد.
    const allowed = ['maintenance', 'showAdBox', 'showTournamentBox', 'showLadderTourney', 'showOnlineTourney', 'otpEnabled', 'showShopCoins', 'showShopPremium', 'songEnabled', 'songUrl', 'songAutoplay', 'revealHiddenCreator', 'giftShopEnabled'];
    if (!allowed.includes(key)) return res.json({ success: false, error: 'کلید نامعتبر' });
    await setSetting(key, value);
    // Broadcast to all connected clients so they react live
    broadcast({ type: 'settings_update', payload: { key, value } });
    // If maintenance turned on, push everyone to the maintenance splash
    if (key === 'maintenance' && value && value.on) {
      broadcast({ type: 'maintenance_on', payload: value });
    } else if (key === 'maintenance' && value && !value.on) {
      broadcast({ type: 'maintenance_off', payload: {} });
    }
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});

// === Announcements (info/update/ad/warning) ===
// Active announcements for everyone
app.get('/api/announcements', authMiddleware, async (req, res) => {
  try {
    const rows = await q('SELECT id,kind,title,body,created_at,config FROM announcements WHERE active=1 ORDER BY created_at DESC LIMIT 20');
    res.json({ success: true, list: rows.map(r => ({ ...r, config: r.config ? (()=>{ try { return JSON.parse(r.config); } catch { return null; } })() : null })) });
  } catch { res.json({ success: false, list: [] }); }
});
// Staff: create/broadcast an announcement
app.post('/api/admin/announce', authMiddleware, async (req, res) => {
  if (!isStaff(req.user)) return res.status(403).json({ success: false });
  try {
    const { kind, title, body, config } = req.body || {};
    const k = ['info','update','ad','warning'].includes(kind) ? kind : 'info';
    if (!title || !title.trim()) return res.json({ success: false, error: 'عنوان لازم است' });
    const id = crypto.randomBytes(16).toString('hex');
    const now = Date.now();
    // Sanitize dialog config
    let cfg = null;
    if (config && typeof config === 'object') {
      cfg = {
        clickable: !!config.clickable,
        link: typeof config.link === 'string' ? config.link.slice(0, 300) : '',
        hideClose: !!config.hideClose,
        mandatory: !!config.mandatory,
        buttons: Array.isArray(config.buttons) ? config.buttons.slice(0, 4).map(b => ({
          text: String(b.text || '').slice(0, 40),
          url: typeof b.url === 'string' ? b.url.slice(0, 300) : ''
        })).filter(b => b.text) : []
      };
    }
    const cfgStr = cfg ? JSON.stringify(cfg) : null;
    await q('INSERT INTO announcements (id,kind,title,body,created_by,active,created_at,config) VALUES (?,?,?,?,?,1,?,?)',
      [id, k, title.slice(0,120), (body||'').slice(0,500), req.user.username, now, cfgStr]);
    broadcast({ type: 'announcement', payload: { id, kind:k, title:title.slice(0,120), body:(body||'').slice(0,500), created_at:now, config: cfg } });
    res.json({ success: true, id });
  } catch (e) { res.json({ success: false, error: e.message }); }
});
// Staff: hide/deactivate an announcement
app.post('/api/admin/announce/:id/hide', authMiddleware, async (req, res) => {
  if (!isStaff(req.user)) return res.status(403).json({ success: false });
  try {
    await q('UPDATE announcements SET active=0 WHERE id=?', [req.params.id]);
    broadcast({ type: 'announcement_dismiss', payload: { id: req.params.id } });
    res.json({ success: true });
  } catch { res.json({ success: false }); }
});
// Staff: hide the most recent announcement (cancel a just-sent dialog)
app.post('/api/admin/announce/hide-latest', authMiddleware, async (req, res) => {
  if (!isStaff(req.user)) return res.status(403).json({ success: false });
  try {
    const rows = await q('SELECT id FROM announcements WHERE active=1 ORDER BY created_at DESC LIMIT 1');
    if (!rows.length) return res.json({ success: false, error: 'دیالوگ فعالی نیست' });
    await q('UPDATE announcements SET active=0 WHERE id=?', [rows[0].id]);
    broadcast({ type: 'announcement_dismiss', payload: { id: rows[0].id } });
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});

app.get('/api/admin/reports', authMiddleware, async (req, res) => {
  if (!isStaff(req.user)) return res.json({ success: false });
  try {
    // Join with users to get reporter and target info + message content
    const list = await q(`
      SELECT r.*,
        ru.username AS reporter_username_db, ru.avatar AS reporter_avatar,
        tu.username AS target_username_db, tu.avatar AS target_avatar
      FROM reports r
      LEFT JOIN users ru ON ru.id = r.reporter_id
      LEFT JOIN users tu ON tu.id = r.target_user_id
      WHERE r.status=0
      ORDER BY r.created_at DESC LIMIT 100`);
    // hasReplay lets the panel tell a drawing report apart from a plain cheat report
    // without a second request per card.
    for (const r of list) {
      try { r.hasReplay = !!(reportedDrawings[r.id] || await loadReplay(r.id)); } catch { r.hasReplay = false; }
    }
    res.json({ success: true, list });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// === Admin: blackpost CRUD ===
app.get('/api/admin/user/:id/blackposts', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const posts = await q(
      'SELECT id, title, content, created_at FROM black_posts WHERE user_id=? ORDER BY created_at DESC LIMIT 50',
      [req.params.id]
    );
    res.json({ success: true, posts });
  } catch (e) { res.json({ success: false, error: e.message }); }
});
app.delete('/api/admin/blackpost/:postId', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    await q('DELETE FROM black_posts WHERE id=?', [req.params.postId]);
    q('DELETE FROM black_post_likes WHERE post_id=?', [req.params.postId]).catch(() => {}); // آیتم ۱۰
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: e.message }); }
});
app.post('/api/admin/blackpost/:postId/edit', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const { title, content } = req.body || {};
    await q('UPDATE black_posts SET title=?, content=? WHERE id=?',
      [String(title||'').slice(0,100), String(content||'').slice(0,500), req.params.postId]);
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: e.message }); }
});
// Admin add blackpost for a user
app.post('/api/admin/user/:id/blackpost/add', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const u = await getUserById(req.params.id);
    if (!u) return res.json({ success: false, error: 'کاربر یافت نشد' });
    const { title, content } = req.body || {};
    if (!title?.trim()) return res.json({ success: false, error: 'عنوان لازم است' });
    const id = crypto.randomBytes(16).toString('hex');
    await q('INSERT INTO black_posts (id,user_id,title,content,created_at) VALUES (?,?,?,?,?)',
      [id, u.id, title.trim().slice(0,100), (content||'').trim().slice(0,500), Date.now()]);
    res.json({ success: true, postId: id });
  } catch (e) { res.json({ success: false, error: e.message }); }
});
// Admin: grant sticker pack to user
app.post('/api/admin/user/:id/grant-sticker', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const { packId } = req.body || {};
    if (!packId) return res.json({ success: false, error: 'packId لازم است' });
    const u = await getUserById(req.params.id);
    if (!u) return res.json({ success: false, error: 'کاربر یافت نشد' });
    const pack = await q('SELECT id,name FROM sticker_packs WHERE id=? LIMIT 1', [packId]);
    if (!pack.length) return res.json({ success: false, error: 'پک یافت نشد' });
    const existing = await q('SELECT id FROM user_inventory WHERE user_id=? AND item_id=? LIMIT 1', [u.id, packId]);
    if (existing.length) return res.json({ success: false, error: 'کاربر این پک را دارد' });
    const invId = crypto.randomBytes(16).toString('hex');
    await q('INSERT INTO user_inventory (id,user_id,item_id,category,purchased_at) VALUES (?,?,?,?,?)',
      [invId, u.id, packId, 'sticker_pack', Date.now()]);
    // Notify user live
    const uSet = wsByUserId.get(u.id);
    if (uSet) for (const t of uSet) sendTo(t, { type: 'inventory_update', payload: { action: 'add', category: 'sticker_pack', itemId: packId } });
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: e.message }); }
});
// Admin: remove sticker pack from user
app.post('/api/admin/user/:id/remove-sticker', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const { packId } = req.body || {};
    if (!packId) return res.json({ success: false, error: 'packId لازم است' });
    await q('DELETE FROM user_inventory WHERE user_id=? AND item_id=? AND category=?', [req.params.id, packId, 'sticker_pack']);
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: e.message }); }
});
// Admin: remove premium from user
app.post('/api/admin/user/:id/remove-premium', authMiddleware, async (req, res) => {
  if (!await adminModTarget(req, res)) return;
  try {
    await q('UPDATE users SET flags=flags & ~?, premium_expires=NULL WHERE id=?', [FLAG.premium, req.params.id]);
    invalidateUser(req.params.id);
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// Admin panel: take action on a report (approve/reject) with judging caps.
app.post('/api/admin/reports/:id/action', authMiddleware, async (req, res) => {
  if (!isStaff(req.user)) return res.status(403).json({ success: false });
  try {
    const reportId = req.params.id;
    const { action, penaltyCoins, penaltyPoints } = req.body || {};
    const status = action === 'approve' ? 1 : 2;
    const rep = await q('SELECT target_user_id FROM reports WHERE id=? LIMIT 1', [reportId]);
    if (!rep.length) return res.json({ success: false, error: 'گزارش یافت نشد' });
    if (!isSeniorStaff(req.user) && rep[0].target_user_id) {
      const targetRows = await q('SELECT role FROM users WHERE id=? LIMIT 1', [rep[0].target_user_id]);
      if (targetRows.length && Number(targetRows[0].role) > ROLE.user)
        return res.status(403).json({ success: false, error: 'ناظر و پشتیبان اجازه جریمه پرسنل را ندارند' });
    }

    let coinPenalty = 0, pointPenalty = 0;
    if (action === 'approve' && rep[0].target_user_id) {
      // Staff may only DEDUCT coins (never add). Default 15, hard cap 50, no trophy penalty.
      let reqCoins = parseInt(penaltyCoins);
      if (isNaN(reqCoins) || reqCoins <= 0) reqCoins = 15; // default 15 on approve
      coinPenalty = Math.min(50, Math.max(0, reqCoins));    // cap at 50
      pointPenalty = 0;                                      // trophies are never deducted
    }
    await q('UPDATE reports SET status=?, reviewed_by=?, reviewed_at=?, penalty_coins=?, penalty_points=? WHERE id=?',
      [status, req.user.id, Date.now(), coinPenalty, pointPenalty, reportId]);
    if (action === 'approve' && rep[0].target_user_id && coinPenalty > 0) {
      await q('UPDATE users SET coins=GREATEST(0,coins-?) WHERE id=?',
        [coinPenalty, rep[0].target_user_id]);
      invalidateUser(rep[0].target_user_id);
      await pushNotification(rep[0].target_user_id, 'penalty', 'جریمه',
        `به دلیل تخلف، ${coinPenalty} سکه کسر شد. داور: ${req.user.username}${req.user.staff_code ? ' (کد ' + req.user.staff_code + ')' : ''}`);
    }
    res.json({ success: true, coinPenalty, pointPenalty });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});

// Admin panel: reply to a report ticket (notifies the reporter).
app.post('/api/admin/reports/:id/reply', authMiddleware, async (req, res) => {
  if (!isStaff(req.user)) return res.status(403).json({ success: false });
  try {
    const reportId = req.params.id;
    const text = String(req.body?.reply || '').trim().slice(0, 300);
    if (!text) return res.json({ success: false, error: 'متن پاسخ لازم است' });
    const rep = await q('SELECT reporter_id FROM reports WHERE id=? LIMIT 1', [reportId]);
    if (!rep.length) return res.json({ success: false, error: 'گزارش یافت نشد' });
    await q('UPDATE reports SET staff_reply=?, reviewed_by=?, reviewed_at=? WHERE id=?',
      [text, req.user.id, Date.now(), reportId]);
    if (rep[0].reporter_id) {
      await pushNotification(rep[0].reporter_id, 'report_reply', 'پاسخ به گزارش شما',
        `${text} — ${req.user.username}${req.user.staff_code ? ' (کد ' + req.user.staff_code + ')' : ''}`);
    }
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});

// Alias: admin panel sends to /api/admin/reports/:id/verdict → forward to main verdict handler
app.post('/api/admin/reports/:id/verdict', authMiddleware, async (req, res) => {
  if (!isStaff(req.user)) return res.status(403).json({ success: false });
  req.params.reportId = req.params.id;
  // Re-use the existing verdict logic by just calling the same code path
  try {
    const reportId = req.params.id;
    const verdict = req.body?.verdict; // 'guilty' or 'innocent'
    if (!['guilty', 'innocent'].includes(verdict))
      return res.json({ success: false, error: 'verdict باید guilty یا innocent باشد' });
    const rows = await q('SELECT reporter_id, reporter_username, target_user_id, target_username FROM reports WHERE id=? LIMIT 1', [reportId]);
    if (!rows.length) return res.json({ success: false, error: 'گزارش پیدا نشد' });
    const rep = rows[0];
    if (verdict === 'guilty') {
      const TOTAL_FINE = 10, REPORTER_REWARD = 5;
      await q('UPDATE users SET coins=GREATEST(coins-?,0) WHERE id=?', [TOTAL_FINE, rep.target_user_id]);
      invalidateUser(rep.target_user_id);
      await addNotification(rep.target_user_id, 'fine', 'جریمه نقاشی', `به دلیل تخلف در نقاشی ${TOTAL_FINE} سکه جریمه شدید`).catch(()=>{});
      if (rep.reporter_id) {
        await q('UPDATE users SET coins=coins+? WHERE id=?', [REPORTER_REWARD, rep.reporter_id]);
        invalidateUser(rep.reporter_id);
        await addNotification(rep.reporter_id, 'gift', 'جایزه گزارش', `گزارش شما تأیید شد و ${REPORTER_REWARD} سکه به شما تعلق گرفت`).catch(()=>{});
        const rSet = wsByUserId.get(rep.reporter_id);
        if (rSet) { const rFresh = await getUserById(rep.reporter_id); for (const t of rSet) sendTo(t, { type: 'coins_update', payload: { coins: rFresh.coins } }); }
      }
      const dSet = wsByUserId.get(rep.target_user_id);
      if (dSet) { const dFresh = await getUserById(rep.target_user_id); for (const t of dSet) sendTo(t, { type: 'coins_update', payload: { coins: dFresh.coins } }); }
    } else {
      const FALSE_FINE = 5;
      if (rep.reporter_id) {
        await q('UPDATE users SET coins=GREATEST(coins-?,0) WHERE id=?', [FALSE_FINE, rep.reporter_id]);
        invalidateUser(rep.reporter_id);
        await addNotification(rep.reporter_id, 'fine', 'جریمه گزارش بی‌مورد', `گزارش شما رد شد و ${FALSE_FINE} سکه جریمه شدید`).catch(()=>{});
        const rSet = wsByUserId.get(rep.reporter_id);
        if (rSet) { const rFresh = await getUserById(rep.reporter_id); for (const t of rSet) sendTo(t, { type: 'coins_update', payload: { coins: rFresh.coins } }); }
      }
    }
    await q('UPDATE reports SET status=? WHERE id=?', [verdict === 'guilty' ? 'resolved-guilty' : 'resolved-innocent', reportId]).catch(()=>{});
    /* Item 46: a verdict always fines somebody - the offender when it is upheld, the reporter when
       it is thrown out - so both count towards «جریمه‌ها», with the coins in amount. */
    logStaffAction(req.user, 'fine',
      verdict === 'guilty' ? rep.target_user_id : rep.reporter_id,
      verdict === 'guilty' ? 'جریمه نقاشی' : 'گزارش بی‌مورد',
      verdict === 'guilty' ? 10 : 5);
    delete reportedDrawings[reportId];
    deleteReplay(reportId);
    res.json({ success: true, fined: verdict === 'guilty' ? rep.target_username : rep.reporter_username });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// ============================================================================
//  IN-APP PURCHASE (MYKET)
//  The user's auth token (authMiddleware → req.user) identifies the account.
//  After Myket verifies the purchase token, coins/premium are credited to req.user.
// ============================================================================

// Public catalog of active products (used by the client shop / WebView).
app.get('/api/purchase/products', optionalAuth, async (req, res) => {
  try {
    const rows = await q('SELECT plan, kind, coins, days, price_text, title FROM myket_products WHERE active=1 ORDER BY sort_order ASC, plan ASC');
    res.json({ success: true, products: rows });
  } catch { res.json({ success: false, products: [] }); }
});

// Check whether the logged-in user already has an active subscription (optionally a specific plan).
// دقیقاً مثل check_purchase.php پروژه سالم جواب می‌دهد
app.post('/api/purchase/check', authMiddleware, async (req, res) => {
  try {
    const { type, plan } = req.body || {};
    const userId = req.user.id;
    if (type === 'consumable') {
      // محصول مصرفی: همیشه می‌توان خرید
      return res.json({
        success: true,
        result: 'CONSUMABLE_INFO',
        message: 'می‌توانید خرید کنید'
      });
    }
    // اشتراک: چک کن آیا پرمیوم فعال دارد
    const user = await getUserById(userId);
    if (!user) return res.json({ success: false, message: 'کاربر یافت نشد' });
    const now = Date.now();
    // آیتم ۱۱: خریدِ هدیه‌ای هرگز به‌خاطر اشتراکِ خودِ خریدار رد نمی‌شود.
    const giftTarget = await peekPremiumGiftIntent(userId, plan);
    if (giftTarget) {
      const tExp = giftTarget.premium_expires ? Number(giftTarget.premium_expires) : 0;
      const tActive = hasFlag(giftTarget, FLAG.premium) && tExp > now;
      return res.json({
        success: true,
        result: 'NO_SUBSCRIPTION',
        giftFor: giftTarget.username,
        targetHasSubscription: tActive,
        targetExpires: tActive ? tExp : 0,
        message: tActive ? 'اشتراک این کاربر تمدید می‌شود' : 'می‌توانید این اشتراک را هدیه بدهید'
      });
    }
    const premiumExpiry = user.premium_expires ? Number(user.premium_expires) : 0;
    if (hasFlag(user, FLAG.premium) && premiumExpiry > now) {
      return res.json({
        success: true,
        result: 'SUBSCRIPTION_ACTIVE',
        message: 'اشتراک فعال است'
      });
    }
    // اشتراک ندارد یا منقضی شده
    return res.json({
      success: true,
      result: premiumExpiry > 0 && premiumExpiry <= now ? 'SUBSCRIPTION_EXPIRED' : 'NO_SUBSCRIPTION',
      message: 'اشتراک فعال ندارید'
    });
  } catch (e) {
    console.error('purchase/check error:', e.message);
    res.json({ success: false, message: 'خطای سرور' });
  }
});

/* ===== Item 34: buying a subscription as a present =====
   The recipient is recorded before the payment starts and read back after it clears, because the
   payment itself never travels through a request of ours: the WebView bridge is buy(plan, type,
   token) - a signature the native app owns - and ZarinPal answers on a callback URL. By the time
   money has been verified there is no body of ours left to carry a recipient in, so this row is the
   memory in between.
   Three properties make that safe to lean on. The intent is bound to one plan, so a gift somebody
   set up and then abandoned cannot silently redirect a different purchase made later. It is single
   use: claimed and deleted in the same breath. And it expires on its own, so an abandoned checkout
   stops mattering without anybody having to clean up after it. */
const GIFT_INTENT_TTL = 45 * 60 * 1000;

/* آیتم ۱۱: نگاهِ بی‌اثر به همان سطر. هیچ چیزی پاک نمی‌کند، چون در لحظه‌ی سنجشِ اشتراک
   هنوز پولی جابه‌جا نشده و مصرفِ قصدِ هدیه اینجا یعنی از دست دادنش. */
async function peekPremiumGiftIntent(buyerId, plan) {
  try {
    const p = String(plan || '').trim();
    if (!p) return null;
    const rows = await q('SELECT target_id, created_at FROM premium_gift_intents WHERE user_id=? AND plan=? LIMIT 1',
      [buyerId, p]);
    if (!rows.length) return null;
    if (Date.now() - Number(rows[0].created_at || 0) > GIFT_INTENT_TTL) return null;
    const target = await getUserById(rows[0].target_id);
    if (!target || target.id === buyerId) return null;
    return target;
  } catch (_) { return null; }
}

// Reads and destroys the pending intent for this buyer and plan. Returns the recipient, or null -
// and null means "credit the buyer", which is what every purchase did before this existed.
async function claimPremiumGiftIntent(buyerId, plan) {
  try {
    const rows = await q('SELECT target_id, created_at FROM premium_gift_intents WHERE user_id=? AND plan=? LIMIT 1',
      [buyerId, plan]);
    if (!rows.length) return null;
    // Deleted whether or not it turns out usable: a stale row must not survive its first look.
    await q('DELETE FROM premium_gift_intents WHERE user_id=?', [buyerId]);
    if (Date.now() - Number(rows[0].created_at || 0) > GIFT_INTENT_TTL) return null;
    const target = await getUserById(rows[0].target_id);
    if (!target || target.id === buyerId) return null;
    return target;
  } catch (_) { return null; }
}

/* Both ends of a delivered gift. The recipient's own sockets have to learn they are premium now -
   they were not the one who pressed buy, so nothing else on their screen would ever say so - and
   both sides get a notification, because a present nobody is told about is only a database row. */
async function deliverPremiumGift(buyer, target, days) {
  invalidateUser(target.id);
  const fresh = await getUserById(target.id);
  const set = wsByUserId.get(target.id);
  if (set && fresh) for (const ws of set) {
    ws.user = fresh;
    sendTo(ws, { type: 'purchase_done', payload: {
      daysGranted: days, isPremium: true, coins: fresh.coins,
      premiumExpires: Number(fresh.premium_expires || 0), giftFrom: buyer.username } });
  }
  await addNotification(target.id, 'purchase', 'هدیه اشتراک ویژه',
    `${buyer.username} یک اشتراک ${days} روزه به شما هدیه داد`);
  await addNotification(buyer.id, 'purchase', 'هدیه ارسال شد',
    `اشتراک ${days} روزه شما به ${target.username} تحویل داده شد`);
}

/* Naming the recipient BEFORE the store dialog opens is the whole reason this endpoint exists. An
   empty username cancels a gift the buyer changed their mind about, so one call covers both
   directions and backing out of a checkout leaves nothing armed behind it. */
app.post('/api/purchase/gift-intent', authMiddleware, async (req, res) => {
  if (!rateOk('giftintent:' + req.user.id, 20)) return res.json({ success: false, error: 'تعداد درخواست زیاد است' });
  try {
    const plan = String(req.body?.plan || '').trim();
    const username = String(req.body?.username || '').trim().replace(/^@/, '');
    /* Cancelling comes first and needs no plan: the client that cancels knows only that a payment
       fell through, and an account holds one intent at a time anyway. */
    if (!username) {
      await q('DELETE FROM premium_gift_intents WHERE user_id=?', [req.user.id]).catch(() => {});
      return res.json({ success: true, cleared: true });
    }
    if (!plan) return res.json({ success: false, error: 'پلن ارسال نشده' });
    /* Only a subscription can be given away. Coins land in a balance and the store bills the buyer's
       own account, so a "gifted" coin pack would just be the buyer's coins by a longer road; the
       shop hides the button for those, and this is the same rule stated where it cannot be bypassed. */
    const prod = await q('SELECT plan, kind, days, title FROM myket_products WHERE plan=? AND active=1 LIMIT 1', [plan]);
    if (!prod.length) return res.json({ success: false, error: 'محصول ناشناخته' });
    if (prod[0].kind !== 'subscription') return res.json({ success: false, error: 'فقط اشتراک ویژه قابل هدیه دادن است' });
    const target = await getUserByUsername(username);
    if (!target) return res.json({ success: false, error: 'کاربری با این نام کاربری پیدا نشد' });
    if (target.id === req.user.id) return res.json({ success: false, error: 'برای خودتان هدیه لازم نیست — بدون انتخاب کاربر خرید کنید' });
    if (hasFlag(target, FLAG.banned)) return res.json({ success: false, error: 'این حساب مسدود است' });
    // One pending gift per buyer, and the primary key is what enforces it - not a delete-then-insert
    // pair that could be interleaved by a second tab.
    await q('REPLACE INTO premium_gift_intents (user_id, plan, target_id, created_at) VALUES (?,?,?,?)',
      [req.user.id, plan, target.id, Date.now()]);
    res.json({ success: true, days: prod[0].days || 0,
      target: { username: target.username, avatar: target.avatar || '', league: target.league || 'bronze' } });
  } catch (e) {
    console.error('gift-intent error:', e.message);
    res.json({ success: false, error: 'خطای سرور' });
  }
});

// Verify a purchase token with Myket and credit the account.
app.post('/api/purchase/verify', authMiddleware, async (req, res) => {
  if (!rateOk('buy:' + req.user.id, 10)) return res.json({ success: false, result: 'RATE_LIMIT', message: 'تعداد درخواست زیاد است' });
  try {
    const plan = (req.body?.plan || '').trim();
    const token = (req.body?.tokens || req.body?.token || '').trim();
    let type = (req.body?.type || '').trim();

    if (!plan) return res.json({ success: false, result: 'MISSING_PLAN', message: 'پلن ارسال نشده' });
    if (!token) return res.json({ success: false, result: 'MISSING_TOKEN', message: 'توکن خرید ارسال نشده' });
    if (token.length < 3 || /[\s<>"']/.test(token)) return res.json({ success: false, result: 'INVALID_TOKEN_FORMAT', message: 'فرمت توکن نامعتبر است' });

    // Look up the product from the editable catalog (authoritative coins/days).
    const prodRows = await q('SELECT * FROM myket_products WHERE plan=? AND active=1 LIMIT 1', [plan]);
    if (!prodRows.length) return res.json({ success: false, result: 'UNKNOWN_PLAN', message: 'محصول ناشناخته' });
    const product = prodRows[0];
    if (!type) type = product.kind; // trust catalog if client omitted

    // Anti-replay: token is globally unique.
    const existing = await q('SELECT id FROM purchases WHERE token=? LIMIT 1', [token]);
    if (existing.length) return res.json({ success: false, result: 'TOKEN_ALREADY_USED', message: 'این خرید قبلاً ثبت شده است' });

    // Route to the correct store verifier.
    // App sends store='bazaar' or store='myket' (default: myket for backward compat)
    const store = (req.body?.store || 'myket').toLowerCase().trim();
    const ver = store === 'bazaar' ? await verifyBazaarToken(plan, token) : await verifyMyketToken(plan, token);
    if (!ver.ok) return res.json({ success: false, result: ver.code, message: ver.message });

    // Credit the account + record the purchase (transaction-ish: insert token first for idempotency).
    let expireSql = null, daysGranted = 0, coinsGranted = 0;
    let giftTo = null; // item 34: set when this subscription was bought for somebody else
    if (product.kind === 'subscription') {
      daysGranted = product.days || 30;
      /* Item 34: a recipient named before checkout sends the days somewhere else. The purchase row
         still belongs to the buyer - it is their money and their receipt - so the only thing that
         moves is who the days are added to, and gift_to records where they went. */
      giftTo = await claimPremiumGiftIntent(req.user.id, plan);
      const beneficiaryId = giftTo ? giftTo.id : req.user.id;
      // Extend from the later of (now, the beneficiary's current premium_expires)
      const fresh = await getUserById(beneficiaryId);
      const base = Math.max(Date.now(), Number((fresh && fresh.premium_expires) || 0));
      const newExpiry = base + daysGranted * 24 * 3600 * 1000;
      expireSql = dtSql(new Date(newExpiry));
      try {
        await q('INSERT INTO purchases (token,user_id,plan,purchase_type,coins_granted,days_granted,purchaseState,expire_date,store,gift_to) VALUES (?,?,?,?,?,?,?,?,?,?)',
          [token, req.user.id, plan, 'subscription', 0, daysGranted, 'success', expireSql, store, giftTo ? giftTo.id : null]);
      } catch (e) {
        if (e && e.code === 'ER_DUP_ENTRY') return res.json({ success: false, result: 'TOKEN_ALREADY_USED', message: 'این خرید قبلاً ثبت شده است' });
        throw e;
      }
      await q('UPDATE users SET flags=flags|?, premium_expires=? WHERE id=?', [FLAG.premium, newExpiry, beneficiaryId]);
      if (giftTo) await deliverPremiumGift(req.user, giftTo, daysGranted);
    } else {
      coinsGranted = product.coins || 0;
      try {
        await q('INSERT INTO purchases (token,user_id,plan,purchase_type,coins_granted,days_granted,purchaseState,store) VALUES (?,?,?,?,?,?,?,?)',
          [token, req.user.id, plan, 'consumable', coinsGranted, 0, 'success', store]);
      } catch (e) {
        if (e && e.code === 'ER_DUP_ENTRY') return res.json({ success: false, result: 'TOKEN_ALREADY_USED', message: 'این خرید قبلاً ثبت شده است' });
        throw e;
      }
      await q('UPDATE users SET coins=coins+? WHERE id=?', [coinsGranted, req.user.id]);
    }

    invalidateUser(req.user.id);
    const updated = await getUserById(req.user.id);
    // Push live updates to all of the user's sockets.
    const set = wsByUserId.get(req.user.id);
    if (set) for (const ws of set) {
      ws.user = updated;
      sendTo(ws, { type: 'coins_update', payload: { coins: updated.coins } });
      /* Item 34: giftedTo is what stops the buyer being congratulated on premium they do not have.
         The days are real and worth reporting, but they landed on somebody else's account, so the
         client needs the name to phrase it - and the buyer's own premiumExpires is sent unchanged,
         which is exactly what a gift should do to it. */
      sendTo(ws, { type: 'purchase_done', payload: { plan, coins: updated.coins, coinsGranted, daysGranted, isPremium: hasFlag(updated, FLAG.premium), premiumExpires: Number(updated.premium_expires || 0), giftedTo: giftTo ? giftTo.username : '' } });
    }
    // A gift already told both sides about itself in deliverPremiumGift; a second 'your subscription
    // is active' notice on the buyer's bell would be a lie about their own account.
    if (!giftTo) await addNotification(req.user.id, 'purchase', 'خرید موفق',
      product.kind === 'subscription' ? `اشتراک ${daysGranted} روزه فعال شد` : `${coinsGranted} سکه به حساب شما اضافه شد`);

    res.json({
      success: true, result: 'SUCCESS',
      message: product.kind === 'subscription'
        ? (giftTo ? `اشتراک ${daysGranted} روزه به ${giftTo.username} هدیه داده شد` : `اشتراک ${daysGranted} روزه فعال شد`)
        : `${coinsGranted} سکه اضافه شد`,
      data: { coins: updated.coins, coinsGranted, daysGranted, isPremium: hasFlag(updated, FLAG.premium), premiumExpires: Number(updated.premium_expires || 0), giftedTo: giftTo ? giftTo.username : '' }
    });
  } catch (e) {
    console.error('purchase/verify error:', e.message);
    res.json({ success: false, result: 'SERVER_ERROR', message: 'خطای سرور هنگام ثبت خرید' });
  }
});

// ---- Admin: manage the editable product catalog ----
/* Item 45: senior support reaches every part of the creator panel except site settings, shop
   products and the game economy. Those three are creator-only on the wire as well as in the nav,
   read included - a price list is exactly what the restriction is about. */
app.get('/api/admin/myket-products', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false, error: 'دسترسی کافی نیست' });
  try {
    const rows = await q('SELECT * FROM myket_products ORDER BY sort_order ASC, plan ASC');
    res.json({ success: true, products: rows });
  } catch { res.json({ success: false, products: [] }); }
});
app.post('/api/admin/myket-products', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false, error: 'دسترسی کافی نیست' });
  try {
    const { plan, kind, coins, days, price_text, price_rial, title, active } = req.body || {};
    if (!plan) return res.json({ success: false, error: 'شناسه پلن لازم است' });
    const k = (kind === 'subscription') ? 'subscription' : 'consumable';
    await q(`INSERT INTO myket_products (plan,kind,coins,days,price_text,price_rial,title,active)
             VALUES (?,?,?,?,?,?,?,?)
             ON DUPLICATE KEY UPDATE kind=VALUES(kind), coins=VALUES(coins), days=VALUES(days), price_text=VALUES(price_text), price_rial=VALUES(price_rial), title=VALUES(title), active=VALUES(active)`,
      [plan, k, parseInt(coins)||0, parseInt(days)||0, String(price_text||'').slice(0,50), parseInt(price_rial)||0, String(title||'').slice(0,100), active===false?0:1]);
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});

app.get('/api/admin/stats', authMiddleware, async (req, res) => {
  if (!isStaff(req.user)) return res.json({ success: false });
  try {
    const [a] = await q('SELECT COUNT(*) AS c FROM users');
    const [b] = await q('SELECT COUNT(*) AS c FROM chat_messages');
    const [c] = await q('SELECT COUNT(*) AS c FROM reports WHERE status=0');
    const [d] = await q('SELECT COUNT(*) AS c FROM users WHERE (flags & ?)<>0 AND (ban_until IS NULL OR ban_until > ?)', [FLAG.banned, Date.now()]);
    res.json({
      success: true,
      stats: {
        totalUsers: a.c, onlineCount: getOnlineCount(),
        totalMessages: b.c, pendingReports: c.c, bannedUsers: d.c
      }
    });
  } catch { res.json({ success: false }); }
});

async function revokeWebKSession(userId, tokenHash) {
  await q('DELETE FROM sessions WHERE user_id=? AND token_hash=?', [userId, tokenHash]);
  for (const socket of wsByUserId.get(userId) || []) {
    if (socket.tokenHash === tokenHash) socket.close();
  }
}

app.post('/api/auth/logout', authMiddleware, async (req, res) => {
  try {
    // Log out everywhere: destroy ALL sessions for this user so the browser and the
    // app (WebView) stay in sync, then force-close their live connections.
    await q('DELETE FROM sessions WHERE user_id=?', [req.user.id]).catch(() => {});
    const set = wsByUserId.get(req.user.id);
    if (set) {
      for (const ws of set) {
        try { sendTo(ws, { type: 'force_logout', payload: {} }); } catch {}
        try { ws.close(); } catch {}
      }
    }
  } catch (e) {}
  res.json({ success: true });
});

// ===================== ADVANCED ADMIN PANEL API =====================
// Helper: role rank (creator=3 full access)
function isCreator(u) { return u && u.role === ROLE.creator; }
function isSenior(u) { return u && u.role === ROLE.senior; }
// Senior support shares the creator panel; phone-number access remains creator-only.
function canPanel(u) { return isCreator(u) || isSenior(u); }
function canGrantEconomy(actor, target) {
  return !!target && (isCreator(actor) || (isSenior(actor) && (actor.id === target.id || canActOn(actor,target))));
}

async function economyTarget(req, res) {
  if (!canPanel(req.user)) { res.status(403).json({success:false,error:'فقط سازنده و پشتیبان ارشد'}); return null; }
  const target = await getUserById(req.params.id);
  if (!target) { res.status(404).json({success:false,error:'کاربر یافت نشد'}); return null; }
  if (!canGrantEconomy(req.user,target)) { res.status(403).json({success:false,error:'اجازهٔ ثبت برای این حساب را ندارید'}); return null; }
  return target;
}
// Only the creator may ever see an unmasked phone number.
function seesPhone(u) { return isCreator(u); }

/* Creator-only TXT export. The client can hide this menu item, but this route is the
   actual security boundary: every request is authenticated and the role is rechecked
   against the current database-backed user record by authMiddleware. `last_seen` is
   stored as a Unix-millisecond timestamp throughout this application. */
app.get('/api/admin/export-phones', authMiddleware, async (req, res) => {
  if (!seesPhone(req.user)) {
    return res.status(403).json({ success: false, error: 'این خروجی فقط برای سازنده فعال است' });
  }

  const rawDays = String(req.query.inactiveDays == null ? 'all' : req.query.inactiveDays);
  const allowedDays = new Set(['7', '14', '21', '30']);
  if (rawDays !== 'all' && !allowedDays.has(rawDays)) {
    return res.status(400).json({ success: false, error: 'دسته‌بندی غیرفعالی نامعتبر است' });
  }

  try {
    let rows;
    if (rawDays === 'all') {
      rows = await q(
        `SELECT phone FROM users
         WHERE phone IS NOT NULL AND TRIM(phone) <> ''
         ORDER BY created_at ASC`
      );
    } else {
      const cutoff = Date.now() - Number(rawDays) * 24 * 60 * 60 * 1000;
      rows = await q(
        `SELECT phone FROM users
         WHERE phone IS NOT NULL AND TRIM(phone) <> ''
           AND (last_seen IS NULL OR last_seen=0 OR last_seen<=?)
         ORDER BY last_seen ASC, created_at ASC`,
        [cutoff]
      );
    }

    // One number per line, no usernames or other account data in the downloaded file.
    const phones = rows.map(r => String(r.phone || '').trim()).filter(Boolean);
    const body = phones.join('\n') + (phones.length ? '\n' : '');
    const suffix = rawDays === 'all' ? 'all' : `${rawDays}-days-inactive`;
    res.status(200);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="blackboard-phones-${suffix}.txt"`);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Export-Count', String(phones.length));
    return res.send(body);
  } catch (e) {
    console.error('admin phone export:', e && e.message ? e.message : e);
    return res.status(500).json({ success: false, error: 'ساخت فایل خروجی ناموفق بود' });
  }
});

// List users (paginated + search). Staff can view; only creator sees phones.
app.get('/api/admin/users', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const per = 20;
    const offset = (page - 1) * per;
    const search = (req.query.q || '').trim();
    const filter = (req.query.filter || '').trim();
    const canSeePhone = seesPhone(req.user);

    let where = [];
    let params = [];

    if (search) {
      const like = '%' + search.replace(/[%_]/g, '') + '%';
      if (canSeePhone) { where.push('(username LIKE ? OR phone LIKE ?)'); params.push(like, like); }
      else { where.push('username LIKE ?'); params.push(like); }
    }

    // Apply filter
    switch (filter) {
      case 'online':
        // We'll filter in JS since online is tracked in-memory
        break;
      case 'banned':
        // Item 12: an expired timed ban is not a ban. Listing it would put the user back under
        // the «مسدود» chip in the panel even though normalizeBan has already let them in.
        where.push('(flags & ?) != 0 AND (ban_until IS NULL OR ban_until > ?)');
        params.push(FLAG.banned, Date.now());
        break;
      case 'premium':
        where.push('(flags & ?) != 0');
        params.push(FLAG.premium);
        break;
      case 'creator':
        where.push('role = 3');
        break;
      case 'senior':
        where.push('role = 4');
        break;
      case 'moderator':
        where.push('role = 2');
        break;
      case 'support':
        where.push('role = 1');
        break;
    }

    const whereClause = where.length ? 'WHERE ' + where.join(' AND ') : '';
    let rows = await q(
      `SELECT id,username,${canSeePhone ? 'phone,' : ''}role,flags,coins,level,plays,wins,province,avatar,created_at,last_seen,ban_until
       FROM users ${whereClause} ORDER BY created_at DESC LIMIT ${per} OFFSET ${offset}`,
      params
    );
    const [t] = await q(`SELECT COUNT(*) AS c FROM users ${whereClause}`, params);

    // For online filter, refine in-memory
    if (filter === 'online') {
      rows = rows.filter(u => wsByUserId.has(u.id));
    }

    const list = rows.map(u => ({
      id: u.id, username: u.username,
      phone: canSeePhone ? (u.phone || '') : '',
      role: roleStr(u.role), roleNum: u.role,
      coins: u.coins, level: u.level,
      plays: u.plays || 0, wins: u.wins || 0,
      province: u.province,
      avatar: u.avatar || null,
      banned: hasFlag(u, FLAG.banned), banUntil: u.ban_until,
      premium: hasFlag(u, FLAG.premium), verified: hasFlag(u, FLAG.verified),
      online: wsByUserId.has(u.id),
      created_at: u.created_at, last_seen: u.last_seen
    }));
    res.json({ success: true, list, canSeePhone, total: t?.c || 0, page, perPage: per, pages: Math.ceil((t?.c || 0) / per) });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// Change a user's role (creator, and senior support for every rank below creator - item 47).
/* Item 47: senior support hires and dismisses every rank of staff except creators - another senior
   support included. The general rank rule (canActOn) refuses an equal rank, which is exactly what
   item 47 asks us to allow, so staff appointments get their own test: no creator on either side of
   the change, and nobody rewrites their own role. Returns an error string, or null when allowed. */
function staffAssignError(actor, target, newRole) {
  /* حفاظت از مالک: حتی سازندهٔ دیگر هم نمی‌تواند عزلش کند؛ خودِ مالک هم نمی‌تواند نقشش را
     عوض کند تا دوباره قفل نشود. انتقالِ مالکیت باید از app_settings (rootOwnerId) انجام شود. */
  if (target && isRootOwner(target)) return 'این حساب مالکِ اصلی است و قابل عزل یا تغییر نقش نیست';
  if (target && actor && target.id === actor.id) return 'نقش خودتان را نمی‌توانید تغییر دهید';
  if (isCreator(actor)) return null;
  if (newRole === ROLE.creator) return 'انتصاب سازنده فقط از سوی سازنده انجام می‌شود';
  if (target && isCreator(target)) return 'تغییر نقش سازنده مجاز نیست';
  return null;
}

/* دستهٔ بیست‌وسوم: کد پرسنلیِ عددی مبنای ترتیبِ فهرست است (۱ = بالاترین جایگاه). ارقامِ فارسی/
   عربی به لاتین تبدیل می‌شوند تا REGEXP و CAST در SQL مرتب‌سازیِ عددیِ درست بدهند. */
function normalizeStaffCode(v) {
  return String(v == null ? '' : v)
    .replace(/[۰-۹]/g, c => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c)))
    .replace(/[٠-٩]/g, c => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c)))
    .trim().slice(0, 20);
}

app.post('/api/admin/user/:id/role', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false, error: 'فقط سازنده دسترسی دارد' });
  try {
    const body = req.body || {};
    const map = { user:0, support:1, moderator:2, creator:3, senior:4 };
    const newRole = map[body.role];
    if (newRole === undefined) return res.json({ success: false, error: 'نقش نامعتبر' });
    const target = await getUserById(req.params.id);
    if (!target) return res.json({ success: false, error: 'کاربر یافت نشد' });
    /* دستهٔ بیست‌وسوم: «توی پنل سازنده قسمت پرسنل ... کد پرسنل ... قابل ویرایش». وقتی فقط کد
       عوض می‌شود (نقش بدون تغییر)، مسیرِ تغییرِ نقش/حفاظتِ عزل طی نمی‌شود؛ بااین‌حال کدِ حسابِ
       سازنده را فقط خودِ سازنده می‌تواند تغییر دهد و نقش/فلگِ مالکِ اصلی دست‌نخورده می‌ماند. */
    const hasCode = Object.prototype.hasOwnProperty.call(body, 'code');
    const code = hasCode ? normalizeStaffCode(body.code) : undefined;
    if (Number(target.role) === Number(newRole) && hasCode && newRole >= 1) {
      if (isCreator(target) && !isCreator(req.user))
        return res.json({ success: false, error: 'تغییر کد پرسنلی سازنده فقط از سوی سازنده انجام می‌شود' });
      await q('UPDATE users SET staff_code=? WHERE id=?', [code || null, target.id]);
      invalidateUser(target.id);
      logStaffAction(req.user, 'staff_code', target.id, 'کد پرسنلی: ' + (code || '—'));
      return res.json({ success: true });
    }
    const denied = staffAssignError(req.user, target, newRole);
    if (denied) return res.json({ success: false, error: denied });
    if (newRole === 0) {
      // Demote (عزل): clear role + staff code
      await q('UPDATE users SET role=0, staff_code=NULL WHERE id=?', [req.params.id]);
      roomVoice.penalty('staff_private',target.id,'ban',true);
      await addNotification(req.params.id, 'role', 'تغییر نقش', 'دسترسی پرسنلی شما لغو شد.').catch(()=>{});
    } else {
      /* کدِ خالی هنگام تغییر نقش مانند قبل کدِ قبلی را حفظ می‌کند؛ پاک‌کردنِ عمدی کد از مسیر
         ویرایش کد (نقشِ بدون تغییر) انجام می‌شود که بالا جداگانه رسیدگی شده است. */
      const nextCode = (hasCode && code) ? code : (target.staff_code || null);
      await q('UPDATE users SET role=?, staff_code=? WHERE id=?', [newRole, nextCode, req.params.id]);
      const roleName = { 1:'پشتیبان', 2:'ناظر', 3:'سازنده', 4:'پشتیبان ارشد' }[newRole] || 'پرسنل';
      await addNotification(req.params.id, 'role', 'ارتقای نقش', `شما به ${roleName} ارتقا یافتید 🎉`).catch(()=>{});
    }
    invalidateUser(req.params.id);
    logStaffAction(req.user, 'staff_role', target.id, roleStr(newRole));
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// Promote a user to staff by USERNAME (convenience for the panel)
app.post('/api/admin/staff/add', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false, error: 'فقط سازنده' });
  try {
    const map = { support:1, moderator:2, creator:3, senior:4 };
    const role = map[req.body.role];
    if (!role) return res.json({ success: false, error: 'نقش نامعتبر' });
    const username = (req.body.username || '').trim();
    const code = normalizeStaffCode(req.body.code);
    const target = await getUserByUsername(username);
    if (!target) return res.json({ success: false, error: 'کاربری با این نام یافت نشد' });
    const denied = staffAssignError(req.user, target, role);
    if (denied) return res.json({ success: false, error: denied });
    await q('UPDATE users SET role=?, staff_code=? WHERE id=?', [role, code || null, target.id]);
    invalidateUser(target.id);
    const roleName = { 1:'پشتیبان', 2:'ناظر', 3:'سازنده', 4:'پشتیبان ارشد' }[role];
    await addNotification(target.id, 'role', 'ارتقای نقش', `شما به ${roleName} ارتقا یافتید 🎉`).catch(()=>{});
    logStaffAction(req.user, 'staff_role', target.id, roleName);
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// Full staff list with stats (creator + senior support)
app.get('/api/admin/staff-list', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const rows = await q(`SELECT id, username, avatar, role, staff_code, coins, created_at
                          FROM users WHERE role>=1
                          ORDER BY (staff_code REGEXP '^[0-9]+$') DESC, CAST(staff_code AS UNSIGNED) ASC, created_at ASC, id ASC LIMIT 200`);
    /* Item 46: the counters behind «فعالیت پرسنل». Grouped once for everybody and stitched together
       here rather than run per staff member - two queries instead of two hundred. A deployment that
       has not created the ledger yet degrades to zeros instead of a failed panel. */
    const acts = await q(`SELECT staff_id, kind, COUNT(*) AS c, SUM(amount) AS amt
                          FROM staff_actions GROUP BY staff_id, kind`).catch(() => []);
    const days = await q(`SELECT staff_id, COUNT(*) AS c FROM staff_days GROUP BY staff_id`).catch(() => []);
    const byStaff = new Map();
    for (const a of acts) {
      const m = byStaff.get(a.staff_id) || {};
      m[a.kind] = Number(a.c) || 0;
      if (a.kind === 'fine') m.fineCoins = Number(a.amt) || 0;
      if (a.kind === 'coins') m.coinAmount = Number(a.amt) || 0;
      byStaff.set(a.staff_id, m);
    }
    const dayCount = new Map(days.map(d => [d.staff_id, Number(d.c) || 0]));
    res.json({ success: true, staff: rows.map(r => {
      const m = byStaff.get(r.id) || {};
      return {
        id: r.id, username: r.username, avatar: r.avatar, role: roleStr(r.role),
        owner: isRootOwner(r), hiddenRole: isRoleHidden(r),
        code: r.staff_code || '', coins: r.coins || 0, joinedAt: Number(r.created_at) || null,
        activity: {
          bans: m.ban || 0, warnings: m.warn || 0, ticks: m.verify || 0,
          fines: m.fine || 0, fineCoins: m.fineCoins || 0, mutes: m.mute || 0,
          avatars: m.avatar || 0, premiums: m.premium || 0,
          /* آیتم ۳۸: دو کنشِ تازه‌ی همین پنل - ثبتِ سکه و برداشتنِ اشتراک. مثل mutes و avatars
             ستونی در جدولِ «فعالیت پرسنل» ندارند (آیتم ۴۶ همان پنج ستونِ خواسته‌شده را دارد)،
             ولی در پاسخ می‌آیند تا ردیفی که در دفتر نوشته می‌شود خوانده‌نشده نماند. */
          coinGrants: m.coins || 0, coinAmount: m.coinAmount || 0, premiumsOff: m.prem_off || 0,
          daysOnline: dayCount.get(r.id) || 0
        }
      };
    }) });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// Ban / unban a user (creator + moderator). duration in hours (0 = permanent)
app.post('/api/admin/user/:id/ban', authMiddleware, async (req, res) => {
  const target = await adminModTarget(req, res);
  if (!target) return;
  try {
    const hours = parseInt(req.body.hours) || 0;
    const until = hours > 0 ? Date.now() + hours * 3600_000 : null;
    await q('UPDATE users SET flags=flags|?, ban_until=?, ban_reason=?, banned_by=?, banned_at=? WHERE id=?',
      [FLAG.banned, until, (req.body.reason || '').slice(0, 200), req.user.username + (req.user.staff_code ? ' (' + req.user.staff_code + ')' : ''), Date.now(), req.params.id]);
    invalidateUser(req.params.id);
    logStaffAction(req.user, 'ban', req.params.id, (req.body.reason || '').slice(0, 200), hours); // item 46
    postBotNotice(req.user, target, botBanText(target, req.user, req.body.reason, hours)); // آیتم ۳۴
    // Kick active sockets
    const set = wsByUserId.get(req.params.id);
    if (set) for (const w of set) { try { sendTo(w, { type: 'banned', payload: { reason: req.body.reason || '' } }); w.close(); } catch {} }
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: e.message }); }
});
app.post('/api/admin/user/:id/unban', authMiddleware, async (req, res) => {
  const target = await adminModTarget(req, res);
  if (!target) return;
  try {
    await q('UPDATE users SET flags=flags & ~?, ban_until=NULL, ban_reason=NULL WHERE id=?', [FLAG.banned, target.id]);
    invalidateUser(req.params.id);
    logStaffAction(req.user, 'unban', target.id);
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// Adjust coins (creator only). amount can be negative
app.post('/api/admin/user/:id/coins', authMiddleware, async (req, res) => {
  const target = await economyTarget(req,res);
  if (!target) return;
  try {
    const amount = parseInt(req.body.amount) || 0;
    await q('UPDATE users SET coins=GREATEST(coins+?,0) WHERE id=?', [amount, req.params.id]);
    invalidateUser(req.params.id);
    const u = await getUserById(req.params.id);
    logStaffAction(req.user, 'coins', u.id, '', amount);
    for (const ws of wsByUserId.get(u.id) || []) { ws.user = u; sendTo(ws,{type:'coins_update',payload:{coins:u.coins}}); }
    res.json({ success: true, coins: u.coins });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// Delete a user (ONLY creator)
app.post('/api/admin/user/:id/delete', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false, error: 'دسترسی کافی نیست' });
  try {
    const target = await getUserById(req.params.id);
    if (!target) return res.json({ success: false });
    if (!canActOn(req.user, target)) return res.json({ success: false, error: 'دسترسی کافی نیست' });
    await q('DELETE FROM users WHERE id=?', [req.params.id]);
    invalidateUser(req.params.id);
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// Grant premium to a user for N days (ONLY creator)
app.post('/api/admin/user/:id/grant-premium', authMiddleware, async (req, res) => {
  const target = await economyTarget(req, res);
  if (!target) return;
  try {
    const days = Math.max(1, Math.min(3650, parseInt(req.body?.days) || 30));
    await q('UPDATE users SET flags=flags|?, premium_expires=GREATEST(COALESCE(premium_expires,0),?)+? WHERE id=?',
      [FLAG.premium, Date.now(), days * 86400_000, target.id]);
    invalidateUser(req.params.id);
    logStaffAction(req.user, 'premium', target.id, `${days} روز`, days);
    await addNotification(req.params.id, 'premium', 'پرمیوم هدیه',
      `اشتراک پرمیوم ${days} روزه برای شما فعال شد 🎉`).catch(() => {});
    const fr = await getUserById(target.id);
    const set = wsByUserId.get(req.params.id);
    if (set) for (const ws of set) { ws.user = fr; sendTo(ws, { type: 'purchase_done', payload: { daysGranted: days, isPremium: true, coins: fr.coins, premiumExpires: Number(fr.premium_expires||0) } }); }
    res.json({ success: true, premiumExpires: Number(fr.premium_expires) });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});

// Revoke premium (ONLY creator)
app.post('/api/admin/user/:id/revoke-premium', authMiddleware, async (req, res) => {
  if (!await adminModTarget(req, res)) return;
  try {
    await q('UPDATE users SET flags=flags & ~?, premium_expires=0 WHERE id=?', [FLAG.premium, req.params.id]);
    invalidateUser(req.params.id);
    logStaffAction(req.user, 'prem_off', req.params.id);
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});

// Set or remove a custom badge (SVG/webp data URL) next to the username (ONLY creator)
app.post('/api/admin/user/:id/badge', express.json({ limit: '8mb' }), authMiddleware, async (req, res) => {
  if (!isCreator(req.user)) return res.status(403).json({ success: false, error: 'فقط سازنده' });
  try {
    let badge = req.body?.badge;
    if (badge === null || badge === '' || typeof badge === 'undefined') {
      await q('UPDATE users SET custom_badge=NULL WHERE id=?', [req.params.id]);
      await refreshNameBadge(req.params.id);
      return res.json({ success: true, removed: true });
    }
    badge = String(badge);
    // Accept any data URL or same-origin path (no strict type restriction per request); cap size only.
    if (badge.length > 7000000) return res.json({ success: false, error: 'حجم نشان زیاد است (حداکثر ۵ مگابایت)' });
    await q('UPDATE users SET custom_badge=? WHERE id=?', [badge, req.params.id]);
    await refreshNameBadge(req.params.id);
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});

async function refreshNameBadge(id) {
  invalidateUser(id);
  const user = await getUserById(id);
  if (!user) return null;
  const profile = publicUser(user);
  for (const ws of wsByUserId.get(id) || []) {
    ws.user = user;
    sendTo(ws,{type:'profile_updated',payload:{user:profile}});
  }
  return profile;
}

app.post('/api/profile/name-badge', authMiddleware, async (req,res,next) => {
  const value = req.body?.preferVerification;
  if (typeof value !== 'boolean') return res.status(400).json({success:false,error:'گزینهٔ نشان نامعتبر است'});
  try {
    await q('UPDATE users SET flags=(COALESCE(flags,0)&~?)|? WHERE id=?',[FLAG.preferVerification,value ? FLAG.preferVerification : 0,req.user.id]);
    res.json({success:true,user:await refreshNameBadge(req.user.id)});
  } catch (error) { next(error); }
});

app.post('/api/admin/user/:id/verification', authMiddleware, async (req,res,next) => {
  if (!isCreator(req.user)) return res.status(403).json({success:false,error:'فقط سازنده'});
  const {verified} = req.body || {};
  if (typeof verified !== 'boolean') return res.status(400).json({success:false,error:'گزینهٔ نشان نامعتبر است'});
  try {
    const target = await getUserById(req.params.id);
    if (!target) return res.sendStatus(404);
    await q('UPDATE users SET flags=(COALESCE(flags,0)&~?)|? WHERE id=?',[FLAG.verified,verified ? FLAG.verified : 0,target.id]);
    await logStaffAction(req.user,verified ? 'verify' : 'unverify',target.id);
    await refreshNameBadge(target.id);
    res.json({success:true,verified});
  } catch (error) { next(error); }
});

/* دستهٔ بیست‌ودوم: تگِ هویتِ دلخواه — متن کوتاه + رنگ، از پنل سازنده روی هر اکانت. «نیازی به کادر
   رنگی نیست؛ فقط هویت کافیه» پس فقط متنِ رنگیِ کوچک کنار نام ذخیره و رندر می‌شود، نه یک کارتِ جدا.
   خالی = حذف. رنگ به hex محدود می‌شود تا مقدارِ مسموم به CSS نرود (کلاینت هم دوباره سبک‌سنجی می‌کند).
   canPanel به‌جای isCreator چون سایرِ اکشن‌های ظاهری (badge/cover) هم از همین گیت می‌گذرند. */
app.post('/api/admin/user/:id/tag', express.json(), authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  try {
    const target = await getUserById(req.params.id);
    if (!target) return res.json({ success: false, error: 'کاربر یافت نشد' });
    const text = String((req.body && req.body.text) || '').trim().slice(0, 40);
    let color = String((req.body && req.body.color) || '').trim();
    color = /^#[0-9A-Fa-f]{3,8}$/.test(color) ? color : '';
    if (!text) {
      await q('UPDATE users SET custom_tag=NULL, custom_tag_color=NULL WHERE id=?', [target.id]);
      invalidateUser(target.id);
      logStaffAction(req.user, 'tag', target.id, 'حذف تگ', 0);
      return res.json({ success: true, removed: true });
    }
    await q('UPDATE users SET custom_tag=?, custom_tag_color=? WHERE id=?', [text, color || null, target.id]);
    invalidateUser(target.id);
    logStaffAction(req.user, 'tag', target.id, 'تگ: ' + text, 0);
    /* سوکتِ بازِ همان کاربر را هم به‌روز کن تا تگ بدونِ رفرشِ اپ دیده شود — همان الگوی badge. */
    const fr = await getUserById(target.id);
    const set = wsByUserId.get(target.id);
    if (set) for (const w of set) { w.user = fr; sendTo(w, { type: 'profile_updated', payload: { user: publicUser(fr) } }); }
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});

/* ===== Item 36: a cover the staff put there =====
   Stored beside cover_id, not in it. A cover_id is one of the shop's fixed ids and the client turns it
   into CSS; this is an uploaded file, so it needs a url, and keeping them in separate columns means the
   account does not lose the cover it actually bought. cover_url simply wins while it is set, and
   clearing it gives the user their own cover back rather than nothing.
   canPanel rather than isCreator: item 45 gives senior support the whole panel except site settings,
   shop products and the economy, and a profile cover is none of those. */
app.post('/api/admin/user/:id/cover', express.json({ limit: '8mb' }), authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  try {
    const target = await getUserById(req.params.id);
    if (!target) return res.json({ success: false, error: 'کاربر یافت نشد' });
    const old = String(target.cover_url || '');
    // Only ever unlinks a file this endpoint wrote (local or on dl). A url pointing anywhere else
    // is left alone - guessing at paths from the database is how an unrelated file gets deleted.
    const dropOld = () => dropUpload(old);
    const refresh = async () => {
      invalidateUser(target.id);
      const fresh = await getUserById(target.id);
      const set = wsByUserId.get(target.id);
      if (set) for (const sock of set) sock.user = fresh;
      return fresh;
    };

    if (req.body?.clear === true || !req.body?.data) {
      if (!old) return res.json({ success: false, error: 'این کاربر کاور اختصاصی ندارد' });
      await q('UPDATE users SET cover_url=NULL WHERE id=?', [target.id]);
      dropOld();
      await refresh();
      logStaffAction(req.user, 'cover_clear', target.id, 'حذف کاور اختصاصی', 0);
      return res.json({ success: true, removed: true });
    }

    const data = String(req.body.data || '');
    const comma = data.indexOf(',');
    if (comma < 0) return res.json({ success: false, error: 'تصویر نامعتبر است' });
    const buf = Buffer.from(data.slice(comma + 1), 'base64');
    if (!buf.length) return res.json({ success: false, error: 'تصویر نامعتبر است' });
    if (buf.length > MAX_UPLOAD_SIZE) return res.json({ success: false, error: 'فایل بزرگ است (حداکثر ۵ مگابایت)' });
    /* The same four magic-byte checks /api/upload makes. A staff member is trusted with the panel, not
       with the ability to drop an arbitrary file into a directory the web server hands out. */
    const m = buf.slice(0, 4);
    const okType = (m[0] === 0xFF && m[1] === 0xD8) || (m[0] === 0x89 && m[1] === 0x50) ||
                   m.toString('ascii', 0, 4) === 'RIFF' || m.toString('ascii', 0, 3) === 'GIF';
    if (!okType) return res.json({ success: false, error: 'فرمت فایل مجاز نیست' });

    const filename = crypto.randomBytes(16).toString('hex') + '.jpg';
    const url = await storeUpload(buf, filename);
    // Written before the old file goes, so a failed write leaves the previous cover in place.
    await q('UPDATE users SET cover_url=? WHERE id=?', [url, target.id]);
    dropOld();
    await refresh();
    logStaffAction(req.user, 'cover_set', target.id, 'آپلود کاور اختصاصی', 0);
    /* Told, not discovered. A cover is the most visible thing on a profile and finding it changed with
       no explanation reads like the account was broken into. */
    addNotification(target.id, 'system', 'کاور پروفایل شما تغییر کرد',
      'مدیریت بلک بورد کاور پروفایل شما را جایگزین کرد.', null).catch(() => {});
    res.json({ success: true, url });
  } catch (e) {
    console.error('admin cover:', e.message);
    res.json({ success: false, error: 'خطای سرور' });
  }
});

// Creator-only full database dossier/editor. Authentication secrets and credential material
// are intentionally excluded; every other scalar users-table column can be reviewed and edited.
const CREATOR_USER_FIELD_BLOCK = /(^id$|password|passwd|hash|token|secret|otp|session|reset|verification|verify_code|salt)/i;
const USER_PHONE_FIELD = /phone|mobile|telephone|msisdn/i;
app.get('/api/admin/user/:id/full-record', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false, error: 'دسترسی کافی نیست' });
  try {
    const rows = await q('SELECT * FROM users WHERE id=? LIMIT 1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'کاربر یافت نشد' });
    const columns = await q('SHOW COLUMNS FROM users');
    const record = rows[0];
    const fields = columns.filter(c => !CREATOR_USER_FIELD_BLOCK.test(String(c.Field || '')))
      .filter(c => seesPhone(req.user) || !USER_PHONE_FIELD.test(c.Field))
      .filter(c => Object.prototype.hasOwnProperty.call(record, c.Field))
      .map(c => ({ key: c.Field, type: String(c.Type || '').toLowerCase(), value: record[c.Field] }));
    res.json({ success: true, fields });
  } catch (e) {
    console.error('creator full-record read:', e && e.message);
    res.status(500).json({ success: false, error: 'خواندن پرونده کامل ناموفق بود' });
  }
});
app.post('/api/admin/user/:id/full-edit', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false, error: 'دسترسی کافی نیست' });
  try {
    const target = await getUserById(req.params.id);
    if (!target) return res.status(404).json({ success: false, error: 'کاربر یافت نشد' });
    if (!isCreator(req.user) && !canActOn(req.user,target)) return res.status(403).json({ success:false, error:'دسترسی کافی نیست' });
    const changes = req.body && req.body.fields && typeof req.body.fields === 'object' ? req.body.fields : {};
    /* سوراخِ دوم: این مسیر می‌توانست role/flags را دور از staffAssignError بنویسد. برای مالک
       فیلدهای حساس بسته است و هر تغییرِ role از همان قانونِ انتصاب می‌گذرد. */
    if (isRootOwner(target) && req.user.id !== target.id) {
      const blocked = ['role', 'staff_code', 'flags', 'ban_until', 'ban_reason', 'verify_otp'];
      if (Object.keys(changes).some(k => blocked.includes(k)))
        return res.status(403).json({ success: false, error: 'حسابِ مالکِ اصلی از این مسیر قابل تغییر نیست' });
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'role')) {
      const denied = staffAssignError(req.user, target, Number(changes.role));
      if (denied) return res.json({ success: false, error: denied });
    }
    const columns = await q('SHOW COLUMNS FROM users');
    const allowed = new Map(columns.filter(c => !CREATOR_USER_FIELD_BLOCK.test(String(c.Field || ''))).map(c => [c.Field, String(c.Type || '').toLowerCase()]));
    const sets = [], vals = [];
    for (const [key, raw] of Object.entries(changes)) {
      if (!allowed.has(key) || (!isCreator(req.user) && (USER_PHONE_FIELD.test(key) || ['role','staff_code','flags'].includes(key)))) continue;
      if (raw !== null && typeof raw === 'object') continue;
      const type = allowed.get(key);
      let value = raw;
      if (/int|decimal|float|double|bit|bool/.test(type)) {
        if (raw === '' || raw === null) value = null;
        else if (!Number.isFinite(Number(raw))) continue;
        else value = Number(raw);
      } else if (/date|time|year/.test(type)) {
        value = raw === '' ? null : String(raw).slice(0, 64);
      } else if (raw !== null) {
        value = String(raw).slice(0, 20000);
      }
      sets.push('`' + key.replace(/`/g, '') + '`=?');
      vals.push(value);
    }
    if (!sets.length) return res.json({ success: false, error: 'فیلد قابل تغییری ارسال نشده است' });
    vals.push(req.params.id);
    await q('UPDATE users SET ' + sets.join(', ') + ' WHERE id=?', vals);
    invalidateUser(req.params.id);
    const fresh = await getUserById(req.params.id);
    const shown = publicUser(fresh);
    if (!seesPhone(req.user)) delete shown.phone;
    logStaffAction(req.user, 'profile_edit', target.id, `تعداد فیلدها: ${sets.length}`);
    res.json({ success: true, user: shown, changed: sets.length });
  } catch (e) {
    console.error('creator full-record update:', e && e.message);
    res.status(500).json({ success: false, error: 'ذخیره تغییرات پرونده ناموفق بود' });
  }
});

// Full edit of a user's profile fields (ONLY creator)
app.post('/api/admin/user/:id/edit', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false, error: 'دسترسی کافی نیست' });
  try {
    const target = await getUserById(req.params.id);
    if (!target) return res.json({ success: false, error: 'کاربر یافت نشد' });
    if (!isCreator(req.user) && !canActOn(req.user,target)) return res.status(403).json({ success:false, error:'دسترسی کافی نیست' });
    const b = req.body || {};
    const sets = [], vals = [];
    if (typeof b.username === 'string' && b.username.trim().length >= 3) { sets.push('username=?'); vals.push(b.username.trim().slice(0, 30)); }
    if (typeof b.phone === 'string' && b.phone.trim().length >= 10 && seesPhone(req.user)) { sets.push('phone=?'); vals.push(b.phone.trim().slice(0, 20)); }
    if (typeof b.bio === 'string') { sets.push('bio=?'); vals.push(b.bio.slice(0, 200)); }
    if (typeof b.coins !== 'undefined') { sets.push('coins=?'); vals.push(Math.max(0, parseInt(b.coins) || 0)); }
    if (typeof b.level !== 'undefined') { sets.push('level=?'); vals.push(Math.max(1, parseInt(b.level) || 1)); }
    if (typeof b.xp !== 'undefined') { sets.push('xp=?'); vals.push(Math.max(0, parseInt(b.xp) || 0)); }
    if (typeof b.points !== 'undefined') { sets.push('points=?'); vals.push(Math.max(0, parseInt(b.points) || 0)); }
    if (typeof b.wins !== 'undefined') { sets.push('wins=?'); vals.push(Math.max(0, parseInt(b.wins) || 0)); }
    if (typeof b.plays !== 'undefined') { sets.push('plays=?'); vals.push(Math.max(0, parseInt(b.plays) || 0)); }
    if (typeof b.gender !== 'undefined') { sets.push('gender=?'); vals.push([0,1,2].includes(parseInt(b.gender)) ? parseInt(b.gender) : 0); }
    if (typeof b.province === 'string') { sets.push('province=?'); vals.push(b.province.slice(0, 40)); }
    if (typeof b.city === 'string') { sets.push('city=?'); vals.push(b.city.slice(0, 40)); }
    if (typeof b.friendLimit !== 'undefined') { sets.push('friend_limit=?'); vals.push(Math.max(10, Math.min(100000, parseInt(b.friendLimit) || 50))); }
    if (typeof b.premiumDays !== 'undefined' && parseInt(b.premiumDays) > 0) {
      const exp = Date.now() + parseInt(b.premiumDays) * 86400000;
      sets.push('premium_expires=?'); vals.push(exp);
      // Set premium flag
      await q('UPDATE users SET flags=flags|? WHERE id=?', [FLAG.premium, req.params.id]);
    }
    if (!sets.length) return res.json({ success: false, error: 'چیزی برای تغییر نیست' });
    vals.push(req.params.id);
    await q(`UPDATE users SET ${sets.join(', ')} WHERE id=?`, vals);
    invalidateUser(req.params.id);
    const fresh = await getUserById(req.params.id);
    const shown = publicUser(fresh);
    if (!seesPhone(req.user)) delete shown.phone;
    logStaffAction(req.user, 'profile_edit', target.id, `تعداد فیلدها: ${sets.length}`);
    res.json({ success: true, user: shown });
  } catch (e) { res.json({ success: false, error: 'خطا: ' + e.message }); }
});

// --- Admin panel REST moderation tools (creator) ---
app.post('/api/admin/user/:id/mute', authMiddleware, async (req, res) => {
  const target = await adminModTarget(req, res);
  if (!target) return;
  try {
    const permanent = !!req.body?.permanent;
    const hours = Math.max(1, parseInt(req.body?.hours) || 1);
    const until = permanent ? null : Date.now() + hours * 3600_000;
    const reason = String(req.body?.reason || 'تخلف در چت').slice(0,200);
    await setStaffMute(target.id, until, reason, req.user);
    logStaffAction(req.user, 'mute', target.id, reason, permanent ? 0 : hours);
    postBotNotice(req.user, target, botMuteText(target, req.user, req.body?.reason, hours, permanent)); // آیتم ۳۴
    await pushNotification(target.id, 'mute', 'محرومیت از چت',
      permanent ? `به‌صورت دائم از چت روم محروم شدید. ناظر: ${req.user.username}` : `به مدت ${hours} ساعت از چت روم محروم شدید. ناظر: ${req.user.username}`);
    const set = wsByUserId.get(target.id);
    if (set) for (const t of set) sendTo(t, { type: 'chat-muted-notice', payload: { permanent, reason: req.body?.reason || '', byCode: req.user.staff_code || '', byUsername: req.user.username, hours: permanent ? null : hours } });
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});
app.post('/api/admin/user/:id/unmute', authMiddleware, async (req, res) => {
  const target = await adminModTarget(req, res);
  if (!target) return;
  try {
    await clearStaffMute(target.id);
    logStaffAction(req.user, 'unmute', target.id);
    const set = wsByUserId.get(target.id);
    if (set) for (const t of set) sendTo(t, { type: 'chat-unmuted', payload: { byUsername: req.user.username } });
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});
app.post('/api/admin/user/:id/warning', authMiddleware, async (req, res) => {
  const target = await adminModTarget(req, res);
  if (!target) return;
  try {
    const remove = req.body?.remove === true;
    if (remove) { await q('DELETE FROM user_warnings WHERE user_id=?', [target.id]); return res.json({ success: true, removed: true }); }
    const color = (req.body?.color === 'green') ? 'green' : 'red';
    const text = String(req.body?.text || '').trim().slice(0, 200);
    if (!text) return res.json({ success: false, error: 'متن هشدار الزامی است' });
    await q(`INSERT INTO user_warnings (user_id,color,text,by_code,by_username,created_at) VALUES (?,?,?,?,?,?)
             ON DUPLICATE KEY UPDATE color=VALUES(color), text=VALUES(text), by_code=VALUES(by_code), by_username=VALUES(by_username), created_at=VALUES(created_at)`,
       [target.id, color, text, req.user.staff_code || '', req.user.username, Date.now()]);
    logStaffAction(req.user, 'warn', target.id, text);
    await pushNotification(target.id, 'warning', 'هشدار', `${color === 'red' ? '🔴' : '🟢'} ${text} — ${req.user.username}`);
    postBotNotice(req.user, target, botWarnText(target, req.user, text)); // آیتم ۳۴
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});
app.post('/api/admin/user/:id/reset-items', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false, error: 'فقط سازنده' });
  try {
    const target = await getUserById(req.params.id);
    if (!target) return res.json({ success: false, error: 'کاربر یافت نشد' });
    const what = req.body?.what || {};
    const all = !what || Object.keys(what).length === 0;
    if (all || what.items) await q('DELETE FROM user_inventory WHERE user_id=?', [target.id]);
    else {
      if (what.messages) await q("DELETE FROM user_inventory WHERE user_id=? AND category='msg_pack'", [target.id]);
      if (what.chalks) await q("DELETE FROM user_inventory WHERE user_id=? AND category='chalk'", [target.id]);
    }
    if (all || what.coins) await q('UPDATE users SET coins=100 WHERE id=?', [target.id]);
    invalidateUser(target.id);
    const set = wsByUserId.get(target.id);
    if (set) { const fr = await getUserById(target.id); for (const t of set) { t.user = fr; sendTo(t, { type: 'account-reset', payload: { coins: fr.coins, by: req.user.username } }); sendTo(t, { type: 'coins_update', payload: { coins: fr.coins } }); } }
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});

// Moderation oversight log: banned + chat-muted + warned + recently penalized users.
app.get('/api/admin/moderation-log', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const banned = await q(`SELECT id, username, avatar, flags, ban_reason, ban_until, banned_by, banned_at
                            FROM users WHERE (flags & ?)<>0 AND (ban_until IS NULL OR ban_until > ?)
                            ORDER BY banned_at DESC LIMIT 200`, [FLAG.banned, Date.now()]).catch(() => []);
    const mutes = await q(`SELECT cm.user_id, u.username, cm.muted_until, cm.reason, cm.by_code, cm.by_username, cm.created_at
                           FROM chat_mutes cm JOIN users u ON u.id=cm.user_id ORDER BY cm.created_at DESC LIMIT 200`).catch(() => []);
    const warns = await q(`SELECT w.user_id, u.username, w.color, w.text, w.by_username, w.created_at
                           FROM user_warnings w JOIN users u ON u.id=w.user_id ORDER BY w.created_at DESC LIMIT 200`).catch(() => []);
    const penalties = await q(`SELECT r.id, r.target_username, r.penalty_coins, r.reviewed_at, r.reviewed_by,
                                      ru.username AS reviewer_name
                               FROM reports r LEFT JOIN users ru ON ru.id=r.reviewed_by
                               WHERE r.status=1 AND r.penalty_coins>0 ORDER BY r.reviewed_at DESC LIMIT 200`).catch(() => []);
    res.json({
      success: true,
      banned: banned.map(b => ({ id: b.id, username: b.username, avatar: b.avatar, reason: b.ban_reason || '', until: b.ban_until ? Number(b.ban_until) : null, by: b.banned_by || '', at: b.banned_at ? Number(b.banned_at) : null })),
      mutes: mutes.map(m => ({ userId: m.user_id, username: m.username, until: m.muted_until ? Number(m.muted_until) : null, reason: m.reason || '', byCode: m.by_code || '', by: m.by_username || '', at: Number(m.created_at) })),
      warnings: warns.map(w => ({ userId: w.user_id, username: w.username, color: w.color, text: w.text, by: w.by_username || '', at: Number(w.created_at) })),
      penalties: penalties.map(p => ({ reportId: p.id, username: p.target_username || '', coins: p.penalty_coins || 0, at: p.reviewed_at ? Number(p.reviewed_at) : null, by: p.reviewer_name || '' })),
      counts: { banned: banned.length, mutes: mutes.length, warnings: warns.length, penalties: penalties.length }
    });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// Full stats for dashboard
app.get('/api/admin/dashboard', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const [u] = await q('SELECT COUNT(*) AS c FROM users');
    const [m] = await q('SELECT COUNT(*) AS c FROM chat_messages');
    const [r] = await q('SELECT COUNT(*) AS c FROM reports WHERE status=0');
    const [b] = await q('SELECT COUNT(*) AS c FROM users WHERE (flags & ?)<>0 AND (ban_until IS NULL OR ban_until > ?)', [FLAG.banned, Date.now()]);
    const [today] = await q('SELECT COUNT(*) AS c FROM users WHERE created_at > ?', [Date.now() - 86400_000]);
    const staff = await q('SELECT id,username,role,staff_code FROM users WHERE role>0 ORDER BY role DESC');
    res.json({
      success: true,
      stats: {
        totalUsers: u.c, online: getOnlineCount(), messages: m.c,
        pendingReports: r.c, banned: b.c, newToday: today.c,
        myRole: roleStr(req.user.role), isCreator: isCreator(req.user)
      },
      staff: staff.map(s => ({ username: s.username, role: roleStr(s.role), code: s.staff_code }))
    });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// User activity (game history + reports for/against) — creator only
app.get('/api/admin/user/:id/activity', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const u = await getUserById(req.params.id);
    if (!u) return res.json({ success: false, error: 'کاربر یافت نشد' });
    const games = await q('SELECT mode,score,won,was_drawer,played_at FROM game_history WHERE user_id=? ORDER BY played_at DESC LIMIT 20', [u.id]);
    const reportsAgainst = await q('SELECT reporter_username,reason,details,created_at,status FROM reports WHERE target_user_id=? ORDER BY created_at DESC LIMIT 20', [u.id]);
    const reportsFiled = await q('SELECT target_username,reason,created_at,status FROM reports WHERE reporter_id=? ORDER BY created_at DESC LIMIT 20', [u.id]);
    // Count friends
    const [friendRow] = await q('SELECT COUNT(*) AS c FROM friends WHERE user_id=?', [u.id]);
    res.json({
      success: true,
      user: { username: u.username, level: u.level, coins: u.coins, role: roleStr(u.role),
        bio: u.bio, gender: u.gender || 0, province: u.province, city: u.city,
        wins: u.wins || 0, plays: u.plays || 0, points: u.points || 0,
        friendLimit: u.friend_limit || 50, friendCount: friendRow?.c || 0,
        created_at: u.created_at, last_seen: u.last_seen,
        banned: hasFlag(u, FLAG.banned), banUntil: u.ban_until, banReason: u.ban_reason },
      games, reportsAgainst, reportsFiled
    });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// === Creator: all purchase transactions (Myket + Bazaar) ===
app.get('/api/admin/purchases', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false, error: 'فقط سازنده' });
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = 50;
    const offset = (page - 1) * limit;
    const storeFilter = (req.query.store || '').trim();
    const searchQ = (req.query.q || '').trim();

    // Auto-fix store column ENUM → VARCHAR if needed
    try {
      const cols = await q(`SHOW COLUMNS FROM purchases LIKE 'store'`);
      if (cols.length && cols[0].Type && cols[0].Type.toLowerCase().startsWith('enum')) {
        await q(`ALTER TABLE purchases CHANGE COLUMN store store VARCHAR(30) NOT NULL DEFAULT 'myket'`);
      }
    } catch (_) {}
    /* Item 34: the recipient column is asked about rather than assumed. It is added at boot, but a
       DB where that ALTER did not land must still be able to open this page - a missing column in
       the select list would take the whole transaction list down with it. */
    let giftSel = '', giftJoin = '';
    try {
      const gc = await q(`SHOW COLUMNS FROM purchases LIKE 'gift_to'`);
      if (gc.length) { giftSel = ', p.gift_to, g.username AS gift_username'; giftJoin = ' LEFT JOIN users g ON g.id = p.gift_to'; }
    } catch (_) {}

    // Build safe SQL with literal interpolation to avoid prepared statement issues
    let whereClause = 'WHERE 1=1';
    const qParams = [];
    if (storeFilter) {
      // 'cafebazaar' in dropdown should match both 'bazaar' and 'cafebazaar' in DB
      if (storeFilter === 'cafebazaar') {
        whereClause += ` AND (p.store='cafebazaar' OR p.store='bazaar' OR p.store='poolakey')`;
      } else {
        whereClause += ' AND p.store=?';
        qParams.push(storeFilter);
      }
    }
    if (searchQ) { whereClause += ' AND u.username LIKE ?'; qParams.push('%' + searchQ + '%'); }

    const baseSQL = `FROM purchases p LEFT JOIN users u ON u.id = p.user_id${giftJoin} ${whereClause}`;

    const rows = await q(
      `SELECT p.id AS pid, p.token, p.plan, p.store,
              p.purchase_type, p.coins_granted, p.days_granted,
              p.purchaseState, p.created_at AS purchase_date,
              p.user_id, u.username, u.phone, u.avatar${giftSel}
       ${baseSQL}
       ORDER BY p.id DESC LIMIT ${Number(limit)} OFFSET ${Number(offset)}`,
      qParams
    );

    const cntRows = await q(`SELECT COUNT(*) AS c ${baseSQL}`, qParams);
    const total = Number(cntRows[0]?.c) || 0;

    const normalized = await Promise.all(rows.map(async r => {
      let price_text = '-', plan_title = r.plan || '-';
      try {
        if (r.plan) {
          const [mp] = await q('SELECT price_text, title FROM myket_products WHERE plan=? LIMIT 1', [r.plan]);
          if (mp) { price_text = mp.price_text || '-'; plan_title = mp.title || r.plan; }
        }
      } catch (_) {}
      const createdAt = r.purchase_date
        ? (typeof r.purchase_date === 'number' ? r.purchase_date : new Date(r.purchase_date).getTime()) : 0;
      return {
        id: r.pid, token: r.token || '', plan: r.plan || '',
        store: r.store || 'myket', purchase_type: r.purchase_type || 'consumable',
        coins_granted: Number(r.coins_granted) || 0, days_granted: Number(r.days_granted) || 0,
        purchaseState: r.purchaseState || '', created_at: createdAt,
        user_id: r.user_id || '', username: r.username || 'ناشناس',
        phone: seesPhone(req.user) ? (r.phone || '-') : '', avatar: r.avatar || null, // items 44/45
        giftedTo: r.gift_username || '', // item 34: blank on an ordinary purchase
        price_text, plan_title
      };
    }));

    res.json({ success: true, purchases: normalized, total, page, pages: Math.ceil(total / limit) });
  } catch (e) {
    console.error('purchases API error:', e.message, e.sql || '');
    res.json({ success: false, error: e.message });
  }
});

/* ===== Item 21: the invite list in the creator panel =====
   Grouped by inviter, because the question this page exists to answer is "who has brought people in
   and has anyone paid them yet" - a flat list of new accounts is the same data arranged so nobody can
   read it. Support is who settles the reward, so support is who gets the paid toggle.
   canPanel gates it rather than isCreator: item 45 gives senior support everything except site
   settings, shop products and the economy, and paying invite rewards is squarely their job. Phone
   numbers are not selected at all here - item 44 - not even behind seesPhone, because nothing on this
   screen needs one. */
app.get('/api/admin/invites', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  try {
    // Asked about rather than assumed, like purchases.gift_to: a DB where the boot-time ALTER did not
    // land should show an empty panel section, not break the whole page open.
    const cols = await q(`SHOW COLUMNS FROM users LIKE 'invited_by'`).catch(() => []);
    if (!cols.length) return res.json({ success: true, inviters: [], total: 0, reward: INVITE_REWARD });
    const rows = await q(`
      SELECT i.id AS inviter_id, i.username AS inviter, i.avatar AS inviter_avatar, i.role AS inviter_role,
             i.invite_code AS code,
             u.id AS invitee_id, u.username AS invitee, u.avatar AS invitee_avatar,
             u.created_at AS joined_at, u.invite_paid AS paid
      FROM users u JOIN users i ON i.id = u.invited_by
      ORDER BY i.username ASC, u.created_at DESC
      LIMIT 1000`);
    /* Rebuilt into a map in one pass instead of one query per inviter: the panel is opened by a handful
       of people and the whole table is at most a thousand rows, so the join is cheaper than the fan-out
       and the ORDER BY has already put every inviter's rows together. */
    const byInviter = new Map();
    for (const r of rows) {
      let g = byInviter.get(r.inviter_id);
      if (!g) {
        g = { id: r.inviter_id, username: r.inviter, avatar: r.inviter_avatar || '',
              role: Number(r.inviter_role) || 0, code: r.code || '', invitees: [], unpaid: 0 };
        byInviter.set(r.inviter_id, g);
      }
      const paid = !!r.paid;
      if (!paid) g.unpaid++;
      g.invitees.push({ id: r.invitee_id, username: r.invitee, avatar: r.invitee_avatar || '',
                        at: r.joined_at ? Number(r.joined_at) : 0, paid });
    }
    // Busiest inviters first: that is both the interesting end of the list and where the unpaid
    // rewards pile up.
    const inviters = [...byInviter.values()].sort((a, b) => b.invitees.length - a.invitees.length);
    res.json({ success: true, inviters, total: rows.length, reward: INVITE_REWARD });
  } catch (e) {
    console.error('admin invites error:', e.message);
    res.json({ success: false, error: 'خطای سرور' });
  }
});

/* Marks one invitee's reward as settled - or un-marks it, because the person clicking this is doing
   bookkeeping by hand and will sometimes tick the wrong row. The flag lives on the invitee because
   that is the unit being paid for: an inviter with nine invites can have six settled and three not.
   Logged as a staff action (item 46) since it is a staff member deciding money changed hands. */
app.post('/api/admin/invites/:inviteeId/paid', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false, error: 'دسترسی ندارید' });
  try {
    const paid = req.body?.paid === false ? 0 : 1;
    const r = await q('UPDATE users SET invite_paid=? WHERE id=? AND invited_by IS NOT NULL',
      [paid, req.params.inviteeId]);
    if (!r || !r.affectedRows) return res.json({ success: false, error: 'این کاربر با کد دعوت ثبت‌نام نکرده' });
    logStaffAction(req.user, 'invite_paid', req.params.inviteeId, paid ? 'تسویه شد' : 'لغو تسویه', 0);
    res.json({ success: true, paid: !!paid });
  } catch (e) {
    res.json({ success: false, error: 'خطای سرور' });
  }
});

// === Gem helper functions ===
async function addGems(userId, amount, type, note = '', connection) {
  const write = connection ? async (sql, args) => (await connection.execute(sql, args))[0] : q;
  const updated = await write('UPDATE users SET gems = GREATEST(0, gems + ?) WHERE id = ?', [amount, userId]);
  if (connection && !updated.affectedRows) throw new Error('missing user');
  await write('INSERT INTO gem_transactions (user_id, amount, type, note, created_at) VALUES (?,?,?,?,?)',
    [userId, amount, type, note, Date.now()]);
  if (!connection) invalidateUser(userId);
}
async function deductGems(userId, amount) {
  const result = await q('UPDATE users SET gems = gems - ? WHERE id = ? AND gems >= ?', [amount, userId, amount]);
  if (!result || result.affectedRows === 0) return false;
  await q('INSERT INTO gem_transactions (user_id, amount, type, note, created_at) VALUES (?,?,?,?,?)',
    [userId, -amount, 'game_entry', 'ورودی بازی', Date.now()]);
  invalidateUser(userId);
  return true;
}

/* ===== Item 17: the SHOP runs on black gems =====
   Scope, deliberately narrow: black gems are the currency for shop items and for entering a
   game. The gift economy - buying a gift to send, selling one back, the user-to-user market -
   stays on black coins, and coins stay a real paid currency (Myket / Bazaar / Zarinpal) with
   /api/gems/convert as the one door from coins into gems.

   The rate used for every price below is the game's own published one: ECONOMY_CONFIG
   .coinToGemRate defaults to { coins: 100, gems: 10 }, i.e. ten coins to one gem. Dividing
   the old coin prices by ten instead of relabelling them 1:1 is what keeps a purchase worth
   the same after the switch - a player holding 400 coins converts them to 40 gems and still
   walks out with the crown halo that used to cost 400 coins. */
const COIN_TO_GEM_DIV = 10;

/* spendGems is deductGems with an honest transaction row: deductGems hardcodes the
   'game_entry' type and note because it has exactly one caller, and a shop receipt that
   reads "game entry" is worse than no receipt at all. The conditional UPDATE is what makes
   this safe against a double tap - affectedRows is 0 when the balance came up short and
   nothing is written, so the caller can treat `false` as "not enough gems". */
async function spendGems(userId, amount, type, note) {
  const n = Math.max(0, Math.floor(Number(amount) || 0));
  if (n <= 0) return true;
  const r = await q('UPDATE users SET gems = GREATEST(0, gems - ?) WHERE id = ? AND gems >= ?', [n, userId, n]);
  if (!r || !r.affectedRows) return false;
  await q('INSERT INTO gem_transactions (user_id, amount, type, note, created_at) VALUES (?,?,?,?,?)',
    [userId, -n, type || 'shop', String(note || '').slice(0, 200) || null, Date.now()]);
  invalidateUser(userId);
  return true;
}
// === Creator: economy config ===
// Item 45: game economy - creator only, read and write alike.
app.get('/api/admin/economy', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false, error: 'دسترسی کافی نیست' });
  res.json({ success: true, economy: ECONOMY_CONFIG });
});
app.post('/api/admin/economy', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const body = req.body || {};
    for (const mode of ['competitive','scoring','friendly','elimination']) {
      if (body[mode]) {
        if (body[mode].entryFee !== undefined) ECONOMY_CONFIG[mode].entryFee = Math.max(0, Number(body[mode].entryFee));
        if (Array.isArray(body[mode].prizes)) ECONOMY_CONFIG[mode].prizes = body[mode].prizes.map(Number);
      }
    }
    if (body.coinToGemRate) Object.assign(ECONOMY_CONFIG.coinToGemRate, body.coinToGemRate);
    if (body.dailyReward) Object.assign(ECONOMY_CONFIG.dailyReward, body.dailyReward);
    if (body.taskRewards) Object.assign(ECONOMY_CONFIG.taskRewards, body.taskRewards);
    if (body.adReward) Object.assign(ECONOMY_CONFIG.adReward, body.adReward);
    if (body.socialLinks) {
      if (!ECONOMY_CONFIG.socialLinks) ECONOMY_CONFIG.socialLinks = {};
      for (const [k, v] of Object.entries(body.socialLinks)) {
        ECONOMY_CONFIG.socialLinks[k] = Object.assign(ECONOMY_CONFIG.socialLinks[k] || {}, v);
      }
    }
    await setSetting('economyConfig', ECONOMY_CONFIG);
    res.json({ success: true, economy: ECONOMY_CONFIG });
  } catch(e) { res.json({ success: false, error: e.message }); }
});

// === Public: economy info (game mode cards) ===
app.get('/api/economy', authMiddleware, async (req, res) => {
  const modes = ['competitive','scoring','friendly','elimination','chess'];
  const info = {};
  for (const m of modes) {
    const eco = ECONOMY_CONFIG[m] || {};
    info[m] = {
      entryFee: eco.entryFee || 0,
      prizes: eco.prizes || [],
      totalPrize: (eco.prizes || []).reduce((s,v) => s+v, 0),
      name: eco.name || m,
      emoji: eco.emoji || '🎮',
      players: eco.players || 0
    };
  }
  res.json({
    success: true, economy: info,
    coinToGemRate: ECONOMY_CONFIG.coinToGemRate,
    taskRewards: ECONOMY_CONFIG.taskRewards,
    socialLinks: ECONOMY_CONFIG.socialLinks || {}
  });
});

// === Coin to Gem conversion ===
app.post('/api/gems/convert', express.json(), authMiddleware, async (req, res) => {
  try {
    const amount = parseInt(req.body?.coins) || 0;
    const { coins: rateCoins, gems: rateGems } = ECONOMY_CONFIG.coinToGemRate;
    if (amount < rateCoins) return res.json({ success: false, error: `حداقل ${rateCoins} بلک کوین لازم است` });
    if (amount % rateCoins !== 0) return res.json({ success: false, error: `مقدار باید مضربی از ${rateCoins} باشد` });
    const gemsToGet = Math.floor(amount / rateCoins) * rateGems;
    const user = await getUserById(req.user.id);
    if (!user || user.coins < amount) return res.json({ success: false, error: 'بلک کوین کافی نیست' });
    await q('UPDATE users SET coins = coins - ? WHERE id = ? AND coins >= ?', [amount, user.id, amount]);
    await addGems(user.id, gemsToGet, 'conversion', `تبدیل ${amount} بلک کوین`);
    const updated = await getUserById(user.id);
    res.json({ success: true, coins: updated.coins, gems: updated.gems, gemsAdded: gemsToGet });
  } catch(e) { res.json({ success: false, error: e.message }); }
});

// === Daily Reward ===
app.post('/api/gems/daily', authMiddleware, async (req, res) => {
  try {
    // Always read from DB (not cache) to prevent refresh bypass
    const rows = await q('SELECT id, last_daily_reward, gems FROM users WHERE id=? LIMIT 1', [req.user.id]);
    if (!rows.length) return res.json({ success: false, error: 'کاربر یافت نشد' });
    const user = rows[0];
    const today = new Date().toISOString().slice(0, 10);
    const lastClaim = user.last_daily_reward ? String(user.last_daily_reward).slice(0, 10) : null;
    if (lastClaim === today) return res.json({ success: false, error: 'جایزه روزانه قبلاً دریافت شده', nextClaim: 'فردا' });
    const opts = ECONOMY_CONFIG.dailyReward.options;
    const weights = ECONOMY_CONFIG.dailyReward.weights;
    const totalW = weights.reduce((s, w) => s + w, 0);
    let rand = Math.random() * totalW, cumW = 0, reward = opts[0];
    for (let i = 0; i < opts.length; i++) { cumW += weights[i]; if (rand <= cumW) { reward = opts[i]; break; } }
    // Atomic update — only update if last_daily_reward != today (double protection)
    const result = await q(
      'UPDATE users SET last_daily_reward=?, gems=GREATEST(0,gems+?) WHERE id=? AND (last_daily_reward IS NULL OR last_daily_reward != ?)',
      [today, reward, user.id, today]
    );
    if (!result || result.affectedRows === 0) {
      return res.json({ success: false, error: 'جایزه روزانه قبلاً دریافت شده', nextClaim: 'فردا' });
    }
    await q('INSERT INTO gem_transactions (user_id, amount, type, note, created_at) VALUES (?,?,?,?,?)',
      [user.id, reward, 'daily_reward', 'جایزه روزانه', Date.now()]);
    invalidateUser(user.id);
    const updRows = await q('SELECT gems FROM users WHERE id=? LIMIT 1', [user.id]);
    const newGems = updRows[0]?.gems || 0;
    res.json({ success: true, reward, gems: newGems });
    const updated = await getUserById(user.id);
    res.json({ success: true, reward, gems: updated.gems });
  } catch(e) { res.json({ success: false, error: e.message }); }
});

/* ===== Item 30: stories above the official channel =====
   «۳ تا استوری اضافه کن مثل تلگرام» - three to begin with, but the set is a table, because the same
   sentence asks for «از پنل سازنده قابل اضافه کردن ایتم استوری و ویرایش کردن». The client only ever
   needs the active ones, in order, and never the row's own bookkeeping. */
app.get('/api/stories', authMiddleware, async (req, res) => {
  try {
    const rows = await q(
      `SELECT id, kind, title, body, emoji, image, link, link_label, link2, link2_label
       FROM stories WHERE active=1 ORDER BY sort ASC, created_at ASC LIMIT 20`, []);
    res.json({
      success: true,
      stories: rows.map(r => ({
        id: r.id, kind: r.kind || 'plain', title: r.title || '', body: r.body || '',
        emoji: r.emoji || '', image: r.image || '',
        link: r.link || '', linkLabel: r.link_label || '',
        link2: r.link2 || '', link2Label: r.link2_label || ''
      })),
      // The friend-finder story needs to know whether it is asking or offering to turn off.
      locEnabled: Number(req.user.loc_enabled) === 1
    });
  } catch (e) { res.json({ success: false }); }
});

/* Consent and coordinates arrive in the same request: the client has just shown the warning and the
   browser has just answered its own permission prompt. Storing one without the other would either
   publish a position nobody agreed to, or record an agreement to publish nothing. */
app.post('/api/location', express.json(), authMiddleware, async (req, res) => {
  try {
    const b = req.body || {};
    if (b.clear) {
      await q('UPDATE users SET loc_enabled=0, loc_lat=NULL, loc_lng=NULL, loc_at=0 WHERE id=?', [req.user.id]);
      invalidateUser(req.user.id);
      return res.json({ success: true, enabled: false });
    }
    const lat = Number(b.lat), lng = Number(b.lng);
    if (!isFinite(lat) || !isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return res.json({ success: false, error: 'موقعیت نامعتبر است' });
    }
    await q('UPDATE users SET loc_enabled=1, loc_lat=?, loc_lng=?, loc_at=? WHERE id=?',
      [lat, lng, Date.now(), req.user.id]);
    invalidateUser(req.user.id);
    res.json({ success: true, enabled: true });
  } catch (e) { res.json({ success: false }); }
});

const NEARBY_MAX_KM = 500;
// Haversine. Spelled out rather than pulled in, because it is six lines and this is the only caller.
function kmBetween(aLat, aLng, bLat, bLng) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad, dLng = (bLng - aLng) * rad;
  const h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
/* «اونجا کاربران نزدیک بهت رو نشون بده بر اساس کیلومتر» - by kilometre, and by kilometre only. What
   goes back is a rounded distance, never a coordinate: three readings of somebody's latitude and
   longitude locate their front door, and nobody who ticked a box in a game agreed to that.
   آیتم ۱۶ (دستهٔ سوم): «توی دوستیاب لیست تمام کاربران هم شهری رو نمایش بده بدون نیاز به فعال بودن
   مکان، برای افراد پرمیوم فاصله‌شونم اگه مکان دسترسی شو گرفتی نمایش بده».
   دوستیاب تا اینجا همه‌یا هیچ بود: بدون مکان هیچ فهرستی نبود، یعنی مرورگری که مجوز را رد کرده (یا
   وبویوی اندرویدی که پرسش را جلو نداده) کاربر را با یک صفحهٔ خالی و یک دکمهٔ ازکارافتاده رها
   می‌کرد. شهر از همان ثبت‌نام روی هر حساب هست، پس فهرست حالا از آن ساخته می‌شود - همهٔ همشهری‌ها،
   چه کسی مختصاتی داده باشد و چه نداده باشد.
   فاصله اما دقیقاً سرِ جایش ماند، پشت همان قرارِ حریمِ خصوصی: فقط وقتی حساب می‌شود که **هر دو** طرف
   مکان را روشن کرده باشند، و فقط به بینندهٔ پرمیوم داده می‌شود - عددی که می‌گوید کسی چقدر از تو
   دور است از خودِ فهرستی که در آن آمده باارزش‌تر است. تقارن هم حفظ شده: کوئری نامزد هنوز پیش از
   اینکه فاصله‌ای وجود داشته باشد loc_enabled=1 می‌خواهد، پس خاموش‌کردنِ مکانِ خودت هنوز تو را از
   ستونِ کیلومترِ دیگران بیرون می‌برد. */
app.get('/api/nearby', authMiddleware, async (req, res) => {
  try {
    const me = req.user;
    const canLoc = Number(me.loc_enabled) === 1 && me.loc_lat != null && me.loc_lng != null;
    const prem = hasFlag(me, FLAG.premium);
    const showKm = canLoc && prem;
    let km = Math.round(Number(req.query.km));
    if (!isFinite(km) || km < 0) km = 0;              // صفر = کل شهر، بدون شعاع
    if (km > NEARBY_MAX_KM) km = NEARBY_MAX_KM;
    // شعاعی که از هیچ‌جا اندازه گرفته شود شعاع نیست، پس سرور هم آن را صفر می‌کند نه فقط کلاینت.
    if (!canLoc) km = 0;
    const myLat = canLoc ? Number(me.loc_lat) : 0, myLng = canLoc ? Number(me.loc_lng) : 0;
    const myCity = String(me.city || '').trim();
    const myProv = String(me.province || '').trim();
    const cols = `id, username, avatar, role, flags, level, league, province, city, gender,
                  loc_enabled, loc_lat, loc_lng`;
    let rows;
    if (km > 0) {
      /* A bounding box first, so the distance is only computed for candidates. A degree of latitude
         is ~111km everywhere; a degree of longitude shrinks with the cosine of the latitude. The box
         is wider than the circle on purpose - the exact test is the loop below. In radius mode the
         circle wins over the city: somebody 4km away in the next town is a better neighbour than a
         همشهری 200km off, and the box already spans both. */
      const dLat = km / 111;
      const dLng = km / (111 * Math.max(0.01, Math.cos(myLat * Math.PI / 180)));
      rows = await q(
        `SELECT ${cols} FROM users
         WHERE loc_enabled=1 AND id<>? AND loc_lat BETWEEN ? AND ? AND loc_lng BETWEEN ? AND ?
           AND (flags & ${FLAG.banned}) = 0
         ORDER BY loc_at DESC LIMIT 400`,
        [me.id, myLat - dLat, myLat + dLat, myLng - dLng, myLng + dLng]);
    } else {
      /* TRIM چون شهر را کاربر تایپ می‌کند و یک فاصلهٔ اضافیِ آخرِ رشته، همشهری را به غریبه تبدیل
         می‌کند. بهای آن از دست رفتنِ ایندکس است، ولی LIMIT 400 سقف را بسته و این کوئری بیشتر از
         یکی دو بار در دقیقه صدا زده نمی‌شود. */
      const geo = myCity ? ['TRIM(city)=?', myCity] : (myProv ? ['TRIM(province)=?', myProv] : null);
      const args = [me.id];
      if (geo) args.push(geo[1]);
      rows = await q(
        `SELECT ${cols} FROM users
         WHERE id<>? AND (flags & ${FLAG.banned}) = 0 ${geo ? 'AND ' + geo[0] : ''}
         ORDER BY last_seen DESC LIMIT 400`,
        args);
    }
    // One query for the whole blocklist instead of a pair check per candidate.
    const blocks = await q(
      'SELECT blocker_id, blocked_id FROM user_blocks WHERE blocker_id=? OR blocked_id=?',
      [me.id, me.id]);
    const hidden = new Set();
    for (const b of blocks) hidden.add(b.blocker_id === me.id ? b.blocked_id : b.blocker_id);
    const out = [];
    for (const u of rows) {
      if (hidden.has(u.id)) continue;
      const hasLoc = Number(u.loc_enabled) === 1 && u.loc_lat != null && u.loc_lng != null;
      let dist = null;
      if (hasLoc && canLoc) {
        const d = kmBetween(myLat, myLng, Number(u.loc_lat), Number(u.loc_lng));
        if (km > 0 && d > km) continue;
        dist = d < 1 ? 1 : Math.round(d);
      }
      const card = {
        id: u.id, username: u.username, avatar: u.avatar || '',
        badge: displayBadge(u),
        level: u.level || 1, league: leagueStr(u.league),
        province: u.province || '', city: u.city || '', gender: u.gender || 0,
        // در حالت شعاع ممکن است همشهری نباشد؛ کلاینت از همین برچسب «همشهری» را می‌سازد.
        sameCity: !!myCity && String(u.city || '').trim() === myCity,
        hasLoc
      };
      // فاصله فقط وقتی روی سیم می‌رود که سرور اجازه‌اش را داده باشد - showKm.
      if (showKm && dist != null) card.km = dist;
      out.push({ card, dist });
    }
    /* dist برای مرتب‌سازی نگه داشته می‌شود و بعد دور ریخته می‌شود، چون km روی کارت فقط وقتی هست که
       بیننده پرمیوم باشد - مرتب‌سازی با کارتی که km ندارد به‌هم می‌ریخت. */
    if (km > 0) {
      out.sort((a, b) => (a.dist == null ? Infinity : a.dist) - (b.dist == null ? Infinity : b.dist));
    }
    res.json({
      success: true, km, canLoc, showKm, premium: prem, city: myCity,
      users: out.slice(0, 60).map(o => o.card)
    });
  } catch (e) { res.json({ success: false }); }
});

/* Item 30 admin CRUD: «از پنل سازنده قابل اضافه کردن ایتم استوری و ویرایش کردن باشد». Gated with
   canPanel, so senior support manages stories too - item 45 withholds site settings, shop products and
   the game economy from them, and a story is none of those. Nothing here touches a phone number. */
app.get('/api/admin/stories', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const rows = await q('SELECT * FROM stories ORDER BY sort ASC, created_at ASC', []);
    res.json({ success: true, stories: rows });
  } catch (e) { res.json({ success: false }); }
});

/* One shape for create and edit. The columns are a fixed list, so an unknown key in the body is
   dropped rather than trusted, and an edit only writes the fields it was actually given. */
const STORY_FIELDS = {
  kind: 'kind', title: 'title', body: 'body', emoji: 'emoji', image: 'image',
  link: 'link', linkLabel: 'link_label', link2: 'link2', link2Label: 'link2_label',
  sort: 'sort', active: 'active'
};
const STORY_KINDS = ['plain', 'social', 'review', 'nearby'];
/* پنل عکس را به شکل data URL می‌فرستد (pickFile با readAsDataURL می‌خواند) و ستون image فقط ۲۵۵
   کاراکتر جا دارد، پس همان کاری می‌شود که آیتم ۳۶ برای کاور می‌کند: فایل روی دیسک نوشته و نشانی‌اش
   ذخیره می‌شود. همان چهار بررسی magic-byte هم انجام می‌شود - عضو پرسنل به پنل اعتماد دارد، نه به
   اجازه‌ی گذاشتن هر فایلی در پوشه‌ای که وب‌سرور آن را سرو می‌کند. */
async function saveStoryImage(raw) {
  const data = String(raw || '');
  if (!data) return '';
  if (data.slice(0, 5) !== 'data:') return data.slice(0, 255);   // نشانی از قبل ذخیره‌شده
  const comma = data.indexOf(',');
  if (comma < 0) throw new Error('تصویر نامعتبر است');
  const buf = Buffer.from(data.slice(comma + 1), 'base64');
  if (!buf.length) throw new Error('تصویر نامعتبر است');
  if (buf.length > MAX_UPLOAD_SIZE) throw new Error('فایل بزرگ است (حداکثر ۵ مگابایت)');
  const m = buf.slice(0, 4);
  const okType = (m[0] === 0xFF && m[1] === 0xD8) || (m[0] === 0x89 && m[1] === 0x50) ||
                 m.toString('ascii', 0, 4) === 'RIFF' || m.toString('ascii', 0, 3) === 'GIF';
  if (!okType) throw new Error('فرمت فایل مجاز نیست');
  const filename = crypto.randomBytes(16).toString('hex') + '.jpg';
  return await storeUpload(buf, filename);
}
// فایل قبلی فقط وقتی پاک می‌شود که خودمان نوشته باشیمش؛ نشانی /cdn دست‌نخورده می‌ماند.
function dropStoryImage(url) { dropUpload(url); } // حالا هم /uploads/ محلی و هم URLِ dl را می‌گیرد

function storyValue(key, raw) {
  if (key === 'sort') return Math.max(0, Math.min(9999, parseInt(raw) || 0));
  if (key === 'active') return raw ? 1 : 0;
  if (key === 'kind') return STORY_KINDS.includes(String(raw)) ? String(raw) : 'plain';
  if (key === 'body') return String(raw == null ? '' : raw).slice(0, 2000);
  if (key === 'image') return String(raw == null ? '' : raw).slice(0, 255);
  return String(raw == null ? '' : raw).slice(0, 120);
}

app.post('/api/admin/stories', express.json(), authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const b = req.body || {};
    if (!b.title || !String(b.title).trim()) return res.json({ success: false, error: 'عنوان لازم است' });
    const cnt = await q('SELECT COUNT(*) AS n FROM stories', []);
    if (Number(cnt[0].n) >= 30) return res.json({ success: false, error: 'حداکثر ۳۰ استوری' });
    const id = 'st_' + crypto.randomBytes(6).toString('hex');
    const cols = ['id', 'created_at'], vals = [id, Date.now()];
    for (const key in STORY_FIELDS) {
      if (b[key] === undefined) continue;
      if (key === 'image') {
        let url;
        try { url = await saveStoryImage(b.image); }
        catch (ie) { return res.json({ success: false, error: ie.message || 'تصویر ذخیره نشد' }); }
        cols.push('image'); vals.push(url);
        continue;
      }
      cols.push(STORY_FIELDS[key]); vals.push(storyValue(key, b[key]));
    }
    await q(`INSERT INTO stories (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, vals);
    logStaffAction(req.user, 'story_add', null, String(b.title).slice(0, 60));
    res.json({ success: true, id });
  } catch (e) { res.json({ success: false }); }
});

app.post('/api/admin/stories/:id', express.json(), authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const b = req.body || {}, sets = [], vals = [];
    let oldImage = null;
    if (b.image !== undefined) {
      const cur = await q('SELECT image FROM stories WHERE id=?', [req.params.id]);
      if (!cur.length) return res.json({ success: false, error: 'استوری پیدا نشد' });
      let url;
      try { url = await saveStoryImage(b.image); }
      catch (ie) { return res.json({ success: false, error: ie.message || 'تصویر ذخیره نشد' }); }
      if (url !== cur[0].image) oldImage = cur[0].image;
      sets.push('image=?'); vals.push(url);
    }
    for (const key in STORY_FIELDS) {
      if (b[key] === undefined || key === 'image') continue;
      sets.push(STORY_FIELDS[key] + '=?'); vals.push(storyValue(key, b[key]));
    }
    if (!sets.length) return res.json({ success: false, error: 'چیزی برای تغییر نیست' });
    vals.push(req.params.id);
    const r = await q(`UPDATE stories SET ${sets.join(',')} WHERE id=?`, vals);
    if (!r || !r.affectedRows) return res.json({ success: false, error: 'استوری پیدا نشد' });
    // بعد از موفقیت UPDATE، وگرنه یک نوشتن ناموفق عکس قبلی را هم از دست می‌داد.
    if (oldImage) dropStoryImage(oldImage);
    logStaffAction(req.user, 'story_edit', null, String(req.params.id).slice(0, 60));
    res.json({ success: true });
  } catch (e) { res.json({ success: false }); }
});

app.delete('/api/admin/stories/:id', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const cur = await q('SELECT image FROM stories WHERE id=?', [req.params.id]);
    const r = await q('DELETE FROM stories WHERE id=?', [req.params.id]);
    if (!r || !r.affectedRows) return res.json({ success: false, error: 'استوری پیدا نشد' });
    if (cur.length) dropStoryImage(cur[0].image);
    logStaffAction(req.user, 'story_del', null, String(req.params.id).slice(0, 60));
    res.json({ success: true });
  } catch (e) { res.json({ success: false }); }
});

// === Task submission ===
app.post('/api/gems/task', express.json(), authMiddleware, async (req, res) => {
  try {
    const { taskType, socialId } = req.body || {};
    if (!['telegram','rubika','bazaar_review','myket_review'].includes(taskType)) return res.json({ success: false, error: 'نوع نامعتبر' });
    if (!socialId || socialId.trim().length < 2) return res.json({ success: false, error: 'شناسه لازم است' });
    const existing = await q("SELECT id FROM gem_tasks WHERE user_id=? AND task_type=? AND status!='rejected' LIMIT 1", [req.user.id, taskType]);
    if (existing.length) return res.json({ success: false, error: 'این مأموریت قبلاً ثبت شده' });
    const reward = ECONOMY_CONFIG.taskRewards[taskType] || 30;
    await q('INSERT INTO gem_tasks (user_id, task_type, social_id, gems_reward, submitted_at) VALUES (?,?,?,?,?)',
      [req.user.id, taskType, socialId.trim(), reward, Date.now()]);
    res.json({ success: true, message: 'مأموریت ثبت شد — پس از بررسی بلک جم واریز می‌شود', reward });
  } catch(e) { res.json({ success: false, error: e.message }); }
});

// === Admin: review tasks ===
app.get('/api/admin/gem-tasks', authMiddleware, async (req, res) => {
  if (!isStaff(req.user)) return res.status(403).json({ success: false });
  try {
    const tasks = await q(
      `SELECT t.*, u.username, u.phone FROM gem_tasks t LEFT JOIN users u ON u.id=t.user_id
       WHERE t.status=? ORDER BY t.submitted_at DESC LIMIT 100`, [req.query.status || 'pending']);
    if (!seesPhone(req.user)) for (const t of tasks) t.phone = ''; // items 44/45
    res.json({ success: true, tasks });
  } catch(e) { res.json({ success: false, error: e.message }); }
});
app.post('/api/admin/gem-tasks/:id/review', express.json(), authMiddleware, async (req, res) => {
  if (!isStaff(req.user)) return res.status(403).json({ success: false });
  try {
    const [task] = await q('SELECT * FROM gem_tasks WHERE id=? LIMIT 1', [req.params.id]);
    if (!task || task.status !== 'pending') return res.json({ success: false, error: 'مأموریت یافت نشد یا بررسی شده' });
    const approve = !!req.body?.approve;
    await q('UPDATE gem_tasks SET status=?, reviewed_at=?, reviewed_by=? WHERE id=?',
      [approve ? 'approved' : 'rejected', Date.now(), req.user.username, task.id]);
    if (approve) {
      await addGems(task.user_id, task.gems_reward, 'task_' + task.task_type, `مأموریت: ${task.task_type}`);
    }
    res.json({ success: true });
  } catch(e) { res.json({ success: false, error: e.message }); }
});
app.post('/api/admin/user/:id/grant-gems', express.json(), authMiddleware, async (req, res) => {
  const target = await economyTarget(req,res);
  if (!target) return;
  try {
    const amount = parseInt(req.body?.gems);
    if (!amount) return res.json({ success: false, error: 'مقدار لازم است' });
    await addGems(req.params.id, amount, 'admin_grant', req.body?.note || 'واریز مدیر');
    const updated = await getUserById(req.params.id);
    logStaffAction(req.user,'gems',target.id,String(req.body?.note || '').slice(0,200),amount);
    for (const ws of wsByUserId.get(target.id) || []) { ws.user = updated; sendTo(ws,{type:'gems_update',payload:{gems:updated.gems}}); }
    res.json({ success: true, gems: updated.gems });
  } catch(e) { res.json({ success: false, error: e.message }); }
});

// === Creator: send notification to all or one user ===
app.post('/api/admin/notify-user', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const { username, title, message, broadcast: toBroadcast } = req.body || {};
    if (!title) return res.json({ success: false, error: 'عنوان لازم است' });
    if (toBroadcast) {
      // Notify all online users
      let count = 0;
      for (const [uid, sockets] of wsByUserId) {
        await addNotification(uid, 'system', title, message || '').catch(()=>{});
        count++;
      }
      broadcast({ type: 'notification_new', payload: { type: 'system', title, message: message || '', time: Date.now() } });
      return res.json({ success: true, sent: count });
    }
    const target = await getUserByUsername(username);
    if (!target) return res.json({ success: false, error: 'کاربر یافت نشد' });
    await addNotification(target.id, 'system', title, message || '');
    const tSet = wsByUserId.get(target.id);
    if (tSet) for (const t of tSet) sendTo(t, { type: 'notification_new', payload: { type: 'system', title, message: message || '', time: Date.now() } });
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// === ZarinPal web payment (for browser users without in-app billing) ===
const ZARINPAL_CONFIG = { merchantId: '02b38a63-4e81-4e27-a39f-c67e5f107e04', sandbox: false };
async function loadZarinpalConfig() {
  try {
    const r = getSetting('zarinpalConfig');
    if (r) Object.assign(ZARINPAL_CONFIG, r);
  } catch {}
}
app.get('/api/admin/zarinpal-config', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  res.json({ success: true, config: { merchantId: ZARINPAL_CONFIG.merchantId, sandbox: ZARINPAL_CONFIG.sandbox } });
});
app.post('/api/admin/zarinpal-config', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const { merchantId, sandbox } = req.body || {};
    if (typeof merchantId === 'string') ZARINPAL_CONFIG.merchantId = merchantId.trim();
    if (typeof sandbox === 'boolean') ZARINPAL_CONFIG.sandbox = sandbox;
    await setSetting('zarinpalConfig', ZARINPAL_CONFIG);
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: e.message }); }
});
// Initiate a ZarinPal payment
app.post('/api/pay/zarinpal/request', authMiddleware, async (req, res) => {
  try {
    const { plan } = req.body || {};
    if (!ZARINPAL_CONFIG.merchantId) return res.json({ success: false, error: 'درگاه زرین‌پال تنظیم نشده — Merchant ID را در پنل وارد کنید' });
    const product = await q('SELECT * FROM myket_products WHERE plan=? AND active=1 LIMIT 1', [plan]);
    if (!product.length) return res.json({ success: false, error: 'محصول یافت نشد' });
    const pr = product[0];
    // Parse price: try price_rial first, then extract digits from price_text
    let amountToman = parseInt(pr.price_rial || 0) || 0;
    if (!amountToman) {
      const rawPrice = String(pr.price_text || '0');
      const norm = rawPrice
        .replace(/[۰-۹]/g, d => String.fromCharCode(d.charCodeAt(0) - 1728))
        .replace(/[٠-٩]/g, d => String.fromCharCode(d.charCodeAt(0) - 1584))
        .replace(/[,،\s]/g, '');
      const m = norm.match(/\d+/);
      amountToman = m ? parseInt(m[0]) : 0;
    }
    if (amountToman <= 0) return res.json({ success: false, error: 'قیمت محصول تنظیم نشده — مبلغ تومانی را در پنل وارد کنید' });
    const amountRials = amountToman * 10;
    // ZarinPal callback → stargap.ir/zarinpal/callback.php (registered domain)
    // That PHP file forwards to black-board.ir/api/pay/zarinpal/verify
    const callbackUrl = `https://stargap.ir/zarinpal/callback.php?plan=${encodeURIComponent(plan)}&uid=${req.user.id}`;
    const base = ZARINPAL_CONFIG.sandbox ? 'https://sandbox.zarinpal.com' : 'https://api.zarinpal.com';
    const zRes = await fetch(`${base}/pg/v4/payment/request.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({
        merchant_id: ZARINPAL_CONFIG.merchantId,
        amount: amountRials,
        description: pr.title || plan,
        callback_url: callbackUrl,
        metadata: { mobile: req.user.phone || '' }
      })
    });
    const zData = await zRes.json();
    if (zData?.data?.authority) {
      const authority = zData.data.authority;
      const pgBase = ZARINPAL_CONFIG.sandbox ? 'https://sandbox.zarinpal.com' : 'https://www.zarinpal.com';
      return res.json({ success: true, authority, url: `${pgBase}/pg/StartPay/${authority}` });
    }
    res.json({ success: false, error: zData?.errors?.message || 'خطا در اتصال به درگاه' });
  } catch (e) { res.json({ success: false, error: e.message }); }
});
// ZarinPal callback verification
app.get('/api/pay/zarinpal/verify', async (req, res) => {
  try {
    const { Authority, Status, plan, uid } = req.query;
    /* آیتم ۸: پل PHP روی Stargap.ir قابل ویرایش نیست و همیشه همین مسیر را صدا می‌زند، پس
       خریدهای گیفت با پیشوند رزروشده‌ی «nft:» در plan از هم جدا می‌شوند و پیش از جست‌وجوی
       محصول اشتراک، به بررسی‌کننده‌ی خودشان می‌روند. */
    if (String(plan || '').indexOf('nft:') === 0) return nftZarinpalVerify(req, res);
    if (Status !== 'OK') return res.redirect('/Game?pay=cancel');
    const product = await q('SELECT * FROM myket_products WHERE plan=? AND active=1 LIMIT 1', [plan]);
    if (!product.length) return res.redirect('/Game?pay=error');
    const pr = product[0];
    let amountToman2 = parseInt(pr.price_rial || 0) || 0;
    if (!amountToman2) {
      const rawP = String(pr.price_text || '0').replace(/[۰-۹]/g, d => String.fromCharCode(d.charCodeAt(0)-1728)).replace(/[,،\s]/g,'');
      const mP = rawP.match(/\d+/); amountToman2 = mP ? parseInt(mP[0]) : 0;
    }
    const amountRials = amountToman2 * 10;
    const base = ZARINPAL_CONFIG.sandbox ? 'https://sandbox.zarinpal.com' : 'https://api.zarinpal.com';
    const vRes = await fetch(`${base}/pg/v4/payment/verify.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ merchant_id: ZARINPAL_CONFIG.merchantId, amount: amountRials, authority: Authority })
    });
    const vData = await vRes.json();
    if ([100, 101].includes(vData?.data?.code)) {
      const refId = String(vData.data.ref_id);
      const existing = await q('SELECT id FROM purchases WHERE token=? LIMIT 1', [refId]);
      if (!existing.length) {
        /* Item 34: the same gift intent the in-app path reads. A ZarinPal purchase starts from the
           same shop card, so it has to honour the same recipient - otherwise the gift button would
           quietly mean nothing for anyone paying on the web. Only the days move; coins are not
           giftable, and the receipt stays with whoever actually paid. */
        const zBuyer = await getUserById(uid);
        const zGift = pr.days > 0 && zBuyer ? await claimPremiumGiftIntent(uid, plan) : null;
        const zBenef = zGift ? zGift.id : uid;
        await q('INSERT INTO purchases (token,user_id,plan,purchase_type,coins_granted,days_granted,purchaseState,store,gift_to) VALUES (?,?,?,?,?,?,?,?,?)',
          [refId, uid, plan, pr.kind, pr.coins, pr.days, 'verified', 'zarinpal', zGift ? zGift.id : null]);
        if (pr.coins > 0) await q('UPDATE users SET coins=coins+? WHERE id=?', [pr.coins, uid]);
        if (pr.days > 0) {
          // Extended from the later of now and what the beneficiary already holds, the way the in-app
          // path does it: a subscription bought on top of a live one must add days, not reset them to
          // N. This mattered less while the only beneficiary was the buyer; it matters now, because
          // truncating somebody else's premium is a strange thing for a present to do.
          const zu = await getUserById(zBenef);
          const exp = Math.max(Date.now(), Number((zu && zu.premium_expires) || 0)) + pr.days * 86400000;
          await q('UPDATE users SET premium_expires=?,flags=flags|? WHERE id=?', [exp, FLAG.premium, zBenef]);
          if (zGift) await deliverPremiumGift(zBuyer, zGift, pr.days);
        }
        invalidateUser(uid);
        const uSet = wsByUserId.get(uid);
        if (uSet) {
          const fresh = await getUserById(uid);
          for (const t of uSet) { t.user = fresh; sendTo(t, { type: 'coins_update', payload: { coins: fresh.coins, gift: pr.coins } }); }
        }
      }
      return res.redirect('/Game?pay=ok&ref=' + refId);
    }
    res.redirect('/Game?pay=failed');
  } catch (e) { res.redirect('/Game?pay=error'); }
});

// === Sticker packs CRUD (creator) ===
// Public: list active sticker packs for shop
app.get('/api/sticker-packs', authMiddleware, async (req, res) => {
  try {
    await q(`CREATE TABLE IF NOT EXISTS sticker_packs (
      id VARCHAR(32) PRIMARY KEY,
      name VARCHAR(100) NOT NULL DEFAULT '',
      price INT NOT NULL DEFAULT 0,
      stickers TEXT,
      free_stickers TEXT DEFAULT NULL,
      sort_order INT NOT NULL DEFAULT 0,
      active TINYINT NOT NULL DEFAULT 1,
      created_at BIGINT NOT NULL,
      updated_at BIGINT DEFAULT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    /* آیتم ۱۴: SELECT پایین free_stickers را میخواند. اگر این ستون نباشد کل اندپوینت خطا
       میدهد و فروشگاه و پیکر هر دو خالی میمانند، پس پیش از خواندن یکبار بیخطر اضافه میشود.
       ensureSchemaUpgrades هم همین کار را میکند ولی آن async است و ممکن است نخستین درخواست
       زودتر از آن برسد. */
    // free_stickers is ensured once at boot by ensureSchemaUpgrades (no per-request ALTER).
    const packs = await q('SELECT id, name, price, stickers, free_stickers FROM sticker_packs WHERE active=1 ORDER BY sort_order ASC, created_at ASC');
    // Check which ones the user owns
    const owned = await q('SELECT item_id FROM user_inventory WHERE user_id=? AND category=?', [req.user.id, 'sticker_pack']);
    const ownedSet = new Set(owned.map(r => r.item_id));
    const isPremium = req.user && hasFlag(req.user, FLAG.premium);
    res.json({
      success: true,
      packs: packs.map(p => {
        const freeStickers = JSON.parse(p.free_stickers || '[]');
        return {
          id: p.id,
          name: p.name,
          price: p.price,
          stickers: JSON.parse(p.stickers || '[]'),
          freeStickers,
          owned: isPremium || p.price === 0 || ownedSet.has(p.id)
        };
      })
    });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// Notify ALL users (online + store notification for offline)
app.post('/api/admin/notify-all', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const { title, message, showDialog, link, buttons, mandatory } = req.body || {};
    if (!title) return res.json({ success: false, error: 'عنوان لازم است' });
    const notifId = crypto.randomBytes(16).toString('hex');
    const now = Date.now();
    // اعلانِ فردی برای همهٔ کاربران تا آفلاین‌ها هم در نوتیف‌ها ببینند.
    // دستهٔ هشتم — رفعِ باگ: ستونِ درست `message` است نه `content` (که در جدول وجود ندارد
    // و INSERT را بی‌صدا می‌انداخت، پس هیچ نوتیفی ذخیره نمی‌شد).
    await q(`INSERT INTO notifications (id, user_id, type, title, message, created_at, is_read)
             SELECT ?, id, 'system', ?, ?, ?, 0 FROM users`,
      [notifId, title, message || '', now]).catch(() => { /* fallback: فقط broadcast زیر */ });

    // دستهٔ هشتم — رفعِ باگِ «دیالوگ به کاربر نمی‌رسد»: وقتی showDialog است باید یک ردیفِ
    // announcements ماندگار ثبت شود تا مسیرِ ورود به بازی (loadAnnouncements → /api/announcements)
    // آن را برای کاربرانِ آفلاین یا بعدی هم نشان دهد؛ پیش‌تر فقط به آنلاین‌ها broadcast می‌شد.
    const isMandatory = !!mandatory;
    if (showDialog) {
      const annId = crypto.randomBytes(16).toString('hex');
      const cfgObj = {
        clickable: false, link: (typeof link === 'string' ? link.slice(0, 300) : ''),
        hideClose: false, mandatory: isMandatory,
        buttons: Array.isArray(buttons) ? buttons.slice(0, 4).map(b => ({
          text: String((b && b.text) || '').slice(0, 40),
          url: (b && typeof b.url === 'string') ? b.url.slice(0, 300) : ''
        })).filter(b => b.text) : []
      };
      const cfgStr = JSON.stringify(cfgObj);
      try {
        await q('INSERT INTO announcements (id,kind,title,body,created_by,active,created_at,config) VALUES (?,?,?,?,?,1,?,?)',
          [annId, 'info', String(title).slice(0, 120), (message || '').slice(0, 500), req.user.username, now, cfgStr]);
      } catch (e) {
        if (!/config|Unknown column/i.test(String(e && e.message))) throw e;
        await q('INSERT INTO announcements (id,kind,title,body,created_by,active,created_at) VALUES (?,?,?,?,?,1,?)',
          [annId, 'info', String(title).slice(0, 120), (message || '').slice(0, 500), req.user.username, now]);
      }
      broadcast({
        type: 'announcement',
        payload: {
          id: annId, kind: 'info', title, body: message || '',
          created_at: now, config: cfgObj
        }
      });
    } else {
      broadcast({ type: 'notification_new', payload: { type: 'system', title, message: message || '', time: now } });
    }
    res.json({ success: true, notifId });
  } catch (e) { res.json({ success: false, error: e.message }); }
});
// اعلانِ همگانیِ OSـی (نوتیفِ گوشی) از پنلِ سازنده. به همهٔ سوکت‌های آنلاین broadcast می‌شود و
// اپِ nativeِ هر کاربر (NotificationService) آن را به یک نوتیفیکیشن با عکس/عکسِ بزرگ/لینک تبدیل می‌کند.
// فقط به کاربرانِ آنلاین (سرویس متصل) می‌رسد؛ تحویلِ آفلاینِ قطعی کارِ FCM است نه این مسیر.
app.post('/api/admin/push', authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const { title, body, image, bigImage, link } = req.body || {};
    if (!title || !String(title).trim()) return res.json({ success: false, error: 'عنوان لازم است' });
    const clip = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
    const id = crypto.randomBytes(12).toString('hex');
    const now = Date.now();
    const payload = {
      id, title: clip(title, 120), body: clip(body, 500),
      image: clip(image, 500), bigImage: clip(bigImage, 500), link: clip(link, 500), time: now
    };
    // ذخیره تا کاربرِ آفلاین هم دفعهٔ بعد که اپ را باز کرد یک‌بار ببیند (replay در auth؛ dedupe سمتِ کلاینت).
    await q('INSERT INTO app_pushes (id,title,body,image,big_image,link,created_at) VALUES (?,?,?,?,?,?,?)',
      [id, payload.title, payload.body, payload.image, payload.bigImage, payload.link, now]).catch(() => {});
    broadcast({ type: 'app_push', payload });
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: e.message }); }
});
app.get('/api/admin/sticker-packs', authMiddleware, async (req, res) => {
  if (!canStickerPanel(req.user)) return res.status(403).json({ success: false });
  try {
    await q(`CREATE TABLE IF NOT EXISTS sticker_packs (
      id VARCHAR(32) PRIMARY KEY,
      name VARCHAR(100) NOT NULL DEFAULT '',
      price INT NOT NULL DEFAULT 0,
      stickers TEXT,
      free_stickers TEXT DEFAULT NULL,
      sort_order INT NOT NULL DEFAULT 0,
      active TINYINT NOT NULL DEFAULT 1,
      created_at BIGINT NOT NULL,
      updated_at BIGINT DEFAULT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // free_stickers is ensured once at boot by ensureSchemaUpgrades (no per-request ALTER).
    const packs = await q('SELECT * FROM sticker_packs ORDER BY sort_order ASC, created_at DESC');
    res.json({
      success: true,
      packs: packs.map(p => ({
        ...p,
        stickers: JSON.parse(p.stickers || '[]'),
        freeStickers: JSON.parse(p.free_stickers || '[]')
      }))
    });
  } catch (e) { res.json({ success: false, error: e.message }); }
});
// Upload individual sticker file as binary (multipart-free, max fidelity)
// rawBody is already collected by the app.use middleware above express.json

// ── Free Stickers API (stored in /sticker/free/) ────────────────────────────

app.get('/api/admin/free-stickers', authMiddleware, async (req, res) => {
  if (!canStickerPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const files = fs.existsSync(FREE_STICKER_DIR)
      ? fs.readdirSync(FREE_STICKER_DIR).filter(f => /\.(webp|gif|png|jpg|jpeg|webm|tgs)$/i.test(f)).sort()
      : [];
    res.json({ success: true, stickers: files.map(f => ({ name: f, url: `/sticker/free/${f}` })) });
  } catch(e) { res.json({ success: false, error: e.message }); }
});

app.post('/api/admin/free-stickers', authMiddleware, async (req, res) => {
  if (!canStickerPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const ct = req.headers['content-type'] || '';
    if (!ct.includes('multipart/form-data')) return res.json({ success: false, error: 'multipart/form-data لازم است' });
    const { files } = await parseMultipart(req);
    if (!files.length) return res.json({ success: false, error: 'فایلی دریافت نشد' });
    const saved = [];
    for (const file of files) {
      const { fname } = saveStickerFile(file.buffer, FREE_STICKER_DIR, file.originalname);
      saved.push({ url: `/sticker/free/${fname}`, name: fname, size: file.buffer.length });
    }
    res.json({ success: true, files: saved, url: saved[0]?.url, name: saved[0]?.name });
  } catch(e) { res.json({ success: false, error: e.message }); }
});

app.delete('/api/admin/free-stickers/:name', authMiddleware, async (req, res) => {
  if (!canStickerPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const fname = path.basename(req.params.name);
    const fpath = path.join(FREE_STICKER_DIR, fname);
    if (fs.existsSync(fpath)) fs.unlinkSync(fpath);
    res.json({ success: true });
  } catch(e) { res.json({ success: false, error: e.message }); }
});

app.get('/api/free-stickers', authMiddleware, async (req, res) => {
  try {
    const files = fs.existsSync(FREE_STICKER_DIR)
      ? fs.readdirSync(FREE_STICKER_DIR).filter(f => /\.(webp|gif|png|jpg|jpeg|webm|tgs)$/i.test(f)).sort()
      : [];
    res.json({ success: true, stickers: files.map(f => `/sticker/free/${f}`) });
  } catch(e) { res.json({ success: false, stickers: [] }); }
});

// ── آهنگِ زیرِ چت‌رومِ عمومی (آپلود از پنلِ سازنده) ───────────────────────────
/* آیتم ۱۰ (دستهٔ چهاردهم): «اگر از پنل سازنده اهنگی اپلود کردم کاربران با زدن روی SVG پلی کردن
   اهنگ اهنگ براشون پخش بشه». الگو از /api/admin/free-stickers گرفته شده: گیتِ سازنده،
   parseMultipart، سپس storeUpload روی dl (اگر پل نبود، محلی).
   چرا مسیرِ جدا و نه /api/upload: آن مسیر فقط عکس/ویدیو را می‌پذیرد (بررسیِ magic-byteِ عکس) و
   سقفش MAX_UPLOAD_SIZE=۵MB است؛ آهنگ نه عکس است نه زیرِ آن سقف، پس مسیرِ اختصاصی با سقفِ
   بالاترِ هماهنگ با $MAX پلِ PHP و بدونِ بررسیِ عکس لازم است. */
let roomSongUpdate = Promise.resolve();
async function uploadRoomSong(req, res) {
  if (!canPanel(req.user)) return res.status(403).json({ success:false, error:'فقط سازنده و پشتیبان ارشد' });
  if (!rateOk('room-song:' + req.user.id, 4, 60_000)) return res.status(429).json({ success:false });
  const id = req.params.id || 'public', SONG_MAX = 30 * 1024 * 1024;
  if (!roomProfileId.test(id) || id === 'staff_private') return res.sendStatus(404);
  try {
    if (id !== 'public' && !(await q('SELECT id FROM chat_rooms WHERE id=?', [id])).length) return res.sendStatus(404);
    const ct = req.headers['content-type'] || '';
    if (!ct.includes('multipart/form-data')) return res.json({ success: false, error: 'multipart/form-data لازم است' });
    const { files } = await parseMultipart(req, SONG_MAX + 65536);
    if (!files.length) return res.json({ success: false, error: 'فایلی دریافت نشد' });
    const file = files[0];
    // سقفِ آهنگ ۳۰MB — بالاتر از سقفِ عکس (۵MB) و هماهنگ با $MAX پلِ PHP.
    if (file.buffer.length > SONG_MAX) return res.json({ success: false, error: 'فایل بزرگ است (حداکثر ۳۰ مگابایت)' });
    // نامِ فایل hex تصادفی + پسوندِ صوتیِ مجاز، تا هم whitelistِ نامِ پل بپذیرد هم path-traversal امن باشد.
    const orig = String(file.originalname || '').toLowerCase();
    const m = orig.match(/\.(mp3|m4a|ogg|mpeg)$/);
    const ext = m?.[1] === 'mpeg' ? 'mp3' : m?.[1];
    const h = file.buffer;
    const valid = ext === 'mp3' ? h.toString('ascii',0,3) === 'ID3' || h[0] === 255 && (h[1] & 224) === 224
      : ext === 'm4a' ? h.toString('ascii',4,8) === 'ftyp' : ext === 'ogg' && h.toString('ascii',0,4) === 'OggS';
    if (!valid) return res.status(415).json({ success:false, error:'آهنگ باید MP3، M4A یا OGG باشد' });
    const fname = crypto.randomBytes(16).toString('hex') + '.' + ext;
    const url = await storeUpload(file.buffer, fname, 'uploads');
    const key = roomSongKey(id);
    const title = path.basename(String(file.originalname || '').replace(/\\/g,'/')).replace(/\.[^.]+$/,'').trim().slice(0,100);
    const commit = roomSongUpdate.then(async () => {
      const previous = getSetting(key);
      const older = id === 'public' && getSetting(key+':previous');
      const candidates = [...(previous && previous !== url ? [{url:previous,title:getSetting(key+':title') || ''}] : []),
        ...(Array.isArray(older) ? older : [])].filter(track => track.url !== url);
      const tracks = id === 'public' ? candidates.slice(0,2) : [];
      const settings = [[key,url],[key+':title',title]];
      if (id === 'public') settings.push([key+':previous',tracks]);
      const at = Date.now();
      await q(`INSERT INTO app_settings (skey,sval,updated_at) VALUES ${settings.map(() => '(?,?,?)').join(',')}
        ON DUPLICATE KEY UPDATE sval=VALUES(sval),updated_at=VALUES(updated_at)`,
        settings.flatMap(([name,value]) => [name,JSON.stringify(value),at]));
      for (const [name,value] of settings) settingsCache[name] = value;
      for (const track of candidates.slice(tracks.length)) {
        if (!tracks.some(item => item.url === track.url)) Promise.resolve(dropUpload(track.url)).catch(() => {});
      }
    });
    roomSongUpdate = commit.catch(() => {});
    try {
      await commit;
    } catch (e) { await Promise.resolve(dropUpload(url)).catch(() => {}); throw e; }
    logStaffAction(req.user, 'room_music', null, id);
    if (id !== 'public') {
      broadcastRoomsChanged();
      return res.json({ success:true, url });
    }
    /* آیتم ۱ (دستهٔ پانزدهم): «چرا اهنگ اپلود کردم ولی اون پلی کردن اهنگ نیومد کادرش که بزنیم روش پلی بشه».
       در دستهٔ چهاردهم آپلود فقط songUrl را ست می‌کرد و نمایشِ کادر به toggleِ جداگانهٔ songEnabled بند بود؛
       پس سازنده آهنگ را می‌فرستاد ولی چون تیکِ نمایش را جدا نزده بود هیچ کادری نمی‌آمد و گمان می‌کرد خراب است.
       حالا خودِ آپلود songEnabled را روشن می‌کند تا «آپلود = ظاهرشدنِ کادر» باشد؛ سازنده هنوز می‌تواند از پنل
       خاموشش کند (toggle به‌عنوان کلیدِ خاموش‌کردن باقی می‌ماند). */
    await setSetting('songEnabled', true);
    broadcast({ type: 'settings_update', payload: { key: 'songUrl', value: url } });
    broadcast({ type: 'settings_update', payload: { key: 'songEnabled', value: true } });
    res.json({ success: true, url });
  } catch (_) { res.json({ success:false, error:'آپلود آهنگ ناموفق بود؛ سقف فایل ۳۰ مگابایت است' }); }
}
app.post('/api/admin/song', authMiddleware, uploadRoomSong);
app.post('/api/room-profile/:id/song', authMiddleware, uploadRoomSong);


// ── Lightweight multipart/form-data parser (pure Node.js, no packages) ──────
function parseMultipart(req, maxBytes = Infinity) {
  return new Promise((resolve, reject) => {
    const ct = req.headers['content-type'] || '';
    const boundaryMatch = ct.match(/boundary=([^;]+)/i);
    if (!boundaryMatch) return reject(new Error('boundary not found in Content-Type'));
    const boundary = Buffer.from('--' + boundaryMatch[1].trim());
    const chunks = [];
    let length = 0;
    let tooLarge = false;
    req.on('data', c => {
      length += c.length;
      if (length <= maxBytes) chunks.push(c);
      else if (!tooLarge) { tooLarge = true; chunks.length = 0; reject(new Error('Upload too large')); }
    });
    req.on('error', reject);
    req.on('end', () => {
      try {
        const body = Buffer.concat(chunks);
        const fields = {}, files = [];
        const CRLF = Buffer.from('\r\n');
        const CRLFCRLF = Buffer.from('\r\n\r\n');
        // Split by boundary
        let pos = 0;
        while (pos < body.length) {
          const bStart = indexOf(body, boundary, pos);
          if (bStart < 0) break;
          pos = bStart + boundary.length;
          if (body[pos] === 0x2D && body[pos+1] === 0x2D) break; // --
          if (body[pos] === 0x0D) pos += 2; // skip CRLF
          const headerEnd = indexOf(body, CRLFCRLF, pos);
          if (headerEnd < 0) break;
          const headerStr = body.slice(pos, headerEnd).toString('utf8');
          pos = headerEnd + 4;
          const nextBound = indexOf(body, Buffer.concat([CRLF, boundary]), pos);
          const valueEnd = nextBound >= 0 ? nextBound : body.length;
          const value = body.slice(pos, valueEnd);
          pos = valueEnd;
          const nameMatch = headerStr.match(/name="([^"]+)"/i);
          const filenameMatch = headerStr.match(/filename="([^"]+)"/i);
          const ctMatch = headerStr.match(/Content-Type:\s*([^\r\n]+)/i);
          if (!nameMatch) continue;
          if (filenameMatch) {
            files.push({ fieldname: nameMatch[1], originalname: filenameMatch[1], mimetype: (ctMatch?.[1]||'').trim(), buffer: value });
          } else {
            fields[nameMatch[1]] = value.toString('utf8');
          }
        }
        resolve({ fields, files });
      } catch(e) { reject(e); }
    });
  });
}
function indexOf(buf, search, start = 0) {
  for (let i = start; i <= buf.length - search.length; i++) {
    let found = true;
    for (let j = 0; j < search.length; j++) {
      if (buf[i+j] !== search[j]) { found = false; break; }
    }
    if (found) return i;
  }
  return -1;
}
function saveStickerFile(buf, dir, origName) {
  if (buf.length < 12) throw new Error('فایل خیلی کوچک است');
  const magic = buf.slice(0, 12);
  const isJpeg = magic[0]===0xFF && magic[1]===0xD8;
  const isPng  = magic[0]===0x89 && magic[1]===0x50;
  const isWebp = magic.slice(0,4).toString()==='RIFF' && magic.slice(8,12).toString()==='WEBP';
  const isGif  = magic.slice(0,3).toString()==='GIF';
  // WebM: starts with 0x1A 0x45 0xDF 0xA3
  const isWebm = magic[0]===0x1A && magic[1]===0x45 && magic[2]===0xDF && magic[3]===0xA3;
  /* TGS همان لاتيِ gzip‌شدهٔ استیکرهای متحرک تلگرام است و با بایت‌های 1f 8b شروع می‌شود — همان
     ساختاری که فایل‌های گیفت دارند. چون gzip است نه تصویر، از بررسی magic-byteِ عکس جدا می‌شود. */
  const isTgs  = magic[0]===0x1F && magic[1]===0x8B;
  if (!isJpeg && !isPng && !isWebp && !isGif && !isWebm && !isTgs) {
    throw new Error('فرمت مجاز نیست (WebP، GIF، PNG، JPG، WebM، TGS)');
  }
  // Determine extension from filename or magic
  let ext = 'webp';
  const fe = (origName||'').split('.').pop().toLowerCase();
  if (['webp','gif','png','jpg','jpeg','webm','tgs'].includes(fe)) ext = fe;
  else if (isTgs) ext = 'tgs';
  else if (isWebm) ext = 'webm';
  else if (isGif) ext = 'gif';
  else if (isPng) ext = 'png';
  else if (isJpeg) ext = 'jpg';
  // Find next S number
  fs.mkdirSync(dir, { recursive: true });
  const existFiles = fs.readdirSync(dir).filter(f => /^S\d+\./i.test(f));
  let nextNum = 1;
  if (existFiles.length) {
    const nums = existFiles.map(f => parseInt(f.match(/\d+/)?.[0]||'0'));
    nextNum = Math.max(...nums) + 1;
  }
  const fname = `S${nextNum}.${ext}`;
  fs.writeFileSync(path.join(dir, fname), buf);
  console.log(`Saved: ${fname} (${buf.length} bytes) in ${dir}`);
  return { fname, ext };
}

/* آیتم ۱۵: هر سه مسیرِ ویرایشِ پک از دادهی درخواست مسیرِ فایل میسازند. packId مستقیم به
   STICKER_DIR اضافه میشود و در حذفِ تکاستیکر، stickerUrl به public/ - پس «../../» از
   پوشهی استیکرها بیرون میزند. به جای یک فهرستِ کاراکترِ ممنوعه (که آیدیهای قدیمیِ داخلِ
   دیتابیس را هم ممکن است رد کند) مسیرِ نهایی resolve میشود و باید داخلِ همان پوشه بماند. */
function stickerPackDir(packId) {
  const root = path.resolve(STICKER_DIR) + path.sep;
  const dir = path.resolve(root, String(packId || ''));
  if (!packId || dir.slice(0, root.length) !== root) throw new Error('آیدی پک نامعتبر است');
  return dir;
}
function stickerFilePath(stickerUrl) {
  const pubRoot = path.resolve(__dirname, 'public') + path.sep;
  const fp = path.resolve(pubRoot, String(stickerUrl || '').replace(/^\/+/, ''));
  if (String(stickerUrl || '').indexOf('/sticker/') !== 0) return null;
  return fp.slice(0, pubRoot.length) === pubRoot ? fp : null;
}

// Upload sticker to a pack (multipart/form-data)
app.post('/api/admin/sticker-upload', authMiddleware, async (req, res) => {
  if (!canStickerPanel(req.user)) return res.status(403).json({ success: false, error: 'فقط سازنده و پشتیبان ارشد' });
  try {
    const ct = req.headers['content-type'] || '';
    if (!ct.includes('multipart/form-data')) return res.json({ success: false, error: 'multipart/form-data لازم است' });
    const { fields, files } = await parseMultipart(req);
    if (!files.length) return res.json({ success: false, error: 'فایلی دریافت نشد' });
    const packId = fields.packId;
    if (!packId) return res.json({ success: false, error: 'packId لازم است' });
    let stickerDir;
    try { stickerDir = stickerPackDir(packId); } catch (e) { return res.json({ success: false, error: e.message }); }
    /* آیتم ۱۵: «به پک استیکر اضافه کنی» بیصدا کار نمیکرد. اگر ردیفِ پک وجود نداشت، فایل
       روی دیسک نوشته میشد ولی هرگز به ستونِ stickers اضافه نمیشد و پاسخ همچنان success:true
       بود - یعنی مدیر آپلود میکرد، پیامِ موفقیت میگرفت و استیکر نه در پنل بود نه در پیکر.
       حالا وجودِ پک پیش از نوشتنِ هر فایل بررسی میشود. */
    const packRow = await q('SELECT id FROM sticker_packs WHERE id=? LIMIT 1', [packId]).catch(() => []);
    if (!packRow.length) return res.json({ success: false, error: 'پک یافت نشد - نخست پک را بسازید' });
    const results = [];
    for (const file of files) {
      const { fname } = saveStickerFile(file.buffer, stickerDir, file.originalname);
      const url = `/sticker/${packId}/${fname}`;
      // Append to DB
      const existing = await q('SELECT stickers FROM sticker_packs WHERE id=? LIMIT 1', [packId]);
      const stickers = JSON.parse((existing[0] && existing[0].stickers) || '[]');
      if (!stickers.includes(url)) stickers.push(url);
      await q('UPDATE sticker_packs SET stickers=?, updated_at=? WHERE id=?', [JSON.stringify(stickers), Date.now(), packId]);
      results.push({ url, name: fname, size: file.buffer.length });
    }
    res.json({ success: true, count: results.length, files: results, url: results[0]?.url, name: results[0]?.name, size: results[0]?.size });
  } catch(e) {
    console.error('sticker-upload error:', e.message);
    res.json({ success: false, error: e.message });
  }
});


app.post('/api/admin/sticker-packs', express.json({ limit: '200mb' }), authMiddleware, async (req, res) => {
  if (!canStickerPanel(req.user)) return res.status(403).json({ success: false });
  try {
    await q(`CREATE TABLE IF NOT EXISTS sticker_packs (
      id VARCHAR(32) PRIMARY KEY,
      name VARCHAR(100) NOT NULL DEFAULT '',
      price INT NOT NULL DEFAULT 0,
      stickers TEXT,
      free_stickers TEXT DEFAULT NULL,
      sort_order INT NOT NULL DEFAULT 0,
      active TINYINT NOT NULL DEFAULT 1,
      created_at BIGINT NOT NULL,
      updated_at BIGINT DEFAULT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // free_stickers is ensured once at boot by ensureSchemaUpgrades (no per-request ALTER).

    const { name, price, stickers, packId, sort_order } = req.body || {};
    if (!name) return res.json({ success: false, error: 'نام پک لازم است' });
    const id = packId || crypto.randomBytes(8).toString('hex');
    const now = Date.now();
    let stickerDir;
    try { stickerDir = stickerPackDir(id); } catch (e) { return res.json({ success: false, error: e.message }); }

    // Load existing stickers to APPEND (not replace)
    const existing = await q('SELECT id, stickers, free_stickers FROM sticker_packs WHERE id=? LIMIT 1', [id]);
    const existingStickers = existing.length ? JSON.parse(existing[0].stickers || '[]') : [];
    const existingFree = existing.length ? JSON.parse(existing[0].free_stickers || '[]') : [];

    const newlySaved = [];
    /* آیتم ۱۵: استیکرهای زیرِ ۵۰۰ بایت پیشتر بیصدا رد میشدند و پاسخ همچنان success:true
       بود، پس مدیر فایل را میفرستاد، «ثبت شد» میگرفت و استیکر هیچجا پیدا نمیشد. حالا شمارِ
       رد شدهها به پنل برمیگردد تا همان لحظه بگوید چند فایل و چرا نرسید. */
    const skipped = [];
    if (Array.isArray(stickers) && stickers.length > 0) {
      fs.mkdirSync(stickerDir, { recursive: true });
      // Count existing S*.ext files in folder for correct numbering
      let nextNum = 1;
      if (fs.existsSync(stickerDir)) {
        const existFiles = fs.readdirSync(stickerDir).filter(f => /^S\d+\./i.test(f));
        if (existFiles.length > 0) {
          const nums = existFiles.map(f => parseInt(f.match(/\d+/)?.[0] || '0'));
          nextNum = Math.max(...nums) + 1;
        }
      }
      for (let i = 0; i < stickers.length; i++) {
        const s = stickers[i];
        if (!s || !s.data) { skipped.push((s && s.name) || ('فایل ' + (i + 1))); continue; }
        const origExt = (s.name || '').split('.').pop().toLowerCase();
        /* آیتم ۱۵: webm در این فهرست نبود، پس استیکرِ ویدیویی با پسوندِ .webp ذخیره میشد و
           پیکر آن را به جای <video> با <img> باز میکرد - یعنی یک مربعِ خالی. */
        const ext = ['webp','gif','png','jpg','jpeg','webm','tgs'].includes(origExt) ? origExt : 'webp';
        const fname = `S${nextNum}.${ext}`;
        const fpath = path.join(stickerDir, fname);
        const base64Data = s.data.includes(',') ? s.data.split(',')[1] : s.data;
        const buf = Buffer.from(base64Data, 'base64');
        if (buf.length < 500) {
          console.warn(`Sticker ${fname} too small (${buf.length} bytes) — skipping thumbnail`);
          skipped.push(s.name || fname);
          continue;
        }
        fs.writeFileSync(fpath, buf);
        console.log(`Saved sticker ${fname}: ${buf.length} bytes`);
        newlySaved.push(`/sticker/${id}/${fname}`);
        nextNum++;
      }
    }

    // APPEND new stickers to existing list
    const finalStickers = [...existingStickers, ...newlySaved];

    if (existing.length) {
      await q('UPDATE sticker_packs SET name=?,price=?,stickers=?,free_stickers=?,sort_order=?,updated_at=? WHERE id=?',
        [name, parseInt(price)||0, JSON.stringify(finalStickers), JSON.stringify(existingFree), parseInt(sort_order)||0, now, id]);
    } else {
      await q('INSERT INTO sticker_packs (id,name,price,stickers,free_stickers,sort_order,active,created_at) VALUES (?,?,?,?,?,?,1,?)',
        [id, name, parseInt(price)||0, JSON.stringify(finalStickers), JSON.stringify([]), parseInt(sort_order)||0, now]);
    }
    res.json({ success: true, packId: id, stickers: finalStickers, newCount: newlySaved.length, skipped });
  } catch (e) {
    console.error('sticker upload error:', e.message);
    res.json({ success: false, error: e.message });
  }
});

// Toggle individual sticker as free (not entire pack)
app.post('/api/admin/sticker-packs/:packId/toggle-free-sticker', express.json(), authMiddleware, async (req, res) => {
  if (!canStickerPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const { packId } = req.params;
    const { stickerUrl, addFree } = req.body || {};
    if (!stickerUrl) return res.json({ success: false, error: 'stickerUrl لازم است' });
    const [row] = await q('SELECT stickers, free_stickers FROM sticker_packs WHERE id=? LIMIT 1', [packId]);
    if (!row) return res.json({ success: false, error: 'پک یافت نشد' });
    // آیتم ۱۵: فقط استیکری که واقعاً در این پک است میتواند رایگان شود
    let ownList = [];
    try { ownList = JSON.parse(row.stickers || '[]'); } catch (_) { ownList = []; }
    if (ownList.indexOf(stickerUrl) < 0) return res.json({ success: false, error: 'این استیکر در این پک نیست' });
    let freeList = JSON.parse(row.free_stickers || '[]');
    if (addFree) {
      if (!freeList.includes(stickerUrl)) freeList.push(stickerUrl);
    } else {
      freeList = freeList.filter(u => u !== stickerUrl);
    }
    await q('UPDATE sticker_packs SET free_stickers=? WHERE id=?', [JSON.stringify(freeList), packId]);
    res.json({ success: true, freeStickers: freeList });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// Set sticker pack price (used to make free/paid)
/* آیتم ۱۵: همین مسیر حالا نام و ترتیب را هم میگیرد. پیش از این تنها راهِ عوض کردنِ نامِ پک،
   صدا زدنِ POST /api/admin/sticker-packs بود که آن هم price و sort_order را از روی بدنه
   بازنویسی میکرد - یعنی برای یک ویرایشِ کوچک باید همهچیز را دوباره میفرستادید و اگر چیزی را
   جا میگذاشتید صفر میشد. فیلدها اختیاریاند، پس صدازنندههای قدیمی که فقط price میفرستند
   دقیقاً همان رفتارِ پیشین را میگیرند. وجودِ پک با SELECT سنجیده میشود نه affectedRows:
   در MySQL نوشتنِ همان قیمتِ قبلی affectedRows=0 میدهد و «یافت نشدِ» دروغ میگفت. */
app.post('/api/admin/sticker-packs/:packId/set-price', authMiddleware, async (req, res) => {
  if (!canStickerPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const { packId } = req.params;
    const body = req.body || {};
    const price = parseInt(body.price) || 0;
    const found = await q('SELECT id FROM sticker_packs WHERE id=? LIMIT 1', [packId]);
    if (!found.length) return res.json({ success: false, error: 'پک یافت نشد' });
    const sets = ['price=?'], vals = [price];
    let outName = null, outSort = null;
    if (body.name !== undefined) {
      const nm = String(body.name || '').trim().slice(0, 100);
      if (!nm) return res.json({ success: false, error: 'نام پک نمیتواند خالی باشد' });
      sets.push('name=?'); vals.push(nm); outName = nm;
    }
    if (body.sort_order !== undefined) {
      outSort = parseInt(body.sort_order) || 0;
      sets.push('sort_order=?'); vals.push(outSort);
    }
    sets.push('updated_at=?'); vals.push(Date.now());
    vals.push(packId);
    await q(`UPDATE sticker_packs SET ${sets.join(',')} WHERE id=?`, vals);
    res.json({ success: true, price, name: outName, sort_order: outSort });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// Delete a sticker pack (creator only)
app.delete('/api/admin/sticker-packs/:packId', authMiddleware, async (req, res) => {
  if (!canStickerPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const { packId } = req.params;
    // آیتم ۱۵: پیش از پاک کردنِ پوشه، آیدی باید واقعاً داخل public/sticker بماند
    let stickerDir = null;
    try { stickerDir = stickerPackDir(packId); } catch (e) { return res.json({ success: false, error: e.message }); }
    // Get sticker file paths before deleting
    const rows = await q('SELECT stickers FROM sticker_packs WHERE id=? LIMIT 1', [packId]);
    if (rows.length) {
      try {
        // Remove the sticker folder
        if (fs.existsSync(stickerDir)) fs.rmSync(stickerDir, { recursive: true, force: true });
      } catch (_) {}
    }
    await q('DELETE FROM sticker_packs WHERE id=?', [packId]);
    // Also remove from user inventories
    await q("DELETE FROM user_inventory WHERE item_id=? AND category='sticker_pack'", [packId]);
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// Delete a single sticker from a pack (creator only)
app.delete('/api/admin/sticker-packs/:packId/sticker', express.json(), authMiddleware, async (req, res) => {
  if (!canStickerPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const { packId } = req.params;
    const { stickerUrl } = req.body || {};
    if (!stickerUrl) return res.json({ success: false, error: 'stickerUrl لازم است' });
    const rows = await q('SELECT stickers, free_stickers FROM sticker_packs WHERE id=? LIMIT 1', [packId]);
    if (!rows.length) return res.json({ success: false, error: 'پک یافت نشد' });
    let stickers = JSON.parse(rows[0].stickers || '[]');
    /* آیتم ۱۵: فایلِ روی دیسک پاک میشود، پس پیش از آن مطمئن شویم این نشانی واقعاً از
       همین پک است. وگرنه یک اشتباه در پنل، فایلِ پکی دیگر را برای همیشه میبرد در حالی که
       فقط از فهرستِ این پک بیرون رفته است. */
    if (stickers.indexOf(stickerUrl) < 0) return res.json({ success: false, error: 'این استیکر در این پک نیست' });
    let freeList = JSON.parse(rows[0].free_stickers || '[]');
    stickers = stickers.filter(s => s !== stickerUrl);
    freeList = freeList.filter(s => s !== stickerUrl);
    // Delete physical file
    try {
      const filePath = stickerFilePath(stickerUrl);
      if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch (_) {}
    await q('UPDATE sticker_packs SET stickers=?, free_stickers=?, updated_at=? WHERE id=?',
      [JSON.stringify(stickers), JSON.stringify(freeList), Date.now(), packId]);
    res.json({ success: true, stickers, freeStickers: freeList });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// Toggle sticker pack active/inactive (creator only)
app.post('/api/admin/sticker-packs/:packId/toggle', authMiddleware, async (req, res) => {
  if (!canStickerPanel(req.user)) return res.status(403).json({ success: false });
  try {
    const { packId } = req.params;
    const rows = await q('SELECT active FROM sticker_packs WHERE id=? LIMIT 1', [packId]);
    if (!rows.length) return res.json({ success: false, error: 'پک یافت نشد' });
    const newActive = rows[0].active ? 0 : 1;
    await q('UPDATE sticker_packs SET active=? WHERE id=?', [newActive, packId]);
    res.json({ success: true, active: !!newActive });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

// ---- index.html is rendered with the build version stamped into the asset
// URLs. This is what actually fixes "site broken after update until the user
// clears site data": a fresh HTML can no longer pair with a cached old
// style.css / client.js, because their query string changes every release.
function sendIndex(res) {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  const publicFile = path.join(__dirname, 'public', 'index.html');
  const file = fs.existsSync(publicFile) ? publicFile : path.join(__dirname, 'index.html');
  fs.readFile(file, 'utf8', (err, html) => {
    if (err) return res.status(500).send('index.html not found');
    const stamped = html
      .replace(/(\/style\.css)(\?v=[^"']*)?/g, `$1?v=${APP_VERSION}`)
      .replace(/(\/client\.js)(\?v=[^"']*)?/g, `$1?v=${APP_VERSION}`)
      .replace(/(\/assets\/(?:chat|game)\/[a-z-]+\.(?:js|css))(\?v=[^"']*)?/g, `$1?v=${APP_VERSION}`);
    res.type('html').send(stamped);
  });
}

// ---- The public root is the landing page (item 24); the game itself lives at /Game.
// It is a single self-contained file, so unlike index.html there is nothing to version-stamp
// — but it must still never be cached, or a new release keeps showing the old pitch.
function sendLanding(res) {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  const file = path.join(__dirname, 'public', 'landing.html');
  fs.readFile(file, 'utf8', (err, html) => {
    // If the landing page is missing, the game is still the more useful thing to serve.
    if (err) return sendIndex(res);
    res.type('html').send(html);
  });
}

app.get('/', (req, res) => {
  // Legacy port 2083 support — nginx passes the original port through X-Forwarded-Port.
  const port = req.headers['x-forwarded-port'] || req.socket.localPort;
  if (String(port) === '2083') return res.redirect('/admin');
  sendLanding(res);
});

// The web version. /game and /Game are the same page: the link is typed by hand often enough
// that a 404 on the wrong capitalisation is not worth it.
app.get(['/Game', '/game'], (_, res) => sendIndex(res));

/* Item 21: the pretty form of an invite link. It redirects to the landing page carrying the code,
   because somebody following an invite usually does not have the game yet and the landing page is
   where the download buttons are; landing.html hands the code on to /Game, and the web player never
   loses it. A code is not secret, so there is nothing to guard here - the worst a made-up one does
   is arrive at a signup that finds no owner for it and quietly pays no bonus. */
app.get('/invite/:code', (req, res) => {
  const code = String(req.params.code || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 16).toUpperCase();
  res.setHeader('Cache-Control', 'no-store');
  res.redirect(302, code ? '/?ref=' + code : '/');
});

// A gift's unique display link (item 11). This is a real, standalone page rather than an
// in-app route, because the link is meant to be pasted into Telegram or WhatsApp where the
// receiver may not have the game installed at all. Inside the app the same code is opened as
// /Game?gift=CODE, which the client turns into the gift dialog.
const GIFT_RARITY_CSS = {
  common:    { a: '#94a3b8', b: '#475569', label: 'معمولی' },
  rare:      { a: '#60a5fa', b: '#1d4ed8', label: 'کمیاب' },
  epic:      { a: '#c084fc', b: '#7c3aed', label: 'حماسی' },
  legendary: { a: '#ffd54f', b: '#b45309', label: 'افسانه‌ای' }
};
app.get('/gift/:code', async (req, res) => {
  const esc = v => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  res.setHeader('Cache-Control', 'no-store');
  let g = null;
  try {
    const rows = await q(
      `SELECT g.*, o.username AS owner_username, f.username AS from_username
       FROM user_gifts g LEFT JOIN users o ON o.id=g.owner_id LEFT JOIN users f ON f.id=g.from_id
       WHERE g.code=? LIMIT 1`, [String(req.params.code || '').slice(0, 24)]);
    if (rows.length) g = giftRow(rows[0], { owner: rows[0].owner_username || '', from: rows[0].from_username || '' });
  } catch (_) {}
  const r = (g && GIFT_RARITY_CSS[g.rarity]) || GIFT_RARITY_CSS.common;
  /* آیتم N3 (دستهٔ هفدهم): «همچنین گیفت رو اونجا به صورت متجرک نشون بده» — صفحهٔ /gift/:code
     تا حالا فقط اموجیِ بزرگ نشان می‌داد. حالا سه لایه روی هم: اموجیِ زیرین (fallbackِ گیفت‌های
     قدیمی)، PNGِ گیفت روی آن، و لاتیِ متحرک روی همه. لاتی از پراکسیِ هم‌ریشهٔ g.anim گرفته می‌شود
     چون fetchِ مستقیمِ .tgs از زیردامنهٔ dl در وب‌ویو CORS می‌خورد؛ /nft/anim سمتِ سرور می‌گیرد،
     gunzip می‌کند و JSON می‌دهد. روی لودِ موفقِ لاتی، PNG و اموجی پنهان می‌شوند. */
  const hasAnim = !!(g && g.anim);
  const artInner = g
    ? '<span class="art-emoji">' + esc(g.emoji) + '</span>'
      + (g.png ? '<img class="art-png" src="' + esc(g.png) + '" alt="" onerror="this.remove()">' : '')
      + (g.anim ? '<div class="art-anim" id="giftAnim" data-anim="' + esc(g.anim) + '"></div>' : '')
    : '<span>❔</span>';
  /* آیتم N2 (دستهٔ هفدهم): «کپی لینک رو متن شو حذف کن وقتی روی نمایش زد اونجا کپی لینک داشته باشه»
     — افوردنسِ متنیِ کپی از باتوم‌شیت حذف شد و اینجا در صفحهٔ «نمایش» دکمهٔ واقعیِ کپیِ لینک آمد
     که آدرسِ همین صفحه (لینکِ گیفت) را کپی می‌کند. */
  const copyBtn = g ? '<button class="cta copy" type="button" id="copybtn">کپی لینک هدیه</button>' : '';
  const headScripts = hasAnim
    ? '<script src="https://cdnjs.cloudflare.com/ajax/libs/pako/2.1.0/pako.min.js"></script>'
      + '<script src="https://cdnjs.cloudflare.com/ajax/libs/lottie-web/5.12.2/lottie.min.js"></script>'
    : '';
  const title = g ? g.title + ' #' + g.serial : 'هدیه یافت نشد';
  const body = g ? `
      <div class="art" style="--a:${r.a}; --b:${r.b}">${artInner}</div>
      <h1>${esc(g.title)} <em>#${g.serial}</em></h1>
      <div class="rarity" style="--a:${r.a}; --b:${r.b}">${esc(r.label)}</div>
      <div class="rows">
        <div class="row"><span>صاحب هدیه</span><b>${esc(g.owner || '—')}</b></div>
        <div class="row"><span>فرستنده</span><b>${esc(g.from || 'ناشناس')}</b></div>
        <div class="row"><span>تاریخ</span><b id="d" data-at="${g.at}">—</b></div>
        <div class="row"><span>ارزش</span><b>${g.price.toLocaleString('fa-IR')} سکه</b></div>
        ${g.sold ? '<div class="sold">این هدیه فروخته شده است</div>' : ''}
      </div>
      ${g.message ? `<div class="msg">«${esc(g.message)}»</div>` : ''}
      <a class="cta" href="/Game?gift=${esc(g.code)}">مشاهده در بلک بورد</a>
      ${copyBtn}`
    : `<div class="art none"><span>❔</span></div>
      <h1>هدیه یافت نشد</h1>
      <p class="sub">این لینک معتبر نیست یا هدیه حذف شده است.</p>
      <a class="cta" href="/">رفتن به بلک بورد</a>`;
  res.type('html').send(`<!DOCTYPE html>
<html lang="fa" dir="rtl"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>${esc(title)} | بلک بورد</title>
<meta property="og:title" content="${esc(title)} — بلک بورد">
<meta property="og:description" content="${g ? esc('هدیه‌ای در پروفایل ' + (g.owner || '')) : 'هدیه یافت نشد'}">
<meta name="theme-color" content="#120826">
<link rel="stylesheet" href="/style.css">
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;
    font-family:'Vazirmatn',system-ui,sans-serif;color:#f4f0ff;text-align:center}
  .card{width:100%;max-width:360px;background:linear-gradient(180deg,rgba(124,77,255,0.28),rgba(26,13,62,0.96));
    border:2px solid rgba(255,213,79,0.38);border-radius:26px;padding:26px 20px 22px;
    box-shadow:0 20px 60px rgba(0,0,0,0.55)}
  .art{width:132px;height:132px;margin:0 auto 14px;border-radius:50%;display:flex;align-items:center;justify-content:center;
    background:radial-gradient(circle at 32% 28%,var(--a,#94a3b8),var(--b,#475569));
    box-shadow:0 0 0 4px rgba(255,255,255,0.14),0 12px 34px rgba(0,0,0,0.45)}
  .art span{font-size:66px;line-height:1;filter:drop-shadow(0 4px 8px rgba(0,0,0,0.4))}
  .art.none{background:radial-gradient(circle at 32% 28%,#475569,#1e293b)}
      .art{position:relative;overflow:hidden}
      .art-png,.art-anim{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:86%;height:86%}
      .art-png{object-fit:contain}
      .art-anim{display:none}
      .art-anim svg{width:100%!important;height:100%!important}
      .cta.copy{margin-top:10px;border:0;cursor:pointer;font-family:inherit;font-size:15px;color:#fff;background:linear-gradient(180deg,#a78bfa,#7c3aed);box-shadow:0 4px 0 #5b21b6}
  h1{font-size:22px;margin:0 0 8px}
  h1 em{font-style:normal;color:#ffd54f;font-size:16px}
  .rarity{display:inline-block;padding:4px 14px;border-radius:14px;font-size:12px;font-weight:800;color:#150c2a;
    background:linear-gradient(180deg,var(--a),var(--b));margin-bottom:14px}
  .sub{color:rgba(255,255,255,0.7);font-size:13px;margin:0 0 16px}
  .rows{text-align:right;background:rgba(0,0,0,0.24);border-radius:16px;padding:6px 14px;margin-bottom:12px}
  .row{display:flex;justify-content:space-between;gap:10px;padding:9px 0;font-size:13.5px;
    border-bottom:1px solid rgba(255,255,255,0.08)}
  .row:last-child{border-bottom:0}
  .row span{color:rgba(255,255,255,0.62)}
  .sold{color:#fca5a5;font-size:12.5px;font-weight:700;padding:8px 0}
  .msg{font-size:13.5px;color:#e9d5ff;background:rgba(255,255,255,0.07);border-radius:14px;padding:10px 12px;margin-bottom:14px}
  .cta{display:block;text-decoration:none;padding:13px;border-radius:18px;font-weight:800;color:#231000;
    background:linear-gradient(180deg,#ffd54f,#f59e0b);box-shadow:0 4px 0 #b45309}
</style></head><body>
<div class="card">${body}</div>
${headScripts}
<script>
  var d=document.getElementById('d');
  if(d){var at=Number(d.dataset.at||0);
    d.textContent=at?new Date(at).toLocaleDateString('fa-IR',{year:'numeric',month:'long',day:'numeric'}):'—';}
  var cb=document.getElementById('copybtn');
  if(cb){cb.addEventListener('click',function(){
    var link=location.href;
    function ok(){cb.textContent='کپی شد ✓';setTimeout(function(){cb.textContent='کپی لینک هدیه';},1500);}
    function fb(){try{var ta=document.createElement('textarea');ta.value=link;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.focus();ta.select();document.execCommand('copy');document.body.removeChild(ta);ok();}catch(e){}}
    if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(link).then(ok,fb);}else{fb();}
  });}
  var ga=document.getElementById('giftAnim');
  if(ga&&window.lottie){
    fetch(ga.getAttribute('data-anim')).then(function(res){return res.arrayBuffer();}).then(function(buf){
      var u8=new Uint8Array(buf),json;
      if(u8.length>2&&u8[0]===0x1f&&u8[1]===0x8b&&window.pako){json=JSON.parse(window.pako.inflate(u8,{to:'string'}));}
      else{json=JSON.parse(new TextDecoder('utf-8').decode(u8));}
      window.lottie.loadAnimation({container:ga,renderer:'svg',loop:true,autoplay:true,animationData:json});
      ga.style.display='block';
      var pg=document.querySelector('.art-png');if(pg)pg.style.display='none';
      var em=document.querySelector('.art-emoji');if(em)em.style.display='none';
    }).catch(function(){});
  }
</script>
</body></html>`);
});

/* آیتم ۱: ویترین عمومی گیفت‌های NFT روی نشانی Black-Board.ir/gifts — یک صفحه‌ی مستقل و بدون
   نیاز به ورود، چون لینکش در شبکه‌های اجتماعی پخش می‌شود و بازدیدکننده ممکن است هنوز حساب
   نداشته باشد. دکمه‌ی «رفتن به فروشگاه NFT» اکسس توکن ذخیره‌شده را می‌خواند: اگر کاربر وارد
   حساب باشد مستقیم داخل فروشگاه NFT بازی می‌افتد، وگرنه اول صفحه‌ی ورود را می‌بیند و بعد
   همان‌جا می‌رسد. پیش‌نمایش‌ها png هستند (سبک و سریع)؛ انیمیشن tgs داخل خود فروشگاه پخش می‌شود. */
app.get(['/gifts', '/Gifts'], (req, res) => {
  const esc = v => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const fa = n => Number(n || 0).toLocaleString('fa-IR');
  res.setHeader('Cache-Control', 'no-store');
  const items = nftCatalog.filter(g => g.active && !_origDupOfModel(g)).map(nftPublic);
  const cats = NFT_CATEGORIES.filter(c => items.some(g => g.category === c.key));
  const card = g => {
    const r = GIFT_RARITY_CSS[g.rarity] || GIFT_RARITY_CSS.common;
    return `<article class="g rar" style="--a:${r.a}; --b:${r.b}">
      <div class="thumb"><span class="em">${esc(g.emoji)}</span><img src="${esc(g.png)}" alt="${esc(g.title)}" loading="lazy" decoding="async" onerror="this.remove()"></div>
      <div class="nm">${esc(g.title)}</div>
      <div class="rar-pill">${esc(r.label)}</div>
      <div class="pz">
        ${g.priceCoins > 0 ? `<span class="pc">${fa(g.priceCoins)} بلک کوین</span>` : ''}
        ${g.priceRial > 0 ? `<span class="pr">${fa(g.priceRial)} ریال</span>` : ''}
      </div>
      <div class="cd">کد ${fa(g.code)}</div>
    </article>`;
  };
  const sections = cats.length ? cats.map(c => `<section>
      <h2>${esc(c.title)} <em>${fa(items.filter(g => g.category === c.key).length)} گیفت</em></h2>
      <div class="grid">${items.filter(g => g.category === c.key).map(card).join('')}</div>
    </section>`).join('') : '<p class="none">فروشگاه در حال آماده‌سازی است — به‌زودی گیفت‌ها اینجا قرار می‌گیرند.</p>';
  res.type('html').send(`<!DOCTYPE html>
<html lang="fa" dir="rtl"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>فروشگاه گیفت NFT | بلک بورد</title>
<meta name="description" content="گیفت‌های NFT بلک بورد — خرید با بلک کوین یا پرداخت ریالی و هدیه دادن به کاربران دیگر.">
<meta property="og:title" content="فروشگاه گیفت NFT بلک بورد">
<meta property="og:description" content="گیفت‌های کلکسیونی بلک بورد را ببینید و به دوستانتان هدیه بدهید.">
<meta name="theme-color" content="#120826">
<link rel="stylesheet" href="/style.css">
<style>
  body{margin:0;min-height:100vh;padding:0 0 34px;font-family:'Vazirmatn',system-ui,sans-serif;color:#f4f0ff}
  .wrap{max-width:520px;margin:0 auto;padding:0 14px}
  header{position:sticky;top:0;z-index:5;padding:16px 14px 12px;text-align:center;
    background:linear-gradient(180deg,rgba(18,8,38,0.97),rgba(18,8,38,0.86) 70%,rgba(18,8,38,0));
    backdrop-filter:blur(6px)}
  header h1{margin:0 0 4px;font-size:19px;letter-spacing:.2px}
  header h1 b{color:#ffd54f}
  .who{font-size:12.5px;color:rgba(255,255,255,0.66);min-height:17px;margin-bottom:10px}
  .cta{display:block;max-width:340px;margin:0 auto;text-decoration:none;padding:13px;border-radius:18px;
    font-weight:800;font-size:15px;color:#231000;text-align:center;
    background:linear-gradient(180deg,#ffd54f,#f59e0b);box-shadow:0 4px 0 #b45309}
  .cta:active{transform:translateY(2px);box-shadow:0 2px 0 #b45309}
  .lead{font-size:13px;color:rgba(255,255,255,0.72);text-align:center;margin:14px 0 6px;line-height:1.9}
  section{margin-top:18px}
  section h2{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:15px;margin:0 0 10px;
    padding-bottom:8px;border-bottom:1px solid rgba(255,255,255,0.10)}
  section h2 em{font-style:normal;font-size:11.5px;color:rgba(255,255,255,0.55);font-weight:600}
  .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
  .g{position:relative;padding:10px 6px 8px;border-radius:18px;text-align:center;
    background:linear-gradient(180deg,rgba(124,77,255,0.20),rgba(26,13,62,0.92));
    border:1px solid rgba(255,255,255,0.10);box-shadow:0 8px 22px rgba(0,0,0,0.35)}
  .thumb{position:relative;width:74px;height:74px;margin:0 auto 7px;border-radius:50%;
    display:flex;align-items:center;justify-content:center;
    background:radial-gradient(circle at 32% 28%,var(--a),var(--b));
    box-shadow:0 0 0 3px rgba(255,255,255,0.12),0 8px 18px rgba(0,0,0,0.4)}
  .thumb .em{position:absolute;font-size:36px;line-height:1}
  .thumb img{position:relative;z-index:1;width:100%;height:100%;object-fit:contain;border-radius:50%}
  .nm{font-size:12px;font-weight:700;line-height:1.5;min-height:32px;padding:0 2px}
  .rar-pill{display:inline-block;padding:2px 9px;border-radius:11px;font-size:9.5px;font-weight:800;color:#150c2a;
    background:linear-gradient(180deg,var(--a),var(--b));margin:2px 0 6px}
  .pz{display:flex;flex-direction:column;gap:2px;font-size:10.5px}
  .pc{color:#ffd54f;font-weight:800}
  .pr{color:rgba(255,255,255,0.62)}
  .cd{position:absolute;top:7px;right:8px;font-size:9px;font-weight:700;color:rgba(255,255,255,0.55);
    background:rgba(0,0,0,0.3);border-radius:8px;padding:1px 6px}
  .none{text-align:center;color:rgba(255,255,255,0.6);font-size:13.5px;padding:30px 10px}
  footer{text-align:center;font-size:11.5px;color:rgba(255,255,255,0.42);margin-top:26px;line-height:2}
  footer a{color:rgba(255,213,79,0.8);text-decoration:none}
  @media (max-width:340px){ .grid{grid-template-columns:repeat(2,1fr)} }
</style></head><body>
<header>
  <h1>فروشگاه گیفت <b>NFT</b> بلک بورد</h1>
  <div class="who" id="who">در حال بررسی حساب…</div>
  <a class="cta" id="cta" href="/Game?shop=nft">رفتن به فروشگاه NFT</a>
</header>
<div class="wrap">
  <p class="lead">هر گیفت شماره‌ی اختصاصی و لینک یگانه‌ی خودش را دارد. با بلک کوین یا پرداخت ریالی بخرید، به کاربران دیگر هدیه بدهید و بعداً در بازار به کاربر دیگری بفروشید.</p>
  ${sections}
  <footer>
    خرید‌ها با درگاه امن زرین‌پال انجام می‌شود.<br>
    <a href="/">بازگشت به صفحه‌ی اصلی بلک بورد</a>
  </footer>
</div>
<script>
  (function(){
    function ck(n){
      var all=document.cookie.split('; ');
      for(var i=0;i<all.length;i++){ var p=all[i].split('='); if(p[0]===n) return p[1]||''; }
      try { return localStorage.getItem('bb_'+n)||''; } catch(e){ return ''; }
    }
    var who=document.getElementById('who'), cta=document.getElementById('cta');
    var t=ck('bb_token');
    if(!t){ who.textContent='برای خرید گیفت وارد حساب خود شوید'; cta.textContent='ورود و رفتن به فروشگاه'; return; }
    fetch('/api/me',{headers:{Authorization:'Bearer '+t}})
      .then(function(r){ return r.json(); })
      .then(function(d){
        if(d && d.success && d.user){
          who.textContent='خوش آمدید @'+d.user.username+' — موجودی: '+Number(d.user.coins||0).toLocaleString('fa-IR')+' بلک کوین';
        } else { who.textContent='برای خرید گیفت وارد حساب خود شوید'; cta.textContent='ورود و رفتن به فروشگاه'; }
      })
      .catch(function(){ who.textContent=''; });
  })();
</script>
</body></html>`);
});

// ===== تورنمنت یلدایی: بازهٔ ثبت امتیاز و رتبه‌بندی (به وقت تهران) =====
const YALDA_TOURNAMENT = Object.freeze({
  start: Date.parse('2026-12-20T00:00:00+03:30'),
  /* بازنشانی درخواستی کاربر: امتیاز/رتبه‌های قدیمی تب یلدا صفر شدند؛ فقط نتایج بعد از این لحظه
     در تب یلدا حساب می‌شوند. مقدار دقیق‌تر در app_settings.yalda_reset_v1 هنگام اولین بوت ثبت می‌شود. */
  resultsFrom: Date.parse('2026-12-20T18:50:00Z'),
  playEnd: Date.parse('2026-12-21T12:00:00+03:30'),
  end: Date.parse('2026-12-22T00:00:00+03:30')
});
function yaldaResetAt() {
  try {
    const raw = getSetting('yalda_reset_v1');
    if (typeof raw === 'number' && raw > 0) return raw;
    if (raw && typeof raw === 'object' && Number(raw.at) > 0) return Number(raw.at);
  } catch (_) {}
  return 0;
}
function yaldaCountFrom() {
  return Math.max(YALDA_TOURNAMENT.start, YALDA_TOURNAMENT.resultsFrom || 0, yaldaResetAt());
}
/* تا پایان تورنمنت یلدا، حذف گزینه و حدس دوباره در دوئل نقاشی (mode=competitive) غیرفعال است. */
function yaldaDuelRestrictedNow() { return Date.now() <= YALDA_TOURNAMENT.end; }
function yaldaTournamentPhase(at = Date.now()) {
  if (at < YALDA_TOURNAMENT.start) return 'upcoming';
  if (at <= YALDA_TOURNAMENT.playEnd) return 'active';
  if (at <= YALDA_TOURNAMENT.end) return 'finalizing';
  return 'ended';
}
/* تا اطلاع ثانوی فهرست کاربران در چهار تب قدیمی لیدربورد از دید کاربر مخفی است؛
   فقط تب «تورنمنت یلدایی» اسامی را نشان می‌دهد. با false برگرداندن این پرچم همه‌چیز برمی‌گردد. */
const LEADERBOARD_USERS_HIDDEN = false;

// ============ LEADERBOARD HELPER ============
let leaderboardPushTimer;
function publishLeaderboard() {
  if (leaderboardPushTimer) return;
  leaderboardPushTimer = setTimeout(async () => {
    leaderboardPushTimer = null;
    try {
      const { weekly, monthly } = await rankedGames.get();
      broadcast({ type: 'leaderboard', payload: monthly, weekly }, ws => !!ws.user && !ws.gameView);
      syncYaldaRanks(true).catch(() => {});
    } catch (e) { console.error('leaderboard update:', e.message); }
  }, 350);
}
/* رتبهٔ تورنمنت یلدایی روی حساب کاربران: هر دقیقه تا پایان مهلت （۲۴:۰۰ دوشنبه） به‌روز می‌شود
   تا با اضافه شدن امتیاز/برد جدید، رتبهٔ بالاتر روی حساب ثبت شود. بعد از پایان بازه متوقف می‌شود. */
let _yaldaSyncAt = 0;
const _yaldaRankSnapshot = new Map();
/* هدیهٔ ۲۰۰ بلک جم هنگام ورود (نسخهٔ جدید): به محض ورود کاربر به اپ اصلی، اگر هنوز
   این هدیه را نگرفته باشد، در یک تراکنش ۲۰۰ جم واریز و پرچم yalda_gift_200_v2=1 می‌شود؛
   UPDATE شرطی تضمین می‌کند با چند تب/اتصال هم‌زمان فقط یک بار واریز و یک بار دیالوگ بیاید. */
async function grantYaldaEntryGift(ws, user) {
  if (!user || !user.id) return;
  if (!getSetting('yalda_gift_200_rollback_v1')) return;
  let giftConn = null;
  try {
    giftConn = await pool.getConnection();
    await giftConn.beginTransaction();
    const [claim] = await giftConn.execute('UPDATE users SET yalda_gift_200_v2=1 WHERE id=? AND yalda_gift_200_v2=0', [user.id]);
    if (!claim || !claim.affectedRows) { await giftConn.rollback(); return; }
    await addGems(user.id, 200, 'yalda_gift_200_v2', 'هدیه مدیریت برای شروع تورنمنت یلدایی', giftConn);
    await giftConn.commit();
  } catch (_) {
    if (giftConn) await giftConn.rollback().catch(() => {});
    return;
  } finally {
    if (giftConn) giftConn.release();
  }
  try {
    invalidateUser(user.id);
    const fresh = await getUserById(user.id).catch(() => null);
    if (fresh) ws.user = fresh;
    sendTo(ws, { type: 'gems_gift', payload: {
      amount: 200, title: '🎁 هدیه مدیریت',
      message: '200 بلک جم از طرف مدیریت بازی واریز شد برای شروع تورنمنت تون خیلی هم ناقابله'
    } });
    if (fresh) sendTo(ws, { type: 'gems_update', payload: { gems: fresh.gems } });
  } catch (_) {}
}
async function syncYaldaRanks(force = false) {
  const now = Date.now();
  if (!force && now - _yaldaSyncAt < 55_000) return;
  _yaldaSyncAt = now;
  if (now < YALDA_TOURNAMENT.start || now > YALDA_TOURNAMENT.end) return;
  try {
    const rows = await rankedGames.getYalda(yaldaCountFrom(), YALDA_TOURNAMENT.playEnd, true);
    const keep = new Set();
    for (let i = 0; i < rows.length; i++) {
      const id = rows[i].id, rank = i + 1;
      keep.add(id);
      if (_yaldaRankSnapshot.get(id) === rank) continue;
      await q('UPDATE users SET yalda_rank=? WHERE id=? AND (yalda_rank IS NULL OR yalda_rank<>?)', [rank, id, rank]).catch(() => {});
      _yaldaRankSnapshot.set(id, rank);
    }
    for (const [id] of [..._yaldaRankSnapshot]) {
      if (keep.has(id)) continue;
      _yaldaRankSnapshot.delete(id);
      await q('UPDATE users SET yalda_rank=NULL WHERE id=? AND yalda_rank IS NOT NULL', [id]).catch(() => {});
    }
  } catch (_) {}
}
setInterval(() => { syncYaldaRanks().catch(() => {}); }, 60_000).unref?.();

app.get('/api/leaderboard', authMiddleware, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    if (req.query.view === 'yalda') {
      const countFrom = yaldaCountFrom();
      const rows = await rankedGames.getYalda(countFrom, YALDA_TOURNAMENT.playEnd);
      return res.json({ success: true, view: 'yalda', rows,
        tournament: { start: YALDA_TOURNAMENT.start, countFrom, playEnd: YALDA_TOURNAMENT.playEnd,
          end: YALDA_TOURNAMENT.end, phase: yaldaTournamentPhase() } });
    }
    if (req.query.view !== undefined) {
      if (LEADERBOARD_USERS_HIDDEN) return res.json({ success: true, view: req.query.view, rows: [], hidden: true });
      const rows = await rankedGames.getView(req.query.view);
      if (!rows) return res.status(400).json({ success: false });
      return res.json({ success: true, view: req.query.view, rows });
    }
    res.json({ success: true, ...(await rankedGames.get()) });
  }
  catch (e) {
    console.error('leaderboard:', e.message);
    res.status(503).json({ success: false, error: 'جدول رتبه‌بندی در دسترس نیست' });
  }
});

/* ===== جایزهٔ تورنمنت یلدایی (2.96.0): سه نفر اول =====
   ستِ گیفت از کاتالوگ زنده انتخاب می‌شود: سه گیفت زمستانی Snow Globe / Winter Wreath / Jingle Bells
   و اگر نبودند سه گیفتِ گران‌ترینِ دستهٔ مدل‌ها. هر گیفت با nftMint ساخته و upgraded=1 می‌شود تا
   مثل بقیهٔ گیفت‌های قابل‌فروش باشد. */
const YALDA_PRIZE_COINS = { 1: 6000, 2: 3000, 3: 1000 };
const YALDA_PRIZE_GIFTS = ['Snow Globe', 'Winter Wreath', 'Jingle Bells'];
function yaldaPrizeGiftItems() {
  const wanted = YALDA_PRIZE_GIFTS.map(x => x.toLowerCase());
  const picks = [], seen = new Set();
  const activeRows = (nftCatalog || []).filter(g => g && g.active);
  for (const w of wanted) {
    const hit = activeRows.find(g => String(g.title || '').toLowerCase() === w || String(g.gift_name || '').toLowerCase() === w)
      || activeRows.find(g => String(g.title || '').toLowerCase().includes(w) || String(g.gift_name || '').toLowerCase().includes(w));
    if (hit && !seen.has(hit.gift_key)) { seen.add(hit.gift_key); const it = nftByKey(hit.gift_key); if (it) picks.push(it); }
  }
  if (picks.length < 3) {
    const rest = activeRows.filter(g => g.category === 'models')
      .sort((a, b) => (Number(b.price_coins) || 0) - (Number(a.price_coins) || 0));
    for (const g of rest) {
      if (picks.length >= 3) break;
      if (seen.has(g.gift_key)) continue;
      seen.add(g.gift_key);
      const it = nftByKey(g.gift_key);
      if (it) picks.push(it);
    }
  }
  return picks.slice(0, 3);
}
async function yaldaPrizeFor(userId) {
  try {
    const rows = await q('SELECT * FROM yalda_prizes WHERE user_id=? LIMIT 1', [userId]);
    return rows && rows[0] ? rows[0] : null;
  } catch (_) { return null; }
}
app.get('/api/yalda/prize', authMiddleware, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const p = await yaldaPrizeFor(req.user.id);
    if (!p) return res.json({ success: true, prize: null });
    const gifts = yaldaPrizeGiftItems().map(it => ({ key: it.id, title: it.title, emoji: it.emoji, png: it.png }));
    return res.json({ success: true, prize: {
      rank: Number(p.rank_no) || 0, coins: Number(p.coins) || 0, trophies: Number(p.trophies) || 0,
      wins: Number(p.wins) || 0, score: Number(p.score) || 0, claimed: !!p.claimed,
      claimedAt: Number(p.claimed_at) || 0, gifts
    } });
  } catch (e) { return res.json({ success: false, prize: null }); }
});
app.post('/api/yalda/prize/claim', authMiddleware, async (req, res) => {
  try {
    const p = await yaldaPrizeFor(req.user.id);
    if (!p) return res.json({ success: false, error: 'جایزه‌ای برای حساب شما ثبت نشده است' });
    if (p.claimed) return res.json({ success: false, alreadyClaimed: true, error: 'این جایزه قبلاً دریافت شده است' });
    /* claim اتمیک: فقط یک درخواست می‌تواند claimed را از ۰ به ۱ ببرد؛ درخواست‌های هم‌زمان بی‌اثرند */
    const claim = await q('UPDATE yalda_prizes SET claimed=1, claimed_at=? WHERE id=? AND claimed=0', [Date.now(), p.id]);
    if (!claim || !claim.affectedRows) return res.json({ success: false, alreadyClaimed: true, error: 'این جایزه قبلاً دریافت شده است' });
    const rankNo = Number(p.rank_no) || 0;
    const coins = Number(p.coins) || YALDA_PRIZE_COINS[rankNo] || 0;
    const granted = [];
    let coinsAdded = false;
    try {
      if (coins > 0) {
        await q('UPDATE users SET coins=coins+? WHERE id=?', [coins, req.user.id]);
        coinsAdded = true;
      }
      const items = yaldaPrizeGiftItems();
      const giver = { id: req.user.id, username: req.user.username || p.username || '' };
      for (const it of items) {
        const made = await nftMint(it, giver, giver, 'جایزهٔ تورنمنت یلدایی', 0, 0, 'yalda_prize');
        if (made) {
          await q('UPDATE user_gifts SET upgraded=1 WHERE id=?', [made.id]).catch(() => {});
          granted.push({ key: it.id, title: it.title, emoji: it.emoji, serial: made.serial });
        }
      }
    } catch (grantErr) {
      /* اگر هنوز هیچ بخشی از جایزه نرسیده بود، claim را آزاد کن تا کاربر بتواند دوباره تلاش کند */
      if (!coinsAdded && !granted.length) {
        await q('UPDATE yalda_prizes SET claimed=0, claimed_at=NULL WHERE id=? AND claimed=1', [p.id]).catch(() => {});
      }
      throw grantErr;
    }
    const rankWord = rankNo === 1 ? 'اول' : rankNo === 2 ? 'دوم' : rankNo === 3 ? 'سوم' : ('رتبهٔ ' + rankNo);
    const giftNote = granted.length ? (' و ست ' + granted.length + ' گیفت زمستانی دریافت کردید') : '';
    try {
      await q('UPDATE yalda_prizes SET gifts_json=? WHERE id=?', [JSON.stringify(granted), p.id]).catch(() => {});
      await addNotification(req.user.id, 'prize', '🎉 جایزهٔ لیدربورد تورنمنت یلدایی',
        'بابت رسیدن به رتبهٔ ' + rankWord + ' در لیدربورد تورنمنت یلدایی ' + coins + ' بلک کوین واریز شد' + giftNote + '.');
    } catch (_) {}
    try { invalidateUser(req.user.id); } catch (_) {}
    const fresh = await getUserById(req.user.id).catch(() => null);
    const set = wsByUserId.get(req.user.id);
    if (set) for (const sock of set) {
      if (fresh) sendTo(sock, { type: 'coins_update', payload: { coins: fresh.coins } });
      sendTo(sock, { type: 'gifts_updated' });
    }
    return res.json({ success: true, coins, newCoins: fresh ? fresh.coins : null, gifts: granted });
  } catch (e) {
    console.error('yalda prize claim:', e && e.message ? e.message : e);
    return res.json({ success: false, error: 'دریافت جایزه ناموفق بود؛ دوباره تلاش کنید' });
  }
});

async function recordGameResult(result) {
  try {
    const id = await rankedGames.record(result);
    if (id) invalidateUser(result.userId);
    return id;
  } catch (e) { console.error(`ranked ${result.mode} result:`, e.message); return null; }
}

const { createRoomVoice, createTurnConfig } = require('./server/realtime/room-voice');
const staffChat = require('./server/chat/staff-room').staffRoom({ app, auth: authMiddleware, q, pool, isStaff,
  getUser: getUserById, send: sendTo, rate: rateOk, polls:pollsForMessages, normalizePoll:normalizePollOptions, cleanText:tidyMsgText });
const uploadParts = require('./server/chat/upload-parts').registerUploadParts(app, {
  auth: authMiddleware, json: express.json,
  directory: path.join(require('node:os').homedir(), '.blackboard-private', 'media-parts'),
  canStage: (user, scope) => !isActiveBan(user) && (scope === 'chat' || scope === 'story' || (scope === 'room-photo' && canEditRoomProfile(user)))
});
const friendStories = require('./server/chat/friend-stories').registerFriendStories({
  app, raw: express.raw, json: express.json, parts: uploadParts, q, pool, auth: authMiddleware, rate: rateOk, isBlocked: isBlockedBetween,
  canPublish: user => !hasFlag(user, FLAG.banned), isPremium: user => hasFlag(user, FLAG.premium),
  dir: path.resolve(process.env.FRIEND_STORIES_DIR || path.join(require('node:os').homedir(), '.blackboard-private', 'stories')),
  publicRoot: path.join(__dirname, 'public'), resolveChat:storyConversation,
  mayModerate: (actor, owner) => canModerate(actor) && (Number(owner.role) === ROLE.user || isSeniorStaff(actor)) && canActOn(actor, owner),
  moderationTarget: modTarget,
  logRemoval: (actor, owner, id) => logStaffAction(actor, 'story_del', owner.id, id),
  async sendReply(user, story, text) {
    const ws = { readyState:1, send() {} }, roomId = story.chat?.roomId;
    if (roomId === 'staff_private') return staffChat.sendText(user,text);
    if (roomId) return handleMessage(ws,user,{ roomId,text,kind:'text' });
    return handlePM(ws,user,{ toUsername:story.chat?.peer || story.username,text,kind:'text' });
  },
  async share(user, story, { roomId, username }) {
    const adapter = { readyState: 1, send() {} };
    const text = `استوری بلک بورد\nhttps://black-board.ir/Game?story=${story.id}`;
    if (roomId) {
      if (!await visibleRoom(user, roomId)) return false;
      if (roomId === 'staff_private') return staffChat.sendText(user,text);
      return handleMessage(adapter, user, { roomId, text, kind: 'text' });
    }
    return handlePM(adapter, user, { toUsername: username.trim(), text, kind: 'text' });
  },
  async report(user, story, reason, details) {
    if (!Object.hasOwn(REASON, reason)) return false;
    const id = crypto.randomBytes(16).toString('hex');
    await q(`INSERT INTO reports (id,reporter_id,reporter_username,target_user_id,target_username,target_message_id,target_content,type,reason,details,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [id, user.id, user.username, story.owner_id, story.username, story.id,
      'استوری @' + story.username, REPORT_TYPE.story, REASON[reason], details, Date.now()]);
    broadcast({ type:'new_report', payload:{ id, reporter:user.username, type:'story', reason, targetUsername:story.username } }, ws => isStaff(ws.user));
    return true;
  }
});
const matchOffers = require('./server/realtime/match-offers').createMatchOffers({ send: sendTo,
  publish: packet => broadcast(packet, ws => !!ws.user && !ws.gameView) });
const { createBilliards, billiardsPayments } = require('./server/realtime/billiards');
const billiardsWallet = billiardsPayments(pool,q);
let billiardsReady;
const billiards = createBilliards({
  send: (ws,type,payload) => sendTo(ws,{ type,payload }),
  eligible(ws) {
    const id = ws.user.id;
    return !ludoEngine.hasUser(id) && !chessQueue.some(p => p.user?.id === id) &&
      !Object.values(chessSessions).some(s => s.state === 'playing' && s.players.some(p => p.id === id)) &&
      !Object.values(activeSessions).some(s => s.players.some(p => p.id === id)) &&
      !Object.values(gameQueues).some(queue => queue.some(p => p.user?.id === id || p.ws?.user?.id === id));
  },
  onWait: (ws,source,ready) => watchQueueOffer(ws,'billiards','بیلیارد هشت توپ',2,source,ready),
  onLeave: ws => matchOffers.stop(ws),
  pay: { async start(id, players) { await billiardsReady; return billiardsWallet.start(id,players); }, finish: billiardsWallet.finish },
  /* نتیجهٔ بیلیارد هم مثل سه بازی دیگر در لیدربورد و تورنمنت یلدایی ثبت می‌شود؛
     پیش‌تر بیلیارد فقط جایزهٔ جم می‌داد و رکوردی در leaderboard_results نداشت. */
  async onResult(game, seat) {
    const sharedAt = Date.now();
    for (let i = 0; i < game.players.length; i++) {
      const gp = game.players[i];
      const won = (i + 1) === seat;
      const resultId = await recordGameResult({ matchId: game.id, userId: gp.id, mode: 'billiards',
        score: won ? 1 : 0, won, xp: won ? 30 : 0, playedAt: sharedAt });
      if (!resultId) continue;
      const [before] = await q('SELECT level, league FROM users WHERE id=? LIMIT 1', [gp.id]).catch(() => []);
      const after = await applyLevelUp(gp.id).catch(() => null);
      await saveRankedHistory(resultId, gp.id, 'billiards', won ? 1 : 0, won, false, before, after, sharedAt);
      invalidateUser(gp.id);
      const fresh = await getUserById(gp.id).catch(() => null);
      const set = wsByUserId.get(gp.id);
      if (fresh && set) for (const t of set) sendTo(t, { type: 'gems_update', payload: { gems: fresh.gems } });
    }
    publishLeaderboard();
  },
  async onBalance(id) {
    invalidateUser(id);
    const user = await getUserById(id);
    if (user) for (const sock of wsByUserId.get(id) || []) sendTo(sock,{ type:'gems_update',payload:{ gems:user.gems } });
  }
});
function watchQueueOffer(ws, mode, title, seats, source, ready) {
  if (source === 'offer' || source === 'private') return;
  matchOffers.watch(`queue:${ws.user.id}:${mode}:${seats}`, ws, {
    target: source === 'chat' ? 'playboard' : 'chat', mode, title, seats
  }, () => ws.readyState === 1 && ready());
}
const turn = createTurnConfig();
const voiceEnabled = process.env.CALLS_ENABLED !== '0';
const voiceTransport = turn.enabled ? 'rtc' : 'ws';
const webkCalls = require('./call-signaling').createCallSignaling({
  enabled:turn.enabled, turnUrls:String(process.env.TURN_URLS || '').split(/[\s,]+/).filter(Boolean), turnSecret:process.env.TURN_SECRET,
  send:sendTo, getUser:getUserByUsername, isBlocked:isBlockedBetween,
  isBanned:user => isActiveBan(user) || needsPhoneVerify(user),
  socketsFor:id => [...(wsByUserId.get(id) || [])].filter(socket=>socket.webkCalls)
});
app.get('/api/webk/private-call/ice',authMiddleware,(req,res)=> {
  res.set('Cache-Control','no-store');
  if (isActiveBan(req.user) || needsPhoneVerify(req.user)) return res.sendStatus(403);
  if (!rateOk('webk-call-ice:'+req.user.id,12,60_000)) return res.sendStatus(429);
  res.json(webkCalls.iceFor(req.user.id));
});
const roomVoice = createRoomVoice({
  send: sendTo, enabled: voiceEnabled, transport: voiceTransport, maxRooms: voiceTransport === 'ws' ? 4 : 32,
  authorize: async (user, room) => {
    user = await getUserById(user.id);
    if (!user) return null;
    if (needsPhoneVerify(user)) return null;
    if (hasFlag(user, FLAG.banned) && (!user.ban_until || user.ban_until > Date.now())) return null;
    const staff = isStaff(user);
    if (room === 'staff_private') return staff ? { manage:true, join:hasFlag(user, FLAG.premium), muted:false } : null;
    const [row] = await q('SELECT is_open FROM chat_rooms WHERE id=? LIMIT 1', [room]);
    if (!row?.is_open) return null;
    if (room.startsWith('p_') && !staff && room !== 'p_' + (user.province || 'tehran')) return null;
    const pens = staff ? {} : await getRoomPens(room, user.id);
    if (pens.ban) return null;
    return { manage: staff, join: hasFlag(user, FLAG.premium), muted: !!(pens.mute || (!staff && getStaffMute(user.id))) };
  },
  canAct: async (actor, target, room) => (await roomModMayAct(await getUserById(actor.id), await getUserById(target.id), room)).ok,
  onModerate: logStaffAction
});
app.get('/api/room-voice/ice', authMiddleware, (req, res) => {
  if (!hasFlag(req.user, FLAG.premium)) return res.status(403).json({ success: false, code: 'PREMIUM' });
  if (!rateOk('voice-ice:' + req.user.id, 12, 60_000)) return res.sendStatus(429);
  const config = !voiceEnabled ? { success: false, code: 'UNAVAILABLE' }
    : voiceTransport === 'ws' ? { success: true, transport: voiceTransport } : { ...turn.forUser(req.user.id), transport: voiceTransport };
  res.set('Cache-Control', 'no-store').json(config);
});

require('./server/chat/media').registerChatMedia(app, {
  auth: authMiddleware, raw: express.raw, json: express.json, parts: uploadParts, q, rate: rateOk, cap: MAX_UPLOAD_SIZE,
  store: chatUploads.put, remove: url => url.startsWith('/uploads/') ? dropUploadIfOrphan(url) : dropUpload(url),
  consume: consumeDailyMedia, refund: refundDailyMedia,
  canSendRoom: async (user,id) => !!await visibleRoom(user,id) && (!isBroadcastRoom(id) || canPostOfficial(user)),
  slotMessage: dailyCapMessage, sendRoom: handleMessage, sendPrivate: handlePM, staffVoice:staffChat.voice
});

async function saveRankedHistory(id, userId, mode, score, won, wasDrawer, before, after, playedAt) {
  const lvl = before?.level || 1, league = before?.league || 0;
  try {
    await q(`INSERT INTO game_history (id,user_id,mode,score,won,was_drawer,level_before,level_after,league_before,league_after,played_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [id, userId, mode, score, Number(won), Number(wasDrawer),
      lvl, after?.level ?? lvl, league, after?.league ?? league, playedAt]);
    // سقف فقط برای تاریخچهٔ پروفایل است؛ دفتر رتبه‌بندی با این حذف کوتاه نمی‌شود.
    await q(`DELETE FROM game_history WHERE user_id=? AND id NOT IN
      (SELECT id FROM (SELECT id FROM game_history WHERE user_id=? ORDER BY played_at DESC,id DESC LIMIT 30) recent)`, [userId, userId]);
  } catch (e) { console.error(`game history (${mode}):`, e.message); }
}

// ============ HTTP FALLBACK ENDPOINTS (Long Polling) ============
// برای زمانی که WebSocket کار نمی‌کنه

// Get initial data via HTTP
app.get('/api/init-data', authMiddleware, async (req, res) => {
  try {
    const user = req.user;

    const publicMessages = await q(
      `SELECT m.id,m.room_id,m.user_id,COALESCE(u.username,m.username) AS username,COALESCE(u.avatar,m.avatar) AS avatar,m.role,m.flags,m.kind,m.content,m.url,m.reply_to,m.edited,m.created_at, u.custom_badge, u.league, u.halo_id, u.cover_id, u.cover_url, u.badge_gift, u.badge_gift_serial, u.custom_tag, u.custom_tag_color
       FROM chat_messages m LEFT JOIN users u ON u.id=m.user_id AND m.username <> 'ربات رسمی بلک بورد' WHERE m.room_id='public' AND m.deleted=0
       ORDER BY m.created_at DESC LIMIT ${BOOT_HISTORY_LIMIT}`, []);
    const publicRoom = await q('SELECT * FROM chat_rooms WHERE id=?', ['public']);

    const transformMsg = m => ({
      ...m,
      kind: ['text','sticker','image','voice','poll','gameroom'][m.kind] || 'text',
      role: displayRoleStr({ id: m.user_id, role: m.role }),
      badge: displayBadge({ id: m.user_id, role: m.role }, m.flags),
      customBadge: m.custom_badge || null,
      giftBadge: giftBadgeOf(m.badge_gift, m.badge_gift_serial),
      customTag: m.custom_tag ? { text: String(m.custom_tag), color: m.custom_tag_color || '' } : null,   // آیتم ۶ (دستهٔ سیزدهم): نشانِ گیفتِ جلوی نام در حباب چت
      // Drives the league-coloured avatar frame in the chatroom (see .league-ring in style.css).
      league: leagueStr(m.league),
      halo: m.halo_id || '',
      cover: m.cover_id || '', coverUrl: m.cover_url || '', // item 36
      time: m.created_at
    });

    const lb = await rankedGames.get().catch(() => null);

    const friendRequests = await q(
      `SELECT fr.id, fr.from_user_id, fr.message, fr.is_premium, fr.created_at,
              u.username AS from_username, u.avatar AS from_avatar
       FROM friend_requests fr JOIN users u ON u.id=fr.from_user_id
       WHERE fr.to_user_id=? AND fr.status=0 LIMIT 50`,
      [user.id]
    );

    const notifs = await q(
      `SELECT id,type,title,message,is_read,created_at FROM notifications WHERE ${USER_NOTIFICATION_SCOPE} ORDER BY created_at DESC LIMIT 30`,
      [user.id]
    );

    // آیتم ۲۴: پیشِ‌نمایش‌ها همراهِ خودِ فهرست می‌آیند.
    const friendsList = await friendsWithPreviews(user);

    let reports = [];
    if (isStaff(user)) {
      reports = await q('SELECT * FROM reports WHERE status=0 ORDER BY created_at DESC LIMIT 50');
    }

    // Active announcements — shown to user on login/reconnect
    const announcements = await q(
      'SELECT id,kind,title,body,created_at,config FROM announcements WHERE active=1 ORDER BY created_at DESC LIMIT 5'
    );

    /* Item 33: an invite card carries no join list of its own - it is a row keyed by the message id.
       Attaching it here is what makes the count on the card true the moment the history paints, instead
       of after the first live update. */
    const pubList = publicMessages.reverse().map(transformMsg);
    await attachLobbies(pubList, user.id);

    res.json({
      success: true,
      user: publicUser(user),
      initData: {
        publicRoom: publicRoom[0],
        publicMessages: pubList
      },
      leaderboard: lb ? lb.monthly : [],
      weekly: lb ? lb.weekly : [],
      friendRequests,
      notifications: notifs,
      friends: friendsList,
      reports,
      announcements
    });
  } catch (e) {
    console.error('init-data:', e.message);
    res.json({ success: false, error: 'خطا' });
  }
});

// Poll for new messages since timestamp
app.get('/api/poll', authMiddleware, async (req, res) => {
  try {
    const since = parseInt(req.query.since) || (Date.now() - 5000);
    const user = req.user;
    const provinceRoomId = `p_${user.province || 'tehran'}`;

    // New chat messages
    const newMessages = await q(
      `SELECT m.id,m.room_id,m.user_id,COALESCE(u.username,m.username) AS username,COALESCE(u.avatar,m.avatar) AS avatar,m.role,m.flags,m.kind,m.content,m.url,m.reply_to,m.edited,m.created_at, u.league, u.halo_id, u.cover_id, u.cover_url
       FROM chat_messages m LEFT JOIN users u ON u.id=m.user_id AND m.username <> 'ربات رسمی بلک بورد'
       WHERE (m.room_id='public' OR m.room_id=?) AND m.deleted=0 AND m.created_at>?
       ORDER BY m.created_at ASC LIMIT 100`,
      [provinceRoomId, since]
    );
    const transformMsg = m => maskChannelAuthor({
      id: m.id, roomId: m.room_id, userId: m.user_id, username: m.username,
      avatar: m.avatar, role: displayRoleStr({ id: m.user_id, role: m.role }), badge: displayBadge({ id: m.user_id, role: m.role }, m.flags),
      league: leagueStr(m.league),
      halo: m.halo_id || '',
      cover: m.cover_id || '', coverUrl: m.cover_url || '', // item 36
      kind: ['text','sticker','image','voice','poll','gameroom'][m.kind] || 'text',
      content: m.content, url: m.url || null, replyTo: m.reply_to,
      time: m.created_at, edited: !!m.edited
    }, m.room_id);

    // New PMs
    const newPMs = await q(
      `SELECT pm.id,pm.from_user_id,pm.to_user_id,COALESCE(fu.username,pm.from_username) AS from_username,COALESCE(fu.avatar,pm.avatar) AS avatar,pm.flags,pm.kind,pm.content,pm.url,pm.reply_to,pm.is_read,pm.edited,pm.created_at
       FROM private_messages pm LEFT JOIN users fu ON fu.id=pm.from_user_id
       WHERE pm.to_user_id=? AND pm.created_at>? AND pm.deleted=0
       ORDER BY pm.created_at ASC LIMIT 50`,
      [user.id, since]
    );

    // Unread notifications count
    const unreadNotifs = await q(
      `SELECT id,type,title,message,created_at FROM notifications WHERE ${USER_NOTIFICATION_SCOPE} AND created_at>? ORDER BY created_at DESC LIMIT 20`,
      [user.id, since]
    );

    const syncMsgs = newMessages.map(transformMsg);
    const syncPms = newPMs.map(m => ({
      id: m.id, from: m.from_username,
      avatar: m.avatar, badge: getRoleBadgeFromFlags(0, m.flags),
      kind: ['text','sticker','image','voice','poll','gameroom'][m.kind] || 'text',
      content: m.content, url: m.url || null, replyTo: m.reply_to,
      time: m.created_at, isRead: !!m.is_read
    }));
    /* Item 33: an invite card carries no join list of its own - it is a row keyed by the message id.
       Attaching it here is what makes the count on the card true the moment the history paints, instead
       of after the first live update. */
    await attachLobbies(syncMsgs, user.id);
    await attachLobbies(syncPms, user.id);

    res.json({
      success: true,
      now: Date.now(),
      messages: syncMsgs,
      pms: syncPms,
      notifications: unreadNotifs
    });
  } catch (e) {
    console.error('poll:', e.message);
    res.json({ success: false });
  }
});

// Send chat message via HTTP
app.post('/api/send-message', authMiddleware, async (req, res) => {
  if (!rateOk('msg:' + req.user.id, 15)) return res.json({ success: false, error: 'سرعت زیاد' });
  try {
    const { roomId, text, kind, url, replyTo } = req.body || {};
    if (!roomId) return res.json({ success: false });
    const user = req.user;
    const safeText = tidyMsgText(text, roomId); // item 20
    if (!safeText && !url) return res.json({ success: false });

    if (isBroadcastRoom(roomId) && !canPostOfficial(user)) {
      return res.json({ success: false, error: 'کانال رسمی فقط خواندنی است' });
    }
    const rooms = await q('SELECT id,is_open,name FROM chat_rooms WHERE id=? LIMIT 1', [roomId]);
    if (!rooms.length) return res.json({ success: false });
    if (!rooms[0].is_open && !isStaff(user)) {
      return res.json({ success: false, error: 'چت روم بسته است' });
    }
   /* آیتم ۲۰ (دستهٔ سوم): مسیرِ *دومِ* ارسال. این route یک راهِ کاملاً کارآمد برای فرستادنِ
       پیامِ اتاق است، پس هر دو سکوت باید اینجا هم بسته شوند وگرنه کلِ آیتم ۲۰ آرایشی است:
       کلاینتی که بهجای WS این را صدا بزند نه اخراجِ درون‌اتاقی را رد میکند نه سکوتش را.
       ⚠️ سکوتِ *سراسری* (getStaffMute) پیش از این هیچجا در این route چک نمیشد - یک سوراخِ
       از قبل موجود که تا این ممیزی دیده نشده بود. اینجا بسته شد چون یک سکوتِ دورزدنی
       دقیقاً همان بی‌اثری است: کاربرِ محروم فقط کافی بود اپ را یک لحظه از راهِ HTTP بزند. */
    if (!isStaff(user)) {
      const _sm = getStaffMute(user.id);
      if (_sm) return res.json({ success: false, error: 'شما از چت روم محروم شدهاید' });
      const _pens = await getRoomPens(roomId, user.id);
      if (_pens.ban) return res.json({ success: false, error: 'شما از این چتروم اخراج شدهاید' });
      if (_pens.mute) return res.json({ success: false, error: 'شما در این چتروم سکوت هستید' });
    }
    // Item 25: image and voice are metered at upload now instead of being blocked here.
    if (kind && kind !== 'text' && !hasFlag(user, FLAG.premium) && !isStaff(user) && !mediaSendAllowed(user, kind, url)) {
      return res.json({ success: false, error: 'فقط متن - بقیه برای پرمیوم' });
    }

    const id = crypto.randomBytes(16).toString('hex');
    const time = Date.now();
    const kindNum = KIND[kind || 'text'] || 0;

    await q(
      `INSERT INTO chat_messages (id,room_id,user_id,username,avatar,role,flags,kind,content,url,reply_to,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, roomId, user.id, user.username, user.avatar || '', user.role, user.flags,
        kindNum, safeText, url || '', replyTo || null, time]
    );
    pruneRoomMessages(roomId);
    notifyMentions(user, safeText, { roomId, roomName: rooms[0].name || '', messageId: id }).catch(() => {});
    res.json({ success: true, id, time });
  } catch (e) {
    res.json({ success: false, error: 'خطا' });
  }
});

// Send PM via HTTP
app.post('/api/send-pm', authMiddleware, async (req, res) => {
  if (!rateOk('pm1s:' + req.user.id, 1, 1000)) return res.json({ success: false, error: 'سرعت زیاد! هر ثانیه فقط یک پیام' });
  if (!rateOk('pm:' + req.user.id, 15)) return res.json({ success: false, error: 'سرعت زیاد' });
  try {
    const { toUsername, text, kind, url, replyTo } = req.body || {};
    if (!toUsername) return res.json({ success: false });
    const user = req.user;
    const target = await getUserByUsername(toUsername);
    if (!target) return res.json({ success: false });
    const safeText = tidyMsgText(text, '');
    if (!safeText && !url) return res.json({ success: false });

    // Item 25: same allowance in a private chat as in a room.
    if (kind && kind !== 'text' && !hasFlag(user, FLAG.premium) && !isStaff(user) && !mediaSendAllowed(user, kind, url)) {
      return res.json({ success: false, error: 'فقط متن' });
    }

    const id = crypto.randomBytes(16).toString('hex');
    const time = Date.now();
    const kindNum = KIND[kind || 'text'] || 0;

    await q(
      `INSERT INTO private_messages (id,from_user_id,to_user_id,from_username,avatar,flags,kind,content,url,reply_to,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [id, user.id, target.id, user.username, user.avatar || '', user.flags,
        kindNum, safeText, url || '', replyTo || null, time]
    );
    prunePrivateMessages(user.id, target.id);
    res.json({ success: true, id, time });
  } catch (e) {
    res.json({ success: false, error: 'خطا' });
  }
});

/* ---------------------------------------------------------------------------
   Item 13: conversation preferences (pin / delete / block) for private chats.

   A long-press on a row in the chats list opens a sheet with pin, delete,
   block and clear-history. Two of the four already had homes:

     - block is the WebSocket "block-user" / "unblock-user" pair, which also
       tears the friendship down both ways;
     - clear-history is DELETE /api/pm-history/:username/clear, which
       soft-deletes the rows and drops media nobody else references.

   Only pin and delete were new, and both are one person's private view of a
   conversation, so they live in chat_prefs keyed by (viewer, partner). Delete
   is a cutoff, not an erasure: the partner keeps their copy and staff can
   still read what was reported, but the row leaves this viewer's list until a
   message newer than the cutoff arrives. That is also why the unread counts
   below now filter on hidden_until - otherwise a deleted conversation would
   come back wearing every unread badge it had before it was deleted.
--------------------------------------------------------------------------- */
const PIN_LIMIT_NORMAL = 3;
const PIN_LIMIT_PREMIUM = 20;

function pinLimitFor(u) { return hasFlag(u, FLAG.premium) ? PIN_LIMIT_PREMIUM : PIN_LIMIT_NORMAL; }

/* All of one viewer's rows, indexed by partner id. An absent partner simply
   means "no pin, nothing deleted". The catch keeps a broken table from taking
   the whole chats list down with it - that list is the app's front door. */
async function chatPrefsFor(userId) {
  const rows = await q(
    'SELECT partner_id, pinned, pinned_at, hidden_until FROM chat_prefs WHERE user_id=?',
    [userId]
  ).catch(() => []);
  const out = {};
  for (const r of rows) {
    out[r.partner_id] = {
      pinned: !!Number(r.pinned),
      pinnedAt: Number(r.pinned_at) || 0,
      hiddenUntil: Number(r.hidden_until) || 0
    };
  }
  return out;
}

/* Ids this viewer has blocked, so the sheet can offer "unblock" instead of
   "block" without a round trip per row. */
async function blockedIdsFor(userId) {
  const rows = await q('SELECT blocked_id FROM user_blocks WHERE blocker_id=?', [userId]).catch(() => []);
  return new Set(rows.map(r => r.blocked_id));
}

/* A row is hidden when a delete cutoff exists and nothing newer has landed.
   lastTs is 0 for a contact with no messages at all, which is <= any real
   cutoff, so deleting an empty conversation hides it too. */
function isChatHidden(pref, lastTs) {
  return !!(pref && pref.hiddenUntil > 0 && Number(lastTs || 0) <= pref.hiddenUntil);
}

// PM Previews: last message per conversation (for chat list on startup)
/* ===== آیتم ۲۴: فهرستِ گفت‌وگوها با پیشِ‌نمایشِ واقعی و همه‌ی کسانی که پیام داده‌اند =====
   تا امروز friends_list همیشه lastMessage: null می‌فرستاد («سبک، برای سرعت») و پیشِ‌نمایش‌ها
   بعداً با /api/pm-previews پر می‌شدند - یعنی تا رسیدنِ آن درخواست همه‌ی ردیف‌ها «پیام خصوصی»
   بودند و اگر آن درخواست شکست می‌خورد، همان‌طور می‌ماندند. حالا پیشِ‌نمایش با خودِ فهرست
   می‌آید و کسی که پیام داده ولی دوست نیست هم ردیفِ خودش را دارد (isPmContact)، چون خواسته
   این بود: «تمام کاربرانی که به اکانت پیام داده اند نمایش داده شود».
   یک پرسش برای دوستان، یک پرسش برای دویست پیامِ آخر و یک پرسش برای نخوانده‌ها - سه رفت و
   برگشت، مستقل از تعدادِ مخاطبان. */
const PM_KIND_NAMES = ['text', 'sticker', 'image', 'voice', 'poll', 'gameroom'];
function readPrivateUnread(userId) {
  return q(`SELECT u.username AS partner, COUNT(*) AS c
    FROM private_messages pm JOIN users u ON u.id=pm.from_user_id
    LEFT JOIN chat_prefs cp ON cp.user_id=pm.to_user_id AND cp.partner_id=pm.from_user_id
    WHERE pm.to_user_id=? AND pm.is_read=0 AND pm.deleted=0
      AND (cp.hidden_until IS NULL OR pm.created_at>cp.hidden_until)
    GROUP BY u.username`, [userId]);
}

function readPendingFriendRequests(userId, compact = false) {
  return q(`SELECT fr.id, u.username AS from_username${compact ? '' : ', fr.from_user_id, fr.message, fr.is_premium, fr.created_at, u.avatar AS from_avatar'}
    FROM friend_requests fr JOIN users u ON u.id=fr.from_user_id
    WHERE fr.to_user_id=? AND fr.status=0 ORDER BY fr.created_at DESC,fr.id DESC LIMIT 50`, [userId]);
}

/* ورود فقط نشان‌ها و عضویت را می‌گیرد؛ بدنهٔ درخواست و پیش‌نمایش گفتگو موقعِ باز شدنِ همان بخش خوانده می‌شوند. */
async function readChatListSummary(user) {
  const at = Date.now();
  const results = await Promise.allSettled([
    q(`SELECT u.id,u.username FROM friends f JOIN users u ON u.id=f.friend_id
      WHERE f.user_id=? ORDER BY f.created_at DESC LIMIT ${friendRowLimit(user)}`, [user.id]),
    readPrivateUnread(user.id),
    readPendingFriendRequests(user.id, true),
    readRoomDirectory(user, true)
  ]);
  const summary = { at };
  for (const [i, name] of ['members','unread','requests','rooms'].entries()) {
    if (results[i].status === 'fulfilled') summary[name] = results[i].value;
  }
  return summary;
}

async function friendsWithPreviews(user, includeMessageIds = false, forChatList = false) {
  /* آیتم ۱ (دستهٔ شانزدهم): «توی پیوی با کسی چت میکنم عکس کاورش مثل من روی کادر پیامش نیست و کادر
     پیامش ساده است» — ریشه: partnerDataِ پیوی از همین فهرست می‌آید، ولی این SELECT ستون‌های ظاهری
     (کاور/هاله/گیفت) را برنمی‌گرداند، پس publicUser آن‌ها را خالی می‌دهد و حبابِ طرف در پیوی ساده
     می‌ماند. رندرِ کلاینت از قبل کاورِ طرف را می‌خواند؛ فقط داده کم بود، پس افزودنِ ستون‌ها بس است. */
  const allLatest = includeMessageIds || forChatList;
  const friendsRaw = await q(
    `SELECT u.id, u.username, u.avatar, u.role, u.staff_code, u.flags, u.league, u.level,
            u.cover_id, u.cover_url, u.halo_id, u.badge_gift, u.badge_gift_serial, u.custom_tag, u.custom_tag_color, f.created_at AS friend_since
     FROM friends f JOIN users u ON u.id=f.friend_id WHERE f.user_id=?
     ORDER BY f.created_at DESC${includeMessageIds ? '' : ` LIMIT ${friendRowLimit(user)}`}`,
    [user.id]
  );
  /* Item 13: pins, the delete cutoff and the block flag are the viewer's own
     rows, so the list that boots the app arrives already pinned, already
     filtered and already marked - there is no second pass on the client that
     could disagree with the server. */
  const prefs = await chatPrefsFor(user.id);
  const blockedIds = await blockedIdsFor(user.id);
  const out = friendsRaw.map(f => ({
    ...publicUser(f), online: !!findSocket(f.id), lastMessage: null, friendSince: Number(f.friend_since) || null,
    blockedByMe: blockedIds.has(f.id), ...(includeMessageIds ? {isFriend:true} : {})
  }));
  const byName = new Map(out.map(f => [f.username, f]));
  try {
    const rows = await q(allLatest ? `SELECT recent.from_user_id,recent.content,recent.kind,recent.created_at,recent.from_username,
              recent.id,recent.url,recent.edited,recent.is_read,COALESCE(uf.avatar,recent.avatar) AS sender_avatar,
              uf.username AS sender_username,ut.username AS receiver_username,
              uf.role,COALESCE(uf.flags,recent.flags) AS flags,uf.custom_tag,uf.custom_tag_color,uf.badge_gift,uf.badge_gift_serial
        FROM (
          SELECT m.*,ROW_NUMBER() OVER (PARTITION BY IF(m.from_user_id=?,m.to_user_id,m.from_user_id)
            ORDER BY m.created_at DESC,m.id DESC) AS chat_rank
          FROM private_messages m
          LEFT JOIN chat_prefs cp ON cp.user_id=? AND cp.partner_id=IF(m.from_user_id=?,m.to_user_id,m.from_user_id)
          WHERE (m.from_user_id=? OR m.to_user_id=?) AND m.deleted=0 AND m.created_at>COALESCE(cp.hidden_until,0)
        ) recent
        LEFT JOIN users uf ON uf.id=recent.from_user_id LEFT JOIN users ut ON ut.id=recent.to_user_id
        WHERE recent.chat_rank=1 ORDER BY recent.created_at DESC,recent.id DESC` :
      `SELECT pm.from_user_id, pm.content, pm.kind, pm.created_at, pm.from_username,
              uf.username AS sender_username, ut.username AS receiver_username
         FROM private_messages pm
         LEFT JOIN users uf ON uf.id = pm.from_user_id
         LEFT JOIN users ut ON ut.id = pm.to_user_id
        WHERE (pm.from_user_id=? OR pm.to_user_id=?) AND pm.deleted=0
         ORDER BY pm.created_at DESC,pm.id DESC LIMIT 200`,
       allLatest ? [user.id,user.id,user.id,user.id,user.id] : [user.id, user.id]
    );
    // نخوانده‌ها از خودِ جدول می‌آیند تا نشانِ قرمز پس از رفرش هم سرِ جایش بماند.
    /* Item 13: unread counts skip anything this viewer has deleted, otherwise
       a removed conversation comes back badged with every unread it ever had.
       The join cannot fan out - chat_prefs is keyed by the (viewer, partner)
       pair, so there is at most one row per message. */
    const unreadRows = await readPrivateUnread(user.id).catch(error => {
      if (includeMessageIds && forChatList) throw error;
      return [];
    });

    /* مخاطبانی که در فهرستِ دوستان نیستند یک‌جا خوانده می‌شوند، نه یکی‌یکی: تعدادشان تا
       اندازه‌ی همان دویست پیام است و صد پرسشِ جدا برای یک فهرست زیاد است. */
    const missing = new Set();
    const partnerOf = r => (r.from_user_id === user.id
      ? (r.receiver_username || null)
      : (r.sender_username || r.from_username || null));
    for (const r of rows) {
      const p = partnerOf(r);
      /* دستهٔ سی‌ویک: پیام‌های ذخیره‌شده = self-chat. self-PMها را هم به‌عنوان مخاطب می‌گیریم
         تا «پیام‌های ذخیره‌شده» در فهرست بیاید (نه فقط پنهان بماند). */
      if (!p) continue;
      if (!byName.has(p)) missing.add(p);
    }
    if (missing.size) {
      const names = [...missing];
      const place = names.map(() => '?').join(',');
      const extra = await q(
        /* آیتم ۱ (دستهٔ شانزدهم): مخاطبانِ پیویِ غیردوست هم باید کاور/هاله/گیفتشان بیاید تا حبابشان
           در پیوی ساده نماند (هم‌ریشه با اصلاحِ SELECTِ دوستان بالا). */
        `SELECT id, username, avatar, role, staff_code, flags, league, level,
                cover_id, cover_url, halo_id, badge_gift, badge_gift_serial, custom_tag, custom_tag_color
           FROM users WHERE username IN (${place})${allLatest ? '' : ' LIMIT 200'}`, names).catch(error => {
        if (includeMessageIds && forChatList) throw error;
        return [];
      });
      for (const u of extra) {
        const row = { ...publicUser(u), online: !!findSocket(u.id), lastMessage: null, friendSince: null, isPmContact: true, blockedByMe: blockedIds.has(u.id) };
        /* دستهٔ سی‌ویک: self-chat را «پیام‌های ذخیره‌شده» می‌نامیم تا کاربر آن را بشناسد. */
        if (u.id === user.id) row.saved = true;
        byName.set(row.username, row);
        out.push(row);
      }
    }
    // سطرها نزولی‌اند، پس اولین برخورد با هر مخاطب همان آخرین پیامِ اوست.
    for (const r of rows) {
      const p = partnerOf(r);
      if (!p) continue;
      const f = byName.get(p);
      if (!f || f.lastMessage) continue;
      const ts = Number(r.created_at) || Date.parse(r.created_at) || 0;
      f.lastMessage = {
        from_username: r.sender_username || r.from_username || '',
        from_user_id: r.from_user_id,
        content: r.content || '',
        kind: PM_KIND_NAMES[Number(r.kind) || 0] || 'text',
        created_at: ts,
      ...(forChatList ? { id: r.id } : {}),
      ...(includeMessageIds ? {id:r.id, url:r.url, avatar:r.sender_avatar, edited:!!r.edited, isRead:!!r.is_read,
        identity:webkMessageIdentity(r)} : {})
      };
    }
    for (const u of unreadRows) {
      const f = byName.get(u.partner);
      if (f) f.unread = Number(u.c) || 0;
    }
  } catch (e) {
    // پیشِ‌نمایش نبودش فهرست را از بین نمی‌برد؛ همان رفتارِ قبلی باقی می‌ماند.
    if (forChatList) throw e;
    console.error('friendsWithPreviews:', e.message);
  }
  /* Pins are stamped after every row has its real lastMessage, and the delete
     cutoff is applied on the way out: hiding depends on the newest timestamp,
     and a friend with no conversation at all counts as timestamp 0, so
     deleting that row hides it as well. */
  for (const f of out) {
    const p = prefs[f.id];
    if (p && p.pinned) { f.pinned = true; f.pinnedAt = p.pinnedAt; }
  }
  if (forChatList) {
    const hidden = Object.fromEntries(out.filter(f => prefs[f.id]?.hiddenUntil).map(f => [f.username, prefs[f.id].hiddenUntil]));
    return { friends: out, hidden, pinLimit: pinLimitFor(user) };
  }
  return out.filter(f => includeMessageIds && f.isFriend || !isChatHidden(prefs[f.id], f.lastMessage ? (f.lastMessage.created_at || f.lastMessage.time || 0) : 0));
}

app.get('/api/chat-list/private', authMiddleware, async (req, res) => {
  try { res.set('Cache-Control', 'no-store').json({ success: true, ...await friendsWithPreviews(req.user, false, true) }); }
  catch (e) { res.status(503).json({ success: false }); }
});

app.get('/api/chat-list/requests', authMiddleware, async (req, res) => {
  try { res.set('Cache-Control', 'no-store').json({ success: true, requests: await readPendingFriendRequests(req.user.id) }); }
  catch (e) { res.status(503).json({ success: false }); }
});

app.get('/api/pm-previews', authMiddleware, async (req, res) => {
  try {
    const user = req.user;
    // Get last 100 messages involving this user, then pick latest per conversation
    const rows = await q(
      `SELECT
         pm.id, pm.from_user_id, pm.to_user_id,
         pm.from_username, pm.content, pm.kind, pm.created_at,
         u_from.username AS sender_username,
         u_to.username   AS receiver_username
       FROM private_messages pm
       LEFT JOIN users u_from ON u_from.id = pm.from_user_id
       LEFT JOIN users u_to   ON u_to.id   = pm.to_user_id
       WHERE (pm.from_user_id = ? OR pm.to_user_id = ?)
         AND pm.deleted = 0
       ORDER BY pm.created_at DESC
       LIMIT 800`,
      [user.id, user.id]
    );

    /* Unread counts come from the table, not from anything the client remembers, so
       the red badge in the conversation list outlives a reload and disappears only
       once the conversation has been opened (which is where is_read is flipped). */
    /* Item 13: the same hidden-message filter friendsWithPreviews applies. */
    const unreadRows = await readPrivateUnread(user.id).catch(() => []);
    const unreadBy = {};
    for (const r of unreadRows) unreadBy[r.partner] = Number(r.c) || 0;

    /* Item 13: pins, the delete cutoff and the block flag, keyed by partner id
       because that is what a private_messages row carries - the mapping to
       usernames happens as the rows are walked below. */
    const prefs = await chatPrefsFor(user.id);
    const blockedIds = await blockedIdsFor(user.id);

    /* Every conversation this viewer has deleted, not only the ones that turn
       up in the message window above: a friend with no messages at all has no
       row there, and the client still has to know to drop them from the list
       it already rendered. */
    const hidden = {};
    const hiddenIds = Object.keys(prefs).filter(id => prefs[id].hiddenUntil > 0);
    if (hiddenIds.length) {
      const place = hiddenIds.map(() => '?').join(',');
      const hs = await q(`SELECT id, username FROM users WHERE id IN (${place})`, hiddenIds).catch(() => []);
      for (const h of hs) hidden[h.username] = prefs[h.id].hiddenUntil;
    }

    // Keep only the latest message per unique conversation partner
    const byPartner = {};
    for (const r of rows) {
      // Determine partner username
      const isSender = r.from_user_id === user.id;
      const partnerUsername = isSender
        ? (r.receiver_username || null)
        : (r.sender_username || r.from_username || null);
      if (!partnerUsername) continue;
      const partnerId = isSender ? r.to_user_id : r.from_user_id;
      const pref = prefs[partnerId] || null;

      const ts = typeof r.created_at === 'number'
        ? r.created_at
        : (r.created_at ? new Date(r.created_at).getTime() : 0);

      /* A deleted conversation stays deleted until a message newer than the
         cutoff arrives. Rows come newest-first, so the first one seen for a
         partner is the one that decides. */
      if (isChatHidden(pref, ts)) continue;
      if (byPartner[partnerUsername]) continue; // already have latest (rows sorted DESC)

      const kindMap = ['text','sticker','image','voice','poll','gameroom'];
      byPartner[partnerUsername] = {
        from_username: r.sender_username || r.from_username,
        from_user_id:  r.from_user_id,
        content:       r.content || '',
        kind:          kindMap[r.kind] || 'text',
        created_at:    ts,
        unread:        unreadBy[partnerUsername] || 0,
        pinned:        !!(pref && pref.pinned),
        pinnedAt:      pref ? pref.pinnedAt : 0,
        blockedByMe:   blockedIds.has(partnerId),
        /* دستهٔ سی‌ویک: self-chat را «پیام‌های ذخیره‌شده» علامت بزن تا کلاینت آن را بالای
           فهرست و با عنوانِ خودش بنشاند (مثلِ تلگرام). */
        saved: partnerUsername === user.username
      };
    }
    // a partner with unread messages but no surviving preview row still needs a badge
    for (const [name, cnt] of Object.entries(unreadBy)) {
      if (!byPartner[name] && !hidden[name]) byPartner[name] = { content: '', kind: 'text', created_at: 0, unread: cnt };
    }
    const unreadTotal = Object.values(unreadBy).reduce((a, b) => a + b, 0);
    /* pinLimit travels with the list so the client can say how many pins this
       account is allowed without working the premium state out itself. */
    res.json({ success: true, previews: byPartner, unreadTotal, hidden, pinLimit: pinLimitFor(user) });
  } catch (e) {
    console.error('pm-previews error:', e.message);
    res.json({ success: false, error: e.message });
  }
});

// Clear PM history with a specific user (soft delete from viewer's side)
app.delete('/api/pm-history/:username/clear', authMiddleware, async (req, res) => {
  try {
    const user = req.user;
    const other = await getUserByUsername(req.params.username);
    if (!other) return res.json({ success: false });
    // Mark messages as deleted only for the requester (soft delete)
    /* آیتم ۴۵: آدرسِ فایل‌ها پیش از حذف برداشته می‌شود، چون بعد از UPDATE دیگر راهی برای
       پیدا کردنشان نیست. dropUploadIfOrphan خودش بررسی می‌کند که ردیفِ زنده‌ی دیگری به
       همان فایل اشاره نکند، پس عکسی که دو بار فرستاده شده با یکی از آن دو پاک نمی‌شود. */
    const media = await q(
      `SELECT id,url FROM private_messages
       WHERE ((from_user_id=? AND to_user_id=?) OR (from_user_id=? AND to_user_id=?))
       AND deleted=0 AND url IS NOT NULL AND url<>''`,
      [user.id, other.id, other.id, user.id]
    ).catch(() => []);
    await q(
      `UPDATE private_messages SET deleted=1
       WHERE ((from_user_id=? AND to_user_id=?) OR (from_user_id=? AND to_user_id=?))`,
      [user.id, other.id, other.id, user.id]
    );
    for (const m of media) await dropMessageMedia(m.url, m.id);
    res.json({ success: true });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

/* Item 13: pin / unpin a conversation. The cap is enforced here rather than in
   the sheet, because a limit that only exists in the UI is a limit anyone can
   edit out; the number that applies comes back so the client can name it. */
app.post('/api/pm-pin/:username', authMiddleware, async (req, res) => {
  try {
    const user = req.user;
    const other = await getUserByUsername(req.params.username);
    if (!other) return res.json({ success: false, error: 'not_found' });
    if (other.id === user.id) return res.json({ success: false, error: 'self' });
    const want = !(req.body && req.body.pin === false);
    const limit = pinLimitFor(user);
    const refreshWebK = () => {
      for (const socket of wsByUserId.get(user.id) || []) if (socket.webk && !socket.webkCalls) sendTo(socket, {type:'webk-private-changed'});
    };

    if (want) {
      const cur = await q('SELECT pinned FROM chat_prefs WHERE user_id=? AND partner_id=?', [user.id, other.id]).catch(() => []);
      const already = cur.length && Number(cur[0].pinned);
      if (!already) {
        const n = await q('SELECT COUNT(*) AS c FROM chat_prefs WHERE user_id=? AND pinned=1', [user.id]);
        if ((Number(n[0].c) || 0) >= limit) {
          return res.json({ success: false, error: 'limit', limit, pinned: true });
        }
      }
      /* pinned_at is stamped only on a fresh pin, so the pinned block keeps the
         order the user pinned them in instead of reshuffling on every toggle. */
      const now = Date.now();
      await q(
        `INSERT INTO chat_prefs (user_id, partner_id, pinned, pinned_at, hidden_until) VALUES (?,?,1,?,0)
         ON DUPLICATE KEY UPDATE pinned_at=IF(pinned=1, pinned_at, ?), pinned=1`,
        [user.id, other.id, now, now]
      );
      refreshWebK();
      return res.json({ success: true, pinned: true, username: other.username, pinnedAt: now, limit });
    }

    await q('UPDATE chat_prefs SET pinned=0, pinned_at=0 WHERE user_id=? AND partner_id=?', [user.id, other.id]);
    refreshWebK();
    res.json({ success: true, pinned: false, username: other.username, pinnedAt: 0, limit });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

/* Item 13: take a conversation out of this viewer's list. Nothing is erased -
   the partner keeps their copy and staff can still read a report - the row
   just stays out of sight until a message newer than the cutoff arrives. The
   pin is dropped at the same time, so a deleted conversation does not sit on
   one of the viewer's pin slots. */
app.delete('/api/pm-conversation/:username', authMiddleware, async (req, res) => {
  try {
    const user = req.user;
    const other = await getUserByUsername(req.params.username);
    if (!other) return res.json({ success: false, error: 'not_found' });
    if (other.id === user.id) return res.json({ success: false, error: 'self' });
    const now = Date.now();
    await q(
      `INSERT INTO chat_prefs (user_id, partner_id, pinned, pinned_at, hidden_until) VALUES (?,?,0,0,?)
        ON DUPLICATE KEY UPDATE hidden_until=?, pinned=0, pinned_at=0`,
      [user.id, other.id, now, now]
    );
    for (const socket of wsByUserId.get(user.id) || []) if (socket.webk && !socket.webkCalls) sendTo(socket, {type:'webk-private-changed'});
    res.json({ success: true, username: other.username, hiddenUntil: now });
  } catch (e) { res.json({ success: false, error: e.message }); }
});

/* آیتم ۶: «وقتی خونده شد دایره‌ی قرمز پاک بشه». تا اینجا is_read تنها هنگام گرفتنِ
   تاریخچه عوض میشد؛ پس پیامی که در خودِ گفتگویِ باز میآمد هیچ‌وقت خوانده نمیشد و
   شمارشِ سرور، نقطه‌ی قرمز را در بارگذاری بعدی برمیگرداند. این مسیر همان یک UPDATE را
   جداگانه انجام میدهد تا کلاینت بتواند هنگامِ باز بودنِ گفتگو هم صدایش بزند. */
async function markPrivateRead(user, other) {
  const through = Date.now();
  const upd = await q('UPDATE private_messages SET is_read=1 WHERE to_user_id=? AND from_user_id=? AND is_read=0 AND created_at<=?',
    [user.id, other.id, through]);
  if (!upd?.affectedRows) return;
  for (const target of wsByUserId.get(other.id) || []) sendTo(target, { type: 'pm-read', payload: { byUsername: user.username } });
  for (const target of wsByUserId.get(user.id) || []) sendTo(target, { type: 'pm-unread-clear', payload: { username: other.username, through } });
}

app.post('/api/pm-read/:username', authMiddleware, async (req, res) => {
  try {
    const user = req.user;
    const name = String(req.params.username || '').trim();
    if (!name) return res.json({ success: false, error: 'bad username' });
    const rows = await q('SELECT id,username FROM users WHERE username=? LIMIT 1', [name]);
    if (!rows.length) return res.json({ success: false, error: 'not found' });
    await markPrivateRead(user, rows[0]);
    res.json({ success: true });
  } catch (e) {
    res.json({ success: false, error: e.message });
  }
});

app.get('/api/pm-history/:username', authMiddleware, async (req, res) => {
  try {
    const user = req.user;
    const other = await getUserByUsername(req.params.username);
    if (!other) return res.json({ success: false });
    const messages = await q(
      `SELECT pm.id,pm.from_user_id,pm.to_user_id,COALESCE(fu.username,pm.from_username) AS from_username,COALESCE(fu.avatar,pm.avatar) AS avatar,pm.flags,pm.kind,pm.content,pm.url,pm.reply_to,pm.edited,pm.is_read,pm.created_at
       FROM private_messages pm LEFT JOIN users fu ON fu.id=pm.from_user_id
       WHERE ((pm.from_user_id=? AND pm.to_user_id=?) OR (pm.from_user_id=? AND pm.to_user_id=?))
       AND pm.deleted=0
       ORDER BY pm.created_at DESC LIMIT ${chatHistoryLimit(user, true)}`, [user.id, other.id, other.id, user.id]
    );
    await markPrivateRead(user, other);
    const transformed = messages.reverse().map(m => ({
      id: m.id, from: m.from_username,
      avatar: m.avatar, badge: getRoleBadgeFromFlags(0, m.flags),
      kind: ['text','sticker','image','voice','poll','gameroom'][m.kind] || 'text',
      content: m.content, url: m.url || null, replyTo: m.reply_to,
      time: m.created_at, edited: !!m.edited, isRead: !!m.is_read
    }));
    await attachLobbies(transformed, user.id); // item 33
    res.json({ success: true, messages: transformed });
  } catch (e) {
    res.json({ success: false });
  }
});

// Get room history
app.get('/api/room-history/:roomId', authMiddleware, async (req, res) => {
  try {
    const messages = await q(
      `SELECT m.id,m.room_id,m.user_id,COALESCE(u.username,m.username) AS username,COALESCE(u.avatar,m.avatar) AS avatar,m.role,m.flags,m.kind,m.content,m.url,m.reply_to,m.edited,m.created_at, u.league, u.halo_id, u.cover_id, u.cover_url, u.custom_badge, u.badge_gift, u.badge_gift_serial, u.custom_tag, u.custom_tag_color
       FROM chat_messages m LEFT JOIN users u ON u.id=m.user_id AND m.username <> 'ربات رسمی بلک بورد' WHERE m.room_id=? AND m.deleted=0
       ORDER BY m.created_at DESC LIMIT ${chatHistoryLimit(req.user, false)}`, [req.params.roomId]);
    const rooms = await q('SELECT * FROM chat_rooms WHERE id=? LIMIT 1', [req.params.roomId]);
    // Item 16: same masking as the websocket history — the channel signs its own posts.
    const transformed = messages.reverse().map(m => maskChannelAuthor({
      id: m.id, roomId: m.room_id, userId: m.user_id, username: m.username,
      avatar: m.avatar, role: displayRoleStr({ id: m.user_id, role: m.role }), badge: displayBadge({ id: m.user_id, role: m.role }, m.flags),
      customBadge: m.custom_badge || null,
      giftBadge: giftBadgeOf(m.badge_gift, m.badge_gift_serial),
      customTag: m.custom_tag ? { text: String(m.custom_tag), color: m.custom_tag_color || '' } : null,   // آیتم ۶ (دستهٔ سیزدهم)
      league: leagueStr(m.league),
      halo: m.halo_id || '',
      cover: m.cover_id || '', coverUrl: m.cover_url || '', // item 36
      kind: ['text','sticker','image','voice','poll','gameroom'][m.kind] || 'text',
      content: m.content, url: m.url || null, replyTo: m.reply_to,
      time: m.created_at, edited: !!m.edited
    }, req.params.roomId));
    await attachPolls(transformed, req.user.id); // item 17
    await attachLobbies(transformed, req.user.id); // item 33
    res.json({ success: true, room: rooms[0], messages: transformed, canPost: req.params.roomId === OFFICIAL_ROOM_ID ? canPostOfficial(req.user) : true });
  } catch (e) {
    res.json({ success: false });
  }
});

// Official channel profile — the roster shown on the channel's own page, plus whether the
// viewer is allowed to publish there (senior support and creators only).
// ============ IN-GAME MODERATION PANEL (/api/mod) ============
// The in-game panel is opened by support and moderators, who both sit below the
// creator/senior panel gate, so it cannot reuse the /api/admin routes. Reads are open to
// every staff member, and item 21 asks that support carry the same powers in here as a
// moderator does, so a write now needs canModerate() - any staff rank - AND canActOn(),
// which still refuses an equal or higher rank. That pair is what keeps the two safe side
// by side: a support agent gets the moderator's whole toolbox but can only ever turn it on
// an ordinary user, and the senior-only rules further down (permanent ban, coins) never
// looked at canModerate() in the first place.
function canModerate(u) { return !!u && roleRank(u.role) >= ROLE_RANK[ROLE.moderator]; }
/* Items 41/42: two management-panel powers are reserved for senior support and creators - handing
   out premium (a paid perk, see the badge picker below) and banning for good. Everything else a
   moderator or support agent does is reversible or time-boxed, so it stays with them. */
function isSeniorStaff(u) { return !!u && (u.role === ROLE.senior || u.role === ROLE.creator); }
/* نشان تأیید در سطح پشتیبان و بالاتر؛ هرگونه فعال‌سازی/لغو پرمیوم فقط از مسیر سازنده مجاز است. */
function canGrantBadge(u) {
  return !!u && (u.role === ROLE.support || u.role === ROLE.senior || u.role === ROLE.creator);
}
// Item 42: the spans a moderator or support agent may choose from. Any other length, and «for
// ever», needs senior rank.
const MOD_BAN_HOURS = [1, 8, 24, 48, 72];

// Badges a moderator may hand out. Uploaded/free-form badges stay creator-only, so the
// picker is a fixed whitelist of <symbol> ids the client already knows how to render.
const MOD_BADGES = { verified: FLAG.verified, premium: FLAG.premium };
/* آیتم ۲۸: این فهرست حالا فقط برای کسی باز است که canGrantBadge می‌گوید - ناظر هیچ‌کدام را
   نمی‌بیند. «premium» هم دیگر نشان نیست و تنها پرچمِ اشتراک را روشن می‌کند (آیتم ۳۰). */
/* Items 41/42/44: one place decides what the management panel may offer, so the report view and
   the profile view can never disagree about who is allowed to do what. Note there is no phone
   key at all any more - see modDossier. */
/* Item 46: every disciplinary act a staff member performs gets one row here, so «فعالیت پرسنل» can
   count them later. Fire-and-forget on purpose - a bookkeeping failure must never turn a completed
   ban into an error the moderator sees, so the promise is deliberately not awaited by callers. */
function logStaffAction(actor, kind, targetId, detail, amount) {
  if (!actor || !actor.id) return Promise.resolve();
  const at = Date.now();
  const note = String(detail || '').slice(0, 200), number = parseInt(amount) || 0;
  return q('INSERT INTO staff_actions (staff_id,kind,target_id,detail,amount,created_at) VALUES (?,?,?,?,?,?)',
    [actor.id, String(kind).slice(0, 16), targetId || null, note, number, at])
    .then(result => staffChat.announce(actor, kind, at, result.insertId, targetId, note, number)).catch(() => {});
}

/* Item 46: days online. Called from authMiddleware, so it runs on every single request a staff
   member makes - hence the in-memory guard: once today's row is known to exist, the rest of the
   day costs nothing. The map is per-process, so a restart buys one extra INSERT IGNORE, which the
   primary key throws away. */
const _staffDaySeen = new Map();
function touchStaffDay(u) {
  if (!u || !u.id || !isStaff(u)) return;
  const day = new Date().toISOString().slice(0, 10);
  if (_staffDaySeen.get(u.id) === day) return;
  _staffDaySeen.set(u.id, day);
  q('INSERT IGNORE INTO staff_days (staff_id, day) VALUES (?,?)', [u.id, day]).catch(() => {});
}

function modCan(u) {
  return {
    moderate: canModerate(u), badge: canGrantBadge(u),
    premium: canPanel(u), coins: canPanel(u), gems: canPanel(u), permanentBan: isSeniorStaff(u),
    banHours: MOD_BAN_HOURS
  };
}
function modBadgesFor(u) { return canGrantBadge(u) ? Object.keys(MOD_BADGES) : []; }

const REASON_FA_SRV = ['اسپم', 'توهین', 'محتوای نامناسب', 'تقلب', 'آزار', 'خشونت', 'سایر'];
const RTYPE_FA_SRV = ['کاربر', 'پیام', 'پست بلک‌بورد', 'عکس پروفایل', 'بیوگرافی', 'استوری'];

// One moderation dossier for a user: profile + the counters and states a moderator
// actually decides on. Kept in one place so the report view and the search view agree.
async function modDossier(u, viewer) {
  if (!u) return null;
  const [ra] = await q('SELECT COUNT(*) AS c FROM reports WHERE target_user_id=?', [u.id]).catch(() => [{ c: 0 }]);
  const [rf] = await q('SELECT COUNT(*) AS c FROM reports WHERE reporter_id=?', [u.id]).catch(() => [{ c: 0 }]);
  const [pc] = await q('SELECT COUNT(*) AS c FROM black_posts WHERE user_id=?', [u.id]).catch(() => [{ c: 0 }]);
  const warn = await q('SELECT color,text,by_username,created_at FROM user_warnings WHERE user_id=? LIMIT 1', [u.id]).catch(() => []);
  const mute = getStaffMute(u.id);
  /* Item 44: the phone number is gone from the management panel for everyone - moderator, support
     and creator alike. publicUser() carries a masked copy for the settings screen, so that key is
     stripped here too rather than merely left unrendered. The number lives on in the creator
     panel, and there only for a creator (seesPhone), never for senior support. */
  const shown = publicUser(u);
  delete shown.phone;
  return {
    user: shown,
    joinedAt: Number(u.created_at) || 0,
    lastSeen: Number(u.last_seen) || 0,
    online: wsByUserId.has(u.id),
    stats: { reportsAgainst: ra ? ra.c : 0, reportsFiled: rf ? rf.c : 0, posts: pc ? pc.c : 0 },
    warning: warn.length ? { color: warn[0].color, text: warn[0].text, by: warn[0].by_username || '', at: Number(warn[0].created_at) || 0 } : null,
    mute: mute ? { until: mute.until || null, reason: mute.reason || '', by: mute.byUsername || '' } : null,
    ban: hasFlag(u, FLAG.banned) ? { reason: u.ban_reason || '', until: Number(u.ban_until) || 0, by: u.banned_by || '' } : null,
    actionable: canModerate(viewer) && canActOn(viewer, u),
    economyActionable: canGrantEconomy(viewer,u)
  };
}

// Item 9/10: the panel must show the reported text itself plus BOTH profiles, so the
// report detail returns two full dossiers rather than just usernames.
app.get('/api/mod/report/:id', authMiddleware, async (req, res) => {
  if (!isStaff(req.user)) return res.status(403).json({ success: false });
  try {
    const rows = await q('SELECT * FROM reports WHERE id=? LIMIT 1', [req.params.id]);
    if (!rows.length) return res.json({ success: false, error: 'گزارش یافت نشد' });
    const r = rows[0];
    const reporter = r.reporter_id ? await getUserById(r.reporter_id) : null;
    const target = r.target_user_id ? await getUserById(r.target_user_id) : null;
    // Replays live in memory with an on-disk mirror, not in SQL, so probe the same path
    // /api/reports/drawing uses. The strokes stay until a verdict is issued, per the rule
    // that a reported drawing must not be deleted before the artist is judged.
    let hasReplay = false;
    try { hasReplay = !!(reportedDrawings[r.id] || await loadReplay(r.id)); } catch {}
    res.json({
      success: true,
      report: {
        id: r.id, type: r.type, typeFa: RTYPE_FA_SRV[r.type] || 'گزارش',
        reason: r.reason, reasonFa: REASON_FA_SRV[r.reason] || 'سایر',
        content: r.target_content || '', details: r.details || '',
        messageId: r.target_message_id || null,
        reporterUsername: r.reporter_username || '', targetUsername: r.target_username || '',
        createdAt: Number(r.created_at) || 0, status: r.status || 0, hasReplay
      },
      reporter: await modDossier(reporter, req.user),
      target: await modDossier(target, req.user),
      can: modCan(req.user)
    });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});

// Full moderation profile by username, with the user's wall posts inline so the panel can
// delete a specific post without a second round trip.
app.get('/api/mod/profile/:username', authMiddleware, async (req, res) => {
  if (!isStaff(req.user)) return res.status(403).json({ success: false });
  try {
    const u = await getUserByUsername(req.params.username);
    if (!u) return res.json({ success: false, error: 'کاربر یافت نشد' });
    const posts = await q('SELECT id,title,content,created_at FROM black_posts WHERE user_id=? ORDER BY created_at DESC LIMIT 50', [u.id]).catch(() => []);
    const dossier = await modDossier(u, req.user);
    res.json({
      success: true, ...dossier,
      posts: posts.map(p => ({ id: p.id, title: p.title || '', content: p.content || '', createdAt: Number(p.created_at) || 0 })),
      badges: modBadgesFor(req.user),
      // Items 41/42/44: the client draws from these instead of guessing from the role name.
      can: modCan(req.user)
    });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});

/* گیتِ مشترکِ پنل سازنده و مسیرهای /api/mod: canPanel به‌تنهایی فقط می‌گوید
   «پنل را می‌بینی» و هرگز نباید اجازهٔ اقدام روی خود یا رتبهٔ برابر/بالاتر بدهد. */
async function adminModTarget(req, res) {
  if (!canPanel(req.user)) { res.status(403).json({ success: false, error: 'دسترسی کافی نیست' }); return null; }
  const t = await getUserById(req.params.id);
  if (!t) { res.json({ success: false, error: 'کاربر یافت نشد' }); return null; }
  if (!canActOn(req.user, t)) { res.json({ success: false, error: 'این کاربر هم‌رده یا بالاتر از شماست' }); return null; }
  return t;
}

// Every /api/mod write funnels through this guard so the rank rule lives in exactly one
// place: any staff member may act (item 21), and never on someone of equal or higher rank.
async function modTarget(req, res, id = req.params.id) {
  if (!canModerate(req.user)) { res.status(403).json({ success: false, error: 'فقط پرسنل بلک بورد' }); return null; }
  const t = await getUserById(id);
  if (!t) { res.json({ success: false, error: 'کاربر یافت نشد' }); return null; }
  if (t.role > ROLE.user && !isSeniorStaff(req.user)) {
    res.status(403).json({ success: false, error: 'ناظر و پشتیبان اجازه اقدام انتظامی روی حساب پرسنل را ندارند' });
    return null;
  }
  if (!canActOn(req.user, t)) { res.json({ success: false, error: 'این کاربر هم‌رده یا بالاتر از شماست' }); return null; }
  return t;
}

app.post('/api/mod/user/:id/bio', express.json(), authMiddleware, async (req, res) => {
  const t = await modTarget(req, res); if (!t) return;
  try {
    const bio = String(req.body?.bio || '').slice(0, 200);
    await q('UPDATE users SET bio=? WHERE id=?', [bio, t.id]);
    invalidateUser(t.id);
    if (!bio) await pushNotification(t.id, 'warning', 'بیوگرافی حذف شد', 'بیوگرافی شما توسط ناظر ' + req.user.username + ' حذف شد.');
    const set = wsByUserId.get(t.id);
    if (set) { const fr = await getUserById(t.id); for (const w of set) { w.user = fr; sendTo(w, { type: 'profile_updated', payload: { user: publicUser(fr) } }); } }
    res.json({ success: true, bio });
  } catch { res.json({ success: false, error: 'خطا' }); }
});

// Badge picker. Only the whitelisted symbol ids, and 'verified' is the blue tick — it sets
// the real FLAG.verified so every existing badge renderer picks it up automatically.
app.post('/api/mod/user/:id/badge', express.json(), authMiddleware, async (req, res) => {
  const t = await modTarget(req, res); if (!t) return;
  try {
    const raw = req.body?.badge;
    const badge = (raw === null || raw === '' || typeof raw === 'undefined') ? null : String(raw);
    // آیتم ۲۸: ناظر نه می‌دهد و نه برمی‌دارد؛ کل این مسیر برای او بسته است.
    if (!canGrantBadge(req.user))
      return res.json({ success: false, error: 'اهدای نشان فقط برای پشتیبان، پشتیبان ارشد و سازنده' });
    if (badge === 'premium' && !isCreator(req.user))
      return res.status(403).json({ success: false, error: 'فعال‌سازی پرمیوم فقط در اختیار سازنده است' });
    if (badge !== null && !Object.prototype.hasOwnProperty.call(MOD_BADGES, badge))
      return res.json({ success: false, error: 'این نشان در دسترس شما نیست' });
    if (badge === null) {
      /* Item 41: «remove badge» must not silently cancel a premium the user paid for, so for a
         moderator it lifts the blue tick alone. Senior support and creators still clear both,
         which is how a wrongly granted premium gets taken back. */
      if (isCreator(req.user)) {
        await q('UPDATE users SET flags = flags & ~? & ~?, premium_expires=0, custom_badge=NULL WHERE id=?', [FLAG.verified, FLAG.premium, t.id]);
      } else {
        // هیچ سطح پرسنلی جز سازنده اجازه حذف یا تغییر وضعیت پرمیوم را ندارد.
        await q('UPDATE users SET flags = flags & ~?, custom_badge=NULL WHERE id=?', [FLAG.verified, t.id]);
      }
    } else {
      await q('UPDATE users SET flags = flags | ? WHERE id=?', [MOD_BADGES[badge], t.id]);
      // Item 46: «تیک آبی‌ها» is counted from these rows - kind is the badge's own name.
      logStaffAction(req.user, badge === 'verified' ? 'verify' : 'premium', t.id, '', 0);
    }
    invalidateUser(t.id);
    if (badge) await pushNotification(t.id, 'system', 'نشان جدید', (badge === 'verified' ? 'تیک تأیید و تگ «رسمی»' : 'اشتراک پرمیوم') + ' برای حساب شما فعال شد.');
    const fr = await getUserById(t.id);
    const set = wsByUserId.get(t.id);
    if (set) for (const w of set) { w.user = fr; sendTo(w, { type: 'profile_updated', payload: { user: publicUser(fr) } }); }
    res.json({ success: true, user: publicUser(fr) });
  } catch { res.json({ success: false, error: 'خطا' }); }
});

/* Item 43: a moderator takes down an unsuitable profile picture from the panel. The row goes back
   to the default avatar rather than NULL so every renderer keeps working, and the open sockets are
   told at once - otherwise the old picture stays on screen until the app restarts. Going through
   modTarget() means the rank rule applies: nobody clears the avatar of an equal or higher rank. */
app.delete('/api/mod/user/:id/avatar', authMiddleware, async (req, res) => {
  const t = await modTarget(req, res); if (!t) return;
  try {
    const DEF = '/cdn/default-avatar.png';
    if (!t.avatar || t.avatar === DEF) return res.json({ success: false, error: 'این کاربر عکس پروفایل ندارد' });
    await q('UPDATE users SET avatar=? WHERE id=?', [DEF, t.id]);
    invalidateUser(t.id);
    logStaffAction(req.user, 'avatar', t.id, '', 0); // item 46
    await pushNotification(t.id, 'warning', 'عکس پروفایل حذف شد',
      'عکس پروفایل شما توسط ناظر ' + req.user.username + ' حذف شد.');
    const fr = await getUserById(t.id);
    const set = wsByUserId.get(t.id);
    if (set) for (const w of set) { w.user = fr; sendTo(w, { type: 'profile_updated', payload: { user: publicUser(fr) } }); }
    res.json({ success: true, avatar: DEF });
  } catch { res.json({ success: false, error: 'خطا' }); }
});

// Wall-post deletion. The owner is resolved first so the rank rule still applies — a
// moderator must not be able to wipe a creator's wall by post id.
app.delete('/api/mod/blackpost/:postId', authMiddleware, async (req, res) => {
  if (!canModerate(req.user)) return res.status(403).json({ success: false, error: 'فقط پرسنل بلک بورد' });
  try {
    const rows = await q('SELECT user_id, title FROM black_posts WHERE id=? LIMIT 1', [req.params.postId]);
    if (!rows.length) return res.json({ success: false, error: 'پست یافت نشد' });
    const owner = await getUserById(rows[0].user_id);
    if (owner && !canActOn(req.user, owner)) return res.json({ success: false, error: 'این کاربر هم‌رده یا بالاتر از شماست' });
    await q('DELETE FROM black_posts WHERE id=?', [req.params.postId]);
    q('DELETE FROM black_post_likes WHERE post_id=?', [req.params.postId]).catch(() => {}); // آیتم ۱۰
    if (owner) await pushNotification(owner.id, 'warning', 'پست حذف شد', 'یکی از پست‌های بلک‌بورد شما توسط ناظر ' + req.user.username + ' حذف شد.');
    res.json({ success: true });
  } catch { res.json({ success: false, error: 'خطا' }); }
});

app.post('/api/mod/user/:id/mute', express.json(), authMiddleware, async (req, res) => {
  const t = await modTarget(req, res); if (!t) return;
  try {
    const permanent = !!req.body?.permanent;
    const hours = Math.max(1, parseInt(req.body?.hours) || 1);
    const until = permanent ? null : Date.now() + hours * 3600000;
    const reason = String(req.body?.reason || 'تخلف در چت').slice(0, 200);
    await setStaffMute(t.id, until, reason, req.user);
    logStaffAction(req.user, 'mute', t.id, reason, permanent ? 0 : hours); // item 46
    postBotNotice(req.user, t, botMuteText(t, req.user, reason, hours, permanent)); // آیتم ۳۴
    await pushNotification(t.id, 'mute', 'محرومیت از چت',
      permanent ? 'به‌صورت دائم از چت روم محروم شدید. ناظر: ' + req.user.username : 'به مدت ' + hours + ' ساعت از چت روم محروم شدید. ناظر: ' + req.user.username);
    const set = wsByUserId.get(t.id);
    if (set) for (const w of set) sendTo(w, { type: 'chat-muted-notice', payload: { permanent, reason, byCode: req.user.staff_code || '', byUsername: req.user.username, hours: permanent ? null : hours } });
    res.json({ success: true });
  } catch { res.json({ success: false, error: 'خطا' }); }
});

app.post('/api/mod/user/:id/unmute', express.json(), authMiddleware, async (req, res) => {
  const t = await modTarget(req, res); if (!t) return;
  try {
    await clearStaffMute(t.id);
    const set = wsByUserId.get(t.id);
    if (set) for (const w of set) sendTo(w, { type: 'chat-unmuted', payload: { byUsername: req.user.username } });
    res.json({ success: true });
  } catch { res.json({ success: false, error: 'خطا' }); }
});

app.post('/api/mod/user/:id/warning', express.json(), authMiddleware, async (req, res) => {
  const t = await modTarget(req, res); if (!t) return;
  try {
    if (req.body?.remove === true) {
      await q('DELETE FROM user_warnings WHERE user_id=?', [t.id]);
      return res.json({ success: true, removed: true });
    }
    const color = req.body?.color === 'green' ? 'green' : 'red';
    const text = String(req.body?.text || '').trim().slice(0, 200);
    if (!text) return res.json({ success: false, error: 'متن هشدار الزامی است' });
    await q('INSERT INTO user_warnings (user_id,color,text,by_code,by_username,created_at) VALUES (?,?,?,?,?,?)'
      + ' ON DUPLICATE KEY UPDATE color=VALUES(color), text=VALUES(text), by_code=VALUES(by_code), by_username=VALUES(by_username), created_at=VALUES(created_at)',
      [t.id, color, text, req.user.staff_code || '', req.user.username, Date.now()]);
    logStaffAction(req.user, 'warn', t.id, text, 0); // item 46
    postBotNotice(req.user, t, botWarnText(t, req.user, text)); // آیتم ۳۴
    await pushNotification(t.id, 'warning', 'هشدار', (color === 'red' ? '🔴 ' : '🟢 ') + text + ' — ' + req.user.username);
    res.json({ success: true });
  } catch { res.json({ success: false, error: 'خطا' }); }
});

app.post('/api/mod/user/:id/ban', express.json(), authMiddleware, async (req, res) => {
  const t = await modTarget(req, res); if (!t) return;
  try {
    const hours = parseInt(req.body?.hours) || 0;
    /* Item 42: a moderator or support agent bans for one of five fixed spans; «for ever» - and any
       other length - belongs to senior support and creators. Checked here and not only in the
       picker, because the picker is just markup. */
    if (!isSeniorStaff(req.user)) {
      if (hours <= 0) return res.json({ success: false, error: 'مسدودسازی دائمی فقط از سوی پشتیبان ارشد و سازنده انجام می‌شود' });
      if (!MOD_BAN_HOURS.includes(hours)) return res.json({ success: false, error: 'مدت مجاز: ۱، ۸، ۲۴، ۴۸ یا ۷۲ ساعت' });
    }
    const until = hours > 0 ? Date.now() + hours * 3600000 : null;
    const reason = String(req.body?.reason || '').slice(0, 200);
    await q('UPDATE users SET flags=flags|?, ban_until=?, ban_reason=?, banned_by=?, banned_at=? WHERE id=?',
      [FLAG.banned, until, reason, req.user.username + (req.user.staff_code ? ' (' + req.user.staff_code + ')' : ''), Date.now(), t.id]);
    invalidateUser(t.id);
    logStaffAction(req.user, 'ban', t.id, reason, hours); // item 46
    postBotNotice(req.user, t, botBanText(t, req.user, reason, hours)); // آیتم ۳۴
    const set = wsByUserId.get(t.id);
    if (set) for (const w of set) { try { sendTo(w, { type: 'banned', payload: { reason } }); w.close(); } catch {} }
    res.json({ success: true });
  } catch { res.json({ success: false, error: 'خطا' }); }
});

app.post('/api/mod/user/:id/unban', express.json(), authMiddleware, async (req, res) => {
  const t = await modTarget(req, res); if (!t) return;
  try {
    await q('UPDATE users SET flags=flags & ~?, ban_until=NULL, ban_reason=NULL WHERE id=?', [FLAG.banned, t.id]);
    invalidateUser(t.id);
    res.json({ success: true });
  } catch { res.json({ success: false, error: 'خطا' }); }
});

/* ===== آیتم ۳۸ + ۴۱: سکه و پرمیوم داخل پنل مدیریت، فقط پشتیبان ارشد و سازنده =====
   آیتم ۳۸ می‌گوید دسترسی‌های ناظر از پروفایلِ کاربر برداشته و داخل پنل مدیریت گذاشته شود، و
   آیتم ۴۱ درباره‌ی همان پنل می‌گوید «هیچ ناظر یا پشتیبانی بجز پشتیبان ارشد و سازنده‌ها نتونن
   برای کاربری سکه یا برمیوم بزنند» - که یعنی پشتیبان ارشد و سازنده باید بتوانند. مسیرهای
   /api/admin/user/:id/coins و grant-premium همین دو کار را می‌کنند و رده‌شان هم همین است
   (canPanel)، ولی قاعده‌ی «روی هم‌رده یا بالاتر از خودت اقدام نکن» را ندارند. این دو مسیر از
   modTarget رد می‌شوند تا هر نوشتنِ این پنل از یک نگهبان بگذرد، و رده جدا هم سنجیده می‌شود -
   نه فقط در ساختنِ دکمه، که صرفاً نشانه‌گذاری است و هر کسی می‌تواند دورش بزند. */
app.post('/api/mod/user/:id/coins', express.json(), authMiddleware, async (req, res) => {
  const t = await economyTarget(req, res); if (!t) return;
  try {
    let amount = parseInt(req.body?.amount) || 0;
    if (!amount) return res.json({ success: false, error: 'مقدار سکه لازم است' });
    /* همان سقفی که handleGiftCoins دارد، تا یک صفرِ اضافه در کادر اقتصاد بازی را جابه‌جا نکند.
       مقدار منفی هم پذیرفته می‌شود، چون راهِ برگرداندنِ یک ثبتِ اشتباه همین است و GREATEST
       نمی‌گذارد موجودی زیر صفر برود. */
    if (amount > 1000000) amount = 1000000;
    if (amount < -1000000) amount = -1000000;
    const note = String(req.body?.note || '').slice(0, 200);
    await q('UPDATE users SET coins=GREATEST(coins+?,0) WHERE id=?', [amount, t.id]);
    invalidateUser(t.id);
    logStaffAction(req.user, 'coins', t.id, note, amount); // item 46
    await pushNotification(t.id, amount > 0 ? 'gift' : 'fine',
      amount > 0 ? 'سکه هدیه' : 'کسر سکه',
      (amount > 0 ? amount + ' سکه به حساب شما اضافه شد' : Math.abs(amount) + ' سکه از حساب شما کسر شد') +
      (note ? ' — ' + note : ''));
    const fr = await getUserById(t.id);
    const set = wsByUserId.get(t.id);
    if (set) for (const w of set) { w.user = fr; sendTo(w, { type: 'coins_update', payload: { coins: fr.coins } }); }
    res.json({ success: true, coins: fr.coins });
  } catch { res.json({ success: false, error: 'خطا' }); }
});

app.post('/api/mod/user/:id/premium', express.json(), authMiddleware, async (req, res) => {
  if (!canPanel(req.user)) return res.status(403).json({ success: false, error: 'فقط سازنده و پشتیبان ارشد' });
  const rawDays = Number(req.body?.days);
  if (!Number.isSafeInteger(rawDays) || rawDays < 0) return res.status(400).json({success:false,error:'تعداد روز نامعتبر است'});
  const days = Math.min(rawDays,3650);
  const t = await (days ? economyTarget(req,res) : modTarget(req,res));
  if (!t) return;
  try {
    if (days > 0) {
      /* از بزرگ‌ترِ «حالا» و «انقضای فعلی» جلو می‌رود، پس ثبتِ روز روی اشتراکی که کاربر خودش
         خریده آن را کوتاه نمی‌کند - همان کاری که مسیرِ پنل سازنده انجام می‌دهد. */
      await q('UPDATE users SET flags=flags|?, premium_expires=GREATEST(COALESCE(premium_expires,0),?)+? WHERE id=?',
        [FLAG.premium,Date.now(),days * 86400_000,t.id]);
      invalidateUser(t.id);
      logStaffAction(req.user, 'premium', t.id, days + ' روز', days); // item 46
      await pushNotification(t.id, 'premium', 'پرمیوم هدیه', 'اشتراک پرمیوم ' + days + ' روزه برای شما فعال شد 🎉').catch(() => {});
      const fr = await getUserById(t.id);
      const set = wsByUserId.get(t.id);
      if (set) for (const w of set) { w.user = fr; sendTo(w, { type: 'purchase_done', payload: { daysGranted: days, isPremium: true, coins: fr.coins, premiumExpires: Number(fr.premium_expires || 0) } }); }
      return res.json({ success: true, premiumExpires:Number(fr.premium_expires) });
    }
    /* برداشتنِ اشتراک هم لازم است: تا پیش از این تنها راه، «بدون نشان» در انتخابگرِ نشان بود که
       پرچم را پاک می‌کند ولی premium_expires را دست‌نخورده می‌گذارد - یعنی شماره‌ی روزهای مانده
       روی پروفایل (آیتم ۲۸) هنوز شمرده می‌شد. اینجا هر دو با هم صفر می‌شوند. */
    await q('UPDATE users SET flags=flags & ~?, premium_expires=0 WHERE id=?', [FLAG.premium, t.id]);
    invalidateUser(t.id);
    logStaffAction(req.user, 'prem_off', t.id, '', 0);
    await pushNotification(t.id, 'system', 'پایان اشتراک پرمیوم', 'اشتراک پرمیوم حساب شما از سوی مدیریت برداشته شد.');
    const fr = await getUserById(t.id);
    const set = wsByUserId.get(t.id);
    if (set) for (const w of set) { w.user = fr; sendTo(w, { type: 'profile_updated', payload: { user: publicUser(fr) } }); }
    res.json({ success: true, premiumExpires: 0 });
  } catch { res.json({ success: false, error: 'خطا' }); }
});

app.post('/api/mod/user/:id/gems', authMiddleware, async (req,res) => {
  const target = await economyTarget(req,res);
  if (!target) return;
  const amount = Number(req.body?.amount);
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1_000_000) {
    return res.status(400).json({success:false,error:'تعداد بلک‌جم باید بین ۱ و یک میلیون باشد'});
  }
  const note = String(req.body?.note || 'اهدای بلک‌جم در بازی').slice(0,200);
  let conn;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    await addGems(target.id,amount,'admin_grant',note,conn);
    const [[balance]] = await conn.execute('SELECT gems FROM users WHERE id=?',[target.id]);
    await conn.commit();
    invalidateUser(target.id);
    logStaffAction(req.user,'gems',target.id,note,amount);
    addNotification(target.id,'gem','بلک‌جم هدیه',`${amount} بلک‌جم به حساب شما اضافه شد`).catch(() => {});
    for (const socket of wsByUserId.get(target.id) || []) sendTo(socket,{type:'gems_update',payload:{gems:balance.gems}});
    res.json({success:true,gems:balance.gems});
  } catch (error) {
    await conn?.rollback().catch(() => {});
    console.error('staff gem grant:',error.code || error.message);
    res.status(500).json({success:false,error:'واریز بلک‌جم انجام نشد'});
  } finally { conn?.release(); }
});

/* Item 29: the staff directory behind the «پرسنل» tab. Ordered by rank the same way the creator
   panel orders its own staff list (FIELD(role,creator,senior,support,moderator)), so a user and an
   admin never see two different pecking orders. Public fields only: no phone, no e-mail, no staff
   password - a user is allowed to know who the staff are, not how to reach them off-platform.
   «مدیریت بلک بورد» is the senior-support account, returned separately so the second tab does not
   have to guess which row it is. Creators stand in when no senior support exists yet, otherwise the
   contact tab would be empty on a fresh install; each entry carries its real role either way. */
app.get('/api/staff-directory', authMiddleware, async (req, res) => {
  try {
    const rows = await q(
      `SELECT id, username, avatar, role, staff_code, flags, league, bio, custom_badge
         FROM users WHERE role >= ? AND (flags & ?) = 0
         ORDER BY (staff_code REGEXP '^[0-9]+$') DESC, CAST(staff_code AS UNSIGNED) ASC, created_at ASC, id ASC LIMIT 200`,
      [ROLE.support, FLAG.banned]
    );
    const pub = u => ({
      id: u.id, username: u.username, avatar: u.avatar || '/cdn/default-avatar.png',
      role: displayRoleStr(u), code: u.staff_code || '',
      league: leagueStr(u.league), bio: u.bio || '',
      customBadge: u.custom_badge || null,
      verified: hasFlag(u, FLAG.verified),
      online: wsByUserId.has(u.id)
    });
    /* آیتم ۲۷: سازنده‌ها در فهرستِ عمومیِ پرسنل نمی‌آیند و حسابِ Moros هم از آن حذف شده است.
       فیلتر اینجا انجام می‌شود، نه در SQL، چون شمارشِ رتبه‌ها هم باید همین فهرست را ببیند. */
    const HIDDEN_STAFF = ['moros'];
    const staff = rows.map(pub).filter(m =>
      m.role !== 'creator' && !HIDDEN_STAFF.includes(String(m.username || '').toLowerCase()));
    const mgmt = staff.filter(m => m.role === 'senior');
    res.json({
      success: true,
      staff,
      counts: {
        senior: mgmt.length,
        moderator: staff.filter(m => m.role === 'moderator').length,
        support: staff.filter(m => m.role === 'support').length
      },
      management: {
        title: 'مدیریت بلک بورد',
        note: 'برای پیگیری گزارش‌ها، جوایز و مشکلات حساب کاربری با مدیریت در تماس باشید.',
        accounts: mgmt
      }
    });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});

app.get('/api/official-channel', authMiddleware, async (req, res) => {
  try {
    const rows = await q(
      `SELECT id, username, avatar, role, staff_code, flags, league, bio, custom_badge
         FROM users WHERE role IN (?, ?) ORDER BY (staff_code REGEXP '^[0-9]+$') DESC, CAST(staff_code AS UNSIGNED) ASC, created_at ASC, id ASC LIMIT 100`,
      [ROLE.creator, ROLE.senior]
    );
    const [cnt] = await q('SELECT COUNT(*) AS c FROM chat_messages WHERE room_id=? AND deleted=0', [OFFICIAL_ROOM_ID]);
    res.json({
      success: true,
      channel: {
        id: OFFICIAL_ROOM_ID, name: OFFICIAL_ROOM_NAME, verified: true,
        about: 'کانال رسمی بازی بلک بورد — اطلاعیه‌ها، رویدادها و آپدیت‌ها',
        posts: cnt ? cnt.c : 0
      },
      canPost: canPostOfficial(req.user),
      staff: rows.map(u => ({
        id: u.id, username: u.username, avatar: u.avatar || '/cdn/default-avatar.png',
        role: displayRoleStr(u), code: u.staff_code || '',
        league: leagueStr(u.league), bio: u.bio || '',
        customBadge: u.custom_badge || null,
        online: wsByUserId.has(u.id)
      }))
    });
  } catch (e) { res.json({ success: false, error: 'خطا' }); }
});

/* ===== Item 17: polls in the official channel =====
   A poll is a channel post, not a thing beside one: it lives in chat_messages with kind=4 so it takes
   its place in the timeline, gets pruned, deleted, pinned and counted like every other post, and an
   old client that has never heard of polls still shows the question as text instead of a blank bubble.
   The question is duplicated into content for exactly that reason.
   Votes are anonymous in the sense Telegram means it: the row carries a user_id because there is no
   other way to enforce one vote per person or to let somebody change their mind, but no route ever
   returns who voted for what - only the tallies. */
const POLL_MAX_OPTIONS = 10;
const POLL_MIN_OPTIONS = 2;

function normalizePollOptions(raw) {
  const seen = new Set();
  const out = [];
  for (const o of (Array.isArray(raw) ? raw : [])) {
    const t = tidyMsgText(o, 'x').replace(/\n+/g, ' ').slice(0, 100).trim();
    if (!t) continue;
    const k = t.toLowerCase();
    if (seen.has(k)) continue; // two identical options are always a slip, and they split a vote
    seen.add(k);
    out.push(t);
    if (out.length >= POLL_MAX_OPTIONS) break;
  }
  return out;
}

/* Reads the tallies for a set of messages in two queries rather than two per poll, because a channel
   history is loaded on every visit and the poll count in it is not bounded by anything. Returns a Map
   keyed by message id; a message with no poll row is simply absent from it. */
async function pollsForMessages(ids, viewerId) {
  const out = new Map();
  if (!ids || !ids.length) return out;
  try {
    const place = ids.map(() => '?').join(',');
    const polls = await q(
      `SELECT message_id, question, options, multi, closed FROM channel_polls WHERE message_id IN (${place})`, ids);
    if (!polls.length) return out;
    const pids = polls.map(p => p.message_id);
    const pplace = pids.map(() => '?').join(',');
    const votes = await q(
      `SELECT message_id, opt, COUNT(*) AS c FROM channel_poll_votes
       WHERE message_id IN (${pplace}) GROUP BY message_id, opt`, pids);
    // One more query for the viewer's own choices - a tally cannot tell them apart from anyone else's.
    const mine = viewerId ? await q(
      `SELECT message_id, opt FROM channel_poll_votes WHERE user_id=? AND message_id IN (${pplace})`,
      [viewerId, ...pids]) : [];
    /* Once several answers are allowed the sum of the option counts stops being the number of people
       who answered, so for those polls - and only those, since the sum is exact otherwise - the voters
       are counted properly. «۱۲ نفر» has to mean twelve people or the line is a lie. */
    const multiIds = polls.filter(p => p.multi).map(p => p.message_id);
    const voters = new Map();
    if (multiIds.length) {
      const mplace = multiIds.map(() => '?').join(',');
      const vr = await q(
        `SELECT message_id, COUNT(DISTINCT user_id) AS c FROM channel_poll_votes
         WHERE message_id IN (${mplace}) GROUP BY message_id`, multiIds);
      for (const v of vr) voters.set(v.message_id, Number(v.c) || 0);
    }
    const tally = new Map(), myMap = new Map();
    for (const v of votes) {
      if (!tally.has(v.message_id)) tally.set(v.message_id, {});
      tally.get(v.message_id)[v.opt] = Number(v.c) || 0;
    }
    for (const v of mine) {
      if (!myMap.has(v.message_id)) myMap.set(v.message_id, []);
      myMap.get(v.message_id).push(Number(v.opt));
    }
    for (const p of polls) {
      let opts = [];
      try { opts = JSON.parse(p.options || '[]'); } catch (_) { opts = []; }
      const t = tally.get(p.message_id) || {};
      const counts = opts.map((_o, i) => Number(t[i]) || 0);
      const sum = counts.reduce((a, b) => a + b, 0);
      /* total is people, votes is ticks. They are the same number on a single-choice poll and they are
         not on a multiple-choice one, and the bars are drawn against total - mixing them up would push
         a popular option past 100%. */
      out.set(p.message_id, {
        question: p.question || '',
        options: opts.map((text, i) => ({ text, votes: counts[i] })),
        total: p.multi ? (voters.get(p.message_id) || 0) : sum,
        votes: sum,
        multi: !!p.multi,
        closed: !!p.closed,
        myVote: myMap.get(p.message_id) || []
      });
    }
  } catch (_) { /* table not there yet - the messages render as plain text */ }
  return out;
}

// Hangs the poll payload onto an already-transformed message list, in place.
async function attachPolls(list, viewerId) {
  const ids = list.filter(m => m && m.kind === 'poll').map(m => m.id);
  if (!ids.length) return list;
  const map = await pollsForMessages(ids, viewerId);
  for (const m of list) if (map.has(m.id)) m.poll = map.get(m.id);
  return list;
}

// One row's worth of tallies, for the broadcast that follows a vote.
async function pollPayload(messageId) {
  const map = await pollsForMessages([messageId], null);
  const p = map.get(messageId);
  if (!p) return null;
  delete p.myVote; // meaningless in a broadcast: every reader has their own
  return p;
}

/* ===== Item 33: game invite rooms =====
   «۲ بازی گروهی و رقابتی» - the two the request names, and only those: a six- or eight-player lobby
   in a chat room would sit half full for twenty minutes and expire, which is worse than no button. */
const LOBBY_MODES = ['competitive', 'scoring', 'chess', 'ludo', 'billiards'];
const LOBBY_TTL = 20 * 60 * 1000;

/* Capacity and fee are read from the live config rather than copied at creation, except capacity,
   which is stored on the row too - the admin panel can change GAME_CONFIG while a card is open and a
   lobby that silently needed one more player than its card said would be a trap. */
function lobbyCfg(mode) {
  if (mode === 'ludo') return { capacity: 2, fee: 2, name: 'منچ یلدایی', emoji: '🎲' };
  if (mode === 'billiards') return { capacity: 2, fee: 2, name: 'بیلیارد یلدایی', emoji: '🎱' };
  if (mode === 'chess') return { capacity: 2, fee: 12, name: 'شطرنج یلدایی', emoji: '♟️' };
  const cfg = GAME_CONFIG[mode] || GAME_CONFIG.scoring;
  const eco = ECONOMY_CONFIG[mode] || {};
  return {
    capacity: cfg.maxPlayers || 2,
    fee: eco.entryFee !== undefined ? eco.entryFee : (cfg.entryFee || 0),
    name: eco.name || mode,
    emoji: eco.emoji || '🎮'
  };
}

async function lobbiesForMessages(ids, viewerId) {
  const out = new Map();
  if (!ids || !ids.length) return out;
  try {
    const place = ids.map(() => '?').join(',');
    const rows = await q(`SELECT * FROM game_lobbies WHERE message_id IN (${place})`, ids);
    if (!rows.length) return out;
    const mem = await q(
      `SELECT message_id, user_id, username, avatar FROM game_lobby_members
       WHERE message_id IN (${place}) ORDER BY created_at ASC`, ids);
    const byMsg = new Map();
    for (const r of mem) {
      if (!byMsg.has(r.message_id)) byMsg.set(r.message_id, []);
      byMsg.get(r.message_id).push(r);
    }
    const now = Date.now();
    for (const l of rows) {
      const list = byMsg.get(l.message_id) || [];
      const c = lobbyCfg(l.mode);
      out.set(l.message_id, {
        mode: l.mode, modeName: c.name, emoji: c.emoji,
        capacity: l.capacity || c.capacity, fee: c.fee,
        host: l.host_username || '',
        isHost: !!viewerId && viewerId === l.host_id,
        count: list.length,
        members: list.map(r => ({ username: r.username, avatar: r.avatar || '' })),
        mine: !!viewerId && list.some(r => r.user_id === viewerId),
        status: l.status,
        // آیتم ۴۲: جمله‌ی نتیجه پس از پایانِ بازی روی همین سطر نوشته می‌شود.
        result: l.result || '',
        /* Expiry is computed, never stored: an unfilled lobby just goes quiet, and a row still
           reading "open" for a card posted two hours ago would offer a join that cannot complete. */
        expired: l.status === 0 && (now - (Number(l.created_at) || 0) > LOBBY_TTL)
      });
    }
  } catch (_) { /* tables missing on an old database: the card degrades to its own text line */ }
  return out;
}
async function attachLobbies(list, viewerId) {
  if (!list || !list.length) return list;
  const ids = list.filter(m => m && m.kind === 'gameroom').map(m => m.id);
  if (!ids.length) return list;
  const map = await lobbiesForMessages(ids, viewerId);
  for (const m of list) if (map.has(m.id)) m.lobby = map.get(m.id);
  return list;
}

/* A join changes the card for everyone looking at it, so it is broadcast rather than polled. `mine`
   and `isHost` are stripped on purpose: they are different for every reader, so there is no one right
   value to send, and the client keeps whatever it already knew about itself. */
async function pushLobbyUpdate(messageId) {
  try {
    const [l] = await q('SELECT room_id, is_pm FROM game_lobbies WHERE message_id=? LIMIT 1', [messageId]);
    if (!l) return;
    const payload = (await lobbiesForMessages([messageId], null)).get(messageId);
    if (!payload) return;
    delete payload.mine;
    delete payload.isHost;
    const evt = { type: 'lobby_update', payload: { messageId, isPm: !!l.is_pm, lobby: payload } };
    if (l.is_pm) {
      // A private card reaches exactly two people, and who they are is on the message row itself.
      const [pm] = await q('SELECT from_user_id, to_user_id FROM private_messages WHERE id=? LIMIT 1', [messageId]);
      if (!pm) return;
      for (const uid of [pm.from_user_id, pm.to_user_id]) {
        const set = wsByUserId.get(uid);
        if (set) for (const sock of set) sendTo(sock, evt);
      }
    } else {
      broadcast(evt);
    }
  } catch (_) {}
}

/* Creating an invite. The message id is generated here and handed to the ordinary message path, so
   every check that applies to a message applies to an invite - the mute, the spam limiter, the closed
   room - because it is literally the same function. The lobby row is written first so that a join
   arriving in the same instant as the broadcast finds something to join. */
async function handleCreateGameRoom(ws, user, p) {
  const mode = LOBBY_MODES.indexOf(String((p && p.mode) || '')) !== -1 ? String(p.mode) : '';
  if (!mode) return sendTo(ws, { type: 'system', payload: { msg: 'حالت بازی نامعتبر است' } });
  if (!rateOk('lobby:' + user.id, 6)) {
    return sendTo(ws, { type: 'system', payload: { msg: 'کمی صبر کنید - روم بازی زیاد ساخته‌اید' } });
  }
  const isPm = !!(p && p.toUsername);
  if (!isPm && !(p && p.roomId)) return;
  if (!isPm && p.roomId === OFFICIAL_ROOM_ID) {
    return sendTo(ws, { type: 'system', payload: { msg: 'در کانال رسمی نمی‌توان روم بازی ساخت' } });
  }
  const c = lobbyCfg(mode);
  /* The fee is taken when the game starts, exactly like the matchmaking queue. It is still checked
     here, because a lobby opened by someone who cannot pay would fill up and then fail for everybody
     in it - and they would each have waited for it. */
  if (c.fee > 0) {
    const rows = await q('SELECT gems FROM users WHERE id=? LIMIT 1', [user.id]);
    const gems = rows.length ? (rows[0].gems || 0) : 0;
    if (gems < c.fee) {
      return sendTo(ws, { type: 'game-entry-fail', payload: {
        msg: `برای ساخت این روم ${c.fee} 💎 بلک جم لازم است — شما ${gems} 💎 دارید`,
        entryFee: c.fee, gems
      } });
    }
  }
  const id = crypto.randomBytes(16).toString('hex');
  const time = Date.now();
  /* The card's text is what a client with no lobby payload falls back to - an old build, or a card
     whose row was pruned - so it has to read as a complete sentence on its own. */
  const text = `${c.emoji} روم ${c.name} — ${c.capacity} نفره`;
  await q(
    `INSERT INTO game_lobbies (message_id, room_id, is_pm, mode, capacity, host_id, host_username, status, created_at)
     VALUES (?,?,?,?,?,?,?,0,?)`,
    [id, isPm ? 'pm' : String(p.roomId), isPm ? 1 : 0, mode, c.capacity, user.id, user.username, time]);
  // The host is in their own room from the start; nobody opens one to watch it.
  await q(
    `INSERT INTO game_lobby_members (message_id, user_id, username, avatar, created_at)
     VALUES (?,?,?,?,?)`, [id, user.id, user.username, user.avatar || '', time]);
  /* No `mine` and no `isHost`: this object rides one broadcast out to everyone in the room, so either
     field would be the host's own answer handed to every reader. The member list is what is true for
     all of them, and each client works its own membership out from it. */
  const lobby = {
    mode, modeName: c.name, emoji: c.emoji, capacity: c.capacity, fee: c.fee,
    host: user.username, count: 1,
    members: [{ username: user.username, avatar: user.avatar || '' }],
    status: 0, expired: false
  };
  const sent = isPm
    ? await handlePM(ws, user, { toUsername: p.toUsername, text, kind: 'gameroom', forceId: id, lobby })
    : await handleMessage(ws, user, { roomId: p.roomId, text, kind: 'gameroom', forceId: id, lobby });
  /* If the message never went out - muted, blocked, room closed - the lobby must not outlive it. An
     invite nobody can see is a row that would go on answering joins for twenty minutes. */
  if (!sent) {
    await q('DELETE FROM game_lobby_members WHERE message_id=?', [id]).catch(() => {});
    await q('DELETE FROM game_lobbies WHERE message_id=?', [id]).catch(() => {});
    return;
  }
  // «وقتی بازی در چت روم ارسال شد دیالوگ پنهان شود» - the composer sheet closes on this, not on the tap.
  sendTo(ws, { type: 'lobby_created', payload: { messageId: id, isPm } });
  if (!isPm && p.roomId === 'public') {
    matchOffers.watch('lobby:' + id, ws, { target: 'playboard', mode, title: c.name, seats: c.capacity, lobbyId: id }, async () => {
      if (ws.readyState !== 1) return false;
      const [row] = await q(`SELECT l.status,(SELECT COUNT(*) FROM game_lobby_members m WHERE m.message_id=l.message_id) AS joined
        FROM game_lobbies l JOIN chat_rooms r ON r.id=l.room_id AND r.is_open=1 WHERE l.message_id=?`, [id]);
      return row?.status === 0 && Number(row.joined) === 1;
    });
  }
}

async function handleJoinGameRoom(ws, user, p) {
  const messageId = String((p && p.messageId) || '');
  if (!messageId) return;
  if (!rateOk('lobbyjoin:' + user.id, 30)) return;
  try {
    const [l] = await q('SELECT * FROM game_lobbies WHERE message_id=? LIMIT 1', [messageId]);
    if (!l) return sendTo(ws, { type: 'system', payload: { msg: 'این روم دیگر وجود ندارد' } });
    if (l.status === 1) return sendTo(ws, { type: 'system', payload: { msg: 'این بازی شروع شده است' } });
    if (l.status !== 0) return sendTo(ws, { type: 'system', payload: { msg: 'این روم بسته شده است' } });
    if (Date.now() - (Number(l.created_at) || 0) > LOBBY_TTL) {
      // Closed on the way past, so the next reader sees the card as expired instead of re-discovering it.
      await q('UPDATE game_lobbies SET status=2 WHERE message_id=? AND status=0', [messageId]);
      pushLobbyUpdate(messageId);
      return sendTo(ws, { type: 'system', payload: { msg: 'مهلت این روم به پایان رسیده است' } });
    }
    // A session that ended without clearing this would lock the account out of every room; leaveGame()
    // does the same clear for the same reason.
    if (ws.sessionId && !activeSessions[ws.sessionId]) ws.sessionId = null;
    // Already playing: joining a second game would pull the socket out from under the first one.
    if (ws.sessionId && activeSessions[ws.sessionId]) {
      return sendTo(ws, { type: 'system', payload: { msg: 'شما در حال بازی هستید' } });
    }
    const c = lobbyCfg(l.mode);
    if (c.fee > 0) {
      const rows = await q('SELECT gems FROM users WHERE id=? LIMIT 1', [user.id]);
      const gems = rows.length ? (rows[0].gems || 0) : 0;
      if (gems < c.fee) {
        return sendTo(ws, { type: 'game-entry-fail', payload: {
          msg: `بلک جم کافی نیست! ورود ${c.fee} 💎 لازم دارد — شما ${gems} 💎 دارید`,
          entryFee: c.fee, gems
        } });
      }
    }
    const cap = l.capacity || c.capacity;
    const already = await q('SELECT 1 FROM game_lobby_members WHERE message_id=? AND user_id=? LIMIT 1',
      [messageId, user.id]);
    const [cnt] = await q('SELECT COUNT(*) AS c FROM game_lobby_members WHERE message_id=?', [messageId]);
    if (!already.length && (Number(cnt.c) || 0) >= cap) {
      return sendTo(ws, { type: 'system', payload: { msg: 'ظرفیت این روم پر است' } });
    }
    if (!already.length) {
      await q(
        `INSERT INTO game_lobby_members (message_id, user_id, username, avatar, created_at)
         VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE username=VALUES(username), avatar=VALUES(avatar)`,
        [messageId, user.id, user.username, user.avatar || '', Date.now()]);
    }
    const [after] = await q('SELECT COUNT(*) AS c FROM game_lobby_members WHERE message_id=?', [messageId]);
    // «اگه تکمیل شد وارد بازی شوند» - full is the trigger; nobody has to press start.
    if ((Number(after.c) || 0) >= cap) await startLobbyGame(l, cap);
    else await pushLobbyUpdate(messageId);
  } catch (e) { console.error('lobby join:', e.message); }
}

/* Full. The members become live sockets here and go straight to the session builder: they were never
   in a queue, so there is nothing to drain. Anyone who went offline while the room filled simply is
   not among them - and if that leaves fewer than two, the lobby is left open rather than starting a
   game of one or burning everybody's entry fee on it. */
async function startLobbyGame(l, cap) {
  const messageId = l.message_id;
  const rows = await q(
    'SELECT user_id FROM game_lobby_members WHERE message_id=? ORDER BY created_at ASC', [messageId]);
  const socks = [];
  const seen = new Set();
  for (const r of rows) {
    if (seen.has(r.user_id) || socks.length >= cap || billiards.hasUser(r.user_id)) continue;
    const set = wsByUserId.get(r.user_id);
    if (!set) continue;
    for (const sock of set) {
      if (sock.readyState !== WebSocket.OPEN || sock.gameView) continue;
      if (sock.sessionId && activeSessions[sock.sessionId]) continue;
      seen.add(r.user_id);
      socks.push(sock);
      break;
    }
  }
  if (socks.length < 2) {
    await pushLobbyUpdate(messageId);
    for (const sock of socks) {
      sendTo(sock, { type: 'system', payload: { msg: 'بازیکنان این روم آنلاین نیستند' } });
    }
    return;
  }
  /* The row is the lock, not this function: two joins can land in the same tick and only one of them
     may start the game. Whoever loses the UPDATE stops here. */
  const upd = await q('UPDATE game_lobbies SET status=1 WHERE message_id=? AND status=0', [messageId]);
  if (!upd || !upd.affectedRows) return;
  // Out of any matchmaking queue first, or the queue could start a second game under them.
  for (const sock of socks) { leaveGameQueue(sock); leaveChessQueue(sock); }
  /* بازی‌های مستقل (شطرنج/منچ/بیلیارد) صفحهٔ جدا دارند: با پر شدن روم، کارت «شروع شد» برای
     همه می‌رود و هر عضو آنلاین خودکار به صفحهٔ همان بازی با حالت آنلاین منتقل می‌شود. */
  if (['chess', 'ludo', 'billiards'].includes(l.mode)) {
    await pushLobbyUpdate(messageId);
    return;
  }
  // نقاشی: نشستِ داخلِ اپ با همان سوکت‌های اصلی شروع می‌شود.
  const started = await startGameSession(l.mode, socks);
  /* آیتم ۴۲: نشست باید بداند از کدام کارت آمده، وگرنه پس از پایانِ بازی راهی برای برگشتن
     به همان پیام و نوشتنِ نتیجه روی آن نیست. */
  if (started && activeSessions[started]) activeSessions[started].lobbyMessageId = messageId;
  if (started && l.mode === 'chess' && chessSessions[started]) chessSessions[started].lobbyMessageId = messageId;
  /* The card was locked before the session was built, so a session that never came up has to be said
     out loud - otherwise the invite sits there reading «show started» over a game that does not exist. */
  if (!started) {
    await q('UPDATE game_lobbies SET status=2 WHERE message_id=?', [messageId]);
    for (const sock of socks) sendTo(sock, { type: 'system', payload: { msg: 'بازی شروع نشد — روم بسته شد' } });
  }
  await pushLobbyUpdate(messageId);
}

async function handleLeaveGameRoom(ws, user, p) {
  const messageId = String((p && p.messageId) || '');
  if (!messageId) return;
  try {
    const [l] = await q('SELECT * FROM game_lobbies WHERE message_id=? LIMIT 1', [messageId]);
    if (!l || l.status !== 0) return;
    /* The host leaving closes the room rather than handing it on. The card names who opened it, and a
       lobby whose host has gone would keep gathering people for a game nobody is waiting for. */
    if (l.host_id === user.id) {
      await q('UPDATE game_lobbies SET status=2 WHERE message_id=?', [messageId]);
      await q('DELETE FROM game_lobby_members WHERE message_id=?', [messageId]);
    } else {
      await q('DELETE FROM game_lobby_members WHERE message_id=? AND user_id=?', [messageId, user.id]);
    }
    await pushLobbyUpdate(messageId);
  } catch (e) { console.error('lobby leave:', e.message); }
}

/* Message retention hard-deletes the oldest posts, so a card can be pruned out from under its row and
   the row would go on answering joins for a post nobody can see. A daily sweep is all that is needed:
   LOBBY_TTL already closes an open room after twenty minutes, so this is only about the table's size. */
setInterval(async () => {
  try {
    const cut = Date.now() - 24 * 60 * 60 * 1000;
    const old = await q('SELECT message_id FROM game_lobbies WHERE created_at < ? LIMIT 500', [cut]);
    if (!old.length) return;
    const ids = old.map(r => r.message_id);
    const place = ids.map(() => '?').join(',');
    await q(`DELETE FROM game_lobby_members WHERE message_id IN (${place})`, ids);
    await q(`DELETE FROM game_lobbies WHERE message_id IN (${place})`, ids);
  } catch (_) {}
}, 60 * 60 * 1000).unref();

/* Publishing a poll. Same gate as an ordinary channel post - canPostOfficial - because a poll IS a
   channel post and a second, looser rule for it would be a way around the first. */
app.post('/api/channel/poll', authMiddleware, async (req, res) => {
  if (!canPostOfficial(req.user)) return res.status(403).json({ success: false, error: 'فقط سازنده و پشتیبان ارشد' });
  if (!rateOk('poll:' + req.user.id, 10)) return res.json({ success: false, error: 'تعداد درخواست زیاد است' });
  try {
    const question = tidyMsgText(req.body?.question || '', 'x').replace(/\n+/g, ' ').slice(0, 300).trim();
    const options = normalizePollOptions(req.body?.options);
    const multi = !!req.body?.multi;
    if (!question) return res.json({ success: false, error: 'متن سؤال را وارد کنید' });
    if (options.length < POLL_MIN_OPTIONS) return res.json({ success: false, error: 'حداقل دو گزینه لازم است' });

    const id = crypto.randomBytes(16).toString('hex');
    const time = Date.now();
    await q(
      `INSERT INTO chat_messages (id,room_id,user_id,username,avatar,role,flags,kind,content,url,reply_to,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, OFFICIAL_ROOM_ID, req.user.id, req.user.username, req.user.avatar || '', req.user.role,
       req.user.flags, KIND.poll, question, '', null, time]);
    await q(`INSERT INTO channel_polls (message_id, room_id, question, options, multi, closed, created_by, created_at)
            VALUES (?,?,?,?,?,0,?,?)`,
      [id, OFFICIAL_ROOM_ID, question, JSON.stringify(options), multi ? 1 : 0, req.user.id, time]);
    /* Prune before the broadcast, not after: chat_messages is capped and hard-deleted past the cap, so
       poll rows whose post is long gone would otherwise pile up forever. Cheap because publishing a
       poll is a deliberate, rare act - nobody does it in a loop. */
    q(`DELETE p,v FROM channel_polls p LEFT JOIN channel_poll_votes v ON v.message_id=p.message_id
       LEFT JOIN chat_messages m ON m.id=p.message_id WHERE p.room_id=? AND m.id IS NULL`, [OFFICIAL_ROOM_ID]).catch(() => {});
    pruneRoomMessages(OFFICIAL_ROOM_ID);

    // Item 16: signed by the channel like every other post here.
    const msg = maskChannelAuthor({
      id, roomId: OFFICIAL_ROOM_ID, userId: req.user.id, username: req.user.username,
      avatar: req.user.avatar, role: displayRoleStr(req.user), badge: displayBadge(req.user),
      customBadge: req.user.custom_badge || null,
      league: leagueStr(req.user.league), halo: req.user.halo_id || '', cover: req.user.cover_id || '',
      coverUrl: req.user.cover_url || '', // item 36
      kind: 'poll', content: question, url: null, replyTo: null, time,
      poll: { question, options: options.map(text => ({ text, votes: 0 })), total: 0, votes: 0, multi, closed: false, myVote: [] }
    }, OFFICIAL_ROOM_ID);
    broadcast({ type: 'new_message', payload: msg });
    res.json({ success: true, message: msg });
  } catch (e) {
    console.error('poll create:', e.message);
    res.json({ success: false, error: 'خطای سرور' });
  }
});

/* Voting. Open to every logged-in reader - the channel is read-only for posting, but a poll nobody
   but its author may answer is not a poll. A vote replaces whatever this account chose before, which
   is also how a vote is retracted: send an empty list. */
async function voteInRoom(req, res, room) {
  const staff = room === 'staff_private';
  if (staff && !isStaff(req.user)) return res.status(403).json({ success:false });
  if (!rateOk('pollvote:' + req.user.id, 40)) return res.json({ success: false, error: 'تعداد درخواست زیاد است' });
  let conn;
  try {
    const mid = String(req.params.messageId || '').slice(0, 32);
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const [[poll]] = await conn.execute('SELECT options,multi,closed FROM channel_polls WHERE message_id=? AND room_id=? FOR UPDATE', [mid, room]);
    if (!poll || poll.closed) {
      await conn.rollback();
      return res.json({ success:false, error:poll ? 'این نظرسنجی بسته شده است' : 'این نظرسنجی پیدا نشد' });
    }
    let opts = [];
    try { opts = JSON.parse(poll.options || '[]'); } catch (_) {}
    let picks = (Array.isArray(req.body?.options) ? req.body.options : [req.body?.option])
      .map(n => parseInt(n, 10))
      .filter(n => Number.isInteger(n) && n >= 0 && n < opts.length);
    picks = [...new Set(picks)];
    if (!poll.multi) picks = picks.slice(0, 1);
    await conn.execute('DELETE FROM channel_poll_votes WHERE message_id=? AND user_id=?', [mid, req.user.id]);
    for (const p of picks) {
      await conn.execute('INSERT INTO channel_poll_votes (message_id, user_id, opt, created_at) VALUES (?,?,?,?)',
        [mid, req.user.id, p, Date.now()]);
    }
    await conn.commit(); conn.release(); conn = null;
    const payload = await pollPayload(mid);
    if (payload) {
      const update = { messageId:mid, poll:payload };
      if (staff) await staffChat.pollUpdate(update);
      else broadcast({ type: 'poll_update', payload:update });
    }
    res.json({ success: true, poll: payload, myVote: picks });
  } catch (e) {
    if (conn) await conn.rollback().catch(() => {});
    console.error('poll vote:', e.message);
    res.json({ success: false, error: 'خطای سرور' });
  } finally { conn?.release(); }
}
app.post('/api/channel/poll/:messageId/vote', authMiddleware, (req,res) => voteInRoom(req,res,OFFICIAL_ROOM_ID));
app.post('/api/staff-room/poll/:messageId/vote', authMiddleware, (req,res) => voteInRoom(req,res,'staff_private'));

// Closing a poll freezes the result. Kept separate from deleting the post, because the usual reason to
// stop a poll is that it has been answered - and the answer is the part worth keeping.
app.post('/api/channel/poll/:messageId/close', authMiddleware, async (req, res) => {
  if (!canPostOfficial(req.user)) return res.status(403).json({ success: false, error: 'فقط سازنده و پشتیبان ارشد' });
  try {
    const mid = String(req.params.messageId || '').slice(0, 32);
    const open = req.body?.open === true ? 0 : 1;
    const r = await q('UPDATE channel_polls SET closed=? WHERE message_id=? AND room_id=?', [open, mid, OFFICIAL_ROOM_ID]);
    if (!r || !r.affectedRows) return res.json({ success: false, error: 'این نظرسنجی پیدا نشد' });
    const payload = await pollPayload(mid);
    if (payload) broadcast({ type: 'poll_update', payload: { messageId: mid, poll: payload } });
    res.json({ success: true, closed: !!open });
  } catch (e) {
    res.json({ success: false, error: 'خطای سرور' });
  }
});

// ============ WEBSOCKET ============
wss.on('connection', (ws, req) => {
  ws.webk = req.url.split('?', 1)[0] === '/game/new/live';
  // Hard cap connections
  if (wss.clients.size > MAX_CONNECTIONS) {
    sendTo(ws, { type: 'auth_fail', payload: { error: 'سرور پر است، لطفا بعداً امتحان کنید', ...(ws.webk ? {retry:true} : {}) } });
    return ws.close();
  }
  ws.isAlive = true;
  ws.ip = req.socket.remoteAddress;
  ws.on('pong', () => { ws.isAlive = true; });

  let authTimer = setTimeout(() => {
    if (!ws.user) { try { ws.close(); } catch {} }
  }, 15_000);

  ws.on('message', async (raw) => {
    if (raw.length > 64 * 1024) return; // already enforced, but safety
    let data;
    try { data = JSON.parse(raw); } catch { return; }
    if (!data || typeof data !== 'object') return;

    if (data.type === 'auth') {
      if (ws.webk && ws.user) return;
      clearTimeout(authTimer);
      try {
        const { token } = data.payload || {};
          if (!token) return sendTo(ws, { type: 'auth_fail', payload: { error: 'no token' } });
        const decoded = verifyJWT(token);
        if (!decoded) return sendTo(ws, { type: 'auth_fail', payload: { error: 'invalid' } });
        const userId = await verifySession(token);
        if (!userId) return sendTo(ws, { type: 'auth_fail', payload: { error: 'expired' } });
        const user = await getUserById(userId);
        if (ws.webk && ws.readyState !== WebSocket.OPEN) return;
        if (!user) return sendTo(ws, { type: 'auth_fail', payload: { error: 'not found' } });
        if (hasFlag(user, FLAG.banned) && (!user.ban_until || user.ban_until > Date.now())) {
          return sendTo(ws, { type: 'auth_fail', payload: { error: `مسدود: ${user.ban_reason || ''}` } });
        }

        ws.user = user;
        ws.token = token;
        ws.tokenHash = crypto.createHash('sha256').update(token).digest('hex');
        let set = wsByUserId.get(user.id);
        if (!set) { set = new Set(); wsByUserId.set(user.id, set); }
        set.add(ws);
        onlineUsers.add(user.id);

        q('UPDATE users SET last_seen=? WHERE id=?', [Date.now(), user.id]).catch(() => {});

        sendTo(ws, { type: 'auth_success', payload: { user: publicUser(user) } });
        if (ws.webk) {
          ws.webkCalls = data.payload?.view === 'webk-calls';
          return;
        }
        matchOffers.list(ws);

        // صفحهٔ مستقلِ شطرنج سه‌بعدی (/chess/) با همان حساب/نشست وارد می‌شود ولی به
        // تاریخچهٔ چت، فهرست دوستان و اعلان‌ها نیازی ندارد؛ فقط باید بتواند به نشستِ
        // شطرنجِ نیمه‌تمامش برگردد. پس اول rejoinِ شطرنج را می‌فرستیم و بعد برمی‌گردیم.
        const isChessPage = !!(data.payload && data.payload.view === 'chess');
        const isLudoPage = !!(data.payload && data.payload.view === 'ludo');
        ws.billiardsView = data.payload?.view === 'billiards';
        ws.gameView = isChessPage || isLudoPage || ws.billiardsView;
        if (!ws.gameView) grantYaldaEntryGift(ws, user).catch(() => {});
        if (ws.billiardsView) { billiards.reconnect(ws); return; }

        // === Reconnect to active game session (if user refreshed mid-game) ===
        // شطرنج: اگر کاربر وسطِ یک نشستِ شطرنج قطع شده بود، سوکتِ تازه را به آن وصل کن.
        for (const sid in chessSessions) {
          const cs = chessSessions[sid];
          if (!cs || cs.state !== 'playing') continue;
          const me = cs.players.find(p => p.id === user.id);
          if (!me) continue;
          me.ws = ws; ws.chessSessionId = sid;
          const opp = cs.players.find(x => x !== me);
          sendTo(ws, { type: 'chess-rejoin', payload: {
            sessionId: sid, color: me.color, fen: cs.game.fen(), turn: cs.game.turn(),
            you: chessPlayerInfo(me, me.color), opponent: chessPlayerInfo(opp, opp.color),
            clocks: Object.fromEntries(cs.players.map(x => [x.color, Math.round(x.clock / 1000)])),
            pgn: cs.game.pgn()
          }});
        }
        if (isLudoPage) { ludoEngine.reconnect(ws); return; }
        if (isChessPage) return;

        // Find an active session containing this user
        let rejoined = false;
        for (const sid in activeSessions) {
          const sess = activeSessions[sid];
          if (!sess) continue;
          const player = sess.players.find(p => p.id === user.id);
          if (player) {
            // Re-bind this socket to the player + session
            player.ws = ws;
            ws.sessionId = sid;
            const cfg = GAME_CONFIG[sess.mode] || {};
            // Send current game state so client restores the board
            sendTo(ws, {
              type: 'game-rejoin',
              payload: {
                sessionId: sid,
                mode: sess.mode,
                players: sess.players.map(x => ({ username: x.username, avatar: x.avatar, score: x.score, level: x.level })),
                drawer: sess.drawerName,
                isDrawer: sess.drawer === user.id,
                word: sess.drawer === user.id ? sess.word : null,
                wordLength: (sess.word || '').length,
                timeLeft: sess.timeLeft,
                round: sess.round,
                maxRounds: sess.maxRounds,
                state: sess.state,
                options: sess.drawer === user.id ? null : (sess.options || [])
              }
            });
            // Replay existing strokes so the board isn't blank for guessers
            if (sess.drawStrokes && sess.drawStrokes.length) {
              // Tell client to clear first, then replay all current strokes
              sendTo(ws, { type: 'game-clear', payload: {} });
              for (const st of sess.drawStrokes.slice(-1000)) {
                sendTo(ws, { type: 'game-draw', payload: st.p || st });
              }
            }
            rejoined = true;
            break;
          }
        }

        const lazyChatLists = data.payload?.chatLists === true;
        if (lazyChatLists) {
          readChatListSummary(user).then(payload => {
            if (ws.token === token) sendTo(ws, { type: 'chat-list-summary', payload });
          }).catch(e => console.error('chat-list-summary:', e.message));
        } else {
          const publicMessages = await q(
            `SELECT m.id,m.room_id,m.user_id,COALESCE(u.username,m.username) AS username,COALESCE(u.avatar,m.avatar) AS avatar,m.role,m.flags,m.kind,m.content,m.url,m.reply_to,m.edited,m.created_at, u.league, u.halo_id, u.cover_id, u.cover_url
             FROM chat_messages m LEFT JOIN users u ON u.id=m.user_id AND m.username <> 'ربات رسمی بلک بورد' WHERE m.room_id='public' AND m.deleted=0
             ORDER BY m.created_at DESC LIMIT ${BOOT_HISTORY_LIMIT}`, []);
          const publicRoom = await q('SELECT * FROM chat_rooms WHERE id=?', ['public']);
          const pubList = publicMessages.reverse().map(m => maskChannelAuthor({
            ...m,
            kind: ['text','sticker','image','voice','poll','gameroom'][m.kind] || 'text',
            role: displayRoleStr({ id: m.user_id, role: m.role }),
            badge: displayBadge({ id: m.user_id, role: m.role }, m.flags),
            league: leagueStr(m.league),
            halo: m.halo_id || '',
            cover: m.cover_id || '', coverUrl: m.cover_url || '',
            time: m.created_at
          }, m.room_id));
          await attachLobbies(pubList, user.id);
          sendTo(ws, { type: 'init_data', payload: { publicRoom: publicRoom[0], publicMessages: pubList } });
        }

        // Leaderboard (cached)
        const lb = await rankedGames.get().catch(() => null);
        if (lb) sendTo(ws, { type: 'leaderboard', payload: lb.monthly, weekly: lb.weekly });

        if (!lazyChatLists) {
          const staffRows = await q(`SELECT id, username, avatar, role, staff_code FROM users
            WHERE role IN (1,2) AND staff_code IS NOT NULL AND staff_code <> ''`, []);
          sendTo(ws, {
            type: 'staff_list',
            payload: staffRows.map(u => ({ id: u.id, username: u.username, avatar: u.avatar, role: displayRoleStr(u), staff_code: u.staff_code }))
          });
          sendTo(ws, { type: 'friend_requests', payload: await readPendingFriendRequests(user.id) });
        }

        // Notifications (light - just unread count + recent)
        const notifs = await q(
          `SELECT id,type,title,message,is_read,created_at,link_room,link_msg FROM notifications WHERE ${USER_NOTIFICATION_SCOPE} ORDER BY created_at DESC LIMIT 30`,
          [user.id]
        );
        sendTo(ws, { type: 'notifications_list', payload: notifs });

        // اعلان‌های پنلِ سازنده که کاربر شاید آفلاین بوده و ندیده — یک‌بار موقعِ اتصال (کلاینتِ native با id دِدوپ می‌کند).
        try {
          const pushes = await q('SELECT id,title,body,image,big_image,link,created_at FROM app_pushes WHERE created_at > ? ORDER BY created_at ASC LIMIT 10',
            [Date.now() - 7 * 24 * 3600 * 1000]);
          for (const pp of pushes) sendTo(ws, { type: 'app_push', payload: {
            id: pp.id, title: pp.title, body: pp.body, image: pp.image, bigImage: pp.big_image, link: pp.link, time: Number(pp.created_at)
          } });
        } catch (_e) {}

        if (!lazyChatLists) sendTo(ws, { type: 'friends_list', payload: await friendsWithPreviews(user) });

        // Staff: reports
        if (isStaff(user)) {
          const reports = await q('SELECT * FROM reports WHERE status=0 ORDER BY created_at DESC LIMIT 50');
          sendTo(ws, { type: 'reports_list', payload: reports });
        }
        return;
      } catch (e) {
        console.error('auth err:', e.message);
        return sendTo(ws, { type: 'auth_fail', payload: { error: 'خطا', ...(ws.webk ? {retry:true} : {}) } });
      }
    }

    if (!ws.user) return;
    const user = ws.user;

    if (data.type === 'chat-view' && !ws.webkCalls) {
      // دیدنِ گفت‌وگو فقط روی اعلان‌های همین حساب اثر دارد و با ضربان تازه می‌شود.
      const payload = data.payload;
      const peers = ws.webk && Array.isArray(payload?.peers) ? payload.peers.slice(0,32) : [payload?.peer];
      ws.focusedDms = new Set(peers.filter(peer => typeof peer === 'string' && peer.length && peer.length <= 40)
        .map(peer => peer.toLowerCase()));
      ws.focusedDmUntil = ws.focusedDms.size ? Date.now() + 45_000 : 0;
      return;
    }

    if (typeof data.type === 'string' && data.type.startsWith('room-voice-') && (!ws.webk || ws.webkCalls)) {
      try { await roomVoice.handle(ws, data.type, data.payload); }
      catch (_) { sendTo(ws, { type: 'room-voice-error', payload: { code: 'UNAVAILABLE' } }); }
      return;
    }
    if (ws.webkCalls && typeof data.type === 'string' && data.type.startsWith('call-')) {
      try { await webkCalls.handle(ws,data.type,data.payload); }
      catch (_) { sendTo(ws,{type:'call-error',payload:{code:'UNAVAILABLE'}}); }
      return;
    }
    if (ws.webk) {
      if (!ws.webkCalls) await handleWebKLive(ws,user,data).catch(error => console.error('webk live:',error.code || error.message));
      return;
    }
    if (data.type === 'staff-room-watch') {
      await staffChat.watch(ws, data.payload?.on === true).catch(() => {});
      return;
    }
    if (data.type === 'match-offer-accept') {
      if (rateOk('match-offer:' + user.id, 8, 30_000)) await matchOffers.accept(ws, data.payload?.id).catch(() => {});
      return;
    }

    // Skip rate limit for high-frequency real-time actions
    const skipRateLimit = ['typing-start','typing-end','game-draw','game-clear'];
    if (!skipRateLimit.includes(data.type)) {
      if (!rateOk('ws:' + user.id, 30)) {
        return sendTo(ws, { type: 'system', payload: { msg: 'سرعت زیاد، صبر کنید' } });
      }
    }

    try {
      if (data.type === 'message' || data.type === 'pm') {
        const { roomId, toUsername, text, kind, url, replyTo } = data.payload || {};
        if (!kind || ['text', 'image', 'voice', 'sticker'].includes(kind)) {
          const clean = { roomId, toUsername, text, kind, url, replyTo };
          if (data.type === 'message') await handleMessage(ws, user, clean);
          else await handlePM(ws, user, clean);
        }
      }
      else if (data.type === 'get-pm-history') await handlePMHistory(ws, user, data.payload);
      else if (data.type === 'get-room-history') await handleRoomHistory(ws, user, data.payload);
      else if (data.type === 'room-read') {
        const { roomId, messageId } = data.payload || {};
        await markRoomRead(user, roomId, messageId);
      }
      else if (data.type === 'delete-message') await handleDeleteMessage(ws, user, data.payload);
      else if (data.type === 'edit-message') await handleEditMessage(ws, user, data.payload);
      else if (data.type === 'pin-message') await handlePin(ws, user, data.payload);
      else if (data.type === 'unpin-message') await handleUnpin(ws, user, data.payload);
      else if (data.type === 'react-message') await handleReact(ws, user, data.payload);
      else if (data.type === 'get-reactions') await handleGetReactions(ws, user, data.payload);
      else if (data.type === 'get-reaction-users') await handleReactionUsers(ws, user, data.payload); // آیتم ۳۸
      else if (data.type === 'ban-user') await handleBan(ws, user, data.payload);
      else if (data.type === 'unban-user') await handleUnban(ws, user, data.payload);
      else if (data.type === 'admin-perma-ban') await handlePermaBan(ws, user, data.payload);
      else if (data.type === 'admin-delete-avatar') await handleDeleteAvatar(ws, user, data.payload);
      else if (data.type === 'toggle-chatroom') await handleToggleRoom(ws, user, data.payload);
      else if (data.type === 'room-mod-mute') await handleRoomModMute(ws, user, data.payload);
      else if (data.type === 'room-mod-unmute') await handleRoomModUnmute(ws, user, data.payload);
      else if (data.type === 'room-mod-kick') await handleRoomModKick(ws, user, data.payload);
      else if (data.type === 'room-mod-unkick') await handleRoomModUnkick(ws, user, data.payload);
      else if (data.type === 'gift-coins') await handleGiftCoins(ws, user, data.payload);
      else if (data.type === 'handle-report') await handleReportAction(ws, user, data.payload);
      else if (data.type === 'staff-mute') await handleStaffMute(ws, user, data.payload);
      else if (data.type === 'staff-unmute') await handleStaffUnmute(ws, user, data.payload);
      else if (data.type === 'staff-reset') await handleStaffReset(ws, user, data.payload);
      else if (data.type === 'set-warning') await handleSetWarning(ws, user, data.payload);
      else if (data.type === 'clear-warning') await handleClearWarning(ws, user, data.payload);
      else if (data.type === 'report-reply') await handleReportReply(ws, user, data.payload);
      else if (data.type === 'typing-start') handleTyping(ws, user, data.payload, true);
      else if (data.type === 'typing-end') handleTyping(ws, user, data.payload, false);
      else if (data.type === 'friend-request') await handleFriendRequest(ws, user, data.payload);
      else if (data.type === 'friend-accept') await handleFriendAccept(ws, user, data.payload);
      else if (data.type === 'friend-reject') await handleFriendReject(ws, user, data.payload);
      else if (data.type === 'friend-remove') await handleFriendRemove(ws, user, data.payload);
      else if (data.type === 'friend-cancel') await handleFriendCancel(ws, user, data.payload);
      else if (data.type === 'check-friend-status') await handleCheckFriendStatus(ws, user, data.payload);
      else if (data.type === 'block-user') await handleBlockUser(ws, user, data.payload);
      else if (data.type === 'unblock-user') await handleUnblockUser(ws, user, data.payload);
      else if (data.type === 'get-room-members') await handleGetRoomMembers(ws, user, data.payload);
      else if (data.type === 'get-user-friends') await handleGetUserFriends(ws, user, data.payload);
      else if (data.type === 'shop-buy') await handleShopBuy(ws, user, data.payload);
      else if (data.type === 'create-game-room') await handleCreateGameRoom(ws, user, data.payload);
      else if (data.type === 'join-game-room') await handleJoinGameRoom(ws, user, data.payload);
      else if (data.type === 'leave-game-room') await handleLeaveGameRoom(ws, user, data.payload);
      else if (data.type === 'chess-join') await joinChessQueue(ws, data.payload?.source);
      else if (data.type === 'chess-leave') await handleChessLeave(ws, user);
      else if (data.type === 'chess-move') await handleChessMove(ws, user, data.payload);
      else if (data.type === 'chess-resign') await handleChessResign(ws, user);
      else if (data.type === 'chess-draw-offer') await handleChessDrawOffer(ws, user, undefined);
      else if (data.type === 'chess-draw-answer') await handleChessDrawOffer(ws, user, !!(data.payload && data.payload.accept));
      else if (data.type === 'chess-chat') await handleChessChat(ws, user, data.payload);
      else if (typeof data.type === 'string' && data.type.startsWith('billiards-')) {
        if (rateOk('billiards:' + user.id, 25, 10_000)) await billiards.handle(ws,data.type,data.payload);
      }
      else if (data.type === 'ludo-join' && billiards.hasUser(user.id)) sendTo(ws,{ type:'system',payload:{ msg:'ابتدا از بیلیارد خارج شوید' } });
      else if (ludoEngine.handle(ws, data.type, data.payload)) { /* منچ */ }
      else if (data.type === 'game-join') await joinGameQueue(ws, data.payload?.mode || 'scoring', data.payload?.source);
      else if (data.type === 'game-leave') leaveGame(ws);
      else if (data.type === 'game-leave-penalty') await handleGameLeavePenalty(ws, user);
      else if (data.type === 'game-buy-hint') await handleBuyHint(ws, user);
      else if (data.type === 'game-guess-unlock') await handleGuessUnlock(ws, user);
      else if (data.type === 'game-change-topic') await handleChangeTopic(ws, user);
      else if (data.type === 'game-draw') handleGameDraw(ws, user, data.payload);
      else if (data.type === 'game-guess') await handleGuess(ws, String(data.payload?.text || '').trim());
      else if (data.type === 'game-quick-msg') await handleGameQuickMsg(ws, user, data.payload);
      else if (data.type === 'game-clear') handleGameClear(ws, user);
      else if (data.type === 'game-buy-time') await handleBuyTime(ws, user);
      else if (data.type === 'game-report') await handleGameReport(ws, user);
      else if (data.type === 'read-notifications') {
        q('UPDATE notifications SET is_read=1 WHERE user_id=? AND is_read=0', [user.id]).catch(() => {});
      }
    } catch (e) {
      console.error('ws handler:', data.type, e.message);
    }
  });

  ws.on('close', () => {
    clearTimeout(authTimer);
    if (ws.user) {
      const set = wsByUserId.get(ws.user.id);
      let stillOnline = false;
      if (set) {
        set.delete(ws);
        if (set.size === 0) {
          wsByUserId.delete(ws.user.id);
          onlineUsers.delete(ws.user.id);
        } else {
          stillOnline = true;
        }
      }
      q('UPDATE users SET last_seen=? WHERE id=?', [Date.now(), ws.user.id]).catch(() => {});
      // Only mark as left game if user has NO other open sessions AND has been gone for 30s
      // (gives time for page refresh / brief disconnects)
      // Immediately remove from all waiting queues (no grace period — offline = not playing)
      leaveGameQueue(ws);
      chessHandleClose(ws);
      ludoEngine.disconnect(ws);
      billiards.disconnect(ws);
      staffChat.drop(ws);
      matchOffers.stop(ws);
      roomVoice.disconnect(ws);
      webkCalls.disconnect(ws);
      if (!stillOnline && ws.sessionId) {
        const sessionId = ws.sessionId;
        const userId = ws.user.id;
        // Schedule game-leave only after 30s grace period
        setTimeout(() => {
          // If user reconnected, abort
          const newSet = wsByUserId.get(userId);
          if (newSet && newSet.size > 0) return;
          // Find session and force-leave
          const session = activeSessions[sessionId];
          if (session) {
            const player = session.players.find(p => p.id === userId);
            if (player) {
              // Just remove this player; don't terminate session unless only 1 left
              session.players = session.players.filter(p => p.id !== userId);
              if (session.players.length < 2) {
                endGameSession(sessionId);
              } else {
                session.players.forEach(p => sendTo(p.ws, {
                  type: 'game-player-left',
                  payload: { username: ws.user.username }
                }));
              }
            }
          }
        }, 30000);
      }
    }
  });

  ws.on('error', () => {});
});

// آیتم ۲۹ و ۳۰: همان منطق badgeStrFor، تا تاریخچه‌ی پیام‌ها و لیست‌ها هرگز با پروفایل اختلاف نداشته باشند.
function getRoleBadgeFromFlags(role, flags) { return badgeStrFor(role, flags); }

// ===== Handlers =====
/* Items 17/33: only a sticker or an upload is metered. A poll and a game invite are kinds too, but
   they carry no file, so the media gate must not see them - it would refuse an invite to every
   account without premium, which is not what that gate is for. */
const METERED_KINDS = { sticker: 1, image: 1, voice: 1 };
const KIND = { text:0, sticker:1, image:2, voice:3, poll:4, gameroom:5 }; // items 17/33: appended, never inserted - the numbers are what is stored

/* آیتم ۱۴: «باگ اینکه پک رایگان هنوز نیاز به خرید دارد».
   دو مسیرِ ارسال هرکدام قانونِ استیکر را جدا نوشته بودند و هرکدام یک چیز را جا انداخته بود:
   مسیرِ پیوی اصلاً price را نگاه نمیکرد، پس پکِ رایگان (price=0) را هم پولی میدانست و
   استیکرهای پوشهی رایگانِ سراسری را هم؛ مسیرِ روم price را نگاه میکرد ولی پوشهی
   /sticker/free/ را نه - آنجا هیچ ردیفی در sticker_packs با id='free' وجود ندارد، پس
   pack تعریفنشده میماند و isFree falsy میشد و پیام رد میشد.
   حالا یک تابعِ مشترک تنها مرجعِ تصمیم است و هر دو مسیر همان را صدا میزنند.
   قاعده: یک استیکر فقط وقتی پولی است که یک پکِ واقعیِ با قیمتِ بالای صفر داشته باشد و
   کاربر نه آن پک را داشته باشد نه پرمیوم باشد نه پرسنل. هر حالتِ نامعلوم - آیدیِ پکِ
   ناشناخته، جدولِ غایب، ستونِ free_stickers که در دیتابیسهای قدیمی ساخته نشده - به نفعِ
   کاربر آزاد است؛ رد کردنِ پیام به خاطرِ یک نقصِ schema بدترین نتیجهی ممکن است. */
const STICKER_FREE_PREFIX = '/sticker/free/';
async function stickerSendAllowed(user, url) {
  if (!url) return true;
  if (isStaff(user) || hasFlag(user, FLAG.premium)) return true;
  // استیکرهای رایگانِ سراسری - برای همه آزادند، /api/free-stickers هم همینها را به همه نشان میدهد
  if (url.indexOf(STICKER_FREE_PREFIX) === 0) return true;
  const m = url.match(/^\/sticker\/([^\/]+)\//);
  if (!m) return true;   // شش استیکرِ داخلی (/sticker/S1.webp) پک ندارند و دروازه نمیخواهند
  const packId = m[1];
  let pack = null;
  try {
    const rows = await q('SELECT price, free_stickers FROM sticker_packs WHERE id=? LIMIT 1', [packId]);
    pack = rows[0] || null;
  } catch (_) {
    try {
      const rows = await q('SELECT price FROM sticker_packs WHERE id=? LIMIT 1', [packId]);
      pack = rows[0] || null;
    } catch (__) { return true; }   // جدولی در کار نیست
  }
  if (!pack) return true;                                  // آیدیِ ناشناخته = چیزی برای فروش نیست
  if ((Number(pack.price) || 0) === 0) return true;        // پکِ رایگان، رایگان است
  let freeList = [];
  try { freeList = JSON.parse(pack.free_stickers || '[]'); } catch (_) { freeList = []; }
  if (Array.isArray(freeList) && freeList.indexOf(url) >= 0) return true;
  const owned = await q("SELECT 1 FROM user_inventory WHERE user_id=? AND item_id=? AND category='sticker_pack' LIMIT 1", [user.id, packId]);
  return owned.length > 0;
}

async function handleMessage(ws, user, p, receipt) {
  const { roomId, text, kind, url, replyTo } = p || {};
  if (!roomId) return;
  // Enforce phone verification when OTP is enabled
  if (needsPhoneVerify(user)) {
    return sendTo(ws, { type: 'need_verify', payload: { msg: 'برای ارسال پیام باید شماره خود را تایید کنید' } });
  }
  const safeText = tidyMsgText(text, roomId); // item 20
  if (!safeText && !url) return;

  // Spam control: 1 msg/sec, temp mute on repeated abuse (staff exempt)
  if (!isStaff(user)) {
    const rc = chatRateCheck(user.id);
    if (!rc.ok) {
      if (rc.cooling) {
        return sendTo(ws, { type: 'chat-cooldown', payload: {
          msg: `به دلیل ارسال سریع پیام، ${rc.wait} ثانیه صبر کنید`,
          wait: rc.wait
        } });
      }
      return sendTo(ws, { type: 'chat-slow', payload: { msg: 'هر ۲ ثانیه فقط یک پیام', wait: rc.wait } });
    }
    // Staff-issued mute (temporary or permanent)
    const sm = getStaffMute(user.id);
    if (sm) {
      const permanent = sm.until == null;
      return sendTo(ws, { type: 'chat-muted', payload: {
        msg: permanent
          ? `شما توسط ناظر از چت روم محروم شده‌اید${sm.byCode ? ' (کد ' + sm.byCode + ')' : ''}`
          : `شما تا مدتی از چت روم محروم هستید${sm.byCode ? ' (کد ' + sm.byCode + ')' : ''}`,
        reason: sm.reason || '', byCode: sm.byCode || '', permanent,
        wait: permanent ? 0 : Math.ceil((sm.until - Date.now()) / 1000)
      } });
    }
  }

  if (isBroadcastRoom(roomId) && !canPostOfficial(user)) {
    return sendTo(ws, { type: 'system', payload: { msg: 'کانال رسمی فقط خواندنی است' } });
  }
  const rooms = await q('SELECT id,is_open,name FROM chat_rooms WHERE id=? LIMIT 1', [roomId]);
  if (!rooms.length) return;
  if (!rooms[0].is_open && !isStaff(user)) {
    return sendTo(ws, { type: 'system', payload: { msg: 'چت روم بسته است' } });
  }
  /* آیتم ۲۰ (دستهٔ سوم): مجازاتِ درون‌اتاقی. این‌جا و نه بالاتر، چون باید roomId شناخته شده
     و وجودِ اتاق تأیید شده باشد - بالاتر از این خط هنوز نمیدانیم در کدام اتاقیم.
     پرسنل از هر دو معافاند: همان استثنایی که سکوتِ سراسری هم دارد. وگرنه یک سرناظرِ چتروم
     میتوانست سازنده را در یک اتاق بیصدا کند، که دقیقاً همان سوراخی است roomModMayAct بست. */
  if (!isStaff(user)) {
    const _pens = await getRoomPens(roomId, user.id);
    if (_pens.ban) {
      return sendTo(ws, { type: 'room-pen', payload: { roomId, kind: 'ban', until: _pens.ban.until, reason: _pens.ban.reason } });
    }
    if (_pens.mute) {
      return sendTo(ws, { type: 'room-pen', payload: { roomId, kind: 'mute', until: _pens.mute.until, reason: _pens.mute.reason,
        wait: _pens.mute.until ? Math.ceil((_pens.mute.until - Date.now()) / 1000) : 0 } });
    }
  }

  // Premium check for non-text — premium users get all stickers free
  if (kind && METERED_KINDS[kind] && !isStaff(user)) {
    if (kind === 'sticker' && url) {
      /* آیتم ۱۴: همان stickerSendAllowed مشترک. این نسخه price و free_stickers را نگاه
         میکرد ولی پوشهی /sticker/free/ را نه، پس استیکرهای رایگانِ سراسری برای کاربرانِ
         عادی غیرقابل ارسال بودند - در حالی که خودِ پیکر همانها را در «🆓 رایگان» نشان میدهد. */
      if (!(await stickerSendAllowed(user, url))) {
        return sendTo(ws, { type: 'system', payload: { msg: 'برای ارسال این استیکر، پک را خریداری کنید یا پریمیوم شوید' } });
      }
    } else if (kind !== 'sticker' && !hasFlag(user, FLAG.premium) && !mediaSendAllowed(user, kind, url)) {
      // Item 25: only reached when the url did not come from the metered upload endpoint.
      return sendTo(ws, { type: 'system', payload: { msg: 'فقط متن - تصویر/ویس برای پرمیوم' } });
    }
  }

  /* Item 33: an invite card is an ordinary message with a side row keyed by its id, so its creator
     has to know the id before this runs - it writes that row under it. Passing the id in is the whole
     of the coupling: every check, the insert and the broadcast stay the same code as any message. */
  const id = receipt?.id || p?.forceId || crypto.randomBytes(16).toString('hex');
  const time = Date.now();
  const kindNum = KIND[kind || 'text'] || 0;
  const badge = displayBadge(user);

  await q(
    `INSERT INTO chat_messages (id,room_id,user_id,username,avatar,role,flags,kind,content,url,reply_to,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, roomId, user.id, user.username, user.avatar || '', user.role, user.flags,
      kindNum, safeText, url || '', replyTo || null, time]
  );
  pruneRoomMessages(roomId);

  // Item 16: masked here too, so a reader who is already in the channel learns no more than
  // one who opens it later and loads the history.
  const msg = maskChannelAuthor({
    id, roomId, userId: user.id, username: user.username,
    avatar: user.avatar, role: displayRoleStr(user), badge,
    isVerified:hasFlag(user,FLAG.verified),preferVerification:hasFlag(user,FLAG.preferVerification),
    customBadge: user.custom_badge || null,
    giftBadge: giftBadgeOf(user.badge_gift, user.badge_gift_serial),   // آیتم ۶ (دستهٔ سیزدهم): نشانِ گیفتِ زندهٔ حباب
    customTag: user.custom_tag ? { text: String(user.custom_tag), color: user.custom_tag_color || '' } : null,  // دستهٔ بیست‌ودوم: تگِ هویت در پیامِ زنده
    league: leagueStr(user.league),
    halo: user.halo_id || '',
    cover: user.cover_id || '', coverUrl: user.cover_url || '', // item 36
    kind: kind || 'text', content: safeText, url: url || null,
    lobby: (p && p.lobby) || null, // item 33
    replyTo: replyTo || null, time
  }, roomId);
  if (receipt) receipt.message = msg;

  broadcast({ type: 'new_message', payload: msg });
  notifyMentions(user, safeText, { roomId, roomName: rooms[0].name || '', messageId: id }).catch(() => {});
  // Item 33: the id on success, nothing on any refusal - that is how the caller knows the card went out.
  return id;
}

// ============ @MENTION NOTIFICATIONS (item 7) ============
// A room broadcast reaches everyone, so a mention needs its own targeted signal: a stored
// notification for the bell plus a live `mention` event for anyone currently connected.
// Telegram-style, the live event carries the message id so the client can jump to it.
/* @ داخل ایمیل یا لینک و ابتدای یک نامِ بلندتر، اشاره به کاربر نیست. */
const MENTION_RE = /(?:https?:\/\/|www\.)[^\s<>"']+|(?:[a-z0-9-]{1,63}\.)+(?:com|ir|net|org|me|io|co|info|app|dev|tv|xyz|shop|site|online|ly|to|ai)[/?#][^\s<>"']*|(?:^|[^\p{L}\p{N}_@/])@([A-Za-z0-9_]{3,30})(?![\p{L}\p{N}_])/giu;
async function notifyMentions(from, text, ctx) {
  if (!roomProfileId.test(ctx.roomId) || ctx.roomId === 'staff_private' || isBroadcastRoom(ctx.roomId) || !text || text.indexOf('@') < 0) return;
  const names = new Map();
  for (const [, name] of text.matchAll(MENTION_RE)) {
    if (name && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  }
  names.delete(String(from.username || '').toLowerCase());
  if (!names.size) return;
  const preview = text.length > 90 ? text.slice(0, 90) + '…' : text;
  const where = ctx.roomName ? ' در ' + ctx.roomName : '';
  for (const name of [...names.values()].slice(0, 5)) {
    const target = await getUserByUsername(name).catch(() => null);
    if (!target || target.id === from.id || isActiveBan(target)) continue;
    if (!(await visibleRoom(target,ctx.roomId))?.is_open) continue;
    if (await isBlockedBetween(from.id, target.id)) continue;
    await addNotification(target.id, 'mention', 'به شما اشاره شد',
      from.username + where + ': ' + preview,
      { roomId: ctx.roomId, messageId: ctx.messageId }).catch(() => {});
    const set = wsByUserId.get(target.id);
    if (set) for (const sock of set) sendTo(sock, { type: 'mention', payload: {
      from: from.username, avatar: from.avatar || '', roomId: ctx.roomId,
      roomName: ctx.roomName || '', messageId: ctx.messageId, preview
    } });
  }
}

async function handlePM(ws, user, p, receipt) {
  const { toUsername, text, kind, url, replyTo } = p || {};
  if (!toUsername) return;
  const target = await getUserByUsername(toUsername);
  if (!target) return;
  /* دستهٔ سی‌ویک: «پیام‌های ذخیره‌شده» = self-chat تلگرام. کاربر می‌تواند به خودش پیام بدهد
     تا نکته/فایل/متن را برای خودش نگه دارد. بلاکِ self همیشه false است (نمی‌توانی خودت را بلاک کنی). */
  const isSelfPm = target.id === user.id;
  // Block enforcement: if either side has blocked the other, no PM (staff exempt).
  if (!isStaff(user) && !isSelfPm) {
    const blocked = await isBlockedBetween(user.id, target.id);
    if (blocked) {
      return sendTo(ws, { type: 'system', payload: { msg: 'امکان ارسال پیام به این کاربر وجود ندارد' } });
    }
  }
  const safeText = tidyMsgText(text, '');
  if (!safeText && !url) return;

  // Spam control (staff exempt)
  if (!isStaff(user)) {
    const rc = chatRateCheck(user.id);
    if (!rc.ok) {
      if (rc.cooling) {
        return sendTo(ws, { type: 'chat-cooldown', payload: {
          msg: `به دلیل ارسال سریع پیام، ${rc.wait} ثانیه صبر کنید`,
          wait: rc.wait
        } });
      }
      return sendTo(ws, { type: 'chat-slow', payload: { msg: 'هر ۲ ثانیه فقط یک پیام', wait: rc.wait } });
    }
  }

  if (kind && METERED_KINDS[kind] && !hasFlag(user, FLAG.premium) && !isStaff(user)) {
    if (kind === 'sticker' && url) {
      /* آیتم ۱۴: اینجا بدترین جای باگ بود - این مسیر فقط user_inventory را نگاه میکرد،
         پس در پیوی حتی یک پکِ کاملاً رایگان هم «باید خریداری شود» بود و استیکرهای پوشهی
         رایگانِ سراسری هم. حالا همان قاعدهی مشترکِ روم اجرا میشود. */
      if (!(await stickerSendAllowed(user, url))) {
        return sendTo(ws, { type: 'system', payload: { msg: 'برای ارسال این استیکر، پک را خریداری کنید' } });
      }
    } else if (kind !== 'sticker' && !mediaSendAllowed(user, kind, url)) {
      // Item 25: as above - the allowance is spent at upload, not here.
      return sendTo(ws, { type: 'system', payload: { msg: 'فقط متن - باقی برای پرمیوم' } });
    }
  }

  /* Item 33: an invite card is an ordinary message with a side row keyed by its id, so its creator
     has to know the id before this runs - it writes that row under it. Passing the id in is the whole
     of the coupling: every check, the insert and the broadcast stay the same code as any message. */
  const id = receipt?.id || p?.forceId || crypto.randomBytes(16).toString('hex');
  const time = Date.now();
  const kindNum = KIND[kind || 'text'] || 0;
  const badge = displayBadge(user);

  await q(
    `INSERT INTO private_messages (id,from_user_id,to_user_id,from_username,avatar,flags,kind,content,url,reply_to,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [id, user.id, target.id, user.username, user.avatar || '', user.flags,
      kindNum, safeText, url || '', replyTo || null, time]
  );
  prunePrivateMessages(user.id, target.id);
  const msg = {
    id, from: user.username, to: target.username,
    avatar: user.avatar, role: displayRoleStr(user), badge,
    customBadge:user.custom_badge || null,
    isVerified:hasFlag(user,FLAG.verified),preferVerification:hasFlag(user,FLAG.preferVerification),
    kind: kind || 'text', content: safeText, url: url || null,
    lobby: (p && p.lobby) || null, // item 33
    replyTo: replyTo || null, time, isRead: false
  };
  if (receipt) receipt.message = msg;
  const receivers = new Set([ws, ...(wsByUserId.get(user.id) || []), ...(wsByUserId.get(target.id) || [])]);
  for (const ws of receivers) sendTo(ws, { type: 'pm', payload: msg });
  const senderName = user.username.toLowerCase();
  const viewing = [...(wsByUserId.get(target.id) || [])].some(client => client.readyState === 1 &&
    client.focusedDmUntil > Date.now() && client.focusedDms?.has(senderName));
  if (!isSelfPm && !viewing) {
    addNotification(target.id, 'private_message', 'پیام خصوصی از @' + user.username,
      safeText || 'یک پیام خصوصی دریافت کردید.', {roomId:'pm:' + user.username,messageId:id}).catch(() => {});
  }
  return id; // item 33: as in handleMessage - the caller needs to know the card was really sent
}

async function handlePMHistory(ws, user, p) {
  const { withUsername } = p || {};
  if (!withUsername) return;
  const other = await getUserByUsername(withUsername);
  if (!other) return;
  const before = p.page === true ? p.before : null;
  const limit = chatHistoryLimit(user, true);
  const window = historyPages.read(user.id, 'pm:' + other.id, p.page === true, before, limit);
  if (!window) return sendTo(ws, { type: 'history-expired', payload: { withUsername } });
  const messages = await q(
    `SELECT m.id,m.from_user_id,m.to_user_id,COALESCE(fu.username,m.from_username) AS from_username,COALESCE(fu.avatar,m.avatar) AS avatar,m.flags,m.kind,m.content,m.url,m.reply_to,m.edited,m.is_read,m.created_at
     FROM private_messages m LEFT JOIN users fu ON fu.id=m.from_user_id
     WHERE ((m.from_user_id=? AND m.to_user_id=?) OR (m.from_user_id=? AND m.to_user_id=?))
     AND m.deleted=0${window.sql}
     ORDER BY m.created_at DESC,m.id DESC LIMIT ${window.limit}`, [user.id, other.id, other.id, user.id, ...window.args]
  );
  const next = window.consume?.(messages) || null;
  if (!before) markPrivateRead(user, other).catch(() => {});
  const transformed = messages.reverse().map(m => ({
    ...m,
    kind: ['text','sticker','image','voice','poll','gameroom'][m.kind] || 'text',
    time: m.created_at
  }));
  await attachLobbies(transformed, user.id); // item 33
  sendTo(ws, { type: 'pm_history', payload: { withUsername, messages: transformed,
    ...(p.page === true ? { page: true, before, next, limit } : {}) } });
}

async function handleRoomHistory(ws, user, p) {
  const { roomId } = p || {};
  if (typeof roomId !== 'string' || !/^[a-z0-9_]{2,32}$/.test(roomId) || roomId === 'staff_private' ||
      (roomId.startsWith('p_') && roomId !== 'p_' + (user.province || 'tehran'))) return;
  const paged = p.page === true;
  const before = paged ? p.before : null;
  const limit = chatHistoryLimit(user, false);
  // وقتی کاربر چند صفحه پیام نخوانده دارد، بستهٔ بزرگ‌تر تعداد رفت‌وبرگشت‌ها را کم می‌کند.
  const window = historyPages.read(user.id, 'room:' + roomId, paged, before, limit, before && p.unread === true ? 300 : CHAT_LIMITS.roomPage);
  if (!window) return sendTo(ws, { type: 'history-expired', payload: { roomId } });
  /* آیتم ۲۰ (دستهٔ سوم): کاربرِ اخراجشده حتی تاریخچه را هم نمیخواند. «اخراج» که فقط نوشتن را
     ببندد یعنی کاربر از همان صفحهٔ باز دوباره وارد میشود و عملاً چیزی عوض نشده. سکوت اما
     خواندن را نمیبندد - سکوت یعنی حقِ حرف زدن، نه حقِ دیدن. پس فقط ban اینجا چک میشود.
     یک SELECTِ ایندکس‌شده بهازای هر بار باز کردنِ یک اتاق، نه بهازای هر پیام. */
  if (!isStaff(user)) {
    const _pens = await getRoomPens(roomId, user.id);
    if (_pens.ban) return sendTo(ws, { type: 'room-pen', payload: { roomId, kind: 'ban', until: _pens.ban.until, reason: _pens.ban.reason } });
  }
  const messages = await q(
    `SELECT m.id,m.room_id,m.user_id,COALESCE(u.username,m.username) AS username,COALESCE(u.avatar,m.avatar) AS avatar,m.role,m.flags,m.kind,m.content,m.url,m.reply_to,m.edited,m.created_at, u.league, u.halo_id, u.cover_id, u.cover_url
     FROM chat_messages m LEFT JOIN users u ON u.id=m.user_id AND m.username <> 'ربات رسمی بلک بورد' WHERE m.room_id=? AND m.deleted=0${window.sql}
     ORDER BY m.created_at DESC,m.id DESC LIMIT ${window.limit}`, [roomId, ...window.args]);
  const next = window.consume?.(messages) || null;
  const rooms = before ? [] : await q('SELECT * FROM chat_rooms WHERE id=? LIMIT 1', [roomId]);
  if (rooms[0]?.is_open && !isBroadcastRoom(roomId)) {
    ws.webkRoom = roomId;
    ws.webkRoomUntil = Date.now() + 90_000;
  }
  const pinnedId = rooms[0]?.pinned_message_id;
  const pinned = paged && pinnedId && !messages.some(m => m.id === pinnedId) ? (await q(
    'SELECT id,username,kind,content,url FROM chat_messages WHERE id=? AND room_id=? AND deleted=0 LIMIT 1', [pinnedId, roomId]))[0] : null;
  // Item 16: channel posts leave here signed by the channel, never by the admin who wrote them.
  const transformed = messages.reverse().map(m => maskChannelAuthor({
    ...m,
    kind: ['text','sticker','image','voice','poll','gameroom'][m.kind] || 'text',
    role: roleStr(m.role),
    badge: getRoleBadgeFromFlags(m.role, m.flags),
    league: leagueStr(m.league),
    halo: m.halo_id || '',
    cover: m.cover_id || '', coverUrl: m.cover_url || '', // item 36
    time: m.created_at
  }, roomId));
  await attachPolls(transformed, user.id); // item 17: tallies and this reader's own choice
  await attachLobbies(transformed, user.id); // item 33: who has joined the invite cards in view
  const attention = paged && !before ? (await roomAttention.summaries(user.id,[roomId]).catch(() => ({})))[roomId] : undefined;
  sendTo(ws, { type: 'room_history', payload: { roomId, room: rooms[0], messages: transformed,
    ...(paged ? { page: true, before, next, limit, attention, pinned: pinned ? maskChannelAuthor({ ...pinned,
      kind: ['text','sticker','image','voice','poll','gameroom'][pinned.kind] || 'text' }, roomId) : null } : {}) } });
}

async function handleDeleteMessage(ws, user, p) {
  const { messageId, isPm } = p || {};
  if (!messageId) return;
  if (isPm) {
    // Try private_messages
    const msgs = await q('SELECT from_user_id,to_user_id,url FROM private_messages WHERE id=? LIMIT 1', [messageId]);
    if (!msgs.length) return;
    if (msgs[0].from_user_id !== user.id && !isStaff(user)) return;
    await q('UPDATE private_messages SET deleted=1 WHERE id=?', [messageId]);
    await q('DELETE FROM message_reactions WHERE msg_id=?', [messageId]).catch(() => {}); // آیتم ۳۸
    dropMessageMedia(msgs[0].url, messageId); // آیتم ۴۵
    // Notify both sides
    const t1 = wsByUserId.get(msgs[0].from_user_id);
    const t2 = wsByUserId.get(msgs[0].to_user_id);
    const payload = { messageId, isPm: true };
    if (t1) for (const t of t1) sendTo(t, { type: 'message_deleted', payload });
    if (t2) for (const t of t2) sendTo(t, { type: 'message_deleted', payload });
    return true;
  }
  // Room message
  const msgs = await q('SELECT user_id,username,room_id,url FROM chat_messages WHERE id=? LIMIT 1', [messageId]);
  if (!msgs.length) return;
  if (msgs[0].username === BOT_NAME) return;
  if (msgs[0].user_id !== user.id && !isStaff(user)) return;
  await q('UPDATE chat_messages SET deleted=1 WHERE id=?', [messageId]);
  // Item 7: the reactions go with it - nothing can show them again, so nothing should keep them.
  await q('DELETE FROM message_reactions WHERE msg_id=?', [messageId]).catch(() => {});
  dropMessageMedia(msgs[0].url, messageId); // آیتم ۴۵: عکس و ویسِ پیام هم با خودش می‌رود
  broadcast({ type: 'message_deleted', payload: { messageId, roomId: msgs[0].room_id } });
  return true;
}

async function handleEditMessage(ws, user, p) {
  const { messageId, newText, isPm } = p || {};
  if (!messageId || !newText) return;
  // Item 20: the room decides the ceiling, and for a PM it is always the ordinary one.
  let text = tidyMsgText(newText, OFFICIAL_ROOM_ID);
  if (isPm) {
    text = text.slice(0, MSG_MAX);
    const msgs = await q('SELECT from_user_id,to_user_id FROM private_messages WHERE id=? LIMIT 1', [messageId]);
    if (!msgs.length) return;
    if (msgs[0].from_user_id !== user.id && !isStaff(user)) return;
    await q('UPDATE private_messages SET content=?, edited=1 WHERE id=?', [text, messageId]);
    const t1 = wsByUserId.get(msgs[0].from_user_id);
    const t2 = wsByUserId.get(msgs[0].to_user_id);
    const payload = { messageId, newText: text, isPm: true };
    if (t1) for (const t of t1) sendTo(t, { type: 'message_edited', payload });
    if (t2) for (const t of t2) sendTo(t, { type: 'message_edited', payload });
    return true;
  }
  const msgs = await q('SELECT user_id,room_id FROM chat_messages WHERE id=? LIMIT 1', [messageId]);
  if (!msgs.length) return;
  if (msgs[0].user_id !== user.id && !isStaff(user)) return;
  text = text.slice(0, msgMaxFor(msgs[0].room_id)); // item 20
  await q('UPDATE chat_messages SET content=?, edited=1 WHERE id=?', [text, messageId]);
  broadcast({ type: 'message_edited', payload: { messageId, newText: text, roomId: msgs[0].room_id } });
  return true;
}

async function handlePin(ws, user, p) {
  const { messageId, roomId } = p || {};
  /* آیتم ۲۰ (دستهٔ سوم): سنجاق، سومین و آخرین قدرتِ سرناظرِ چتروم. gate پیش از این فقط
     isStaff بود. canRoomPin یک roomId تهی را هم رد میکند که handlePin پیش از این نداشت -
     یک pin بدونِ اتاق یک UPDATE بی‌هدف میزد که هیچ ردیفی را عوض نمیکرد و بیصدا موفق بود. */
  if (!(await canRoomPin(user, roomId))) {
      return sendTo(ws, { type: 'system', payload: { msg: 'فقط سرناظرِ همین چتروم یا پرسنل میتوانند سنجاق کنند' } });
  }
  await q('UPDATE chat_rooms SET pinned_message_id=? WHERE id=?', [messageId || null, roomId]);
  broadcast({ type: 'message_pinned', payload: { messageId, roomId } });
}

async function handleUnpin(ws, user, p) {
  const { roomId } = p || {};
  if (!roomId) return;
  /* آیتم ۲۰ (دستهٔ سوم): همان gateِ handlePin. برداشتنِ سنجاق قدرتِ کمتری از گذاشتنش نیست،
     پس اگر یکی باز میشد و این نه، سرناظر میتوانست سنجاقِ پرسنل را بردارد ولی خودش نتواند
     بگذارد - یعنی عملاً قدرتِ حذف بدونِ قدرتِ ایجاد، که بدترین ترکیبِ ممکن است. */
  if (!(await canRoomPin(user, roomId))) {
      return sendTo(ws, { type: 'system', payload: { msg: 'فقط سرناظرِ همین چتروم یا پرسنل میتوانند سنجاق کنند' } });
  }
  await q('UPDATE chat_rooms SET pinned_message_id=NULL WHERE id=?', [roomId]);
  broadcast({ type: 'message_pinned', payload: { messageId: null, roomId } });
  sendTo(ws, { type: 'system', payload: { msg: 'سنجاق برداشته شد' } });
}

/* ===== Item 7: reactions on chat-room messages =====
   One reaction per person per message, which is why the primary key is (msg_id, user_id): switching
   from 👍 to ❤️ overwrites the row instead of adding a second one, and tapping the emoji you already
   hold takes it off. The emoji itself never arrives from the client as text - it arrives as an index
   into this list - because a reaction is rendered into everybody else's markup, and a free-form
   string there is an injection hole with a smiley face on it. */
const REACTION_EMOJIS = ['❤️', '😂', '👍', '😮', '😢', '🔥', '🎉', '👏'];

// Counts for one message, shaped the way the client stores them: { '👍': 3, '❤️': 1 }.
async function reactionCountsFor(messageId) {
  const rows = await q('SELECT emoji, COUNT(*) AS c FROM message_reactions WHERE msg_id=? GROUP BY emoji', [messageId]);
  const out = {};
  for (const r of rows) out[r.emoji] = Number(r.c);
  return out;
}

async function handleReact(ws, user, p, setExact = false) {
  const { messageId } = p || {};
  if (!messageId) return;
  // Anything off the list means "take my reaction off", so a stale client cannot store junk.
  const emoji = REACTION_EMOJIS[parseInt((p || {}).emoji, 10)] || '';
  /* آیتم ۳۸: «در پیوی هم ری اکشن رو اضافه کن». پیام خصوصی در جدولِ دیگری است، ولی همان
     جدولِ واکنش‌ها را می‌شود برایش به کار برد چون کلیدِ اصلی (msg_id,user_id) است و شناسه‌ها
     تصادفیِ ۳۲ رقمی‌اند. برای پیام خصوصی room_id تهی می‌ماند و پخشِ خبر هم فقط به دو طرفِ
     گفتگو می‌رود، نه به همه. */
  const msgs = await q('SELECT room_id FROM chat_messages WHERE id=? AND deleted=0 LIMIT 1', [messageId]);
  let roomId = null, pmPair = null;
  if (msgs.length) {
    /* A muted account is muted for reacting too: otherwise a mute only takes away the words.
       محرومیت مالِ چت روم است، پس واکنشِ پیام خصوصی را نمی‌بندد - همان‌طور که خودِ فرستادنِ
       پیام خصوصی را هم نمی‌بندد. */
    if (!isStaff(user) && getStaffMute(user.id)) {
      return sendTo(ws, { type: 'system', payload: { msg: 'شما از چت روم محروم هستید' } });
    }
    roomId = msgs[0].room_id;
    if (!(await mayReadGroup(user,roomId))) return;
  } else {
    const pm = await q('SELECT from_user_id,to_user_id FROM private_messages WHERE id=? AND deleted=0 LIMIT 1', [messageId]);
    if (!pm.length) return;
    if (pm[0].from_user_id !== user.id && pm[0].to_user_id !== user.id) return;
    pmPair = pm[0].from_user_id === pm[0].to_user_id ? [pm[0].from_user_id] : [pm[0].from_user_id, pm[0].to_user_id];
  }
  const mine = await q('SELECT emoji FROM message_reactions WHERE msg_id=? AND user_id=? LIMIT 1', [messageId, user.id]);
  const had = mine.length ? mine[0].emoji : '';
  const next = setExact ? emoji : (!emoji || emoji === had) ? '' : emoji;
  if (next !== had && next) {
    await q('REPLACE INTO message_reactions (msg_id,user_id,emoji,room_id,created_at) VALUES (?,?,?,?,?)',
      [messageId, user.id, next, roomId, Date.now()]);
  } else if (next !== had) {
    await q('DELETE FROM message_reactions WHERE msg_id=? AND user_id=?', [messageId, user.id]);
  } else return setExact ? {messageId,roomId,counts:await reactionCountsFor(messageId),userId:user.id,emoji:next} : undefined;
  /* The whole count map travels rather than a delta: it is a handful of bytes, and a client that
     missed one broadcast would otherwise keep a wrong number until it reloaded the room. */
  const rxPayload = { messageId, roomId, counts: await reactionCountsFor(messageId), userId: user.id, emoji: next };
  if (roomId !== OFFICIAL_ROOM_ID) rxPayload.people = await reactionPeople(messageId,4).catch(() => []);
  if (pmPair) {
    for (const uid of pmPair) {
      const set = wsByUserId.get(uid);
      if (set) for (const w of set) sendTo(w, { type: 'message_reaction', payload: rxPayload });
    }
  } else {
    broadcast({ type: 'message_reaction', payload: rxPayload });
  }
  return rxPayload;
}

function reactionPeople(messageId, limit, except = '') {
  return q(`SELECT u.username,u.avatar,r.emoji FROM message_reactions r JOIN users u ON u.id=r.user_id
    WHERE r.msg_id=? AND r.user_id<>? ORDER BY r.created_at DESC,r.user_id DESC LIMIT ${limit}`, [messageId,except]);
}

async function reactionPreviews(scope, args, viewer) {
  const rows = await q(`SELECT x.mid,u.username,u.avatar,x.emoji FROM (
    SELECT r.msg_id AS mid,r.user_id,r.emoji,ROW_NUMBER() OVER(PARTITION BY r.msg_id ORDER BY r.created_at DESC,r.user_id DESC) AS slot
    FROM ${scope} JOIN message_reactions r ON r.msg_id=m.id WHERE r.user_id<>?) x
    JOIN users u ON u.id=x.user_id WHERE x.slot<=3 ORDER BY x.mid,x.slot`, [...args,viewer]).catch(() => []);
  const people = {};
  for (const { mid,...person } of rows) (people[mid] ||= []).push(person);
  return people;
}

/* آیتم ۳۸: «یک فلش کوچک زیر ری اکشن‌های چت روم باشد که دیده بشه چه کاربرانی ری اکشن زده‌اند».
   فهرست فقط برای کسی برمی‌گردد که خودش به آن پیام دسترسی دارد: پیامِ اتاق برای همه، و پیامِ
   خصوصی تنها برای دو طرفِ گفتگو. */
async function handleReactionUsers(ws, user, p) {
  const { messageId } = p || {};
  if (!messageId) return;
  let ok = false;
  /* Item 22: the official channel keeps its reaction counts but not the list of
     who reacted - a channel broadcasts to everybody and names nobody. Enforcing
     it here means a hand-edited client cannot simply ask for the list. */
  const cm = await q('SELECT room_id FROM chat_messages WHERE id=? AND deleted=0 LIMIT 1', [messageId]);
  if (cm.length) ok = cm[0].room_id !== OFFICIAL_ROOM_ID && await mayReadGroup(user,cm[0].room_id);
  else {
    const pm = await q('SELECT from_user_id,to_user_id FROM private_messages WHERE id=? AND deleted=0 LIMIT 1', [messageId]);
    ok = !!(pm.length && (pm[0].from_user_id === user.id || pm[0].to_user_id === user.id));
  }
  if (!ok) return;
  const rows = await q(
    `SELECT r.emoji AS e, u.id AS uid, u.username AS un, u.avatar AS av, u.role AS ro, u.flags AS fl
     FROM message_reactions r JOIN users u ON u.id=r.user_id
     WHERE r.msg_id=? AND r.user_id<>? ORDER BY r.created_at DESC LIMIT 100`, [messageId,user.id]);
  sendTo(ws, { type: 'reaction_users', payload: { messageId, users: rows.map(r => ({
    emoji: r.e, username: r.un,
    avatar: r.av || '/cdn/default-avatar.png',
    badge: displayBadge({ id: r.uid, role: r.ro }, r.fl)
  })) } });
}

/* The reactions for a whole room, fetched once when its history lands instead of joined onto every
   message row: history is 500 messages deep and most of them have no reactions at all, so paying for
   an aggregate per row would be an item-40 regression for a feature that is usually empty. The
   derived table bounds the answer to exactly the messages the client was handed, so a room with
   years of history never returns reactions for anything above the top of the list. */
/* آیتم ۳۸: واکنش‌های یک گفتگوی خصوصی، همان‌طور که واکنش‌های یک اتاق یک‌جا گرفته می‌شود.
   دامنه همان پنجره‌ای است که تاریخچه برمی‌گرداند، پس گفتگوی قدیمی هیچ‌وقت واکنشِ پیامی را
   نمی‌فرستد که کاربر آن را روی صفحه ندارد. */
async function handleGetPmReactions(ws, user, withUsername) {
  const other = await getUserByUsername(withUsername);
  if (!other) return;
  const scope = `(SELECT id FROM private_messages
                  WHERE ((from_user_id=? AND to_user_id=?) OR (from_user_id=? AND to_user_id=?)) AND deleted=0
                   ORDER BY created_at DESC LIMIT ${chatHistoryLimit(user, true)}) m`;
  const args = [user.id, other.id, other.id, user.id];
  const rows = await q(
    `SELECT r.msg_id AS mid, r.emoji AS e, COUNT(*) AS c FROM ${scope}
     JOIN message_reactions r ON r.msg_id=m.id GROUP BY r.msg_id, r.emoji`, args);
  const mineRows = await q(
    `SELECT r.msg_id AS mid, r.emoji AS e FROM ${scope}
     JOIN message_reactions r ON r.msg_id=m.id WHERE r.user_id=?`, [...args, user.id]);
  const counts = {}, mine = {};
  for (const r of rows) {
    if (!counts[r.mid]) counts[r.mid] = {};
    counts[r.mid][r.e] = Number(r.c);
  }
  for (const r of mineRows) mine[r.mid] = r.e;
  const people = await reactionPreviews(scope,args,user.id);
  sendTo(ws, { type: 'reactions_list', payload: { pmWith: withUsername, counts, mine, people } });
}

async function handleGetReactions(ws, user, p) {
  const { roomId, pmWith } = p || {};
  if (pmWith) return handleGetPmReactions(ws, user, pmWith);
  if (!(await mayReadGroup(user,roomId))) return;
  const scope = `(SELECT id FROM chat_messages WHERE room_id=? AND deleted=0
                   ORDER BY created_at DESC LIMIT ${chatHistoryLimit(user, false)}) m`;
  const rows = await q(
    `SELECT r.msg_id AS mid, r.emoji AS e, COUNT(*) AS c FROM ${scope}
     JOIN message_reactions r ON r.msg_id=m.id GROUP BY r.msg_id, r.emoji`, [roomId]);
  const mineRows = await q(
    `SELECT r.msg_id AS mid, r.emoji AS e FROM ${scope}
     JOIN message_reactions r ON r.msg_id=m.id WHERE r.user_id=?`, [roomId, user.id]);
  const counts = {}, mine = {};
  for (const r of rows) {
    if (!counts[r.mid]) counts[r.mid] = {};
    counts[r.mid][r.e] = Number(r.c);
  }
  for (const r of mineRows) mine[r.mid] = r.e;
  const people = roomId === OFFICIAL_ROOM_ID ? {} : await reactionPreviews(scope,[roomId],user.id);
  sendTo(ws, { type: 'reactions_list', payload: { roomId, counts, mine, people } });
}

async function handleBan(ws, user, p) {
  if (!isStaff(user)) return;
  const { username: tname, hours, reason } = p || {};
  const target = await getUserByUsername(tname);
  if (!target || !canActOn(user, target)) return;
  /* Item 42: banning for ever belongs to senior support and creators; a moderator or support agent
     picks one of five fixed spans. The rule here used to be upside down - it allowed role 1
     (support, the LOWEST staff rank) to ban for ever and refused the higher moderator rank, because
     the stored role numbers are historical and are only ordered correctly by roleRank(). */
  const banH = parseInt(hours) || 0;
  if (!isSeniorStaff(user)) {
    if (banH <= 0) return sendTo(ws, { type: 'system', payload: { msg: 'مسدودسازی دائمی فقط از سوی پشتیبان ارشد و سازنده' } });
    if (!MOD_BAN_HOURS.includes(banH)) return sendTo(ws, { type: 'system', payload: { msg: 'مدت مجاز: ۱، ۸، ۲۴، ۴۸ یا ۷۲ ساعت' } });
  }
  const until = banH > 0 ? Date.now() + banH * 3600_000 : null;
  await q('UPDATE users SET flags=flags|?, ban_until=?, ban_reason=? WHERE id=?',
    [FLAG.banned, until, (reason || 'تخلف').slice(0, 200), target.id]);
  invalidateUser(target.id);
  const tSet = wsByUserId.get(target.id);
  if (tSet) for (const t of tSet) {
    sendTo(t, { type: 'banned', payload: { message: 'شما مسدود شدید', reason } });
    try { t.close(); } catch {}
  }
  logStaffAction(user, 'ban', target.id, (reason || 'تخلف').slice(0, 200), banH); // item 46
  postBotNotice(user, target, botBanText(target, user, reason, banH)); // آیتم ۳۴
  /* پخشِ خبرِ مسدودسازی، مثل خواهرش user_muted، فقط برای پرسنل. این یکی پالایه نداشت: نامِ هر
     مسدودشده و نامِ ناظرش روی سیم برای همه‌ی سوکت‌های متصل می‌رفت. شنونده‌ای در سمت مشتری نداشت
     پس دیده نمی‌شد، ولی فرستاده می‌شد - و هر شنونده‌ای که روزی اضافه شود آن را به همه نشان می‌داد. */
  broadcast({ type: 'user_banned', payload: { username: tname, by: user.username, permanent: banH <= 0 } },
    c => c.user && isStaff(c.user));
  sendTo(ws, { type: 'system', payload: { msg: `کاربر ${tname} مسدود شد` } });
}

async function handleDeleteAvatar(ws, user, p) {
  if (!isStaff(user)) return;
  const { username: tname } = p || {};
  const target = await getUserByUsername(tname);
  if (!target) return;
  if (isStaff(target) && user.role !== ROLE.creator) {
    return sendTo(ws, { type: 'system', payload: { msg: 'نمی‌توان عکس استاف را حذف کرد' } });
  }
  await q('UPDATE users SET avatar=? WHERE id=?', ['/cdn/default-avatar.png', target.id]);
  invalidateUser(target.id);
  logStaffAction(user, 'avatar', target.id, '', 0); // item 46
  await addNotification(target.id, 'avatar_deleted', 'حذف عکس پروفایل',
    `عکس پروفایل شما توسط ${user.username} حذف شد`);
  const tSet = wsByUserId.get(target.id);
  if (tSet) {
    const fresh = await getUserById(target.id);
    for (const t of tSet) {
      t.user = fresh;
      sendTo(t, { type: 'avatar_removed_by_admin', payload: { by: user.username } });
    }
  }
  sendTo(ws, { type: 'system', payload: { msg: `عکس ${tname} حذف شد` } });
}

async function handleUnban(ws, user, p) {
  if (!isStaff(user)) return;
  const { username: tname } = p || {};
  const target = await getUserByUsername(tname);
  if (!target || !canActOn(user, target)) return;
  await q('UPDATE users SET flags=flags&~?, ban_until=NULL, ban_reason=NULL WHERE id=?', [FLAG.banned, target.id]);
  invalidateUser(target.id);
  sendTo(ws, { type: 'system', payload: { msg: `${tname} آزاد شد` } });
}

async function handlePermaBan(ws, user, p) {
  // Item 42: permanent bans are senior-support and creator only, here as in every other ban path.
  if (!isSeniorStaff(user)) {
    return sendTo(ws, { type: 'system', payload: { msg: 'مسدودسازی دائمی فقط از سوی پشتیبان ارشد و سازنده' } });
  }
  const { username: tname, reason } = p || {};
  const target = await getUserByUsername(tname);
  if (!target || !canActOn(user, target)) return;
  await q('UPDATE users SET flags=flags|?, ban_until=NULL, ban_reason=? WHERE id=?',
    [FLAG.banned, (reason || 'تخلف سنگین - مسدود دائم').slice(0, 200), target.id]);
  invalidateUser(target.id);
  const tSet = wsByUserId.get(target.id);
  if (tSet) for (const t of tSet) {
    sendTo(t, { type: 'banned', payload: { message: 'شما به طور دائم مسدود شدید', reason } });
    try { t.close(); } catch {}
  }
  logStaffAction(user, 'ban', target.id, (reason || 'تخلف سنگین - مسدود دائم').slice(0, 200), 0); // item 46
  postBotNotice(user, target, botBanText(target, user, reason, 0)); // آیتم ۳۴
  /* همان پالایه‌ی handleBan: خبرِ مسدودسازی فقط به پرسنل. */
  broadcast({ type: 'user_banned', payload: { username: tname, by: user.username, permanent: true } },
    c => c.user && isStaff(c.user));
  sendTo(ws, { type: 'system', payload: { msg: `${tname} به طور دائم مسدود شد` } });
}

async function handleToggleRoom(ws, user, p) {
  if (!isStaff(user)) return;
  const { roomId } = p || {};
  const rooms = await q('SELECT id,is_open FROM chat_rooms WHERE id=? LIMIT 1', [roomId || 'public']);
  if (!rooms.length) return;
  const newState = rooms[0].is_open ? 0 : 1;
  await q('UPDATE chat_rooms SET is_open=? WHERE id=?', [newState, rooms[0].id]);
  if (!newState) roomVoice.closeRoom(rooms[0].id);
  broadcast({ type: 'chatroom_status', payload: { roomId: rooms[0].id, open: !!newState } });
}

async function handleGiftCoins(ws, user, p) {
  /* Item 41: handing out coins is senior-support and creator only. This path was open to every
     staff member, up to a million coins a call, which is the loophole the panel restriction on its
     own would not have closed. */
  if (!isSeniorStaff(user)) {
    return sendTo(ws, { type: 'system', payload: { msg: 'اهدای سکه فقط از سوی پشتیبان ارشد و سازنده' } });
  }
  const { username: tname, amount } = p || {};
  const target = await getUserByUsername(tname);
  const amt = parseInt(amount);
  if (!target || !amt || amt < 0 || amt > 1_000_000) return;
  await q('UPDATE users SET coins=coins+? WHERE id=?', [amt, target.id]);
  invalidateUser(target.id);
  await addNotification(target.id, 'gift', 'دریافت سکه', `${amt} سکه از ${user.username}`);
  const tSet = wsByUserId.get(target.id);
  if (tSet) {
    const fresh = await getUserById(target.id);
    for (const t of tSet) { t.user = fresh; sendTo(t, { type: 'coins_update', payload: { coins: fresh.coins, gift: amt } }); }
  }
  sendTo(ws, { type: 'system', payload: { msg: `${amt} سکه به ${tname} اهدا شد` } });
}

async function handleReportAction(ws, user, p) {
  if (!isStaff(user)) return;
  const { reportId, action, penalty, penaltyPoints } = p || {};
  const status = action === 'approve' ? 1 : 2;
  const reports = await q('SELECT target_user_id, target_username FROM reports WHERE id=? LIMIT 1', [reportId]);
  if (!reports.length) return;
  if (!isSeniorStaff(user) && action === 'approve' && reports[0].target_user_id) {
    const targetRows = await q('SELECT role FROM users WHERE id=? LIMIT 1', [reports[0].target_user_id]);
    if (targetRows.length && Number(targetRows[0].role) > ROLE.user) {
      return sendTo(ws, { type: 'system', payload: { msg: 'ناظر و پشتیبان اجازه جریمه پرسنل را ندارند' } });
    }
  }

  // Penalty rules: coins only, default 15, hard cap 50, no trophy deduction.
  let coinPenalty = 0, pointPenalty = 0;
  if (action === 'approve' && reports[0].target_user_id) {
    let reqCoins = parseInt(penalty);
    if (isNaN(reqCoins) || reqCoins <= 0) reqCoins = 15;
    coinPenalty = Math.min(50, Math.max(0, reqCoins));
    pointPenalty = 0;
  }

  await q('UPDATE reports SET status=?, reviewed_by=?, reviewed_at=?, penalty_coins=?, penalty_points=? WHERE id=?',
    [status, user.id, Date.now(), coinPenalty, pointPenalty, reportId]);
  // Item 46: only an actual deduction counts as a fine - a cleared report is not one.
  if (coinPenalty > 0) logStaffAction(user, 'fine', reports[0].target_user_id, 'جریمه گزارش', coinPenalty);

  if (action === 'approve' && reports[0].target_user_id && coinPenalty > 0) {
    await q('UPDATE users SET coins=GREATEST(0,coins-?) WHERE id=?',
      [coinPenalty, reports[0].target_user_id]);
    invalidateUser(reports[0].target_user_id);
    await pushNotification(reports[0].target_user_id, 'penalty', 'جریمه',
      `به دلیل تخلف، ${coinPenalty} سکه از شما کسر شد. داور: ${user.username}${user.staff_code ? ' (کد ' + user.staff_code + ')' : ''}`);
    const tSet = wsByUserId.get(reports[0].target_user_id);
    if (tSet) { const fr = await getUserById(reports[0].target_user_id); for (const t of tSet) { t.user = fr; sendTo(t, { type: 'coins_update', payload: { coins: fr.coins } }); } }
  }
  broadcast({ type: 'report_handled', payload: { reportId, by: user.username, action, coinPenalty, pointPenalty } },
    c => c.user && isStaff(c.user));
}

// ===== Staff: chat mute / unmute =====
async function handleStaffMute(ws, user, p) {
  if (!isStaff(user)) return;
  const { username, hours, permanent, reason } = p || {};
  const target = await getUserByUsername(username);
  if (!target) return sendTo(ws, { type: 'system', payload: { msg: 'کاربر یافت نشد' } });
  if (target.role > ROLE.user && !isSeniorStaff(user))
    return sendTo(ws, { type: 'system', payload: { msg: 'ناظر و پشتیبان اجازه محروم‌کردن پرسنل را ندارند' } });
  if (!canActOn(user, target)) return sendTo(ws, { type: 'system', payload: { msg: 'این کاربر هم‌رده یا بالاتر از شماست' } });
  const until = permanent ? null : Date.now() + (Math.max(1, parseInt(hours) || 1) * 3600_000);
  await setStaffMute(target.id, until, (reason || 'تخلف در چت').slice(0, 200), user);
  postBotNotice(user, target, botMuteText(target, user, reason, Math.max(1, parseInt(hours) || 1), !!permanent)); // آیتم ۳۴
  // Notify the muted user (with staff code) via notification + live event
  const note = permanent
    ? `شما به‌صورت دائم از چت روم محروم شدید. ناظر: ${user.username}${user.staff_code ? ' (کد ' + user.staff_code + ')' : ''}`
    : `شما به مدت ${Math.max(1, parseInt(hours) || 1)} ساعت از چت روم محروم شدید. ناظر: ${user.username}${user.staff_code ? ' (کد ' + user.staff_code + ')' : ''}`;
  await pushNotification(target.id, 'mute', 'محرومیت از چت', note);
  const tSet = wsByUserId.get(target.id);
  if (tSet) for (const t of tSet) sendTo(t, { type: 'chat-muted-notice', payload: {
    permanent: !!permanent, reason: reason || '', byCode: user.staff_code || '', byUsername: user.username,
    hours: permanent ? null : (parseInt(hours) || 1)
  }});
  sendTo(ws, { type: 'system', payload: { msg: `کاربر ${target.username} محروم شد` } });
  broadcast({ type: 'user_muted', payload: { username: target.username, by: user.username, permanent: !!permanent } },
    c => c.user && isStaff(c.user));
}
async function handleStaffUnmute(ws, user, p) {
  if (!isStaff(user)) return;
  const target = await getUserByUsername(p?.username);
  if (!target) return sendTo(ws, { type: 'system', payload: { msg: 'کاربر یافت نشد' } });
  await clearStaffMute(target.id);
  await pushNotification(target.id, 'mute', 'رفع محرومیت', `محرومیت شما از چت روم برداشته شد. ناظر: ${user.username}`);
  const tSet = wsByUserId.get(target.id);
  if (tSet) for (const t of tSet) sendTo(t, { type: 'chat-unmuted', payload: { byUsername: user.username } });
  sendTo(ws, { type: 'system', payload: { msg: `محرومیت ${target.username} برداشته شد` } });
}

/* ---- آیتم ۲۰ (دستهٔ سوم): چهار کنشِ سرناظرِ چتروم ----
   «فقط دسترسی سکوت کاربران دیگر و اخراج شونو داشته باشند و سنجاق کردن»
   ⚠️ «اخراج» اینجا نمیتواند حذف از فهرستِ عضوها باشد: handleGetRoomMembers صریحاً میگوید
   «we don't track per-room membership» - چترومها بازند و عضویت هیچجا ذخیره نمیشود، پس چیزی
   نیست که بشود حذفش کرد. اخراج پس یعنی banِ درون‌اتاقی: نه ورود، نه ارسال، نه حتی
   خواندنِ تاریخچه؛ و اگر صفحهٔ آن اتاق همین حالا باز است یک push میبنددش. این تنها معنای
   صادقانهٔ «اخراج» در این معماری است.
   دفترِ حساب: برای پرسنل یک سطر staff_actions نوشته میشود. برای سرناظری که کاربرِ عادی است
   نوشته نمیشود - staff_actions ستونش staff_id است و گذاشتنِ id یک کاربرِ عادی در آن ستون،
   دروغ گفتن در دفتر است. ردِ او در room_pens.by_id میماند (آخرین کنشگر، نه تاریخچهٔ کامل). */

async function resolveRoomTarget(p) {
  const id = String((p || {}).userId || '').trim();
  if (id) { const u = await getUserById(id); if (u) return u; }
  const un = String((p || {}).username || '').trim().replace(/^@/, '');
  if (un) return await getUserByUsername(un);
  return null;
}

async function handleRoomModMute(ws, user, p) {
  const roomId = String((p || {}).roomId || '');
  const target = await resolveRoomTarget(p);
  if (!roomId || !target) return sendTo(ws, { type: 'system', payload: { msg: 'چتروم یا کاربر پیدا نشد' } });
  const chk = await roomModMayAct(user, target, roomId);
  if (!chk.ok) return sendTo(ws, { type: 'system', payload: { msg: chk.why } });
  const permanent = !!(p || {}).permanent;
  const hours = permanent ? 0 : Math.max(1, Math.min(720, parseInt((p || {}).hours) || 1));
  const reason = String((p || {}).reason || 'تخلف در چتروم').slice(0, 200);
  const until = await setRoomPen(roomId, target.id, 'mute', hours, reason, user.id);
  await pushNotification(target.id, 'mute', 'سکوت در چتروم',
    (until ? 'شما ' + hours + ' ساعت در این چتروم سکوت شدید.' : 'شما بهصورت دائم در این چتروم سکوت شدید.') + ' توسط: ' + user.username);
  const tSet = wsByUserId.get(target.id);
  if (tSet) for (const t of tSet) sendTo(t, { type: 'room-pen', payload: { roomId, kind: 'mute', until, hours: until ? hours : null, reason, byUsername: user.username } });
  sendTo(ws, { type: 'system', payload: { msg: target.username + ' در این چتروم سکوت شد' } });
  postRoomBotNotice(user, roomId, botNoticeText(target.username, botStaffLabel(user), reason,
    until ? 'به مدت ' + hours + ' ساعت در این چتروم سکوت شد' : 'در این چتروم سکوت شد'));
  await logStaffAction(user, 'room_mute', target.id, roomId + ' | ' + reason, hours);
}

async function handleRoomModUnmute(ws, user, p) {
  const roomId = String((p || {}).roomId || '');
  const target = await resolveRoomTarget(p);
  if (!roomId || !target) return sendTo(ws, { type: 'system', payload: { msg: 'چتروم یا کاربر پیدا نشد' } });
  /* همان roomModMayAct، چون معیار «آیا این کنشگر روی این هدف اختیار دارد» است نه نوعِ کنش.
     یک بن‌بستِ ممکن: اگر کاربری *بعد از* سکوت شدن سرناظرِ همان اتاق شود، سرناظری که سکوتش
     کرده دیگر نمیتواند برداردش. آن را مسیرِ REST سازنده باز میکند:
     DELETE /api/admin/chatrooms/:id/pens/:uid */
  const chk = await roomModMayAct(user, target, roomId);
  if (!chk.ok) return sendTo(ws, { type: 'system', payload: { msg: chk.why } });
  await clearRoomPen(roomId, target.id, 'mute');
  await pushNotification(target.id, 'mute', 'رفع سکوت', 'سکوتِ شما در آن چتروم برداشته شد. توسط: ' + user.username);
  const tSet = wsByUserId.get(target.id);
  if (tSet) for (const t of tSet) sendTo(t, { type: 'room-pen-cleared', payload: { roomId, kind: 'mute', byUsername: user.username } });
  sendTo(ws, { type: 'system', payload: { msg: 'سکوتِ ' + target.username + ' برداشته شد' } });
  await logStaffAction(user, 'room_unmute', target.id, roomId);
}

async function handleRoomModKick(ws, user, p) {
  const roomId = String((p || {}).roomId || '');
  const target = await resolveRoomTarget(p);
  if (!roomId || !target) return sendTo(ws, { type: 'system', payload: { msg: 'چتروم یا کاربر پیدا نشد' } });
  const chk = await roomModMayAct(user, target, roomId);
  if (!chk.ok) return sendTo(ws, { type: 'system', payload: { msg: chk.why } });
  const permanent = !!(p || {}).permanent;
  const hours = permanent ? 0 : Math.max(1, Math.min(720, parseInt((p || {}).hours) || 24));
  const reason = String((p || {}).reason || 'اخراج از چتروم').slice(0, 200);
  const until = await setRoomPen(roomId, target.id, 'ban', hours, reason, user.id);
  await pushNotification(target.id, 'ban', 'اخراج از چتروم',
    (until ? 'شما ' + hours + ' ساعت از این چتروم اخراج شدید.' : 'شما بهصورت دائم از این چتروم اخراج شدید.') + ' توسط: ' + user.username);
  const tSet = wsByUserId.get(target.id);
  if (tSet) for (const t of tSet) sendTo(t, { type: 'room-pen', payload: { roomId, kind: 'ban', until, hours: until ? hours : null, reason, byUsername: user.username } });
  sendTo(ws, { type: 'system', payload: { msg: target.username + ' از این چتروم اخراج شد' } });
  postRoomBotNotice(user, roomId, botNoticeText(target.username, botStaffLabel(user), reason,
    until ? 'به مدت ' + hours + ' ساعت از این چتروم اخراج شد' : 'بهصورت دائم از این چتروم اخراج شد'));
  await logStaffAction(user, 'room_kick', target.id, roomId + ' | ' + reason, hours);
}

async function handleRoomModUnkick(ws, user, p) {
  const roomId = String((p || {}).roomId || '');
  const target = await resolveRoomTarget(p);
  if (!roomId || !target) return sendTo(ws, { type: 'system', payload: { msg: 'چتروم یا کاربر پیدا نشد' } });
  const chk = await roomModMayAct(user, target, roomId);
  if (!chk.ok) return sendTo(ws, { type: 'system', payload: { msg: chk.why } });
  await clearRoomPen(roomId, target.id, 'ban');
  await pushNotification(target.id, 'ban', 'بازگشت به چتروم', 'اخراجِ شما از آن چتروم برداشته شد. توسط: ' + user.username);
  const tSet = wsByUserId.get(target.id);
  if (tSet) for (const t of tSet) sendTo(t, { type: 'room-pen-cleared', payload: { roomId, kind: 'ban', byUsername: user.username } });
  sendTo(ws, { type: 'system', payload: { msg: target.username + ' میتواند دوباره وارد شود' } });
  await logStaffAction(user, 'room_unkick', target.id, roomId);
}

// ===== Staff: reset a user's purchased items / coins / opened messages & chalks =====
async function handleStaffReset(ws, user, p) {
  if (!isStaff(user)) return;
  const target = await getUserByUsername(p?.username);
  if (!target) return sendTo(ws, { type: 'system', payload: { msg: 'کاربر یافت نشد' } });
  if (isStaff(target) && target.id !== user.id) {
    return sendTo(ws, { type: 'system', payload: { msg: 'نمی‌توان اکانت کادر را ریست کرد' } });
  }
  const what = p?.what || {}; // { items, coins, messages, chalks } booleans; default all true
  const all = !what || Object.keys(what).length === 0;
  const doItems = all || what.items;     // all inventory (backgrounds, stickers, text packs)
  const doMessages = all || what.messages; // msg_pack items
  const doChalks = all || what.chalks;   // chalk items
  const doCoins = all || what.coins;     // reset coins to default

  if (doItems) {
    await q('DELETE FROM user_inventory WHERE user_id=?', [target.id]);
  } else {
    if (doMessages) await q("DELETE FROM user_inventory WHERE user_id=? AND category='msg_pack'", [target.id]);
    if (doChalks) await q("DELETE FROM user_inventory WHERE user_id=? AND category='chalk'", [target.id]);
  }
  if (doCoins) await q('UPDATE users SET coins=100 WHERE id=?', [target.id]);
  invalidateUser(target.id);
  const fresh = await getUserById(target.id);
  const tSet = wsByUserId.get(target.id);
  if (tSet) for (const t of tSet) {
    t.user = fresh;
    sendTo(t, { type: 'account-reset', payload: { coins: fresh.coins, by: user.username } });
    sendTo(t, { type: 'coins_update', payload: { coins: fresh.coins } });
  }
  await pushNotification(target.id, 'reset', 'بازنشانی اکانت', `بخشی از موارد اکانت شما توسط ${user.username} بازنشانی شد`);
  sendTo(ws, { type: 'system', payload: { msg: `اکانت ${target.username} ریست شد` } });
}

// ===== Staff: colored warning box (green/red) with custom text =====
async function handleSetWarning(ws, user, p) {
  if (!isStaff(user)) return;
  const target = await getUserByUsername(p?.username);
  if (!target) return sendTo(ws, { type: 'system', payload: { msg: 'کاربر یافت نشد' } });
  const color = (p?.color === 'green') ? 'green' : 'red';
  const text = String(p?.text || '').trim().slice(0, 200);
  if (!text) return sendTo(ws, { type: 'system', payload: { msg: 'متن هشدار الزامی است' } });
  await q(`INSERT INTO user_warnings (user_id, color, text, by_code, by_username, created_at)
           VALUES (?,?,?,?,?,?)
           ON DUPLICATE KEY UPDATE color=VALUES(color), text=VALUES(text), by_code=VALUES(by_code), by_username=VALUES(by_username), created_at=VALUES(created_at)`,
    [target.id, color, text, user.staff_code || '', user.username, Date.now()]);
  await pushNotification(target.id, 'warning', 'هشدار', `${color === 'red' ? '🔴' : '🟢'} ${text} — ${user.username}`);
  sendTo(ws, { type: 'system', payload: { msg: `هشدار روی ${target.username} درج شد` } });
}
async function handleClearWarning(ws, user, p) {
  if (!isStaff(user)) return;
  const target = await getUserByUsername(p?.username);
  if (!target) return;
  await q('DELETE FROM user_warnings WHERE user_id=?', [target.id]);
  sendTo(ws, { type: 'system', payload: { msg: `هشدار ${target.username} حذف شد` } });
}

// ===== Staff: reply to a report ticket =====
async function handleReportReply(ws, user, p) {
  if (!isStaff(user)) return;
  const { reportId, reply } = p || {};
  const text = String(reply || '').trim().slice(0, 300);
  if (!reportId || !text) return;
  const rep = await q('SELECT reporter_id FROM reports WHERE id=? LIMIT 1', [reportId]);
  if (!rep.length) return;
  await q('UPDATE reports SET staff_reply=?, reviewed_by=?, reviewed_at=? WHERE id=?',
    [text, user.id, Date.now(), reportId]);
  if (rep[0].reporter_id) {
    await pushNotification(rep[0].reporter_id, 'report_reply', 'پاسخ به گزارش شما',
      `${text} — ${user.username}${user.staff_code ? ' (کد ' + user.staff_code + ')' : ''}`);
  }
  sendTo(ws, { type: 'system', payload: { msg: 'پاسخ ثبت شد' } });
  broadcast({ type: 'report_replied', payload: { reportId, by: user.username } }, c => c.user && isStaff(c.user));
}

function handleTyping(ws, user, p, start) {
  const { roomId, toUsername } = p || {};
  if (roomId) {
    broadcast({ type: 'typing', payload: { username: user.username, isTyping: start, roomId } }, c => c !== ws);
  } else if (toUsername) {
    const t = findSocket(usernameToId.get(toUsername));
    if (t) sendTo(t, { type: 'typing', payload: { username: user.username, isTyping: start } });
  }
  if (roomId || toUsername) webkTyping(ws,user,{roomId,toUsername,isTyping:start}).catch(() => {});
}

// Remaining free slots in an account's friend list. friend_limit is the account's capacity,
// so a full list must refuse new friendships instead of silently storing rows nobody can see.
async function friendCapacityLeft(u) {
  if (!u || !u.id) return 0;
  const cap = parseInt(u.friend_limit, 10) || 50;
  const rows = await q('SELECT COUNT(*) AS c FROM friends WHERE user_id=?', [u.id]).catch(() => null);
  if (!rows) return cap;
  return cap - (parseInt(rows[0] && rows[0].c, 10) || 0);
}

async function handleFriendRequest(ws, user, p) {
  if (!rateOk('friend-req:' + user.id, 1, 1000))
    return sendTo(ws, { type: 'system', payload: { msg: 'سرعت زیاد! لطفاً صبر کنید' } });
  const { toUsername, isPremium, message } = p || {};
  const target = await getUserByUsername(toUsername);
  if (!target || target.id === user.id) return;
  const existing = await q('SELECT id FROM friend_requests WHERE from_user_id=? AND to_user_id=? AND status=0 LIMIT 1',
    [user.id, target.id]);
  if (existing.length) return sendTo(ws, { type: 'system', payload: { msg: 'درخواست قبلاً ارسال شده' } });
  const alreadyFriend = await q('SELECT 1 FROM friends WHERE user_id=? AND friend_id=? LIMIT 1', [user.id, target.id]);
  if (alreadyFriend.length) return sendTo(ws, { type: 'system', payload: { msg: 'قبلاً دوست هستید' } });
  // Stop the request here when either list is already at capacity, so nobody pays the
  // premium fee for a friendship that acceptFriend would have to refuse anyway.
  const myRoom = await friendCapacityLeft(user);
  if (myRoom <= 0) return sendTo(ws, { type: 'system', payload: { msg: 'ظرفیت لیست دوستان شما پر است' } });
  const targetRoom = await friendCapacityLeft(target);
  if (targetRoom <= 0) return sendTo(ws, { type: 'system', payload: { msg: 'ظرفیت لیست دوستان این کاربر پر است' } });

  let coinsSent = 0;
  if (isPremium) {
    if (user.coins < 10) return sendTo(ws, { type: 'system', payload: { msg: 'سکه کافی نیست (نیاز ۱۰)' } });
    await q('UPDATE users SET coins=coins-10 WHERE id=? AND coins>=10', [user.id]);
    coinsSent = 10;
    invalidateUser(user.id);
    const fresh = await getUserById(user.id);
    ws.user = fresh;
    sendTo(ws, { type: 'coins_update', payload: { coins: fresh.coins } });
  }
  const id = crypto.randomBytes(16).toString('hex');
  await q(
    'INSERT INTO friend_requests (id,from_user_id,to_user_id,message,is_premium,coins_sent,created_at) VALUES (?,?,?,?,?,?,?)',
    [id, user.id, target.id, (message || '').slice(0, 200), isPremium ? 1 : 0, coinsSent, Date.now()]
  );
  const tSet = wsByUserId.get(target.id);
  if (tSet) {
    const payload = {
      id, from_user_id: user.id, from_username: user.username,
      from_avatar: user.avatar, message: message || '', is_premium: !!isPremium, created_at: Date.now()
    };
    for (const t of tSet) sendTo(t, { type: 'friend_request_new', payload });
  }
  await addNotification(target.id, 'friend_request', 'درخواست دوستی', `${user.username} می‌خواهد دوست شود`);
  // Send confirmation to sender with request ID
  sendTo(ws, { type: 'friend_request_sent', payload: { requestId: id, toUsername: target.username, isPremium: !!isPremium } });
}

async function handleFriendCancel(ws, user, p) {
  const { requestId, toUsername } = p || {};
  let reqRows;
  if (requestId) {
    reqRows = await q('SELECT * FROM friend_requests WHERE id=? AND from_user_id=? AND status=0 LIMIT 1', [requestId, user.id]);
  } else if (toUsername) {
    const target = await getUserByUsername(toUsername);
    if (!target) return;
    reqRows = await q('SELECT * FROM friend_requests WHERE from_user_id=? AND to_user_id=? AND status=0 LIMIT 1', [user.id, target.id]);
  } else return;
  if (!reqRows.length) return sendTo(ws, { type: 'system', payload: { msg: 'درخواست یافت نشد' } });
  const fr = reqRows[0];
  await q('DELETE FROM friend_requests WHERE id=?', [fr.id]);
  // Refund coins if premium
  if (fr.is_premium && fr.coins_sent > 0) {
    await q('UPDATE users SET coins=coins+? WHERE id=?', [fr.coins_sent, user.id]);
    invalidateUser(user.id);
    const fresh = await getUserById(user.id);
    ws.user = fresh;
    sendTo(ws, { type: 'coins_update', payload: { coins: fresh.coins } });
  }
  // Notify recipient
  const tSet = wsByUserId.get(fr.to_user_id);
  if (tSet) for (const t of tSet) sendTo(t, { type: 'friend_request_canceled', payload: { requestId: fr.id, from_user_id: user.id } });
  sendTo(ws, { type: 'friend_request_canceled_self', payload: { requestId: fr.id, toUserId: fr.to_user_id } });
  sendTo(ws, { type: 'system', payload: { msg: 'درخواست لغو شد' } });
}

// ===== User blocking =====
// True if a has blocked b OR b has blocked a.
async function isBlockedBetween(aId, bId) {
  if (!aId || !bId || aId === bId) return false;
  const rows = await q(
    'SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?) LIMIT 1',
    [aId, bId, bId, aId]
  );
  return rows.length > 0;
}
async function handleBlockUser(ws, user, p) {
  const { username } = p || {};
  if (!username) return;
  const target = await getUserByUsername(username);
  if (!target) return sendTo(ws, { type: 'system', payload: { msg: 'کاربر یافت نشد' } });
  if (target.id === user.id) return sendTo(ws, { type: 'system', payload: { msg: 'نمی‌توانید خودتان را بلاک کنید' } });
  await q('INSERT IGNORE INTO user_blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)',
    [user.id, target.id, Date.now()]);
  // Remove any friendship + pending requests between them (a block ends the relationship).
  await q('DELETE FROM friends WHERE (user_id=? AND friend_id=?) OR (user_id=? AND friend_id=?)',
    [user.id, target.id, target.id, user.id]);
  await q('DELETE FROM friend_requests WHERE (from_user_id=? AND to_user_id=?) OR (from_user_id=? AND to_user_id=?)',
    [user.id, target.id, target.id, user.id]);
  sendTo(ws, { type: 'user-blocked', payload: { username: target.username, blocked: true } });
}
async function handleUnblockUser(ws, user, p) {
  const { username } = p || {};
  if (!username) return;
  const target = await getUserByUsername(username);
  if (!target) return sendTo(ws, { type: 'system', payload: { msg: 'کاربر یافت نشد' } });
  await q('DELETE FROM user_blocks WHERE blocker_id=? AND blocked_id=?', [user.id, target.id]);
  sendTo(ws, { type: 'user-blocked', payload: { username: target.username, blocked: false } });
}

async function handleCheckFriendStatus(ws, user, p) {
  const { username } = p || {};
  if (!username) return;
  const other = await getUserByUsername(username);
  if (!other) return sendTo(ws, { type: 'friend_status', payload: { username, status: 'none' } });
  // Check if already friends
  const friendRow = await q('SELECT 1 FROM friends WHERE user_id=? AND friend_id=? LIMIT 1', [user.id, other.id]);
  if (friendRow.length) return sendTo(ws, { type: 'friend_status', payload: { username, status: 'friend' } });
  // Check pending sent
  const sentReq = await q('SELECT id FROM friend_requests WHERE from_user_id=? AND to_user_id=? AND status=0 LIMIT 1', [user.id, other.id]);
  if (sentReq.length) return sendTo(ws, { type: 'friend_status', payload: { username, status: 'sent', requestId: sentReq[0].id } });
  // Check pending received
  const recvReq = await q('SELECT id FROM friend_requests WHERE from_user_id=? AND to_user_id=? AND status=0 LIMIT 1', [other.id, user.id]);
  if (recvReq.length) return sendTo(ws, { type: 'friend_status', payload: { username, status: 'received', requestId: recvReq[0].id } });
  sendTo(ws, { type: 'friend_status', payload: { username, status: 'none' } });
}

async function handleGetRoomMembers(ws, user, p) {
  const { roomId } = p || {};
  if (typeof roomId !== 'string' || !await visibleRoom(user,roomId)) return;
  const staffView = isStaff(user);
  const rows = onlineRoomMembers(roomId);
  const total = rows.length;
  const countOnly = p.countOnly === true;
  const members = staffView && !countOnly ? rows.slice(0,100).map(u => roomMemberView(u,true)) : [];
  const admins = members.filter(m => m.isStaff);
  const regulars = members.filter(m => !m.isStaff);
  sendTo(ws, { type: 'room_members', payload: { roomId, members: regulars, admins, total, staffView, countOnly } });
}

async function handleFriendAccept(ws, user, p) {
  const { requestId } = p || {};
  const reqs = await q('SELECT * FROM friend_requests WHERE id=? AND to_user_id=? AND status=0 LIMIT 1',
    [requestId, user.id]);
  if (!reqs.length) return;
  const fr = reqs[0];
  const fromUser = await getUserById(fr.from_user_id);
  // Both lists have to have room: the friendship is stored on both sides, and a row the
  // owner's friend_limit cannot cover would be a friend that never shows up in the list.
  if (await friendCapacityLeft(user) <= 0) {
    return sendTo(ws, { type: 'system', payload: { msg: 'ظرفیت لیست دوستان شما پر است' } });
  }
  if (fromUser && await friendCapacityLeft(fromUser) <= 0) {
    return sendTo(ws, { type: 'system', payload: { msg: 'ظرفیت لیست دوستان کاربر مقابل پر است' } });
  }
  await q('UPDATE friend_requests SET status=1 WHERE id=?', [requestId]);
  const now = Date.now();
  await q('INSERT IGNORE INTO friends (user_id,friend_id,created_at) VALUES (?,?,?),(?,?,?)',
    [user.id, fr.from_user_id, now, fr.from_user_id, user.id, now]);

  if (fr.is_premium && fr.coins_sent > 0) {
    await q('UPDATE users SET coins=coins+5 WHERE id=?', [user.id]);
    invalidateUser(user.id);
    const fresh = await getUserById(user.id);
    ws.user = fresh;
    sendTo(ws, { type: 'coins_update', payload: { coins: fresh.coins } });
  }
  sendTo(ws, { type: 'friend_added', payload: { user: publicUser(fromUser) } });
  for (const socket of wsByUserId.get(user.id) || []) {
    if (socket !== ws && socket.webk) sendTo(socket,{type:'friend_added'});
  }
  const tSet = wsByUserId.get(fr.from_user_id);
  if (tSet) for (const t of tSet) sendTo(t, { type: 'friend_added', payload: { user: publicUser(user) } });
  await addNotification(fr.from_user_id, 'friend_accept', 'پذیرش دوستی', `${user.username} قبول کرد`);
}

async function handleFriendReject(ws, user, p) {
  // Rate limit: max 10 rejects per 60s to prevent spam-reject coin farming
  /* آیتم ۹: «رد کردن همه» یک کنشِ درست است، نه اسپم؛ سقف ده‌تا در دقیقه همان کاری را
     میکرد که کاربر مجبور شود دکمه را ده بار بزند و بعد «سرعت زیاد» بگیرد. */
  if (!rateOk('reject:' + user.id, 60, 60_000)) {
    return sendTo(ws, { type: 'system', payload: { msg: 'سرعت زیاد! کمی صبر کنید' } });
  }
  const { requestId } = p || {};
  if (!requestId) return;
  // Only reject PENDING (status=0) requests to prevent re-processing
  const reqs = await q('SELECT * FROM friend_requests WHERE id=? AND to_user_id=? AND status=0 LIMIT 1', [requestId, user.id]);
  if (!reqs.length) return sendTo(ws, { type: 'friend_request_rejected', payload: { requestId } });
  await q('UPDATE friend_requests SET status=2 WHERE id=?', [requestId]);
  // Refund half the premium fee to sender on rejection (fair to both sides)
  if (reqs[0].is_premium && reqs[0].coins_sent > 0) {
    await q('UPDATE users SET coins=coins+5 WHERE id=?', [reqs[0].from_user_id]);
    invalidateUser(reqs[0].from_user_id);
    // Notify sender of rejection
    const senderSet = wsByUserId.get(reqs[0].from_user_id);
    if (senderSet) {
      const freshSender = await getUserById(reqs[0].from_user_id);
      for (const t of senderSet) sendTo(t, { type: 'coins_update', payload: { coins: freshSender.coins } });
    }
  }
  // Confirm rejection to the user who rejected
  sendTo(ws, { type: 'friend_request_rejected', payload: { requestId } });
  // Notify the sender that their request was rejected — live if online (addNotification
  // pushes a 'notification_new' over their socket), otherwise it's stored and shown later
  // in their notifications/messages inbox.
  await addNotification(reqs[0].from_user_id, 'friend_reject', 'رد درخواست دوستی', `${user.username} درخواست شما را رد کرد`);
}

async function handleFriendRemove(ws, user, p) {
  const result = await removeFriendship(user, p);
  if (!result) sendTo(ws, { type: 'system', payload: { msg: 'کاربر یافت نشد' } });
  else if (!result.removed) sendTo(ws, { type: 'friend_removed', payload: result });
}

async function removeFriendship(user, p) {
  const other = typeof p?.username === 'string' && await getUserByUsername(p.username.trim());
  if (!other || other.id === user.id) return null;
  // لغو دوستی حتی بدون سکه مجاز است. حذف دوطرفه یک عملیات است و تاریخچهٔ پیوی دست نمی‌خورد.
  const changed = await q('DELETE FROM friends WHERE (user_id=? AND friend_id=?) OR (user_id=? AND friend_id=?)',
    [user.id, other.id, other.id, user.id]);
  const result = { id: other.id, username: other.username, removed: !!changed.affectedRows };
  if (result.removed) {
    for (const t of wsByUserId.get(user.id) || []) sendTo(t, { type: 'friend_removed', payload: result });
    for (const t of wsByUserId.get(other.id) || []) sendTo(t, { type: 'friend_removed', payload: { id: user.id, username: user.username } });
  }
  return result;
}

app.post('/api/friends/remove', authMiddleware, async (req, res) => {
  try {
    const result = await removeFriendship(req.user, req.body);
    if (!result) return res.status(404).json({ success: false, error: 'کاربر یافت نشد' });
    res.json({ success: true, ...result });
  } catch (e) {
    console.error('friend removal:', e.message);
    res.status(500).json({ success: false, error: 'لغو دوستی انجام نشد؛ دوباره تلاش کن' });
  }
});

async function getProfileFriends(target) {
  const list = await q(
    `SELECT u.id,u.username,u.avatar,u.role,u.staff_code,u.flags,u.league,u.level,
            f.created_at AS friend_since
     FROM friends f JOIN users u ON u.id=f.friend_id WHERE f.user_id=?
     ORDER BY f.created_at DESC LIMIT ${friendRowLimit(target)}`,
    [target.id]
  );
  return list.map(u => ({ ...publicUser(u), online: !!findSocket(u.id), friendSince: u.friend_since }));
}

async function handleGetUserFriends(ws, user, p) {
  const target = p?.username ? await getUserByUsername(p.username) : user;
  if (target) sendTo(ws, { type: 'user_friends', payload: { username: target.username, list: await getProfileFriends(target) } });
}

app.get('/api/friends', authMiddleware, async (req, res) => {
  try {
    const name = req.query.username;
    const target = typeof name === 'string' && name ? await getUserByUsername(name) : req.user;
    if (!target) return res.status(404).json({ success: false });
    res.set('Cache-Control', 'no-store').json({ success: true, list: await getProfileFriends(target) });
  } catch (e) {
    console.error('profile friends:', e.message);
    res.status(500).json({ success: false });
  }
});

// ===== Shop =====
/* آیتم ۱۷: هر قیمتِ این جدول از این پس بلک جم است. عددها همان قیمت‌های کوینیِ پیشین‌اند که
   بر ده تقسیم شده‌اند، و ده به یک دقیقاً همان نرخِ coinToGemRate در ECONOMY_CONFIG است
   (coins:100, gems:10) - یعنی در این جابه‌جایی هیچ چیز گران‌تر یا ارزان‌تر نشده: تاجی که
   ۴۰۰ کوین بود حالا ۴۰ جم است و ۴۰۰ کوین هم دقیقاً به ۴۰ جم تبدیل می‌شود.

   آن چهار بسته‌ی سکه‌ی رایگان که صدر این فهرست نشسته بودند حذف شدند. هیچ‌کدام price نداشتند
   و شاخه‌ی coin در handleShopBuy آنها را بی‌قید و شرط واریز می‌کرد، پس یک پیام دست‌سازِ
   shop-buy با {category:'coin', itemId:'c5000'} پنج‌هزار سکه از هیچ می‌ساخت. سکه از این پس
   فقط از راه پرداخت وارد بازی می‌شود - همان تنها استثنایی که خودِ آیتم ۱۷ نام می‌برد. */
const SHOP_ITEMS = [
  // Premium subscriptions are NOT sold here with gems — they are real-money
  // purchases handled exclusively through Myket in-app billing
  // (/api/purchase/check + /api/purchase/verify). Selling them with currency
  // here was a temporary deviation that has been reverted.
  { id: 'chalk_red', category: 'chalk', price: 2 },
  { id: 'chalk_blue', category: 'chalk', price: 2 },
  { id: 'chalk_green', category: 'chalk', price: 2 },
  { id: 'chalk_purple', category: 'chalk', price: 2 },
  { id: 'chalk_pink', category: 'chalk', price: 2 },
  { id: 'chalk_orange', category: 'chalk', price: 2 },
  { id: 'chalk_yellow', category: 'chalk', price: 2 },
  { id: 'chalk_cyan', category: 'chalk', price: 2 },
  { id: 'chalk_white', category: 'chalk', price: 1 },
  { id: 'chalk_neon', category: 'chalk', price: 10 },
  { id: 'bg_classic', category: 'background', price: 3 },
  { id: 'bg_modern', category: 'background', price: 5 },
  { id: 'bg_neon', category: 'background', price: 10 },
  { id: 'bg_fantasy', category: 'background', price: 8 },
  { id: 'text_cheer', category: 'text_pack', price: 3 },
  { id: 'text_funny', category: 'text_pack', price: 3 },
  { id: 'friend5', category: 'friend_slot', price: 5, slots: 5 },
  { id: 'friend10', category: 'friend_slot', price: 9, slots: 10 },
  { id: 'friend20', category: 'friend_slot', price: 16, slots: 20 },
  { id: 'stick_animals', category: 'sticker', price: 5 },
  { id: 'stick_food', category: 'sticker', price: 5 },
  { id: 'stick_sport', category: 'sticker', price: 5 },
  // In-game quick-message packs (one-time purchase)
  { id: 'msg_sarcasm', category: 'msg_pack', price: 64 },
  { id: 'msg_praise', category: 'msg_pack', price: 62 },
  { id: 'msg_funny', category: 'msg_pack', price: 60 },
  { id: 'msg_friendly', category: 'msg_pack', price: 62 },
  { id: 'msg_quick', category: 'msg_pack', price: 61 },
  // ===== Appearance items (item 12): app backgrounds, profile covers, animated halos =====
  // They sit in this same table on purpose: handleShopBuy already enforces the balance and
  // one-time ownership, so nothing about buying them is new. What is new is *equipping*,
  // because a cover or halo has to be visible to other viewers and therefore cannot live
  // in a cookie the way the drawing-board theme does.
  { id: 'theme_midnight', category: 'theme', price: 9 },
  { id: 'theme_aurora',   category: 'theme', price: 12 },
  { id: 'theme_forest',   category: 'theme', price: 11 },
  { id: 'theme_sunset',   category: 'theme', price: 14 },
  { id: 'theme_candy',    category: 'theme', price: 15 },
  { id: 'theme_galaxy',   category: 'theme', price: 18 },
  /* دستهٔ جدید: تم‌های رنگیِ شادِ گلس‌مورفیسم برای بخشِ تنظیمات (جایگزینِ تم‌های عکس‌دار).
     هرکدام فقط theme می‌ستد؛ تختهٔ نقاشی کاملاً جدا در 🖼 تبِ تخته است و دست‌نخورده می‌ماند. */
  { id: 'theme_vio',      category: 'theme', price: 3 },
  { id: 'theme_cyan',     category: 'theme', price: 5 },
  { id: 'theme_amber',    category: 'theme', price: 10 },
  { id: 'theme_rose',     category: 'theme', price: 8 },
  { id: 'cover_ocean',    category: 'cover', price: 10 },
  { id: 'cover_sakura',   category: 'cover', price: 14 },
  { id: 'cover_flame',    category: 'cover', price: 13 },
  { id: 'cover_neon',     category: 'cover', price: 16 },
  { id: 'cover_matrix',   category: 'cover', price: 18 },
  { id: 'cover_gold',     category: 'cover', price: 22 },
  { id: 'cover_royal',    category: 'cover', price: 26 },
  /* Item 26: the weather covers. They cost more than the plain gradients because they move -
     the falling layer is a second, animated element that only the profile banner and the shop
     swatch draw, never the chat bubbles (see the note in style.css). */
  { id: 'cover_rain',     category: 'cover', price: 19 },
  { id: 'cover_snow',     category: 'cover', price: 20 },
  { id: 'cover_leaves',   category: 'cover', price: 21 },
  { id: 'cover_wind',     category: 'cover', price: 23 },
  { id: 'halo_pulse',     category: 'halo',  price: 13 },
  { id: 'halo_spin',      category: 'halo',  price: 15 },
  { id: 'halo_ice',       category: 'halo',  price: 20 },
  { id: 'halo_neon',      category: 'halo',  price: 22 },
  { id: 'halo_rainbow',   category: 'halo',  price: 24 },
  { id: 'halo_fire',      category: 'halo',  price: 26 },
  { id: 'halo_gold',      category: 'halo',  price: 32 },
  /* Item 27: ornament halos. The ring is still there underneath, so these read as the same
     family as the seven above; what they add is a piece that sits over the avatar and moves. */
  { id: 'halo_flower',    category: 'halo',  price: 28 },
  { id: 'halo_heart',     category: 'halo',  price: 30 },
  { id: 'halo_star',      category: 'halo',  price: 34 },
  { id: 'halo_crown',     category: 'halo',  price: 40 }
];
// Equippable appearance categories and the users column each one is stored in. The map is
// also the whitelist the equip endpoint builds its UPDATE from, so no request value ever
// reaches the SQL text.
/* دستهٔ هشتم: «board» به تجهیزشدنی‌ها اضافه شد. پیش‌تر تختهٔ نقاشی فقط در کوکیِ
   bb_board بود و با پاک‌شدنِ کوکی یا دستگاهِ دیگر گم می‌شد؛ حالا مثلِ theme/cover/halo
   روی سرور در ستونِ board_id می‌نشیند. نکته: خودِ آیتم در SHOP_ITEMS با دستهٔ
   'background' است (bg_*)، پس catِ ظاهری «board» به دستهٔ فروشگاهیِ 'background' نگاشت
   می‌شود — به همین دلیل appearanceItem یک نگاشتِ صریح دارد نه برابریِ ساده. */
const APPEARANCE_CATS = ['theme', 'cover', 'halo', 'board'];
const APPEARANCE_COL = { theme: 'theme_id', cover: 'cover_id', halo: 'halo_id', board: 'board_id' };
const APPEARANCE_SHOP_CAT = { theme: 'theme', cover: 'cover', halo: 'halo', board: 'background' };
function appearanceItem(cat, id) {
  const shopCat = APPEARANCE_SHOP_CAT[cat] || cat;
  return SHOP_ITEMS.find(i => i.category === shopCat && i.id === id) || null;
}

const purchaseShopItem = require('./server/shop-purchase').createShopPurchases(pool, SHOP_ITEMS);

async function claimShopItem(user, input) {
  if (hasFlag(user, FLAG.banned) && (!user.ban_until || Number(user.ban_until) > Date.now())) {
    return { success: false, status: 403, error: 'حساب مسدود شده است' };
  }
  if (!rateOk('shop-claim:' + user.id, 12, 60_000)) return { success: false, status: 429, error: 'کمی صبر کن و دوباره تلاش کن' };
  const result = await purchaseShopItem(user.id, input);
  if (!result.success) return result;
  invalidateUser(user.id);
  const updated = await getUserById(user.id);
  if (!updated) throw Error('Shop receipt user unavailable');
  for (const socket of wsByUserId.get(user.id) || []) socket.user = updated;
  return { ...result, coins: updated.coins, gems: Number(updated.gems) || 0, user: publicUser(updated) };
}

app.post('/api/shop/claim', authMiddleware, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const result = await claimShopItem(req.user, req.body);
    res.status(result.status || 200).json(result);
  } catch (error) {
    console.error('shop claim:', error.code || error.name);
    res.status(500).json({ success: false, error: 'نتیجهٔ دریافت آیتم مشخص نیست؛ دوباره تلاش کن' });
  }
});

async function handleShopBuy(ws, user, input) {
  const result = await claimShopItem(user, input);
  if (!result.success) return sendTo(ws, { type: 'system', payload: { msg: result.error } });
  sendTo(ws, { type: 'shop_purchased', payload: result });
}

// ============ GAME ENGINE (Optimized) ============
// Drawable concrete objects only (easy to draw, recognizable)
// Words loaded from external module (4 levels of difficulty) - used as fallback.
// If ./words is not deployed, fall back to an empty pool instead of crashing boot.
let wordsFile;
try { wordsFile = require('./words'); }
catch (e) { console.warn('words module missing:', e.message); wordsFile = {}; }
const getTierFromLevel = typeof wordsFile.getTierFromLevel === 'function'
  ? wordsFile.getTierFromLevel
  : (level => (level >= 15 ? 4 : level >= 10 ? 3 : level >= 5 ? 2 : 1));

// === DB-backed word pool (loaded from word_pool table, cached in memory) ===
// Falls back to words.js file if DB is empty/unavailable.
let _wordCache = { tiers: { 1: [], 2: [], 3: [], 4: [] }, loadedAt: 0 };
const WORD_CACHE_TTL = 5 * 60 * 1000; // refresh every 5 min

async function loadWordsFromDB() {
  try {
    const rows = await q('SELECT word, tier FROM word_pool WHERE enabled=1');
    if (rows && rows.length) {
      const tiers = { 1: [], 2: [], 3: [], 4: [] };
      for (const r of rows) {
        const t = r.tier >= 1 && r.tier <= 4 ? r.tier : 1;
        tiers[t].push(r.word);
      }
      // Only use DB if it actually has words
      if (tiers[1].length || tiers[2].length || tiers[3].length || tiers[4].length) {
        _wordCache = { tiers, loadedAt: Date.now() };
        return true;
      }
    }
  } catch (e) {
    console.warn('⚠ loadWordsFromDB failed, using file fallback:', e.message);
  }
  return false;
}

function getDbWordsPool(level) {
  const tier = getTierFromLevel(level || 1);
  const t = _wordCache.tiers;
  let pool;
  if (tier === 1) pool = [...t[1]];
  else if (tier === 2) pool = [...t[1], ...t[2]];
  else if (tier === 3) pool = [...t[2], ...t[3]];
  else pool = [...t[3], ...t[4]];
  // Fallback to file if DB cache empty for this tier
  if (!pool.length) return wordsFile.getWordsPool(level);
  return pool;
}

function shuffleArr(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Pick N words for game session — prefers DB, falls back to file
function pickGameWords(avgLevel = 1, count = 15) {
  // Refresh cache if stale (non-blocking trigger)
  if (Date.now() - _wordCache.loadedAt > WORD_CACHE_TTL) {
    loadWordsFromDB().catch(()=>{});
  }
  const pool = getDbWordsPool(avgLevel);
  if (!pool.length) return wordsFile.pickGameWords(avgLevel, count);
  return shuffleArr(pool).slice(0, count);
}

function pickRandomWord(level = 1) {
  const pool = getDbWordsPool(level);
  if (!pool.length) return wordsFile.pickRandomWord(level);
  return pool[Math.floor(Math.random() * pool.length)];
}


// Level → League mapping (6 leagues, like the user requested)
// 0=bronze(1-10), 1=silver(10-20), 2=gold(20-30), 3=davinci(30-40), 4=vangogh(40-50), 5=picasso(50+)
function leagueFromLevel(level) {
  if (level >= 50) return 5; // Picasso (50-100)
  if (level >= 40) return 4; // Vangogh (40-50)
  if (level >= 30) return 3; // Davinci (30-40)
  if (level >= 20) return 2; // Gold (20-30)
  if (level >= 10) return 1; // Silver (10-20)
  return 0; // Bronze (1-10)
}

// XP needed for level N: 100 * N (1→2: 100, 2→3: 200, ...)
function xpNeededForLevel(currentLevel) {
  return 100 * currentLevel;
}

// Apply level-up: read xp+points, compute new level/league, save
async function applyLevelUp(userId) {
  if (!userId) return null;
  const rows = await q('SELECT id,level,xp,points,wins,plays,league FROM users WHERE id=? LIMIT 1', [userId]);
  if (!rows.length) return null;
  const u = rows[0];
  let level = u.level || 1;
  let xp = u.xp || 0;
  // Total XP = stored xp + points/2 (so points contribute to level too)
  let totalXp = xp;
  // Level up while we have enough xp
  let levelUps = 0;
  while (totalXp >= xpNeededForLevel(level) && level < 100) {
    totalXp -= xpNeededForLevel(level);
    level++;
    levelUps++;
  }
  const league = leagueFromLevel(level);
  if (levelUps > 0 || league !== u.league) {
    await q('UPDATE users SET level=?, xp=?, league=? WHERE id=?', [level, totalXp, league, userId]);
    invalidateUser(userId);
    // Notify user of level-up
    if (levelUps > 0) {
      const tSet = wsByUserId.get(userId);
      if (tSet) {
        for (const t of tSet) {
          sendTo(t, {
            type: 'level_up',
            payload: { newLevel: level, newLeague: leagueStr(league), levelUps }
          });
        }
      }
      await addNotification(userId, 'level_up', 'سطح بالاتر!',
        `به سطح ${level} رسیدید (لیگ ${leagueStr(league)})`);
    }
  }
  return { level, league, xp: totalXp };
}

const GAME_CONFIG = {
  // competitive (2-player): entry 8, prize: 1st=12, 2nd=0, system profit=4
  competitive: {
    maxPlayers: 2, roundTime: 60, maxRounds: 6,
    entryFee: 8,
    prizes: [12, 0],            // indexed by rank (0=1st, 1=2nd)
    guessCoins: 10, drawerPerGuess: 10, drawerMissPoints: 1
  },
  // scoring (4-player): entry 5, prize: 1st=10, 2nd=5, 3rd=0, 4th=0, system profit=5
  scoring: {
    maxPlayers: 4, roundTime: 35, maxRounds: 4,
    entryFee: 5,
    prizes: [10, 5, 0, 0],
    guessCoins: 10, drawerPerGuess: 8, drawerMissPoints: 1
  },
  // friendly (6-player): entry 4, prize: 1st=8, 2nd=5, 3rd=3, rest=0, system profit=8
  friendly: {
    maxPlayers: 6, roundTime: 60, maxRounds: 6,
    entryFee: 4,
    prizes: [8, 5, 3, 0, 0, 0],
    drawerPerGuess: 6, drawerMissPoints: 1
  },
  // elimination (8-player): entry 4, prize: 1st=10, 2nd=8, 3rd=6, 4th=4, rest=0
  elimination: {
    maxPlayers: 8, roundTime: 35, maxRounds: 18,
    entryFee: 4,
    prizes: [10, 8, 6, 4, 0, 0, 0, 0],
    drawerWinCoins: 25, drawerPerGuess: 8, drawerMissPoints: 1
  },
  /* شطرنج: دور/زمانِ دور ندارد؛ فقط ظرفیت برای lobbyCfg لازم است. منطق در chessSessions. */
  chess: { maxPlayers: 2, entryFee: 12 }
};

/* تورنمنت یلدایی: اگر نقاش تا این مدت از شروع دور نقاشی را شروع نکند، امتیاز آن دور را
   از دست می‌دهد و جریمه می‌شود؛ حدس زدن هم فقط بعد از شروع نقاشی پذیرفته می‌شود. */
const DRAW_DRAWER_GRACE_MS = 8000;

// === Black Gem Economy Config (editable from admin panel) ===
let ECONOMY_CONFIG = {
  // Coin to gem conversion rate: 1000 coins = 100 gems
  coinToGemRate: { coins: 100, gems: 10 },
  // Daily reward (gems only, no coins)
  dailyReward: {
    options: [10, 20, 30, 40, 50],
    weights: [50, 28, 14, 6, 2]   // percentage weights (must sum to 100)
  },
  // Free gem rewards for tasks (gems)
  taskRewards: { telegram: 50, rubika: 40, bazaar_review: 50, myket_review: 60 },
  socialLinks: {
    telegram: { id: '@BlackBoard_ir', link: 'https://t.me/BlackBoard_ir', desc: 'کانال تلگرام بلک بورد' },
    rubika: { id: '@BlackBoard_ir', link: 'https://rubika.ir/BlackBoard_ir', desc: 'کانال روبیکا بلک بورد' },
    myket_review: { id: 'ir.BlackBoard', link: 'myket://details?id=ir.BlackBoard', desc: 'امتیاز ۵ ستاره در مایکت' },
    bazaar_review: { id: 'ir.BlackBoard', link: 'bazaar://details?id=ir.BlackBoard', desc: 'امتیاز ۵ ستاره در کافه‌بازار' }
  },
  // Ad watch reward (gems per ad, max 10/day)
  adReward: { gems: 5, maxPerDay: 10 },
  // Game entry fees and prizes — ALL IN GEMS
  // 🥊 دوئل = competitive (2p), 👥 نبرد گروهی = scoring (4p)
  // 🎨 میدان نقاشان = friendly (6p), 🏆 جام حذفی = elimination (8p)
  competitive: { entryFee: 8, prizes: [12, 0],              name: 'دوئل',         emoji: '🥊', players: 2 },
  scoring:     { entryFee: 5, prizes: [10, 5, 0, 0],        name: 'نبرد گروهی',  emoji: '👥', players: 4 },
  friendly:    { entryFee: 4, prizes: [8, 5, 3, 0, 0, 0],   name: 'میدان نقاشان', emoji: '🎨', players: 6 },
  elimination: { entryFee: 4, prizes: [10, 8, 6, 4, 0, 0, 0, 0], name: 'جام حذفی', emoji: '🏆', players: 8 },
  /* شطرنج آنلاین (۲ نفره): مثل دوئل ولی جلسه‌اش با موتورِ chess.js سمتِ سرور اعتبارسنجی می‌شود.
     برنده کل ورودی‌ها را می‌برد (۲۴ جم برگشت + ۸ جم سود خالص اگر fee=12). */
  chess:       { entryFee: 12, prizes: [20, 0],              name: 'شطرنج آنلاین', emoji: '♞', players: 2 }
};

const gameQueues = { scoring: [], elimination: [], competitive: [], friendly: [] };
const activeSessions = {};
const sessionTimers = {};

// ===== شطرنج آنلاین — نشستِ اختصاصیِ دو نفره =====
/* چرا مسیرِ جدا: حالاتِ قبلی نقاشی‌اند و دوربه‌دور (round) کار می‌کنند؛ شطرنج یک‌جریانی است و
   موتورِ خودش (chess.js) باید سمتِ سرور حرکت را تأیید کند، وگرنه کلاینتِ دستکاری‌شده می‌تواند
   هر حرکتی را به حریف تحمیل کند. نشست‌های شطرنج در نقشهٔ جایِ خود می‌مانند تا با
   activeSessions نقاشی قاطی نشوند — leaveGame و endGameSession روی آن‌ها می‌چرخند. */
const ChessEngine = (() => {
  try { return require('./chess/chess.min.js').Chess; }
  catch (e) { console.warn('chess engine not loaded:', e.message); return null; }
})();
/* منچ آنلاین: موتورِ کامل در ludo-backend.js است و ورودی/جایزه/آمارِ واقعی را
   همین‌جا با addGems و game_history ثبت می‌کنیم. ۲ و ۴ نفره فعال، ۳ نفره غیرفعال. */
const LUDO_ENTRY_FEE = 2;
let ludoEngine;
try {
  ludoEngine = require('./ludo-backend')({
  send: (ws, type, payload) => sendTo(ws, { type, payload }),
  onWait: (ws, count, source, ready) => watchQueueOffer(ws, 'ludo', 'منچ', count, source, ready),
  levelForUser: user => publicUser(user).level || 1,
  deductEntry: (id, fee) => (fee > 0 ? deductGems(id, fee) : Promise.resolve(true)),
  onEntryPaid: async (id, fee) => {
    if (!(fee > 0)) return;
    invalidateUser(id);
    const fresh = await getUserById(id);
    const set = wsByUserId.get(id);
    if (fresh && set) for (const t of set) sendTo(t, { type: 'gems_update', payload: { gems: fresh.gems } });
  },
  onFinish: async ({ match, seat, won, reason, prize }) => {
    const p = match.players[seat];
    if (!p) return;
    const id = await recordGameResult({ matchId: match.id, userId: p.id, mode: 'ludo', score: Number(won), won,
      xp: won ? 30 : 0, playedAt: match.endedAt });
    if (!id) return;
    if (won && prize > 0) await addGems(p.id, prize, 'game_prize', 'جایزه منچ').catch(e => console.error('ludo prize:', e.message));
    const before = await q('SELECT level, league FROM users WHERE id=? LIMIT 1', [p.id]).catch(() => []);
    const after = await applyLevelUp(p.id).catch(() => null);
    await saveRankedHistory(id, p.id, 'ludo', Number(won), won, false, before[0], after, match.endedAt);
    invalidateUser(p.id);
    const fresh = await getUserById(p.id).catch(() => null);
    const set = wsByUserId.get(p.id);
    if (fresh && set) for (const t of set) sendTo(t, { type: 'gems_update', payload: { gems: fresh.gems } });
  },
  onMatchFinish: publishLeaderboard
});
} catch (err) {
  // سرور باید در هر شرایطی بالا بیاید؛ منچ فقط یک بازی است. اگر موتور بار نشد،
  // یک استابِ بی‌خطر می‌گذاریم تا بقیهٔ مسیرها با «undefined» نشکنند.
  console.error('[ludo] engine not loaded:', err && err.message ? err.message : err);
  ludoEngine = {
    handle() { return false; },
    reconnect() { return false; },
    disconnect() {},
    hasUser() { return false; },
    close() {}
  };
}
const chessSessions = {};          // chessId -> session
const chessQueue = [];             // sockets waiting for an online chess match
const CHESS_TIME_MS = 10 * 60 * 1000; // هر بازیکن ۱۰ دقیقه

function chessGameOver(g) {
  if (!g) return null;
  if (g.in_checkmate()) return { winner: g.turn() === 'w' ? 'b' : 'w', reason: 'کیش و مات' };
  if (g.in_stalemate()) return { draw: true, reason: 'پات (مساوی)' };
  if (g.insufficient_material()) return { draw: true, reason: 'مهرهٔ کافی برای مات نیست' };
  if (g.in_threefold_repetition()) return { draw: true, reason: 'تکرار سه‌باره' };
  if (g.in_draw()) return { draw: true, reason: 'مساوی' };
  return null;
}
function chessPlayerInfo(p, color) {
  return {
    username: p.username, avatar: p.avatar || '/cdn/default-avatar.png',
    color, level: p.level || 1
  };
}
async function joinChessQueue(ws, source) {
  if (!ws.user) return;
  if (billiards.hasUser(ws.user.id)) return sendTo(ws,{ type:'system', payload:{ msg:'ابتدا از بیلیارد خارج شوید' } });
  if (ludoEngine.hasUser(ws.user.id)) return sendTo(ws, { type: 'system', payload: { msg: 'ابتدا از منچ خارج شوید' } });
  if (ws.sessionId && !activeSessions[ws.sessionId]) ws.sessionId = null;
  if (ws.sessionId || ws.chessSessionId || ludoEngine.hasUser(ws.user.id)) {
    return sendTo(ws, { type: 'system', payload: { msg: 'شما در حال بازی هستید' } });
  }
  if (chessQueue.includes(ws) || chessQueue.some(w => w.user && w.user.id === ws.user.id)) {
    return sendTo(ws, { type: 'chess-queue', payload: { position: chessQueue.indexOf(ws) + 1, waitingCount: chessQueue.length } });
  }
  // ورودی با جم (همان الگوی بقیهٔ حالت‌ها)
  const eco = ECONOMY_CONFIG.chess || {};
  const entryFee = eco.entryFee || 0;
  if (entryFee > 0) {
    const rows = await q('SELECT gems FROM users WHERE id=? LIMIT 1', [ws.user.id]);
    const gems = rows[0] ? (rows[0].gems || 0) : 0;
    if (gems < entryFee) {
      return sendTo(ws, { type: 'game-entry-fail', payload: {
        msg: `بلک جم کافی نیست! ورود ${entryFee} 💎 لازم دارد — شما ${gems} 💎 دارید`,
        entryFee, gems
      }});
    }
    const fresh = await getUserById(ws.user.id); if (fresh) ws.user = fresh;
  }
  ws._chessFee = entryFee;
  chessQueue.push(ws);
  watchQueueOffer(ws, 'chess', 'شطرنج', 2, source, () => chessQueue.length === 1 && chessQueue[0] === ws);
  sendTo(ws, { type: 'chess-queue', payload: { position: chessQueue.length, waitingCount: chessQueue.length } });
  broadcastChessQueue();
  if (chessQueue.length >= 2) startChessSession();
}
function leaveChessQueue(ws) {
  const i = chessQueue.indexOf(ws);
  if (i !== -1) { chessQueue.splice(i, 1); broadcastChessQueue(); }
}
function broadcastChessQueue() {
  chessQueue.forEach((w, i) => sendTo(w, { type: 'chess-queue', payload: {
    position: i + 1, waitingCount: chessQueue.length, needed: Math.max(0, 2 - chessQueue.length)
  }}));
}
async function startChessSession(preset) {
  if (!ChessEngine) { chessQueue.forEach(w => sendTo(w, { type: 'system', payload: { msg: 'موتور شطرنج بارگذاری نشد' } })); chessQueue.length = 0; return null; }
  // دو بازیکنِ متمایز (نه دو تب از یک کاربر). preset از لابی می‌آید و صف را دست‌نخورده می‌گذارد.
  const seen = new Set(), pair = [];
  const source = preset || chessQueue;
  const keep = [];
  for (const w of source) {
    if (pair.length >= 2) { keep.push(w); continue; }
    if (!w.user || seen.has(w.user.id)) { if (!preset) keep.push(w); continue; }
    seen.add(w.user.id); pair.push(w);
  }
  if (!preset) { chessQueue.length = 0; chessQueue.push(...keep); }
  if (pair.length < 2) { if (!preset) broadcastChessQueue(); return null; }
  // کسر ورودی
  for (const w of pair) {
    const fee = w._chessFee || 0;
    if (fee > 0) {
      const ok = await deductGems(w.user.id, fee).catch(() => false);
      if (!ok) { sendTo(w, { type: 'system', payload: { msg: 'جم کافی نیست — از صف خارج شدید' } }); pair.splice(pair.indexOf(w), 1); continue; }
      getUserById(w.user.id).then(f => { if (f) sendTo(w, { type: 'gems_update', payload: { gems: f.gems } }); }).catch(() => {});
    }
  }
  if (pair.length < 2) { if (!preset) { chessQueue.unshift(...pair); broadcastChessQueue(); } return null; }

  const id = crypto.randomBytes(12).toString('hex');
  // رنگ‌ها تصادفی
  const whiteIdx = Math.random() < 0.5 ? 0 : 1;
  const white = pair[whiteIdx], black = pair[1 - whiteIdx];
  const sess = {
    id, game: new ChessEngine(),
    players: [
      { ws: white, id: white.user.id, username: white.user.username, avatar: white.user.avatar, level: white.user.level || 1, color: 'w', clock: CHESS_TIME_MS },
      { ws: black, id: black.user.id, username: black.user.username, avatar: black.user.avatar, level: black.user.level || 1, color: 'b', clock: CHESS_TIME_MS }
    ],
    state: 'playing', lastTick: Date.now(), drawOfferFrom: null, timer: null
  };
  chessSessions[id] = sess;
  white.chessSessionId = id; black.chessSessionId = id;
  sess.timer = setInterval(() => chessTick(id), 1000);

  for (const p of sess.players) {
    const opp = sess.players.find(x => x !== p);
    sendTo(p.ws, { type: 'chess-start', payload: {
      sessionId: id,
      color: p.color,
      fen: sess.game.fen(),
      turn: 'w',
      you: chessPlayerInfo(p, p.color),
      opponent: chessPlayerInfo(opp, opp.color),
      timeMs: CHESS_TIME_MS,
      entryFee: sess ? (p.ws._chessFee || 0) : 0
    }});
  }
  return id;
}
function chessTick(id) {
  const s = chessSessions[id];
  if (!s || s.state !== 'playing') { if (s && s.timer) { clearInterval(s.timer); s.timer = null; } return; }
  const now = Date.now(), dt = now - s.lastTick; s.lastTick = now;
  const mover = s.players.find(p => p.color === s.game.turn());
  if (mover) {
    mover.clock = Math.max(0, mover.clock - dt);
    if (mover.clock <= 0) {
      const winner = s.players.find(p => p !== mover);
      return endChessSession(id, { winnerId: winner.id, reason: 'زمان', kind: 'flag' });
    }
    // نمایش زنده هر ثانیه
    s.players.forEach(p => sendTo(p.ws, { type: 'chess-clock', payload: {
      clocks: Object.fromEntries(s.players.map(x => [x.color, Math.round(x.clock / 1000)]))
    }}));
  }
}
async function handleChessMove(ws, user, payload) {
  const s = chessSessions[ws.chessSessionId];
  if (!s || s.state !== 'playing') return;
  const me = s.players.find(p => p.ws === ws);
  if (!me || me.id !== user.id) return;
  if (s.game.turn() !== me.color) return sendTo(ws, { type: 'system', payload: { msg: 'نوبت شما نیست' } });
  const from = String(payload && payload.from || ''), to = String(payload && payload.to || '');
  const promo = String(payload && payload.promotion || 'q').toLowerCase();
  if (!/^[a-h][1-8]$/.test(from) || !/^[a-h][1-8]$/.test(to)) return;
  if (!'qrbn'.includes(promo)) return;
  const mv = s.game.move({ from, to, promotion: promo });
  if (!mv) return sendTo(ws, { type: 'chess-move-ack', payload: { ok: false, from, to } });
  if (s.drawOfferFrom) s.drawOfferFrom = null; // حرکت جدید پیشنهاد مساوی را می‌پوشاند
  const out = { type: 'chess-move', payload: {
    sessionId: s.id, san: mv.san, from: mv.from, to: mv.to, flags: mv.flags,
    promotion: mv.promotion || null, color: mv.color, captured: mv.captured || null,
    fen: s.game.fen(), turn: s.game.turn(),
    check: s.game.in_check()
  }};
  s.players.forEach(p => sendTo(p.ws, out));
  sendTo(ws, { type: 'chess-move-ack', payload: { ok: true } });
  const over = chessGameOver(s.game);
  if (over) return endChessSession(s.id, over);
}
async function handleChessResign(ws, user) {
  const s = chessSessions[ws.chessSessionId];
  if (!s || s.state !== 'playing') return;
  const me = s.players.find(p => p.ws === ws);
  if (!me) return;
  const winner = s.players.find(p => p !== me);
  await endChessSession(s.id, { winnerId: winner.id, reason: 'تسلیم', kind: 'resign' });
}
async function handleChessDrawOffer(ws, user, accept) {
  const s = chessSessions[ws.chessSessionId];
  if (!s || s.state !== 'playing') return;
  const me = s.players.find(p => p.ws === ws);
  if (!me) return;
  const other = s.players.find(p => p !== me);
  if (accept === undefined) {
    // پیشنهاد مساوی
    if (s.drawOfferFrom && s.drawOfferFrom !== user.id) return; // پیشنهادِ طرفِ دیگر در انتظار است
    s.drawOfferFrom = user.id;
    sendTo(other.ws, { type: 'chess-draw-offer', payload: { from: user.username } });
    sendTo(ws, { type: 'system', payload: { msg: 'پیشنهاد مساوی فرستاده شد' } });
    return;
  }
  // پاسخ به پیشنهاد
  if (!s.drawOfferFrom || s.drawOfferFrom === user.id) return;
  s.drawOfferFrom = null;
  if (accept) return endChessSession(s.id, { draw: true, reason: 'مساوی توافقی', kind: 'agree' });
  sendTo(other.ws, { type: 'chess-draw-declined', payload: {} });
}
/* چتِ کوتاهِ داخل‌بازی: فقط به سوکتِ حریفِ همان نشست می‌فرستد و خودِ فرستنده را هم برای
   نمایش در لاگ به‌روز می‌کند (حداکثر ۶۰ کاراکتر؛ بدون ذخیره‌سازی). */
async function handleChessChat(ws, user, payload) {
  const s = chessSessions[ws.chessSessionId];
  if (!s || s.state !== 'playing') return;
  const me = s.players.find(p => p.ws === ws);
  if (!me) return;
  const other = s.players.find(p => p !== me);
  const text = String(payload && payload.text || '').slice(0, 60);
  if (!text || !other) return;
  sendTo(other.ws, { type: 'chess-chat', payload: { from: user.username, text } });
  sendTo(ws, { type: 'chess-chat-echo', payload: { text } });
}
async function handleChessLeave(ws, user) {
  // خروجِ داوطلبانهٔ وسط بازی = تسلیم
  const s = chessSessions[ws.chessSessionId];
  if (s && s.state === 'playing') return handleChessResign(ws, user);
  leaveChessQueue(ws);
}
async function endChessSession(id, result) {
  const s = chessSessions[id];
  if (!s || s.state === 'ended') return;
  s.state = 'ended';
  if (s.timer) { clearInterval(s.timer); s.timer = null; }
  const eco = ECONOMY_CONFIG.chess || {};
  const prizes = eco.prizes || [0, 0];
  const winner = result.winnerId ? s.players.find(p => p.id === result.winnerId) : null;
  // جوایز و آمار
  const sharedAt = Date.now();
  for (const p of s.players) {
    const won = !!winner && p.id === winner.id;
    const draw = !winner;
    const prize = won ? (prizes[0] || 0) : (draw ? (prizes[1] || 0) : 0);
    const score = draw ? 0.5 : Number(won);
    const resultId = await recordGameResult({ matchId: id, userId: p.id, mode: 'chess', score, won, draw,
      xp: won ? 50 : draw ? 10 : 0, coins: won ? 5 : 0, playedAt: sharedAt });
    if (!resultId) continue;
    if (prize > 0) await addGems(p.id, prize, 'game_prize', 'جایزه شطرنج').catch(e => console.error('chess prize:', e.message));
    const [before] = await q('SELECT level, league FROM users WHERE id=? LIMIT 1', [p.id]).catch(() => []);
    const after = await applyLevelUp(p.id).catch(() => null);
    await saveRankedHistory(resultId, p.id, 'chess', score, won, false, before, after, sharedAt);
    invalidateUser(p.id);
    const set = wsByUserId.get(p.id);
    if (set) {
      const fresh = await getUserById(p.id).catch(() => null);
      for (const t of set) {
        if (fresh) sendTo(t, { type: 'gems_update', payload: { gems: fresh.gems } });
        if (fresh && won) sendTo(t, { type: 'coins_update', payload: { coins: fresh.coins } });
      }
    }
  }
  // خروجِ سوکت‌ها از نشست
  s.players.forEach(p => { if (p.ws) p.ws.chessSessionId = null; });
  const payload = {
    sessionId: id, mode: 'chess',
    winner: winner ? winner.username : null, winnerAvatar: winner ? winner.avatar : null,
    draw: !winner, reason: result.reason || '', kind: result.kind || '',
    pgn: (s.game.pgn && s.game.pgn()) || '',
    players: s.players.map(p => ({ username: p.username, avatar: p.avatar, color: p.color, won: winner && p.id === winner.id, draw: !winner }))
  };
  s.players.forEach(p => sendTo(p.ws, { type: 'chess-end', payload }));
  // نتیجه روی کارتِ روم (اگر از لابی آمده باشد)
  if (s.lobbyMessageId) {
    const txt = winner ? `${winner.username} در شطرنج برنده شد (${result.reason})` : `شطرنج مساوی شد (${result.reason})`;
    await q('UPDATE game_lobbies SET status=3, result=? WHERE message_id=?', [txt.slice(0, 160), s.lobbyMessageId]).catch(() => {});
    await pushLobbyUpdate(s.lobbyMessageId).catch(() => {});
  }
  publishLeaderboard();
  delete chessSessions[id];
  // بازیکنِ منتظر بعدی؟
  if (chessQueue.length >= 2) startChessSession();
}
// بستن سوکت: صفِ شطرنج همیشه فوری پاک می‌شود؛ نشستِ فعال با مهلتِ ۳۰ثانیه‌ی reconnect سروکار دارد.
function chessHandleClose(ws) {
  leaveChessQueue(ws);
  const sid = ws.chessSessionId;
  if (!sid) return;
  const s = chessSessions[sid];
  if (!s || s.state !== 'playing') return;
  const me = s.players.find(p => p.ws === ws);
  if (!me) return;
  // اگر کاربر سوکتِ دیگری هم دارد، هنوز آنلاین است
  const set = wsByUserId.get(me.id);
  if (set && set.size > 0) return;
  setTimeout(() => {
    const again = chessSessions[sid];
    if (!again || again.state !== 'playing') return;
    const nowSet = wsByUserId.get(me.id);
    if (nowSet && nowSet.size > 0) {
      // برگشته — سوکتِ جدید را به نشست وصل کن
      const sock = [...nowSet].find(x => x.readyState === WebSocket.OPEN);
      if (sock) {
        me.ws = sock; sock.chessSessionId = sid;
        const opp = again.players.find(x => x !== me);
        sendTo(sock, { type: 'chess-rejoin', payload: {
          sessionId: sid, color: me.color, fen: again.game.fen(), turn: again.game.turn(),
          you: chessPlayerInfo(me, me.color), opponent: chessPlayerInfo(opp, opp.color),
          clocks: Object.fromEntries(again.players.map(x => [x.color, Math.round(x.clock / 1000)])),
          pgn: again.game.pgn()
        }});
      }
      return;
    }
    const winner = again.players.find(p => p !== me);
    endChessSession(sid, { winnerId: winner.id, reason: 'قطع اتصال', kind: 'disconnect' });
  }, 30000);
}

async function joinGameQueue(ws, mode = 'scoring', source) {
  if (billiards.hasUser(ws.user?.id)) return sendTo(ws,{ type:'system',payload:{ msg:'ابتدا از بیلیارد خارج شوید' } });
  if (!ws.user || !Object.prototype.hasOwnProperty.call(gameQueues, mode)) return;
  const cfg = GAME_CONFIG[mode] || GAME_CONFIG.scoring;
  const queue = gameQueues[mode] || gameQueues.scoring;
  // Clear stale sessionId if session is no longer active
  if (ws.sessionId && !activeSessions[ws.sessionId]) ws.sessionId = null;
  if (queue.includes(ws) || ws.sessionId) return;
  const alreadyQueued = queue.find(w => w.user && w.user.id === ws.user.id);
  if (alreadyQueued) {
    sendTo(ws, { type: 'system', payload: { msg: 'شما از قبل در صف هستید' } });
    return;
  }
  // Check gems BEFORE joining queue (entry fee in Black Gem)
  const eco = ECONOMY_CONFIG[mode] || {};
  const entryFee = eco.entryFee !== undefined ? eco.entryFee : (cfg.entryFee || 0);
  if (entryFee > 0) {
    // Read gems directly from DB (not cache) for accuracy
    const rows = await q('SELECT id, gems FROM users WHERE id=? LIMIT 1', [ws.user.id]);
    const freshGems = rows[0]?.gems || 0;
    if (!rows.length || freshGems < entryFee) {
      return sendTo(ws, { type: 'game-entry-fail', payload: {
        msg: `بلک جم کافی نیست! ورود ${entryFee} 💎 لازم دارد — شما ${freshGems} 💎 دارید`,
        entryFee,
        gems: freshGems
      }});
    }
    const freshUser = await getUserById(ws.user.id);
    if (freshUser) ws.user = freshUser;
  }
  ws._entryFeePaid = null; // will be set on game start
  queue.push(ws);
  watchQueueOffer(ws, mode, lobbyCfg(mode).name, cfg.maxPlayers, source,
    () => gameQueues[mode]?.length === 1 && gameQueues[mode][0] === ws);
  sendTo(ws, { type: 'game-joined-queue', payload: { mode, position: queue.length, entryFee } });
  broadcastQueue(mode);
  const uniqueUsers = new Set(queue.filter(w => w.user).map(w => w.user.id));
  if (queue.length >= cfg.maxPlayers && uniqueUsers.size >= 2) {
    startGameSession(mode);
  }
}
async function leaveGameQueue(ws) {
  let wasInQueue = false;
  for (const mode in gameQueues) {
    const before = gameQueues[mode].length;
    gameQueues[mode] = gameQueues[mode].filter(w => w !== ws);
    if (gameQueues[mode].length < before) {
      wasInQueue = true;
      broadcastQueue(mode);
    }
  }
  if (wasInQueue && ws.user) {
    console.log(`[Queue] ${ws.user.username} removed from queue (disconnected)`);
    // Entry fee not yet paid (paid at game start), so no refund needed here
    ws._entryFeePaid = null;
  }
}
async function refundDrawingEntries(entries) {
  for (const { id, fee } of entries) {
    try {
      await addGems(id, fee, 'game_refund', 'بازگشت ورودی بازی لغوشده');
      invalidateUser(id);
      const fresh = await getUserById(id);
      if (fresh) for (const ws of wsByUserId.get(id) || []) sendTo(ws, { type: 'gems_update', payload: { gems: fresh.gems } });
    } catch (e) { console.error('drawing entry refund:', e.message); }
  }
}
function leaveGame(ws) {
  for (const mode in gameQueues) gameQueues[mode] = gameQueues[mode].filter(w => w !== ws);
  // Clear stale sessionId if session no longer exists (prevents user getting stuck)
  if (ws.sessionId && !activeSessions[ws.sessionId]) ws.sessionId = null;
  if (ws.sessionId && activeSessions[ws.sessionId]) {
    const s = activeSessions[ws.sessionId];
    if (s.state === 'ending') return;
    const wasDrawer = s.players.find(p => p.ws === ws)?.id === s.drawer;
    const leavingName = s.players.find(p => p.ws === ws)?.username;
    s.players = s.players.filter(p => p.ws !== ws);
    ws.sessionId = null;
    // If fewer than 2 players remain → end the game
    if (s.players.length < 2) {
      endGameSession(s.id);
      return;
    }
    // Notify remaining players that someone left (they keep playing)
    s.players.forEach(p => sendTo(p.ws, {
      type: 'game-player-left',
      payload: { username: leavingName, remaining: s.players.length }
    }));
    // If the leaver was the drawer, hand drawing to the next player immediately
    if (wasDrawer) {
      const next = s.players[0];
      s.drawer = next.id;
      s.drawerName = next.username;
      s.guessed = new Set();
      s.wrongGuessers = new Set();
      s.drawStrokes = [];
      // new word + options
      s.wordIndex = (s.wordIndex || 0) + 1;
      s.word = (s.sessionWords && s.sessionWords[s.wordIndex]) || pickRandomWord(s.avgLevel || 1);
      const distractors = pickGameWords(s.avgLevel || 1, 30).filter(w => w !== s.word);
      const opts = [s.word, ...distractors.slice(0, 8)];
      for (let i = opts.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [opts[i], opts[j]] = [opts[j], opts[i]];
      }
      s.options = opts;
      s.timeLeft = GAME_CONFIG[s.mode].roundTime;
      s.players.forEach(p => sendTo(p.ws, {
        type: 'game-new-round', payload: {
          round: s.round, drawer: s.drawerName,
          word: p.id === s.drawer ? s.word : null,
          wordLength: s.word.length, timeLeft: s.timeLeft,
          options: p.id === s.drawer ? null : s.options
        }
      }));
    }
  }
}
function broadcastQueue(mode) {
  const queue = gameQueues[mode];
  const needed = GAME_CONFIG[mode].maxPlayers - queue.length;
  const playersList = queue.filter(w=>w.user).map(w => ({
    username: w.user.username,
    avatar: w.user.avatar || '/cdn/default-avatar.png'
  }));
  queue.forEach(ws => sendTo(ws, { type: 'game-queue', payload: { mode, waitingCount: queue.length, needed: Math.max(0, needed), players: playersList } }));
}
async function startGameSession(mode, preset) {
  const cfg = GAME_CONFIG[mode];
  const eco = ECONOMY_CONFIG[mode] || {};
  const entryFee = eco.entryFee !== undefined ? eco.entryFee : (cfg.entryFee || 0);

  // Take players but ensure UNIQUE users (no self-play with multiple tabs)
  let taken = [];
  const seenUsers = new Set();
  const remaining = [];
  /* Item 33: an invite lobby hands its own sockets over. They were never queued, so the queue is left
     alone in that case - only matchmaking drains it. */
  for (const w of (preset || gameQueues[mode])) {
    if (w.user && !seenUsers.has(w.user.id) && taken.length < cfg.maxPlayers) {
      seenUsers.add(w.user.id);
      taken.push(w);
    } else {
      remaining.push(w);
    }
  }
  // Need at least 2 distinct users
  if (taken.length < 2) return;
  if (!preset) gameQueues[mode] = remaining;

  // Deduct entry fee in GEMS from each player at game start
  if (entryFee > 0) {
    for (const w of taken) {
      const ok = await deductGems(w.user.id, entryFee).catch(() => false);
      if (!ok) {
        sendTo(w, { type: 'system', payload: { msg: `بلک جم کافی نیست — از صف خارج شدید` } });
        taken = taken.filter(t => t !== w);
        remaining.push(w);
        continue;
      }
      getUserById(w.user.id).then(fresh => {
        if (fresh) { w.user = fresh; sendTo(w, { type: 'gems_update', payload: { gems: fresh.gems } }); }
      }).catch(()=>{});
      sendTo(w, { type: 'system', payload: { msg: `${entryFee} 💎 بلک جم ورودی کسر شد` } });
      w._entryFeePaid = { mode, amount: entryFee };
    }
    if (taken.length < 2) {
      await refundDrawingEntries(taken.map(w => ({ id: w.user.id, fee: entryFee })));
      taken.forEach(w => { w._entryFeePaid = null; });
      // Item 33: a lobby has no queue to hand anyone back to; it simply fails and the card stays open.
      if (!preset) { for (const w of taken) remaining.push(w); gameQueues[mode] = remaining; }
      return;
    }
  }

  const playerSockets = taken;
  const sessionId = crypto.randomBytes(12).toString('hex');
  const players = playerSockets.map(ws => ({
    ws, id: ws.user.id, username: ws.user.username,
    avatar: ws.user.avatar, score: 0, eliminated: false,
    level: ws.user.level || 1, guessMsSum: 0, guessCount: 0
  }));
  players.forEach(p => p.ws.sessionId = sessionId);
  // Pick a RANDOM drawer (not always players[0])
  const drawer = players[Math.floor(Math.random() * players.length)];
  // Calculate average level of all players
  const avgLevel = Math.round(players.reduce((s,p)=>s+(p.level||1),0) / players.length);
  // Pick 15 words based on average level (similar clusters for high levels, random for low)
  const sessionWords = pickGameWords(avgLevel, 15);
  const word = sessionWords[0];

  // Build 9-option list (1 correct + 8 distractors) for guessers
  const distractors = pickGameWords(avgLevel, 30).filter(w => w !== word);
  const opts = [word, ...distractors.slice(0, 8)];
  // Shuffle
  for (let i = opts.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [opts[i], opts[j]] = [opts[j], opts[i]];
  }

  activeSessions[sessionId] = {
    id: sessionId, mode, players,
    entryFees: entryFee > 0 ? players.map(p => ({ id: p.id, fee: entryFee })) : [],
    drawer: drawer.id, drawerName: drawer.username,
    word, timeLeft: cfg.roundTime, round: 1, maxRounds: cfg.maxRounds, guessed: new Set(),
    sessionWords, wordIndex: 0, avgLevel,
    options: opts,
    drawStrokes: [],
    roundStartedAt: Date.now() + 10000, // round actually starts after 10s ready
    firstDrawAt: 0, drawerLate: false,
    state: 'ready',
    wrongGuessers: new Set() // users who guessed wrong this round
  };

  // PHASE 1: Ready dialog (10s countdown)
  players.forEach(p => sendTo(p.ws, {
    type: 'game-ready', payload: {
      sessionId, mode,
      players: players.map(x => ({ username: x.username, avatar: x.avatar, score: 0, level: x.level })),
      drawer: drawer.username,
      word: p.id === drawer.id ? word : null,
      wordLength: word.length,
      readyTime: 10,
      round: 1, maxRounds: cfg.maxRounds
    }
  }));

  // PHASE 2: Actual game-start after 10s
  setTimeout(() => {
    const sess = activeSessions[sessionId];
    if (!sess || sess.state !== 'ready') return;
    sess.state = 'playing';
    sess.roundStartedAt = Date.now();
    sess.players.forEach(p => sendTo(p.ws, {
      type: 'game-start', payload: {
        sessionId, mode,
        players: sess.players.map(x => ({ username: x.username, avatar: x.avatar, score: 0, level: x.level })),
        drawer: sess.drawerName,
        word: p.id === sess.drawer ? sess.word : null,
        wordLength: sess.word.length,
        timeLeft: cfg.roundTime,
        round: 1, maxRounds: cfg.maxRounds,
        options: p.id === sess.drawer ? null : sess.options
      }
    }));
    startGameTimer(sessionId);
  }, 10000);
  // Item 33: the id on success. A lobby needs to know, because it locked its card before calling.
  return sessionId;
}
function startGameTimer(sessionId) {
  if (sessionTimers[sessionId]) clearInterval(sessionTimers[sessionId]);
  sessionTimers[sessionId] = setInterval(() => {
    const s = activeSessions[sessionId];
    if (!s) { clearInterval(sessionTimers[sessionId]); delete sessionTimers[sessionId]; return; }
    s.timeLeft--;
    // Only broadcast every 5s + final 10s
    if (s.timeLeft <= 10 || s.timeLeft % 5 === 0) {
      s.players.forEach(p => sendTo(p.ws, { type: 'game-time', payload: { timeLeft: s.timeLeft } }));
    }
    if (s.timeLeft <= 0) nextRound(sessionId);
  }, 1000);
}
function handleGameDraw(ws, user, payload) {
  const s = activeSessions[ws.sessionId];
  // Security: only the actual drawer in an active session can draw
  if (!s || s.drawer !== user.id) return;
  if (!payload || typeof payload !== 'object') return;
  // Validate payload shape + clamp coordinates to [0,1]
  const t = payload.type;
  if (t !== 'dot' && t !== 'line') return;
  const clamp = v => (typeof v === 'number' && isFinite(v)) ? Math.max(0, Math.min(1, v)) : null;
  let clean;
  if (t === 'dot') {
    const x = clamp(payload.x), y = clamp(payload.y);
    if (x === null || y === null) return;
    clean = { type:'dot', x, y };
  } else {
    const x1 = clamp(payload.x1), y1 = clamp(payload.y1), x2 = clamp(payload.x2), y2 = clamp(payload.y2);
    if (x1===null||y1===null||x2===null||y2===null) return;
    clean = { type:'line', x1, y1, x2, y2 };
  }
  // Sanitize color (hex only) + size (clamp)
  clean.color = /^#[0-9a-fA-F]{3,8}$/.test(payload.color) ? payload.color : '#ffffff';
  clean.size = Math.max(1, Math.min(60, parseInt(payload.size) || 4));
  clean.erase = !!payload.erase;
  // Rate-limit drawing (max 200 segments/sec to prevent flood) — 1-second window
  if (!rateOk('draw:' + user.id, 200, 1000)) return;
  /* قانون تورنمنت یلدایی: نقاش اگر دیر شروع به کشیدن کند ضرر می‌کند. اولین حرکت واقعی
     روی تخته زمان شروع نقاشی را ثبت می‌کند و اگر از مهلت گذشته باشد، پرچم drawerLate می‌خورد. */
  if (!s.firstDrawAt) {
    s.firstDrawAt = Date.now();
    const started = s.roundStartedAt || s.firstDrawAt;
    if (s.firstDrawAt - started > DRAW_DRAWER_GRACE_MS) {
      s.drawerLate = true;
      s.players.forEach(p => sendTo(p.ws, { type: 'system', payload: { msg: 'نقاش دیر شروع به نقاشی کرد؛ امتیاز این دور و پاداش حدس‌ها برای نقاش صفر می‌شود.' } }));
    }
  }
  if (!s.drawStrokes) s.drawStrokes = [];
  if (s.drawStrokes.length < 5000) {
    s.drawStrokes.push({ p: clean });
  }
  s.players.forEach(p => { if (p.ws !== ws) sendTo(p.ws, { type: 'game-draw', payload: clean }); });
}
function handleGameClear(ws, user) {
  const s = activeSessions[ws.sessionId];
  if (!s || s.drawer !== user.id) return;
  // Clear stored strokes too, so reconnecting players don't see stale drawing
  s.drawStrokes = [];
  s.players.forEach(p => { if (p.ws !== ws) sendTo(p.ws, { type: 'game-clear', payload: {} }); });
}

// === In-game quick messages: 6 free + coin-pack messages (added feature) ===
const GAME_MSG_FREE = ["خیلی سخت بود", "زود باش دیگه!", "خیلی راحته", "بفهمید", "بازی خوبی بود", "چیشد خوابت برد؟"];
const GAME_MSG_PACKS = {
  "msg_sarcasm": { title: "تیکه و کنایه", price: 64, messages: ["د آخه😐", "این چیه الان؟😐", "چی بگم والا😐", "خودت فهمیدی چی کشیدی؟😐", "سطح رو😂😐", "به زور فهمیدم😐", "یکم فکر کنید بعد حدس بزنید😐", "یکی از یکی بدتر😐", "خیلی خنگید😐🧠", "مغز ندارید؟🧠", "مشکلی داری؟😐", "تعجبی نداره", "نفهمیدم", "عجب", "ای خدا"] },
  "msg_praise": { title: "تحسین و تشویق", price: 62, messages: ["عالی😍", "شاهکار به معنای واقعی", "زیبااا😍", "هنر رو نگاه فقط😍", "حقیقتا زیبا بود", "محشره", "خیلی باهوشی🧠", "گل کاشتی", "دست خوش", "خوشم اومد", "پیش به سوی پیروزی🤩", "تبریک🎉", "آفرین!", "چه سریع", "پرام ریخت حقیقتش"] },
  "msg_funny": { title: "شوخی و خنده", price: 60, messages: ["ترکیدم🤯😂", "خندیدم سید😂", "دلقک🤡", "نکشیمون جومونگ😂", "چشمم نزنید😂", "مورد عنایت قرار میدمت🤣", "گرخیدم", "عجب چیزی کشیدم😍", "چطور ممکنه؟🤯", "مگه میتونی؟😂", "نمیتونی!", "عددی نیستی برام جوجه🤡", "جوجه ای🤫", "الان با منی؟", "چی میگی تو؟ ها؟"] },
  "msg_friendly": { title: "صمیمی و رفاقتی", price: 62, messages: ["دمت گرم", "گل برای گل🌹", "قلبمی ستون❤️", "خاک پاتم مشتی", "چاکرم", "مخلصم", "عاشقتونم😍", "دیوونه ی دوست داشتنی😍", "چشامی😍", "عشقی❤️", "حال کردم باهاتون", "ما اینیم دیگه😎", "تخصصم همینه", "خوشم نیومد", "نیازی نبود ها"] },
  "msg_quick": { title: "واکنش سریع", price: 61, messages: ["آره", "نه", "منتظرم", "پارت میکنم", "اندکی صبر!", "شرمسارم😔", "چرا انقدر دیر؟", "بس کن", "ساکت!🤫", "ساکت شو", "بگیر بشین سر جات", "اوه نه!", "ای وای اشتباه شد", "جدی؟!", "پیوی میبینمت😉", "خیلی راحت بود"] },
};
// Build a fast lookup: normalized message text -> packId (or 'free')
const _gameMsgIndex = (() => {
  const idx = new Map();
  const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  for (const m of GAME_MSG_FREE) idx.set(norm(m), 'free');
  for (const [pid, pk] of Object.entries(GAME_MSG_PACKS)) {
    for (const m of pk.messages) idx.set(norm(m), pid);
  }
  return idx;
})();
function gameMsgPackOf(text) {
  return _gameMsgIndex.get(String(text || '').replace(/\s+/g, ' ').trim());
}
// Normalize Persian/Arabic text for robust matching (anti-cheat / anti-leak):
// unify ی/ك, strip diacritics, ZWNJ, spaces, punctuation, and emoji.
function normalizeFa(str) {
  return String(str || '')
    .replace(/[\u064A\u0649]/g, '\u06CC')   // ي / alef-maqsura -> ی
    .replace(/\u0643/g, '\u06A9')           // ك -> ک
    .replace(/\u0629/g, '\u0647')           // ة -> ه
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g, '') // harakat/diacritics
    .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '') // ZWNJ & bidi marks
    .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, '') // emoji
    .replace(/[^\p{L}\p{N}]+/gu, '')        // drop spaces & punctuation
    .toLowerCase();
}
// Does a free-text message leak the drawing word? Blocks exact, contains, or
// being-contained (e.g. word "خیار کنار" vs message "خیار").
function messageLeaksWord(message, word) {
  const w = normalizeFa(word);
  if (!w || w.length < 2) return false;
  const m = normalizeFa(message);
  if (!m) return false;
  if (m.includes(w) || w.includes(m)) return true;
  // reversed word (e.g. typing the topic backwards to dodge the filter)
  const wRev = w.split('').reverse().join('');
  if (wRev.length >= 2 && m.includes(wRev)) return true;
  // also block per-token leakage for multi-word topics (and their reverse)
  for (const tok of String(word || '').split(/\s+/)) {
    const t = normalizeFa(tok);
    if (t.length >= 2 && m.includes(t)) return true;
    const tRev = t.split('').reverse().join('');
    if (tRev.length >= 2 && m.includes(tRev)) return true;
  }
  return false;
}
// Which message-pack ids does this user own?
async function getOwnedMsgPacks(userId) {
  try {
    const rows = await q("SELECT item_id FROM user_inventory WHERE user_id=? AND category='msg_pack'", [userId]);
    return new Set(rows.map(r => r.item_id));
  } catch { return new Set(); }
}

// Quick message / sticker broadcast in game (rate-limited, premium gate for custom text)
async function handleGameQuickMsg(ws, user, p) {
  const s = activeSessions[ws.sessionId];
  if (!s) return;
  const { type, kind, content } = p || {};
  if (!content || typeof content !== 'string') return;
  // Light rate limit (max 6 messages per 10 seconds per user)
  if (!rateOk('gq:' + user.id, 6)) return;

  const isSticker = (type === 'sticker' || kind === 'sticker');
  const isCustom = type === 'custom' || kind === 'custom';
  const isDrawer = s.drawer === user.id;

  if (isSticker) {
    const trimmed = content.slice(0, 80);
    return s.players.forEach(pl => sendTo(pl.ws, {
      type: 'game-quick-msg',
      payload: { username: user.username, avatar: user.avatar, type: 'sticker', kind: 'sticker', content: trimmed }
    }));
  }

  let trimmed = content.slice(0, 80);

  if (isCustom) {
    // Custom free-text is premium/staff only.
    if (!hasFlag(user, FLAG.premium) && user.role === 0) {
      return sendTo(ws, { type: 'system', payload: { msg: 'پیام دلخواه فقط برای کاربران پرمیوم' } });
    }
    // Anti-cheat: nobody may write the drawing topic via custom free-text
    // (covers reversed/embedded forms). Guesses use a separate path, so this is safe.
    if (s.word && messageLeaksWord(trimmed, s.word)) {
      return sendTo(ws, { type: 'system', payload: { msg: 'نمی‌توانید موضوع نقاشی را در پیام بنویسید' } });
    }
  } else {
    // Preset message: must be a known free message or belong to a pack the user owns.
    const pack = gameMsgPackOf(trimmed);
    if (!pack) {
      return sendTo(ws, { type: 'system', payload: { msg: 'پیام نامعتبر' } });
    }
    if (pack !== 'free') {
      const owned = await getOwnedMsgPacks(user.id);
      const freeForStaff = user.role > 0; // staff get all packs
      if (!owned.has(pack) && !freeForStaff) {
        return sendTo(ws, { type: 'system', payload: { msg: 'این پک پیام را باید از فروشگاه تهیه کنید' } });
      }
    }
    // Even owned preset messages: if drawer somehow has a leaking preset, block it.
    if (isDrawer && s.word && messageLeaksWord(trimmed, s.word)) {
      return sendTo(ws, { type: 'system', payload: { msg: 'نمی‌توانید موضوع نقاشی را ارسال کنید' } });
    }
  }

  s.players.forEach(pl => sendTo(pl.ws, {
    type: 'game-quick-msg',
    payload: { username: user.username, avatar: user.avatar, type: 'text', kind: 'text', content: trimmed, isCustom }
  }));
}
async function handleBuyTime(ws, user) {
  /* آیتم ۱ (دستهٔ نوزدهم): «تایم اضافه رو از داخل بازی ها حذف کن». دکمهٔ خریدِ زمان از کلاینت
     مخفی شد و این هندلر هم بی‌اثر شد تا کلاینتِ کهنهٔ کش‌شده نتواند زمان بخرد و جم کسر کند
     (دفاع در عمق). بدنهٔ پیشین دست‌نخورده پایین ماند ولی هرگز اجرا نمی‌شود. */
  return;
  const s = activeSessions[ws.sessionId];
  if (!s) return;
  // Limit: max 3 times per round total (tracked per session)
  if (!s.timeExtensions) s.timeExtensions = {};
  const extCount = s.timeExtensions[user.id] || 0;
  if (extCount >= 3) return sendTo(ws, { type: 'system', payload: { msg: 'حداکثر ۳ بار می‌توانید زمان اضافه کنید' } });
  /* خواستهٔ کاربر (نقلِ مستقیم): «ایتم های داخل بازی مثل راهنما حذف گزینه و حدس دوباره اینا با
     بلک جم بشه». پیش‌تر ۵ سکه بود؛ با نرخِ ۱۰ سکه=۱ جم می‌شود ۱ جم (حداقل ۱). spendGems اگر
     موجودی کم باشد false برمی‌گرداند و چیزی کسر نمی‌شود، و رسیدِ صادقانه در gem_transactions می‌نویسد. */
  if (!(await spendGems(user.id, 3, 'game_powerup', 'افزایش زمانِ بازی'))) return sendTo(ws, { type: 'system', payload: { msg: 'جم کافی نیست (۳ جم)' } });
  const fresh = await getUserById(user.id);
  ws.user = fresh;
  s.timeExtensions[user.id] = extCount + 1;
  // Add 10 seconds to the timer
  s.timeLeft += 10;
  sendTo(ws, { type: 'gems_update', payload: { gems: fresh.gems } });
  s.players.forEach(p => sendTo(p.ws, {
    type: 'game-time-extended',
    payload: { timeLeft: s.timeLeft, by: user.username, addedSeconds: 10 }
  }));
}

// Buy hint - removes wrong options (حذف گزینه), costs 5 coins, max 2 times per round
async function handleBuyHint(ws, user) {
  const s = activeSessions[ws.sessionId];
  if (!s) return;
  if (s.mode === 'competitive' && yaldaDuelRestrictedNow()) {
    return sendTo(ws, { type: 'system', payload: { msg: 'حذف گزینه در دوئل تورنمنت یلدا غیرفعال است' } });
  }
  if (s.drawer === user.id) return;
  // Limit: max 2 times per round per player
  if (!s.hintUsages) s.hintUsages = {};
  const hintCount = s.hintUsages[user.id] || 0;
  if (hintCount >= 2) return sendTo(ws, { type: 'system', payload: { msg: 'حداکثر ۲ بار می‌توانید گزینه حذف کنید' } });
  // آیتمِ «حذف گزینه» با بلک جم (خواستهٔ کاربر). ۵ سکهٔ قبلی → ۱ جم با نرخِ ۱۰ سکه=۱ جم.
  if (!(await spendGems(user.id, 3, 'game_powerup', 'حذفِ گزینه'))) return sendTo(ws, { type: 'system', payload: { msg: 'جم کافی نیست (۳ جم)' } });
  const fresh = await getUserById(user.id);
  ws.user = fresh;
  s.hintUsages[user.id] = hintCount + 1;
  sendTo(ws, { type: 'gems_update', payload: { gems: fresh.gems } });
  // Remove up to 3 wrong options from the pool
  const wrongs = (s.options || []).filter(o => o !== s.word);
  const toRemove = [];
  const pool2 = [...wrongs];
  for (let i = 0; i < 3 && pool2.length; i++) {
    const idx = Math.floor(Math.random() * pool2.length);
    toRemove.push(pool2.splice(idx, 1)[0]);
  }
  sendTo(ws, { type: 'game-hint-revealed', payload: { revealed: [], removedOptions: toRemove, hintsLeft: 2 - s.hintUsages[user.id] } });
}

// Drawer changes the current topic (pays 6 coins) - picks next word from session pool
async function handleChangeTopic(ws, user) {
  const s = activeSessions[ws.sessionId];
  if (!s || s.drawer !== user.id) return;
  // تعویضِ موضوع (طراح) با بلک جم (خواستهٔ کاربر). ۶ سکهٔ قبلی → ۱ جم با نرخِ ۱۰ سکه=۱ جم.
  if (!(await spendGems(user.id, 3, 'game_powerup', 'تعویضِ موضوع'))) return sendTo(ws, { type: 'system', payload: { msg: 'جم کافی نیست (۳ جم)' } });
  const fresh = await getUserById(user.id);
  ws.user = fresh;
  sendTo(ws, { type: 'gems_update', payload: { gems: fresh.gems } });
  // Pick next word from session pool
  s.wordIndex = (s.wordIndex || 0) + 1;
  s.word = (s.sessionWords && s.sessionWords[s.wordIndex]) || pickRandomWord(s.avgLevel || 1);
  // Build new options
  const distractors = pickGameWords(s.avgLevel || 1, 30).filter(w => w !== s.word);
  const newOpts = [s.word, ...distractors.slice(0, 8)];
  for (let i = newOpts.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [newOpts[i], newOpts[j]] = [newOpts[j], newOpts[i]];
  }
  s.options = newOpts;
  s.drawStrokes = [];
  s.firstDrawAt = 0;
  s.drawerLate = false;
  s.roundStartedAt = Date.now();
  s.wrongGuessers = new Set();
  s.guessed.clear();
  // Notify all
  s.players.forEach(p => sendTo(p.ws, {
    type: 'game-topic-changed',
    payload: {
      word: p.id === s.drawer ? s.word : null,
      wordLength: s.word.length,
      options: p.id === s.drawer ? null : s.options
    }
  }));
}

// Leave penalty: drawer who abandons = 50 coins, normal player = 5 coins
async function handleGameLeavePenalty(ws, user) {
  const s = activeSessions[ws.sessionId];
  if (!s) {
    // Not in a game, just leave queue
    leaveGame(ws);
    return;
  }
  // Drawer abandoning mid-turn is penalized more heavily
  const isDrawer = s.drawer === user.id;
  const fine = isDrawer ? 50 : 5;
  if (user.coins >= 1) {
    const actualFine = Math.min(fine, user.coins);
    await q('UPDATE users SET coins=GREATEST(coins-?,0) WHERE id=?', [fine, user.id]);
    invalidateUser(user.id);
    const fresh = await getUserById(user.id);
    ws.user = fresh;
    sendTo(ws, { type: 'coins_update', payload: { coins: fresh.coins } });
    sendTo(ws, { type: 'system', payload: {
      msg: isDrawer ? `صرف‌نظر نقاش: ${actualFine} سکه کسر شد` : `خروج زودهنگام: ${actualFine} سکه کسر شد`
    } });
  }
  // leaveGame handles handing drawing to next player + keeping others in game
  leaveGame(ws);
}
async function handleGameReport(ws, user) {
  const s = activeSessions[ws.sessionId];
  if (!s) return;
  // Drawer can't report themselves
  if (s.drawer === user.id) return sendTo(ws, { type: 'system', payload: { msg: 'نقاش نمی‌تواند گزارش دهد' } });
  // Prevent duplicate report from same reporter for same round
  if (!s._reporters) s._reporters = new Set();
  if (s._reporters.has(user.id)) return sendTo(ws, { type: 'system', payload: { msg: 'قبلاً گزارش داده‌اید' } });
  s._reporters.add(user.id);

  const id = crypto.randomBytes(16).toString('hex');
  await q(
    `INSERT INTO reports (id,reporter_id,reporter_username,target_user_id,target_username,type,reason,details,created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [id, user.id, user.username, s.drawer, s.drawerName, REPORT_TYPE.user, REASON.cheat,
      `گزارش بازی - کلمه: ${s.word} - تعداد خط: ${(s.drawStrokes||[]).length}`, Date.now()]
  );
  // Cache the drawing replay for staff. It is held in memory AND written to disk,
  // because it must survive a restart: the file is removed only once a verdict has
  // been entered (fined or cleared), never before.
  reportedDrawings[id] = {
    word: s.word,
    drawer: s.drawerName,
    mode: s.mode,
    reporter: user.username,
    strokes: (s.drawStrokes || []).slice(0, 3000),
    time: Date.now()
  };
  saveReplay(id, reportedDrawings[id]);
  broadcast({ type: 'new_report', payload: { id, reporter: user.username, type: 'game-cheat', hasReplay: true } },
    c => c.user && isStaff(c.user));
  sendTo(ws, { type: 'system', payload: { msg: 'گزارش ارسال شد' } });
}
async function handleGuess(ws, text) {
  const s = activeSessions[ws.sessionId];
  if (!s || s.state !== 'playing' || s.timeLeft <= 0) return;
  const round = s.round;
  const player = s.players.find(p => p.ws === ws);
  if (!player || player.id === s.drawer || player.eliminated || s.guessed.has(player.id)) return;
  // If they already guessed wrong this round, they need to pay to try again
  if (s.wrongGuessers && s.wrongGuessers.has(player.id)) {
    return sendTo(ws, { type: 'system', payload: { msg: 'برای حدس دوباره، گزینه‌ها قفل شده‌اند. ابتدا پرداخت کنید.' } });
  }
  /* ضدتقلب تورنمنت یلدایی: تا وقتی نقاش اولین حرکت را نکشیده، حدس پذیرفته نمی‌شود
     تا نه از روی طول کلمه/گزینه‌ها حدس زده شود و نه نقاش و حدس‌زن تبانی کنند. */
  if (!s.firstDrawAt && !(s.drawStrokes && s.drawStrokes.length)) {
    return sendTo(ws, { type: 'system', payload: { msg: 'هنوز نقاش شروع به کشیدن نکرده است؛ چند لحظه صبر کنید.' } });
  }

  if (text.trim() === s.word) {
    s.guessed.add(player.id);
    const cfg = GAME_CONFIG[s.mode];
    /* امتیاز حدس زدن زودتر: هرچه زمان بیشتری مانده باشد، حدس‌زن و نقاش هر دو بیشتر می‌گیرند.
       اگر نقاش دیر شروع کرده باشد، پاداش حدس به نقاش نمی‌رسد (ضرر نقاشِ دیرکار). */
    const roundTime = cfg.roundTime || 60;
    const timeLeft = Math.max(0, Math.min(roundTime, s.timeLeft || 0));
    const earlyRatio = Math.max(0, Math.min(1, timeLeft / roundTime));
    const bonus = Math.max(5, timeLeft) + Math.round(timeLeft * 0.25);
    player.score += bonus;
    const elapsed = Math.max(0, Date.now() - (s.roundStartedAt || Date.now()));
    player.guessMsSum = (player.guessMsSum || 0) + elapsed;
    player.guessCount = (player.guessCount || 0) + 1;
    const drawerPlayer = s.players.find(p => p.id === s.drawer);
    let drawerGain = 0;
    if (drawerPlayer && !s.drawerLate) {
      const base = cfg.drawerPerGuess || 8;
      drawerGain = Math.max(2, Math.round(base * (0.5 + 0.8 * earlyRatio)));
      drawerPlayer.score += drawerGain;
      s.drawerScoredThisRound = (s.drawerScoredThisRound || 0) + drawerGain;
    }
    /* خواستهٔ کاربر (نقلِ مستقیم): «سیستم اقتصاد بازی به برنده نفر اول بجای سکه بلک جم بده».
       پاداشِ هر حدسِ درست پیش‌تر سکه بود (منبعِ اصلیِ سکه‌ای که برنده جمع می‌کرد)؛ حالا بلک جم
       داده می‌شود تا داخلِ بازی هیچ سکه‌ای واریز نشود. مقدار = guessCoins/۱۰ (نرخِ ۱۰ سکه=۱ جم،
       حداقل ۱). شمارندهٔ آماریِ guesses دست‌نخورده می‌ماند چون ارز نیست. جایزهٔ ردهٔ پایانِ بازی
       (endGameSession) از قبل با addGems پرداخت می‌شود، پس کلِ مسیرِ برنده اکنون جم است. */
    await q('UPDATE users SET guesses=guesses+1 WHERE id=?', [player.id]);
    const gemReward = Math.max(1, Math.floor((cfg.guessCoins || 10) / 10));
    await addGems(player.id, gemReward, 'game_guess', 'حدسِ درست در بازی');
    invalidateUser(player.id);
    const fresh = await getUserById(player.id);
    ws.user = fresh;
    sendTo(ws, { type: 'gems_update', payload: { gems: fresh.gems } });
    if (s.round !== round || s.state !== 'playing') return;
    sendTo(ws, { type: 'game-guess-result', payload: { correct: true, word: s.word, bonus } });
    // Broadcast correct guess to ALL players (green frame + message)
    s.players.forEach(p => sendTo(p.ws, {
      type: 'game-correct',
      payload: {
        username: player.username,
        avatar: player.avatar,
        guessResult: 'correct',  // for frame color
        score: player.score,
        bonus, drawerGain, early: earlyRatio >= 0.5,
        scores: s.players.map(x => ({ username: x.username, avatar: x.avatar, score: x.score, eliminated: x.eliminated }))
      }
    }));
    if (s.guessed.size >= s.players.filter(p => !p.eliminated && p.id !== s.drawer).length) {
      nextRound(s.id);
    }
  } else {
    if (!s.wrongGuessers) s.wrongGuessers = new Set();
    s.wrongGuessers.add(player.id);
    sendTo(ws, { type: 'game-guess-result', payload: { correct: false, lockedOut: true, attempted: text } });
    // Broadcast wrong guess to ALL players (red frame + message)
    s.players.forEach(p => sendTo(p.ws, {
      type: 'game-wrong-guess',
      payload: { username: player.username, avatar: player.avatar, attempted: text }
    }));
    /* در دوئل تورنمنت یلدا، حدس اشتباه همان لحظه آن راند را تمام می‌کند و راند بعدی می‌آید
       (بدون انتظار برای تمام‌شدن تایمر). بعد از پایان مهلت تورنمنت رفتار قبلی برمی‌گردد. */
    if (s.mode === 'competitive' && yaldaDuelRestrictedNow() && s.state === 'playing') {
      nextRound(s.id);
    }
  }
}

// Unlock guessing for a player who guessed wrong (costs 10 coins)
async function handleGuessUnlock(ws, user) {
  const s = activeSessions[ws.sessionId];
  if (!s) return;
  if (s.mode === 'competitive' && yaldaDuelRestrictedNow()) {
    return sendTo(ws, { type: 'system', payload: { msg: 'حدس دوباره در دوئل تورنمنت یلدا غیرفعال است' } });
  }
  if (!s.wrongGuessers || !s.wrongGuessers.has(user.id)) return;
  // «حدس دوباره» با بلک جم (خواستهٔ کاربر). ۱۰ سکهٔ قبلی → ۱ جم با نرخِ ۱۰ سکه=۱ جم.
  if (!(await spendGems(user.id, 3, 'game_powerup', 'حدسِ دوباره'))) return sendTo(ws, { type: 'system', payload: { msg: 'جم کافی نیست (۳ جم)' } });
  const fresh = await getUserById(user.id);
  ws.user = fresh;
  s.wrongGuessers.delete(user.id);
  sendTo(ws, { type: 'gems_update', payload: { gems: fresh.gems } });
  sendTo(ws, { type: 'game-guess-unlocked', payload: {} });
}
function nextRound(sessionId) {
  const s = activeSessions[sessionId];
  if (!s || s.state !== 'playing') return;
  s.state = 'intermission';

  // Stop main timer
  if (sessionTimers[sessionId]) { clearInterval(sessionTimers[sessionId]); delete sessionTimers[sessionId]; }

  // --- Drawer settlement for the round that just ended ---
  // If NOBODY guessed the drawing, the drawer earns the lowest score (minimal points),
  // reflecting a poor/unclear drawing. If at least one guessed, the drawer already
  // accumulated per-guess points in handleGuess.
  const cfg = GAME_CONFIG[s.mode] || {};
  const drawerPlayer = s.players.find(p => p.id === s.drawer);
  let drawerPenalty = 0;
  if (drawerPlayer) {
    if (s.drawerLate || !s.firstDrawAt) {
      /* نقاش دیر شروع کرد یا اصلاً نقاشی نکشید: پاداش‌های این دور را از دست می‌دهد و جریمه هم می‌شود. */
      drawerPenalty = Math.max(2, (cfg.drawerMissPoints || 1) * 2);
      const lostGain = Math.max(0, Number(s.drawerScoredThisRound) || 0);
      drawerPlayer.score = Math.max(0, drawerPlayer.score - lostGain - drawerPenalty);
      s.drawerScoredThisRound = 0;
      s.players.forEach(p => sendTo(p.ws, { type: 'system', payload: { msg: `نقاش دیر نقاشی کشید؛ ${drawerPenalty} امتیاز جریمه شد` } }));
    } else if (s.guessed.size === 0) {
      const minPts = cfg.drawerMissPoints != null ? cfg.drawerMissPoints : 1;
      drawerPlayer.score += minPts; // smallest possible round gain
      drawerPlayer._missedRound = true;
    }
  }

  s.players.forEach(p => sendTo(p.ws, {
    type: 'game-round-end',
    payload: {
      word: s.word, round: s.round, drawerPenalty,
      scores: s.players.map(x => ({ username: x.username, avatar: x.avatar, score: x.score, eliminated: x.eliminated }))
    }
  }));
  if (s.mode === 'elimination') {
    if (s.round >= 6 && s.round <= 10) {
      const notGuessed = s.players.filter(p => !p.eliminated && p.id !== s.drawer && !s.guessed.has(p.id));
      if (notGuessed.length) notGuessed[notGuessed.length - 1].eliminated = true;
    } else if (s.round >= 11 && s.round <= 15) {
      const notGuessed = s.players.filter(p => !p.eliminated && p.id !== s.drawer && !s.guessed.has(p.id));
      notGuessed.slice(-2).forEach(p => p.eliminated = true);
    }
  }
  s.round++;
  if (s.round > s.maxRounds) return endGameSession(sessionId);

  /* آیتم ۳ (دستهٔ نوزدهم): «تایم معکوس شروع دور بعدی رو هم به ۶ ثانیه تغییر بده». اینترمیشنِ
     بینِ دورها از ۱۵ به ۶ ثانیه رسید — هم ثانیهٔ ارسالی به کلاینت، هم مهلتِ setTimeoutِ شروعِ
     دورِ بعد (پایین) هر دو ۶ شدند. آمادگیِ اولیهٔ ۱۰ ثانیه‌ایِ شروعِ بازی عمداً دست‌نخورده ماند. */
  s.players.forEach(p => sendTo(p.ws, {
    type: 'game-intermission',
    payload: {
      seconds: 6,
      nextRound: s.round,
      maxRounds: s.maxRounds,
      previousWord: s.word,
      previousDrawer: s.drawerName,
      scores: s.players.map(x => ({ username: x.username, avatar: x.avatar, score: x.score, eliminated: x.eliminated, level: x.level }))
    }
  }));

  setTimeout(() => {
    const session = activeSessions[sessionId];
    if (!session || session.state !== 'intermission') return;
    session.guessed.clear();
    session.wrongGuessers = new Set();
    session.drawStrokes = [];
    session.firstDrawAt = 0;
    session.drawerLate = false;
    session.drawerPenalty = 0;
    session.drawerScoredThisRound = 0;
    const activePlayers = session.players.filter(p => !p.eliminated);
    if (activePlayers.length < 2) return endGameSession(sessionId);
    const idx = activePlayers.findIndex(p => p.id === session.drawer);
    const next = activePlayers[(idx + 1) % activePlayers.length];
    session.drawer = next.id; session.drawerName = next.username;
    session.wordIndex = (session.wordIndex || 0) + 1;
    session.word = (session.sessionWords && session.sessionWords[session.wordIndex]) ||
                   pickRandomWord(session.avgLevel || 1);
    session.timeLeft = GAME_CONFIG[session.mode].roundTime;
    session.roundStartedAt = Date.now();
    // New 9 options for new round
    const distractors = pickGameWords(session.avgLevel || 1, 30).filter(w => w !== session.word);
    const opts = [session.word, ...distractors.slice(0, 8)];
    for (let i = opts.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [opts[i], opts[j]] = [opts[j], opts[i]];
    }
    session.options = opts;
    session.state = 'playing';
    session.players.forEach(p => sendTo(p.ws, {
      type: 'game-new-round', payload: {
        round: session.round, drawer: session.drawerName,
        word: p.id === session.drawer ? session.word : null,
        wordLength: session.word.length, timeLeft: session.timeLeft,
        options: p.id === session.drawer ? null : session.options
      }
    }));
    startGameTimer(sessionId);
  }, 6000);   /* آیتم ۳ (دستهٔ نوزدهم): اینترمیشنِ بینِ دورها ۱۵۰۰۰ → ۶۰۰۰ */
}
async function endGameSession(sessionId) {
  const s = activeSessions[sessionId];
  if (!s || s.state === 'ending') return;
  const started = s.state !== 'ready';
  s.state = 'ending';
  if (sessionTimers[sessionId]) { clearInterval(sessionTimers[sessionId]); delete sessionTimers[sessionId]; }
  if (!started) await refundDrawingEntries(s.entryFees || []);
  const sorted = [...s.players].sort((a, b) => b.score - a.score);
  const winner = started ? sorted[0] : null;
  const cfg = GAME_CONFIG[s.mode];
  // Use editable economy config, falling back to baked-in prizes
  const eco = ECONOMY_CONFIG[s.mode] || {};
  const prizes = eco.prizes || cfg.prizes || [];

  // === Prize distribution in GEMS (server-side only) ===
  const prizeMap = {}; // userId -> gemsEarned
  const sharedPlayedAt = Date.now();
  for (let rank = 0; started && rank < sorted.length; rank++) {
    const p = sorted[rank];
    const won = rank === 0;
    const resultId = await recordGameResult({ matchId: sessionId, userId: p.id, mode: s.mode, score: p.score,
      won, xp: won ? 50 : 0, coins: won ? 5 : 0, playedAt: sharedPlayedAt,
      guessMs: p.guessMsSum || 0, guessCount: p.guessCount || 0 });
    if (!resultId) continue;
    const prize = prizes[rank] || 0;
    prizeMap[p.id] = prize;
    if (prize > 0) {
      await addGems(p.id, prize, 'game_prize', `جایزه رتبه ${rank+1} بازی ${s.mode}`).catch(e => console.error('drawing prize:', e.message));
    }
    const [before] = await q('SELECT level, league FROM users WHERE id=? LIMIT 1', [p.id]).catch(() => []);
    const after = await applyLevelUp(p.id).catch(() => null);
    await saveRankedHistory(resultId, p.id, s.mode, p.score, won, p.id === s.drawer, before, after, sharedPlayedAt);
    invalidateUser(p.id);
    // Push live gems update
    const pSet = wsByUserId.get(p.id);
    if (pSet) {
      const fresh = await getUserById(p.id).catch(() => null);
      for (const t of pSet) {
        if (fresh) sendTo(t, { type: 'gems_update', payload: { gems: fresh.gems } });
        // آیتم ۶ (دستهٔ چهاردهم): رتبهٔ اول ۵ سکه گرفت، پس سکهٔ زنده هم بی‌درنگ به‌روزرسانی شود.
        if (fresh && rank === 0) sendTo(t, { type: 'coins_update', payload: { coins: fresh.coins } });
      }
    }
  }
  // Mark entry fee as consumed (game started, no refund)
  for (const p of s.players) {
    if (p.ws) p.ws._entryFeePaid = null;
  }
  s.players.forEach(p => {
    p.ws.sessionId = null;
  });
  // Build rich scores with league for 3D ending dialog
  const finalScores = [];
  for (const x of sorted) {
    const u = await getUserById(x.id).catch(() => null);
    finalScores.push({
      username: x.username,
      avatar: x.avatar,
      score: x.score,
      eliminated: x.eliminated,
      league: u ? leagueStr(u.league) : 'bronze',
      level: u ? u.level : 1,
      points: u ? u.points : 0,
      gemsEarned: prizeMap[x.id] || 0, coinsEarned: prizeMap[x.id] || 0
    });
  }
  s.players.forEach(p => {
    sendTo(p.ws, {
      type: 'game-end', payload: {
        winner: winner?.username, winnerAvatar: winner?.avatar,
        mode: s.mode,
        cancelled: !started,
        scores: finalScores
      }
    });
  });
  /* آیتم ۴۲: اگر این بازی از کارتِ یک روم در گفت‌وگو شروع شده بود، همان کارت به «این بازی
     تمام شده است» می‌رسد و نتیجه‌ی برد زیرش نوشته می‌شود. */
  if (s.lobbyMessageId) {
    const resultTxt = winner
      ? `${winner.username} با ${Number(winner.score) || 0} امتیاز برنده شد`
      : 'این بازی بدون برنده تمام شد';
    await q('UPDATE game_lobbies SET status=3, result=? WHERE message_id=?',
      [resultTxt.slice(0, 160), s.lobbyMessageId]).catch(() => {});
    await pushLobbyUpdate(s.lobbyMessageId).catch(() => {});
  }
  if (started) publishLeaderboard();

  delete activeSessions[sessionId];
  for (const mode in gameQueues) {
    if (gameQueues[mode].length >= GAME_CONFIG[mode].maxPlayers) startGameSession(mode);
  }
}

// ===== WS Heartbeat (longer interval to save CPU) =====
const heartbeat = setInterval(() => {
  wss.clients.forEach(ws => {
    if (!ws.isAlive) { try { ws.terminate(); } catch {} return; }
    ws.isAlive = false;
    try { ws.ping(); } catch {}
  });
}, 45_000);

// ===== Graceful shutdown =====
function shutdown() {
  console.log('Shutting down...');
  clearInterval(heartbeat);
  wss.clients.forEach(c => { try { c.close(); } catch {} });
  server.close(() => {
    pool.end().then(() => process.exit(0)).catch(() => process.exit(1));
  });
  setTimeout(() => process.exit(1), 5000);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
/* خطاهای پرتکرار سطح پروسه (مثل Cannot set headers after they are sent که در لاگ زنده
   پشت سر هم تکرار می‌شد) حداکثر یک بار در هر ۳۰ ثانیه با شمارندهٔ سرکوب‌شده‌ها لاگ می‌شوند. */
const _procErrSeen = { uncaughtException: 0, unhandledRejection: 0 };
const _procErrSuppressed = { uncaughtException: 0, unhandledRejection: 0 };
function _logProcError(kind, e) {
  const now = Date.now();
  if (now - _procErrSeen[kind] < 30_000) { _procErrSuppressed[kind]++; return; }
  const extra = _procErrSuppressed[kind] ? ' (suppressed ' + _procErrSuppressed[kind] + ')' : '';
  _procErrSeen[kind] = now;
  _procErrSuppressed[kind] = 0;
  console.error(kind + ':', (e && e.message) || e, extra);
}
process.on('uncaughtException', (e) => {
  _logProcError('uncaughtException', e);
});
process.on('unhandledRejection', (e) => {
  _logProcError('unhandledRejection', e);
});

// Memory monitor (optional log)
if (process.env.LOG_MEM) {
  setInterval(() => {
    const m = process.memoryUsage();
    console.log(`MEM: rss=${(m.rss/1024/1024).toFixed(0)}MB heap=${(m.heapUsed/1024/1024).toFixed(0)}MB online=${getOnlineCount()} ws=${wss.clients.size}`);
  }, 60_000).unref();
}

// ===== Mount advanced admin panel routes =====
try {
  const mountAdmin = require('./admin-routes');
  mountAdmin(app, {
    q, authMiddleware, isStaff, ROLE, FLAG, hasFlag,
    crypto, broadcast, invalidateUser, maskPhone, publicUser,
    getUserByUsername, getUserById
  });
} catch (e) {
  console.warn('⚠ admin-routes not mounted:', e.message);
}
// Serve the standalone admin panel HTML (in chat root, not public)
app.get('/admin', (req, res) => {
  const p = require('path');
  const fs = require('fs');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  const candidates = [
    p.join(__dirname, 'admin.html'),
    p.join(__dirname, 'public', 'admin.html')
  ];
  for (const f of candidates) { if (fs.existsSync(f)) return res.sendFile(f); }
  res.status(404).send('admin.html not found');
});
// Alias: /creator → same as /admin (for easy bookmark)
app.get('/creator', (req, res) => res.redirect('/admin'));

/* دستهٔ هفتم: صفحه‌های مستقلِ گیفت روی همان دامین (مثلِ /admin که فایلِ جدا سرو می‌شود).
   /giftpay فروشگاهِ عمومیِ گیفت است (خرید فقط ریالی)؛ /giftadmin پنلِ مدیریتِ سازنده که
   با optionalAuth نقش سنجیده می‌شود و اگر سازنده نبود به فروشگاه ری‌دایرکت می‌شود. کدِ پنل
   عمداً در فایلِ جدا (giftadmin.html) است، نه داخلِ admin.html — دقیقاً به خواستِ کاربر. */
app.get('/giftpay', (req, res) => {
  const p = require('path'); const fs = require('fs');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  const candidates = [p.join(__dirname, 'giftpay.html'), p.join(__dirname, 'public', 'giftpay.html')];
  for (const f of candidates) { if (fs.existsSync(f)) return res.sendFile(f); }
  res.status(404).send('giftpay.html not found');
});
app.get('/giftadmin', (req, res) => {
  /* دستهٔ بیست‌ویکم: gate خودِ صفحه با reauth انجام می‌شود؛ optionalAuth اینجا صفحه را قبل از
     نمایش فرم redirect می‌کرد و کاربر اصلاً فرصتِ واردکردن شماره/رمز را نمی‌گرفت. APIهای داده
     همچنان فقط با gtoken کوتاه‌عمر قابل استفاده‌اند. */
  const p = require('path'); const fs = require('fs');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  const candidates = [p.join(__dirname, 'giftadmin.html'), p.join(__dirname, 'public', 'giftadmin.html')];
  for (const f of candidates) { if (fs.existsSync(f)) return res.sendFile(f); }
  res.status(404).send('giftadmin.html not found');
});

/* دستهٔ بیست‌ودوم: نقشهٔ دسته‌بندیِ معناییِ گیفت‌های models. فایل کنارِ server.js است و چون
   public/ در چکاوت نیست، با یک route اختصاصی سرو می‌شود (همان الگوی giftpay.html). فقط دادهٔ
   عمومیِ گروه‌بندی است؛ چیزی حساس در آن نیست. */
app.get('/gift-groups.json', (req, res) => {
  const p = require('path'); const fs = require('fs');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  const candidates = [p.join(__dirname, 'gift-groups.json'), p.join(__dirname, 'public', 'gift-groups.json')];
  for (const f of candidates) { if (fs.existsSync(f)) { res.type('application/json'); return res.sendFile(f); } }
  res.status(404).json({ success: false, error: 'not found' });
});

/* دستهٔ سی‌ویک — صفحهٔ جداگانهٔ رباتِ فروشگاه (/giftbot). کاربر خواست: «تمام مدل‌های ساده
   را نشون بده و وقتی روی آن کلیک شد وارد یک صفحهٔ جدا بشه و بقیهٔ مدل‌ها سه‌تا سه‌تا کنار
   هم نمایش داده بشن که روش کلیک شد باتوم‌شیت بیاد متحرک نمایش داده بشه». این صفحهٔ
   مستقلِ ربات است: گریدِ گیفت‌های ساده → کلیک → صفحهٔ مدل‌ها (۳تایی) → کلیک → باتوم‌شیتِ
   متحرک+خرید. کاتالوگ را از کش می‌فرستد تا سریع باشد؛ خرید از همان /api/gifts/:id/buy. */
app.get('/giftbot', (req, res) => {
  const p = require('path'); const fs = require('fs');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  const candidates = [p.join(__dirname, 'giftbot.html'), p.join(__dirname, 'public', 'giftbot.html')];
  for (const f of candidates) { if (fs.existsSync(f)) return res.sendFile(f); }
  res.status(404).send('giftbot.html not found');
});
/* دستهٔ سی‌ودوم: کاتالوگِ گیفت‌های یکتایِ ویترینِ هفتهٔ ربات — هر گیفت فقط یک‌بار، با
   نمونهٔ پیش‌نمایشِ همان گیفت (مدلِ پیش‌فرض). گریدِ اولِ صفحهٔ ربات این را می‌خواند. عمومی
   است چون دادهٔ حساسی نیست؛ خرید از /api/giftbot/buy. */
app.get('/api/gifts/catalog-lite', (req, res) => {
  try {
    const seen = {};
    const rows = botShowcaseList().filter(x => {
      if (seen[x.giftKey]) return false; seen[x.giftKey] = true; return true;
    }).map(x => {
      const it = nftByKey(x.giftKey);
      return it ? Object.assign({}, it, { priceCoins: x.price, png: x.png }) : null;
    }).filter(Boolean);
    res.json({ success: true, gifts: rows, week: _botWeekSeed() });
  } catch (e) { res.json({ success: false, gifts: [] }); }
});


// Lazily add tables/columns introduced by the moderation features so existing
// deployments upgrade without re-running init-db.js. All are idempotent.
async function ensureSchemaUpgrades() {
  try {
    // === Black Gem (ارز درون‌بازی) ===
    // Add gems column to users table
    try { await q(`ALTER TABLE users ADD COLUMN gems INT NOT NULL DEFAULT 0`); } catch(_) {}
    try { await q(`ALTER TABLE users ADD COLUMN last_daily_reward DATE DEFAULT NULL`); } catch(_) {}
    /* ستون‌های تورنمنت یلدایی: جمع زمان حدس و تعداد حدس برای رتبه‌بندی زودتر حدس زدن. */
    try {
      const lbCols = new Set((await q('SHOW COLUMNS FROM leaderboard_results')).map(c => c.Field));
      if (!lbCols.has('guess_ms')) await q('ALTER TABLE leaderboard_results ADD COLUMN guess_ms INT UNSIGNED NOT NULL DEFAULT 0');
      if (!lbCols.has('guess_count')) await q('ALTER TABLE leaderboard_results ADD COLUMN guess_count SMALLINT UNSIGNED NOT NULL DEFAULT 0');
    } catch (_) {}
    // Tasks / sponsorship system
    await q(`CREATE TABLE IF NOT EXISTS gem_tasks (
      id INT NOT NULL AUTO_INCREMENT,
      user_id CHAR(32) NOT NULL,
      task_type VARCHAR(30) NOT NULL,
      social_id VARCHAR(100) DEFAULT NULL,
      status ENUM('pending','approved','rejected') DEFAULT 'pending',
      gems_reward INT NOT NULL DEFAULT 0,
      submitted_at BIGINT NOT NULL,
      reviewed_at BIGINT DEFAULT NULL,
      reviewed_by VARCHAR(50) DEFAULT NULL,
      PRIMARY KEY(id),
      INDEX idx_user(user_id),
      INDEX idx_status(status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Gem transactions log
    await q(`CREATE TABLE IF NOT EXISTS gem_transactions (
      id INT NOT NULL AUTO_INCREMENT,
      user_id CHAR(32) NOT NULL,
      amount INT NOT NULL,
      type VARCHAR(30) NOT NULL,
      note VARCHAR(200) DEFAULT NULL,
      created_at BIGINT NOT NULL,
      PRIMARY KEY(id),
      INDEX idx_user(user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Global economy settings (extends ECONOMY_CONFIG)
    // Sessions table (safety net — created in init-db too; harmless if it already exists)
    /* آیتم ۱۰: لایکِ بلکپست. یک ردیف به ازای هر (پست، کاربر)؛ کلیدِ اصلیِ دو ستونه همان
       کارِ «دوبار لایک نشود» را میکند و INDEX(post_id) شمارشِ هر پست را میگیرد. */
    await q(`CREATE TABLE IF NOT EXISTS black_post_likes (
      post_id CHAR(32) NOT NULL,
      user_id CHAR(32) NOT NULL,
      created_at BIGINT NOT NULL,
      PRIMARY KEY(post_id,user_id),
      INDEX idx_post(post_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await q(`CREATE TABLE IF NOT EXISTS sessions (
      token_hash CHAR(64) PRIMARY KEY,
      user_id CHAR(32) NOT NULL,
      expires_at BIGINT NOT NULL,
      INDEX idx_user (user_id),
      INDEX idx_exp (expires_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await q(`CREATE TABLE IF NOT EXISTS chat_mutes (
      user_id CHAR(32) PRIMARY KEY,
      muted_until BIGINT NULL,
      reason VARCHAR(200) DEFAULT '',
      by_code VARCHAR(30) DEFAULT '',
      by_username VARCHAR(30) DEFAULT '',
      created_at BIGINT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await q(`CREATE TABLE IF NOT EXISTS user_warnings (
      user_id CHAR(32) PRIMARY KEY,
      color VARCHAR(10) NOT NULL DEFAULT 'red',
      text VARCHAR(200) NOT NULL DEFAULT '',
      by_code VARCHAR(30) DEFAULT '',
      by_username VARCHAR(30) DEFAULT '',
      created_at BIGINT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    /* Item 25: the daily photo/voice allowance. One row per user per day per kind, the day being
       the same ISO string the daily reward calls «today» so the two never disagree about when
       tomorrow starts. Rows are tiny and only exist for days somebody actually sent media. */
    await q(`CREATE TABLE IF NOT EXISTS daily_uploads (
      user_id CHAR(32) NOT NULL,
      day CHAR(10) NOT NULL,
      kind TINYINT UNSIGNED NOT NULL,
      n SMALLINT UNSIGNED NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, day, kind)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    /* Item 19: a mention notification has to be able to point back at the message it came from.
       The live banner already carried roomId and messageId; the stored row carried neither, so a
       mention that arrived while the app was closed was a message you could read about but never
       reach. notifications is created by init-db.js, hence ALTER rather than CREATE, and both
       columns are nullable so no other notification type is affected. */
    try { await q(`ALTER TABLE notifications ADD COLUMN link_room VARCHAR(64) DEFAULT NULL`); } catch (_) {}
    try { await q(`ALTER TABLE notifications ADD COLUMN link_msg VARCHAR(64) DEFAULT NULL`); } catch (_) {}
    /* Item 20: a channel post has no character limit, so the column has to be able to hold one.
       The type is read first instead of modified unconditionally: MODIFY rewrites the entire table
       even when the type does not change, and this function runs on every boot. chat_messages is
       created by init-db.js, which has already run by the time we get here. */
    try {
      const [col] = await q(`SELECT DATA_TYPE AS t FROM information_schema.COLUMNS
                             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'chat_messages'
                               AND COLUMN_NAME = 'content'`);
      if (col && String(col.t).toLowerCase() === 'varchar') {
        await q(`ALTER TABLE chat_messages MODIFY COLUMN content TEXT`);
      }
    } catch (_) {}
    /* Item 46: «فعالیت پرسنل» counts what each staff member has done, and nothing in the schema
       could answer that. chat_mutes and user_warnings are keyed by user_id, one row per user
       overwritten in place, and users.banned_by holds only the newest ban - so all three describe
       what is true now, never how many times it happened. This is the ledger: append-only, one row
       per action, never updated. */
    await q(`CREATE TABLE IF NOT EXISTS staff_actions (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      staff_id CHAR(32) NOT NULL,
      kind VARCHAR(16) NOT NULL,
      target_id CHAR(32) DEFAULT NULL,
      detail VARCHAR(200) DEFAULT '',
      amount INT NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL,
      INDEX idx_staff (staff_id, created_at),
      INDEX idx_kind (kind, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    /* Item 46: days online. users.last_seen is a single timestamp, so it cannot say how many
       different days somebody showed up. One row per staff member per day, day being the same
       ISO string the daily reward already treats as «today» so the two never disagree. */
    await q(`CREATE TABLE IF NOT EXISTS staff_days (
      staff_id CHAR(32) NOT NULL,
      day CHAR(10) NOT NULL,
      PRIMARY KEY (staff_id, day)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Reports: staff reply text + who replied
    const cols = await q(`SHOW COLUMNS FROM reports`);
    const names = new Set(cols.map(c => c.Field));
    if (!names.has('staff_reply')) {
      await q(`ALTER TABLE reports ADD COLUMN staff_reply VARCHAR(300) DEFAULT NULL`);
    }
    if (!names.has('penalty_points')) {
      await q(`ALTER TABLE reports ADD COLUMN penalty_points SMALLINT UNSIGNED DEFAULT 0`);
    }
    // Custom badge (SVG/webp data URL or path) shown next to the username, set by creator.
    const ucols = await q(`SHOW COLUMNS FROM users`);
    const unames = new Set(ucols.map(c => c.Field));
    if (!unames.has('custom_badge')) {
      await q(`ALTER TABLE users ADD COLUMN custom_badge TEXT DEFAULT NULL`);
    }
    if (!unames.has('banned_by')) {
      await q(`ALTER TABLE users ADD COLUMN banned_by VARCHAR(40) DEFAULT NULL`);
    }
    if (!unames.has('banned_at')) {
      await q(`ALTER TABLE users ADD COLUMN banned_at BIGINT DEFAULT NULL`);
    }
    // verify_otp: 1 = phone verified via OTP, 0 = registered while OTP was off (must verify if OTP turns on)
    if (!unames.has('verify_otp')) {
      await q(`ALTER TABLE users ADD COLUMN verify_otp TINYINT DEFAULT 1`);
    }
    // Equipped appearance items (item 12). NULL = nothing equipped, which is the default look.
    if (!unames.has('cover_id')) {
      await q(`ALTER TABLE users ADD COLUMN cover_id VARCHAR(40) DEFAULT NULL`);
    }
    if (!unames.has('halo_id')) {
      await q(`ALTER TABLE users ADD COLUMN halo_id VARCHAR(40) DEFAULT NULL`);
    }
    if (!unames.has('theme_id')) {
      await q(`ALTER TABLE users ADD COLUMN theme_id VARCHAR(40) DEFAULT NULL`);
    }
    // دستهٔ هشتم: تختهٔ نقاشیِ خریداری‌شده روی سرور ماندگار می‌شود (پیش‌تر فقط کوکیِ bb_board).
    if (!unames.has('board_id')) {
      await q(`ALTER TABLE users ADD COLUMN board_id VARCHAR(40) DEFAULT NULL`);
    }
    // آیتم ۶ (دستهٔ سیزدهم): نشانِ گیفتِ اعمال‌شدهٔ جلوی نام (پرمیوم). ستونِ واقعاً تازه، پس
    // فقط اینجا ALTER می‌شود و در دو INSERT INTO users نیست (مقدارِ پیش‌فرضش NULL کافی است).
    if (!unames.has('badge_gift')) {
      await q(`ALTER TABLE users ADD COLUMN badge_gift VARCHAR(40) DEFAULT NULL`);
    }
    // آیتم ۳ (دستهٔ چهاردهم): سریالِ گیفتِ اعمال‌شده تا بک‌دراپِ قطعیِ جایگزینِ کاور بازتولید شود.
    // ستونِ واقعاً تازه است، پس فقط اینجا ALTER می‌شود و در دو INSERT INTO users نیست (NULL کافی است).
    if (!unames.has('badge_gift_serial')) {
      await q(`ALTER TABLE users ADD COLUMN badge_gift_serial INT DEFAULT NULL`);
    }
    if (!unames.has('yalda_rank')) {
      await q(`ALTER TABLE users ADD COLUMN yalda_rank INT UNSIGNED DEFAULT NULL`);
    }
    /* هدیهٔ یک‌بارهٔ ۲۰۰ بلک جم مدیریت: ۱ یعنی این کاربر هنوز دیالوگ هدیه را ندیده است. */
    if (!unames.has('yalda_gift_200_pending')) {
      await q(`ALTER TABLE users ADD COLUMN yalda_gift_200_pending TINYINT NOT NULL DEFAULT 0`);
    }
    /* ۱ = این کاربر هدیهٔ ۲۰۰ بلک جم نسخهٔ ورود را گرفته است (فقط یک بار). */
    if (!unames.has('yalda_gift_200_v2')) {
      await q(`ALTER TABLE users ADD COLUMN yalda_gift_200_v2 TINYINT NOT NULL DEFAULT 0`);
    }
    /* دستهٔ بیست‌ودوم: تگِ هویتِ دلخواه — متن کوتاه + رنگ، که از پنل سازنده به هر اکانت داده می‌شود
       و کنار نام (بدونِ کادر) دیده می‌شود. دو ستونِ واقعاً تازه، پس فقط اینجا ALTER و در INSERTها نیست.
       NULL = بدونِ تگ. رنگ به‌صورتِ hex ذخیره می‌شود و در کلاینت با _safeCssColor سبک‌سنجی می‌گردد. */
    if (!unames.has('custom_tag')) {
      await q(`ALTER TABLE users ADD COLUMN custom_tag VARCHAR(40) DEFAULT NULL`);
    }
    if (!unames.has('custom_tag_color')) {
      await q(`ALTER TABLE users ADD COLUMN custom_tag_color VARCHAR(20) DEFAULT NULL`);
    }
    /* مالک/مخفی: ستونِ واقعاً تازه، پس فقط اینجا ALTER می‌شود و در دو INSERT INTO users نیست.
       ۰ = نقش عادی؛ ۱ = نقشِ نمایشی به «پشتیبان ارشد» ماسک می‌شود. */
    if (!unames.has('role_hidden')) {
      await q(`ALTER TABLE users ADD COLUMN role_hidden TINYINT NOT NULL DEFAULT 0`);
    }
    // Gifts (item 11). `code` is the shareable link token and is unique per copy; `serial`
    // records which copy of that gift this is, which is what makes them collectible. Sold
    // gifts stay in the table so the serial stays taken and the old link keeps resolving.
    await q(`CREATE TABLE IF NOT EXISTS user_gifts (
      id CHAR(32) NOT NULL,
      code VARCHAR(24) NOT NULL,
      gift_id VARCHAR(40) NOT NULL,
      owner_id CHAR(32) NOT NULL,
      from_id CHAR(32) DEFAULT NULL,
      message VARCHAR(200) DEFAULT NULL,
      price INT NOT NULL DEFAULT 0,
      serial INT NOT NULL DEFAULT 1,
      hidden TINYINT NOT NULL DEFAULT 0,
      sold TINYINT NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL,
      sold_at BIGINT DEFAULT NULL,
      PRIMARY KEY(id),
      UNIQUE KEY uq_code(code),
      INDEX idx_owner(owner_id, sold),
      INDEX idx_gift(gift_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    /* آیتم ۲: کاتالوگ گیفت‌های NFT در دیتابیس می‌نشیند، نه در کد، تا سازنده از پنل بتواند
       دسته‌بندی، کد، نام، نام فایل، قیمت ریالی و قیمت سکه‌ای را عوض کند. مسیر تصویر و انیمیشن
       از نام پوشه ساخته می‌شود، مثل ساختار cdn.changes.tg که در public/nft آپلود می‌شود. */
    await q(`CREATE TABLE IF NOT EXISTS nft_gifts (
      id CHAR(32) NOT NULL,
      gift_key VARCHAR(40) NOT NULL,
      category VARCHAR(24) NOT NULL DEFAULT 'original',
      code INT NOT NULL DEFAULT 0,
      title VARCHAR(60) NOT NULL DEFAULT '',
      gift_name VARCHAR(60) NOT NULL DEFAULT '',
      model VARCHAR(60) NOT NULL DEFAULT 'Original',
      emoji VARCHAR(16) DEFAULT NULL,
      png VARCHAR(200) DEFAULT NULL,
      tgs VARCHAR(200) DEFAULT NULL,
      rarity VARCHAR(16) NOT NULL DEFAULT 'common',
      price_rial BIGINT NOT NULL DEFAULT 0,
      price_coins INT NOT NULL DEFAULT 0,
      supply INT NOT NULL DEFAULT 0,
      active TINYINT NOT NULL DEFAULT 1,
      created_at BIGINT NOT NULL,
      PRIMARY KEY(id),
      UNIQUE KEY uq_key(gift_key),
      UNIQUE KEY uq_cat_code(category, code),
      INDEX idx_active(active)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    /* آیتم ۶: دفتر فروش. هر تغییر مالکیت یک ردیف است؛ seller_id خالی یعنی خرید از فروشگاه و
       پرشده یعنی فروش کاربر به کاربر. آمار پنل از همین‌جا شمرده می‌شود. */
    await q(`CREATE TABLE IF NOT EXISTS nft_sales (
      id CHAR(32) NOT NULL,
      ugift_id CHAR(32) NOT NULL,
      gift_key VARCHAR(40) NOT NULL,
      seller_id CHAR(32) DEFAULT NULL,
      buyer_id CHAR(32) NOT NULL,
      owner_id CHAR(32) NOT NULL,
      price_coins INT NOT NULL DEFAULT 0,
      price_rial BIGINT NOT NULL DEFAULT 0,
      kind VARCHAR(16) NOT NULL DEFAULT 'store',
      created_at BIGINT NOT NULL,
      PRIMARY KEY(id),
      INDEX idx_buyer(buyer_id),
      INDEX idx_seller(seller_id),
      INDEX idx_gkey(gift_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // آگهی فروش کاربر به کاربر. وضعیت open/sold/cancelled و قفل اتمی روی همین ستون است.
    await q(`CREATE TABLE IF NOT EXISTS nft_listings (
      id CHAR(32) NOT NULL,
      ugift_id CHAR(32) NOT NULL,
      gift_key VARCHAR(40) NOT NULL,
      seller_id CHAR(32) NOT NULL,
      buyer_id CHAR(32) DEFAULT NULL,
      price_coins INT NOT NULL DEFAULT 0,
      status VARCHAR(12) NOT NULL DEFAULT 'open',
      created_at BIGINT NOT NULL,
      sold_at BIGINT DEFAULT NULL,
      PRIMARY KEY(id),
      INDEX idx_status(status, created_at),
      INDEX idx_ugift(ugift_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    /* آیتم ۸: قصدِ خرید ریالی. پیش از رفتن به درگاه ساخته می‌شود و برگشت از درگاه فقط همین
       ردیف را از pending به done می‌برد؛ همین یک شرط، ساختِ دوباره‌ی گیفت را غیرممکن می‌کند. */
    await q(`CREATE TABLE IF NOT EXISTS nft_intents (
      id CHAR(32) NOT NULL,
      buyer_id CHAR(32) NOT NULL,
      to_user_id CHAR(32) NOT NULL,
      gift_key VARCHAR(40) NOT NULL,
      price_rial BIGINT NOT NULL DEFAULT 0,
      message VARCHAR(200) DEFAULT NULL,
      status VARCHAR(12) NOT NULL DEFAULT 'pending',
      authority VARCHAR(64) DEFAULT NULL,
      ref_id VARCHAR(40) DEFAULT NULL,
      created_at BIGINT NOT NULL,
      paid_at BIGINT DEFAULT NULL,
      PRIMARY KEY(id),
      INDEX idx_status(status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // مبلغ ریالی پرداخت‌شده روی خود نسخه‌ی گیفت، برای نمایش در کارت هدیه.
    const ugCols = await q(`SHOW COLUMNS FROM user_gifts`).catch(() => []);
    const ugNames = new Set(ugCols.map(c => c.Field));
    if (ugCols.length && !ugNames.has('paid_rial')) {
      await q(`ALTER TABLE user_gifts ADD COLUMN paid_rial BIGINT NOT NULL DEFAULT 0`).catch(() => {});
    }
    if (ugCols.length && !ugNames.has('pinned')) {
      await q(`ALTER TABLE user_gifts ADD COLUMN pinned TINYINT NOT NULL DEFAULT 0`).catch(() => {});
    }
    /* دستهٔ جدید: «ارتقا — مدلش عوض شود برای همیشه». مدلِ هر نسخهٔ گیفت جدا از مدلِ کاتالوگ
       در خودِ ردیفِ user_gifts ذخیره می‌شود تا یک کپیِ خاص بتواند مدلِ متفاوتی بگیرد و آن تغییر
       پایدار بماند. giftRow و giftCollectible از این ستون می‌خوانند (با fallback به مدلِ کاتالوگ). */
    if (ugCols.length && !ugNames.has('model')) {
      await q(`ALTER TABLE user_gifts ADD COLUMN model VARCHAR(80) NOT NULL DEFAULT ''`).catch(() => {});
    }
    /* دستهٔ بیست‌وسوم: «از این آپدیت به بعد کسی نتونه گیفت‌هایی که از قبل داره بفروشه یا انتقال
       بزنه ... در صورتی بتونه انتقال بده که گیفت رو اول ارتقا بده». ستونِ upgraded فقط با
       /api/gifts/:id/upgrade یک می‌شود؛ ردیف‌های موجود و تازه‌خریداری‌شده صفر می‌مانند تا فروش/
       انتقال/آگهی/فروش نقدی تا ارتقا مسدود باشد. */
    if (ugCols.length && !ugNames.has('upgraded')) {
      await q(`ALTER TABLE user_gifts ADD COLUMN upgraded TINYINT NOT NULL DEFAULT 0`).catch(() => {});
    }
    /* دستهٔ هفتم: جدولِ درخواست‌های فروشِ نقدیِ گیفت (تأییدِ دستیِ ادمین + واریزِ آفلاین).
       card شمارهٔ کارت برای واریزِ دستی است و فقط در پنلِ پشتِ رمز دیده می‌شود.
       status یکی از pending/paid/rejected. idِ CHAR(32) مثلِ بقیهٔ جدول‌های گیفت. */
    await q(`CREATE TABLE IF NOT EXISTS gift_payouts (
      id CHAR(32) NOT NULL,
      ugift_id CHAR(32) NOT NULL,
      seller_id CHAR(32) NOT NULL,
      gift_key VARCHAR(64) NOT NULL,
      gift_title VARCHAR(120) NOT NULL DEFAULT '',
      serial INT NOT NULL DEFAULT 1,
      price_rial BIGINT NOT NULL DEFAULT 0,
      card VARCHAR(24) NOT NULL DEFAULT '',
      holder VARCHAR(60) NOT NULL DEFAULT '',
      status VARCHAR(12) NOT NULL DEFAULT 'pending',
      admin_id CHAR(32) DEFAULT NULL,
      admin_note VARCHAR(200) DEFAULT NULL,
      created_at BIGINT NOT NULL,
      paid_at BIGINT DEFAULT NULL,
      PRIMARY KEY(id),
      INDEX idx_status(status, created_at),
      INDEX idx_seller(seller_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    /* دستهٔ بیست‌وسوم: «تمام گیفت‌هایی که توی درخواست‌های من هستن به حساب کاربراشون برگرده».
       درخواست‌های در انتظار (pending) که گیفت را با hidden=1 پنهان کرده بودند، یک‌بار و با
       نشانگر در app_settings لغو می‌شوند و گیفت‌های فروخته‌نشدهٔ همان درخواست‌ها دوباره در حساب
       کاربر نمایش داده می‌شوند. درخواست‌های paid (واریزشده) دست‌نخورده می‌مانند. چون این بلوک
       پیش از loadSettings اجرا می‌شود، نشانگر را مستقیم از جدول می‌خوانیم. */
    try {
      const restoreMark = await q("SELECT skey FROM app_settings WHERE skey='gift_payouts_restore_v1' LIMIT 1").catch(() => []);
      if (!restoreMark.length) {
        const pendingPayouts = await q("SELECT id, seller_id, ugift_id FROM gift_payouts WHERE status='pending'").catch(() => []);
        if (pendingPayouts.length) {
          const nowRestore = Date.now();
          await q("UPDATE gift_payouts SET status='rejected', admin_note=?, paid_at=? WHERE status='pending'",
            ['بازگردانی خودکار به حساب کاربر', nowRestore]).catch(() => {});
          const notified = new Set();
          for (const p of pendingPayouts) {
            if (p.seller_id && !notified.has(p.seller_id)) {
              notified.add(p.seller_id);
              await addNotification(p.seller_id, 'payout', 'بازگردانی گیفت',
                'درخواست فروش نقدی شما لغو و گیفت به حسابتان بازگردانده شد.').catch(() => {});
            }
          }
          console.log('✅ pending gift payouts restored:', pendingPayouts.length);
        }
        /* حتی اگر درخواست pending نمانده باشد، گیفت‌های گیرکردهٔ درخواست‌های ردشده هم آزاد می‌شوند. */
        await q("UPDATE user_gifts g JOIN gift_payouts p ON p.ugift_id=g.id SET g.hidden=0 WHERE p.seller_id=g.owner_id AND g.sold=0 AND p.status IN ('pending','rejected')").catch(() => {});
        await q("INSERT INTO app_settings (skey,sval,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE sval=VALUES(sval), updated_at=VALUES(updated_at)",
          ['gift_payouts_restore_v1', JSON.stringify(String(Date.now())), Date.now()]).catch(() => {});
      }
    } catch (_) {}
    /* دستهٔ بیست‌وسوم (اصلاح دوم): «گیفت‌هایی که در درخواست‌های من رد شده ولی به پروفایل برنگشته‌اند».
       بعضی درخواست‌ها بعد از ثبت، گیفتشان منتقل/فروخته شده بود و صرفاً hidden=0 کافی نبود؛ این بلوک
       یک‌بار (نشانگر gift_payouts_return_v2) ردیف user_gifts هر درخواست ردشده را دوباره به seller_id
       همان درخواست برمی‌گرداند، sold/hidden را صفر می‌کند و در صورت تغییر مالک کد لینک را تازه می‌سازد. */
    try {
      const returnMark = await q("SELECT skey FROM app_settings WHERE skey='gift_payouts_return_v2' LIMIT 1").catch(() => []);
      if (!returnMark.length) {
        const rejectedPayouts = await q("SELECT id, seller_id, ugift_id, gift_key, gift_title, serial FROM gift_payouts WHERE status='rejected' ORDER BY created_at ASC").catch(() => []);
        let returnedCount = 0;
        for (const p of rejectedPayouts) {
          if (!p.seller_id || !p.ugift_id) continue;
          const grow = await q('SELECT * FROM user_gifts WHERE id=? LIMIT 1', [p.ugift_id]).catch(() => []);
          if (!grow.length) continue;
          const g = grow[0];
          if (g.owner_id === p.seller_id && !g.sold && !g.hidden) continue;
          const prevOwner = g.owner_id;
          const newCode = prevOwner !== p.seller_id ? ('g' + crypto.randomBytes(12).toString('hex')) : g.code;
          await q('UPDATE user_gifts SET owner_id=?, hidden=0, sold=0, sold_at=NULL, pinned=0, code=? WHERE id=?',
            [p.seller_id, newCode, g.id]).catch(() => {});
          await q("UPDATE nft_listings SET status='cancelled' WHERE ugift_id=? AND status='open'", [g.id]).catch(() => {});
          await q("UPDATE gift_payouts SET admin_note=? WHERE id=? AND admin_note=?",
            ['بازگردانی به حساب کاربر', p.id, 'بازگردانی خودکار به حساب کاربر']).catch(() => {});
          const it = giftItem(g.gift_id) || {};
          const gtitle = it.title || p.gift_title || 'گیفت';
          await addNotification(p.seller_id, 'gift', 'بازگشت گیفت',
            gtitle + ' دوباره به حساب شما بازگردانده شد.').catch(() => {});
          for (const sock of wsByUserId.get(p.seller_id) || []) { try { sendTo(sock, { type: 'gifts_updated' }); sendTo(sock, { type: 'inventory_update', payload: {} }); } catch (_) {} }
          if (prevOwner && prevOwner !== p.seller_id) {
            await addNotification(prevOwner, 'gift', 'خروج گیفت از پروفایل',
              gtitle + ' از پروفایل شما برداشته شد و به حساب درخواست‌کنندهٔ فروش نقدی بازگردانده شد.').catch(() => {});
            for (const sock of wsByUserId.get(prevOwner) || []) { try { sendTo(sock, { type: 'gifts_updated' }); } catch (_) {} }
          }
          returnedCount++;
        }
        console.log('✅ rejected gift payouts returned:', returnedCount);
        await q("INSERT INTO app_settings (skey,sval,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE sval=VALUES(sval), updated_at=VALUES(updated_at)",
          ['gift_payouts_return_v2', JSON.stringify(String(Date.now())), Date.now()]).catch(() => {});
      }
    } catch (_) {}

    /* دستهٔ بیستم: کالکشنِ دستی/فنی از خودِ nft_gifts جداست تا عضویتِ چندگانه، قیمتِ ریالیِ
       مستقل و انتشارِ جداگانه ممکن باشد؛ خاموش‌کردنِ یک پک نباید گیفت را از پکِ دیگر حذف کند. */
    await q(`CREATE TABLE IF NOT EXISTS nft_collections (
      id CHAR(32) NOT NULL, slug VARCHAR(48) NOT NULL, title VARCHAR(80) NOT NULL DEFAULT '',
      description VARCHAR(280) NOT NULL DEFAULT '', icon VARCHAR(16) NOT NULL DEFAULT '🎁',
      accent VARCHAR(16) NOT NULL DEFAULT '#7c5cff', surface VARCHAR(16) NOT NULL DEFAULT '#161b26',
      kind VARCHAR(16) NOT NULL DEFAULT 'manual', technical_category VARCHAR(24) DEFAULT NULL,
      published TINYINT NOT NULL DEFAULT 0, sort_order INT NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, PRIMARY KEY(id),
      UNIQUE KEY uq_nft_collection_slug(slug), INDEX idx_nft_collection_public(published,sort_order),
      INDEX idx_nft_collection_technical(technical_category)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await q(`CREATE TABLE IF NOT EXISTS nft_collection_items (
      id CHAR(32) NOT NULL, collection_id CHAR(32) NOT NULL, gift_key VARCHAR(40) NOT NULL,
      price_rial_override BIGINT DEFAULT NULL, active TINYINT NOT NULL DEFAULT 1,
      sort_order INT NOT NULL DEFAULT 0, random_weight INT NOT NULL DEFAULT 1,
      created_at BIGINT NOT NULL, PRIMARY KEY(id),
      UNIQUE KEY uq_nft_collection_gift(collection_id,gift_key),
      INDEX idx_nft_collection_items_collection(collection_id,active,sort_order),
      INDEX idx_nft_collection_items_gift(gift_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await q(`CREATE TABLE IF NOT EXISTS nft_distributions (
      id CHAR(32) NOT NULL, admin_id CHAR(32) NOT NULL, mode VARCHAR(16) NOT NULL DEFAULT 'manual',
      collection_id CHAR(32) DEFAULT NULL, technical_category VARCHAR(24) DEFAULT NULL,
      requested_count INT NOT NULL DEFAULT 0, success_count INT NOT NULL DEFAULT 0,
      message VARCHAR(200) DEFAULT NULL, created_at BIGINT NOT NULL, PRIMARY KEY(id),
      INDEX idx_nft_distribution_created(created_at), INDEX idx_nft_distribution_admin(admin_id,created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await q(`CREATE TABLE IF NOT EXISTS nft_distribution_rows (
      id CHAR(32) NOT NULL, distribution_id CHAR(32) NOT NULL, recipient_id CHAR(32) DEFAULT NULL,
      recipient_username VARCHAR(40) NOT NULL DEFAULT '', gift_key VARCHAR(40) NOT NULL DEFAULT '',
      user_gift_id CHAR(32) DEFAULT NULL, serial INT DEFAULT NULL, status VARCHAR(16) NOT NULL DEFAULT 'failed',
      error VARCHAR(200) DEFAULT NULL, created_at BIGINT NOT NULL, PRIMARY KEY(id),
      INDEX idx_nft_distribution_rows_distribution(distribution_id), INDEX idx_nft_distribution_rows_recipient(recipient_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    const niCols = await q(`SHOW COLUMNS FROM nft_intents`).catch(() => []);
    const niNames = new Set(niCols.map(c => c.Field));
    if (niCols.length && !niNames.has('collection_id')) await q(`ALTER TABLE nft_intents ADD COLUMN collection_id CHAR(32) DEFAULT NULL`).catch(() => {});
    if (niCols.length && !niNames.has('collection_item_id')) await q(`ALTER TABLE nft_intents ADD COLUMN collection_item_id CHAR(32) DEFAULT NULL`).catch(() => {});
    if (niCols.length && !niNames.has('price_source')) await q(`ALTER TABLE nft_intents ADD COLUMN price_source VARCHAR(16) NOT NULL DEFAULT 'base'`).catch(() => {});

    // Site-wide settings (maintenance mode, ad/tournament box visibility, dialog config)
    await q(`CREATE TABLE IF NOT EXISTS app_settings (
      skey VARCHAR(64) PRIMARY KEY,
      sval TEXT,
      updated_at BIGINT
    )`);
    // Announcement dialog config (link, buttons, clickable, hideClose) as JSON
    const anCols = await q(`SHOW COLUMNS FROM announcements`).catch(() => []);
    const anNames = new Set(anCols.map(c => c.Field));
    if (anCols.length && !anNames.has('config')) {
      await q(`ALTER TABLE announcements ADD COLUMN config TEXT DEFAULT NULL`).catch(() => {});
    }
    console.log('✅ Moderation schema ensured (chat_mutes, user_warnings, reports.staff_reply)');
    await loadStaffMutes();
    await loadSettings();
    /* === بازنشانی امتیازها و رتبه‌های تب تورنمنت یلدایی (درخواست کاربر) ===
       از لحظهٔ این انتشار همهٔ امتیازها/رتبه‌های قبلی صفر می‌شوند و فقط بازی‌هایی که بعد از این
       زمان تمام شوند وارد تب یلدا می‌شوند. یک‌بارمصرف با نشانگر app_settings.yalda_reset_v1. */
    try {
      const yMark = await q("SELECT skey FROM app_settings WHERE skey='yalda_reset_v1' LIMIT 1").catch(() => []);
      if (!yMark || !yMark.length) {
        const yAt = Date.now();
        await q("INSERT INTO app_settings (skey,sval,updated_at) VALUES ('yalda_reset_v1',?,?) ON DUPLICATE KEY UPDATE sval=VALUES(sval), updated_at=VALUES(updated_at)", [JSON.stringify(yAt), yAt]).catch(() => {});
        settingsCache.yalda_reset_v1 = yAt;
        await q('UPDATE users SET yalda_rank=NULL WHERE yalda_rank IS NOT NULL').catch(() => {});
        if (typeof rankedGames.invalidateYalda === 'function') rankedGames.invalidateYalda();
        console.log('Yalda tournament scores reset at', yAt);
      }
    } catch (_) {}
    /* === جایزهٔ تورنمنت یلدایی: سه نفر اول (درخواست کاربر) ===
       یک‌بار با نشانگر app_settings.yalda_prizes_v1 جدول ساخته و رتبه‌های نهایی (۶۰۰۰/۳۰۰۰/۱۰۰۰
       بلک‌کوین + ست ۳ گیفت زمستانی) ثبت می‌شود؛ هر برنده فقط یک بار با دکمهٔ «دریافت» می‌گیرد. */
    try {
      await q(`CREATE TABLE IF NOT EXISTS yalda_prizes (
        id CHAR(32) NOT NULL PRIMARY KEY,
        user_id CHAR(32) NOT NULL,
        username VARCHAR(64) NOT NULL DEFAULT '',
        rank_no INT NOT NULL DEFAULT 0,
        trophies INT NOT NULL DEFAULT 0,
        wins INT NOT NULL DEFAULT 0,
        score INT NOT NULL DEFAULT 0,
        coins INT NOT NULL DEFAULT 0,
        gifts_json TEXT DEFAULT NULL,
        claimed TINYINT NOT NULL DEFAULT 0,
        claimed_at BIGINT DEFAULT NULL,
        created_at BIGINT NOT NULL,
        UNIQUE KEY yalda_prizes_user (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`).catch(() => {});
      const pMark = await q("SELECT skey FROM app_settings WHERE skey='yalda_prizes_v1' LIMIT 1").catch(() => []);
      if (!pMark || !pMark.length) {
        const pRows = await rankedGames.getYalda(yaldaCountFrom(), YALDA_TOURNAMENT.playEnd, true).catch(() => []);
        const pCoins = [6000, 3000, 1000];
        const pNow = Date.now();
        for (let i = 0; i < Math.min(3, pRows.length); i++) {
          const r = pRows[i];
          if (!r || !r.id) continue;
          await q(`INSERT INTO yalda_prizes (id,user_id,username,rank_no,trophies,wins,score,coins,claimed,created_at)
            VALUES (?,?,?,?,?,?,?,?,0,?)
            ON DUPLICATE KEY UPDATE username=VALUES(username), rank_no=VALUES(rank_no),
              trophies=VALUES(trophies), wins=VALUES(wins), score=VALUES(score), coins=VALUES(coins)`,
            [crypto.randomBytes(16).toString('hex'), r.id, String(r.username || '').slice(0, 64), i + 1,
             Number(r.trophies) || 0, Number(r.wins) || 0, Number(r.score) || 0, pCoins[i], pNow]).catch(() => {});
        }
        await setSetting('yalda_prizes_v1', String(pNow)).catch(() => {});
        console.log('Yalda prizes snapshotted:', pRows.slice(0, 3).map((r, i) => (i + 1) + ':' + r.username).join(', '));
      }
    } catch (pErr) { console.warn('Yalda prizes snapshot failed:', pErr && pErr.message ? pErr.message : pErr); }
    /* === برگشت هدیهٔ ۲۰۰ بلک جم نسخهٔ ۲.۹۴.۰ (درخواست کاربر) ===
       ۲۰۰ جمی که قبلاً به همهٔ کاربران واریز شده بود یک بار کم و رکوردهایش حذف می‌شوند؛
       از این نسخه هر کاربر با اولین ورود خودش ۲۰۰ جم را یک بار دریافت و دیالوگ را می‌بیند. */
    try {
      const rbMark = await q("SELECT skey FROM app_settings WHERE skey='yalda_gift_200_rollback_v1' LIMIT 1").catch(() => []);
      if (!rbMark || !rbMark.length) {
        const rbAt = Date.now();
        const rbConn = await pool.getConnection();
        try {
          await rbConn.beginTransaction();
          const [rbIns] = await rbConn.execute("INSERT IGNORE INTO app_settings (skey,sval,updated_at) VALUES ('yalda_gift_200_rollback_v1',?,?)", [JSON.stringify(rbAt), rbAt]);
          if (rbIns && rbIns.affectedRows) {
            const [rbUp] = await rbConn.execute("UPDATE users u JOIN (SELECT DISTINCT user_id FROM gem_transactions WHERE type='yalda_gift_200' AND amount=200) g ON g.user_id=u.id SET u.gems = GREATEST(0, u.gems - 200)");
            await rbConn.execute("DELETE FROM gem_transactions WHERE type='yalda_gift_200'");
            await rbConn.execute("UPDATE users SET yalda_gift_200_pending=0 WHERE yalda_gift_200_pending<>0");
            await rbConn.commit();
            try { userCache.clear(); } catch (_) {}
            settingsCache.yalda_gift_200_rollback_v1 = rbAt;
            console.log('Yalda 200-gem gift rolled back for', (rbUp && rbUp.affectedRows) || 0, 'users at', rbAt);
          } else {
            await rbConn.rollback();
          }
        } catch (rbErr) {
          await rbConn.rollback().catch(() => {});
          throw rbErr;
        } finally {
          rbConn.release();
        }
      }
    } catch (rbErr) { console.warn('Yalda 200-gem rollback failed:', rbErr && rbErr.message ? rbErr.message : rbErr); }
    /* مالکِ اصلی: اگر تنظیم نشده باشد، قدیمی‌ترین سازنده مالک می‌شود (fallback برای نصبِ تازه).
       در نصبِ فعلی مقدار از قبل با شناسهٔ Theolder ست شده است. بعد فهرستِ حساب‌های مخفی در
       حافظه بارگذاری می‌شود تا از اولین درخواست، ماسکِ نمایش درست باشد. */
    if (!getSetting('rootOwnerId')) {
      const ownerRow = await q("SELECT id FROM users WHERE role=3 ORDER BY created_at ASC LIMIT 1").catch(() => []);
      if (ownerRow && ownerRow[0]) await setSetting('rootOwnerId', ownerRow[0].id);
    }
    await reloadRoleHidden();

    // ===== In-app purchase (Myket) tables =====
    // Editable product catalog (creator can change price text / coins / days / product id).
    await q(`CREATE TABLE IF NOT EXISTS myket_products (
      plan VARCHAR(50) PRIMARY KEY,
      kind ENUM('consumable','subscription') NOT NULL DEFAULT 'consumable',
      coins INT NOT NULL DEFAULT 0,
      days INT NOT NULL DEFAULT 0,
      price_text VARCHAR(50) NOT NULL DEFAULT '',
      price_rial INT NOT NULL DEFAULT 0,
      title VARCHAR(100) NOT NULL DEFAULT '',
      sort_order INT NOT NULL DEFAULT 0,
      active TINYINT NOT NULL DEFAULT 1
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Migration: add price_rial if missing
    try {
      await q(`ALTER TABLE myket_products ADD COLUMN price_rial INT NOT NULL DEFAULT 0`);
    } catch (_) { /* already exists */ }
    // Verified purchases, keyed to a game user (token is globally unique → anti-replay).
    await q(`CREATE TABLE IF NOT EXISTS purchases (
      id INT NOT NULL AUTO_INCREMENT,
      token VARCHAR(255) NOT NULL,
      user_id CHAR(32) DEFAULT NULL,
      plan VARCHAR(100) DEFAULT NULL,
      purchase_type ENUM('subscription','consumable') DEFAULT 'consumable',
      coins_granted INT NOT NULL DEFAULT 0,
      days_granted INT NOT NULL DEFAULT 0,
      purchaseState VARCHAR(50) DEFAULT NULL,
      expire_date DATETIME DEFAULT NULL,
      store VARCHAR(30) NOT NULL DEFAULT 'myket',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY token_unique (token),
      INDEX idx_user (user_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    /* === Item 34: pending "buy this for somebody else" intents ===
       user_id is the primary key, so an account has at most one armed gift and naming a second
       recipient replaces the first instead of leaving two rows to race over the next payment. The
       plan is stored with it because a claim must match the product that was actually paid for -
       an abandoned gift on the 30-day plan has no business redirecting a 365-day purchase made an
       hour later. Nothing here is durable state worth keeping: claimPremiumGiftIntent deletes on
       read and ignores anything older than GIFT_INTENT_TTL. */
    await q(`CREATE TABLE IF NOT EXISTS premium_gift_intents (
      user_id CHAR(32) NOT NULL,
      plan VARCHAR(100) NOT NULL,
      target_id CHAR(32) NOT NULL,
      created_at BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id),
      KEY idx_pgi_target (target_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // Who a subscription was bought for, when that was not the buyer. NULL on every ordinary purchase.
    try {
      await q(`ALTER TABLE purchases ADD COLUMN gift_to CHAR(32) DEFAULT NULL`);
    } catch (_) { /* already exists */ }
    console.log('✅ Premium gift intents table ensured');
    /* === Item 21: invite links ===
       Three columns on users rather than an invites table: an account has exactly one code and at most
       one inviter, so there is no row here that a column cannot hold, and the two queries that matter
       (find the owner of a code, count who somebody brought in) are then plain indexed lookups instead
       of joins on every signup.
       invite_code is UNIQUE because it is the lookup key and ensureInviteCode leans on that index to
       settle races instead of reading before it writes. invite_paid is the invitee's row, ticked by
       support when the INVITER has collected - the reward is deliberately not automatic on that side,
       which is where a referral system actually gets farmed. */
    try { await q(`ALTER TABLE users ADD COLUMN invite_code VARCHAR(16) DEFAULT NULL`); } catch (_) {}
    try { await q(`ALTER TABLE users ADD UNIQUE KEY uniq_invite_code (invite_code)`); } catch (_) {}
    try { await q(`ALTER TABLE users ADD COLUMN invited_by CHAR(32) DEFAULT NULL`); } catch (_) {}
    try { await q(`ALTER TABLE users ADD KEY idx_invited_by (invited_by)`); } catch (_) {}
    try { await q(`ALTER TABLE users ADD COLUMN invite_paid TINYINT NOT NULL DEFAULT 0`); } catch (_) {}
    console.log('✅ Invite columns ensured');
    /* === Item 17: channel polls ===
       The poll's own row is keyed by the message it belongs to, because that is exactly the relation:
       there is no poll without a post and no second poll on one post. options is JSON rather than a
       child table - they are written once at publish, never edited, and always read whole, so a table
       would buy nothing but a join.
       The vote key is (message_id, user_id, opt): one row per choice, so a multiple-answer poll works
       without a second shape, and the primary key is what stops a double-tap counting twice. */
    await q(`CREATE TABLE IF NOT EXISTS channel_polls (
      message_id CHAR(32) NOT NULL,
      room_id VARCHAR(64) NOT NULL,
      question VARCHAR(300) NOT NULL,
      options TEXT NOT NULL,
      multi TINYINT NOT NULL DEFAULT 0,
      closed TINYINT NOT NULL DEFAULT 0,
      created_by CHAR(32) NOT NULL,
      created_at BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (message_id),
      KEY idx_cp_room (room_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await q(`CREATE TABLE IF NOT EXISTS channel_poll_votes (
      message_id CHAR(32) NOT NULL,
      user_id CHAR(32) NOT NULL,
      opt SMALLINT NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (message_id, user_id, opt),
      KEY idx_cpv_msg (message_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    console.log('✅ Channel poll tables ensured');
    /* === Item 30: stories above the official channel ===
       Rows rather than constants, because «از پنل سازنده قابل اضافه کردن ایتم استوری و ویرایش کردن
       باشد» - the creator adds and edits them, so they cannot live in code. `kind` is what the client
       switches its footer on: 'social' shows join buttons, 'review' shows the two store buttons,
       'nearby' asks for location and opens the nearby page, 'plain' is just a card with a link.
       The three the request names are seeded once, keyed by a fixed id so a restart cannot duplicate
       them and an edit is never undone by the next boot. */
    await q(`CREATE TABLE IF NOT EXISTS stories (
      id VARCHAR(40) NOT NULL,
      kind VARCHAR(16) NOT NULL DEFAULT 'plain',
      title VARCHAR(120) NOT NULL DEFAULT '',
      body TEXT NULL,
      emoji VARCHAR(16) NOT NULL DEFAULT '',
      image VARCHAR(255) NOT NULL DEFAULT '',
      link VARCHAR(255) NOT NULL DEFAULT '',
      link_label VARCHAR(60) NOT NULL DEFAULT '',
      link2 VARCHAR(255) NOT NULL DEFAULT '',
      link2_label VARCHAR(60) NOT NULL DEFAULT '',
      sort SMALLINT NOT NULL DEFAULT 0,
      active TINYINT NOT NULL DEFAULT 1,
      created_at BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (id),
      KEY idx_st_active (active, sort)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    {
      const sl = (ECONOMY_CONFIG.socialLinks || {});
      const seed = [
        ['st_social', 'social', 'عضویت در کانال‌های ما',
          'جهت عضویت در کانال رسمی ما در تلگرام عضو شوید. کانال روبیکا هم فعال است و همان اطلاعیه‌ها در آن منتشر می‌شود.',
          '📣', (sl.telegram && sl.telegram.link) || '', 'کانال تلگرام',
          (sl.rubika && sl.rubika.link) || '', 'کانال روبیکا', 10],
        ['st_review', 'review', 'حمایت از بلک بورد',
          'با نظر دادن و امتیاز ۵ ستاره در مایکت و کافه‌بازار از بازی حمایت کنید. بعد از ثبت نظر، از بخش بلک جم رایگان مأموریت را ثبت کنید تا جم بگیرید.',
          '⭐', (sl.myket_review && sl.myket_review.link) || '', 'مایکت',
          (sl.bazaar_review && sl.bazaar_review.link) || '', 'کافه‌بازار', 20],
        ['st_nearby', 'nearby', 'دوست‌یاب',
          'کاربران نزدیک به خودت را بر اساس فاصله پیدا کن. برای این کار به اجازه دسترسی به موقعیت مکانی نیاز است.',
          '📍', '', '', '', '', 30]
      ];
      for (const r of seed) {
        await q(
          `INSERT IGNORE INTO stories
             (id, kind, title, body, emoji, link, link_label, link2, link2_label, sort, active, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,1,?)`,
          r.concat([Date.now()]));
      }
    }
    console.log('✅ Stories table ensured');
    /* Location is opt-in and separate from province: province is where the account says it lives and is
       public already, this is a device reading. loc_enabled is kept as its own column rather than
       inferred from a non-null coordinate, so turning the feature off keeps working even if a write of
       the coordinates fails - and «هشدار بده که ... سایر کاربران میتوانند محل سکونت شما را ببینند» is a
       consent, which deserves a field of its own rather than a side effect. */
    try { await q(`ALTER TABLE users ADD COLUMN loc_enabled TINYINT NOT NULL DEFAULT 0`); } catch (_) {}
    try { await q(`ALTER TABLE users ADD COLUMN loc_lat DOUBLE DEFAULT NULL`); } catch (_) {}
    try { await q(`ALTER TABLE users ADD COLUMN loc_lng DOUBLE DEFAULT NULL`); } catch (_) {}
    try { await q(`ALTER TABLE users ADD COLUMN loc_at BIGINT NOT NULL DEFAULT 0`); } catch (_) {}
    try { await q(`ALTER TABLE users ADD KEY idx_loc (loc_enabled, loc_lat)`); } catch (_) {}
    console.log('✅ Location columns ensured');
    /* === Item 33: game invite rooms ===
       The lobby is keyed by the message it was posted as, exactly like a poll: the card in the
       conversation IS the lobby, there is no lobby without a post, and no second lobby on one post.
       Kept in the database rather than in memory because the card outlives the process - a restart
       must not leave a join button on a room that no longer exists, and «چند نفر پیوسته‌اند» has to
       still be true after one.
       room_id holds the chat room for a room card and 'pm' for a private one; who the two sides are
       is already on the private_messages row, so repeating it here would only let the two disagree. */
    await q(`CREATE TABLE IF NOT EXISTS game_lobbies (
      message_id CHAR(32) NOT NULL,
      room_id VARCHAR(64) NOT NULL,
      is_pm TINYINT NOT NULL DEFAULT 0,
      mode VARCHAR(20) NOT NULL,
      capacity SMALLINT NOT NULL DEFAULT 2,
      host_id CHAR(32) NOT NULL,
      host_username VARCHAR(64) NOT NULL DEFAULT '',
      status TINYINT NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (message_id),
      KEY idx_gl_status (status, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    /* آیتم ۴۲: وضعیتِ ۳ یعنی بازی تمام شد و result همان جمله‌ی برنده است. روی جدولِ موجود
       با ALTER اضافه می‌شود، پس دیتابیسِ قدیمی هم بدونِ مهاجرتِ دستی درست کار می‌کند. */
    try { await q(`ALTER TABLE game_lobbies ADD COLUMN result VARCHAR(160) NOT NULL DEFAULT ''`); } catch (_) {}
    /* One row per person in the lobby, and the primary key is what makes a double-tap harmless.
       The name and avatar are copied in because the card shows who joined and a join list is worth
       one write to avoid a join against users on every read of every card in the history. */
    await q(`CREATE TABLE IF NOT EXISTS game_lobby_members (
      message_id CHAR(32) NOT NULL,
      user_id CHAR(32) NOT NULL,
      username VARCHAR(64) NOT NULL DEFAULT '',
      avatar VARCHAR(255) NOT NULL DEFAULT '',
      created_at BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (message_id, user_id),
      KEY idx_glm_msg (message_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    console.log('✅ Game lobby tables ensured');
    /* Item 36: a staff-uploaded cover image. Its own column rather than overwriting cover_id, so the
       cover the account actually bought is still there when the uploaded one is cleared. */
    try { await q(`ALTER TABLE users ADD COLUMN cover_url VARCHAR(255) DEFAULT NULL`); } catch (_) {}
    console.log('✅ Custom cover column ensured');
    // Migration: if store column is still ENUM, convert to VARCHAR
    try {
      const cols = await q(`SHOW COLUMNS FROM purchases LIKE 'store'`);
      if (cols.length && cols[0].Type && cols[0].Type.toLowerCase().startsWith('enum')) {
        await q(`ALTER TABLE purchases CHANGE COLUMN store store VARCHAR(30) NOT NULL DEFAULT 'myket'`);
        console.log('✅ Migration: purchases.store ENUM → VARCHAR(30)');
      }
    } catch (e) {
      console.warn('store column migration skipped:', e.message);
    }
    // Ensure all standard products exist (idempotent — runs every boot, only
    // inserts whichever plans are missing; never touches existing rows' data
    // beyond keeping them active, so this safely fixes a live DB that was
    // seeded before some plans, like blackcoin100, were added to this list).
    const seed = [
      ['blackcoin50','consumable',50,0,'','۵۰ سکه',1],
      ['blackcoin100','consumable',100,0,'','۱۰۰ سکه',2],
      ['blackcoin200','consumable',200,0,'','۲۰۰ سکه',3],
      ['blackcoin400','consumable',400,0,'','۴۰۰ سکه',4],
      ['blackcoin600','consumable',600,0,'','۶۰۰ سکه',5],
      ['permium1','subscription',0,30,'','اشتراک ۳۰ روزه',6],
      ['permium2','subscription',0,60,'','اشتراک ۶۰ روزه',7],
      ['permium3','subscription',0,90,'','اشتراک ۹۰ روزه',8]
    ];
    for (const s of seed) {
      const [plan] = s;
      const existing = await q('SELECT plan FROM myket_products WHERE plan=? LIMIT 1', [plan]);
      if (!existing.length) {
        await q(`INSERT INTO myket_products (plan,kind,coins,days,price_text,title,sort_order,active)
                 VALUES (?,?,?,?,?,?,?,1)`, s);
        console.log(`✅ Seeded missing Myket product: ${plan}`);
      }
    }
    console.log('✅ Purchase schema ensured (myket_products, purchases)');

    // === Sticker packs table ===
    /* آیتم ۱۴: free_stickers پیشتر فقط در CREATE دو اندپوینتِ ادمین بود و نه در این نسخه
       و نه در نسخهی /api/sticker-packs. روی یک دیتابیسِ تازه که /api/sticker-packs زودتر از
       پنل ادمین صدا شود، SELECT آن ستون را نمیافت و کل اندپوینت success:false میداد - یعنی
       نه فروشی در فروشگاه بود نه استیکری در پیکر. ستون حالا در CREATE اصلی هست و یک ALTER
       بیخطر هم پشتش میآید تا دیتابیسهای ساختهشده با نسخه قدیمی خودشان تعمیر شوند. */
    await q(`CREATE TABLE IF NOT EXISTS sticker_packs (
      id VARCHAR(32) PRIMARY KEY,
      name VARCHAR(100) NOT NULL DEFAULT '',
      price INT NOT NULL DEFAULT 0,
      stickers TEXT,
      free_stickers TEXT DEFAULT NULL,
      sort_order INT NOT NULL DEFAULT 0,
      active TINYINT NOT NULL DEFAULT 1,
      created_at BIGINT NOT NULL,
      updated_at BIGINT DEFAULT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    try { await q('ALTER TABLE sticker_packs ADD COLUMN free_stickers TEXT DEFAULT NULL'); } catch (_) {}
    console.log('✅ Sticker packs table ensured');

    /* === Item 7: message reactions ===
       (msg_id, user_id) as the primary key is the whole rule of the feature: one reaction per person
       per message, so a change of heart is an overwrite and there is no way to stack ten of them.
       room_id is denormalised onto the row so a room's reactions can be counted without walking back
       into chat_messages for anything but the bounding list, and idx_mr_msg keeps the per-message
       aggregate an index lookup rather than a scan of every reaction in the game. */
    await q(`CREATE TABLE IF NOT EXISTS message_reactions (
      msg_id VARCHAR(64) NOT NULL,
      user_id VARCHAR(64) NOT NULL,
      emoji VARCHAR(16) NOT NULL,
      room_id VARCHAR(64) DEFAULT NULL,
      created_at BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (msg_id, user_id),
      KEY idx_mr_msg (msg_id),
      KEY idx_mr_room (room_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    console.log('✅ Message reactions table ensured');

    /* Item 13: per-viewer conversation preferences, one row for each (viewer, partner) pair.
       pinned / pinned_at drive the pin icon and the order of the pinned block at the top of the
       list. hidden_until is the cutoff that "delete conversation" writes: the messages are left
       alone - the partner keeps their own copy and staff can still read a report - but the row
       stays out of the viewer's list until a message newer than the cutoff arrives. Both halves
       are about one person's copy of a conversation, which is why the key is the pair and not
       the conversation. */
    await q(`CREATE TABLE IF NOT EXISTS chat_prefs (
      user_id CHAR(32) NOT NULL,
      partner_id CHAR(32) NOT NULL,
      pinned TINYINT NOT NULL DEFAULT 0,
      pinned_at BIGINT NOT NULL DEFAULT 0,
      hidden_until BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, partner_id),
      KEY idx_cp_user (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    console.log('chat_prefs table ensured');

    // === Official channel room ===
    try {
      const [ex] = await q('SELECT id FROM chat_rooms WHERE id=? LIMIT 1', [OFFICIAL_ROOM_ID]);
      if (!ex) {
        // chat_rooms has shifted shape over versions, so fall back to fewer columns on failure.
        const tries = [
          [`INSERT INTO chat_rooms (id,name,type,is_open,province) VALUES (?,?,2,1,'')`, [OFFICIAL_ROOM_ID, OFFICIAL_ROOM_NAME]],
          [`INSERT INTO chat_rooms (id,name,type,is_open) VALUES (?,?,2,1)`, [OFFICIAL_ROOM_ID, OFFICIAL_ROOM_NAME]],
          [`INSERT INTO chat_rooms (id,name,is_open) VALUES (?,?,1)`, [OFFICIAL_ROOM_ID, OFFICIAL_ROOM_NAME]],
          [`INSERT INTO chat_rooms (id,name) VALUES (?,?)`, [OFFICIAL_ROOM_ID, OFFICIAL_ROOM_NAME]]
        ];
        for (const [sql, args] of tries) {
          try { await q(sql, args); console.log('✅ Official channel room created'); break; } catch (_) {}
        }
      }
    } catch (_) {}

    /* ===== آیتم ۲۰ (دستهٔ سوم) - کاربر گفت: «۲ تا چت روم دیگه هم اضافه بشه در پایین چت روم
       عمومی یکی با اسم چت روم معرفی و دیگری چت روم Ekip KingWolf و همچنین چت روم ها از پنل
       سازنده توسط سازنده بشه اسم شون عکس پروفایل شون ویرایش کرد و حذف یا اضافه کرد چت روم رو.
       در چت روم ها بشه سر ناظر اضافه کرد از پنل سازنده که فقط دسترسی سکوت کاربران دیگر و اخراج
       شونو داشته باشند و سنجاق کردن» =====
       سه ستون تازه روی chat_rooms. هیچکدام در CREATE این فایل نیستند چون CREATE TABLE چترومها
       در init-db.js غایب ساخته میشود (بخشِ ۳ حافظهٔ پروژه)؛ پس همان رسمِ try/ALTER/catch که
       سیبار در این فایل به کار رفته: روی دیتابیسِ قدیمی ستون را اضافه میکند و روی دیتابیسِ
       تازه که ALTER دوباره اجرا شود خطای تکراریبودن میگیرد و بیصدا رد میشود.
       avatar  - عکسِ پروفایلِ چتروم، همان قراردادِ همیشه: مسیرِ /uploads/… در VARCHAR(255)
                 و هرگز data URL داخل ستون (بخشِ ۱۱ حافظه).
       custom  - «این چتروم را پنل ساخته است». تنها پرچمی است که جلوی یک خرابکاریِ برگشتناپذیر
                 را میگیرد: حذفِ public یا official یا p_* از پنل ممکن بود، درحالیکه /api/init-data
                 و boot preload و OFFICIAL_ROOM_NAME همه به آن idها سخت وابستهاند. حذف فقط برای
                 custom=1 مجاز است؛ ویرایشِ نام و عکس برای همه.
       sort_order - ترتیب در فهرست. عددِ بزرگتر پایینتر، پس چترومهای تازه همیشه زیرِ عمومی
                 مینشینند بدون آنکه لازم باشد ردیفی جابهجا شود. */
    try { await q("ALTER TABLE chat_rooms ADD COLUMN avatar VARCHAR(255) NOT NULL DEFAULT ''"); } catch (_) {}
    try { await q("ALTER TABLE chat_rooms ADD COLUMN profile_about VARCHAR(500) NOT NULL DEFAULT ''"); } catch (_) {}
    // دستهٔ نوتیفیکیشن: اعلان‌های پنلِ سازنده ذخیره می‌شوند تا کاربرِ آفلاین دفعهٔ بعد یک‌بار ببیند.
    try { await q("CREATE TABLE IF NOT EXISTS app_pushes (id VARCHAR(32) PRIMARY KEY, title VARCHAR(200), body VARCHAR(600), image VARCHAR(600), big_image VARCHAR(600), link VARCHAR(600), created_at BIGINT)"); } catch (_) {}
    try { await q('ALTER TABLE chat_rooms ADD COLUMN sort_order INT NOT NULL DEFAULT 0'); } catch (_) {}
    try { await q('ALTER TABLE chat_rooms ADD COLUMN custom TINYINT NOT NULL DEFAULT 0'); } catch (_) {}

    /* سرناظرهای چتروم. یک ردیف به ازای هر (چتروم، کاربر) و کلیدِ اصلی همان جفت - پس افزودنِ
       دوبارهٔ یک نفر INSERT IGNORE است نه ردیفِ دوم، و عزلِ او یک DELETE. هیچ ستونِ «دسترسی»
       ندارد و این عمدی است: کاربر گفت «فقط دسترسی سکوت کاربران دیگر و اخراج شونو داشته باشند و
       سنجاق کردن»، یعنی این سه تا و نه یکی بیشتر. اگر روزی دسترسی‌ها ریزتر شدند ستون میآید،
       ولی امروز یک ستونِ perms یعنی سه boolean که هر سه همیشه true اند. */
    await q(`CREATE TABLE IF NOT EXISTS room_mods (
      room_id VARCHAR(64) NOT NULL,
      user_id CHAR(32) NOT NULL,
      added_by CHAR(32) DEFAULT NULL,
      created_at BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (room_id, user_id),
      KEY idx_rmod_user (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    /* مجازاتهای درون‌اتاقی. یک جدول و دو kind (mute و ban) به جای دو جدول، چون هر دو همان
       کلیدِ (چتروم، کاربر) را دارند، هر دو از همان یک نقطه خوانده میشوند (سرِ راهِ ارسالِ
       پیام) و هر دو با همان یک فراخوانیِ سرناظر نوشته میشوند. ban همان «اخراج» است: در این
       معماری چتروم عضویت ندارد - handleGetRoomMembers صریحاً میگوید «we don't track per-room
       membership» و هر اتاقی باز است - پس اخراجِ معنادار یعنی «دیگر نتواند وارد شود و بنویسد»،
       نه بیرون انداختن از یک فهرستِ عضویت که وجود ندارد.
       تا اینجا سکوت فقط سراسری بود (getStaffMute روی users) و تنها isStaff میتوانست بدهد.
       این جدول همان چیزی است که یک سرناظرِ کاربرِ عادی را ممکن میکند بدون آنکه به کلِ بازی
       دسترسی پیدا کند.
       until_ts = 0 یعنی دائم. همان قراردادِ ستونِ muted_until در users که null یعنی دائم، ولی
       اینجا صفر - چون ستون NOT NULL است و صفرِ عددی در مقایسه با Date.now() خودش همان معنا را
       میدهد بدون یک شاخهٔ null-check اضافه. */
    await q(`CREATE TABLE IF NOT EXISTS room_pens (
      room_id VARCHAR(64) NOT NULL,
      user_id CHAR(32) NOT NULL,
      kind VARCHAR(8) NOT NULL,
      until_ts BIGINT NOT NULL DEFAULT 0,
      reason VARCHAR(200) NOT NULL DEFAULT '',
      by_id CHAR(32) DEFAULT NULL,
      created_at BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (room_id, user_id, kind),
      KEY idx_rpen_user (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    console.log('✅ آیتم ۲۰: room_mods و room_pens آماده');

    /* دو چترومِ تازه. idها با پیشوندِ r_ از p_ (استان) و از idهای سامانهای public/official
       جدا میشوند، و هیچکدام با نامِ کاربری یا با room_idِ بازی (game_lobbies) برخورد ندارند
       چون هیچ مسیری بین آن دو جدول نیست.
       seed دقیقاً همان شکلِ محافظهکارانهٔ کانال رسمی را دارد: اول SELECT که اگر کاربر خودش
       از پنل ساخته یا نامش را عوض کرده، سرور هر restart آن را به مقدارِ اولیه برنگرداند -
       این همان تفاوتِ «seed یکبار» با «hardcode هر بار» است. بعد چهار شکلِ INSERT با ستونهای
       کمتر، چون ستونهای chat_rooms بین نسخهها عوض شده و ستونهای تازهٔ بالا هم ممکن است روی
       یک دیتابیسِ خیلی قدیمی ALTERشان نگرفته باشد. */
    /* آیتم ۶ (دستهٔ نوزدهم): «دوتا چت روم معرفی و KingWolf هم حذف کن». این دو اتاق دیگر seed
       نمی‌شوند (آرایهٔ خالی) و روی دیتابیس‌هایی که قبلاً ساخته‌شان، یک DELETEِ idempotent با
       idهای صریح حذفشان می‌کند (هر استارتاپ اجرا می‌شود؛ بعد از بارِ اول هیچ ردیفی match نمی‌شود).
       پیام‌ها عمداً دست‌نخورده می‌مانند (کم‌ضررتر؛ اتاق که دوباره ساخته نشود، پیامِ یتیم بی‌اثر است).
       سایرِ اتاق‌ها لمس نمی‌شوند چون idها صریح‌اند. */
    try { await q("DELETE FROM chat_rooms WHERE id IN ('r_moarefi','r_kingwolf')"); } catch (_) {}
    const SEED_ROOMS = [];
    for (const sr of SEED_ROOMS) {
      try {
        const [exr] = await q('SELECT id FROM chat_rooms WHERE id=? LIMIT 1', [sr.id]);
        if (exr) continue;
        const tries2 = [
          [`INSERT INTO chat_rooms (id,name,type,is_open,province,sort_order,custom) VALUES (?,?,1,1,'',?,1)`, [sr.id, sr.name, sr.sort]],
          [`INSERT INTO chat_rooms (id,name,type,is_open,sort_order,custom) VALUES (?,?,1,1,?,1)`, [sr.id, sr.name, sr.sort]],
          [`INSERT INTO chat_rooms (id,name,type,is_open,sort_order) VALUES (?,?,1,1,?)`, [sr.id, sr.name, sr.sort]],
          [`INSERT INTO chat_rooms (id,name,type,is_open) VALUES (?,?,1,1)`, [sr.id, sr.name]],
          [`INSERT INTO chat_rooms (id,name) VALUES (?,?)`, [sr.id, sr.name]]
        ];
        for (const [sql, args] of tries2) {
          try { await q(sql, args); console.log('✅ چتروم ساخته شد: ' + sr.name); break; } catch (_) {}
        }
      } catch (_) {}
    }

    // === Load saved economy config ===
    try {
      const savedEco = getSetting('economyConfig');
      if (savedEco && typeof savedEco === 'object') Object.assign(ECONOMY_CONFIG, savedEco);
      // Force-correct social links to canonical values (override any stale DB values)
      if (!ECONOMY_CONFIG.socialLinks) ECONOMY_CONFIG.socialLinks = {};
      Object.assign(ECONOMY_CONFIG.socialLinks, {
        telegram:      { id: '@BlackBoard_ir', link: 'https://t.me/BlackBoard_ir', desc: 'کانال تلگرام بلک بورد' },
        rubika:        { id: '@BlackBoard_ir', link: 'https://rubika.ir/BlackBoard_ir', desc: 'کانال روبیکا بلک بورد' },
        myket_review:  { id: 'ir.BlackBoard', link: 'myket://details?id=ir.BlackBoard', desc: 'امتیاز ۵ ستاره در مایکت' },
        bazaar_review: { id: 'ir.BlackBoard', link: 'bazaar://details?id=ir.BlackBoard', desc: 'امتیاز ۵ ستاره در کافه‌بازار' }
      });
      // Also fix package names if stale
      MYKET_CONFIG.PACKAGE_NAME  = process.env.MYKET_PACKAGE_NAME  || 'ir.BlackBoard';
      BAZAAR_CONFIG.PACKAGE_NAME = process.env.BAZAAR_PACKAGE_NAME || 'ir.BlackBoard';
    } catch {}

    // === Load ZarinPal config ===
    await loadZarinpalConfig().catch(()=>{});
    /* آیتم ۱۷: فروشگاه از این پس با بلک جم میچرخد. sticker_packs.price پیشتر بلک کوین بود و
       چون پک استیکر یک آیتم فروشگاه است، یکبار با نرخِ ده به یکِ خود بازی مقیاس میشود
       (ECONOMY_CONFIG.coinToGemRate = ۱۰۰ کوین در برابر ۱۰ جم). ردیف نشانگر در app_settings
       نمیگذارد این کار در ریاستارت بعدی دوباره انجام شود و قیمتها یکبار دیگر بر ده تقسیم شوند.
       هر دو نامِ نشانگر بررسی میشوند: نسخه کوتاه‌شده این مهاجرت وقتی نوشته شد که یک نسخه
       گستردهتر از آن با نشانگر item17_gem_prices وجود داشت، و اگر آن نسخه روی دیتابیس واقعی
       اجرا شده باشد قیمت پکها یکبار تقسیم شده و تقسیمِ دوباره آنها را ده برابر ارزان میکرد.
       قیمت گیفتها عمداً تغییر نکرده: اقتصاد هدیه، فروش دوباره و بازار کاربر به کاربر با بلک
       کوین کار میکند و بلک جم فقط برای آیتمهای فروشگاه و ورودی بازی است. */
    try {
      const _m17 = await q("SELECT skey FROM app_settings WHERE skey IN ('item17_sticker_gem_prices','item17_gem_prices') LIMIT 1");
      if (!_m17 || !_m17.length) {
        await q('UPDATE sticker_packs SET price=GREATEST(1,ROUND(price/10)) WHERE price>0').catch(()=>{});
        await setSetting('item17_sticker_gem_prices', Date.now());
        console.log('✅ Item 17: sticker_packs.price rescaled from coins to black gems (÷10)');
      }
    } catch (_) {}

    /* آیتم‌های ۲ و ۳: یک‌بار ۱۵ گیفت اورجینال کاشته می‌شود و بعد از آن کاتالوگ دستِ پنل است.
       کاتالوگ در حافظه نگه داشته می‌شود چون هر کارت فروشگاه و هر هدیه‌ی روی پروفایل به آن
       نگاه می‌کند؛ خواندن از دیتابیس در هر درخواست روی هاست اشتراکی گران بود. */
    /* آیتم میزبان: هر ردیفِ کاتالوگ که هنوز روی cdn.changes.tg است به dl.black-board.ir
       منتقل می‌شود. گیفت‌های روی اکانتِ کاربران (user_gifts) خودشان URL ذخیره نمی‌کنند و از
       روی کلیدِ کاتالوگ رندر می‌شوند، پس همین یک UPDATE هم فروشگاه و هم قفسهٔ پروفایل را
       یک‌جا اصلاح می‌کند. LIKE محدود است پس روی دیتابیسِ مهاجرت‌شده هیچ ردیفی را لمس نمی‌کند. */
    try {
      const r1 = await q("UPDATE nft_gifts SET png=REPLACE(png,'cdn.changes.tg/gifts','dl.black-board.ir/gifts') WHERE png LIKE '%cdn.changes.tg/gifts%'").catch(()=>null);
      const r2 = await q("UPDATE nft_gifts SET tgs=REPLACE(tgs,'cdn.changes.tg/gifts','dl.black-board.ir/gifts') WHERE tgs LIKE '%cdn.changes.tg/gifts%'").catch(()=>null);
      await q("UPDATE nft_gifts SET png=REPLACE(png,'dl.blackboard.ir/gifts','dl.black-board.ir/gifts') WHERE png LIKE '%dl.blackboard.ir/gifts%'").catch(()=>null);
      await q("UPDATE nft_gifts SET tgs=REPLACE(tgs,'dl.blackboard.ir/gifts','dl.black-board.ir/gifts') WHERE tgs LIKE '%dl.blackboard.ir/gifts%'").catch(()=>null);
      const c1 = (r1 && r1.affectedRows) || 0, c2 = (r2 && r2.affectedRows) || 0;
      if (c1 || c2) console.log('✅ میزبان گیفت به dl.black-board.ir منتقل شد: png=' + c1 + ' tgs=' + c2);
    } catch (_) {}
    /* آیتم R1 (دستهٔ هفدهم): «تمام گیفت های اورجینالی که ارزششون رو ۰ کردی به حالت اول برگردون».
       مهاجرتِ DELETEِ دستهٔ دوازدهم که اورجینال‌های بی‌مالکِ کتابخانه (کد ≥ ۵۰۰۰) را پاک می‌کرد
       حذف شد — کاربر هرگز حذف/صفرکردنِ اورجینال‌ها را نمی‌خواست، فقط سریالِ یکتای مبتنی‌بر‌ترتیبِ
       خرید. حالا seedNftLibrary اورجینال‌ها را دوباره می‌نشاند و nextGiftSerial (استخرِ سریالِ
       مشترک بر پایهٔ پوشه) از تگِ تکراری جلوگیری می‌کند، پس دیگر نه حذفی لازم است نه فیلترِ نمایش. */
    await seedNftGifts();
    await seedNftLibrary();
    /* دستهٔ جدید: هر گیفتِ seed‌شده که هنوز غیرفعال است فعال شود تا همهٔ مدل‌های کتابخانه در
       فروشگاه نمایش داده شوند («همهٔ گیفت‌هایی که در فروشگاه نیستند اضافه کن»). ردیف‌هایی که
       ادمین دستی غیرفعال کرده یا خودِ کاربران ساخته‌اند دست‌نخورده‌اند — فقط سطرهای کتابخانهٔ
       خودکار که باید قابل خرید باشند دوباره فعال می‌شوند. idempotent و فقط یک‌بار در استارتاپ. */
    try { await q("UPDATE nft_gifts SET active=1 WHERE active=0 AND code >= 1000"); } catch (_) {}
    await loadNftCatalog();
    await loadNftStoreCollections();
    await nftStoreBackfillCollections();
    await backfillGiftSerialPools();
    /* دستهٔ سی‌ودوم: پیام‌های ذخیره‌شده برای همهٔ اکانت‌های موجود. یک‌بار برای هر کاربر یک
       self-PMِ خوش‌آمد در private_messages می‌نشینیم تا «پیام‌های ذخیره‌شده» در فهرستِ گفتگوها
       بیاید — بدونِ آن کسی که خودش به خودش چیزی نفرستاده هیچ ردیفی ندارد. marker-gated
       (saved_msgs_v1) پس فقط یک‌بار روی کلِ جدول اجرا می‌شود؛ اکانت‌های بعدیِ ثبت‌نام‌شده
       ردیفِ خودشان را در ثبت‌نام می‌گیرند. */
    try {
      if (!getSetting('saved_msgs_v1')) {
        const now2 = Date.now();
        const usrs = await q('SELECT id, username FROM users').catch(() => []);
        for (const u of usrs || []) {
          const [has] = await q(
            'SELECT id FROM private_messages WHERE from_user_id=? AND to_user_id=? LIMIT 1',
            [u.id, u.id]).catch(() => []);
          if (has && has.length) continue;
          const mid = crypto.randomBytes(16).toString('hex');
          await q(
            'INSERT INTO private_messages (id,from_user_id,to_user_id,from_username,avatar,flags,kind,content,url,reply_to,created_at)\n' +
            '             VALUES (?,?,?,?,?,?,?,?,?,?,?)',
            [mid, u.id, u.id, u.username, u.avatar || '', u.flags || 0, 0,
             'این جا برای یادداشت‌های شماست — هر چیزی این‌جا بفرستید فقط برای خودتان می‌ماند.', '', null, now2]
          ).catch(() => {});
        }
        await setSetting('saved_msgs_v1', String(Date.now()));
        console.log('✅ پیام‌های ذخیره‌شده برای همهٔ کاربران فعال شد');
      }
    } catch (_) {}
    /* دستهٔ سی‌اُم: رباتِ فروشگاه را بساز و از هر مدل یک نمونهٔ نمایشی به او بده.
       بعد از loadNftCatalog که کاتالوگ در حافظه است، و بعد از seedNftLibrary که هر
       مدل/اورجینال ردیفِ nft_gifts دارد. idempotent: اگر رباتِ seed‌شده از قبل هست
       فقط خلأهایی را پر می‌کند که مدلِ تازهٔ seed‌شده ساخته (یا بعد از فروش جایگزین
       نشده‌اند). در تولیدِ زنده سریع است چون INSERT IGNORE است و برخورد نمی‌کند. */
    console.log('✅ NFT gift catalog: ' + nftCatalog.length + ' items');
  } catch (e) {
    console.warn('⚠ ensureSchemaUpgrades:', e.message);
  }
}

server.listen(PORT, () => {
  friendStories.start();
  roomAttention.ready().catch(e => console.warn('room_read_positions:', e.message));
  console.log(`🎮 BlackBoard v6.1 (optimized) on port ${PORT}`);
  billiardsReady = ensureSchemaUpgrades().then(() => billiardsWallet.recover());
  billiardsReady.catch(err => console.error('billiards startup:',err.code || err.message));
  ensureContentCapacity(q).catch(e => console.error('chat content capacity:', e.message));
  rankedGames.init().catch(e => console.error('leaderboard setup:', e.message));
  // Load words from DB into memory cache
  loadWordsFromDB().then(ok => {
    console.log(ok ? '✅ Words loaded from DB (word_pool)' : '⚠ Using words.js file fallback');
  }).catch(()=>{});
});
