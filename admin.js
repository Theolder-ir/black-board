/* ============================================================================
   Panel runtime. Everything is plain DOM + fetch: no framework, so the file can
   be dropped next to server.js and served straight from /admin.
   ========================================================================== */
'use strict';
const $ = id => document.getElementById(id);
const TOKEN_KEY = 'bb_admin_token';
const state = {
  token: localStorage.getItem(TOKEN_KEY) || '',
  me: null,
  sec: 'dash',
  users: { page: 1, pages: 1, q: '', filter: '' },
  purchases: { page: 1, pages: 1, q: '', store: '' },
  audit: { raw: null, filter: '', by: '', q: '' },
  economy: null,
  invites: null, // item 21: last /api/admin/invites payload, filtered client-side
  tasksStatus: 'pending',
  nftPanel: false, nft: { gifts: [], categories: [], stats: null, staff: [] }
};

/* ---------- helpers ---------- */
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
const FA = n => (Number(n) || 0).toLocaleString('fa-IR');
function when(ts) {
  if (!ts) return '—';
  const t = Number(ts); if (!t) return '—';
  const d = new Date(t < 1e12 ? t * 1000 : t);
  if (isNaN(d)) return '—';
  return d.toLocaleDateString('fa-IR') + ' ' + d.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
}
function ago(ts) {
  if (!ts) return '—';
  const s = Math.floor((Date.now() - Number(ts)) / 1000);
  if (s < 60) return 'همین حالا';
  if (s < 3600) return FA(Math.floor(s / 60)) + ' دقیقه پیش';
  if (s < 86400) return FA(Math.floor(s / 3600)) + ' ساعت پیش';
  if (s < 2592000) return FA(Math.floor(s / 86400)) + ' روز پیش';
  return when(ts);
}
function until(ts) { return ts ? when(ts) : 'دائمی'; }
const ROLE_FA = { user: 'کاربر', support: 'پشتیبان', senior: 'پشتیبان ارشد', moderator: 'ناظر', creator: 'سازنده' };

function toast(msg, kind) {
  const el = document.createElement('div');
  el.className = 'toast' + (kind ? ' ' + kind : '');
  el.textContent = msg;
  $('toasts').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 250); }, 3200);
}
const ok = m => toast(m, 'ok');
const bad = m => toast(m, 'bad');

/* Small avatar block reused by every list. Falls back to the first letter so a
   row never collapses when a user has no picture. */
function av(name, url, sub) {
  const pic = url && url !== 'null'
    ? '<img src="' + esc(url) + '" alt="' + esc((name || '؟').slice(0, 1)) + '" onerror="this.replaceWith(Object.assign(document.createElement(\'div\'),{className:\'ini\',textContent:this.alt||\'؟\'}))">'
    : '<div class="ini">' + esc((name || '؟').slice(0, 1)) + '</div>';
  return '<div class="u">' + pic + '<div class="nm"><b>' + esc(name || 'ناشناس') + '</b>' +
    (sub ? '<span>' + esc(sub) + '</span>' : '') + '</div></div>';
}
function roleTag(r, label) { return '<span class="tag ' + esc(r || 'user') + '">' + esc(label || ROLE_FA[r] || r || 'کاربر') + '</span>'; }

/* ---------- api ---------- */
async function api(path, opts) {
  opts = opts || {};
  const h = { 'Accept': 'application/json' };
  if (state.token) h.Authorization = 'Bearer ' + state.token;
  if (opts.body !== undefined && !(opts.body instanceof FormData)) {
    h['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(opts.body);
  }
  let r;
  try {
    r = await fetch(path, { method: opts.method || (opts.body ? 'POST' : 'GET'), headers: h, body: opts.body });
  } catch (e) {
    bad('ارتباط با سرور برقرار نشد');
    return { success: false, error: 'network' };
  }
  if (r.status === 401) { logout(true); return { success: false, error: 'unauthorized' }; }
  if (r.status === 403) return { success: false, error: 'forbidden', forbidden: true };
  let j = null;
  try { j = await r.json(); } catch (e) { j = { success: false, error: 'bad json' }; }
  return j || { success: false };
}
/* Wrapper for action buttons: surfaces the server's own Persian error text. */
async function act(path, body, okMsg) {
  const j = await api(path, body ? { body: body } : { method: 'POST' });
  if (j.success) { if (okMsg) ok(okMsg); return j; }
  bad(j.forbidden ? 'برای این کار دسترسی سازنده لازم است' : (j.error || 'انجام نشد'));
  return null;
}

/* ---------- auth ---------- */
$('login-form').addEventListener('submit', async function (e) {
  e.preventDefault();
  const phone = $('li-phone').value.trim().replace(/[^\d]/g, '');
  const pass = $('li-pass').value;
  const errEl = $('login-err');
  errEl.style.display = 'none';
  const btn = $('li-btn');
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span> در حال ورود…';
  try {
    const r = await fetch('/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: phone, password: pass })
    });
    const j = await r.json();
    if (!j.success) throw new Error(j.error || 'ورود ناموفق');
    state.token = j.token;
    localStorage.setItem(TOKEN_KEY, j.token);
    await boot();
  } catch (err) {
    errEl.textContent = err.message || 'ورود ناموفق';
    errEl.style.display = 'block';
  } finally {
    btn.disabled = false; btn.textContent = 'ورود به پنل';
  }
});

function logout(silent) {
  state.token = ''; state.me = null;
  localStorage.removeItem(TOKEN_KEY);
  $('shell').classList.remove('on');
  $('login').style.display = 'flex';
  if (!silent) toast('از پنل خارج شدید');
}
$('logout').onclick = function () { api('/api/auth/logout', { method: 'POST' }); logout(); };

/* Staff gate: /api/me is the only source of truth for the role, so a stale
   token or a demoted account can never keep the panel open. */
async function boot() {
  if (!state.token) { $('login').style.display = 'flex'; return; }
  const j = await api('/api/me');
  if (!j.success || !j.user) { logout(true); return; }
  state.me = j.user;
  const np = await api('/api/nft/catalog');
  state.nftPanel = !!(np && np.success && np.panel);
  /* دسترسیِ بخشِ استیکر: اگر کاربر در فهرستِ stickerStaffِ سرور باشد، GETِ sticker-packs
     برایش success برمی‌گرداند وگرنه 403. پس با همان probe تشخیص می‌دهیم — دقیقاً الگوی np.panel. */
  const sp = await api('/api/admin/sticker-packs');
  state.stickerPanel = !!(sp && sp.success);
  /* role = نقشِ نمایشی (برای حسابِ مخفی «پشتیبان ارشد»)، trueRole = نقشِ واقعی برای گیتِ منو. */
  const role = j.user.displayRole || j.user.role;
  const staffRole = ['support', 'senior', 'moderator', 'creator'].indexOf(role) !== -1;
  if (!staffRole && !state.nftPanel && !state.stickerPanel) {
    logout(true);
    $('login-err').textContent = 'این حساب دسترسی پرسنلی ندارد.';
    $('login-err').style.display = 'block';
    return;
  }
  $('login').style.display = 'none';
  $('shell').classList.add('on');
  $('me-name').textContent = j.user.username || '—';
  /* مالک با نقشِ creator همیشه «سازندهٔ اصلی» معرفی می‌شود؛ بقیه نقشِ خودشان. */
  const roleLabel = (j.user.isRootOwner && (j.user.trueRole || role) === 'creator')
    ? 'سازندهٔ اصلی' : (ROLE_FA[role] || role);
  $('me-role').textContent = roleLabel + (j.user.staffCode ? ' · کد ' + j.user.staffCode : '');
  if (j.user.avatar) $('me-av').src = j.user.avatar;
  applyRoleLocks();
  /* بخشِ اولیه: پرسنلِ کامل به داشبورد، میزبانِ NFT به nft، و میزبانِ استیکر به stickers —
     چون آن‌ها به‌جز همان یک بخش چیزی را نمی‌بینند. */
  go(staffRole ? 'dash' : (state.nftPanel ? 'nft' : 'stickers'));
  if (staffRole) pollBadges();
}
function isCreator() { return state.me && (state.me.trueRole || state.me.role) === 'creator'; }
function isSeniorSupport() { return state.me && (state.me.trueRole || state.me.role) === 'senior'; }
function canPanel() { return isCreator() || isSeniorSupport(); }
function canNftPanel() { return !!state.nftPanel || canPanel(); }
/* میزبانِ استیکر: سازنده/ارشد با canPanel، یا کاربری که سازنده در stickerStaff گذاشته. */
function canStickerPanel() { return !!state.stickerPanel || canPanel(); }

/* قفل بخش‌ها فقط برای راهنمایی رابط است؛ سرور هر درخواست را جداگانه کنترل می‌کند.
   آیتمِ دسترسیِ استیکر: کاربری که فقط میزبانِ استیکر است (نه پرسنلِ کامل، نه میزبانِ NFT)
   باید فقط برگهٔ استیکر را ببیند — بقیهٔ گزینه‌ها به‌جای قفل، کاملاً مخفی می‌شوند و
   او مستقیم به همان برگه می‌رود. */
function applyRoleLocks() {
  const creator = isCreator(), panel = canPanel(), nft = canNftPanel();
  const sticker = canStickerPanel();
  const staffRole = state.me && ['support','senior','moderator','creator'].indexOf(state.me.trueRole || state.me.role) !== -1;
  /* «فقط استیکر»: کاربری که stickerPanel دارد ولی نه نقشِ پرسنلی و نه پنلِ NFT —
     این حالت دقیقاً همان کاربری است که سازنده فقط برای استیکر تعیین کرده. */
  const stickerOnly = sticker && !staffRole && !nft;
  document.querySelectorAll('.nav-item').forEach(function (b) {
    /* برای «فقط استیکر» همهٔ برگه‌ها به‌جز استیکر کاملاً پنهان می‌شوند — او مستقیم
       به برگهٔ استیکر می‌رود و چیز دیگری را نمی‌بیند. */
    if (stickerOnly) { b.hidden = (b.dataset.sec !== 'stickers'); b.classList.remove('locked'); b.title=''; return; }
    b.hidden = false;   // بقیهٔ کاربران همهٔ برگه‌های مجازشان را می‌بینند
  });
  if (stickerOnly) return;   // در حالتِ «فقط استیکر» به قفلِ بخش‌ها نیازی نیست
  document.querySelectorAll('.nav-item[data-creator]').forEach(function (b) {
    const phones = b.dataset.sec === 'phone-export';
    if (phones) b.hidden = !creator;
    const allowed = phones ? creator : panel;
    b.classList.toggle('locked', !allowed);
    b.title = allowed ? '' : 'فقط سازنده و پشتیبان ارشد';
  });
  document.querySelectorAll('.nav-item[data-panel]').forEach(function (b) {
    b.classList.toggle('locked', !panel);
    b.title = panel ? '' : 'فقط سازنده و پشتیبان ارشد';
  });
  document.querySelectorAll('.nav-item[data-nft]').forEach(function (b) {
    b.classList.toggle('locked', !nft);
    b.title = nft ? '' : 'فقط سازنده، پشتیبان ارشد و پرسنل گیفت';
  });
  /* میزبانِ استیکر: همان الگوی nft — برای کاربری که سازنده در stickerStaff گذاشته. */
  document.querySelectorAll('.nav-item[data-sticker]').forEach(function (b) {
    b.classList.toggle('locked', !sticker);
    b.title = sticker ? '' : 'فقط سازنده، پشتیبان ارشد و پرسنل استیکر';
  });
  const rp = $('st-role');
  if (rp) rp.querySelectorAll('option[data-creator]').forEach(function (o) {
    o.hidden = !creator; o.disabled = !creator;
    if (!creator && rp.value === o.value) rp.value = 'support';
  });
}

/* ---------- navigation ---------- */
const TITLES = {
  dash: ['داشبورد', 'نمای کلی سیستم'],
  audit: ['فعالیت پرسنل', 'هر اقدامی که روی کاربران انجام شده'],
  reports: ['گزارش‌ها', 'بررسی و صدور حکم'],
  users: ['مدیریت کاربران', 'جستجو، ویرایش و اقدامات انتظامی'],
  staff: ['پرسنل و دسترسی', 'افزودن و عزل ناظر و پشتیبان'],
  'phone-export': ['خروجی شماره کاربران', 'گزارش دسته‌بندی‌شده کاربران غیرفعال'],
  notify: ['اعلان و پیام', 'ارسال پیام همگانی یا شخصی'],
  economy: ['اقتصاد بازی', 'ورودی، جوایز و نرخ تبدیل'],
  purchases: ['تراکنش‌ها', 'خریدهای مایکت، بازار و زرین‌پال'],
  invites: ['دعوت دوستان', 'کدهای دعوت، دعوت‌شده‌ها و تسویه هدیه'],
  products: ['محصولات فروشگاه', 'مدیریت پلن‌ها و قیمت‌ها'],
  tasks: ['مأموریت‌های جم', 'تأیید یا رد مأموریت کاربران'],
  settings: ['تنظیمات سایت', 'تعمیرات، نمایش بخش‌ها و درگاه'],
  stickers: ['استیکرها', 'پک‌ها و استیکرهای رایگان'],
  stories: ['استوری‌ها', 'استوری‌های بالای کانال رسمی'],
  nft: ['فروشگاه گیفت NFT', 'مدیریت کاتالوگ، فروش و دسترسی‌ها'],
  rooms: ['چترومها', 'ساخت، ویرایش، حذف و سرناظرها']
};
function noop() {}
function loaderFor(sec) {
  const map = {
    dash: loadDash, audit: loadAudit, reports: loadReports, users: loadUsers,
    staff: loadStaff, 'phone-export': loadPhoneExport, notify: loadNotify, economy: loadEconomy, purchases: loadPurchases,
    products: loadProducts, tasks: loadTasks, settings: loadSettings, stickers: loadStickers,
    invites: loadInvites, stories: loadStories, nft: loadNft,
    rooms: loadChatrooms
  };
  return map[sec] || noop;
}
function go(sec) {
  if (sec === 'phone-export' && !isCreator()) { bad('این بخش فقط برای سازنده است'); return; }
  const btn = document.querySelector('.nav-item[data-sec="' + sec + '"]');
  if (btn && btn.classList.contains('locked')) {
    bad(btn.dataset.nft ? 'این بخش فقط برای سازنده، پشتیبان ارشد و پرسنل گیفت است' :
      (btn.dataset.sticker ? 'این بخش فقط برای سازنده، پشتیبان ارشد و پرسنل استیکر است' :
      (btn.dataset.creator ? 'این بخش فقط برای سازنده است' : 'این بخش فقط برای سازنده و پشتیبان ارشد است')));
    return;
  }
  state.sec = sec;
  document.querySelectorAll('.sec').forEach(function (s) { s.hidden = s.id !== 'sec-' + sec; });
  document.querySelectorAll('.nav-item').forEach(function (b) { b.classList.toggle('on', b.dataset.sec === sec); });
  const t = TITLES[sec] || ['—', ''];
  $('sec-title').innerHTML = esc(t[0]) + ' <small>' + esc(t[1]) + '</small>';
  closeSide();
  window.scrollTo(0, 0);
  loaderFor(sec)();
}
document.querySelectorAll('.nav-item').forEach(function (b) { b.onclick = function () { go(b.dataset.sec); }; });
document.addEventListener('click', function (e) {
  const g = e.target.closest('[data-goto]');
  if (g) go(g.dataset.goto);
});
$('refresh').onclick = function () { loaderFor(state.sec)(); };
function openSide() { $('side').classList.add('open'); $('scrim').classList.add('on'); }
function closeSide() { $('side').classList.remove('open'); $('scrim').classList.remove('on'); }
$('burger').onclick = openSide;
$('scrim').onclick = closeSide;
document.querySelectorAll('[data-close]').forEach(function (b) {
  b.onclick = function () { b.closest('.ov').classList.remove('on'); };
});
document.querySelectorAll('.ov').forEach(function (o) {
  o.addEventListener('click', function (e) { if (e.target === o) o.classList.remove('on'); });
});
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') document.querySelectorAll('.ov.on').forEach(function (o) { o.classList.remove('on'); });
});

/* Pending-report badge in the sidebar, refreshed on a slow timer so new reports
   surface without the operator sitting on the reports tab. */
async function pollBadges() {
  const j = await api('/api/admin/stats');
  if (j && j.success && j.stats) {
    const n = j.stats.pendingReports || 0;
    const p = $('pill-reports');
    p.hidden = !n; p.textContent = FA(n);
  }
  setTimeout(pollBadges, 45000);
}

/* Reusable confirm/prompt modal. fields = [{key,label,type,value,ph}] */
function ask(title, fields, onOk, okLabel) {
  $('ask-title').textContent = title;
  const b = $('ask-body');
  b.innerHTML = (fields || []).map(function (f) {
    if (f.type === 'note') return '<p class="tiny muted" class="admin-js-style-1">' + esc(f.label) + '</p>';
    if (f.type === 'check') return '<label class="tiny" class="admin-js-style-2">' +
      '<input type="checkbox" data-k="' + esc(f.key) + '"' + (f.value ? ' checked' : '') + '> ' + esc(f.label) + '</label>';
    if (f.type === 'select') return '<div class="field"><label>' + esc(f.label) + '</label><select class="inp" data-k="' +
      esc(f.key) + '">' + (f.options || []).map(function (o) {
        return '<option value="' + esc(o[0]) + '"' + (o[0] === f.value ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
      }).join('') + '</select></div>';
    if (f.type === 'textarea') return '<div class="field"><label>' + esc(f.label) + '</label><textarea class="inp" data-k="' +
      esc(f.key) + '" placeholder="' + esc(f.ph || '') + '">' + esc(f.value || '') + '</textarea></div>';
    return '<div class="field"><label>' + esc(f.label) + '</label><input class="inp" type="' + esc(f.type || 'text') +
      '" data-k="' + esc(f.key) + '" value="' + esc(f.value == null ? '' : f.value) + '" placeholder="' + esc(f.ph || '') + '"></div>';
  }).join('');
  $('ask-ok').textContent = okLabel || 'تأیید';
  $('ask-ok').onclick = async function () {
    const out = {};
    b.querySelectorAll('[data-k]').forEach(function (el) {
      out[el.dataset.k] = el.type === 'checkbox' ? el.checked : el.value;
    });
    $('ov-ask').classList.remove('on');
    await onOk(out);
  };
  $('ov-ask').classList.add('on');
}

/* ============================== داشبورد ============================== */
async function loadDash() {
  const box = $('dash-stats');
  box.innerHTML = '<div class="loading"><span class="spin"></span></div>';
  /* /api/admin/dashboard is creator-only; support and moderators fall back to
     /api/admin/stats so the tab still shows something useful for them. */
  let s = null, staff = null;
  const d = await api('/api/admin/dashboard');
  if (d.success) { s = d.stats; staff = d.staff; }
  else {
    const b = await api('/api/admin/stats');
    if (b.success) s = {
      totalUsers: b.stats.totalUsers, online: b.stats.onlineCount, messages: b.stats.totalMessages,
      pendingReports: b.stats.pendingReports, banned: b.stats.bannedUsers, newToday: null
    };
  }
  if (!s) { box.innerHTML = '<div class="empty">آمار در دسترس نیست</div>'; return; }
  const cards = [
    ['کاربران کل', s.totalUsers, ''],
    ['آنلاین همین حالا', s.online, 'ok'],
    ['عضو جدید امروز', s.newToday, 'c2'],
    ['پیام‌های چت', s.messages, 'c2'],
    ['گزارش در انتظار', s.pendingReports, 'warn'],
    ['کاربران مسدود', s.banned, 'bad']
  ].filter(function (c) { return c[1] !== null && c[1] !== undefined; });
  box.innerHTML = cards.map(function (c) {
    return '<div class="stat ' + c[2] + '"><b>' + FA(c[1]) + '</b><span>' + esc(c[0]) + '</span></div>';
  }).join('');

  const sb = $('dash-staff');
  if (staff && staff.length) {
    $('dash-staff-n').textContent = FA(staff.length) + ' نفر';
    sb.innerHTML = staff.map(function (m) {
      return '<div class="kv"><span>' + av(m.username, null) + '</span><b>' + roleTag(m.role) +
        (m.code ? ' <span class="code">' + esc(m.code) + '</span>' : '') + '</b></div>';
    }).join('');
  } else {
    $('dash-staff-n').textContent = '';
    sb.innerHTML = '<div class="empty">' + (canPanel() ? 'پرسنلی ثبت نشده' : 'فقط سازنده و پشتیبان ارشد لیست پرسنل را می‌بینند') + '</div>';
  }

  const rb = $('dash-recent');
  if (!canPanel()) { rb.innerHTML = '<div class="empty">فقط سازنده و پشتیبان ارشد گزارش اقدامات را می‌بینند</div>'; return; }
  const log = await api('/api/admin/moderation-log');
  if (!log.success) { rb.innerHTML = '<div class="empty">در دسترس نیست</div>'; return; }
  state.audit.raw = log;
  const rows = flattenLog(log).slice(0, 6);
  rb.innerHTML = rows.length ? '<div class="tl">' + rows.map(tlRow).join('') + '</div>'
    : '<div class="empty">هنوز اقدامی ثبت نشده</div>';
}

/* ============================== فعالیت پرسنل ==============================
   The four moderation tables the server exposes are merged into one
   chronological feed so a creator can read staff conduct as a single story
   instead of four disconnected lists. Every row carries the target user, the
   acting staff member and their personnel code — that is the point of this
   section. */
const ACT_META = {
  ban:  { cls: 'ban',  label: 'مسدودسازی حساب', tag: 'bad' },
  mute: { cls: 'mute', label: 'محرومیت از چت',  tag: 'warn' },
  warn: { cls: 'warn', label: 'هشدار',          tag: 'info' },
  fine: { cls: 'fine', label: 'جریمه سکه',      tag: 'warn' }
};
function flattenLog(log) {
  const out = [];
  (log.banned || []).forEach(function (b) {
    out.push({ kind: 'ban', at: b.at, user: b.username, userId: b.id, avatar: b.avatar,
      by: b.by || '—', code: '', text: 'دلیل: ' + (b.reason || 'ثبت نشده') + ' — تا ' + until(b.until) });
  });
  (log.mutes || []).forEach(function (m) {
    out.push({ kind: 'mute', at: m.at, user: m.username, userId: m.userId, avatar: null,
      by: m.by || '—', code: m.byCode || '', text: 'دلیل: ' + (m.reason || 'ثبت نشده') + ' — تا ' + until(m.until) });
  });
  (log.warnings || []).forEach(function (w) {
    out.push({ kind: 'warn', at: w.at, user: w.username, userId: w.userId, avatar: null,
      by: w.by || '—', code: '', text: (w.color === 'red' ? '🔴 ' : '🟢 ') + (w.text || '') });
  });
  (log.penalties || []).forEach(function (p) {
    out.push({ kind: 'fine', at: p.at, user: p.username, userId: null, avatar: null,
      by: p.by || '—', code: '', text: FA(p.coins) + ' سکه کسر شد — گزارش ' + String(p.reportId || '').slice(0, 8) });
  });
  return out.sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
}
function tlRow(r) {
  const m = ACT_META[r.kind] || ACT_META.warn;
  const target = r.userId
    ? '<a href="#" data-uid="' + esc(r.userId) + '">' + esc(r.user || 'ناشناس') + '</a>'
    : esc(r.user || 'ناشناس');
  return '<div class="tl-row ' + m.cls + '"><div class="tl-body">' +
    '<div class="tl-top"><span class="tag ' + m.tag + '">' + esc(m.label) + '</span>' +
    '<b class="admin-js-style-3">' + target + '</b>' +
    '<span class="by">👤 ' + esc(r.by) + (r.code ? ' · کد ' + esc(r.code) : '') + '</span>' +
    '<span class="tl-time">' + esc(ago(r.at)) + '</span></div>' +
    '<div class="tl-txt">' + esc(r.text) + '</div></div></div>';
}
/* Item 46: the scoreboard reads the staff list, which now carries an activity block per member.
   It is drawn independently of the log below, so a missing counter never blanks the whole tab. */
async function loadStaffActivity() {
  const tb = $('sa-rows');
  if (!tb) return;
  const j = await api('/api/admin/staff-list');
  if (!j.success || !(j.staff || []).length) {
    $('sa-count').textContent = '';
    tb.innerHTML = '<tr><td colspan="7" class="empty">' +
      (j.success ? 'پرسنلی ثبت نشده' : esc(j.error || 'در دسترس نیست')) + '</td></tr>';
    return;
  }
  const list = j.staff;
  $('sa-count').textContent = FA(list.length) + ' نفر';
  tb.innerHTML = list.map(function (m) {
    const a = m.activity || {};
    /* The coins a member has taken off users sit under the fine count - two numbers that mean very
       different things, and «۳ جریمه» alone hides whether that was 30 coins or 3000. */
    const fines = FA(a.fines || 0) +
      (a.fineCoins ? '<div class="tiny muted">' + FA(a.fineCoins) + ' سکه</div>' : '');
    return '<tr>' +
      '<td>' + av(m.username, m.avatar, m.code ? 'کد ' + m.code : '') + '</td>' +
      '<td>' + roleTag(m.role) + '</td>' +
      '<td class="num">' + FA(a.bans || 0) + '</td>' +
      '<td class="num">' + FA(a.warnings || 0) + '</td>' +
      '<td class="num">' + FA(a.ticks || 0) + '</td>' +
      '<td class="num">' + fines + '</td>' +
      '<td class="num">' + FA(a.daysOnline || 0) + '</td>' +
      '</tr>';
  }).join('');
}

async function loadAudit() {
  const box = $('audit-list');
  if (!canPanel()) {
    box.innerHTML = '<div class="empty">این بخش فقط برای سازنده و پشتیبان ارشد است</div>';
    const tb = $('sa-rows');
    if (tb) tb.innerHTML = '<tr><td colspan="7" class="empty">—</td></tr>';
    return;
  }
  box.innerHTML = '<div class="loading"><span class="spin"></span></div>';
  loadStaffActivity();
  const log = await api('/api/admin/moderation-log');
  if (!log.success) { box.innerHTML = '<div class="empty">' + esc(log.error || 'در دسترس نیست') + '</div>'; return; }
  state.audit.raw = log;
  const people = [];
  flattenLog(log).forEach(function (r) { if (r.by && people.indexOf(r.by) === -1) people.push(r.by); });
  const sel = $('audit-by');
  sel.innerHTML = '<option value="">همه پرسنل</option>' + people.map(function (p) {
    return '<option value="' + esc(p) + '">' + esc(p) + '</option>';
  }).join('');
  sel.value = state.audit.by;
  renderAudit();
}
function renderAudit() {
  const log = state.audit.raw;
  if (!log) return;
  const f = state.audit.filter, by = state.audit.by, q = state.audit.q.trim();
  let rows = flattenLog(log);
  if (f) rows = rows.filter(function (r) { return r.kind === f; });
  if (by) rows = rows.filter(function (r) { return r.by === by; });
  if (q) rows = rows.filter(function (r) {
    return (r.user || '').indexOf(q) !== -1 || (r.by || '').indexOf(q) !== -1 || (r.text || '').indexOf(q) !== -1;
  });
  $('audit-list').innerHTML = rows.length
    ? '<div class="tl">' + rows.map(tlRow).join('') + '</div>' +
      '<p class="tiny muted" class="admin-js-style-4">مجموع ' + FA(rows.length) + ' اقدام</p>'
    : '<div class="empty">موردی مطابق فیلتر یافت نشد</div>';
}
document.querySelectorAll('[data-af]').forEach(function (c) {
  c.onclick = function () {
    document.querySelectorAll('[data-af]').forEach(function (x) { x.classList.remove('on'); });
    c.classList.add('on');
    state.audit.filter = c.dataset.af;
    renderAudit();
  };
});
$('audit-by').onchange = function () { state.audit.by = this.value; renderAudit(); };
$('audit-q').oninput = function () { state.audit.q = this.value; renderAudit(); };
/* Any rendered user link (timeline, reports, tables) opens the case file. */
document.addEventListener('click', function (e) {
  const a = e.target.closest('[data-uid]');
  if (a) { e.preventDefault(); openUser(a.dataset.uid, a.dataset.nm || ''); }
  const n = e.target.closest('[data-uname]');
  if (n) { e.preventDefault(); openUserByName(n.dataset.uname); }
});

/* ============================== کاربران ============================== */
async function loadUsers() {
  const tb = $('users-rows');
  tb.innerHTML = '<tr><td colspan="8" class="loading"><span class="spin"></span></td></tr>';
  const u = state.users;
  const qs = '?page=' + u.page + '&q=' + encodeURIComponent(u.q) + '&filter=' + encodeURIComponent(u.filter);
  const j = await api('/api/admin/users' + qs);
  if (!j.success) {
    tb.innerHTML = '<tr><td colspan="8" class="empty">' +
      (j.forbidden ? 'لیست کاربران فقط برای سازنده و پشتیبان ارشد در دسترس است' : esc(j.error || 'خطا')) + '</td></tr>';
    $('users-total').textContent = '';
    return;
  }
  u.pages = j.pages || 1;
  $('users-total').textContent = FA(j.total || 0) + ' کاربر';
  $('users-page').textContent = 'صفحه ' + FA(j.page) + ' از ' + FA(u.pages || 1);
  if (!j.list.length) { tb.innerHTML = '<tr><td colspan="8" class="empty">کاربری یافت نشد</td></tr>'; return; }
  tb.innerHTML = j.list.map(function (x) {
    const st = [];
    if (x.banned) st.push('<span class="tag bad">مسدود</span>');
    if (x.premium) st.push('<span class="tag warn">پرمیوم</span>');
    if (x.verified) st.push('<span class="tag ok">تأیید‌شده</span>');
    if (!st.length) st.push('<span class="tag ok">سالم</span>');
    return '<tr>' +
      '<td><span class="dot' + (x.online ? ' on' : '') + '"></span> ' + av(x.username, x.avatar, x.phone) + '</td>' +
      '<td>' + roleTag(x.role) + '</td>' +
      '<td class="num">' + FA(x.coins) + '</td>' +
      '<td class="num">' + FA(x.level) + '</td>' +
      '<td class="num">' + FA(x.plays) + ' / ' + FA(x.wins) + '</td>' +
      '<td>' + st.join(' ') + '</td>' +
      '<td class="tiny muted">' + esc(ago(x.created_at)) + '</td>' +
      '<td class="acts"><button class="btn xs pri" data-uid="' + esc(x.id) + '" data-nm="' +
        esc(x.username) + '">پرونده</button></td>' +
      '</tr>';
  }).join('');
}
$('users-go').onclick = function () {
  state.users.q = $('users-q').value.trim();
  state.users.filter = $('users-filter').value;
  state.users.page = 1;
  loadUsers();
};
$('users-q').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('users-go').click(); });
$('users-filter').onchange = function () { $('users-go').click(); };
$('users-prev').onclick = function () { if (state.users.page > 1) { state.users.page--; loadUsers(); } };
$('users-next').onclick = function () { if (state.users.page < state.users.pages) { state.users.page++; loadUsers(); } };

/* ============================ پرونده کاربر ============================
   One modal aggregates every read endpoint the server has for a single account
   (summary, activity, wall posts, reports) plus every write endpoint, so a
   moderator never has to jump between screens to judge one person. */
let cur = null;
function umLoading() {
  $('um-body').innerHTML = '<div class="loading"><span class="spin"></span></div>';
  $('ov-user').classList.add('on');
}
async function openUser(id, name) {
  umLoading();
  const a = await api('/api/admin/user/' + encodeURIComponent(id) + '/activity');
  if (!a.success) {
    /* Item 45: /activity is open to creators and senior support (canPanel on the server). A
       moderator or support agent falls back to the staff-level lookup, which only needs a
       username, so use the one the row handed us. */
    if (name) return openUserByName(name);
    $('um-body').innerHTML = '<div class="empty">' +
      esc(a.forbidden ? 'پرونده کامل فقط برای سازنده و پشتیبان ارشد است' : (a.error || 'پرونده در دسترس نیست')) + '</div>';
    return;
  }
  const d = await api('/api/admin/user/' + encodeURIComponent(a.user.username));
  cur = { id: id, username: a.user.username, act: a, det: d.success ? d : null };
  renderUser();
}
async function openUserByName(name) {
  umLoading();
  const d = await api('/api/admin/user/' + encodeURIComponent(name));
  if (!d.success || !d.user) { $('um-body').innerHTML = '<div class="empty">کاربر یافت نشد</div>'; return; }
  const a = await api('/api/admin/user/' + encodeURIComponent(d.user.id) + '/activity');
  cur = { id: d.user.id, username: d.user.username, act: a.success ? a : null, det: d };
  renderUser();
}
function reloadUser() { if (cur) openUser(cur.id, cur.username); }

function renderUser() {
  const det = cur.det, act = cur.act;
  const p = (det && det.user) || {};
  const s = (act && act.user) || {};
  const banned = det ? det.isBanned : s.banned;
  const pic = p.avatar && p.avatar.indexOf('default-avatar') === -1
    ? '<img class="av" src="' + esc(p.avatar) + '" alt="">'
    : '<div class="avi">' + esc((cur.username || '؟').slice(0, 1)) + '</div>';
  const tags = [roleTag(p.role || s.role)];
  if (p.isVerified) tags.push('<span class="tag ok">✔ تأیید‌شده</span>');
  if (p.isPremium) tags.push('<span class="tag warn">★ پرمیوم</span>');
  if (p.staffCode) tags.push('<span class="code">کد ' + esc(p.staffCode) + '</span>');
  const head =
    '<div class="ph">' + pic + '<div class="who"><h4>' + esc(cur.username) + ' ' + tags.join(' ') + '</h4>' +
    '<div class="sub">' + esc(s.province || p.province || '—') + ' · ' + esc(s.city || p.city || '—') +
    ' · سطح ' + FA(s.level || p.level || 1) + ' · ' + FA(s.coins || p.coins || 0) + ' سکه' +
    (p.gems ? ' · ' + FA(p.gems) + ' جم' : '') + '</div>' +
    ((det && det.canSeePhone && det.phone)
      ? '<div class="sub">شماره: <span dir="ltr">' + esc(det.phone) + '</span></div>' : '') +
    (banned ? '<div class="banned-stamp">⛔ حساب مسدود — ' +
      esc((det && det.banReason) || s.banReason || 'بدون دلیل') + ' · تا ' +
      esc(until((det && det.banUntil) || s.banUntil)) + '</div>' : '') +
    '</div></div>';
  const tabs =
    '<div class="tabs">' +
    '<button class="tab on" data-tp="sum">خلاصه</button>' +
    '<button class="tab" data-tp="acts">اقدامات انتظامی</button>' +
    (canPanel() ? '<button class="tab" data-tp="edit">ویرایش پروفایل</button>' : '') +
    '<button class="tab" data-tp="wall">دیوار سیاه</button>' +
    '<button class="tab" data-tp="hist">سابقه و گزارش‌ها</button>' +
    '</div>';
  $('um-body').innerHTML = head + tabs +
    '<div class="tabp on" id="tp-sum">' + tabSum() + '</div>' +
    '<div class="tabp" id="tp-acts">' + tabActs() + '</div>' +
    '<div class="tabp" id="tp-edit">' + tabEdit() + '</div>' +
    '<div class="tabp" id="tp-wall"><div class="loading"><span class="spin"></span></div></div>' +
    '<div class="tabp" id="tp-hist">' + tabHist() + '</div>';
  $('um-body').querySelectorAll('.tab').forEach(function (t) {
    t.onclick = function () {
      $('um-body').querySelectorAll('.tab').forEach(function (x) { x.classList.remove('on'); });
      $('um-body').querySelectorAll('.tabp').forEach(function (x) { x.classList.remove('on'); });
      t.classList.add('on');
      $('tp-' + t.dataset.tp).classList.add('on');
      if (t.dataset.tp === 'wall') loadWall();
    };
  });
  bindUserActions();
  if (canPanel()) loadCreatorRecord();
}
async function loadCreatorRecord() {
  const host = $('creator-db-fields'); if (!host || !cur) return;
  host.innerHTML = '<div class="loading"><span class="spin"></span> دریافت اطلاعات…</div>';
  const r = await api('/api/admin/user/' + encodeURIComponent(cur.id) + '/full-record');
  if (!r.success) { host.innerHTML = '<div class="empty">' + esc(r.error || 'دریافت اطلاعات ناموفق بود') + '</div>'; return; }
  host.innerHTML = (r.fields || []).map(function (f) {
    const key = String(f.key || ''), type = String(f.type || ''), value = f.value == null ? '' : String(f.value);
    const label = key.replace(/_/g, ' ');
    const isLong = /text|json|blob/.test(type) || value.length > 100;
    const inputType = /int|decimal|float|double|bit|bool/.test(type) ? 'number' : 'text';
    return '<label class="creator-db-field"><span>' + esc(label) + '<small>' + esc(type) + '</small></span>' +
      (isLong ? '<textarea class="inp" data-db-field="' + esc(key) + '">' + esc(value) + '</textarea>' :
      '<input class="inp" data-db-field="' + esc(key) + '" type="' + inputType + '" value="' + esc(value) + '">') + '</label>';
  }).join('');
}
function tabSum() {
  const s = (cur.act && cur.act.user) || {}, p = (cur.det && cur.det.user) || {};
  const rows = [
    ['شناسه حساب', cur.id],
    ['نقش', ROLE_FA[p.role || s.role] || '—'],
    ['بیوگرافی', s.bio || p.bio || '—'],
    ['جنسیت', (s.gender || p.gender) === 1 ? 'پسر' : (s.gender || p.gender) === 2 ? 'دختر' : 'نامشخص'],
    ['لیگ', p.league || '—'],
    ['امتیاز', FA(s.points || p.points || 0)],
    ['بازی / برد', FA(s.plays || 0) + ' / ' + FA(s.wins || 0)],
    ['دوستان', FA(s.friendCount || 0) + ' از ' + FA(s.friendLimit || 50)],
    ['تاریخ عضویت', when(s.created_at || 0)],
    ['آخرین بازدید', ago(s.last_seen || p.lastSeen || 0)],
    ['گزارش علیه این کاربر', FA((cur.det && cur.det.reportedAgainst) || 0)],
    ['گزارش‌های ثبت‌شده توسط او', FA((cur.det && cur.det.reportsFiled) || 0)]
  ];
  return '<div class="card" class="admin-js-style-5">' + rows.map(function (r) {
    return '<div class="kv"><span>' + esc(r[0]) + '</span><b>' + esc(r[1]) + '</b></div>';
  }).join('') + '</div>';
}
function tabActs() {
  const account = cur.det?.user || {};
  const canGrant = !!cur.det?.economyActionable;
  const canModerateTarget = !!cur.det?.moderationActionable;
  return '<div class="card" class="admin-js-style-6"><h3>⛔ مسدودسازی و محرومیت</h3><div class="btn-row">' +
    '<button class="btn bad" data-a="ban">مسدود کردن حساب</button>' +
    '<button class="btn ok" data-a="unban">رفع مسدودی</button>' +
    '<button class="btn warn" data-a="mute">محرومیت از چت</button>' +
    '<button class="btn ok" data-a="unmute">رفع محرومیت چت</button>' +
    '</div></div>' +
    '<div class="card" class="admin-js-style-6"><h3>⚠️ هشدار روی پروفایل</h3><div class="btn-row">' +
    '<button class="btn warn" data-a="warn">ثبت هشدار</button>' +
    '<button class="btn ghost" data-a="warn-del">حذف هشدار</button>' +
    '</div></div>' +
    '<div class="card" class="admin-js-style-6"><h3>💰 دارایی</h3><div class="btn-row">' +
    (canGrant ? '<button class="btn" data-a="coins">تغییر سکه</button><button class="btn" data-a="gems">واریز بلک جم</button><button class="btn warn" data-a="prem">هدیه پرمیوم</button>' : '') +
    (canModerateTarget && canPanel() ? '<button class="btn ghost" data-a="unprem">لغو پرمیوم</button><button class="btn bad" data-a="reset">ریست آیتم‌ها</button>' : '') +
    '</div></div>' +
    (isCreator() ? '<div class="card admin-js-style-6"><h3>نشان کنار نام</h3>' +
    '<p class="tiny muted admin-js-style-7">تیک آبی و تصویر نشان پرسنلی مستقل از هم‌اند.</p>' +
    '<div class="btn-row">' +
    '<button class="btn pri" data-a="badge-verified">' + (account.isVerified ? 'برداشتن تیک آبی' : 'ثبت تیک آبی') + '</button>' +
    '<button class="btn" data-a="badge-url">نشان دلخواه (لینک)</button>' +
    '<button class="btn" data-a="badge-file">آپلود تصویر نشان</button>' +
    '<button class="btn ghost" data-a="badge-del">حذف نشان</button>' +
    '</div></div>' : '') +
    /* دستهٔ بیست‌ودوم: «از پنل سازنده بتوان برای هر اکانت تگ مشخص کرد با متن و رنگ دلخواه». یک کارتِ
       جدا برای تگِ هویت — متن کوتاه + رنگ، که به‌صورتِ متنِ رنگی (بدونِ کادر) کنار نام در چت و پروفایل
       دیده می‌شود. خالی‌گذاشتنِ متن تگ را حذف می‌کند. */
    '<div class="card" class="admin-js-style-6"><h3>🏷️ تگ هویت</h3>' +
    '<p class="tiny muted" class="admin-js-style-7">متن کوتاه و رنگِ دلخواه کنار نام کاربر (بدون کادر). خالی = حذف تگ.</p>' +
    '<div class="btn-row">' +
    '<button class="btn pri" data-a="tag-set">تنظیم تگ</button>' +
    '<button class="btn ghost" data-a="tag-del">حذف تگ</button>' +
    '</div></div>' +
    /* Item 36: the replacement cover. It lives with the disciplinary/appearance actions rather than in
       the edit tab because it is not a field the staff types - it is a file they hand over, and the
       preview is the only way to tell what the account is actually wearing right now. */
    '<div class="card" class="admin-js-style-6"><h3>🖼️ کاور پروفایل</h3>' + coverBox() +
    '<div class="btn-row">' +
    '<button class="btn pri" data-a="cover-file">آپلود کاور جایگزین</button>' +
    '<button class="btn ghost" data-a="cover-del">حذف کاور جایگزین</button>' +
    '</div></div>' +
    '<div class="card" class="admin-js-style-5"><h3>🛡️ نقش و حساب</h3><div class="btn-row">' +
    '<button class="btn" data-a="role">تغییر نقش پرسنلی</button>' +
    '<button class="btn bad" data-a="del">حذف کامل حساب</button>' +
    '</div></div>';
}
/* Item 36: what the account is wearing, in the order the client resolves it - an uploaded cover wins
   while it is set, a bought cover_id shows underneath it, and neither means the plain header. */
function coverBox() {
  const p = (cur.det && cur.det.user) || {};
  const url = String(p.coverUrl || '');
  const bought = String(p.cover || '');
  let h = '';
  if (url) {
    h += '<div class="admin-cover-preview">' +
      '<img src="' + esc(url) + '" alt="" class="admin-cover-preview__image"></div>' +
      '<p class="tiny muted" class="admin-js-style-1">کاور اختصاصی توسط مدیریت آپلود شده است' +
      (bought ? ' و کاور خریداری‌شده (' + esc(bought) + ') فعلاً نمایش داده نمی‌شود.' : '.') + '</p>';
  } else {
    h += '<p class="tiny muted" class="admin-js-style-7">' +
      (bought ? 'کاور فعلی از فروشگاه: ' + esc(bought) + ' — با آپلود، کاور جایگزین آن می‌شود.'
              : 'این کاربر کاوری ندارد. تصویر آپلودشده روی پروفایل و کارت پیام او نمایش داده می‌شود.') +
      '</p>';
  }
  return h;
}
function tabEdit() {
  const s = (cur.act && cur.act.user) || {}, p = (cur.det && cur.det.user) || {};
  function f(k, label, val, type) {
    return '<div class="field"><label>' + esc(label) + '</label><input class="inp" data-e="' + k +
      '" type="' + (type || 'text') + '" value="' + esc(val == null ? '' : val) + '"></div>';
  }
  const g = s.gender || p.gender || 0;
  return '<div class="card" class="admin-js-style-5">' +
    '<p class="tiny muted" class="admin-js-style-6">فقط فیلدهای تغییر‌یافته ارسال می‌شوند.</p>' +
    '<div class="grid g2">' +
    f('username', 'نام کاربری', cur.username) +
    (cur.det && cur.det.canSeePhone ? f('phone', 'شماره موبایل', cur.det.phone || '') : '') +
    f('coins', 'سکه', s.coins || p.coins || 0, 'number') +
    f('level', 'سطح', s.level || p.level || 1, 'number') +
    f('xp', 'تجربه (XP)', p.xp || 0, 'number') +
    f('points', 'امتیاز', s.points || 0, 'number') +
    f('wins', 'برد', s.wins || 0, 'number') +
    f('plays', 'تعداد بازی', s.plays || 0, 'number') +
    f('province', 'استان', s.province || p.province || '') +
    f('city', 'شهر', s.city || p.city || '') +
    f('friendLimit', 'سقف دوستان', s.friendLimit || 50, 'number') +
    '<div class="field"><label>جنسیت</label><select class="inp" data-e="gender">' +
    '<option value="0"' + (g === 0 ? ' selected' : '') + '>نامشخص</option>' +
    '<option value="1"' + (g === 1 ? ' selected' : '') + '>پسر</option>' +
    '<option value="2"' + (g === 2 ? ' selected' : '') + '>دختر</option>' +
    '</select></div>' +
    '</div>' +
    '<div class="field"><label>بیوگرافی</label><textarea class="inp" data-e="bio">' +
    esc(s.bio || p.bio || '') + '</textarea></div>' +
    '<button class="btn pri" data-a="save-edit">ذخیره تغییرات</button>' +
    '</div>' +
    (canPanel() ? '<div class="card creator-db-card admin-js-style-4"><h3>ویرایشگر حساب</h3><p class="tiny muted">فقط فیلدهای مجاز حساب نمایش داده می‌شوند.</p><div id="creator-db-fields" class="creator-db-grid"><div class="loading"><span class="spin"></span> دریافت اطلاعات دیتابیس…</div></div><div class="btn-row admin-js-style-8"><button class="btn pri" data-a="save-full-record">ذخیره تغییرات</button><button class="btn ghost" data-a="reload-full-record">بازخوانی از دیتابیس</button></div></div>' : '');
}

function tabHist() {
  const a = cur.act || {};
  const games = a.games || [], ra = a.reportsAgainst || [], rf = a.reportsFiled || [];
  const MODE_FA = { competitive: 'رقابتی', scoring: 'امتیازی', friendly: 'دوستانه', elimination: 'حذفی' };
  let h = '<div class="card" class="admin-js-style-9"><h3>آخرین بازی‌ها<span class="hint">' +
    FA(games.length) + ' مورد</span></h3>';
  h += games.length ? '<div class="tw"><table><thead><tr><th>حالت</th><th>امتیاز</th><th>نتیجه</th>' +
    '<th>نقش</th><th>زمان</th></tr></thead><tbody>' + games.map(function (g) {
      return '<tr><td>' + esc(MODE_FA[g.mode] || g.mode || '—') + '</td><td class="num">' + FA(g.score || 0) +
        '</td><td>' + (g.won ? '<span class="tag ok">برد</span>' : '<span class="tag user">باخت</span>') +
        '</td><td class="tiny muted">' + (g.was_drawer ? 'نقاش' : 'حدس‌زننده') + '</td><td class="tiny muted">' +
        when(g.played_at) + '</td></tr>';
    }).join('') + '</tbody></table></div>' : '<div class="empty">بازی‌ای ثبت نشده است.</div>';
  h += '</div>';

  function repTable(list, who, whoLabel) {
    if (!list.length) return '<div class="empty">موردی وجود ندارد.</div>';
    return '<div class="tw"><table><thead><tr><th>' + esc(whoLabel) + '</th><th>دلیل</th><th>وضعیت</th>' +
      '<th>زمان</th></tr></thead><tbody>' + list.map(function (r) {
        const n = r[who] || '—';
        const st = r.status === 0 ? '<span class="tag warn">در انتظار</span>' :
          r.status === 1 ? '<span class="tag ok">تأیید شد</span>' : '<span class="tag user">رد شد</span>';
        return '<tr><td><a class="lnk" data-uname="' + esc(n) + '">' + esc(n) + '</a></td><td>' +
          esc(REASON_FA[r.reason] || r.reason || '—') +
          (r.details ? '<div class="tiny muted">' + esc(r.details) + '</div>' : '') +
          '</td><td>' + st + '</td><td class="tiny muted">' + when(r.created_at) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }
  h += '<div class="card" class="admin-js-style-9"><h3>گزارش‌ها علیه او<span class="hint">' + FA(ra.length) +
    '</span></h3>' + repTable(ra, 'reporter_username', 'گزارش‌دهنده') + '</div>';
  h += '<div class="card" class="admin-js-style-5"><h3>گزارش‌های ثبت‌شده توسط او<span class="hint">' + FA(rf.length) +
    '</span></h3>' + repTable(rf, 'target_username', 'کاربر گزارش‌شده') + '</div>';
  return h;
}

/* ---------- تب دیوار (بلک‌پست‌های کاربر) ---------- */
function loadWall() {
  const box = document.getElementById('tp-wall');
  if (!box) return;
  box.innerHTML = '<div class="empty">در حال بارگذاری…</div>';
  api('/api/admin/user/' + cur.id + '/blackposts').then(function (j) {
    if (!j.success) {
      box.innerHTML = '<div class="empty">' + (j.forbidden
        ? 'دسترسی به دیوار کاربر فقط برای سازنده و پشتیبان ارشد است.' : esc(j.error || 'خطا در دریافت دیوار')) + '</div>';
      return;
    }
    const list = j.posts || j.list || [];
    let h = '<div class="card" class="admin-js-style-9"><h3>افزودن پست به دیوار</h3>' +
      '<div class="field"><label>عنوان</label><input class="inp" id="wp-title" maxlength="80"></div>' +
      '<div class="field"><label>متن</label><textarea class="inp" id="wp-body"></textarea></div>' +
      '<button class="btn pri" data-a="wall-add">ثبت پست</button></div>';
    h += '<div class="card" class="admin-js-style-5"><h3>پست‌های دیوار<span class="hint">' + FA(list.length) +
      ' مورد</span></h3>';
    h += list.length ? list.map(function (p) {
      const id = p.id || p.postId;
      return '<div class="wp"><div class="wp-h"><b>' + esc(p.title || 'بدون عنوان') +
        '</b><span class="tiny muted">' + when(p.created_at || p.createdAt || 0) + '</span></div>' +
        '<div class="wp-b">' + esc(p.content || p.body || '') + '</div>' +
        '<div class="wp-a"><button class="btn xs warn" data-a="wall-edit" data-pid="' + esc(id) +
        '">ویرایش</button><button class="btn xs bad" data-a="wall-del" data-pid="' + esc(id) +
        '">حذف</button></div></div>';
    }).join('') : '<div class="empty">این کاربر پستی روی دیوار ندارد.</div>';
    box.innerHTML = h + '</div>';
  });
}

/* ---------- نشان تیک آبی (خودبسنده، بدون فایل بیرونی) ---------- */
const VERIFIED_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24">' +
  '<circle cx="12" cy="12" r="11" fill="#3b9ef5"/>' +
  '<path d="M7 12.4l3.1 3.1L17 8.6" fill="none" stroke="#fff" stroke-width="2.4" ' +
  'stroke-linecap="round" stroke-linejoin="round"/></svg>';
const VERIFIED_BADGE = 'data:image/svg+xml;utf8,' + encodeURIComponent(VERIFIED_SVG);

function pickFile(accept, cb) {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = accept || 'image/*'; inp.style.display = 'none';
  inp.onchange = function () {
    const f = inp.files && inp.files[0];
    inp.remove();
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) { bad('حجم فایل بیش از ۵ مگابایت است'); return; }
    const fr = new FileReader();
    fr.onload = function () { cb(fr.result, f); };
    fr.onerror = function () { bad('خواندن فایل ناموفق بود'); };
    fr.readAsDataURL(f);
  };
  document.body.appendChild(inp);
  inp.click();
}

/* ---------- اتصال دکمه‌های پرونده کاربر ---------- */
function bindUserActions() {
  const root = $('um-body');
  const U = '/api/admin/user/' + cur.id;
  async function done(msg) { ok(msg); await reloadUser(); }

  const H = {
    'save-full-record': async function () {
      if (!canPanel()) { bad('دسترسی کافی نیست'); return; }
      const fields = {};
      root.querySelectorAll('[data-db-field]').forEach(function (el) { fields[el.dataset.dbField] = el.value; });
      if (await act(U + '/full-edit', { fields: fields })) { ok('اطلاعات دیتابیس ذخیره شد'); await loadCreatorRecord(); await reloadUser(); }
    },
    'reload-full-record': function () { if (canPanel()) loadCreatorRecord(); },
    ban: function () {
      ask('مسدود کردن ' + cur.username, [
        { key: 'hours', label: 'مدت (ساعت) — صفر یعنی دائمی', type: 'number', value: 24 },
        { key: 'reason', label: 'دلیل مسدودی', type: 'textarea', ph: 'مثال: توهین در چت روم' }
      ], async function (v) {
        if (await act(U + '/ban', { hours: +v.hours || 0, reason: v.reason || '' })) done('حساب مسدود شد');
      }, 'مسدود کن');
    },
    unban: function () {
      ask('رفع مسدودی', [{ type: 'note', label: 'مسدودی حساب ' + cur.username + ' برداشته شود؟' }],
        async function () { if (await act(U + '/unban')) done('مسدودی برداشته شد'); }, 'رفع مسدودی');
    },
    mute: function () {
      ask('محرومیت از چت', [
        { key: 'hours', label: 'مدت (ساعت)', type: 'number', value: 6 },
        { key: 'permanent', label: 'محرومیت دائمی', type: 'check' },
        { key: 'reason', label: 'دلیل', type: 'textarea', ph: 'تخلف در چت' }
      ], async function (v) {
        if (await act(U + '/mute', { hours: +v.hours || 1, permanent: !!v.permanent, reason: v.reason || '' }))
          done('کاربر از چت محروم شد');
      }, 'اعمال محرومیت');
    },
    unmute: function () {
      ask('رفع محرومیت چت', [{ type: 'note', label: 'محرومیت چت این کاربر برداشته شود؟' }],
        async function () { if (await act(U + '/unmute')) done('محرومیت برداشته شد'); }, 'رفع محرومیت');
    }
  };

  H.warn = function () {
    ask('ثبت هشدار روی پروفایل', [
      { key: 'color', label: 'رنگ هشدار', type: 'select', value: 'red',
        options: [['red', '🔴 قرمز (تخلف)'], ['green', '🟢 سبز (تذکر)']] },
      { key: 'text', label: 'متن هشدار', type: 'textarea', ph: 'حداکثر ۲۰۰ کاراکتر' }
    ], async function (v) {
      if (!String(v.text || '').trim()) { bad('متن هشدار الزامی است'); return; }
      if (await act(U + '/warning', { color: v.color, text: v.text })) done('هشدار ثبت شد');
    }, 'ثبت هشدار');
  };
  H['warn-del'] = function () {
    ask('حذف هشدار', [{ type: 'note', label: 'هشدار پروفایل این کاربر پاک شود؟' }],
      async function () { if (await act(U + '/warning', { remove: true })) done('هشدار حذف شد'); }, 'حذف کن');
  };
  H.coins = function () {
    ask('تغییر سکه', [
      { type: 'note', label: 'مقدار مثبت واریز و مقدار منفی کسر می‌شود.' },
      { key: 'amount', label: 'مقدار', type: 'number', value: 100 }
    ], async function (v) {
      const n = parseInt(v.amount, 10);
      if (!n) { bad('مقدار نامعتبر است'); return; }
      if (await act(U + '/coins', { amount: n })) done('سکه اعمال شد');
    }, 'اعمال');
  };
  H.gems = function () {
    ask('واریز بلک جم', [
      { key: 'gems', label: 'تعداد جم', type: 'number', value: 10 },
      { key: 'note', label: 'توضیح (اختیاری)', type: 'text', ph: 'مثال: جایزه رویداد' }
    ], async function (v) {
      const n = parseInt(v.gems, 10);
      if (!n) { bad('تعداد نامعتبر است'); return; }
      if (await act(U + '/grant-gems', { gems: n, note: v.note || '' })) done('جم واریز شد');
    }, 'واریز');
  };

  H.prem = function () {
    ask('هدیه اشتراک پرمیوم', [{ key: 'days', label: 'تعداد روز', type: 'number', value: 30 }],
      async function (v) {
        const n = parseInt(v.days, 10);
        if (!n || n < 1) { bad('تعداد روز نامعتبر است'); return; }
        if (await act(U + '/grant-premium', { days: n })) done('پرمیوم فعال شد');
      }, 'فعال کن');
  };
  H.unprem = function () {
    ask('لغو پرمیوم', [{ type: 'note', label: 'اشتراک پرمیوم این کاربر لغو شود؟' }],
      async function () { if (await act(U + '/revoke-premium')) done('پرمیوم لغو شد'); }, 'لغو کن');
  };
  H.reset = function () {
    ask('ریست آیتم‌های کاربر', [
      { type: 'note', label: 'هیچ گزینه‌ای انتخاب نشود، همه آیتم‌ها و سکه ریست می‌شود.' },
      { key: 'items', label: 'همه آیتم‌های خریداری‌شده', type: 'check' },
      { key: 'messages', label: 'فقط پک پیام‌های آماده', type: 'check' },
      { key: 'chalks', label: 'فقط گچ‌ها', type: 'check' },
      { key: 'coins', label: 'بازگردانی سکه به ۱۰۰', type: 'check' }
    ], async function (v) {
      const what = {};
      if (v.items) what.items = true;
      if (v.messages) what.messages = true;
      if (v.chalks) what.chalks = true;
      if (v.coins) what.coins = true;
      if (await act(U + '/reset-items', { what: what })) done('ریست انجام شد');
    }, 'ریست کن');
  };
  H['badge-verified'] = function () {
    const verified = !cur.det?.user?.isVerified;
    const title = verified ? 'ثبت تیک آبی' : 'برداشتن تیک آبی';
    ask(title, [{ type: 'note', label: cur.username }],
      async function () {
        if (await act(U + '/verification', { verified })) done('تیک آبی به‌روز شد');
      }, title);
  };

  H['badge-url'] = function () {
    ask('نشان دلخواه با لینک', [
      { type: 'note', label: 'مسیر تصویر روی همین دامنه یا یک data URL معتبر.' },
      { key: 'badge', label: 'آدرس تصویر نشان', type: 'text', ph: '/cdn/badges/star.png' }
    ], async function (v) {
      const b = String(v.badge || '').trim();
      if (!b) { bad('آدرس نشان خالی است'); return; }
      if (await act(U + '/badge', { badge: b })) done('نشان ثبت شد');
    }, 'ثبت نشان');
  };
  H['badge-file'] = function () {
    pickFile('image/png,image/webp,image/svg+xml,image/jpeg', async function (dataUrl) {
      if (await act(U + '/badge', { badge: dataUrl })) done('نشان آپلود شد');
    });
  };
  H['badge-del'] = function () {
    ask('حذف نشان', [{ type: 'note', label: 'نشان کنار نام این کاربر حذف شود؟' }],
      async function () { if (await act(U + '/badge', { badge: null })) done('نشان حذف شد'); }, 'حذف کن');
  };
  /* دستهٔ بیست‌ودوم: اکشن‌های تگِ هویت — متن + رنگ. /api/admin/user/:id/tag رنگ را به hex محدود و
     متنِ خالی را به‌معنای حذف می‌گیرد. انتخابگرِ رنگ (color input) رنگِ پیش‌فرض #ffd54f را می‌دهد. */
  H['tag-set'] = function () {
    ask('تنظیم تگ هویت', [
      { type: 'note', label: 'یک متن کوتاه (مثل «مدیر ارشد» یا «VIP») با یک رنگ کنار نام ' + cur.username + ' می‌نشیند.' },
      { key: 'text', label: 'متن تگ', type: 'text', ph: 'مثلاً مدیر ارشد' },
      { key: 'color', label: 'رنگ تگ', type: 'color', value: '#ffd54f' }
    ], async function (v) {
      const t = String(v.text || '').trim();
      if (!t) { bad('متن تگ خالی است'); return; }
      if (await act(U + '/tag', { text: t, color: v.color || '#ffd54f' })) done('تگ ثبت شد');
    }, 'ثبت تگ');
  };
  H['tag-del'] = function () {
    ask('حذف تگ هویت', [{ type: 'note', label: 'تگِ کنار نام این کاربر حذف شود؟' }],
      async function () { if (await act(U + '/tag', { text: '', color: '' })) done('تگ حذف شد'); }, 'حذف کن');
  };
  /* Item 36: png/jpeg/webp/gif only, matching the four magic-byte checks the endpoint makes - an svg
     would be refused there, so offering it in the picker would only produce a confusing error. */
  H['cover-file'] = function () {
    pickFile('image/jpeg,image/png,image/webp,image/gif', async function (dataUrl) {
      if (await act(U + '/cover', { data: dataUrl })) done('کاور جایگزین آپلود شد');
    });
  };
  H['cover-del'] = function () {
    ask('حذف کاور جایگزین', [{ type: 'note', label: 'کاور آپلودی حذف شود؟ کاوری که خود کاربر از فروشگاه خریده دوباره نمایش داده می‌شود.' }],
      async function () { if (await act(U + '/cover', { clear: true })) done('کاور جایگزین حذف شد'); }, 'حذف کن');
  };
  H.role = function () {
    ask('تغییر نقش پرسنلی', [
      { type: 'note', label: 'برای نقش‌های پرسنلی کد اختصاصی لازم است؛ برای کاربر عادی خالی بگذارید.' },
      { key: 'role', label: 'نقش', type: 'select', value: 'user', options: [
        ['user', 'کاربر عادی'], ['support', 'پشتیبان'], ['moderator', 'ناظر'],
        ['senior', 'پشتیبان ارشد'], ['creator', 'سازنده']] },
      { key: 'code', label: 'کد پرسنلی', type: 'text', ph: 'مثال: BB-102' }
    ], async function (v) {
      if (await act(U + '/role', { role: v.role, code: (v.code || '').trim() })) done('نقش تغییر کرد');
    }, 'ثبت نقش');
  };
  H.del = function () {
    ask('حذف کامل حساب', [
      { type: 'note', label: '⚠️ این کار بازگشت‌پذیر نیست. کل حساب ' + cur.username + ' و داده‌هایش حذف می‌شود.' },
      { key: 'confirm', label: 'برای تأیید، نام کاربری را دقیقاً بنویسید', type: 'text', ph: cur.username }
    ], async function (v) {
      if (String(v.confirm || '').trim() !== cur.username) { bad('نام کاربری مطابقت ندارد'); return; }
      if (await act(U + '/delete')) { ok('حساب حذف شد'); $('ov-user').classList.remove('on'); loadUsers(); }
    }, 'حذف نهایی');
  };

  /* عکس لحظه‌ای فیلدهای ویرایش تا فقط تغییرات ارسال شود */
  const snap = {};
  root.querySelectorAll('[data-e]').forEach(function (el) { snap[el.dataset.e] = el.value; });

  H['save-edit'] = async function () {
    const body = {};
    root.querySelectorAll('[data-e]').forEach(function (el) {
      const k = el.dataset.e, v = el.value;
      if (v === snap[k]) return;
      if (k === 'phone' && v.indexOf('*') !== -1) return;
      if (k === 'gender' || k === 'coins' || k === 'level' || k === 'xp' || k === 'points' ||
        k === 'wins' || k === 'plays' || k === 'friendLimit') body[k] = parseInt(v, 10) || 0;
      else body[k] = v;
    });
    if (!Object.keys(body).length) { bad('تغییری اعمال نشده است'); return; }
    const j = await act(U + '/edit', body);
    if (j) {
      if (body.username) cur.username = body.username;
      done('پروفایل ذخیره شد');
    }
  };
  H['wall-add'] = async function () {
    const t = $('wp-title'), c = $('wp-body');
    if (!t || !t.value.trim()) { bad('عنوان پست الزامی است'); return; }
    if (await act(U + '/blackpost/add', { title: t.value.trim(), content: (c ? c.value : '').trim() })) {
      ok('پست ثبت شد'); loadWall();
    }
  };
  H['wall-del'] = function (btn) {
    const pid = btn.dataset.pid;
    ask('حذف پست دیوار', [{ type: 'note', label: 'این پست از دیوار کاربر حذف شود؟' }], async function () {
      const j = await api('/api/admin/blackpost/' + encodeURIComponent(pid), { method: 'DELETE' });
      if (j.success) { ok('پست حذف شد'); loadWall(); }
      else bad(j.forbidden ? 'دسترسی سازنده لازم است' : (j.error || 'حذف نشد'));
    }, 'حذف کن');
  };

  H['wall-edit'] = function (btn) {
    const pid = btn.dataset.pid;
    const wp = btn.closest('.wp');
    const oldT = wp ? wp.querySelector('.wp-h b').textContent : '';
    const oldC = wp ? wp.querySelector('.wp-b').textContent : '';
    ask('ویرایش پست دیوار', [
      { key: 'title', label: 'عنوان', type: 'text', value: oldT },
      { key: 'content', label: 'متن', type: 'textarea', value: oldC }
    ], async function (v) {
      if (await act('/api/admin/blackpost/' + encodeURIComponent(pid) + '/edit',
        { title: v.title || '', content: v.content || '' })) { ok('پست ویرایش شد'); loadWall(); }
    }, 'ذخیره');
  };

  root.onclick = function (e) {
    const b = e.target.closest('[data-a]');
    if (!b || !root.contains(b)) return;
    const fn = H[b.dataset.a];
    if (fn) { e.preventDefault(); fn(b); }
  };
}

/* ---------- گزارش‌ها ---------- */
const REASON_FA = ['اسپم', 'توهین', 'محتوای غیراخلاقی', 'تقلب', 'آزار و اذیت', 'خشونت', 'سایر'];
const RTYPE_FA = ['کاربر', 'پیام', 'پست دیوار', 'عکس پروفایل', 'بیوگرافی', 'استوری'];

async function loadReports() {
  const box = $('reports-list');
  box.className = 'loading';
  box.innerHTML = '<span class="spin"></span>';
  const j = await api('/api/admin/reports');
  if (!j.success) {
    box.className = '';
    box.innerHTML = '<div class="empty">' + (j.forbidden ? 'دسترسی ندارید' : esc(j.error || 'خطا')) + '</div>';
    return;
  }
  const list = j.list || [];
  $('rep-count').textContent = FA(list.length) + ' گزارش باز';
  box.className = '';
  if (!list.length) { box.innerHTML = '<div class="empty">گزارش بازی وجود ندارد ✨</div>'; return; }
  box.innerHTML = list.map(repCard).join('');
  box.querySelectorAll('[data-ra]').forEach(function (b) {
    b.onclick = function () { repAction(b.dataset.ra, b.dataset.rid, b); };
  });
}

function repCard(r) {
  const rep = r.reporter_username_db || r.reporter_username || 'ناشناس';
  const tgt = r.target_username_db || r.target_username || 'ناشناس';
  const isGame = (r.details || '').indexOf('گزارش بازی') === 0;
  const msg = (r.target_content || '').trim();
  return '<div class="rep">' +
    '<div class="rep-head">' +
    '<span class="tag bad">' + esc(REASON_FA[r.reason] || 'نامشخص') + '</span>' +
    '<span class="tag info">' + esc(RTYPE_FA[r.type] || 'نامشخص') + '</span>' +
    (isGame ? '<span class="tag warn">گزارش نقاشی</span>' : '') +
    '<span class="tiny muted" class="admin-js-style-10">' + when(r.created_at) + '</span>' +
    '</div>' +
    '<div class="rep-vs">' +
    '<div class="rep-side" data-uname="' + esc(rep) + '"><div class="role">گزارش‌دهنده</div>' +
    av(rep, r.reporter_avatar) + '</div>' +
    '<div class="rep-arrow">⟵</div>' +
    '<div class="rep-side" data-uname="' + esc(tgt) + '"><div class="role">کاربر گزارش‌شده</div>' +
    av(tgt, r.target_avatar) + '</div>' +
    '</div>' +
    (msg ? '<div class="rep-msg">' + esc(msg) + '</div>'
         : '<div class="rep-msg none">متنی برای این گزارش ثبت نشده است.</div>') +
    (r.details ? '<div class="kv"><span>توضیح گزارش‌دهنده</span><b>' + esc(r.details) + '</b></div>' : '') +
    (r.staff_reply ? '<div class="kv"><span>پاسخ پرسنل</span><b>' + esc(r.staff_reply) + '</b></div>' : '') +
    '<div class="btn-row" class="admin-js-style-11">' +
    '<button class="btn ok sm" data-ra="approve" data-rid="' + esc(r.id) + '">تأیید و جریمه</button>' +
    '<button class="btn ghost sm" data-ra="reject" data-rid="' + esc(r.id) + '">رد گزارش</button>' +
    '<button class="btn sm" data-ra="reply" data-rid="' + esc(r.id) + '">پاسخ به گزارش‌دهنده</button>' +
    (isGame ? '<button class="btn warn sm" data-ra="replay" data-rid="' + esc(r.id) + '">تماشای فیلم نقاشی</button>' +
      '<button class="btn bad sm" data-ra="guilty" data-rid="' + esc(r.id) + '">حکم: مجرم</button>' +
      '<button class="btn ok sm" data-ra="innocent" data-rid="' + esc(r.id) + '">حکم: بی‌گناه</button>' : '') +
    '</div></div>';
}

async function repAction(a, rid, btn) {
  const R = '/api/admin/reports/' + encodeURIComponent(rid);
  if (a === 'approve') {
    ask('تأیید گزارش و جریمه', [
      { type: 'note', label: 'فقط کسر سکه ممکن است (پیش‌فرض ۱۵، حداکثر ۵۰). جام و سطح هرگز کسر نمی‌شود.' },
      { key: 'penaltyCoins', label: 'مقدار جریمه (سکه)', type: 'number', value: 15 }
    ], async function (v) {
      if (await act(R + '/action', { action: 'approve', penaltyCoins: parseInt(v.penaltyCoins, 10) || 15 }))
        { ok('گزارش تأیید و جریمه اعمال شد'); loadReports(); }
    }, 'تأیید و جریمه');
    return;
  }
  if (a === 'reject') {
    ask('رد گزارش', [{ type: 'note', label: 'این گزارش بی‌مورد تشخیص داده شود؟' }], async function () {
      if (await act(R + '/action', { action: 'reject' })) { ok('گزارش رد شد'); loadReports(); }
    }, 'رد کن');
    return;
  }
  if (a === 'reply') {
    ask('پاسخ به گزارش‌دهنده', [
      { key: 'reply', label: 'متن پاسخ (حداکثر ۳۰۰ کاراکتر)', type: 'textarea' }
    ], async function (v) {
      if (!String(v.reply || '').trim()) { bad('متن پاسخ لازم است'); return; }
      if (await act(R + '/reply', { reply: v.reply })) { ok('پاسخ ارسال شد'); loadReports(); }
    }, 'ارسال پاسخ');
    return;
  }
  if (a === 'guilty' || a === 'innocent') {
    const fa = a === 'guilty' ? 'مجرم' : 'بی‌گناه';
    ask('صدور حکم: ' + fa, [{ type: 'note', label: a === 'guilty'
      ? 'نقاش ۱۰ سکه جریمه و ۵ سکه به گزارش‌دهنده داده می‌شود. پس از حکم، فیلم نقاشی حذف می‌شود.'
      : 'گزارش‌دهنده ۵ سکه جریمه می‌شود. پس از حکم، فیلم نقاشی حذف می‌شود.' }],
      async function () {
        if (await act(R + '/verdict', { verdict: a })) { ok('حکم ثبت شد'); loadReports(); }
      }, 'ثبت حکم ' + fa);
    return;
  }
  if (a === 'replay') {
    btn.disabled = true;
    const j = await api('/api/reports/drawing/' + encodeURIComponent(rid));
    btn.disabled = false;
    if (!j.success) { bad(j.error || 'فیلم نقاشی موجود نیست'); return; }
    showReplay(j.data);
  }
}

/* ---------- پخش فیلم نقاشی گزارش‌شده ---------- */
let rpTimer = null;
function showReplay(d) {
  let ov = $('ov-replay');
  if (!ov) {
    ov = document.createElement('div');
    ov.className = 'ov'; ov.id = 'ov-replay';
    ov.innerHTML = '<div class="modal"><div class="modal-head"><b id="rp-title">فیلم نقاشی گزارش‌شده</b>' +
      '<button class="x" data-close>×</button></div><div class="modal-body">' +
      '<div class="kv"><span>کلمه</span><b id="rp-word"></b></div>' +
      '<div class="kv"><span>نقاش</span><b id="rp-drawer"></b></div>' +
      '<div class="kv"><span>گزارش‌دهنده</span><b id="rp-reporter"></b></div>' +
      '<div class="kv"><span>زمان</span><b id="rp-time"></b></div>' +
      '<canvas id="rp-cv" width="700" height="440" class="admin-replay-canvas"></canvas>' +
      '<div class="btn-row" class="admin-js-style-11">' +
      '<button class="btn pri sm" id="rp-play">پخش از ابتدا</button>' +
      '<button class="btn ghost sm" id="rp-all">نمایش کامل</button></div></div></div>';
    document.body.appendChild(ov);
    ov.addEventListener('click', function (e) {
      if (e.target === ov || e.target.closest('[data-close]')) closeReplay();
    });
  }
  const strokes = (d.strokes || []).map(function (s) { return s.p || s; });
  $('rp-word').textContent = d.word || '—';
  $('rp-drawer').textContent = d.drawer || '—';
  $('rp-reporter').textContent = d.reporter || '—';
  $('rp-time').textContent = when(d.time || 0);
  const cv = $('rp-cv'), cx = cv.getContext('2d');
  function clear() { cx.clearRect(0, 0, cv.width, cv.height); }
  function seg(s) {
    cx.strokeStyle = s.erase ? '#12102a' : (s.color || '#ffffff');
    cx.fillStyle = cx.strokeStyle;
    cx.lineWidth = (s.size || 4) * (cv.width / 700);
    cx.lineCap = 'round'; cx.lineJoin = 'round';
    if (s.type === 'dot') {
      cx.beginPath();
      cx.arc(s.x * cv.width, s.y * cv.height, Math.max(1, cx.lineWidth / 2), 0, Math.PI * 2);
      cx.fill();
    } else {
      cx.beginPath();
      cx.moveTo(s.x1 * cv.width, s.y1 * cv.height);
      cx.lineTo(s.x2 * cv.width, s.y2 * cv.height);
      cx.stroke();
    }
  }
  function drawAll() { clear(); strokes.forEach(seg); }
  function play() {
    clearInterval(rpTimer); clear();
    let i = 0, step = Math.max(1, Math.ceil(strokes.length / 400));
    rpTimer = setInterval(function () {
      if (!ov.classList.contains('on')) { clearInterval(rpTimer); return; }
      for (let k = 0; k < step && i < strokes.length; k++, i++) seg(strokes[i]);
      if (i >= strokes.length) clearInterval(rpTimer);
    }, 16);
  }
  $('rp-play').onclick = play;
  $('rp-all').onclick = function () { clearInterval(rpTimer); drawAll(); };
  ov.classList.add('on');
  play();
}
function closeReplay() {
  clearInterval(rpTimer);
  const ov = $('ov-replay');
  if (ov) ov.classList.remove('on');
}

/* ---------- خروجی شماره‌ها: endpoint باید در server.js با احراز هویت creator پیاده‌سازی شود ---------- */
function loadPhoneExport() {
  const status = $('phone-export-status');
  if (!isCreator()) { if (status) status.textContent = 'این امکان فقط برای سازنده فعال است.'; return; }
  if (status) status.textContent = 'گروه موردنظر را انتخاب و فایل TXT را دریافت کنید.';
}
$('phone-export-btn').onclick = async function () {
  if (!isCreator()) { bad('این امکان فقط برای سازنده فعال است'); return; }
  const chosen = document.querySelector('input[name="phone-export-group"]:checked');
  const days = chosen ? chosen.value : 'all';
  const status = $('phone-export-status');
  const btn = $('phone-export-btn');
  btn.disabled = true; if (status) status.textContent = 'در حال آماده‌سازی خروجی امن…';
  try {
    const headers = { 'Accept': 'text/plain, application/json' };
    if (state.token) headers.Authorization = 'Bearer ' + state.token;
    const response = await fetch('/api/admin/export-phones?inactiveDays=' + encodeURIComponent(days), { headers: headers, cache: 'no-store' });
    if (response.status === 401) { logout(true); return; }
    if (!response.ok) {
      let msg = 'سرویس خروجی در سرور فعال نیست. برای فعال‌سازی، فایل server.js لازم است.';
      try { const j = await response.clone().json(); if (j.error) msg = j.error; } catch (_) {}
      throw new Error(msg);
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'blackboard-phones-' + (days === 'all' ? 'all' : days + '-days-inactive') + '.txt';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    if (status) status.textContent = 'دانلود فایل آغاز شد.';
  } catch (e) { if (status) status.textContent = e.message || 'خطا در دریافت خروجی'; bad(e.message || 'خروجی دریافت نشد'); }
  finally { btn.disabled = false; }
};
$('phone-export-refresh').onclick = loadPhoneExport;

/* ---------- پرسنل ---------- */
async function loadStaff() {
  const tb = $('staff-rows');
  tb.innerHTML = '<tr><td colspan="6" class="loading"><span class="spin"></span></td></tr>';
  const j = await api('/api/admin/staff-list');
  if (!j.success) {
    tb.innerHTML = '<tr><td colspan="6" class="empty">' +
      (j.forbidden ? 'مدیریت پرسنل فقط برای سازنده و پشتیبان ارشد است' : esc(j.error || 'خطا')) + '</td></tr>';
    return;
  }
  const list = j.staff || [];
  $('st-count').textContent = FA(list.length) + ' نفر';
  if (!list.length) { tb.innerHTML = '<tr><td colspan="6" class="empty">پرسنلی ثبت نشده</td></tr>'; return; }
  tb.innerHTML = list.map(function (s) {
    return '<tr>' +
      '<td>' + av(s.username, s.avatar) + '</td>' +
      '<td>' + roleTag(s.role, s.owner ? 'سازندهٔ اصلی' : '') + '</td>' +
      '<td>' + (s.code ? '<span class="code">' + esc(s.code) + '</span>' : '<span class="muted">—</span>') + '</td>' +
      '<td class="num">' + FA(s.coins) + '</td>' +
      '<td class="tiny muted">' + when(s.joinedAt || 0) + '</td>' +
      '<td class="acts">' +
      '<button class="btn xs pri" data-uid="' + esc(s.id) + '" data-nm="' + esc(s.username) + '">پرونده</button> ' +
      /* ردیفِ مالک/خودِ کاربر دکمهٔ عزل ندارد و هیچ متنی هم کنارش نمی‌آید (خواستهٔ کاربر). */
      ((s.owner || (state.me && s.id === state.me.id))
        ? ''
        : (s.role === 'creator' && !isCreator()
          ? '<span class="muted tiny">عزل سازنده مجاز نیست</span>'
          : '<button class="btn xs bad" data-demote="' + esc(s.id) + '" data-nm="' + esc(s.username) +
            '">عزل</button>')) + '</td></tr>';
  }).join('');
  tb.querySelectorAll('[data-demote]').forEach(function (b) {
    b.onclick = function () {
      ask('عزل ' + b.dataset.nm, [{ type: 'note', label: 'نقش این کاربر به «کاربر عادی» تغییر کند؟' }],
        async function () {
          if (await act('/api/admin/user/' + b.dataset.demote + '/role', { role: 'user', code: '' })) {
            ok('عزل انجام شد'); loadStaff();
          }
        }, 'عزل کن');
    };
  });
}

$('st-add').onclick = async function () {
  const u = $('st-user').value.trim(), r = $('st-role').value, c = $('st-code').value.trim();
  if (!u) { bad('نام کاربری را وارد کنید'); return; }
  if (await act('/api/admin/staff/add', { username: u, role: r, code: c }, 'پرسنل اضافه شد')) {
    $('st-user').value = ''; $('st-code').value = ''; loadStaff();
  }
};

/* ---------- اعلان‌ها ---------- */
function loadNotify() { /* فرم‌محور است؛ داده‌ای برای بارگذاری ندارد */ }

$('nt-all').onclick = async function () {
  const t = $('nt-title').value.trim();
  if (!t) { bad('عنوان لازم است'); return; }
  const body = {
    title: t, message: $('nt-body').value, showDialog: $('nt-dialog').checked,
    link: $('nt-link').value.trim(), buttons: [],
    mandatory: $('nt-mandatory').checked
  };
  if (await act('/api/admin/notify-all', body, 'پیام همگانی ارسال شد')) {
    $('nt-title').value = ''; $('nt-body').value = ''; $('nt-link').value = '';
    $('nt-mandatory').checked = false;
  }
};
$('nt-hide').onclick = function () {
  ask('بستن آخرین دیالوگ', [{ type: 'note', label: 'آخرین اعلان فعال برای همه بسته شود؟' }],
    async function () { await act('/api/admin/announce/hide-latest', null, 'دیالوگ بسته شد'); }, 'ببند');
};
$('n1-send').onclick = async function () {
  const u = $('n1-user').value.trim(), t = $('n1-title').value.trim();
  if (!u) { bad('نام کاربری لازم است'); return; }
  if (!t) { bad('عنوان لازم است'); return; }
  if (await act('/api/admin/notify-user', { username: u, title: t, message: $('n1-body').value },
    'پیام ارسال شد')) { $('n1-title').value = ''; $('n1-body').value = ''; }
};
$('an-send').onclick = async function () {
  const t = $('an-title').value.trim();
  if (!t) { bad('عنوان لازم است'); return; }
  if (await act('/api/admin/announce',
    { kind: $('an-kind').value, title: t, body: $('an-body').value, config: { link: '', buttons: [] } },
    'اعلان منتشر شد')) { $('an-title').value = ''; $('an-body').value = ''; }
};
$('psh-send').onclick = async function () {
  const t = $('psh-title').value.trim();
  if (!t) { bad('عنوان لازم است'); return; }
  const body = {
    title: t, body: $('psh-body').value,
    image: $('psh-image').value.trim(), bigImage: $('psh-bigimage').value.trim(),
    link: $('psh-link').value.trim()
  };
  if (await act('/api/admin/push', body, 'نوتیف به همه ارسال شد')) {
    $('psh-title').value = ''; $('psh-body').value = '';
    $('psh-image').value = ''; $('psh-bigimage').value = ''; $('psh-link').value = '';
  }
};

/* ---------- اقتصاد بازی ---------- */
const ECO_MODES = ['competitive', 'scoring', 'friendly', 'elimination'];
const TASK_FA = { telegram: 'عضویت تلگرام', rubika: 'عضویت روبیکا',
  bazaar_review: 'نظر در کافه‌بازار', myket_review: 'نظر در مایکت' };

async function loadEconomy() {
  const box = $('eco-modes');
  box.innerHTML = '<div class="loading"><span class="spin"></span></div>';
  const j = await api('/api/admin/economy');
  if (!j.success) {
    box.innerHTML = '<div class="empty">' + (j.forbidden ? 'دسترسی ندارید' : esc(j.error || 'خطا')) + '</div>';
    return;
  }
  const e = j.economy || {};
  state.economy = e;
  box.innerHTML = ECO_MODES.map(function (m) {
    const c = e[m] || {};
    return '<div class="card" class="admin-js-style-12">' +
      '<h3>' + esc(c.emoji || '🎮') + ' ' + esc(c.name || m) +
      '<span class="hint">' + FA(c.players || 0) + ' نفره</span></h3>' +
      '<div class="field"><label>ورودی (جم)</label><input class="inp" type="number" data-eco="' + m +
      '.entryFee" value="' + (c.entryFee || 0) + '"></div>' +
      '<div class="field"><label>جوایز به ترتیب رتبه (با کاما)</label><input class="inp" dir="ltr" data-eco="' +
      m + '.prizes" value="' + esc((c.prizes || []).join(',')) + '"></div>' +
      '</div>';
  }).join('');
  $('eco-c2g-c').value = (e.coinToGemRate || {}).coins || 0;
  $('eco-c2g-g').value = (e.coinToGemRate || {}).gems || 0;
  $('eco-daily').value = ((e.dailyReward || {}).options || []).join(',');
  $('eco-weights').value = ((e.dailyReward || {}).weights || []).join(',');
  $('eco-tasks').innerHTML = Object.keys(e.taskRewards || {}).map(function (k) {
    return '<div class="field"><label>' + esc(TASK_FA[k] || k) + ' (جم)</label>' +
      '<input class="inp" type="number" data-task="' + esc(k) + '" value="' + (e.taskRewards[k] || 0) + '"></div>';
  }).join('') + '<div class="field"><label>پاداش هر تبلیغ (جم)</label>' +
    '<input class="inp" type="number" id="eco-ad" value="' + ((e.adReward || {}).gems || 0) + '"></div>' +
    '<div class="field"><label>حداکثر تبلیغ روزانه</label>' +
    '<input class="inp" type="number" id="eco-admax" value="' + ((e.adReward || {}).maxPerDay || 0) + '"></div>';
}

$('eco-save').onclick = async function () {
  const body = {};
  document.querySelectorAll('[data-eco]').forEach(function (el) {
    const parts = el.dataset.eco.split('.');
    if (!body[parts[0]]) body[parts[0]] = {};
    if (parts[1] === 'prizes') {
      body[parts[0]].prizes = el.value.split(',').map(function (x) { return parseInt(x.trim(), 10) || 0; });
    } else body[parts[0]].entryFee = parseInt(el.value, 10) || 0;
  });
  body.coinToGemRate = {
    coins: parseInt($('eco-c2g-c').value, 10) || 0,
    gems: parseInt($('eco-c2g-g').value, 10) || 0
  };
  const nums = function (s) {
    return String(s).split(',').map(function (x) { return parseInt(x.trim(), 10) || 0; })
      .filter(function (x) { return !isNaN(x); });
  };
  body.dailyReward = { options: nums($('eco-daily').value), weights: nums($('eco-weights').value) };
  const tr = {};
  document.querySelectorAll('[data-task]').forEach(function (el) {
    tr[el.dataset.task] = parseInt(el.value, 10) || 0;
  });
  body.taskRewards = tr;
  body.adReward = {
    gems: parseInt($('eco-ad').value, 10) || 0,
    maxPerDay: parseInt($('eco-admax').value, 10) || 0
  };
  if (await act('/api/admin/economy', body, 'تنظیمات اقتصاد ذخیره شد')) loadEconomy();
};

/* ---------- تراکنش‌ها ---------- */
const STORE_FA = { myket: 'مایکت', cafebazaar: 'کافه بازار', bazaar: 'کافه بازار',
  poolakey: 'کافه بازار', zarinpal: 'زرین‌پال' };

async function loadPurchases() {
  const tb = $('pu-rows');
  tb.innerHTML = '<tr><td colspan="7" class="loading"><span class="spin"></span></td></tr>';
  const p = state.purchases;
  const j = await api('/api/admin/purchases?page=' + p.page + '&store=' +
    encodeURIComponent(p.store) + '&q=' + encodeURIComponent(p.q));
  if (!j.success) {
    tb.innerHTML = '<tr><td colspan="7" class="empty">' +
      (j.forbidden ? 'تراکنش‌ها فقط برای سازنده و پشتیبان ارشد در دسترس است' : esc(j.error || 'خطا')) + '</td></tr>';
    $('pu-total').textContent = '';
    return;
  }
  p.pages = j.pages || 1;
  $('pu-total').textContent = FA(j.total || 0) + ' تراکنش';
  $('pu-page').textContent = 'صفحه ' + FA(j.page || 1) + ' از ' + FA(p.pages || 1);
  const list = j.purchases || [];
  if (!list.length) { tb.innerHTML = '<tr><td colspan="7" class="empty">تراکنشی یافت نشد</td></tr>'; return; }
  tb.innerHTML = list.map(function (x) {
    return '<tr>' +
      '<td><a class="lnk" data-uname="' + esc(x.username) + '">' + esc(x.username) + '</a></td>' +
      // Item 34: a gifted subscription is still the buyer's transaction, so the row stays under their
      // name and the recipient is noted beside the plan - which is the only place the two differ.
      '<td>' + esc(x.plan_title || x.plan || '—') + '<div class="tiny muted" dir="ltr">' + esc(x.plan) + '</div>' +
        (x.giftedTo ? '<div class="tiny" class="admin-js-style-13">🎁 هدیه به ' + esc(x.giftedTo) + '</div>' : '') + '</td>' +
      '<td class="tiny">' + esc(x.price_text || '—') + '</td>' +
      '<td class="num">' + FA(x.coins_granted) + '</td>' +
      '<td class="num">' + FA(x.days_granted) + '</td>' +
      '<td><span class="tag info">' + esc(STORE_FA[x.store] || x.store) + '</span></td>' +
      '<td class="tiny muted">' + when(x.created_at) + '</td></tr>';
  }).join('');
}
$('pu-go').onclick = function () {
  state.purchases.q = $('pu-q').value.trim();
  state.purchases.store = $('pu-store').value;
  state.purchases.page = 1;
  loadPurchases();
};
$('pu-q').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('pu-go').click(); });
$('pu-prev').onclick = function () {
  if (state.purchases.page > 1) { state.purchases.page--; loadPurchases(); }
};
$('pu-next').onclick = function () {
  if (state.purchases.page < state.purchases.pages) { state.purchases.page++; loadPurchases(); }
};

/* ---------- دعوت دوستان (آیتم ۲۱) ---------- */
/* One request, grouped client-side, because the whole list is at most a thousand rows and the search
   box has to filter both inviters and the people under them - which a server-side LIKE on one column
   cannot do. state.invites keeps the last payload so typing in the box re-renders instead of re-fetching. */
async function loadInvites() {
  const box = $('iv-list');
  box.innerHTML = '<div class="loading"><span class="spin"></span></div>';
  const j = await api('/api/admin/invites');
  if (!j.success) {
    box.innerHTML = '<div class="empty">' +
      (j.forbidden ? 'این بخش فقط برای سازنده و پشتیبان ارشد است' : esc(j.error || 'خطا')) + '</div>';
    $('iv-total').textContent = '';
    return;
  }
  state.invites = j;
  const rw = j.reward || {};
  /* Item 12: both halves are paid automatically at signup now, so this panel is a record of who
     invited whom rather than a to-do list. The settle button stays for the rewards that were paid
     by hand before that change, and for un-ticking a row somebody marked wrong. */
  $('iv-reward').textContent = 'هدیه ثبت‌نام با کد دعوت: ' + FA(rw.gems || 0) + ' بلک جم به کاربر تازه و ' +
    FA(rw.inviterGems || 0) + ' بلک جم به دعوت کننده — هر دو به صورت خودکار پرداخت می‌شوند. ' +
    'این فهرست فقط سابقه است؛ دکمه «تسویه» برای هدیه‌هایی است که پیش از این تغییر دستی پرداخت شده‌اند.';
  renderInvites();
}
function renderInvites() {
  const j = state.invites;
  if (!j) return;
  const box = $('iv-list');
  const term = ($('iv-q').value || '').trim().toLowerCase();
  /* A search hits either side of the relationship: you look for "who invited this person" as often as
     "who has this person invited", so a match on an invitee keeps the inviter's whole card. */
  let groups = j.inviters || [];
  if (term) {
    groups = groups.filter(function (g) {
      if ((g.username || '').toLowerCase().indexOf(term) !== -1) return true;
      if ((g.code || '').toLowerCase().indexOf(term) !== -1) return true;
      return (g.invitees || []).some(function (u) { return (u.username || '').toLowerCase().indexOf(term) !== -1; });
    });
  }
  const unpaidAll = (j.inviters || []).reduce(function (a, g) { return a + (g.unpaid || 0); }, 0);
  $('iv-total').textContent = FA(j.total || 0) + ' دعوت' + (unpaidAll ? ' • ' + FA(unpaidAll) + ' تسویه‌نشده' : '');
  if (!groups.length) { box.innerHTML = '<div class="empty">دعوتی یافت نشد</div>'; return; }
  box.innerHTML = groups.map(function (g) {
    return '<div class="iv-card">' +
      '<div class="iv-head">' +
        av(g.username, g.avatar, 'کد: ' + (g.code || '—')) +
        '<div class="iv-badges">' + roleTag(g.role === 4 ? 'senior' : g.role === 3 ? 'creator' :
          g.role === 2 ? 'moderator' : g.role === 1 ? 'support' : 'user') +
          '<span class="tag">' + FA(g.invitees.length) + ' دعوت</span>' +
          (g.unpaid ? '<span class="tag bad">' + FA(g.unpaid) + ' تسویه‌نشده</span>' :
                      '<span class="tag ok">تسویه کامل</span>') +
        '</div>' +
      '</div>' +
      '<div class="iv-people">' + g.invitees.map(function (u) {
        return '<div class="iv-person' + (u.paid ? ' paid' : '') + '">' +
          av(u.username, u.avatar, when(u.at)) +
          '<button class="btn xs ' + (u.paid ? 'warn' : 'pri') + '" data-ivpaid="' + esc(u.id) +
            '" data-ivval="' + (u.paid ? '0' : '1') + '">' + (u.paid ? 'لغو تسویه' : 'تسویه') + '</button>' +
        '</div>';
      }).join('') + '</div>' +
    '</div>';
  }).join('');
  box.querySelectorAll('[data-ivpaid]').forEach(function (b) {
    b.onclick = async function () {
      b.disabled = true;
      const r = await api('/api/admin/invites/' + encodeURIComponent(b.dataset.ivpaid) + '/paid',
        { body: { paid: b.dataset.ivval === '1' } });
      b.disabled = false;
      if (!r.success) return bad(r.error || 'انجام نشد');
      ok(b.dataset.ivval === '1' ? 'تسویه ثبت شد' : 'تسویه لغو شد');
      loadInvites();
    };
  });
}
$('iv-go').onclick = renderInvites;
$('iv-q').addEventListener('keydown', function (e) { if (e.key === 'Enter') renderInvites(); });

/* ---------- محصولات فروشگاه ---------- */
async function loadProducts() {
  const tb = $('pr-rows');
  tb.innerHTML = '<tr><td colspan="8" class="loading"><span class="spin"></span></td></tr>';
  const j = await api('/api/admin/myket-products');
  if (!j.success) {
    tb.innerHTML = '<tr><td colspan="8" class="empty">' + esc(j.error || 'خطا') + '</td></tr>';
    return;
  }
  const list = j.products || [];
  if (!list.length) { tb.innerHTML = '<tr><td colspan="8" class="empty">محصولی ثبت نشده</td></tr>'; return; }
  tb.innerHTML = list.map(function (p) {
    return '<tr>' +
      '<td dir="ltr" class="tiny">' + esc(p.plan) + '</td>' +
      '<td>' + esc(p.title || '—') + '</td>' +
      '<td class="tiny">' + (p.kind === 'subscription' ? 'اشتراک' : 'سکه') + '</td>' +
      '<td class="num">' + FA(p.coins || 0) + '</td>' +
      '<td class="num">' + FA(p.days || 0) + '</td>' +
      '<td class="tiny">' + esc(p.price_text || '—') + '</td>' +
      '<td>' + (p.active ? '<span class="tag ok">فعال</span>' : '<span class="tag bad">غیرفعال</span>') + '</td>' +
      '<td class="acts"><button class="btn xs" data-pedit=\'' +
      esc(JSON.stringify(p)) + '\'>ویرایش</button> <button class="btn xs warn" data-ptog=\'' +
      esc(JSON.stringify(p)) + '\'>' + (p.active ? 'غیرفعال' : 'فعال') + '</button></td></tr>';
  }).join('');
  tb.querySelectorAll('[data-pedit]').forEach(function (b) {
    b.onclick = function () {
      const p = JSON.parse(b.dataset.pedit);
      $('pr-plan').value = p.plan || ''; $('pr-title').value = p.title || '';
      $('pr-kind').value = p.kind === 'subscription' ? 'subscription' : 'consumable';
      $('pr-coins').value = p.coins || 0; $('pr-days').value = p.days || 0;
      $('pr-price').value = p.price_text || ''; $('pr-rial').value = p.price_rial || 0;
      $('pr-plan').scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
  });
  tb.querySelectorAll('[data-ptog]').forEach(function (b) {
    b.onclick = async function () {
      const p = JSON.parse(b.dataset.ptog);
      p.active = !p.active;
      if (await act('/api/admin/myket-products', p, 'وضعیت محصول تغییر کرد')) loadProducts();
    };
  });
}
$('pr-save').onclick = async function () {
  const plan = $('pr-plan').value.trim();
  if (!plan) { bad('شناسه پلن لازم است'); return; }
  const body = {
    plan: plan, title: $('pr-title').value.trim(), kind: $('pr-kind').value,
    coins: parseInt($('pr-coins').value, 10) || 0, days: parseInt($('pr-days').value, 10) || 0,
    price_text: $('pr-price').value.trim(), price_rial: parseInt($('pr-rial').value, 10) || 0, active: true
  };
  if (await act('/api/admin/myket-products', body, 'محصول ذخیره شد')) loadProducts();
};

/* ---------- مأموریت‌های جم ---------- */
async function loadTasks() {
  const tb = $('tk-rows');
  tb.innerHTML = '<tr><td colspan="6" class="loading"><span class="spin"></span></td></tr>';
  const j = await api('/api/admin/gem-tasks?status=' + encodeURIComponent(state.tasksStatus));
  if (!j.success) {
    tb.innerHTML = '<tr><td colspan="6" class="empty">' + esc(j.error || 'خطا') + '</td></tr>';
    return;
  }
  const list = j.tasks || [];
  if (!list.length) { tb.innerHTML = '<tr><td colspan="6" class="empty">موردی وجود ندارد</td></tr>'; return; }
  tb.innerHTML = list.map(function (t) {
    const pending = t.status === 'pending';
    return '<tr>' +
      '<td><a class="lnk" data-uname="' + esc(t.username || '') + '">' + esc(t.username || 'ناشناس') + '</a></td>' +
      '<td>' + esc(TASK_FA[t.task_type] || t.task_type || '—') + '</td>' +
      '<td class="tiny" dir="ltr">' + esc(t.proof || t.user_input || '—') + '</td>' +
      '<td class="num">' + FA(t.gems_reward || 0) + '</td>' +
      '<td class="tiny muted">' + when(t.submitted_at) + '</td>' +
      '<td class="acts">' + (pending
        ? '<button class="btn xs ok" data-tk="1" data-id="' + esc(t.id) + '">تأیید</button> ' +
          '<button class="btn xs bad" data-tk="0" data-id="' + esc(t.id) + '">رد</button>'
        : '<span class="tag ' + (t.status === 'approved' ? 'ok">تأیید شده' : 'bad">رد شده') + '</span>') +
      '</td></tr>';
  }).join('');
  tb.querySelectorAll('[data-tk]').forEach(function (b) {
    b.onclick = async function () {
      if (await act('/api/admin/gem-tasks/' + b.dataset.id + '/review',
        { approve: b.dataset.tk === '1' }, 'ثبت شد')) loadTasks();
    };
  });
}
document.querySelectorAll('[data-ts]').forEach(function (c) {
  c.onclick = function () {
    document.querySelectorAll('[data-ts]').forEach(function (x) { x.classList.remove('on'); });
    c.classList.add('on');
    state.tasksStatus = c.dataset.ts;
    loadTasks();
  };
});

/* ---------- تنظیمات سایت ---------- */
const TOGGLES = [
  ['showAdBox', 'نمایش باکس تبلیغات'],
  ['showTournamentBox', 'نمایش باکس تورنمنت'],
  ['showLadderTourney', 'نمایش تورنمنت نردبانی'],
  ['showOnlineTourney', 'نمایش تورنمنت آنلاین'],
  ['otpEnabled', 'فعال بودن کد تأیید پیامکی'],
  ['showShopCoins', 'نمایش بخش سکه در فروشگاه'],
  ['showShopPremium', 'نمایش بخش پرمیوم در فروشگاه'],
  /* آیتم ۱۰ (دستهٔ چهاردهم): «این کادر موقعی نمایش داده بشه که گزینه ی اهنگ در پنل سازنده
     فعال باشه». این toggle مقدارِ songEnabled را ذخیره می‌کند؛ نوارِ آهنگِ چترومِ عمومی فقط
     وقتی روشن باشد و فایلی آپلود شده باشد دیده می‌شود. */
  ['songEnabled', 'نمایش نوار آهنگ در چت‌روم عمومی'],
  /* آیتم (دستهٔ جدید): «دکمه‌ای برای پخش خودکار آهنگ بزارم». روشن = آهنگ بدونِ لمسِ کاربر پخش می‌شود
     و دکمهٔ پلیِ دستیِ نوار حذف می‌ماند؛ سوییچِ «پخش آهنگ» در تنظیماتِ کاربر هم خودکار فعال می‌شود. */
  ['songAutoplay', 'پخش خودکار آهنگ (بدون لمس کاربر)'],
  /* برای حسابِ مالک که نشانِ «سازنده»اش پنهان است: خاموش = پشتیبان ارشد دیده می‌شود،
     روشن = نشانِ واقعیِ سازنده برمی‌گردد. فقط مالکِ اصلی این کلید را می‌بیند و تغییر می‌دهد. */
  ['revealHiddenCreator', 'فعال بودن وضعیت «سازنده» (نشان سازنده)']
];

async function loadSettings() {
  const j = await api('/api/settings');
  const m = (j && j.maintenance) || {};
  $('mt-on').checked = !!m.on;
  $('mt-title').value = m.title || 'در حال تعمیرات';
  $('mt-body').value = m.body || '';
  /* کلیدِ نمایشِ نشانِ سازندهٔ مخفی فقط برای مالکِ اصلی رندر می‌شود؛ سرور هم مستقلاً همین را
     کنترل می‌کند (canRevealRole). */
  $('tg-list').innerHTML = TOGGLES.filter(function (t) {
    return t[0] !== 'revealHiddenCreator' || (state.me && state.me.isRootOwner);
  }).map(function (t) {
    return '<label class="tiny" class="admin-js-style-14">' +
      '<input type="checkbox" data-tg="' + t[0] + '"' + (j[t[0]] !== false ? ' checked' : '') + '> ' +
      esc(t[1]) + '</label>';
  }).join('');
  $('tg-list').querySelectorAll('[data-tg]').forEach(function (el) {
    el.onchange = async function () {
      if (!await act('/api/admin/settings', { key: el.dataset.tg, value: el.checked }, 'ذخیره شد'))
        el.checked = !el.checked;
    };
  });
  /* آیتم ۱۰ (دستهٔ چهاردهم): نمایشِ آهنگِ فعلی (اگر قبلاً آپلود شده). songUrl از همان
     پاسخِ /api/settings می‌آید. null-guard چون کارت ممکن است در نسخهٔ قدیمِ پنل نباشد. */
  var _sc = $('song-current');
  if (_sc) _sc.textContent = j.songUrl ? ('آهنگ فعلی: ' + j.songUrl) : 'هنوز آهنگی آپلود نشده است.';
  const z = await api('/api/admin/zarinpal-config');
  if (z.success) {
    const c = z.config || z.zarinpal || {};
    $('zp-mid').value = c.merchantId || '';
    $('zp-sandbox').checked = !!c.sandbox;
  }
}
$('mt-save').onclick = async function () {
  const val = { on: $('mt-on').checked, title: $('mt-title').value.trim(),
    body: $('mt-body').value.trim(), buttons: [] };
  await act('/api/admin/settings', { key: 'maintenance', value: val },
    val.on ? 'حالت تعمیرات فعال شد' : 'حالت تعمیرات خاموش شد');
};
$('zp-save').onclick = async function () {
  await act('/api/admin/zarinpal-config',
    { merchantId: $('zp-mid').value.trim(), sandbox: $('zp-sandbox').checked }, 'درگاه ذخیره شد');
};
/* آیتم ۱۰ (دستهٔ چهاردهم): «اگر از پنلِ سازنده آهنگی آپلود کردم … آهنگ پخش شود». آپلودِ
   multipart به /api/admin/song (گیتِ isCreator سمتِ سرور). از الگوی FormDataِ آپلودِ استیکرِ
   رایگان پیروی می‌کند؛ api() خودش برای FormData هدرِ JSON نمی‌گذارد و Bearer را نگه می‌دارد. */
$('song-save').onclick = async function () {
  var inp = $('song-file');
  var f = inp && inp.files && inp.files[0];
  if (!f) { bad('یک فایل صوتی انتخاب کنید'); return; }
  var btn = this; btn.disabled = true;
  var fd = new FormData(); fd.append('song', f);
  var j = await api('/api/admin/song', { body: fd, method: 'POST' });
  btn.disabled = false;
  if (j && j.success) {
    ok('آهنگ آپلود شد');
    if (inp) inp.value = '';
    var _sc = $('song-current');
    if (_sc) _sc.textContent = j.url ? ('آهنگ فعلی: ' + j.url) : 'آهنگ آپلود شد.';
  } else {
    bad(j && j.forbidden ? 'برای این کار دسترسی سازنده لازم است' : ((j && j.error) || 'آپلود نشد'));
  }
};

/* ---------- استیکرها ---------- */
/* ---------- استیکرها ----------
   آیتم ۱۵: «فیکس کن ویرایش پک استیکر رو یعنی بتونی یک استیکر رو حذف کنی یا کل پک رو حذف
   کنی یا به پک استیکر اضافه کنی». هر چهار اندپوینتِ لازم از پیش در server.js بودند -
   POST /api/admin/sticker-packs (ساختن/افزودن)، POST /api/admin/sticker-upload (افزودنِ فایل
   به یک پک)، DELETE /api/admin/sticker-packs/:id/sticker (حذفِ یک استیکر) و
   POST //toggle-free-sticker - ولی پنل برای هیچکدام دکمه نداشت. تنها قیمت، فعال/غیرفعال و
   حذفِ کلِ پک در دسترس بود؛ یعنی نه میشد پکی ساخت نه دید چه استیکرهایی دارد. */
let SP_PACKS = [];    // آخرین پاسخِ /api/admin/sticker-packs
let SP_OPEN = null;   // آیدیِ پکی که ویرایشگرش باز است

async function spRefresh() {
  const j = await api('/api/admin/sticker-packs');
  if (j.success) SP_PACKS = j.packs || [];
  return j;
}
function spFind(id) { return SP_PACKS.find(function (p) { return p.id === id; }) || null; }

async function loadStickers() {
  const tb = $('sp-rows');
  tb.innerHTML = '<tr><td colspan="6" class="loading"><span class="spin"></span></td></tr>';
  const j = await spRefresh();
  if (!j.success) {
    tb.innerHTML = '<tr><td colspan="6" class="empty">' +
      (j.forbidden ? 'مدیریت استیکر فقط برای سازنده و پشتیبان ارشد است' : esc(j.error || 'خطا')) + '</td></tr>';
  } else {
    const packs = j.packs || [];
    tb.innerHTML = packs.length ? packs.map(function (p) {
      return '<tr>' +
        '<td>' + esc(p.name || p.id) + '<div class="tiny muted" dir="ltr">' + esc(p.id) + '</div></td>' +
        '<td class="num">' + FA((p.stickers || []).length) + '</td>' +
        '<td class="num">' + FA((p.freeStickers || []).length) + '</td>' +
        '<td class="num">' + FA(p.price || 0) + '</td>' +
        '<td>' + (p.active ? '<span class="tag ok">فعال</span>' : '<span class="tag bad">غیرفعال</span>') + '</td>' +
        '<td class="acts">' +
        '<button class="btn xs pri" data-spedit="' + esc(p.id) + '">استیکرها</button> ' +
        '<button class="btn xs" data-spprice="' + esc(p.id) + '" data-v="' + (p.price || 0) + '">قیمت</button> ' +
        '<button class="btn xs warn" data-sptog="' + esc(p.id) + '">' +
        (p.active ? 'غیرفعال' : 'فعال') + '</button> ' +
        '<button class="btn xs bad" data-spdel="' + esc(p.id) + '">حذف</button></td></tr>';
    }).join('') : '<tr><td colspan="6" class="empty">پکی ثبت نشده - با «+ پک جدید» یکی بسازید</td></tr>';
    tb.querySelectorAll('[data-spedit]').forEach(function (b) {
      b.onclick = function () { openPackEditor(b.dataset.spedit); };
    });
    tb.querySelectorAll('[data-sptog]').forEach(function (b) {
      b.onclick = async function () {
        if (await act('/api/admin/sticker-packs/' + encodeURIComponent(b.dataset.sptog) + '/toggle', null, 'وضعیت تغییر کرد'))
          loadStickers();
      };
    });
    tb.querySelectorAll('[data-spprice]').forEach(function (b) {
      b.onclick = function () {
        ask('قیمت پک استیکر', [{ key: 'price', label: 'قیمت (بلک جم 💎)', type: 'number', value: b.dataset.v }],
          async function (v) {
            if (await act('/api/admin/sticker-packs/' + encodeURIComponent(b.dataset.spprice) + '/set-price',
              { price: parseInt(v.price, 10) || 0 }, 'قیمت ذخیره شد')) loadStickers();
          }, 'ذخیره');
      };
    });
    tb.querySelectorAll('[data-spdel]').forEach(function (b) {
      b.onclick = function () { spDeletePack(b.dataset.spdel); };
    });
  }
  loadFreeStickers();
  loadStickerStaff();   // کارتِ دسترسیِ استیکر — فقط برای سازنده دیده می‌شود
}

/* ---------- دسترسیِ استیکر ---------- */
async function loadStickerStaff() {
  /* تستِ _t15 این تابع را بدونِ isCreator/api در sandbox اجرا می‌کند؛ در صفحهٔ واقعی همهٔ
     وابستگی‌ها هستند. تا در هیچ محیطی کرش نکند، کلِ بدنه در try/catch است. */
  try {
  const card = $('sticker-staff-card');
  if (!card) return;
  /* فقط سازنده این کارت را می‌بیند؛ برای بقیهٔ میزبان‌های استیکر پنهان می‌ماند. */
  card.hidden = !canPanel();
  if (!canPanel()) return;
  const list = $('sticker-staff-list');
  if (list) list.innerHTML = '<span class="muted tiny">در حال خواندن…</span>';
  const j = await api('/api/admin/sticker/staff');
  if (!j || !j.success) { if (list) list.innerHTML = '<span class="muted tiny">خطا</span>'; return; }
  const canEdit = !!j.canEdit;
  if (list) {
    const rows = j.staff || [];
    list.innerHTML = rows.length
      ? rows.map(function (u) {
          return '<span class="chip">@' + esc(u.username) +
            (canEdit ? ' <button class="btn xs bad" data-ssr="' + esc(u.id) + '">×</button>' : '') + '</span>';
        }).join('')
      : '<span class="muted tiny">کسی تعیین نشده — سازنده یک نام کاربری را در بالا وارد کند</span>';
    if (canEdit) {
      list.querySelectorAll('[data-ssr]').forEach(function (b) {
        b.onclick = async function () {
          const r = await act('/api/admin/sticker/staff', { remove: b.dataset.ssr }, 'دسترسی حذف شد');
          if (r) loadStickerStaff();
        };
      });
    }
  }
  if ($('sticker-staff-add')) {
    $('sticker-staff-add').onclick = async function () {
      const user = ($('sticker-staff-user').value || '').trim();
      if (!user) { bad('نام کاربری را وارد کنید'); return; }
      const r = await act('/api/admin/sticker/staff', { add: user }, 'دسترسی افزوده شد');
      if (r) { $('sticker-staff-user').value = ''; loadStickerStaff(); }
    };
  }
  } catch (_e) { /* در sandboxِ تست یا محیطی که وابستگی‌ها نیستند، بی‌صدا می‌گذرد */ }
}

/* ساختنِ یک پکِ تازه. خالی ساخته میشود و بلافاصله ویرایشگرش باز میشود تا مدیر همانجا
   فایلهایش را اضافه کند - وگرنه باید خودش حدس بزند دکمهی «استیکرها» کجاست. */
function spNew() {
  ask('پک استیکر جدید', [
    { key: 'name', label: 'نام پک', ph: 'مثلاً پک خنده' },
    { key: 'price', label: 'قیمت (بلک جم 💎) - صفر یعنی رایگان', type: 'number', value: 0 },
    { key: 'sort_order', label: 'ترتیب نمایش (کوچکتر = بالاتر)', type: 'number', value: 0 },
    { key: 'packId', label: 'آیدی پک (اختیاری - فقط حرف و عدد لاتین)', ph: 'خالی بگذارید تا خودش ساخته شود' },
    { type: 'note', label: 'پک خالی ساخته میشود و ویرایشگرش باز میشود؛ از همانجا استیکرهایش را اضافه کنید.' }
  ], async function (v) {
    const body = {
      name: String(v.name || '').trim(),
      price: parseInt(v.price, 10) || 0,
      sort_order: parseInt(v.sort_order, 10) || 0
    };
    const pid = String(v.packId || '').trim();
    if (pid) body.packId = pid;
    const r = await act('/api/admin/sticker-packs', body, 'پک ساخته شد');
    if (r) { loadStickers(); if (r.packId) openPackEditor(r.packId); }
  }, 'ساختن پک');
}

function openPackEditor(id) {
  SP_OPEN = id;
  $('ov-sp').classList.add('on');
  renderPackEditor();
}

/* بدنه‌ی ویرایشگر. هر بار از نو ساخته میشود تا پس از هر تغییر، شمارِ استیکرها و برچسبِ
   «رایگان» با واقعیتِ دیتابیس یکی باشد - نگه داشتنِ وضعیت در DOM همان چیزی است که باعث
   میشود یک حذفِ ناموفق همچنان حذف‌شده نشان داده شود. */
async function renderPackEditor() {
  const body = $('sp-edit-body');
  const id = SP_OPEN;
  if (!id) return;
  let p = spFind(id);
  if (!p) {
    body.innerHTML = '<div class="loading"><span class="spin"></span></div>';
    await spRefresh();
    p = spFind(id);
  }
  if (SP_OPEN !== id) return;   // در این فاصله پکِ دیگری باز شده؛ نکش روی آن
  if (!p) { body.innerHTML = '<div class="empty">پک یافت نشد</div>'; return; }
  $('sp-edit-title').textContent = '📦 ویرایش پک ' + (p.name || p.id);
  const list = p.stickers || [];
  const free = p.freeStickers || [];
  body.innerHTML =
    '<div class="sphead">' +
      '<span class="grow tiny muted" dir="ltr">' + esc(p.id) + '</span>' +
      '<span class="tag ' + (p.active ? 'ok' : 'bad') + '">' + (p.active ? 'فعال' : 'غیرفعال') + '</span>' +
      '<span class="tag info">' + FA(p.price || 0) + ' 💎</span>' +
      '<button class="btn xs" id="spe-meta">نام / قیمت / ترتیب</button>' +
      '<button class="btn xs bad" id="spe-del">حذف کل پک</button>' +
    '</div>' +
    '<div class="spbox">' +
      '<span class="spsec">➕ افزودن استیکر به این پک</span>' +
      '<div class="bar" class="admin-js-style-5">' +
        '<input class="inp" id="spe-file" type="file" accept="image/webp,image/png,image/gif,image/jpeg,video/webm,.tgs" multiple>' +
        '<button class="btn pri sm" id="spe-up">بارگذاری</button>' +
      '</div>' +
      '<p class="tiny muted" class="admin-js-style-15">WebP، GIF، PNG، JPG، WebM یا TGS - چند فایل را میتوانید با هم انتخاب کنید. استیکرهای ویدیویی باید WebM باشند و استیکرهای متحرکِ TGS (لاتيِ gzip‌شده).</p>' +
    '</div>' +
    '<span class="spsec">🖼 استیکرهای پک (' + FA(list.length) + ')' +
      (free.length ? ' - ' + FA(free.length) + ' تا رایگان' : '') + '</span>' +
    (list.length
      ? '<div class="spgrid">' + list.map(function (u) {
          const us = String(u);
          const isWebm = /\.webm$/i.test(us);
          const isFree = free.indexOf(u) >= 0;
          return '<div class="spcell' + (isFree ? ' is-free' : '') + '">' +
            '<button class="del" data-spdelone="' + esc(us) + '" title="حذف این استیکر" aria-label="حذف">×</button>' +
            '<div class="thumb">' + (isWebm
              ? '<video src="' + esc(us) + '" muted loop playsinline preload="metadata"></video>'
              : '<img src="' + esc(us) + '" alt="" loading="lazy">') + '</div>' +
            '<div class="nm" dir="ltr">' + esc(us.split('/').pop()) + '</div>' +
            '<button class="btn xs ' + (isFree ? 'ok' : 'ghost') + ' freebtn" data-spfree="' + esc(us) +
              '" data-on="' + (isFree ? '1' : '0') + '">' + (isFree ? '✓ رایگان' : 'رایگان کن') + '</button>' +
          '</div>';
        }).join('') + '</div>'
      : '<div class="empty">این پک هنوز استیکری ندارد - از بالا اضافه کنید</div>');

  const packUrl = '/api/admin/sticker-packs/' + encodeURIComponent(p.id);

  $('spe-meta').onclick = function () {
    ask('ویرایش مشخصات پک', [
      { key: 'name', label: 'نام پک', value: p.name || '' },
      { key: 'price', label: 'قیمت (بلک جم 💎) - صفر یعنی رایگان', type: 'number', value: p.price || 0 },
      { key: 'sort_order', label: 'ترتیب نمایش', type: 'number', value: p.sort_order || 0 }
    ], async function (v) {
      const r = await act(packUrl + '/set-price', {
        name: String(v.name || '').trim(),
        price: parseInt(v.price, 10) || 0,
        sort_order: parseInt(v.sort_order, 10) || 0
      }, 'ذخیره شد');
      if (r) { await loadStickers(); renderPackEditor(); }
    }, 'ذخیره');
  };

  $('spe-del').onclick = function () { spDeletePack(p.id, true); };

  $('spe-up').onclick = async function () {
    const f = $('spe-file');
    if (!f.files || !f.files.length) { bad('فایلی انتخاب نشده'); return; }
    const fd = new FormData();
    fd.append('packId', p.id);
    for (let i = 0; i < f.files.length; i++) fd.append('file' + i, f.files[i]);
    const btn = $('spe-up');
    btn.disabled = true; btn.innerHTML = '<span class="spin"></span> در حال بارگذاری…';
    const j = await api('/api/admin/sticker-upload', { body: fd, method: 'POST' });
    if (j.success) {
      const n = j.count || (j.files || []).length || f.files.length;
      ok(FA(n) + ' استیکر به پک اضافه شد');
      await loadStickers(); renderPackEditor();
    } else {
      btn.disabled = false; btn.textContent = 'بارگذاری';
      bad(j.forbidden ? 'برای این کار دسترسی سازنده یا پشتیبان ارشد لازم است' : (j.error || 'بارگذاری نشد'));
    }
  };

  /* حذفِ یک استیکر. فایل از روی دیسک هم پاک میشود، پس تأیید میگیرد - همان ask() که
     برای بقیه‌ی حذفهای پنل استفاده میشود. */
  body.querySelectorAll('[data-spdelone]').forEach(function (b) {
    b.onclick = function () {
      const u = b.dataset.spdelone;
      ask('حذف یک استیکر', [
        { type: 'note', label: 'فایل این استیکر برای همیشه از سرور پاک میشود و از فهرست رایگانها هم بیرون میرود. کاربرانی که پک را خریدهاند دیگر این استیکر را نمیبینند.' },
        { type: 'note', label: u }
      ], async function () {
        const r = await api(packUrl + '/sticker', { method: 'DELETE', body: { stickerUrl: u } });
        if (r.success) { ok('استیکر حذف شد'); await loadStickers(); renderPackEditor(); }
        else bad(r.forbidden ? 'برای این کار دسترسی سازنده لازم است' : (r.error || 'حذف نشد'));
      }, 'حذف کن');
    };
  });

  /* رایگان/پولی کردنِ یک استیکر داخل یک پکِ پولی. همان چیزی است که شیتِ پک در کلاینت
     (آیتم ۱۴) به آن برچسب «رایگان» میزند و stickerSendAllowed مجوزش را صادر میکند. */
  body.querySelectorAll('[data-spfree]').forEach(function (b) {
    b.onclick = async function () {
      const addFree = b.dataset.on !== '1';
      const r = await act(packUrl + '/toggle-free-sticker',
        { stickerUrl: b.dataset.spfree, addFree: addFree },
        addFree ? 'این استیکر رایگان شد' : 'این استیکر پولی شد');
      if (r) { await loadStickers(); renderPackEditor(); }
    };
  });
}

/* حذفِ کلِ پک - هم از ردیفِ جدول صدا زده میشود هم از ویرایشگر. afterClose میگوید که
   ویرایشگر باز بوده و باید بسته شود. */
function spDeletePack(id, fromEditor) {
  const p = spFind(id);
  ask('حذف پک استیکر', [
    { type: 'note', label: 'پک «' + ((p && p.name) || id) + '» و همه فایلهاش برای همیشه حذف میشوند و از موجودی کاربرانی که خریده بودندش هم بیرون میرود. این کار برگشت ندارد.' }
  ], async function () {
    const r = await api('/api/admin/sticker-packs/' + encodeURIComponent(id), { method: 'DELETE' });
    if (r.success) {
      ok('پک حذف شد');
      if (fromEditor || SP_OPEN === id) { SP_OPEN = null; $('ov-sp').classList.remove('on'); }
      await spRefresh(); loadStickers();
    } else bad(r.forbidden ? 'برای این کار دسترسی سازنده لازم است' : (r.error || 'حذف نشد'));
  }, 'حذف کن');
}

$('sp-new').onclick = spNew;
$('sp-reload').onclick = function () { loadStickers(); };


async function loadFreeStickers() {
  const box = $('fs-list');
  const j = await api('/api/admin/free-stickers');
  if (!j.success) { box.innerHTML = '<span class="tiny muted">' + esc(j.error || 'در دسترس نیست') + '</span>'; return; }
  const list = j.stickers || [];
  if (!list.length) { box.innerHTML = '<span class="tiny muted">استیکر رایگانی وجود ندارد</span>'; return; }
  box.innerHTML = list.map(function (s) {
    return '<span class="chip" class="admin-js-style-16">' +
      '<img src="' + esc(s.url) + '" alt="" class="admin-js-style-17">' +
      '<span class="tiny" dir="ltr">' + esc(s.name) + '</span>' +
      '<button class="x" class="admin-js-style-18" data-fsdel="' + esc(s.name) +
      '">×</button></span>';
  }).join('');
  box.querySelectorAll('[data-fsdel]').forEach(function (b) {
    b.onclick = async function () {
      const r = await api('/api/admin/free-stickers/' + encodeURIComponent(b.dataset.fsdel),
        { method: 'DELETE' });
      if (r.success) { ok('حذف شد'); loadFreeStickers(); } else bad(r.error || 'حذف نشد');
    };
  });
}
$('fs-up').onclick = async function () {
  const f = $('fs-file');
  if (!f.files || !f.files.length) { bad('فایلی انتخاب نشده'); return; }
  const fd = new FormData();
  for (let i = 0; i < f.files.length; i++) fd.append('file' + i, f.files[i]);
  const j = await api('/api/admin/free-stickers', { body: fd, method: 'POST' });
  if (j.success) { ok('بارگذاری شد'); f.value = ''; loadFreeStickers(); }
  else bad(j.forbidden ? 'دسترسی سازنده لازم است' : (j.error || 'بارگذاری نشد'));
};

/* ============================== استوری‌ها ==============================
   آیتم ۳۰: «از پنل سازنده قابل اضافه کردن ایتم استوری و ویرایش کردن باشد». همان فرم برای افزودن و
   ویرایش استفاده می‌شود، چون تنها تفاوتشان نشانی درخواست است. */
const ST_KINDS = [['plain', 'ساده (یک لینک)'], ['social', 'کانال‌ها'], ['review', 'نظر در استور'], ['nearby', 'دوست‌یاب']];
const ST_KIND_FA = { plain: 'ساده', social: 'کانال‌ها', review: 'نظر در استور', nearby: 'دوست‌یاب' };

async function loadStories() {
  const tb = $('sty-rows');
  tb.innerHTML = '<tr><td colspan="6" class="loading"><span class="spin"></span></td></tr>';
  const j = await api('/api/admin/stories');
  if (!j.success) {
    tb.innerHTML = '<tr><td colspan="6" class="empty">' + esc(j.error || 'خطا') + '</td></tr>';
    return;
  }
  const list = j.stories || [];
  if (!list.length) { tb.innerHTML = '<tr><td colspan="6" class="empty">استوری‌ای ثبت نشده</td></tr>'; return; }
  tb.innerHTML = list.map(function (s) {
    const links = [s.link_label || s.link, s.link2_label || s.link2].filter(Boolean).join(' + ') || '—';
    return '<tr>' +
      '<td class="num">' + FA(s.sort || 0) + '</td>' +
      '<td>' + (s.emoji ? esc(s.emoji) + ' ' : '') + esc(s.title || '—') + '</td>' +
      '<td class="tiny">' + esc(ST_KIND_FA[s.kind] || s.kind || 'ساده') + '</td>' +
      '<td class="tiny">' + esc(links) + '</td>' +
      '<td>' + (s.active ? '<span class="tag ok">فعال</span>' : '<span class="tag bad">غیرفعال</span>') + '</td>' +
      '<td class="acts"><button class="btn xs" data-stedit=\'' + esc(JSON.stringify(s)) +
      '\'>ویرایش</button> <button class="btn xs" data-stimg="' + esc(s.id) + '">تصویر</button> <button class="btn xs warn" data-sttog=\'' + esc(JSON.stringify(s)) + '\'>' +
      (s.active ? 'غیرفعال' : 'فعال') + '</button> <button class="btn xs bad" data-stdel="' +
      esc(s.id) + '">حذف</button></td></tr>';
  }).join('');
  tb.querySelectorAll('[data-stedit]').forEach(function (b) {
    b.onclick = function () { storyForm(JSON.parse(b.dataset.stedit)); };
  });
  tb.querySelectorAll('[data-sttog]').forEach(function (b) {
    b.onclick = async function () {
      const s = JSON.parse(b.dataset.sttog);
      if (await act('/api/admin/stories/' + encodeURIComponent(s.id), { active: !s.active }, 'وضعیت استوری تغییر کرد')) loadStories();
    };
  });
  /* عکس در همان لحظه بارگذاری و ذخیره می‌شود، مثل استیکرها — ask() فیلد فایل ندارد و افزودنش به آن،
     هر فرم دیگری در پنل را هم درگیر می‌کرد. */
  tb.querySelectorAll('[data-stimg]').forEach(function (b) {
    b.onclick = function () {
      pickFile('image/*', async function (dataUrl) {
        if (await act('/api/admin/stories/' + encodeURIComponent(b.dataset.stimg), { image: dataUrl }, 'تصویر استوری ذخیره شد')) loadStories();
      });
    };
  });
  tb.querySelectorAll('[data-stdel]').forEach(function (b) {
    b.onclick = async function () {
      if (!confirm('این استوری حذف شود؟')) return;
      const j2 = await api('/api/admin/stories/' + encodeURIComponent(b.dataset.stdel), { method: 'DELETE' });
      if (j2.success) { ok('استوری حذف شد'); loadStories(); }
      else bad(j2.error || 'حذف نشد');
    };
  });
}

function storyForm(s) {
  s = s || {};
  const editing = !!s.id;
  ask(editing ? 'ویرایش استوری' : 'استوری جدید', [
    { key: 'title', label: 'عنوان (زیر حلقه‌ی استوری هم نمایش داده می‌شود)', value: s.title || '', ph: 'مثلاً کانال رسمی' },
    { key: 'kind', label: 'نوع', type: 'select', options: ST_KINDS, value: s.kind || 'plain' },
    { key: 'emoji', label: 'ایموجی (اگر عکس نداشته باشد نمایش داده می‌شود)', value: s.emoji || '', ph: '📣' },
    { key: 'body', label: 'متن استوری', type: 'textarea', value: s.body || '' },
    { key: 'link', label: 'لینک اول', value: s.link || '', ph: 'https://t.me/...' },
    { key: 'linkLabel', label: 'نام دکمه‌ی اول', value: s.link_label || '', ph: 'کانال تلگرام' },
    { key: 'link2', label: 'لینک دوم (اختیاری)', value: s.link2 || '' },
    { key: 'link2Label', label: 'نام دکمه‌ی دوم', value: s.link2_label || '' },
    { key: 'sort', label: 'ترتیب نمایش (کوچک‌تر = جلوتر)', type: 'number', value: s.sort == null ? 10 : s.sort },
    { key: 'active', label: 'فعال باشد', type: 'check', value: editing ? !!s.active : true },
    { key: 'note', type: 'note', label: 'تصویر استوری با دکمه‌ی «تصویر» در همان ردیف جدول بارگذاری می‌شود. بدون تصویر، ایموجی نمایش داده می‌شود.' }
  ], async function (v) {
    if (!v.title || !v.title.trim()) { bad('عنوان لازم است'); return; }
    const body = {
      title: v.title.trim(), kind: v.kind, emoji: v.emoji || '', body: v.body || '',
      link: v.link || '', linkLabel: v.linkLabel || '', link2: v.link2 || '',
      link2Label: v.link2Label || '', sort: v.sort, active: v.active
    };
    const path = editing ? '/api/admin/stories/' + encodeURIComponent(s.id) : '/api/admin/stories';
    if (await act(path, body, editing ? 'استوری ویرایش شد' : 'استوری ساخته شد')) loadStories();
  }, editing ? 'ذخیره' : 'ساختن');
}
$('sty-add').onclick = function () { storyForm(null); };


/* ============================== پنل NFT ============================== */
function nftRarity(r) { return ({ common:'معمولی', rare:'کمیاب', epic:'حماسی', legendary:'افسانه‌ای' })[r] || r || 'معمولی'; }
function nftGiftForm(g) {
  g = g || {}; const editing = !!g.rowId;
  const cats = (state.nft.categories || []).map(function (c) { return [c.key, c.title]; });
  ask(editing ? 'ویرایش گیفت' : 'گیفت جدید', [
    { key:'category', label:'دسته‌بندی', type:'select', options:cats, value:g.category || (cats[0] && cats[0][0]) || 'original' },
    { key:'code', label:'کد در دسته (خالی = خودکار)', type:'number', value:editing ? g.code : '' },
    { key:'title', label:'نام نمایشی', value:g.title || '' },
    { key:'giftName', label:'نام پوشه / فایل', value:g.giftName || '' },
    { key:'model', label:'مدل', value:g.model || state.nft.modelDefault || 'Original' },
    { key:'emoji', label:'ایموجی جایگزین', value:g.emoji || '🎁' },
    { key:'rarity', label:'کمیابی', type:'select', options:[['common','معمولی'],['rare','کمیاب'],['epic','حماسی'],['legendary','افسانه‌ای']], value:g.rarity || 'common' },
    { key:'priceRial', label:'قیمت ریالی', type:'number', value:g.priceRial || 0 },
    { key:'priceCoins', label:'قیمت بلک کوین', type:'number', value:g.priceCoins || 0 },
    { key:'supply', label:'تعداد کل (صفر = نامحدود)', type:'number', value:g.supply || 0 },
    { key:'active', label:'در فروشگاه فعال باشد', type:'check', value:editing ? !!g.active : true }
  ], async function (v) {
    const body = Object.assign({}, v, { rowId:g.rowId || '', code:Number(v.code)||0,
      priceRial:Number(v.priceRial)||0, priceCoins:Number(v.priceCoins)||0, supply:Number(v.supply)||0 });
    const r = await api('/api/admin/nft/gift', { body:body });
    if (r.success) { ok(editing ? 'گیفت ویرایش شد' : 'گیفت افزوده شد'); loadNft(); }
    else bad(r.error || 'ذخیره نشد');
  }, editing ? 'ذخیره' : 'افزودن');
}
async function loadNft() {
  const tb = $('nft-rows');
  if (tb) tb.innerHTML = '<tr><td colspan="8" class="loading"><span class="spin"></span></td></tr>';
  const results = await Promise.all([api('/api/admin/nft/gifts'), api('/api/admin/nft/stats'), api('/api/admin/nft/staff')]);
  const j = results[0], st = results[1], sf = results[2];
  if (!j.success) { if (tb) tb.innerHTML = '<tr><td colspan="8" class="empty">دسترسی یا ارتباط با سرور برقرار نیست</td></tr>'; return; }
  state.nft.gifts = j.gifts || []; state.nft.categories = j.categories || [];
  state.nft.modelDefault = j.modelDefault; state.nft.isCreator = !!j.isCreator;
  state.nft.stats = st.success ? st : null; state.nft.staff = sf.success ? (sf.staff || []) : [];
  renderNft();
}
const NFT_KIND_FA = { store: 'خرید فروشگاه', market: 'خرید از بازار', resale: 'خرید از بازار', grant: 'اهدای رایگان' };
async function nftBuyers(key, title) {
  $('nftb-title').textContent = 'خریداران: ' + (title || key);
  $('nftb-body').innerHTML = '<div class="loading"><span class="spin"></span></div>';
  $('ov-nftb').classList.add('on');
  const j = await api('/api/admin/nft/gift/' + encodeURIComponent(key) + '/buyers');
  if (!j.success) { $('nftb-body').innerHTML = '<p class="empty">' + esc(j.error || 'دسترسی یا ارتباط با سرور برقرار نیست') + '</p>'; return; }
  const list = j.buyers || [];
  $('nftb-title').textContent = 'خریداران: ' + esc(j.title || title || key) + ' (' + FA(j.total || list.length) + ')';
  if (!list.length) { $('nftb-body').innerHTML = '<p class="empty">هنوز خریداری برای این گیفت ثبت نشده</p>'; return; }
  const rows = list.map(function (b) {
    const kind = NFT_KIND_FA[b.kind] || b.kind || '—';
    const price = b.rial ? FA(b.rial) + ' ریال' : (b.coins ? FA(b.coins) + ' بلک کوین' : 'رایگان');
    const from = b.seller ? '<br><span class="muted tiny">از @' + esc(b.seller) + '</span>' : '';
    const buyerSub = (b.owner !== b.buyer && b.buyer !== '—') ? '<br><span class="muted tiny">خریدار: @' + esc(b.buyer) + '</span>' : '';
    return '<tr><td>@' + esc(b.owner) + buyerSub + '</td>' +
      '<td class="num">#' + FA(b.serial) + '</td>' +
      '<td>' + esc(kind) + from + '</td>' +
      '<td class="num">' + price + '</td>' +
      '<td class="tiny">' + esc(ago(b.at)) + '</td></tr>';
  }).join('');
  $('nftb-body').innerHTML = '<div class="tw"><table><thead><tr><th>مالک</th><th>سریال</th><th>نوع</th><th>قیمت</th><th>زمان</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
}
function renderNft() {
  const gifts = state.nft.gifts || [], cats = state.nft.categories || [];
  const cat = {}; cats.forEach(function (c) { cat[c.key] = c.title; });
  $('nft-count').textContent = FA(gifts.length) + ' گیفت';
  $('nft-send-gift').innerHTML = gifts.filter(function (g) { return g.active; }).map(function (g) {
    return '<option value="' + esc(g.key) + '">' + esc((cat[g.category] || g.category) + ' · ' + g.code + ' · ' + g.title) + '</option>';
  }).join('');
  $('nft-rows').innerHTML = gifts.length ? gifts.map(function (g) {
    return '<tr><td><div class="u">' + (g.png ? '<img src="' + esc(g.png) + '" onerror="this.style.display=\'none\'">' : '<div class="ini">' + esc(g.emoji || '🎁') + '</div>') +
      '<div class="nm"><b>' + esc(g.title) + '</b><span>' + esc(g.key) + '</span></div></div></td>' +
      '<td>' + esc(cat[g.category] || g.category) + ' <span class="code">#' + FA(g.code) + '</span></td>' +
      '<td class="tiny"><b>' + esc(g.giftName || '—') + '</b><br><span class="muted">' + esc(g.model || '—') + '</span></td>' +
      '<td><span class="tag info">' + esc(nftRarity(g.rarity)) + '</span></td>' +
      '<td class="tiny">' + FA(g.priceCoins) + ' بلک کوین<br>' + FA(g.priceRial) + ' ریال</td>' +
      '<td class="tiny">' + FA(g.minted) + ' ساخته‌شده<br>' + (g.supply ? 'از ' + FA(g.supply) : 'نامحدود') + '</td>' +
      '<td>' + (g.active ? '<span class="tag ok">فعال</span>' : '<span class="tag bad">غیرفعال</span>') + '</td>' +
      '<td class="acts">' +
        '<button class="btn xs" data-nb="' + esc(g.key) + '" data-nbt="' + esc(g.title) + '">خریداران</button> ' +
        (state.nft.isCreator ?
        '<button class="btn xs" data-ne="' + esc(g.rowId) + '">ویرایش</button> ' +
        '<button class="btn xs warn" data-nt="' + esc(g.rowId) + '">' + (g.active ? 'غیرفعال' : 'فعال') + '</button> ' +
        '<button class="btn xs bad" data-nd="' + esc(g.rowId) + '">حذف</button>' :
        '<span class="muted tiny">فقط مشاهده</span>') + '</td></tr>';
  }).join('') : '<tr><td colspan="8" class="empty">گیفتی ثبت نشده</td></tr>';

  $('nft-rows').querySelectorAll('[data-ne]').forEach(function (b) { b.onclick = function () { nftGiftForm(gifts.find(function (g) { return g.rowId === b.dataset.ne; })); }; });
  $('nft-rows').querySelectorAll('[data-nt]').forEach(function (b) { b.onclick = async function () {
    const g = gifts.find(function (x) { return x.rowId === b.dataset.nt; });
    const r = await api('/api/admin/nft/gift/' + encodeURIComponent(g.rowId) + '/active', { body:{ active:!g.active } });
    if (r.success) { ok('وضعیت تغییر کرد'); loadNft(); } else bad(r.error || 'تغییر نکرد');
  }; });
  $('nft-rows').querySelectorAll('[data-nd]').forEach(function (b) { b.onclick = async function () {
    if (!confirm('این گیفت حذف شود؟')) return;
    const r = await api('/api/admin/nft/gift/' + encodeURIComponent(b.dataset.nd), { method:'DELETE' });
    if (r.success) { ok(r.message || 'گیفت حذف شد'); loadNft(); } else bad(r.error || 'حذف نشد');
  }; });
  $('nft-rows').querySelectorAll('[data-nb]').forEach(function (b) { b.onclick = function () { nftBuyers(b.dataset.nb, b.dataset.nbt); }; });
  const x = state.nft.stats || {};
  const cards = [['خریداران فروشگاه',x.buyers,'ok'],['فروش فروشگاه',x.storeSales,'c2'],['درآمد بلک کوین',x.storeCoins,''],
    ['درآمد ریالی',x.storeRial,'warn'],['فروشندگان بازار',x.resellers,'c2'],['خریداران بازار',x.resaleBuyers,'ok'],
    ['معامله بازار',x.resales,''],['حجم بازار',x.resaleCoins,'warn'],['گیفت‌های موجود',x.giftsOwned,''],['مالک‌ها',x.owners,'c2'],['آگهی باز',x.openListings,'warn']];
  $('nft-stats').innerHTML = cards.map(function (c) { return '<div class="stat ' + c[2] + '"><b>' + FA(c[1]) + '</b><span>' + esc(c[0]) + '</span></div>'; }).join('');
  const top = x.top || [];
  $('nft-top').innerHTML = top.length ? top.map(function (r) { return '<tr><td>' + esc((r.emoji || '🎁') + ' ' + r.title) + '</td><td class="num">' + FA(r.count) + '</td><td class="num">' + FA(r.coins) + '</td><td class="num">' + FA(r.rial) + '</td></tr>'; }).join('') : '<tr><td colspan="4" class="empty">هنوز فروشی ثبت نشده</td></tr>';
  $('nft-add').hidden = !state.nft.isCreator;
  const sf = state.nft.staff || [];
  $('nft-staff-list').innerHTML = sf.length ? sf.map(function (u) { return '<span class="chip">@' + esc(u.username) + (state.nft.isCreator ? ' <button class="btn xs bad" data-nsr="' + esc(u.id) + '">×</button>' : '') + '</span>'; }).join('') : '<span class="muted tiny">کسی تعیین نشده</span>';
  $('nft-staff-user').disabled = $('nft-staff-add').disabled = !state.nft.isCreator;
  $('nft-staff-list').querySelectorAll('[data-nsr]').forEach(function (b) { b.onclick = async function () {
    const r = await api('/api/admin/nft/staff', { body:{ remove:b.dataset.nsr } });
    if (r.success) { ok('دسترسی حذف شد'); loadNft(); } else bad(r.error || 'حذف نشد');
  }; });
}
$('nft-add').onclick = function () { nftGiftForm(null); };
$('nft-reload').onclick = loadNft;
$('nft-send').onclick = async function () {
  const user = $('nft-send-user').value.trim(), gift = $('nft-send-gift').value;
  if (!user || !gift) { bad('گیرنده و گیفت را انتخاب کنید'); return; }
  const r = await api('/api/admin/nft/send', { body:{ toUsername:user, giftKey:gift, message:$('nft-send-msg').value.trim() } });
  if (r.success) { ok('گیفت ارسال شد · شماره ' + FA(r.serial)); $('nft-send-user').value = ''; $('nft-send-msg').value = ''; loadNft(); }
  else bad(r.error || 'ارسال نشد');
};
$('nft-staff-add').onclick = async function () {
  const user = $('nft-staff-user').value.trim(); if (!user) { bad('نام کاربری را وارد کنید'); return; }
  const r = await api('/api/admin/nft/staff', { body:{ add:user } });
  if (r.success) { ok('دسترسی افزوده شد'); $('nft-staff-user').value = ''; loadNft(); } else bad(r.error || 'افزوده نشد');
};

/* ============================== آیتم ۲۰ (دستهٔ سوم): چترومها ==============================
   «چت روم ها از پنل سازنده توسط سازنده بشه اسم شون عکس پروفایل شون ویرایش کرد و حذف یا اضافه کرد
   چت روم رو. در چت روم ها بشه سر ناظر اضافه کرد از پنل سازنده»
   همهٔ نوشتنها از همان هشت مسیرِ /api/admin/chatrooms میگذرند که gateشان isCreator است؛ پس این
   بخش هم data-creator="1" دارد و applyRoleLocks برای غیرسازنده قفلش میکند. عکس چتروم مثل استوریها
   با دکمهی «عکس» در همان ردیف میرود نه داخل فرم: ask() فیلد فایل ندارد و افزودنش به آن هر فرم
   دیگری در پنل را هم درگیر میکرد. */
const RM_KIND_FA = { public: 'عمومی', official: 'رسمی', province: 'استانی', pm: 'خصوصی', custom: 'دستی' };
let RM_LIST = [];
let rmModRoom = null;

async function loadChatrooms() {
  $('rm-add').hidden = !isCreator();
  const tb = $('rm-rows');
  tb.innerHTML = '<tr><td colspan="6" class="loading"><span class="spin"></span></td></tr>';
  const j = await api('/api/admin/chatrooms');
  if (!j.success) { tb.innerHTML = '<tr><td colspan="6" class="empty">' + esc(j.error || 'خطا') + '</td></tr>'; return; }
  RM_LIST = j.rooms || [];
  if (!RM_LIST.length) { tb.innerHTML = '<tr><td colspan="6" class="empty">چترومی ثبت نشده</td></tr>'; return; }
  tb.innerHTML = RM_LIST.map(function (r) {
    return '<tr>' +
      '<td class="num">' + FA(r.sort || 0) + '</td>' +
      '<td>' + esc(r.name || r.id) + '<div class="tiny muted">' + esc(r.id) + '</div></td>' +
      '<td class="tiny">' + esc(RM_KIND_FA[r.kind] || r.kind || '—') + '</td>' +
      '<td>' + (r.isOpen ? '<span class="tag ok">باز</span>' : '<span class="tag bad">بسته</span>') + '</td>' +
      '<td class="num">' + FA(r.modCount || 0) + '</td>' +
      '<td class="acts"><button class="btn xs" data-rmedit="' + esc(r.id) + '">ویرایش</button> ' +
      '<button class="btn xs" data-rmimg="' + esc(r.id) + '">عکس</button> ' +
      '<button class="btn xs" data-rmmods="' + esc(r.id) + '">سرناظرها</button> ' +
      (r.custom ? '<button class="btn xs bad" data-rmdel="' + esc(r.id) + '">حذف</button>' : '') +
      '</td></tr>';
  }).join('');
  tb.querySelectorAll('[data-rmedit]').forEach(function (b) {
    b.onclick = function () {
      roomForm(RM_LIST.filter(function (x) { return x.id === b.dataset.rmedit; })[0] || null);
    };
  });
  tb.querySelectorAll('[data-rmimg]').forEach(function (b) {
    b.onclick = function () {
      pickFile('image/*', async function (dataUrl) {
        try {
          const bytes = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
          const total = bytes.length;
          if (!total || total > 5 * 1024 * 1024) return bad('حداکثر حجم عکس گروه ۵ مگابایت است');
          const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2,'0')).join('');
          for (let offset = 0; offset < total; offset += 256 * 1024) {
            const chunk = bytes.slice(offset, offset + 256 * 1024);
            const result = await api('/api/upload-parts',{body:{id,scope:'room-photo',offset,total,bytes:btoa(chunk)}});
            if (!result.success || result.next !== offset + chunk.length) throw Error(result.error || 'عکس کامل دریافت نشد');
          }
          if (await act('/api/room-profile/' + encodeURIComponent(b.dataset.rmimg), {avatarParts:id,avatarLength:total}, 'عکس چتروم ذخیره شد')) loadChatrooms();
        } catch (error) { bad(error.message || 'عکس ذخیره نشد'); }
      });
    };
  });
  tb.querySelectorAll('[data-rmmods]').forEach(function (b) {
    b.onclick = function () { loadRoomMods(b.dataset.rmmods); };
  });
  tb.querySelectorAll('[data-rmdel]').forEach(function (b) {
    b.onclick = async function () {
      if (!confirm('این چتروم حذف شود؟ پیامهایش میمانند ولی دیگر از هیچ فهرستی واردشدنی نیستند.')) return;
      const j2 = await api('/api/admin/chatrooms/' + encodeURIComponent(b.dataset.rmdel), { method: 'DELETE' });
      if (j2.success) { ok('چتروم حذف شد'); loadChatrooms(); } else bad(j2.error || 'حذف نشد');
    };
  });
}

function roomForm(r) {
  r = r || {};
  const editing = !!r.id;
  if (!editing && !isCreator()) return bad('فقط سازنده می‌تواند گروه بسازد');
  ask(editing ? 'ویرایش چتروم' : 'چتروم جدید', [
    { key: 'name', label: 'نام چتروم', value: r.name || '', ph: 'مثلاً چت روم معرفی' },
    editing
      ? { key: 'note_id', type: 'note', label: 'شناسه: ' + r.id + ' (تغییرشدنی نیست)' }
      : { key: 'id', label: 'شناسه (خالی = خودکار؛ باید با r_ شروع شود)', value: '', ph: 'r_my_room' },
    { key: 'sort', label: 'ترتیب نمایش (کوچکتر = جلوتر)', type: 'number', value: r.sort == null ? '' : r.sort },
    { key: 'isOpen', label: 'باز باشد (بسته = فقط خواندنی)', type: 'check', value: editing ? !!r.isOpen : true },
    { key: 'note', type: 'note', label: 'عکس چتروم با دکمهی «عکس» در همان ردیف جدول بارگذاری میشود.' }
  ], async function (v) {
    if (!v.name || !v.name.trim()) { bad('نام چتروم لازم است'); return; }
    const body = { name: v.name.trim(), isOpen: !!v.isOpen };
    if (v.sort !== '' && v.sort != null) body.sort = Number(v.sort);
    if (!editing && v.id) body.id = String(v.id).trim();
    const path = editing ? '/api/admin/chatrooms/' + encodeURIComponent(r.id) : '/api/admin/chatrooms';
    if (await act(path, body, editing ? 'چتروم ویرایش شد' : 'چتروم ساخته شد')) loadChatrooms();
  }, editing ? 'ذخیره' : 'ساختن');
}

function rmRoomName(id) {
  const r = RM_LIST.filter(function (x) { return x.id === id; })[0];
  return r ? (r.name || r.id) : id;
}

async function loadRoomMods(id) {
  rmModRoom = id;
  $('rm-mods-card').hidden = false;
  $('rm-mods-title').textContent = 'سرناظرهای ' + rmRoomName(id);
  const tb = $('rm-mod-rows');
  tb.innerHTML = '<tr><td colspan="3" class="loading"><span class="spin"></span></td></tr>';
  const j = await api('/api/admin/chatrooms/' + encodeURIComponent(id) + '/mods');
  if (!j.success) { tb.innerHTML = '<tr><td colspan="3" class="empty">' + esc(j.error || 'خطا') + '</td></tr>'; return; }
  const list = j.mods || [];
  if (!list.length) { tb.innerHTML = '<tr><td colspan="3" class="empty">سرناظری تعیین نشده</td></tr>'; return; }
  tb.innerHTML = list.map(function (m) {
    return '<tr><td>' + esc(m.username) + '</td>' +
      '<td class="tiny">' + (m.addedAt ? new Date(m.addedAt).toLocaleDateString('fa-IR') : '—') + '</td>' +
      '<td class="acts"><button class="btn xs bad" data-rmoddel="' + esc(m.userId) + '">عزل</button></td></tr>';
  }).join('');
  tb.querySelectorAll('[data-rmoddel]').forEach(function (b) {
    b.onclick = async function () {
      if (!confirm('این سرناظر عزل شود؟')) return;
      const j2 = await api('/api/admin/chatrooms/' + encodeURIComponent(id) + '/mods/' +
        encodeURIComponent(b.dataset.rmoddel), { method: 'DELETE' });
      if (j2.success) { ok('سرناظر عزل شد'); loadRoomMods(id); loadChatrooms(); } else bad(j2.error || 'عزل نشد');
    };
  });
}

$('rm-add').onclick = function () { roomForm(null); };
$('rm-mod-close').onclick = function () { $('rm-mods-card').hidden = true; rmModRoom = null; };
$('rm-mod-add').onclick = function () {
  if (!rmModRoom) { bad('اول از دکمهی سرناظرها یک چتروم را باز کنید'); return; }
  const id = rmModRoom;
  ask('افزودن سرناظر به ' + rmRoomName(id), [
    { key: 'username', label: 'نام کاربری', value: '', ph: 'username' },
    { key: 'note', type: 'note', label: 'سرناظر فقط سه قدرت دارد: سکوت دادن، اخراج کردن و سنجاق کردن پیامهای همان چتروم. نقش سراسریاش دستنخورده میماند.' }
  ], async function (v) {
    const who = String(v.username || '').trim();
    if (!who) { bad('نام کاربری لازم است'); return; }
    const j = await api('/api/admin/chatrooms/' + encodeURIComponent(id) + '/mods', { body: { username: who } });
    if (j.success) { ok('سرناظر افزوده شد'); loadRoomMods(id); loadChatrooms(); } else bad(j.error || 'افزوده نشد');
  }, 'افزودن');
};
/* دریچهٔ نجات: DELETE pens شناسهٔ عددی کاربر را میخواهد نه نامش، و هیچ GET فهرستی برای سکوتها
   نیست؛ پس نام از همان مسیرِ خواندنیِ /api/admin/user به id تبدیل میشود. */
$('rm-pen-clear').onclick = function () {
  if (!rmModRoom) { bad('اول از دکمهی سرناظرها یک چتروم را باز کنید'); return; }
  const id = rmModRoom;
  ask('برداشتن محرومیت در ' + rmRoomName(id), [
    { key: 'username', label: 'نام کاربری', value: '', ph: 'username' },
    { key: 'kind', label: 'نوع', type: 'select', options: [['', 'هر دو (سکوت و اخراج)'], ['mute', 'فقط سکوت'], ['ban', 'فقط اخراج']] },
    { key: 'note', type: 'note', label: 'سکوتِ دائم انقضای خودکار ندارد؛ کاربری که سرناظرش عزل شده فقط از همینجا آزاد میشود.' }
  ], async function (v) {
    const who = String(v.username || '').trim().replace(/^@/, '');
    if (!who) { bad('نام کاربری لازم است'); return; }
    const lu = await api('/api/admin/user/' + encodeURIComponent(who));
    if (!lu.success || !lu.user || !lu.user.id) { bad('کاربری با این نام نیست'); return; }
    const qs = v.kind ? '?kind=' + encodeURIComponent(v.kind) : '';
    const j = await api('/api/admin/chatrooms/' + encodeURIComponent(id) + '/pens/' +
      encodeURIComponent(lu.user.id) + qs, { method: 'DELETE' });
    if (j.success) ok('محرومیت برداشته شد'); else bad(j.error || 'برداشته نشد');
  }, 'برداشتن');
};

/* ============================== شروع ============================== */
boot();
