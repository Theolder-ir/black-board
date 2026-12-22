// ============ MODERATION PANEL (items 8/22 + 9/10) ============
// Reports arrive over WS as a thin broadcast (id/reporter/type/reason only), so the panel
// always re-reads /api/admin/reports for the joined rows: avatars, the reported text and
// hasReplay. The WS event is used only as a "something changed" signal.
/* Item 10 narrowed the reasons a user can pick to avatar/username/cheat/other, but reports
   filed under the old set are still in the table — so the historical labels stay, in their
   original slots, and the two new reasons are appended rather than reusing an index. */
const MOD_REASON_FA = ['اسپم', 'توهین', 'محتوای نامناسب', 'تقلب', 'آزار', 'خشونت', 'سایر',
  'عکس پروفایل نامناسب', 'نام کاربری نامناسب'];
const MOD_REASON_KEY = ['spam', 'insult', 'adult', 'cheat', 'harass', 'violence', 'other',
  'avatar', 'username'];
const MOD_RTYPE_FA = ['کاربر', 'پیام', 'پست بلک‌بورد', 'عکس پروفایل', 'بیوگرافی'];
const MOD_RTYPE_KEY = ['user', 'message', 'blackpost', 'avatar', 'bio'];
let _modReport = null;
let _modProfile = null;
let _modReportFilter = 'all';

function modReasonFa(r) {
  if (typeof r === 'number') return MOD_REASON_FA[r] || 'سایر';
  const i = MOD_REASON_KEY.indexOf(r);
  return i >= 0 ? MOD_REASON_FA[i] : r || 'سایر';
}
function modTypeFa(t) {
  if (typeof t === 'number') return MOD_RTYPE_FA[t] || 'گزارش';
  const i = MOD_RTYPE_KEY.indexOf(t);
  return i >= 0 ? MOD_RTYPE_FA[i] : t || 'گزارش';
}
function modTypeKey(t) {
  if (typeof t === 'number') return MOD_RTYPE_KEY[t] || 'user';
  return t || 'user';
}
function modAvatar(url, name) {
  const u = url || '/cdn/default-avatar.png';
  return '<img src="' + escapeAttr(u) + '" alt="' + escapeAttr((name || '؟').slice(0, 1)) + '" loading="lazy">';
}
/* Item 21: support holds the same powers in this panel as a moderator does. What each of
   them may actually touch is still decided on the server - canActOn() refuses an equal or
   higher rank, so a support agent's toolbox only ever opens on an ordinary user - which is
   why the client side can simply ask "is this a staff role". */
function modCanAct() {
  const r = currentUser && currentUser.role;
  return r === 'support' || r === 'moderator' || r === 'senior' || r === 'creator';
}
/* Items 41/42: the server states what the current viewer may hand out (premium) and how long they
   may ban for, and both the profile sheet and the report sheet carry it. Read it from whichever is
   open; the role name is only a fallback for a sheet that predates the field. */
function modPermits() {
  const c = (_modProfile && _modProfile.can) || (_modReport && _modReport.can) || {};
  const senior = currentUser && (currentUser.role === 'senior' || currentUser.role === 'creator');
  return {
    banHours: c.banHours && c.banHours.length ? c.banHours : [1, 8, 24, 48, 72],
    permanentBan: typeof c.permanentBan === 'boolean' ? c.permanentBan : !!senior
  };
}

// Small form dialog for the panel: one place for every "how many hours / what text" ask,
// so no moderation action ever falls back to window.prompt inside the WebView.
function modPrompt(opts) {
  return new Promise(resolve => {
    const o = opts || {};
    const fields = o.fields || [];
    const prev = document.getElementById('mod-prompt');
    if (prev) prev.remove();
    const div = document.createElement('div');
    div.id = 'mod-prompt';
    div.className = 'dialog-overlay center active';
    div.innerHTML = '<div class="dialog-sheet mod-sheet" style="max-width:360px;">' +
      '<div class="mod-sheet-head"><div class="t">' + escapeHtml(o.title || 'انجام عملیات') + '</div></div>' +
      (o.note ? '<div class="mod-note">' + escapeHtml(o.note) + '</div>' : '') +
      fields.map((f, i) => {
        const id = 'mp-f' + i;
        let inp;
        if (f.type === 'textarea') {
          inp = '<textarea class="search-input" id="' + id + '" rows="3" maxlength="' + (f.max || 200) + '" placeholder="' + escapeAttr(f.ph || '') + '">' + escapeHtml(f.value || '') + '</textarea>';
        } else if (f.type === 'select') {
          inp = '<select class="search-input" id="' + id + '">' + (f.options || []).map(op =>
            '<option value="' + escapeAttr(op[0]) + '"' + (String(op[0]) === String(f.value) ? ' selected' : '') + '>' + escapeHtml(op[1]) + '</option>').join('') + '</select>';
        } else {
          inp = '<input class="search-input" id="' + id + '" type="' + (f.type === 'number' ? 'number' : 'text') + '" value="' + escapeAttr(f.value == null ? '' : f.value) + '" placeholder="' + escapeAttr(f.ph || '') + '" maxlength="' + (f.max || 200) + '">';
        }
        return '<div class="mod-sec"><div class="mod-sec-lbl">' + escapeHtml(f.label || '') + '</div>' + inp + '</div>';
      }).join('') +
      '<div class="mod-acts" style="margin-top:16px;">' +
      '<button class="mod-btn" id="mp-no">انصراف</button>' +
      '<button class="mod-btn ' + (o.confirmClass || 'blue') + '" id="mp-ok">' + escapeHtml(o.confirmText || 'تایید') + '</button>' +
      '</div></div>';
    document.body.appendChild(div);
    const done = v => { div.remove(); resolve(v); };
    div.querySelector('#mp-no').onclick = () => done(null);
    div.querySelector('#mp-ok').onclick = () => {
      const out = {};
      fields.forEach((f, i) => { out[f.key] = document.getElementById('mp-f' + i).value; });
      done(out);
    };
    div.onclick = e => { if (e.target === div) done(null); };
  });
}

async function loadAdminReports() {
  if (!isStaff()) return;
  try {
    const r = await fetch('/api/admin/reports', { headers: { Authorization: 'Bearer ' + authToken } });
    const d = await r.json();
    if (d.success && Array.isArray(d.list)) {
      pendingReports = d.list.map(x => ({
        id: x.id,
        reporter: x.reporter_username_db || x.reporter_username || '',
        reporterAvatar: x.reporter_avatar || null,
        target: x.target_username_db || x.target_username || '',
        targetAvatar: x.target_avatar || null,
        type: x.type, reason: x.reason,
        content: x.target_content || '',
        details: x.details || '',
        createdAt: Number(x.created_at) || 0,
        hasReplay: !!x.hasReplay
      }));
    }
  } catch (_e) {}
  renderAdminReports();
}
window.loadAdminReports = loadAdminReports;

function updateModReportCount() {
  const el = $('mod-count-reports');
  if (!el) return;
  const n = pendingReports.length;
  el.textContent = n > 99 ? '۹۹+' : n.toLocaleString('fa-IR');
  el.classList.toggle('on', n > 0);
}

function renderAdminReports() {
  const div = $('admin-reports-list');
  updateModReportCount();
  if (!div) return;
  const list = pendingReports.filter(r => {
    if (_modReportFilter === 'all') return true;
    if (_modReportFilter === 'game-cheat') return !!r.hasReplay;
    return modTypeKey(r.type) === _modReportFilter && !r.hasReplay;
  });
  if (!list.length) {
    div.innerHTML = '<div class="mod-empty"><span class="big">✓</span>گزارشی در این دسته نیست</div>';
    return;
  }
  div.innerHTML = list.map(r => {
    const cheat = !!r.hasReplay;
    const rep = r.reporter || r.reporter_username || '-';
    const tgt = r.target || r.target_username || r.targetUsername || '-';
    return '<div class="mod-report' + (cheat ? ' is-cheat' : '') + '">' +
      '<div class="mod-report-top">' +
        '<span class="mod-rt-chip' + (cheat ? ' cheat' : '') + '">' + (cheat ? '🎨 نقاشی' : escapeHtml(modTypeFa(r.type))) + '</span>' +
        '<span class="mod-rt-reason">' + escapeHtml(modReasonFa(r.reason)) + '</span>' +
        '<span class="mod-rt-time">' + (r.createdAt ? escapeHtml(timeAgo(r.createdAt)) : '') + '</span>' +
      '</div>' +
      '<div class="mod-vs">' +
        '<div class="mod-vs-side"><div class="mod-vs-av">' + modAvatar(r.reporterAvatar, rep) + '</div>' +
          '<div class="mod-vs-txt"><div class="mod-vs-lbl">گزارش‌گر</div><div class="mod-vs-name">' + escapeHtml(rep) + '</div></div></div>' +
        '<div class="mod-vs-arrow">‹</div>' +
        '<div class="mod-vs-side t"><div class="mod-vs-av">' + modAvatar(r.targetAvatar, tgt) + '</div>' +
          '<div class="mod-vs-txt"><div class="mod-vs-lbl">متهم</div><div class="mod-vs-name">' + escapeHtml(tgt) + '</div></div></div>' +
      '</div>' +
      (r.content ? '<div class="mod-quote-lbl">متن گزارش‌شده</div><div class="mod-quote">' + escapeHtml(r.content) + '</div>' : '') +
      (r.details ? '<div class="mod-note"><b>توضیح گزارش‌گر:</b> ' + escapeHtml(r.details) + '</div>' : '') +
      '<div class="mod-acts">' +
        '<button class="mod-btn blue" data-mod-act="review" data-id="' + escapeAttr(r.id) + '">' +
          '<svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-shield"></use></svg>بررسی کامل</button>' +
        (cheat ? '<button class="mod-btn purple" data-mod-act="replay" data-id="' + escapeAttr(r.id) + '">' +
          '<svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-paint"></use></svg>فیلم نقاشی</button>' : '') +
      '</div></div>';
  }).join('');
}

// One dossier column. Tapping it opens the full moderation profile for that side, which is
// what item 9/10 asks for: both profiles reachable straight from the report.
function modDossierCard(d, role) {
  if (!d) return '<div class="mod-dossier"><div class="mod-dossier-role">' + role + '</div>' +
    '<div class="mod-dossier-sub">حساب حذف شده یا یافت نشد</div></div>';
  const u = d.user || {};
  const accused = role === 'متهم';
  const flags = [];
  if (d.ban) flags.push('<span class="mod-flag ban">⛔ مسدود</span>');
  if (d.mute) flags.push('<span class="mod-flag mute">🔇 سکوت</span>');
  if (d.warning) flags.push('<span class="mod-flag warn' + (d.warning.color === 'green' ? ' green' : '') + '">⚠ هشدار</span>');
  if (!flags.length) flags.push('<span class="mod-flag ok">✓ پاک</span>');
  return '<div class="mod-dossier' + (accused ? ' accused' : '') + '" data-mod-act="profile" data-user="' + escapeAttr(u.username || '') + '">' +
    '<div class="mod-dossier-role">' + role + '</div>' +
    '<div class="mod-dossier-top">' +
      '<div class="mod-dossier-av">' + modAvatar(u.avatar, u.username) + '</div>' +
      '<div style="min-width:0;"><div class="mod-dossier-name">' + badgeSvg(u.badge) + escapeHtml(u.username || '-') + '</div>' +
        '<div class="mod-dossier-sub">' + escapeHtml(roleLabel(u.role || 'user')) + ' • ' + (d.online ? 'آنلاین' : 'آفلاین') + '</div></div>' +
    '</div>' +
    '<div class="mod-kv"><span>سطح</span><span>' + (u.level || 1).toLocaleString('fa-IR') + ' • ' + escapeHtml(leagueLabel(u.league)) + '</span></div>' +
    '<div class="mod-kv"><span>بازی</span><span>' + (u.plays || 0).toLocaleString('fa-IR') + ' (' + (u.wins || 0).toLocaleString('fa-IR') + ' برد)</span></div>' +
    '<div class="mod-kv' + (d.stats.reportsAgainst > 2 ? ' bad' : '') + '"><span>گزارش علیه</span><span>' + d.stats.reportsAgainst.toLocaleString('fa-IR') + '</span></div>' +
    '<div class="mod-kv"><span>گزارش داده</span><span>' + d.stats.reportsFiled.toLocaleString('fa-IR') + '</span></div>' +
    '<div class="mod-kv"><span>عضویت</span><span>' + (d.joinedAt ? escapeHtml(timeAgo(d.joinedAt)) : '-') + '</span></div>' +
    '<div class="mod-flags">' + flags.join('') + '</div></div>';
}

window.openModReview = async function (id) {
  const sheet = $('mod-review-sheet');
  if (!sheet) return;
  sheet.innerHTML = '<div class="mod-empty">در حال بارگذاری…</div>';
  $('mod-review-dialog').classList.add('active');
  try {
    const r = await fetch('/api/mod/report/' + encodeURIComponent(id), { headers: { Authorization: 'Bearer ' + authToken } });
    const d = await r.json();
    if (!d.success) { sheet.innerHTML = '<div class="mod-empty">' + escapeHtml(d.error || 'خطا') + '</div>'; return; }
    _modReport = d;
    renderModReview(d);
  } catch (_e) {
    sheet.innerHTML = '<div class="mod-empty">خطا در دریافت گزارش</div>';
  }
};
window.closeModReview = () => { $('mod-review-dialog').classList.remove('active'); _modReport = null; };

function renderModReview(d) {
  const rp = d.report;
  const can = modCanAct() && d.can && d.can.moderate;
  const tgtId = d.target && d.target.user ? d.target.user.id : '';
  const tgtActionable = !!(d.target && d.target.actionable);
  const banned = !!(d.target && d.target.ban);
  const muted = !!(d.target && d.target.mute);
  $('mod-review-sheet').innerHTML =
    '<button class="dialog-close-btn" data-mod-act="close-review"><svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-x"></use></svg></button>' +
    '<div class="mod-sheet-head">' +
      '<div style="width:34px;height:34px;border-radius:10px;background:rgba(239,68,68,.18);display:flex;align-items:center;justify-content:center;flex-shrink:0;">' +
        '<svg viewBox="0 0 24 24" fill="#f87171" style="width:19px;height:19px;"><use href="#i-flag"></use></svg></div>' +
      '<div><div class="t">' + escapeHtml(rp.typeFa) + ' — ' + escapeHtml(rp.reasonFa) + '</div>' +
      '<div class="s">' + (rp.createdAt ? escapeHtml(timeAgo(rp.createdAt)) : '') + '</div></div>' +
    '</div>' +
    '<div class="mod-sec"><div class="mod-sec-lbl">متن گزارش‌شده</div>' +
      '<div class="mod-quote' + (rp.content ? '' : ' empty') + '">' + escapeHtml(rp.content || 'این گزارش متنی ندارد (گزارش کاربر یا نقاشی).') + '</div>' +
      (rp.details ? '<div class="mod-note"><b>توضیح گزارش‌گر:</b> ' + escapeHtml(rp.details) + '</div>' : '') +
    '</div>' +
    '<div class="mod-sec"><div class="mod-sec-lbl">دو طرف گزارش</div>' +
      '<div class="mod-pair">' + modDossierCard(d.reporter, 'گزارش‌گر') + modDossierCard(d.target, 'متهم') + '</div>' +
      '<div class="mod-note" style="text-align:center;">برای دیدن پروفایل کامل و ابزارها روی هر کارت بزنید</div>' +
    '</div>' +
    (rp.hasReplay ? '<div class="mod-sec"><div class="mod-sec-lbl">فیلم نقاشی</div>' +
      '<div class="mod-note">فیلم تا صدور حکم حذف نمی‌شود.</div>' +
      '<div class="mod-acts"><button class="mod-btn purple" data-mod-act="replay" data-id="' + escapeAttr(rp.id) + '">' +
        '<svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-paint"></use></svg>نمایش فیلم</button></div>' +
      '<div class="mod-acts"><button class="mod-btn red" data-mod-act="verdict" data-id="' + escapeAttr(rp.id) + '" data-v="guilty">مجرم (جریمه نقاش)</button>' +
        '<button class="mod-btn green" data-mod-act="verdict" data-id="' + escapeAttr(rp.id) + '" data-v="innocent">بی‌گناه (جریمه گزارش‌گر)</button></div>' +
    '</div>' : '') +
    '<div class="mod-sec"><div class="mod-sec-lbl">اقدام روی متهم</div>' +
      (can && tgtActionable ? '<div class="mod-acts wrap">' +
        '<button class="mod-btn amber" data-mod-act="warn" data-id="' + escapeAttr(tgtId) + '"><svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-flag"></use></svg>هشدار</button>' +
        '<button class="mod-btn" data-mod-act="' + (muted ? 'unmute' : 'mute') + '" data-id="' + escapeAttr(tgtId) + '"><svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-mute"></use></svg>' + (muted ? 'رفع سکوت' : 'سکوت چت') + '</button>' +
        '<button class="mod-btn ' + (banned ? 'green' : 'red') + '" data-mod-act="' + (banned ? 'unban' : 'ban') + '" data-id="' + escapeAttr(tgtId) + '"><svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-ban"></use></svg>' + (banned ? 'رفع مسدودی' : 'مسدودسازی') + '</button>' +
      '</div>' : '<div class="mod-note">' + (can ? 'این کاربر هم‌رده یا بالاتر از شماست؛ اقدام روی او مجاز نیست.' : 'شما دسترسی اجرای اقدام ندارید (فقط مشاهده).') + '</div>') +
    '</div>' +
    '<div class="mod-sec"><div class="mod-acts">' +
      '<button class="mod-btn green" data-mod-act="resolve" data-id="' + escapeAttr(rp.id) + '"><svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-check"></use></svg>بستن گزارش</button>' +
      '<button class="mod-btn" data-mod-act="close-review">بازگشت</button>' +
    '</div></div>';
}

window.openModProfile = async function (username) {
  if (!username) return;
  const sheet = $('mod-profile-sheet');
  if (!sheet) return;
  sheet.innerHTML = '<div class="mod-empty">در حال بارگذاری…</div>';
  $('mod-profile-dialog').classList.add('active');
  try {
    const r = await fetch('/api/mod/profile/' + encodeURIComponent(username), { headers: { Authorization: 'Bearer ' + authToken } });
    const d = await r.json();
    if (!d.success) { sheet.innerHTML = '<div class="mod-empty">' + escapeHtml(d.error || 'کاربر یافت نشد') + '</div>'; return; }
    _modProfile = d;
    renderModProfile(d);
  } catch (_e) {
    sheet.innerHTML = '<div class="mod-empty">خطا در دریافت پروفایل</div>';
  }
};
window.closeModProfile = () => { $('mod-profile-dialog').classList.remove('active'); _modProfile = null; };
window.reloadModProfile = () => { if (_modProfile && _modProfile.user) openModProfile(_modProfile.user.username); };

function renderModProfile(d) {
  const u = d.user || {};
  const can = modCanAct() && d.can && d.can.moderate && d.actionable;
  const id = u.id || '';
  const cb = u.customBadge ? '<img class="cbadge" src="' + escapeAttr(u.customBadge) + '" alt="">' : '';
  const warn = d.warning;
  const rows = [
    ['نقش', roleLabel(u.role || 'user') + (u.staffCode ? ' • کد ' + u.staffCode : '')],
    /* Item 44: no phone row. The number is not sent to this panel any more for anyone - not for a
       moderator, not for a creator - and is shown only in the creator panel, only to a creator. */
    ['استان', provinceLabel(u.province) + (u.city ? ' • ' + u.city : '')],
    ['لیگ', leagueLabel(u.league) + ' • سطح ' + (u.level || 1).toLocaleString('fa-IR')],
    ['سکه', (u.coins || 0).toLocaleString('fa-IR') + ' • جم ' + (u.gems || 0).toLocaleString('fa-IR')],
    ['عضویت', d.joinedAt ? timeAgo(d.joinedAt) : '—'],
    ['آخرین بازدید', d.online ? 'آنلاین' : (d.lastSeen ? timeAgo(d.lastSeen) : '—')]
  ];
  $('mod-profile-sheet').innerHTML =
    '<button class="dialog-close-btn" data-mod-act="close-profile"><svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-x"></use></svg></button>' +
    '<div class="mod-prof-hero">' +
      '<div class="mod-prof-av' + (d.ban ? ' banned' : '') + '">' + modAvatar(u.avatar, u.username) + '</div>' +
      '<div class="mod-prof-info">' +
        '<div class="mod-prof-name">' + badgeSvg(u.badge) + cb + escapeHtml(u.username || '-') + '</div>' +
        '<div class="mod-prof-meta">' + escapeHtml(roleLabel(u.role || 'user')) + ' • ' + (d.online ? 'آنلاین' : 'آفلاین') +
          (d.ban ? '<br><span style="color:#f87171;">⛔ مسدود' + (d.ban.reason ? ' — ' + escapeHtml(d.ban.reason) : '') + (d.ban.until ? ' (تا ' + escapeHtml(new Date(d.ban.until).toLocaleDateString('fa-IR')) + ')' : ' (دائمی)') + '</span>' : '') +
          (d.mute ? '<br><span style="color:#fcd34d;">🔇 سکوت چت' + (d.mute.until ? ' تا ' + escapeHtml(new Date(d.mute.until).toLocaleString('fa-IR')) : ' دائمی') + '</span>' : '') +
          (warn ? '<br><span style="color:' + (warn.color === 'green' ? '#86efac' : '#f87171') + ';">⚠ هشدار: ' + escapeHtml(warn.text) + '</span>' : '') +
        '</div>' +
      '</div>' +
    '</div>' +
    '<div class="mod-prof-bio' + (u.bio ? '' : ' empty') + '">' + escapeHtml(u.bio || 'بیوگرافی ندارد') + '</div>' +
    '<div class="mod-sec"><div class="mod-sec-lbl">آمار</div><div class="mod-grid">' +
      '<div class="mod-stat"><div class="n">' + (u.plays || 0).toLocaleString('fa-IR') + '</div><div class="l">بازی</div></div>' +
      '<div class="mod-stat"><div class="n">' + (u.wins || 0).toLocaleString('fa-IR') + '</div><div class="l">برد</div></div>' +
      '<div class="mod-stat"><div class="n">' + (u.points || 0).toLocaleString('fa-IR') + '</div><div class="l">جام</div></div>' +
      '<div class="mod-stat"><div class="n" style="color:#f87171;">' + d.stats.reportsAgainst.toLocaleString('fa-IR') + '</div><div class="l">گزارش علیه</div></div>' +
      '<div class="mod-stat"><div class="n">' + d.stats.reportsFiled.toLocaleString('fa-IR') + '</div><div class="l">گزارش داده</div></div>' +
      '<div class="mod-stat"><div class="n">' + d.stats.posts.toLocaleString('fa-IR') + '</div><div class="l">پست</div></div>' +
    '</div></div>' +
    '<div class="mod-sec"><div class="mod-sec-lbl">مشخصات</div>' +
      rows.map(r => '<div class="mod-kv"><span>' + escapeHtml(r[0]) + '</span><span>' + escapeHtml(String(r[1])) + '</span></div>').join('') +
    '</div>' +
    modProfileBadgeSection(d, can, id) +
    modProfilePostsSection(d, can) +
    modProfileActionsSection(d, can, id);
}

// Badge picker. 'verified' is the blue tick and maps to the real verified flag on the
// server, so it shows up everywhere the badge already renders — chat, lists, profile.
function modProfileBadgeSection(d, can, id) {
  /* Item 43: the blue tick in the picker is the very artwork the profile wears (/cdn/verified.png),
     so what a moderator taps is what the user ends up with.
     Item 41: «نشان پرمیوم» switches on the flag the shop sells, so it is listed only when the
     server says this viewer may hand it out - d.badges is that list. */
  const ALL = {
    verified: ['تیک تأیید (رسمی)', '<img src="' + escapeAttr(VERIFIED_TICK) + '" alt="✓">'],
    premium: ['اشتراک پرمیوم', '<svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-crown"></use></svg>']
  };
  /* آیتم ۲۸: هیچ پیش‌فرضی نمی‌گذاریم. لیستِ خالیِ سرور یعنی این پرسنل (ناظر) اجازه‌ی
     اهدای نشان ندارد و باید هیچ گزینه‌ای نبیند - پیش‌تر به «verified» عقب می‌نشست. */
  const allowed = (d.badges || []).filter(b => ALL[b]);
  const cur = d.user && d.user.isVerified ? 'verified' : (d.user && d.user.isPremium ? 'premium' : '');
  const label = b => (ALL[b] ? ALL[b][0] : b);
  if (!can) {
    return '<div class="mod-sec"><div class="mod-sec-lbl">نشان</div>' +
      '<div class="mod-note">' + (cur ? 'نشان فعلی: ' + escapeHtml(label(cur)) : 'نشانی ندارد') + '</div></div>';
  }
  // A premium badge a moderator may not touch is still worth showing - otherwise the panel looks
  // as though the account has no badge at all.
  const locked = cur && allowed.indexOf(cur) < 0
    ? '<div class="mod-note">نشان فعلی: ' + escapeHtml(label(cur)) + ' — تغییر آن در دسترس شما نیست</div>'
    : '';
  // آیتم ۲۸: ناظر فقط می‌بیند، تغییری نمی‌دهد.
  if (!allowed.length) {
    return '<div class="mod-sec"><div class="mod-sec-lbl">نشان</div>' +
      '<div class="mod-note">' + (cur ? 'نشان فعلی: ' + escapeHtml(label(cur)) + ' — ' : '') +
      'اهدای تیک تأیید و پرمیوم فقط از سوی پشتیبان، پشتیبان ارشد و سازنده انجام می‌شود.</div></div>';
  }
  return '<div class="mod-sec"><div class="mod-sec-lbl">انتخاب نشان</div>' + locked + '<div class="mod-badges">' +
    allowed.map(b => '<div class="mod-badge-opt' + (cur === b ? ' on' : '') + '" data-mod-act="badge" data-id="' + escapeAttr(id) + '" data-badge="' + b + '">' +
      ALL[b][1] + escapeHtml(ALL[b][0]) + '</div>').join('') +
    '<div class="mod-badge-opt none' + (cur ? '' : ' on') + '" data-mod-act="badge" data-id="' + escapeAttr(id) + '" data-badge="">' +
      '<svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-x"></use></svg>' +
      (d.can && d.can.premium ? 'بدون نشان' : 'حذف تیک آبی') + '</div>' +
    '</div></div>';
}

// Wall posts inline, each with its own delete — the panel should never need a second
// screen just to remove one offending post.
function modProfilePostsSection(d, can) {
  const posts = d.posts || [];
  if (!posts.length) return '<div class="mod-sec"><div class="mod-sec-lbl">پست‌های بلک‌بورد</div><div class="mod-note">پستی ندارد</div></div>';
  return '<div class="mod-sec"><div class="mod-sec-lbl">پست‌های بلک‌بورد (' + posts.length.toLocaleString('fa-IR') + ')</div>' +
    posts.map(p => '<div class="mod-post"><div class="mod-post-body">' +
      (p.title ? '<div class="mod-post-title">' + escapeHtml(p.title) + '</div>' : '') +
      '<div class="mod-post-txt">' + escapeHtml(p.content || '') + '</div>' +
      '<div class="mod-post-time">' + (p.createdAt ? escapeHtml(timeAgo(p.createdAt)) : '') + '</div></div>' +
      (can ? '<div class="mod-post-del" data-mod-act="del-post" data-post="' + escapeAttr(p.id) + '">' +
        '<svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-trash"></use></svg></div>' : '') +
    '</div>').join('') + '</div>';
}

function modProfileActionsSection(d, can, id) {
  const muted = !!d.mute, banned = !!d.ban, hasWarn = !!d.warning;
  /* Item 43: taking down an unsuitable profile picture is a moderator tool, so it sits with the
     other content tools. The button appears only when there is a real picture to remove - nobody
     needs to delete the default avatar. */
  const av = String((d.user && d.user.avatar) || '');
  const hasAvatar = !!av && av.indexOf('default-avatar') < 0;
  const tool = (cls, act, icon, text) =>
    '<button class="mod-btn ' + cls + '" data-mod-act="' + act + '" data-id="' + escapeAttr(id) + '">' +
    '<svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-' + icon + '"></use></svg>' + text + '</button>';
  /* ===== آیتم‌های ۳۸ و ۴۱: سکه و اشتراک، اینجا و نه در پروفایلِ کاربر =====
     آیتم ۳۸ می‌گوید دسترسی‌های ناظر از پروفایل کاربر برداشته و داخل پنل مدیریت گذاشته شود؛
     نیمه‌ی اولش انجام شده بود (نوارِ ابزارِ ناظر از پروفایل رفت) ولی سکه و اشتراک هیچ خانه‌ای
     در این پنل نداشتند، در حالی که آیتم ۴۱ می‌گوید در همین پنل «هیچ ناظر یا پشتیبانی بجز
     پشتیبان ارشد و سازنده‌ها» نتوانند سکه یا پرمیوم بزنند - یعنی پشتیبان ارشد و سازنده باید
     بتوانند. can.premium همان چیزی است که سرور درباره‌ی همین رده می‌گوید، پس نقشِ کاربر از
     روی نامش حدس زده نمی‌شود. گروهِ سوم و جداگانه است نه ردیفی کنارِ «اقدام انتظامی»: ثبتِ
     سکه تنبیه نیست و نباید همسایه‌ی دکمه‌ی مسدودسازی باشد. */
  const pe = Number((d.user && d.user.premiumExpires) || 0);
  const pDays = pe > Date.now() ? Math.ceil((pe - Date.now()) / 86400000) : 0;
  const eco = (d.economyActionable ?? can) && (d.can?.coins || d.can?.gems || d.can?.premium)
    ? '<div class="mod-sec-lbl" style="margin-top:14px;">سکه، بلک‌جم و اشتراک</div>' +
      '<div class="mod-note">موجودی: ' + (((d.user && d.user.coins) || 0).toLocaleString('fa-IR')) + ' سکه • ' +
        Number(d.user?.gems || 0).toLocaleString('fa-IR') + ' بلک‌جم • ' +
        (pDays ? 'پرمیوم ' + pDays.toLocaleString('fa-IR') + ' روز مانده' : 'بدون پرمیوم') + '</div>' +
      '<div class="mod-acts wrap">' +
      (d.can.coins ? tool('green', 'coins', 'coin', 'ثبت سکه') : '') +
      (d.can.gems ? tool('green', 'gems', 'gem', 'اهدای بلک‌جم') : '') +
      (d.can.premium ? tool('amber', 'premium-days', 'crown', 'ثبت پرمیوم') : '') +
      (can && d.can.premium && (pDays || d.user?.isPremium)
        ? '<button class="mod-btn red" data-mod-act="premium-off" data-id="' + escapeAttr(id) + '">لغو پرمیوم</button>' : '') +
      '</div>'
    : '';
  if (!can) {
    return '<div class="mod-sec">' + (eco || '<div class="mod-note">شما دسترسی اجرای اقدام روی این حساب را ندارید.</div>') +
      '<div class="mod-acts"><button class="mod-btn" data-mod-act="close-profile">بازگشت</button></div></div>';
  }
  /* Item 44: two labelled groups instead of one crowded row of five - what edits the user's own
     content, then what disciplines the account. The same buttons, far easier to aim at. */
  return '<div class="mod-sec"><div class="mod-sec-lbl">محتوای کاربر</div><div class="mod-acts wrap">' +
    tool('blue', 'bio', 'edit', 'ویرایش بیو') +
    (hasAvatar ? tool('purple', 'del-avatar', 'image', 'حذف عکس پروفایل') : '') +
    '</div>' +
    '<div class="mod-sec-lbl" style="margin-top:14px;">اقدام انتظامی</div><div class="mod-acts wrap">' +
    '<button class="mod-btn amber" data-mod-act="warn" data-id="' + escapeAttr(id) + '"><svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-flag"></use></svg>هشدار</button>' +
    (hasWarn ? '<button class="mod-btn" data-mod-act="unwarn" data-id="' + escapeAttr(id) + '">حذف هشدار</button>' : '') +
    '<button class="mod-btn" data-mod-act="' + (muted ? 'unmute' : 'mute') + '" data-id="' + escapeAttr(id) + '"><svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-mute"></use></svg>' + (muted ? 'رفع سکوت' : 'سکوت چت') + '</button>' +
    '<button class="mod-btn ' + (banned ? 'green' : 'red') + '" data-mod-act="' + (banned ? 'unban' : 'ban') + '" data-id="' + escapeAttr(id) + '"><svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-ban"></use></svg>' + (banned ? 'رفع مسدودی' : 'مسدودسازی') + '</button>' +
    '</div>' + eco +
    '<div class="mod-acts" style="margin-top:12px;"><button class="mod-btn" data-mod-act="close-profile">بازگشت</button></div></div>';
}

// One delegated handler for every panel button. Keeps usernames and ids out of inline
// onclick strings, which is where the old panel was most fragile with Persian content.
async function modApi(path, method, body) {
  try {
    const r = await fetch(path, {
      method: method || 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: body ? JSON.stringify(body) : undefined
    });
    const d = await r.json();
    if (!d.success) { toast(d.error || 'انجام نشد', 'error'); return null; }
    return d;
  } catch (_e) { toast('خطای شبکه', 'error'); return null; }
}

async function modHandle(el) {
  const act = el.dataset.modAct, id = el.dataset.id || '';
  if (act === 'close-review') return closeModReview();
  if (act === 'close-profile') return closeModProfile();
  if (act === 'review') return openModReview(id);
  if (act === 'profile') return openModProfile(el.dataset.user || '');
  if (act === 'replay') return viewReportedDrawing(id);
  if (act === 'verdict') { closeModReview(); return reportVerdict(id, el.dataset.v); }

  if (act === 'resolve') {
    const v = await modPrompt({
      title: 'بستن گزارش', confirmText: 'ثبت', note: 'تایید تخلف حداکثر ۵۰ سکه کسر می‌کند. جام هرگز کم نمی‌شود.',
      fields: [
        { key: 'action', label: 'نتیجه', type: 'select', value: 'approve', options: [['approve', 'تایید تخلف'], ['reject', 'رد گزارش']] },
        { key: 'coins', label: 'کسر سکه (حداکثر ۵۰)', type: 'number', value: '15' }
      ]
    });
    if (!v) return;
    const d = await modApi('/api/admin/reports/' + encodeURIComponent(id) + '/action', 'POST',
      { action: v.action, penaltyCoins: parseInt(v.coins) || 0 });
    if (!d) return;
    toast('گزارش بسته شد' + (d.coinPenalty ? ' • ' + d.coinPenalty + ' سکه کسر شد' : ''), 'success');
    pendingReports = pendingReports.filter(x => x.id !== id);
    closeModReview();
    renderAdminReports();
    return;
  }

  if (act === 'bio') {
    const cur = _modProfile && _modProfile.user ? _modProfile.user.bio || '' : '';
    const v = await modPrompt({
      title: 'ویرایش بیوگرافی', confirmText: 'ذخیره',
      note: 'برای پاک کردن بیوگرافی، کادر را خالی بگذارید.',
      fields: [{ key: 'bio', label: 'متن بیوگرافی', type: 'textarea', value: cur, max: 200 }]
    });
    if (!v) return;
    if (await modApi('/api/mod/user/' + encodeURIComponent(id) + '/bio', 'POST', { bio: v.bio })) {
      toast(v.bio.trim() ? 'بیوگرافی ذخیره شد' : 'بیوگرافی حذف شد', 'success');
      reloadModProfile();
    }
    return;
  }

  if (act === 'badge') {
    const b = el.dataset.badge || '';
    const label = b === 'verified' ? 'تیک تأیید (رسمی)' : b === 'premium' ? 'اشتراک پرمیوم' : 'حذف نشان';
    const ok = await customConfirm({
      title: 'تغییر نشان', message: label + ' برای این کاربر اعمال شود؟',
      icon: 'check', iconClass: b ? 'blue' : 'red', confirmText: 'اعمال', confirmClass: b ? 'primary' : 'red'
    });
    if (!ok) return;
    if (await modApi('/api/mod/user/' + encodeURIComponent(id) + '/badge', 'POST', { badge: b || null })) {
      toast('نشان اعمال شد', 'success');
      reloadModProfile();
    }
    return;
  }

  if (act === 'del-post') {
    const ok = await customConfirm({
      title: 'حذف پست', message: 'این پست بلک‌بورد حذف شود؟ این کار بازگشت‌پذیر نیست.',
      icon: 'trash', iconClass: 'red', confirmText: 'حذف کن', confirmClass: 'red'
    });
    if (!ok) return;
    if (await modApi('/api/mod/blackpost/' + encodeURIComponent(el.dataset.post), 'DELETE')) {
      toast('پست حذف شد', 'success');
      reloadModProfile();
    }
    return;
  }

  if (act === 'warn') {
    const v = await modPrompt({
      title: 'ثبت هشدار', confirmText: 'ثبت هشدار', confirmClass: 'amber',
      fields: [
        { key: 'color', label: 'رنگ هشدار', type: 'select', value: 'red', options: [['red', 'قرمز (تخلف)'], ['green', 'سبز (تذکر)']] },
        { key: 'text', label: 'متن هشدار', type: 'textarea', value: '', max: 200, ph: 'دلیل هشدار…' }
      ]
    });
    if (!v || !v.text.trim()) { if (v) toast('متن هشدار الزامی است', 'error'); return; }
    if (await modApi('/api/mod/user/' + encodeURIComponent(id) + '/warning', 'POST', { color: v.color, text: v.text })) {
      toast('هشدار ثبت شد', 'success');
      reloadModProfile();
      if (_modReport) openModReview(_modReport.report.id);
    }
    return;
  }

  if (act === 'unwarn') {
    if (await modApi('/api/mod/user/' + encodeURIComponent(id) + '/warning', 'POST', { remove: true })) {
      toast('هشدار حذف شد', 'success');
      reloadModProfile();
    }
    return;
  }

  if (act === 'mute') {
    const v = await modPrompt({
      title: 'سکوت چت', confirmText: 'اعمال سکوت', confirmClass: 'amber',
      fields: [
        { key: 'hours', label: 'مدت (ساعت) — برای دائمی صفر بگذارید', type: 'number', value: '24' },
        { key: 'reason', label: 'دلیل', type: 'text', value: 'تخلف در چت', max: 200 }
      ]
    });
    if (!v) return;
    const h = parseInt(v.hours) || 0;
    if (await modApi('/api/mod/user/' + encodeURIComponent(id) + '/mute', 'POST',
      { hours: h > 0 ? h : 1, permanent: h <= 0, reason: v.reason })) {
      toast(h > 0 ? 'سکوت ' + h + ' ساعته اعمال شد' : 'سکوت دائم اعمال شد', 'success');
      reloadModProfile();
      if (_modReport) openModReview(_modReport.report.id);
    }
    return;
  }

  if (act === 'unmute') {
    if (await modApi('/api/mod/user/' + encodeURIComponent(id) + '/unmute', 'POST')) {
      toast('سکوت برداشته شد', 'success');
      reloadModProfile();
      if (_modReport) openModReview(_modReport.report.id);
    }
    return;
  }

  if (act === 'ban') {
    /* Item 42: a list to choose from rather than a free number box, so a moderator cannot type a
       length the server is going to refuse. «دائمی» and the long spans appear only for senior
       support and creators - the server enforces the same rule, this just stops the pointless trip. */
    const p = modPermits();
    const opts = p.banHours.map(h => [String(h), h.toLocaleString('fa-IR') + ' ساعت']);
    if (p.permanentBan) opts.push(['168', 'یک هفته'], ['720', 'یک ماه'], ['0', 'دائمی — خروج از بازی']);
    const v = await modPrompt({
      title: 'مسدودسازی حساب', confirmText: 'مسدود کن', confirmClass: 'red',
      note: p.permanentBan
        ? 'مسدودی دائمی کاربر را از بازی خارج می‌کند.'
        : 'مسدودسازی دائمی فقط از سوی پشتیبان ارشد و سازنده انجام می‌شود.',
      fields: [
        { key: 'hours', label: 'مدت مسدودی', type: 'select', value: '24', options: opts },
        { key: 'reason', label: 'دلیل مسدودی', type: 'text', value: '', max: 200, ph: 'دلیل…' }
      ]
    });
    if (!v) return;
    const bh = parseInt(v.hours) || 0;
    if (await modApi('/api/mod/user/' + encodeURIComponent(id) + '/ban', 'POST',
      { hours: bh, reason: v.reason })) {
      toast(bh > 0 ? 'کاربر ' + bh.toLocaleString('fa-IR') + ' ساعت مسدود شد' : 'کاربر برای همیشه مسدود شد', 'success');
      reloadModProfile();
      if (_modReport) openModReview(_modReport.report.id);
    }
    return;
  }

  /* Item 43: removing a profile picture is undone by the user simply uploading another, but it is
     still visible to everyone the moment it happens, so it is confirmed first. */
  if (act === 'del-avatar') {
    const ok = await customConfirm({
      title: 'حذف عکس پروفایل', message: 'عکس پروفایل این کاربر حذف و به عکس پیش‌فرض تغییر کند؟',
      icon: 'image', iconClass: 'purple', confirmText: 'حذف کن', confirmClass: 'red'
    });
    if (!ok) return;
    if (await modApi('/api/mod/user/' + encodeURIComponent(id) + '/avatar', 'DELETE')) {
      toast('عکس پروفایل حذف شد', 'success');
      reloadModProfile();
      if (_modReport) openModReview(_modReport.report.id);
    }
    return;
  }

  /* ===== آیتم‌های ۳۸ و ۴۱: ثبت سکه و اشتراک از داخل پنل مدیریت =====
     هر دو از modPrompt و modApi رد می‌شوند، مثل باقیِ کنش‌های این پنل: هیچ اقدام مدیریتی به
     window.prompt برنمی‌گردد - در WebView آن یک کادرِ سیستمیِ چپ‌چین است که نه جا برای توضیح
     دارد و نه راهی برای گفتنِ سقف و شرط. سرور همان رده را باز می‌سنجد (isSeniorStaff)، پس
     نبودنِ دکمه فقط برای پرهیز از یک رفت‌وبرگشتِ بی‌فایده است، نه خودِ محدودیت. */
  if (act === 'coins') {
    const v = await modPrompt({
      title: 'ثبت سکه', confirmText: 'ثبت کن', confirmClass: 'green',
      note: 'برای کسر سکه عدد منفی بگذارید. سقف هر ثبت یک میلیون سکه است.',
      fields: [
        { key: 'amount', label: 'تعداد سکه', type: 'number', value: '100' },
        { key: 'note', label: 'بابت', type: 'text', value: '', max: 200, ph: 'دلیل ثبت…' }
      ]
    });
    if (!v) return;
    const amt = parseInt(v.amount) || 0;
    if (!amt) { toast('مقدار سکه لازم است', 'error'); return; }
    const dc = await modApi('/api/mod/user/' + encodeURIComponent(id) + '/coins', 'POST', { amount: amt, note: v.note });
    if (!dc) return;
    toast((amt > 0 ? amt.toLocaleString('fa-IR') + ' سکه اضافه شد' : Math.abs(amt).toLocaleString('fa-IR') + ' سکه کسر شد') +
      ' • موجودی ' + Number(dc.coins || 0).toLocaleString('fa-IR'), 'success');
    reloadModProfile();
    return;
  }

  if (act === 'gems') {
    const v = await modPrompt({title:'اهدای بلک‌جم', confirmText:'واریز کن', confirmClass:'green',
      fields:[{key:'amount',label:'تعداد بلک‌جم',type:'number',value:'10'},{key:'note',label:'بابت',type:'text',max:200}]});
    if (!v) return;
    const amount = Number(v.amount);
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000000) { toast('تعداد بلک‌جم نامعتبر است','error'); return; }
    const result = await modApi('/api/mod/user/' + encodeURIComponent(id) + '/gems','POST',{amount,note:v.note});
    if (result) { toast('بلک‌جم واریز شد'); reloadModProfile(); }
    return;
  }

  if (act === 'premium-days') {
    /* فهرست به‌جای کادرِ عدد، به همان دلیلِ آیتم ۴۲ در مسدودسازی: مدت‌هایی که فروشگاه
       می‌فروشد همین‌ها هستند و کسی نباید بتواند «۹۹۹۹ روز» تایپ کند و سرور ردش کند. */
    const v = await modPrompt({
      title: 'ثبت پرمیوم', confirmText: 'فعال کن', confirmClass: 'amber',
      note: 'روزها به اشتراک فعلی اضافه می‌شوند و آن را کوتاه نمی‌کنند.',
      fields: [{ key: 'days', label: 'مدت اشتراک', type: 'select', value: '30',
        options: [['7', '۷ روز'], ['15', '۱۵ روز'], ['30', 'یک ماه'], ['90', 'سه ماه'], ['180', 'شش ماه'], ['365', 'یک سال']] }]
    });
    if (!v) return;
    const days = parseInt(v.days) || 0;
    if (days <= 0) { toast('مدت اشتراک لازم است', 'error'); return; }
    if (await modApi('/api/mod/user/' + encodeURIComponent(id) + '/premium', 'POST', { days })) {
      toast('اشتراک ' + days.toLocaleString('fa-IR') + ' روزه فعال شد', 'success');
      reloadModProfile();
    }
    return;
  }

  if (act === 'premium-off') {
    const ok = await customConfirm({
      title: 'لغو پرمیوم', message: 'اشتراک پرمیوم این حساب برداشته شود؟ روزهای مانده از بین می‌رود.',
      icon: 'crown', iconClass: 'red', confirmText: 'لغو کن', confirmClass: 'red'
    });
    if (!ok) return;
    if (await modApi('/api/mod/user/' + encodeURIComponent(id) + '/premium', 'POST', { days: 0 })) {
      toast('اشتراک پرمیوم برداشته شد', 'success');
      reloadModProfile();
    }
    return;
  }

  if (act === 'unban') {
    const ok = await customConfirm({
      title: 'رفع مسدودی', message: 'مسدودی این حساب برداشته شود؟',
      icon: 'check', iconClass: 'green', confirmText: 'آزاد کن', confirmClass: 'green'
    });
    if (!ok) return;
    if (await modApi('/api/mod/user/' + encodeURIComponent(id) + '/unban', 'POST')) {
      toast('مسدودی برداشته شد', 'success');
      reloadModProfile();
      if (_modReport) openModReview(_modReport.report.id);
    }
    return;
  }
}

// Delegation is bound once on the document so re-rendered sheets never need re-binding.
document.addEventListener('click', e => {
  const el = e.target.closest ? e.target.closest('[data-mod-act]') : null;
  if (!el) return;
  e.preventDefault();
  e.stopPropagation();
  modHandle(el);
});
document.addEventListener('click', e => {
  const chip = e.target.closest ? e.target.closest('#mod-report-filter .mod-chip') : null;
  if (!chip) return;
  _modReportFilter = chip.dataset.rf || 'all';
  document.querySelectorAll('#mod-report-filter .mod-chip').forEach(c => c.classList.toggle('active', c === chip));
  renderAdminReports();
});
['mod-review-dialog', 'mod-profile-dialog'].forEach(idd => {
  const ov = document.getElementById(idd);
  if (ov) ov.addEventListener('click', e => { if (e.target === ov) ov.classList.remove('active'); });
});
window.refreshAdminTab = function () {
  const active = document.querySelector('.admin-tab.active');
  const tab = active ? active.dataset.adminTab : 'reports';
  switchAdminTab(tab);
  toast('بازخوانی شد');
};

// Safe attr escaping for inline JSON
function escapeAttr(s) {
  return String(s).replace(/'/g, '&#39;').replace(/"/g, '&quot;');
}

// View the reported drawing replay (staff)
window.viewReportedDrawing = async reportId => {
  try {
    const r = await fetch(`/api/reports/drawing/${reportId}`, {
      headers: {
        Authorization: 'Bearer ' + authToken
      }
    });
    const d = await r.json();
    if (!d.success || !d.data) return toast('فیلم نقاشی موجود نیست (شاید قبلاً حذف شده)', 'error');
    showDrawingReplay(d.data);
  } catch (_unused40) {
    toast('خطا در دریافت فیلم', 'error');
  }
};

// Render drawing replay on a canvas in a dialog
function showDrawingReplay(data) {
  const existing = document.getElementById('replay-popup');
  if (existing) existing.remove();
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="dialog-overlay center active" id="replay-popup" onclick="if(event.target===this)this.remove()">
      <div class="dialog-sheet" style="max-width:380px;">
        <button class="dialog-close-btn" onclick="document.getElementById('replay-popup').remove()">
          <svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-x"/></svg>
        </button>
        <div class="dialog-header">
          <div class="dialog-header-icon blue"><svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-paint"/></svg></div>
          <div class="dialog-header-title">فیلم نقاشی گزارش‌شده</div>
          <div class="dialog-header-sub">کلمه: <b>${escapeHtml(data.word || '-')}</b> | نقاش: ${escapeHtml(data.drawer || '-')}</div>
        </div>
        <canvas id="replay-canvas" width="320" height="320" style="width:100%; background:#1a3018; border-radius:12px;"></canvas>
        <button class="btn-mini glass" onclick="replayDrawingAnim()">▶ پخش دوباره</button>
      </div>
    </div>`;
  document.body.appendChild(wrap.firstElementChild);
  window._replayData = data;
  setTimeout(replayDrawingAnim, 200);
}
window.replayDrawingAnim = () => {
  const data = window._replayData;
  const canvas = document.getElementById('replay-canvas');
  if (!data || !canvas) return;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const W = canvas.width,
    H = canvas.height;
  const strokes = data.strokes || [];
  let i = 0;
  const drawOne = raw => {
    const s = raw.p || raw; // server stores {t, p:payload}
    if (!s) return;
    const color = s.erase ? '#1a3018' : s.color || '#ffffff';
    const size = (s.size || 3) * (W / 320);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = size;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (s.type === 'dot') {
      ctx.beginPath();
      ctx.arc(s.x * W, s.y * H, size / 2, 0, Math.PI * 2);
      ctx.fill();
    } else if (s.type === 'line') {
      ctx.beginPath();
      ctx.moveTo(s.x1 * W, s.y1 * H);
      ctx.lineTo(s.x2 * W, s.y2 * H);
      ctx.stroke();
    }
  };
  // Animate progressively (~5 strokes per frame)
  const step = () => {
    for (let k = 0; k < 5 && i < strokes.length; k++, i++) drawOne(strokes[i]);
    if (i < strokes.length) requestAnimationFrame(step);
  };
  if (strokes.length) step();else {
    ctx.fillStyle = '#fff';
    ctx.font = '14px Vazirmatn';
    ctx.textAlign = 'center';
    ctx.fillText('نقاشی‌ای ثبت نشده', W / 2, H / 2);
  }
};

// Submit verdict (guilty fines drawer, innocent fines reporter), then deletes replay
window.reportVerdict = async (reportId, verdict) => {
  const ok = await customConfirm({
    title: verdict === 'guilty' ? 'تایید تخلف' : 'رد گزارش',
    message: verdict === 'guilty' ? 'نقاش متخلف بوده و جریمه می‌شود. فیلم نقاشی پس از این حذف خواهد شد.' : 'گزارش بی‌مورد بوده و گزارش‌دهنده جریمه می‌شود. فیلم حذف خواهد شد.',
    icon: 'flag',
    iconClass: verdict === 'guilty' ? 'red' : 'green',
    confirmText: 'تایید',
    confirmClass: verdict === 'guilty' ? 'red' : 'green'
  });
  if (!ok) return;
  try {
    const r = await fetch(`/api/reports/${reportId}/verdict`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify({
        verdict
      })
    });
    const d = await r.json();
    if (d.success) {
      toast(verdict === 'guilty' ? `نقاش جریمه شد (${d.fined || ''})` : `گزارش‌دهنده جریمه شد (${d.fined || ''})`, 'success');
      pendingReports = pendingReports.filter(x => x.id !== reportId);
      renderAdminReports();
    } else {
      toast(d.error || 'خطا', 'error');
    }
  } catch (_unused41) {
    toast('خطا', 'error');
  }
};
/* Users tab: the search result is a compact hit list, and tapping a row opens the same
   full moderation profile the report view opens — one profile UI, two entry points. */
$('admin-user-search').oninput = () => {
  const term = $('admin-user-search').value.trim();
  const box = $('admin-user-result');
  if (term.length < 2) { box.innerHTML = ''; return; }
  clearTimeout(window._adminSearchTimer);
  window._adminSearchTimer = setTimeout(async () => {
    box.innerHTML = '<div class="mod-empty">در حال جستجو…</div>';
    let list = [];
    try {
      const r = await fetch('/api/search?q=' + encodeURIComponent(term), { headers: { Authorization: 'Bearer ' + authToken } });
      const d = await r.json();
      if (d.success) list = d.list || [];
    } catch (_e) {}
    if (!list.length) {
      // /api/search matches substrings; an exact username still deserves a direct hit.
      try {
        const r2 = await fetch('/api/mod/profile/' + encodeURIComponent(term), { headers: { Authorization: 'Bearer ' + authToken } });
        const d2 = await r2.json();
        if (d2.success && d2.user) list = [d2.user];
      } catch (_e) {}
    }
    if (!list.length) { box.innerHTML = '<div class="mod-empty"><span class="big">🔍</span>کاربری یافت نشد</div>'; return; }
    box.innerHTML = list.map(u =>
      '<div class="mod-post" data-mod-act="profile" data-user="' + escapeAttr(u.username || '') + '" style="cursor:pointer;align-items:center;">' +
        '<div class="mod-vs-av">' + modAvatar(u.avatar, u.username) + '</div>' +
        '<div class="mod-post-body">' +
          '<div class="mod-post-title" style="display:flex;align-items:center;gap:4px;">' + badgeSvg(u.badge) + escapeHtml(u.username || '-') +
            (u.isBanned ? '<span class="mod-flag ban">مسدود</span>' : '') + '</div>' +
          '<div class="mod-post-txt">' + escapeHtml(roleLabel(u.role || 'user')) + ' • سطح ' + (u.level || 1).toLocaleString('fa-IR') +
            ' • ' + escapeHtml(leagueLabel(u.league)) + (u.online ? ' • آنلاین' : '') + '</div>' +
        '</div>' +
        '<div style="color:#60a5fa;font-size:18px;font-weight:900;flex-shrink:0;">›</div>' +
      '</div>').join('');
  }, 300);
};

/* آیتم ۳۸: unbanUser و giftCoinsPrompt برداشته شدند. دو بازمانده‌ی ردیفی بودند که جستوجوی پنل قدیم
   می‌ساخت و دیگر هیچ صدازننده‌ای نداشتند: ردیفِ جستوجو حالا یک پلاکِ data-mod-act="profile"
   است که برگه‌ی پرونده را باز می‌کند. رفع مسدودی و ثبتِ سکه هر دو در همان برگه هستند،
   با سنجشِ رده و دفترِ ثبتِ اقدام (آیتم ۴۶) - و بدون window.prompt. */
async function loadAdminRooms() {
  try {
    const r = await fetch('/api/admin/rooms', {
      headers: {
        Authorization: 'Bearer ' + authToken
      }
    });
    const d = await r.json();
    if (!d.success) return;
    const div = $('admin-rooms-list');
    div.innerHTML = d.rooms.map(room => `
      <div class="admin-report-card">
        <div class="row"><span>نام:</span><span>${escapeHtml(room.name)}</span></div>
        <div class="row"><span>نوع:</span><span>${room.type === 'public' ? 'عمومی' : room.type === 'province' ? 'استانی' : 'خصوصی'}</span></div>
        ${room.province ? `<div class="row"><span>استان:</span><span>${provinceLabel(room.province)}</span></div>` : ''}
        <div class="row"><span>وضعیت:</span><span>${room.is_open ? '✓ باز' : '⛔ بسته'}</span></div>
        <div style="display:flex; gap:6px; margin-top:8px;">
          <button class="dialog-btn purple" onclick="enterRoomById('${room.id}','${escapeHtml(room.name)}')">💬 ورود</button>
          <button class="dialog-btn ${room.is_open ? 'red' : 'green'}" onclick="toggleRoom('${room.id}')">${room.is_open ? '⛔ بستن' : '✓ باز کردن'}</button>
        </div>
      </div>
    `).join('');
  } catch (_unused43) {}
}
$('admin-room-search').oninput = () => {
  const q = $('admin-room-search').value.trim().toLowerCase();
  document.querySelectorAll('#admin-rooms-list .admin-report-card').forEach(card => {
    card.style.display = card.innerText.toLowerCase().includes(q) ? '' : 'none';
  });
};
window.enterRoomById = (id, name) => {
  exitAdminPanel();
  chatState.inChatroom = true;
  chatState.type = 'room';
  chatState.partner = null;
  cancelReply();
  currentRoom = {
    id,
    name
  };
  applyComposerAccess(); // item 37
  $('chatroom-screen').classList.add('active');
  $('ch-title').innerText = name;
  $('ch-sub').innerText = 'مدیریت';
  send('get-room-history', {
    roomId: id
  });
  send('get-reactions', { roomId: id }); // item 7
};
window.toggleRoom = id => {
  send('toggle-chatroom', {
    roomId: id
  });
  setTimeout(() => loadAdminRooms(), 500);
};
async function loadAdminStats() {
  try {
    const r = await fetch('/api/admin/stats', {
      headers: {
        Authorization: 'Bearer ' + authToken
      }
    });
    const d = await r.json();
    if (!d.success) return;
    const s = d.stats;
    $('admin-stats-content').innerHTML = `
      <div class="admin-stat-card"><div class="num">${s.totalUsers.toLocaleString('fa-IR')}</div><div class="lbl">کل کاربران</div></div>
      <div class="admin-stat-card"><div class="num" style="color:var(--accent-green);">${s.onlineCount.toLocaleString('fa-IR')}</div><div class="lbl">آنلاین</div></div>
      <div class="admin-stat-card"><div class="num" style="color:var(--accent-blue);">${s.totalMessages.toLocaleString('fa-IR')}</div><div class="lbl">کل پیام‌ها</div></div>
      <div class="admin-stat-card"><div class="num" style="color:var(--accent-red);">${s.pendingReports.toLocaleString('fa-IR')}</div><div class="lbl">گزارش در انتظار</div></div>
      <div class="admin-stat-card"><div class="num" style="color:var(--accent-orange);">${s.bannedUsers.toLocaleString('fa-IR')}</div><div class="lbl">کاربران مسدود</div></div>`;
  } catch (_unused44) {}
}
window.openJudgePanel = () => enterAdminPanel();

// ============ GAME ============
/* تا پایان تورنمنت یلدا (۲۴:۰۰ دوشنبه به وقت تهران) در دوئل نقاشی، دکمه‌های «حذف گزینه/کمک»
   و «حدس دوباره» کم‌رنگ و غیرفعال‌اند. بعد از پایان مهلت خودکار به حالت عادی برمی‌گردند. */
const YALDA_DUEL_RESTRICT_UNTIL = Date.parse('2026-12-22T00:00:00+03:30');
function yaldaDuelRestricted() {
  return gameState.mode === 'competitive' && Date.now() <= YALDA_DUEL_RESTRICT_UNTIL;
}
function applyYaldaDuelButtonState() {
  const restricted = yaldaDuelRestricted();
  ['btn-buy-hint', 'btn-guess-unlock'].forEach(id => {
    const b = document.getElementById(id);
    if (!b) return;
    b.classList.toggle('gbtn-restricted', restricted);
    b.disabled = restricted;
    if (restricted) b.setAttribute('aria-disabled', 'true');
    else b.removeAttribute('aria-disabled');
  });
}
window.yaldaDuelRestricted = yaldaDuelRestricted;
window.applyYaldaDuelButtonState = applyYaldaDuelButtonState;
function resetGameState() {
  var _gameState$canvas, _gameState$canvas2;
  gameState.inGame = false;
  gameState.inQueue = false;
  gameState.sessionId = null;
  gameState.players = [];
  gameState.isDrawer = false;
  gameState.word = null;
  gameState.timeLeft = 60;
  gameState.mode = null;
  gameState.drawerName = null;
  // Clear any countdown timers
  if (gameState._readyTimer) {
    clearInterval(gameState._readyTimer);
    gameState._readyTimer = null;
  }
  if (gameState._endTimer) {
    clearTimeout(gameState._endTimer);
    gameState._endTimer = null;
  }
  if (window._interTimer) {
    clearInterval(window._interTimer);
    window._interTimer = null;
  }
  // Reset waiting overlay
  const ov = $('game-waiting-overlay');
  if (ov) ov.style.display = 'flex';
  const dt = $('drawing-tools');
  if (dt) dt.classList.remove('visible');
  // Hide all action buttons (queue state: only exit button visible)
  const hide = id => {
    const e = $(id);
    if (e) e.style.display = 'none';
  };
  hide('btn-buy-time');
  hide('btn-buy-hint');
  hide('btn-change-topic');
  hide('btn-guess-unlock');
  // Game chat button always visible (small floating)
  const wow = $('word-options-wrap');
  if (wow) wow.style.display = 'none';
  const wbw = $('word-blanks-wrap');
  if (wbw) wbw.style.display = 'none';
  // Reset word bar
  const wb = $('gwb-word');
  if (wb) wb.innerText = '?';
  // Reset players grid
  const gpg = $('game-players-grid');
  if (gpg) {
    gpg.innerHTML = '';
    gpg.classList.remove('circular');
  }
  // Reset ready overlay
  const ro = $('ready-overlay');
  if (ro) ro.classList.remove('active');
  // Hide all dialogs
  const wd = $('win-dialog-overlay');
  if (wd) wd.classList.remove('active');
  const id = document.getElementById('intermission-overlay');
  if (id) id.classList.remove('active');
  // Clear canvas
  if (gameState.ctx) gameState.ctx.clearRect(0, 0, ((_gameState$canvas = gameState.canvas) === null || _gameState$canvas === void 0 ? void 0 : _gameState$canvas.width) || 0, ((_gameState$canvas2 = gameState.canvas) === null || _gameState$canvas2 === void 0 ? void 0 : _gameState$canvas2.height) || 0);
}
// Economy info cache from server
let _economyInfo = null;
async function loadEconomyInfo() {
  try {
    const r = await fetch('/api/economy', { headers: { Authorization: 'Bearer ' + authToken } });
    const d = await r.json();
    if (d.success) { _economyInfo = d.economy; updateGameModeCards(); }
  } catch(_) {}
}


function initGameChips(){
  var chips=document.querySelectorAll('#page-arena .gm-chip[data-gc]'); if(!chips||!chips.length) return;
  function setChip(key){
    initGameChips._key=key;
    var cards=document.querySelectorAll('#page-arena .arena-game-card[data-gcat]');
    chips.forEach(function(c){var on=c.dataset.gc===key;c.classList.toggle('on',on);c.setAttribute('aria-selected',on?'true':'false');});
    cards.forEach(function(card){
      var cats=(card.dataset.gcat||'').split(/\s+/).filter(Boolean);
      var show=key==='all'||cats.indexOf(key)!==-1;
      card.style.display=show?'':'none';
    });
  }
  if (!initGameChips._bound) {
    chips.forEach(function(c){c.addEventListener('click',function(){setChip(c.dataset.gc);});});
    initGameChips._bound=true;
  }
  initGameChips.refresh=function(){setChip(initGameChips._key||'all');};
  initGameChips.refresh();
}
window.initGameChips=initGameChips;
initGameChips();

function updateGameModeCards() {
  if (!_economyInfo) return;
  for (const [mode, eco] of Object.entries(_economyInfo)) {
    /* دستهٔ بیست‌وسوم: چیدمانِ تازهٔ کارت‌ها از .gm-hero/.gm-card است نه .mode-card. هر دو
       را می‌گردیم تا هم کارتِ قدیمی هم کارتِ جدید هزینه/XP را به‌روز بگیرد. */
    const card = document.querySelector(`#page-playboard .gc-card[data-game-system="blackboard"][data-mode="${mode}"]`);
    if (!card) continue;
    const gems = currentUser?.gems || 0;
    const fee = eco.entryFee || 0;

    // New card layout: cost pill (gem fee) + XP pill. Only the numeric parts
    // are rewritten so the icons authored in the markup stay untouched.
    const costNum = card.querySelector('.mode-gem-cost b, .gm-fee');
    if (costNum) costNum.innerText = fee.toLocaleString('fa-IR');
    const xpNum = card.querySelector('.mode-xp-badge b, .gm-xpnum');
    if (xpNum && eco.xp !== undefined) xpNum.innerText = Number(eco.xp).toLocaleString('fa-IR');

    // Legacy nodes (kept for other screens that still use them)
    const feeEl = card.querySelector('.mode-entry-fee');
    const prizeEl = card.querySelector('.mode-prize');
    if (feeEl) feeEl.innerHTML = `<span class="gem-icon">💎</span>${fee.toLocaleString('fa-IR')}`;
    if (prizeEl) prizeEl.innerHTML = `🥇 ${((eco.prizes||[])[0]||eco.totalPrize||0).toLocaleString('fa-IR')} 💎`;

    // Disable if insufficient gems
    const btn = card.querySelector('.mode-start-btn');
    if (btn) {
      if (gems < fee) {
        btn.classList.add('disabled');
        btn.title = 'بلک جم کافی نیست';
      } else {
        btn.classList.remove('disabled');
        btn.title = '';
      }
    }
  }
}

function joinGame(mode, source) {
  if (!_economyInfo) { loadEconomyInfo().then(() => joinGame(mode, source)); return; }
  const eco = _economyInfo[mode] || {};
  const gems = currentUser?.gems || 0;
  if ((eco.entryFee || 0) > 0 && gems < eco.entryFee) {
    showGameModeDetail(mode); // show details with "insufficient" message
    return;
  }
  // Refresh inventory first so chalk colors are up to date
  loadMyInventory().then(() => {
    resetGameState();
    send('game-join', { mode, source });
  }).catch(() => {
    resetGameState();
    send('game-join', { mode, source });
  });
}
window.joinGame = joinGame;

/* دستهٔ بیست‌ویکم: دیالوگ شروع بازی بازنویسی شد به سبکِ games(7).html — کارتِ
   گرادیانی با آیکونِ بزرگ، دو پلیتِ «ورودی/جایزه»، باکسِ قوانین و دکمهٔ «شروع بازی».
   <dialog> واقعی روی WebView قدیمی پشتیبانی نمی‌شود، پس به‌جای ::backdrop یک overlay
   ثابت با همان گرادیانِ تیره ساخته می‌شود. رنگِ هر حالت از پالتِ خودِ حالت می‌آید. */
const GMODE_META = {
  scoring:     { name:'نبرد گروهی', emoji:'👥', img:'/cdn/mode-scoring.png',
                 a:'#58a6ff', b:'#1f6fd0', e:'#0b4a8f', gl:'rgba(56,140,220,.5)',
                 rule:'۴ نفر به‌صورت رندوم نقاش می‌شوند؛ هر حدسِ درست امتیاز می‌دهد.' },
  elimination: { name:'جام حذفی',  emoji:'🏆', img:'/cdn/mode-elimination.png',
                 a:'#ffb04d', b:'#e2680a', e:'#8f3d00', gl:'rgba(235,120,20,.5)',
                 rule:'جام حذفیِ ۸ نفره — ۴ نفر اول جایزه می‌گیرند، ۴ نفر آخر حذف می‌شوند.' },
  friendly:    { name:'میدان نقاشان', emoji:'🎨', img:'/cdn/mode-friendly.png',
                 a:'#8ce06f', b:'#2f9d3f', e:'#14601f', gl:'rgba(70,180,60,.5)',
                 rule:'۶ نقاش به‌صورت رندوم انتخاب می‌شوند؛ ۳ نفر اول جایزه می‌گیرند.' },
  competitive: { name:'دوئل',       emoji:'🥊', img:'/cdn/mode-duel.png',
                 a:'#c98fff', b:'#7a3ae0', e:'#3f1d93', gl:'rgba(140,70,230,.5)',
                 rule:'هر دو نفر نقشِ نقاش و حدس‌زننده را دارند؛ پس از ۶ دور نفرِ با امتیازِ بیشتر برنده است.' }
};

function showGameModeDetail(mode) {
  if (!_economyInfo) { loadEconomyInfo().then(() => showGameModeDetail(mode)); return; }
  const eco = _economyInfo[mode] || {};
  const meta = GMODE_META[mode] || { name: eco.name || mode, emoji: eco.emoji || '🎮', img:'', a:'#58a6ff', b:'#1f6fd0', e:'#0b4a8f', gl:'rgba(56,140,220,.5)', rule:'' };
  const gems = currentUser?.gems || 0;
  const fee = eco.entryFee || 0;
  const prize = (eco.prizes && eco.prizes[0]) || eco.totalPrize || 0;
  const hasGems = gems >= fee;
  const fa = n => Number(n).toLocaleString('fa-IR');
  const Z = String.fromCharCode(8204);

  document.getElementById('game-detail-modal')?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'game-detail-modal';
  overlay.className = 'g-dlg';
  overlay.setAttribute('role','dialog');
  overlay.setAttribute('aria-modal','true');
  overlay.setAttribute('aria-label', meta.name);

  const iconHtml = meta.img
    ? `<img src="${meta.img}" alt="" onerror="this.outerHTML='<span class=&quot;g-d-emoji&quot;>${meta.emoji}</span>'">`
    : `<span class="g-d-emoji">${meta.emoji}</span>`;

  const feePlate = fee > 0
    ? `<div class="g-plate"><small>ورودی</small><b><svg class="g-gem" viewBox="0 0 64 64" aria-hidden="true"><use href="#gem"/></svg><span>${fa(fee)}</span></b></div>`
    : '';
  const prizePlate = `<div class="g-plate g-prize"><small>جایزه</small><b><svg class="g-gem" viewBox="0 0 64 64" aria-hidden="true"><use href="#gem"/></svg><span>${fa(prize)}</span></b></div>`;

  overlay.innerHTML =
    `<div class="g-card" style="--a:${meta.a};--b:${meta.b};--e:${meta.e};--gl:${meta.gl};--t:#fff">` +
      `<button type="button" class="g-x" id="game-detail-close" aria-label="بستن"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19" stroke="currentColor" stroke-width="4" stroke-linecap="round"/></svg></button>` +
      `<div class="g-dico"><div class="g-dsvg">${iconHtml}</div></div>` +
      `<h3 class="g-dt">${escapeHtml(meta.name)}</h3>` +
      `<div class="g-pay">` +
        feePlate +
        (feePlate ? `<svg class="g-arr" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>` : '') +
        prizePlate +
      `</div>` +
      `<div class="g-rules"><small>قوانین</small>` +
        `<p>${escapeHtml(meta.rule)}</p>` +
        `<p>${fee>0 ? `ورودی ${fa(fee)} جم؛ ${eco.players||meta.players||''} نفره` : `رایگان${Z}؛ ${eco.players||meta.players||''} نفره`} — برنده ${fa(prize)} جم جایزه می${Z}گیرد</p>` +
        (hasGems ? '' : `<p style="color:#ffb0b0">جم کافی نیست — ${fa(fee)} لازم، ${fa(gems)} دارید</p>`) +
      `</div>` +
      `<button type="button" class="g-more g-start" id="game-detail-join-btn" ${hasGems?'':'disabled'}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4l13 8-13 8z" fill="currentColor"/></svg><span>${hasGems ? `شروع بازی${fee>0 ? ' — '+fa(fee)+' جم' : ''}` : 'جم ناکافی'}</span></button>` +
    `</div>`;

  document.body.appendChild(overlay);

  overlay.querySelector('#game-detail-close').onclick = () => overlay.remove();
  overlay.onclick = e => { if (e.target === overlay) overlay.remove(); };
  const joinBtn = overlay.querySelector('#game-detail-join-btn');
  if (joinBtn && hasGems) {
    joinBtn.onclick = () => { overlay.remove(); joinGame(mode); };
  }
}
window.showGameModeDetail = showGameModeDetail;
function closeGameDetailModal() { document.getElementById('game-detail-modal')?.remove(); }
window.closeGameDetailModal = closeGameDetailModal;
function showGameScreen() {
  $('game-screen').classList.add('active');
  initCanvas();
  applyChalkInventory();
}
async function exitGame() {
  if (gameState.inGame) {
    const ok = await customConfirm({
      title: 'خروج از رقابت',
      message: 'بازی هنوز پایان نیافته! اگر الان خارج شوید، ۵ سکه جریمه کسر می‌شود و بقیه به بازی ادامه می‌دهند.',
      icon: 'x',
      iconClass: 'red',
      confirmText: 'خروج با ۵ سکه جریمه',
      confirmClass: 'red'
    });
    if (!ok) return;
    send('game-leave-penalty');
  } else if (gameState.inQueue) {
    const ok = await customConfirm({
      title: 'خروج از صف',
      message: 'از صف انتظار خارج می‌شوید؟',
      icon: 'x',
      iconClass: 'red',
      confirmText: 'خروج',
      confirmClass: 'red'
    });
    if (!ok) return;
    send('game-leave');
  }
  $('game-screen').classList.remove('active');
  resetGameState();
}
window.exitGame = exitGame;

// Fixed internal canvas resolution → identical coordinates for ALL players.
// The canvas is stretched to fit via CSS, but its drawing buffer stays constant.
const CANVAS_W = 800,
  CANVAS_H = 600;
function initCanvas() {
  const canvas = $('game-canvas');
  if (!canvas) return;
  gameState.canvas = canvas;
  gameState.ctx = canvas.getContext('2d');
  // Set fixed buffer size ONCE (never resize buffer → drawing never clears)
  if (canvas.width !== CANVAS_W || canvas.height !== CANVAS_H) {
    canvas.width = CANVAS_W;
    canvas.height = CANVAS_H;
  }
  gameState.ctx.lineCap = 'round';
  gameState.ctx.lineJoin = 'round';
  // Bind handlers ONCE
  if (!canvas._bound) {
    canvas.onpointerdown = onCanvasDown;
    canvas.onpointermove = onCanvasMove;
    canvas.onpointerup = onCanvasUp;
    canvas.onpointercancel = onCanvasUp;
    canvas.style.touchAction = 'none';
    canvas._bound = true;
  }
}
// Convert pointer event → fixed-resolution canvas coordinates
/* ===== آیتم ۴۰: اندازه‌ی بوم یک بار در هر خط خوانده می‌شود، نه در هر نقطه =====
   getBoundingClientRect یک خواندنِ اجباریِ چیدمان است: مرورگر مجبور می‌شود هر تغییرِ معلقی را
   همان لحظه اعمال کند تا بتواند عددِ درست را بدهد. این تابع به ازای هر نمونه‌ی حرکتِ قلم صدا
   زده می‌شود و getCoalescedEvents در یک فریم ده‌ها نمونه می‌دهد - یعنی ده‌ها بارِ اجباری در
   یک فریم، درست همان‌جا که دست روی صفحه است و کوچک‌ترین تأخیر دیده می‌شود.
   بوم در میانه‌ی یک خط جابه‌جا نمی‌شود (setPointerCapture و preventDefault مانع اسکرول‌اند)،
   پس یک خواندن در آغازِ هر خط کافی است. برای اطمینان، تغییرِ اندازه و چرخشِ صفحه و اسکرول هم
   حافظه را باطل می‌کنند - باطل کردن فقط یک انتساب است و روی هیچ فریمی سنگینی نمی‌کند. */
let _cvRect = null;
function invalidateCanvasRect() { _cvRect = null; }
window.addEventListener('resize', invalidateCanvasRect);
window.addEventListener('orientationchange', invalidateCanvasRect);
window.addEventListener('scroll', invalidateCanvasRect, { passive: true, capture: true });
function getPos(e) {
  const r = _cvRect || (_cvRect = gameState.canvas.getBoundingClientRect());
  return {
    x: (e.clientX - r.left) * (CANVAS_W / r.width),
    y: (e.clientY - r.top) * (CANVAS_H / r.height)
  };
}
function onCanvasDown(e) {
  if (!gameState.isDrawer) return;
  e.preventDefault();
  invalidateCanvasRect();   // هر خط با یک خواندنِ تازه شروع می‌شود
  try {
    gameState.canvas.setPointerCapture(e.pointerId);
  } catch (_unused45) {}
  gameState.drawing = true;
  const p = getPos(e);
  gameState.lastX = p.x;
  gameState.lastY = p.y;
  drawDot(p.x, p.y, gameState.currentColor, gameState.currentSize, gameState.erasing);
  send('game-draw', {
    type: 'dot',
    x: p.x / CANVAS_W,
    y: p.y / CANVAS_H,
    color: gameState.currentColor,
    size: gameState.currentSize,
    erase: gameState.erasing
  });
}
function onCanvasMove(e) {
  if (!gameState.isDrawer || !gameState.drawing) return;
  e.preventDefault();
  // Coalesce high-frequency pointer events for smoother lines (no skipped segments on fast strokes)
  const events = e.getCoalescedEvents && e.getCoalescedEvents().length ? e.getCoalescedEvents() : [e];
  for (const ev of events) {
    const p = getPos(ev);
    if (Math.abs(p.x - gameState.lastX) < 0.4 && Math.abs(p.y - gameState.lastY) < 0.4) continue;
    drawLine(gameState.lastX, gameState.lastY, p.x, p.y, gameState.currentColor, gameState.currentSize, gameState.erasing);
    send('game-draw', {
      type: 'line',
      x1: gameState.lastX / CANVAS_W,
      y1: gameState.lastY / CANVAS_H,
      x2: p.x / CANVAS_W,
      y2: p.y / CANVAS_H,
      color: gameState.currentColor,
      size: gameState.currentSize,
      erase: gameState.erasing
    });
    gameState.lastX = p.x;
    gameState.lastY = p.y;
  }
}
function onCanvasUp(e) {
  // Final point ensures the last segment of a stroke isn't dropped for viewers
  if (gameState.drawing && gameState.isDrawer && e) {
    const p = getPos(e);
    if (Math.abs(p.x - gameState.lastX) > 0.4 || Math.abs(p.y - gameState.lastY) > 0.4) {
      drawLine(gameState.lastX, gameState.lastY, p.x, p.y, gameState.currentColor, gameState.currentSize, gameState.erasing);
      send('game-draw', {
        type: 'line',
        x1: gameState.lastX / CANVAS_W,
        y1: gameState.lastY / CANVAS_H,
        x2: p.x / CANVAS_W,
        y2: p.y / CANVAS_H,
        color: gameState.currentColor,
        size: gameState.currentSize,
        erase: gameState.erasing
      });
    }
  }
  gameState.drawing = false;
  if (e && e.pointerId !== undefined) {
    try {
      gameState.canvas.releasePointerCapture(e.pointerId);
    } catch (_unused46) {}
  }
}
function drawDot(x, y, c, s, e) {
  const ctx = gameState.ctx;
  if (e) {
    // Erase: clear pixels
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    ctx.arc(x, y, s / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  } else {
    ctx.beginPath();
    ctx.fillStyle = c;
    ctx.arc(x, y, s / 2, 0, Math.PI * 2);
    ctx.fill();
  }
}
function drawLine(x1, y1, x2, y2, c, s, e) {
  const ctx = gameState.ctx;
  if (e) {
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    ctx.lineWidth = s;
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();
  } else {
    ctx.beginPath();
    ctx.strokeStyle = c;
    ctx.lineWidth = s;
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
}
function drawRemote(d) {
  if (!gameState.canvas || !gameState.ctx) {
    // Ensure canvas is ready (guesser may receive draws before init)
    if ($('game-canvas')) initCanvas();
    if (!gameState.ctx) return;
  }
  if (d.type === 'dot') drawDot(d.x * CANVAS_W, d.y * CANVAS_H, d.color, d.size, d.erase);else if (d.type === 'line') drawLine(d.x1 * CANVAS_W, d.y1 * CANVAS_H, d.x2 * CANVAS_W, d.y2 * CANVAS_H, d.color, d.size, d.erase);
}
function clearCanvas() {
  if (!gameState.ctx) return;
  gameState.ctx.clearRect(0, 0, gameState.canvas.width, gameState.canvas.height);
}
// Map color hex → chalk shop item id (kept for backward compat / draw events)
const CHALK_COLOR_MAP = {
  '#ef4444': 'chalk_red',
  '#3b82f6': 'chalk_blue',
  '#22c55e': 'chalk_green',
  '#a855f7': 'chalk_purple',
  '#ec4899': 'chalk_pink',
  '#f97316': 'chalk_orange',
  '#eab308': 'chalk_yellow',
  '#06b6d4': 'chalk_cyan',
  '#ffffff': 'chalk_white',
  '#00e676': 'chalk_neon'
};

// True if the user currently has premium (active) or is staff → everything unlocked.
function hasAllUnlocked() {
  if (!currentUser) return false;
  if (currentUser.role && currentUser.role !== 'user') return true; // staff
  return !!currentUser.isPremium; // premium (server clears isPremium when expired)
}

// Unlock chalk colors the user purchased; white is always free; premium unlocks all.
function applyChalkInventory() {
  const owned = currentUser && currentUser.inventory ? currentUser.inventory : [];
  const allUnlocked = hasAllUnlocked();
  document.querySelectorAll('.color-btn').forEach(b => {
    const itemId = b.dataset.chalk || CHALK_COLOR_MAP[(b.dataset.color || '').toLowerCase()];
    // White / base is always available
    if (!itemId || itemId === 'chalk_white') {
      b.classList.remove('locked');
      return;
    }
    if (allUnlocked || owned.includes(itemId)) b.classList.remove('locked');else b.classList.add('locked');
  });
  // Eraser tool: free for premium/staff or anyone who owns any chalk pack; otherwise basic users still get it
  const eraseBtn = document.getElementById('erase-btn');
  if (eraseBtn) {
    // Eraser is a basic tool — keep available to everyone (was previously locked by mistake)
    eraseBtn.classList.remove('locked');
    eraseBtn.title = 'پاک‌کن';
  }
  // Apply the selected board background too (kept in sync with ownership/premium)
  applyBoardBackground();
}
window.applyChalkInventory = applyChalkInventory;



/* ===== بخش تنظیمات: انتخابِ تمِ سایت (تم‌های رنگیِ شادِ گلس‌مورفیسم). هرکدام فقط theme را
     به همان رنگ تغییر می‌دهد — تختهٔ نقاشی (تبِ 🖼 تخته در فروشگاه) کاملاً جدا و دست‌نخورده است. ===== */
const BG_PACK = [
  { n: 1, theme: 'theme_vio', name: 'بنفشِ شاد', bg: 'linear-gradient(160deg,#5b21b6,#7c3aed)', edge: '#a78bfa', accent: '#c4b5fd' },
  { n: 2, theme: 'theme_cyan', name: 'فیروزه‌ایِ روشن', bg: 'linear-gradient(160deg,#0891b2,#06b6d4)', edge: '#67e8f9', accent: '#a5f3fc' },
  { n: 3, theme: 'theme_amber', name: 'کهرباییِ گرم', bg: 'linear-gradient(160deg,#b45309,#f59e0b)', edge: '#fcd34d', accent: '#fde68a' },
  { n: 4, theme: 'theme_rose', name: 'رزِ ملایم', bg: 'linear-gradient(160deg,#be185d,#f472b6)', edge: '#f9a8d4', accent: '#fbcfe8' }
];
function bgPackOwned(i) {
  const owned = currentUser && currentUser.inventory ? currentUser.inventory : [];
  return hasAllUnlocked() || owned.includes(BG_PACK[i].theme);
}
function renderBgPackGrid() {
  const g = document.getElementById('bgpack-grid');
  if (!g) return;
  const th = currentUser && currentUser.theme;
  g.innerHTML = BG_PACK.map((p, i) => {
    const owned = bgPackOwned(i);
    const on = th === p.theme;
    return '<button type="button" class="bgpack-card' + (on ? ' on' : '') + (owned ? '' : ' locked') + '" onclick="selectBgPack(' + p.n + ')"' + (owned ? '' : ' title="از فروشگاه تهیه کنید"') + '>' +
      '<div class="bgpack-swatch" style="background:' + p.bg + '; border-color:' + p.edge + '"></div>' +
      '<span class="bgpack-name">' + escapeHtml(p.name) + '</span>' +
      (on ? '<span class="bgpack-badge">✓ انتخاب‌شده</span>' : (owned ? '' : '<span class="bgpack-lock">🔒</span>')) +
      '</button>';
  }).join('');
}
window.renderBgPackGrid = renderBgPackGrid;
window.selectBgPack = async function (n) {
  const i = BG_PACK.findIndex(p => p.n === n);
  if (i < 0) return;
  const p = BG_PACK[i];
  if (!bgPackOwned(i)) {
    toast('ابتدا این تم را از فروشگاه تهیه کنید', 'error');
    return;
  }
  try {
    const r = await fetch('/api/profile/appearance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ theme: p.theme })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'اعمال ناموفق بود', 'error');
    const inv = currentUser && currentUser.inventory;
    if (d.user && currentUser) {
      currentUser = d.user;
      currentUser.inventory = inv || [];
    }
    applyAppTheme();
    renderBgPackGrid();
    updateUserUI();
    toast('✅ تم اعمال شد');
  } catch (_e) { toast('خطای شبکه', 'error'); }
};


// === Board background themes (recolors the bg-black board per chosen theme) ===
const BOARD_THEMES = {
  bg_default: {
    tint: 'transparent',
    solid: '#1a3018'
  },
  bg_classic: {
    tint: 'rgba(22,163,74,0.18)',
    solid: '#10240f'
  },
  bg_modern: {
    tint: 'rgba(99,102,241,0.20)',
    solid: '#15172e'
  },
  bg_neon: {
    tint: 'rgba(6,182,212,0.22)',
    solid: '#06222b'
  },
  bg_fantasy: {
    tint: 'rgba(168,85,247,0.20)',
    solid: '#1e1030'
  }
};
// Which board is currently selected (cookie), falling back to default.
function getSelectedBoard() {
  /* دستهٔ هشتم: تخته حالا روی سرور (currentUser.board) ماندگار است تا با پاک‌شدنِ کوکی یا
     روی دستگاهِ دیگر گم نشود؛ کوکیِ bb_board فقط fallbackِ محلی برای پیش از لاگین است. */
  const srv = currentUser && currentUser.board;
  if (srv && BOARD_THEMES[srv]) return srv;
  const v = getCookie('bb_board');
  if (v && BOARD_THEMES[v]) return v;
  return 'bg_default';
}
// Apply the selected board theme to the canvas area. Premium/owners only; others reset.
function applyBoardBackground() {
  const area = document.querySelector('.canvas-area');
  if (!area) return;
  const owned = currentUser && currentUser.inventory ? currentUser.inventory : [];
  let board = getSelectedBoard();
  // If the selected board isn't owned (and not premium/staff), fall back to default.
  if (board !== 'bg_default' && !hasAllUnlocked() && !owned.includes(board)) board = 'bg_default';
  const t = BOARD_THEMES[board] || BOARD_THEMES.bg_default;
  area.style.setProperty('--board-tint', t.tint);
  area.style.setProperty('--board-solid', t.solid);
  area.style.removeProperty('--board-img');
  area.removeAttribute('data-boardimg');
  area.dataset.board = board;
}
window.applyBoardBackground = applyBoardBackground;
// Select a board theme (called from shop when tapping an owned background)
window.selectBoard = boardId => {
  if (!BOARD_THEMES[boardId]) return;
  const owned = currentUser && currentUser.inventory ? currentUser.inventory : [];
  if (boardId !== 'bg_default' && !hasAllUnlocked() && !owned.includes(boardId)) {
    toast('ابتدا این تخته را از فروشگاه تهیه کنید', 'error');
    return;
  }
  // کوکی برای پاسخِ فوریِ UI می‌ماند، ولی منبعِ حقیقت سرور است.
  setCookie('bb_board', boardId, 365);
  if (currentUser) currentUser.board = (boardId === 'bg_default' ? '' : boardId);
  applyBoardBackground();
  toast('✅ تخته انتخاب شد');
  /* روی سرور ذخیره کن تا روی هر دستگاه بماند. bg_default آیتمِ فروشگاهی نیست، پس مقدارِ
     خالی می‌فرستیم که یعنی «برداشتن تخته» (سرور با APPEARANCE_COL.board می‌نویسد). همان
     الگوی fetchِ equipAppearance؛ اینونتوری را که publicUser ندارد نگه می‌داریم. */
  if (authToken) {
    fetch('/api/profile/appearance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ board: boardId === 'bg_default' ? '' : boardId })
    }).then(r => r.json()).then(d => {
      if (d && d.success && d.user && currentUser) {
        const inv = currentUser.inventory;
        currentUser = d.user;
        currentUser.inventory = inv || [];
      }
    }).catch(() => {});
  }
  // Re-render shop so the "selected" highlight updates
  const activeTab = document.querySelector('.shop-tab.active');
  if (activeTab) renderShop(activeTab.dataset.shopTab);
};
document.querySelectorAll('.color-btn').forEach(b => {
  b.onclick = () => {
    // Locked chalk (not purchased) → prompt to buy
    if (b.classList.contains('locked')) {
      toast('این گچ قفل است — از فروشگاه خریداری کنید', 'error');
      return;
    }
    document.querySelectorAll('.color-btn').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    gameState.currentColor = b.dataset.color;
    gameState.erasing = false;
    $('erase-btn').classList.remove('active');
  };
});
document.querySelectorAll('.tool-btn[data-size]').forEach(b => {
  b.onclick = () => {
    document.querySelectorAll('.tool-btn[data-size]').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    gameState.currentSize = parseInt(b.dataset.size);
  };
});
$('erase-btn').onclick = () => {
  gameState.erasing = !gameState.erasing;
  $('erase-btn').classList.toggle('active');
};
$('clear-btn').onclick = async () => {
  if (!gameState.isDrawer) return;
  const ok = await customConfirm({
    title: 'پاکسازی تخته',
    message: 'تمام نقاشی پاک شود؟',
    icon: 'trash',
    iconClass: 'red',
    confirmText: 'پاک کن',
    confirmClass: 'red'
  });
  if (ok) {
    clearCanvas();
    send('game-clear');
  }
};

// PHASE 1: Ready dialog with 10s countdown
function onGameReady(data) {
  var _$24;
  gameState.inGame = true;
  gameState.inQueue = false;
  gameState.players = data.players || [];
  gameState.mode = data.mode || 'scoring';
  gameState.isDrawer = data.drawer === currentUser.username;
  gameState.word = data.word;
  gameState.drawerName = data.drawer;
  $('game-waiting-overlay').style.display = 'none';
  $('game-time').innerText = data.readyTime || 10;
  // Hide all in-game buttons until ready completes
  const hide = id => {
    const e = $(id);
    if (e) e.style.display = 'none';
  };
  hide('btn-buy-time');
  hide('btn-buy-hint');
  hide('btn-change-topic');
  hide('btn-guess-unlock');
  // Always show exit button
  const exitBtn = $('btn-exit-game');
  if (exitBtn) exitBtn.style.display = 'flex';
  (_$24 = $('drawing-tools')) === null || _$24 === void 0 || _$24.classList.remove('visible');
  // Word in word-bar
  const wb = $('gwb-word');
  if (wb) wb.innerText = gameState.isDrawer ? data.word || '?' : '?';
  // Hide word options + blanks during ready countdown
  const wow = $('word-options-wrap');
  if (wow) wow.style.display = 'none';
  const wbw = $('word-blanks-wrap');
  if (wbw) wbw.style.display = 'none';
  const rdb = $('btn-report-draw');
  if (rdb) rdb.style.display = 'none';
  updateGamePlayersGrid(gameState.players);
  clearCanvas();
  // Show ready overlay with 10s countdown
  const ov = $('ready-overlay');
  const rw = $('ready-word');
  const rs = $('ready-subtitle');
  const rc = $('ready-countdown');
  if (rs) rs.innerText = gameState.isDrawer ? 'باید این موضوع رو بکشی :' : 'منتظر بمان...';
  if (rw) rw.innerText = gameState.isDrawer ? data.word || '?' : '؟';
  let count = data.readyTime || 10;
  if (rc) rc.innerText = count;
  ov === null || ov === void 0 || ov.classList.add('active');
  if (gameState._readyTimer) clearInterval(gameState._readyTimer);
  gameState._readyTimer = setInterval(() => {
    count--;
    if (rc) rc.innerText = count;
    if (count <= 0) {
      clearInterval(gameState._readyTimer);
      gameState._readyTimer = null;
    }
  }, 1000);
}

// PHASE 2: Actual game start
// Reconnect to an active game after page refresh / reconnect
function onGameRejoin(data) {
  var _$25;
  const wasAlreadyInGame = gameState.inGame && gameState.sessionId === data.sessionId;
  gameState.inGame = true;
  gameState.inQueue = false;
  gameState.sessionId = data.sessionId;
  gameState.players = data.players || [];
  gameState.mode = data.mode || 'scoring';
  gameState.isDrawer = !!data.isDrawer;
  gameState.word = data.word;
  gameState.drawerName = data.drawer;
  gameState.timeLeft = data.timeLeft;
  // Show game screen (only navigate if not already showing it)
  if (!$('game-screen').classList.contains('active')) {
    goto('playboard');
    showGameScreen();
  }
  (_$25 = $('ready-overlay')) === null || _$25 === void 0 || _$25.classList.remove('active');
  const ov = $('game-waiting-overlay');
  if (ov) ov.style.display = 'none';
  $('game-time').innerText = data.timeLeft;
  updateGamePlayersGrid(gameState.players);
  // Restore controls based on role
  if (gameState.isDrawer) {
    var _$26;
    (_$26 = $('drawing-tools')) === null || _$26 === void 0 || _$26.classList.add('visible');
    $('btn-buy-hint').style.display = 'none';
    $('btn-buy-time').style.display = 'none';  /* آیتم ۱ (دستهٔ نوزدهم): تایم اضافه حذف شد؛ دکمه هرگز نشان داده نمی‌شود */
    $('btn-change-topic').style.display = 'flex';
    const rd = $('btn-report-draw');
    if (rd) rd.style.display = 'none';
    const wb = $('gwb-word');
    if (wb) wb.innerText = data.word || '?';
    applyChalkInventory();
    $('word-options-wrap').style.display = 'none';
  } else {
    var _$27;
    (_$27 = $('drawing-tools')) === null || _$27 === void 0 || _$27.classList.remove('visible');
    $('btn-buy-hint').style.display = 'flex';
    $('btn-buy-time').style.display = 'none';  /* آیتم ۱ (دستهٔ نوزدهم): تایم اضافه حذف شد؛ دکمه هرگز نشان داده نمی‌شود */
    $('btn-change-topic').style.display = 'none';
    const rd = $('btn-report-draw');
    if (rd) rd.style.display = 'flex';
    const wb = $('gwb-word');
    if (wb) wb.innerText = '?';
    if (data.options && data.options.length) {
      renderWordOptions(data.options);
      $('word-options-wrap').style.display = 'block';
    }
  }
  // Only toast once (not on every silent reconnect)
  if (!wasAlreadyInGame) toast('به بازی برگشتید');
}
function onGameStart(data) {
  var _$28;
  gameState.inGame = true;
  gameState.inQueue = false;
  gameState.players = data.players;
  gameState.mode = data.mode || 'scoring';
  gameState.isDrawer = data.drawer === currentUser.username;
  gameState.word = data.word;
  gameState.drawerName = data.drawer;
  gameState.timeLeft = data.timeLeft;
  // Hide ready overlay
  (_$28 = $('ready-overlay')) === null || _$28 === void 0 || _$28.classList.remove('active');
  if (gameState._readyTimer) {
    clearInterval(gameState._readyTimer);
    gameState._readyTimer = null;
  }
  $('game-waiting-overlay').style.display = 'none';
  $('game-time').innerText = data.timeLeft;
  updateGamePlayersGrid(data.players);
  clearCanvas();
  // A longer pulse for the drawer, because their turn demands action rather than attention.
  buzz(gameState.isDrawer ? 70 : 25);
  if (gameState.isDrawer) {
    var _$29;
    (_$29 = $('drawing-tools')) === null || _$29 === void 0 || _$29.classList.add('visible');
    $('btn-buy-hint').style.display = 'none';
    $('btn-buy-time').style.display = 'none';  /* آیتم ۱ (دستهٔ نوزدهم): تایم اضافه حذف شد؛ دکمه هرگز نشان داده نمی‌شود */
    $('btn-change-topic').style.display = 'flex'; // drawer can change topic
    $('btn-guess-unlock').style.display = 'none';
    const rd = $('btn-report-draw');
    if (rd) rd.style.display = 'none';
    // Drawer sees word in word-bar + word-blanks
    const wb = $('gwb-word');
    if (wb) wb.innerText = data.word || '?';
    applyWordBlanks(data.word, data.wordLength, true);
    $('word-options-wrap').style.display = 'none';
    applyChalkInventory(); // بازیابی گچ‌های خریداری شده
  } else {
    var _$30;
    (_$30 = $('drawing-tools')) === null || _$30 === void 0 || _$30.classList.remove('visible');
    $('btn-buy-hint').style.display = 'flex';
    $('btn-buy-time').style.display = 'none';  /* آیتم ۱ (دستهٔ نوزدهم): تایم اضافه حذف شد؛ دکمه هرگز نشان داده نمی‌شود */
    $('btn-change-topic').style.display = 'none';
    $('btn-guess-unlock').style.display = 'none';
    const rd = $('btn-report-draw');
    if (rd) rd.style.display = 'flex';
    const wb = $('gwb-word');
    if (wb) wb.innerText = '?';
    // Show 9 word options + dashed blanks
    if (data.options && data.options.length) {
      renderWordOptions(data.options);
      $('word-options-wrap').style.display = 'block';
      $('word-blanks-wrap').style.display = 'none';
    } else {
      $('word-options-wrap').style.display = 'none';
      applyWordBlanks(data.word, data.wordLength, false);
    }
    toast(`${data.drawer} نقاش است`);
  }
}
function onNewRound(data) {
  gameState.isDrawer = data.drawer === currentUser.username;
  gameState.word = data.word;
  gameState.drawerName = data.drawer;
  gameState.timeLeft = data.timeLeft;
  $('game-time').innerText = data.timeLeft;
  clearCanvas();
  updateGamePlayersGrid(gameState.players);
  if (gameState.isDrawer) {
    var _$31;
    (_$31 = $('drawing-tools')) === null || _$31 === void 0 || _$31.classList.add('visible');
    $('btn-buy-hint').style.display = 'none';
    $('btn-buy-time').style.display = 'none';  /* آیتم ۱ (دستهٔ نوزدهم): تایم اضافه حذف شد؛ دکمه هرگز نشان داده نمی‌شود */
    $('btn-change-topic').style.display = 'flex';
    $('btn-guess-unlock').style.display = 'none';
    const rd = $('btn-report-draw');
    if (rd) rd.style.display = 'none';
    const wb = $('gwb-word');
    if (wb) wb.innerText = data.word || '?';
    applyWordBlanks(data.word, data.wordLength, true);
    $('word-options-wrap').style.display = 'none';
  } else {
    var _$32;
    (_$32 = $('drawing-tools')) === null || _$32 === void 0 || _$32.classList.remove('visible');
    $('btn-buy-hint').style.display = 'flex';
    $('btn-buy-time').style.display = 'none';  /* آیتم ۱ (دستهٔ نوزدهم): تایم اضافه حذف شد؛ دکمه هرگز نشان داده نمی‌شود */
    $('btn-change-topic').style.display = 'none';
    $('btn-guess-unlock').style.display = 'none';
    const rd = $('btn-report-draw');
    if (rd) rd.style.display = 'flex';
    const wb = $('gwb-word');
    if (wb) wb.innerText = '?';
    if (data.options && data.options.length) {
      renderWordOptions(data.options);
      $('word-options-wrap').style.display = 'block';
      $('word-blanks-wrap').style.display = 'none';
    }
    toast(`دور ${data.round} — ${data.drawer} نقاش است`);
  }
}

// Render word blanks (dashed boxes)
// For DRAWER: blanks are HIDDEN (the word is shown in the top word-bar instead)
// For GUESSERS: show dashed empty boxes
function applyWordBlanks(word, wordLength, isDrawer) {
  const wbw = $('word-blanks-wrap');
  if (!wbw) return;
  if (isDrawer) {
    // Drawer doesn't need duplicate word display at bottom
    wbw.style.display = 'none';
    return;
  }
  const len = wordLength || (word ? word.length : 5);
  renderGuessBlanks(len, null);
  wbw.style.display = 'flex';
}

// Render 9 word options for guessers (full words, escaped)
function renderWordOptions(options) {
  const grid = $('word-options-grid');
  if (!grid) return;
  // Store options globally so we can reference by index (handles spaces/special chars)
  window._gameWordOptions = options;
  grid.innerHTML = options.map((w, idx) => `<button class="word-option-btn" data-idx="${idx}" data-word="${encodeURIComponent(w)}" onclick="selectWordOption(this, ${idx})">${escapeHtml(w)}</button>`).join('');
}
window.selectWordOption = (btn, idx) => {
  const word = (window._gameWordOptions || [])[idx];
  if (!word) return;
  send('game-guess', {
    text: word
  });
  // Disable all options immediately
  document.querySelectorAll('.word-option-btn').forEach(b => b.classList.add('disabled'));
  btn.dataset.selected = '1';
};

// Update players grid (2x2 for ≤4, circular for >4)
function flashPlayerFrame(username, result) {
  const cards = document.querySelectorAll('.gpg-card');
  cards.forEach(card => {
    const nameEl = card.querySelector('.gpg-name');
    if (nameEl && nameEl.textContent.trim() === username) {
      card.classList.remove('frame-correct', 'frame-wrong');
      card.classList.add(result === 'correct' ? 'frame-correct' : 'frame-wrong');
      setTimeout(() => card.classList.remove('frame-correct', 'frame-wrong'), 2000);
    }
  });
}
function updateGamePlayersGrid(players) {
  var _currentUser8;
  gameState.players = players;
  const grid = $('game-players-grid');
  if (!grid) return;
  const me = (_currentUser8 = currentUser) === null || _currentUser8 === void 0 ? void 0 : _currentUser8.username;
  const drawerName = gameState.drawerName;
  if (players.length <= 4) {
    grid.classList.remove('circular');
    grid.onclick = null;
    grid.innerHTML = players.map(p => {
      const avatarHtml = p.avatar && p.avatar !== '/cdn/default-avatar.png' ? `<img src="${escapeHtml(p.avatar)}">` : `<span>${getInitial(p.username)}</span>`;
      const isDrawer = p.username === drawerName;
      const isMe = p.username === me;
      return `<div class="gpg-card ${isDrawer ? 'drawer' : ''} ${isMe ? 'you' : ''}" onclick="showUserProfile('${escapeHtml(p.username)}')">
        <div class="gpg-info">
          <div class="gpg-name">${escapeHtml(p.username)}</div>
          <div class="gpg-meta">
            <svg class="gpg-meta-icon" viewBox="0 0 24 24" fill="#fbbf24"><path d="M12 2l3 7h7l-5.5 4.5 2 7L12 16l-6.5 4.5 2-7L2 9h7z"/></svg>
            ${p.score || 0}
            <span class="gpg-role-label">${isDrawer ? '✏ نقاش' : '👁 تماشاچی'}</span>
          </div>
        </div>
        <div class="gpg-avatar">${avatarHtml}</div>
      </div>`;
    }).join('');
  } else {
    // Circular overlap stack
    grid.classList.add('circular');
    grid.onclick = () => showAllPlayersDialog(players);
    grid.innerHTML = players.slice(0, 6).map(p => {
      const avatarHtml = p.avatar && p.avatar !== '/cdn/default-avatar.png' ? `<img src="${escapeHtml(p.avatar)}">` : `<span>${getInitial(p.username)}</span>`;
      return `<div class="gpg-card"><div class="gpg-avatar">${avatarHtml}</div></div>`;
    }).join('');
  }
}

// Show all players in a popup when circular stack is clicked
window.showAllPlayersDialog = players => {
  const html = `
    <div class="dialog-overlay center active" id="all-players-popup" onclick="if(event.target===this)this.remove()">
      <div class="dialog-sheet" style="max-width:360px;">
        <button class="dialog-close-btn" onclick="document.getElementById('all-players-popup').remove()">
          <svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-x"/></svg>
        </button>
        <div class="dialog-header">
          <div class="dialog-header-icon"><svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-user"/></svg></div>
          <div class="dialog-header-title">بازیکنان</div>
          <div class="dialog-header-sub">${players.length} نفر در بازی</div>
        </div>
        <div class="game-players-popup-list">
          ${players.map((p, i) => {
    const av = p.avatar && p.avatar !== '/cdn/default-avatar.png' ? `<img src="${escapeHtml(p.avatar)}">` : `<span>${getInitial(p.username)}</span>`;
    return `<div class="gpp-row" onclick="document.getElementById('all-players-popup').remove(); showUserProfile('${escapeHtml(p.username)}')">
              <div class="gpp-rank">${i + 1}</div>
              <div class="gpp-avatar">${av}</div>
              <div class="gpp-name">${escapeHtml(p.username)}</div>
              <div class="gpp-score">${p.score || 0} <svg viewBox="0 0 24 24" width="10" height="10" fill="#fbbf24"><path d="M12 2l3 7h7l-5.5 4.5 2 7L12 16l-6.5 4.5 2-7L2 9h7z"/></svg></div>
            </div>`;
  }).join('')}
        </div>
      </div>
    </div>`;
  const wrap = document.createElement('div');
  wrap.innerHTML = html;
  document.body.appendChild(wrap.firstElementChild);
};

// Change topic (drawer pays 1 gem) — آیتم‌های بازی با بلک جم شدند (خواستهٔ کاربر)
window.changeTopic = async () => {
  var _currentUser9;
  if (!gameState.isDrawer) return;
  if ((((_currentUser9 = currentUser) === null || _currentUser9 === void 0 ? void 0 : _currentUser9.gems) || 0) < 3) return toast('جم کافی نیست (۳ جم)', 'error');
  const ok = await customConfirm({
    title: 'تغییر موضوع',
    message: 'با پرداخت ۳ بلک جم موضوع جدید بگیر',
    icon: 'paint',
    iconClass: 'blue',
    confirmText: 'تغییر',
    confirmClass: 'green'
  });
  if (!ok) return;
  send('game-change-topic', {});
};

// Unlock guessing after wrong guess (1 gem) — با بلک جم (خواستهٔ کاربر)
window.unlockGuessing = async () => {
  var _currentUser0;
  if (yaldaDuelRestricted()) return toast('حدس دوباره در دوئل تورنمنت یلدا غیرفعال است', 'error');
  if ((((_currentUser0 = currentUser) === null || _currentUser0 === void 0 ? void 0 : _currentUser0.gems) || 0) < 3) return toast('جم کافی نیست (۳ جم)', 'error');
  send('game-guess-unlock', {});
};

// Report the current drawing (e.g. drawer wrote text instead of drawing)
window.reportDrawing = async () => {
  if (gameState.isDrawer) return; // drawer can't report self
  const ok = await customConfirm({
    title: 'گزارش نقاشی',
    message: `آیا «${gameState.drawerName || 'نقاش'}» تخلف کرده؟ (مثلاً متن نوشته یا نقاشی نامناسب). فیلم نقاشی برای بررسی به پشتیبانی ارسال می‌شود. گزارش الکی جریمه دارد.`,
    icon: 'flag',
    iconClass: 'red',
    confirmText: 'ارسال گزارش',
    confirmClass: 'red'
  });
  if (!ok) return;
  send('game-report', {});
  toast('گزارش ارسال شد — با تشکر');
  const rd = $('btn-report-draw');
  if (rd) rd.style.display = 'none';
};

// Render the 3-box header based on game mode
function updateGameHeader3Box() {
  var _currentUser1, _currentUser11;
  /* سه جعبه‌ی سرِ بازی در نسخه‌ای از index است که سرور می‌فرستد و در این پوشه نیست؛ اگر روزی
     نبود، ده دسترسیِ بی‌محافظِ پایین کل به‌روزرسانیِ وضعیت بازی را با خطا می‌خواباند - وسط بازی.
     همان شیوه‌ی خودِ فایل (toggleQueueSpinner دقیقاً پایین‌تر): نبودِ عنصر یعنی کاری نیست، نه استثنا. */
  if (!$('ghb-player1') || !$('ghb-player2') || !$('ghb-timer-wrap') || !$('ghb-vs')) return;
  const players = gameState.players || [];
  const mode = gameState.mode || 'scoring';
  const me = (_currentUser1 = currentUser) === null || _currentUser1 === void 0 ? void 0 : _currentUser1.username;
  const others = players.filter(p => p.username !== me);
  const renderAvatar = p => {
    const av = p.avatar && p.avatar !== '/cdn/default-avatar.png' ? `<img src="${escapeHtml(p.avatar)}">` : `<span>${getInitial(p.username)}</span>`;
    return `<div class="ghb-player-avatar">${av}</div>`;
  };

  // Competitive mode: 2 players → show me on left, opponent on right, VS in center
  if (mode === 'competitive' && others.length >= 1) {
    var _currentUser10;
    const myData = players.find(p => p.username === me) || {
      username: me,
      avatar: (_currentUser10 = currentUser) === null || _currentUser10 === void 0 ? void 0 : _currentUser10.avatar,
      score: 0
    };
    const opp = others[0];
    $('ghb-player1').classList.remove('stack');
    $('ghb-player1').innerHTML = `
      <div class="ghb-player-info">
        <div class="ghb-player-name">${escapeHtml(myData.username)}</div>
        <div class="ghb-player-score">${myData.score || 0}</div>
      </div>
      ${renderAvatar(myData)}`;
    $('ghb-player1').dataset.user = myData.username;
    $('ghb-player2').classList.remove('stack');
    $('ghb-player2').innerHTML = `
      <div class="ghb-player-info">
        <div class="ghb-player-name">${escapeHtml(opp.username)}</div>
        <div class="ghb-player-score">${opp.score || 0}</div>
      </div>
      ${renderAvatar(opp)}`;
    $('ghb-player2').dataset.user = opp.username;
    // Show VS, hide timer
    $('ghb-timer-wrap').style.display = 'none';
    $('ghb-vs').style.display = 'flex';
    return;
  }

  // Other modes: timer in center, players in left/right boxes
  $('ghb-timer-wrap').style.display = 'flex';
  $('ghb-vs').style.display = 'none';

  // Left box: stacked circular avatars (overlapping) of all OTHER players → click opens popup
  $('ghb-player1').classList.add('stack');
  const stackAvatars = others.slice(0, 4); // Show up to 4, "+N" if more
  const extraCount = Math.max(0, others.length - 4);
  $('ghb-player1').innerHTML = `
    <div class="ghb-player-info">
      <div class="ghb-player-name">${others.length} رقیب</div>
      <div class="ghb-player-score" style="font-size:10px; color:rgba(255,255,255,0.7); font-family:var(--font-body); font-weight:500;">برای جزئیات کلیک کنید</div>
    </div>
    <div class="ghb-avatar-stack">
      ${stackAvatars.map(p => renderAvatar(p)).join('')}
      ${extraCount > 0 ? `<div class="ghb-player-avatar ghb-extra-count">+${extraCount}</div>` : ''}
    </div>`;
  // Right box: my own info (score + avatar)
  const myData = players.find(p => p.username === me) || {
    username: me,
    avatar: (_currentUser11 = currentUser) === null || _currentUser11 === void 0 ? void 0 : _currentUser11.avatar,
    score: 0
  };
  $('ghb-player2').classList.remove('stack');
  $('ghb-player2').innerHTML = `
    <div class="ghb-player-info">
      <div class="ghb-player-name">${escapeHtml(myData.username)}</div>
      <div class="ghb-player-score">${myData.score || 0}</div>
    </div>
    ${renderAvatar(myData)}`;
  $('ghb-player2').dataset.user = myData.username;
}

// Toggle the queue spinner (for non-competitive: shows the list of all current players)
window.toggleQueueSpinner = () => {
  const sp = $('queue-spinner');
  if (!sp) return;
  if (sp.classList.contains('open')) {
    sp.classList.remove('open');
    return;
  }
  // Build content
  const players = gameState.players || [];
  sp.innerHTML = players.map(p => {
    const av = p.avatar && p.avatar !== '/cdn/default-avatar.png' ? `<img src="${escapeHtml(p.avatar)}">` : `<span>${getInitial(p.username)}</span>`;
    return `<div class="queue-spinner-item" onclick="showUserProfile('${escapeHtml(p.username)}'); document.getElementById('queue-spinner').classList.remove('open');">
      <div class="qsi-avatar">${av}</div>
      <div class="qsi-info">
        <div class="qsi-name">${escapeHtml(p.username)}</div>
        <div class="qsi-meta">${p.score || 0} امتیاز</div>
      </div>
    </div>`;
  }).join('');
  sp.classList.add('open');
  // Click outside to close
  setTimeout(() => {
    const off = e => {
      if (!sp.contains(e.target)) {
        sp.classList.remove('open');
        document.removeEventListener('click', off);
      }
    };
    document.addEventListener('click', off);
  }, 0);
};

// Render guess blanks (top row: half words, bottom row: rest) - matches screenshot
function renderGuessBlanks(length, word) {
  if (!length) length = word ? word.length : 5;
  const half = Math.ceil(length / 2);
  const row1 = $('guess-blanks-1');
  const row2 = $('guess-blanks-2');
  if (!row1 || !row2) return;
  row1.innerHTML = '';
  row2.innerHTML = '';
  const chars = word ? Array.from(word) : [];
  for (let i = 0; i < half; i++) row1.appendChild(makeBlankCell(i, chars[i]));
  for (let i = half; i < length; i++) row2.appendChild(makeBlankCell(i, chars[i]));
}
function makeBlankCell(i, ch) {
  const d = document.createElement('div');
  d.className = 'guess-blank';
  if (ch) {
    d.classList.add('filled', 'dashed');
    d.innerText = ch;
  }
  d.dataset.idx = i;
  return d;
}

// Buy hint (reveals half of word letters) - costs 1 gem — با بلک جم (خواستهٔ کاربر)
window.buyHalfHint = () => {
  var _currentUser12;
  if (gameState.isDrawer) return; // drawer can't
  if (yaldaDuelRestricted()) return toast('حذف گزینه در دوئل تورنمنت یلدا غیرفعال است', 'error');
  if ((((_currentUser12 = currentUser) === null || _currentUser12 === void 0 ? void 0 : _currentUser12.gems) || 0) < 3) return toast('جم کافی نیست (۳ جم)', 'error');
  send('game-buy-hint', {});
};
// Legacy alias
window.useGuessHint = window.buyHalfHint;

// Open the new game chat dialog (premium gets custom-text input)
window.openGameChatDialog = () => {
  const dlg = $('game-chat-dialog');
  if (!dlg) return;
  // Show/hide premium custom-text area
  const isPremium = currentUser && (currentUser.isPremium || currentUser.role && currentUser.role !== 'user');
  const pa = $('gc-premium-area');
  if (pa) pa.style.display = isPremium ? 'block' : 'none';
  const ci = $('gc-custom-input');
  if (ci) ci.value = '';
  const esc = s => escapeHtml(s).replace(/'/g, "\\'");
  const presetBtn = txt => `<button class="gc-preset" onclick="sendGameQuick('text','${esc(txt)}'); closeGameChatDialog()">${escapeHtml(txt)}</button>`;

  // --- Free messages (always available) ---
  const freeWrap = $('gc-free-presets');
  if (freeWrap) freeWrap.innerHTML = GAME_MSG_FREE.map(presetBtn).join('');

  // --- Owned packs ---
  const owned = currentUser && currentUser.inventory ? currentUser.inventory : [];
  const isStaff = currentUser && currentUser.role && currentUser.role !== 'user';
  const packWrap = $('gc-pack-presets');
  const packTitle = $('gc-pack-title');
  let ownedHtml = '';
  let ownedAny = false;
  for (const [pid, pk] of Object.entries(GAME_MSG_PACKS)) {
    if (owned.includes(pid) || isStaff) {
      ownedAny = true;
      ownedHtml += `<div class="gc-pack-label">${escapeHtml(pk.title)}</div>`;
      ownedHtml += pk.messages.map(presetBtn).join('');
    }
  }
  if (packWrap) packWrap.innerHTML = ownedHtml;
  if (packTitle) packTitle.style.display = ownedAny ? 'block' : 'none';

  // --- Shop CTA when some packs are not owned ---
  const allOwned = Object.keys(GAME_MSG_PACKS).every(pid => owned.includes(pid)) || isStaff;
  const cta = $('gc-shop-cta');
  if (cta) cta.style.display = allOwned ? 'none' : 'block';
  dlg.classList.add('active');
};
window.closeGameChatDialog = () => {
  var _$33;
  (_$33 = $('game-chat-dialog')) === null || _$33 === void 0 || _$33.classList.remove('active');
};
window.sendGameCustomMsg = () => {
  const ci = $('gc-custom-input');
  if (!ci) return;
  const v = ci.value.trim();
  if (!v) return;
  // Client-side hint: drawer must not type the topic (server also enforces this).
  if (gameState.isDrawer && gameState.word) {
    const norm = s => String(s || '').replace(/[\u064A\u0649]/g, '\u06CC').replace(/\u0643/g, '\u06A9').replace(/[\u200B-\u200F\uFEFF]/g, '').replace(/[^0-9A-Za-z\xAA\xB2\xB3\xB5\xB9\xBA\xBC-\xBE\xC0-\xD6\xD8-\xF6\xF8-\u02C1\u02C6-\u02D1\u02E0-\u02E4\u02EC\u02EE\u0370-\u0374\u0376\u0377\u037A-\u037D\u037F\u0386\u0388-\u038A\u038C\u038E-\u03A1\u03A3-\u03F5\u03F7-\u0481\u048A-\u052F\u0531-\u0556\u0559\u0560-\u0588\u05D0-\u05EA\u05EF-\u05F2\u0620-\u064A\u0660-\u0669\u066E\u066F\u0671-\u06D3\u06D5\u06E5\u06E6\u06EE-\u06FC\u06FF\u0710\u0712-\u072F\u074D-\u07A5\u07B1\u07C0-\u07EA\u07F4\u07F5\u07FA\u0800-\u0815\u081A\u0824\u0828\u0840-\u0858\u0860-\u086A\u0870-\u0887\u0889-\u088F\u08A0-\u08C9\u0904-\u0939\u093D\u0950\u0958-\u0961\u0966-\u096F\u0971-\u0980\u0985-\u098C\u098F\u0990\u0993-\u09A8\u09AA-\u09B0\u09B2\u09B6-\u09B9\u09BD\u09CE\u09DC\u09DD\u09DF-\u09E1\u09E6-\u09F1\u09F4-\u09F9\u09FC\u0A05-\u0A0A\u0A0F\u0A10\u0A13-\u0A28\u0A2A-\u0A30\u0A32\u0A33\u0A35\u0A36\u0A38\u0A39\u0A59-\u0A5C\u0A5E\u0A66-\u0A6F\u0A72-\u0A74\u0A85-\u0A8D\u0A8F-\u0A91\u0A93-\u0AA8\u0AAA-\u0AB0\u0AB2\u0AB3\u0AB5-\u0AB9\u0ABD\u0AD0\u0AE0\u0AE1\u0AE6-\u0AEF\u0AF9\u0B05-\u0B0C\u0B0F\u0B10\u0B13-\u0B28\u0B2A-\u0B30\u0B32\u0B33\u0B35-\u0B39\u0B3D\u0B5C\u0B5D\u0B5F-\u0B61\u0B66-\u0B6F\u0B71-\u0B77\u0B83\u0B85-\u0B8A\u0B8E-\u0B90\u0B92-\u0B95\u0B99\u0B9A\u0B9C\u0B9E\u0B9F\u0BA3\u0BA4\u0BA8-\u0BAA\u0BAE-\u0BB9\u0BD0\u0BE6-\u0BF2\u0C05-\u0C0C\u0C0E-\u0C10\u0C12-\u0C28\u0C2A-\u0C39\u0C3D\u0C58-\u0C5A\u0C5C\u0C5D\u0C60\u0C61\u0C66-\u0C6F\u0C78-\u0C7E\u0C80\u0C85-\u0C8C\u0C8E-\u0C90\u0C92-\u0CA8\u0CAA-\u0CB3\u0CB5-\u0CB9\u0CBD\u0CDC-\u0CDE\u0CE0\u0CE1\u0CE6-\u0CEF\u0CF1\u0CF2\u0D04-\u0D0C\u0D0E-\u0D10\u0D12-\u0D3A\u0D3D\u0D4E\u0D54-\u0D56\u0D58-\u0D61\u0D66-\u0D78\u0D7A-\u0D7F\u0D85-\u0D96\u0D9A-\u0DB1\u0DB3-\u0DBB\u0DBD\u0DC0-\u0DC6\u0DE6-\u0DEF\u0E01-\u0E30\u0E32\u0E33\u0E40-\u0E46\u0E50-\u0E59\u0E81\u0E82\u0E84\u0E86-\u0E8A\u0E8C-\u0EA3\u0EA5\u0EA7-\u0EB0\u0EB2\u0EB3\u0EBD\u0EC0-\u0EC4\u0EC6\u0ED0-\u0ED9\u0EDC-\u0EDF\u0F00\u0F20-\u0F33\u0F40-\u0F47\u0F49-\u0F6C\u0F88-\u0F8C\u1000-\u102A\u103F-\u1049\u1050-\u1055\u105A-\u105D\u1061\u1065\u1066\u106E-\u1070\u1075-\u1081\u108E\u1090-\u1099\u10A0-\u10C5\u10C7\u10CD\u10D0-\u10FA\u10FC-\u1248\u124A-\u124D\u1250-\u1256\u1258\u125A-\u125D\u1260-\u1288\u128A-\u128D\u1290-\u12B0\u12B2-\u12B5\u12B8-\u12BE\u12C0\u12C2-\u12C5\u12C8-\u12D6\u12D8-\u1310\u1312-\u1315\u1318-\u135A\u1369-\u137C\u1380-\u138F\u13A0-\u13F5\u13F8-\u13FD\u1401-\u166C\u166F-\u167F\u1681-\u169A\u16A0-\u16EA\u16EE-\u16F8\u1700-\u1711\u171F-\u1731\u1740-\u1751\u1760-\u176C\u176E-\u1770\u1780-\u17B3\u17D7\u17DC\u17E0-\u17E9\u17F0-\u17F9\u1810-\u1819\u1820-\u1878\u1880-\u1884\u1887-\u18A8\u18AA\u18B0-\u18F5\u1900-\u191E\u1946-\u196D\u1970-\u1974\u1980-\u19AB\u19B0-\u19C9\u19D0-\u19DA\u1A00-\u1A16\u1A20-\u1A54\u1A80-\u1A89\u1A90-\u1A99\u1AA7\u1B05-\u1B33\u1B45-\u1B4C\u1B50-\u1B59\u1B83-\u1BA0\u1BAE-\u1BE5\u1C00-\u1C23\u1C40-\u1C49\u1C4D-\u1C7D\u1C80-\u1C8A\u1C90-\u1CBA\u1CBD-\u1CBF\u1CE9-\u1CEC\u1CEE-\u1CF3\u1CF5\u1CF6\u1CFA\u1D00-\u1DBF\u1E00-\u1F15\u1F18-\u1F1D\u1F20-\u1F45\u1F48-\u1F4D\u1F50-\u1F57\u1F59\u1F5B\u1F5D\u1F5F-\u1F7D\u1F80-\u1FB4\u1FB6-\u1FBC\u1FBE\u1FC2-\u1FC4\u1FC6-\u1FCC\u1FD0-\u1FD3\u1FD6-\u1FDB\u1FE0-\u1FEC\u1FF2-\u1FF4\u1FF6-\u1FFC\u2070\u2071\u2074-\u2079\u207F-\u2089\u2090-\u209C\u2102\u2107\u210A-\u2113\u2115\u2119-\u211D\u2124\u2126\u2128\u212A-\u212D\u212F-\u2139\u213C-\u213F\u2145-\u2149\u214E\u2150-\u2189\u2460-\u249B\u24EA-\u24FF\u2776-\u2793\u2C00-\u2CE4\u2CEB-\u2CEE\u2CF2\u2CF3\u2CFD\u2D00-\u2D25\u2D27\u2D2D\u2D30-\u2D67\u2D6F\u2D80-\u2D96\u2DA0-\u2DA6\u2DA8-\u2DAE\u2DB0-\u2DB6\u2DB8-\u2DBE\u2DC0-\u2DC6\u2DC8-\u2DCE\u2DD0-\u2DD6\u2DD8-\u2DDE\u2E2F\u3005-\u3007\u3021-\u3029\u3031-\u3035\u3038-\u303C\u3041-\u3096\u309D-\u309F\u30A1-\u30FA\u30FC-\u30FF\u3105-\u312F\u3131-\u318E\u3192-\u3195\u31A0-\u31BF\u31F0-\u31FF\u3220-\u3229\u3248-\u324F\u3251-\u325F\u3280-\u3289\u32B1-\u32BF\u3400-\u4DBF\u4E00-\uA48C\uA4D0-\uA4FD\uA500-\uA60C\uA610-\uA62B\uA640-\uA66E\uA67F-\uA69D\uA6A0-\uA6EF\uA717-\uA71F\uA722-\uA788\uA78B-\uA7DC\uA7F1-\uA801\uA803-\uA805\uA807-\uA80A\uA80C-\uA822\uA830-\uA835\uA840-\uA873\uA882-\uA8B3\uA8D0-\uA8D9\uA8F2-\uA8F7\uA8FB\uA8FD\uA8FE\uA900-\uA925\uA930-\uA946\uA960-\uA97C\uA984-\uA9B2\uA9CF-\uA9D9\uA9E0-\uA9E4\uA9E6-\uA9FE\uAA00-\uAA28\uAA40-\uAA42\uAA44-\uAA4B\uAA50-\uAA59\uAA60-\uAA76\uAA7A\uAA7E-\uAAAF\uAAB1\uAAB5\uAAB6\uAAB9-\uAABD\uAAC0\uAAC2\uAADB-\uAADD\uAAE0-\uAAEA\uAAF2-\uAAF4\uAB01-\uAB06\uAB09-\uAB0E\uAB11-\uAB16\uAB20-\uAB26\uAB28-\uAB2E\uAB30-\uAB5A\uAB5C-\uAB69\uAB70-\uABE2\uABF0-\uABF9\uAC00-\uD7A3\uD7B0-\uD7C6\uD7CB-\uD7FB\uF900-\uFA6D\uFA70-\uFAD9\uFB00-\uFB06\uFB13-\uFB17\uFB1D\uFB1F-\uFB28\uFB2A-\uFB36\uFB38-\uFB3C\uFB3E\uFB40\uFB41\uFB43\uFB44\uFB46-\uFBB1\uFBD3-\uFD3D\uFD50-\uFD8F\uFD92-\uFDC7\uFDF0-\uFDFB\uFE70-\uFE74\uFE76-\uFEFC\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A\uFF66-\uFFBE\uFFC2-\uFFC7\uFFCA-\uFFCF\uFFD2-\uFFD7\uFFDA-\uFFDC\u{10000}-\u{1000B}\u{1000D}-\u{10026}\u{10028}-\u{1003A}\u{1003C}\u{1003D}\u{1003F}-\u{1004D}\u{10050}-\u{1005D}\u{10080}-\u{100FA}\u{10107}-\u{10133}\u{10140}-\u{10178}\u{1018A}\u{1018B}\u{10280}-\u{1029C}\u{102A0}-\u{102D0}\u{102E1}-\u{102FB}\u{10300}-\u{10323}\u{1032D}-\u{1034A}\u{10350}-\u{10375}\u{10380}-\u{1039D}\u{103A0}-\u{103C3}\u{103C8}-\u{103CF}\u{103D1}-\u{103D5}\u{10400}-\u{1049D}\u{104A0}-\u{104A9}\u{104B0}-\u{104D3}\u{104D8}-\u{104FB}\u{10500}-\u{10527}\u{10530}-\u{10563}\u{10570}-\u{1057A}\u{1057C}-\u{1058A}\u{1058C}-\u{10592}\u{10594}\u{10595}\u{10597}-\u{105A1}\u{105A3}-\u{105B1}\u{105B3}-\u{105B9}\u{105BB}\u{105BC}\u{105C0}-\u{105F3}\u{10600}-\u{10736}\u{10740}-\u{10755}\u{10760}-\u{10767}\u{10780}-\u{10785}\u{10787}-\u{107B0}\u{107B2}-\u{107BA}\u{10800}-\u{10805}\u{10808}\u{1080A}-\u{10835}\u{10837}\u{10838}\u{1083C}\u{1083F}-\u{10855}\u{10858}-\u{10876}\u{10879}-\u{1089E}\u{108A7}-\u{108AF}\u{108E0}-\u{108F2}\u{108F4}\u{108F5}\u{108FB}-\u{1091B}\u{10920}-\u{10939}\u{10940}-\u{10959}\u{10980}-\u{109B7}\u{109BC}-\u{109CF}\u{109D2}-\u{10A00}\u{10A10}-\u{10A13}\u{10A15}-\u{10A17}\u{10A19}-\u{10A35}\u{10A40}-\u{10A48}\u{10A60}-\u{10A7E}\u{10A80}-\u{10A9F}\u{10AC0}-\u{10AC7}\u{10AC9}-\u{10AE4}\u{10AEB}-\u{10AEF}\u{10B00}-\u{10B35}\u{10B40}-\u{10B55}\u{10B58}-\u{10B72}\u{10B78}-\u{10B91}\u{10BA9}-\u{10BAF}\u{10C00}-\u{10C48}\u{10C80}-\u{10CB2}\u{10CC0}-\u{10CF2}\u{10CFA}-\u{10D23}\u{10D30}-\u{10D39}\u{10D40}-\u{10D65}\u{10D6F}-\u{10D85}\u{10E60}-\u{10E7E}\u{10E80}-\u{10EA9}\u{10EB0}\u{10EB1}\u{10EC2}-\u{10EC7}\u{10F00}-\u{10F27}\u{10F30}-\u{10F45}\u{10F51}-\u{10F54}\u{10F70}-\u{10F81}\u{10FB0}-\u{10FCB}\u{10FE0}-\u{10FF6}\u{11003}-\u{11037}\u{11052}-\u{1106F}\u{11071}\u{11072}\u{11075}\u{11083}-\u{110AF}\u{110D0}-\u{110E8}\u{110F0}-\u{110F9}\u{11103}-\u{11126}\u{11136}-\u{1113F}\u{11144}\u{11147}\u{11150}-\u{11172}\u{11176}\u{11183}-\u{111B2}\u{111C1}-\u{111C4}\u{111D0}-\u{111DA}\u{111DC}\u{111E1}-\u{111F4}\u{11200}-\u{11211}\u{11213}-\u{1122B}\u{1123F}\u{11240}\u{11280}-\u{11286}\u{11288}\u{1128A}-\u{1128D}\u{1128F}-\u{1129D}\u{1129F}-\u{112A8}\u{112B0}-\u{112DE}\u{112F0}-\u{112F9}\u{11305}-\u{1130C}\u{1130F}\u{11310}\u{11313}-\u{11328}\u{1132A}-\u{11330}\u{11332}\u{11333}\u{11335}-\u{11339}\u{1133D}\u{11350}\u{1135D}-\u{11361}\u{11380}-\u{11389}\u{1138B}\u{1138E}\u{11390}-\u{113B5}\u{113B7}\u{113D1}\u{113D3}\u{11400}-\u{11434}\u{11447}-\u{1144A}\u{11450}-\u{11459}\u{1145F}-\u{11461}\u{11480}-\u{114AF}\u{114C4}\u{114C5}\u{114C7}\u{114D0}-\u{114D9}\u{11580}-\u{115AE}\u{115D8}-\u{115DB}\u{11600}-\u{1162F}\u{11644}\u{11650}-\u{11659}\u{11680}-\u{116AA}\u{116B8}\u{116C0}-\u{116C9}\u{116D0}-\u{116E3}\u{11700}-\u{1171A}\u{11730}-\u{1173B}\u{11740}-\u{11746}\u{11800}-\u{1182B}\u{118A0}-\u{118F2}\u{118FF}-\u{11906}\u{11909}\u{1190C}-\u{11913}\u{11915}\u{11916}\u{11918}-\u{1192F}\u{1193F}\u{11941}\u{11950}-\u{11959}\u{119A0}-\u{119A7}\u{119AA}-\u{119D0}\u{119E1}\u{119E3}\u{11A00}\u{11A0B}-\u{11A32}\u{11A3A}\u{11A50}\u{11A5C}-\u{11A89}\u{11A9D}\u{11AB0}-\u{11AF8}\u{11BC0}-\u{11BE0}\u{11BF0}-\u{11BF9}\u{11C00}-\u{11C08}\u{11C0A}-\u{11C2E}\u{11C40}\u{11C50}-\u{11C6C}\u{11C72}-\u{11C8F}\u{11D00}-\u{11D06}\u{11D08}\u{11D09}\u{11D0B}-\u{11D30}\u{11D46}\u{11D50}-\u{11D59}\u{11D60}-\u{11D65}\u{11D67}\u{11D68}\u{11D6A}-\u{11D89}\u{11D98}\u{11DA0}-\u{11DA9}\u{11DB0}-\u{11DDB}\u{11DE0}-\u{11DE9}\u{11EE0}-\u{11EF2}\u{11F02}\u{11F04}-\u{11F10}\u{11F12}-\u{11F33}\u{11F50}-\u{11F59}\u{11FB0}\u{11FC0}-\u{11FD4}\u{12000}-\u{12399}\u{12400}-\u{1246E}\u{12480}-\u{12543}\u{12F90}-\u{12FF0}\u{13000}-\u{1342F}\u{13441}-\u{13446}\u{13460}-\u{143FA}\u{14400}-\u{14646}\u{16100}-\u{1611D}\u{16130}-\u{16139}\u{16800}-\u{16A38}\u{16A40}-\u{16A5E}\u{16A60}-\u{16A69}\u{16A70}-\u{16ABE}\u{16AC0}-\u{16AC9}\u{16AD0}-\u{16AED}\u{16B00}-\u{16B2F}\u{16B40}-\u{16B43}\u{16B50}-\u{16B59}\u{16B5B}-\u{16B61}\u{16B63}-\u{16B77}\u{16B7D}-\u{16B8F}\u{16D40}-\u{16D6C}\u{16D70}-\u{16D79}\u{16E40}-\u{16E96}\u{16EA0}-\u{16EB8}\u{16EBB}-\u{16ED3}\u{16F00}-\u{16F4A}\u{16F50}\u{16F93}-\u{16F9F}\u{16FE0}\u{16FE1}\u{16FE3}\u{16FF2}-\u{16FF6}\u{17000}-\u{18CD5}\u{18CFF}-\u{18D1E}\u{18D80}-\u{18DF2}\u{1AFF0}-\u{1AFF3}\u{1AFF5}-\u{1AFFB}\u{1AFFD}\u{1AFFE}\u{1B000}-\u{1B122}\u{1B132}\u{1B150}-\u{1B152}\u{1B155}\u{1B164}-\u{1B167}\u{1B170}-\u{1B2FB}\u{1BC00}-\u{1BC6A}\u{1BC70}-\u{1BC7C}\u{1BC80}-\u{1BC88}\u{1BC90}-\u{1BC99}\u{1CCF0}-\u{1CCF9}\u{1D2C0}-\u{1D2D3}\u{1D2E0}-\u{1D2F3}\u{1D360}-\u{1D378}\u{1D400}-\u{1D454}\u{1D456}-\u{1D49C}\u{1D49E}\u{1D49F}\u{1D4A2}\u{1D4A5}\u{1D4A6}\u{1D4A9}-\u{1D4AC}\u{1D4AE}-\u{1D4B9}\u{1D4BB}\u{1D4BD}-\u{1D4C3}\u{1D4C5}-\u{1D505}\u{1D507}-\u{1D50A}\u{1D50D}-\u{1D514}\u{1D516}-\u{1D51C}\u{1D51E}-\u{1D539}\u{1D53B}-\u{1D53E}\u{1D540}-\u{1D544}\u{1D546}\u{1D54A}-\u{1D550}\u{1D552}-\u{1D6A5}\u{1D6A8}-\u{1D6C0}\u{1D6C2}-\u{1D6DA}\u{1D6DC}-\u{1D6FA}\u{1D6FC}-\u{1D714}\u{1D716}-\u{1D734}\u{1D736}-\u{1D74E}\u{1D750}-\u{1D76E}\u{1D770}-\u{1D788}\u{1D78A}-\u{1D7A8}\u{1D7AA}-\u{1D7C2}\u{1D7C4}-\u{1D7CB}\u{1D7CE}-\u{1D7FF}\u{1DF00}-\u{1DF1E}\u{1DF25}-\u{1DF2A}\u{1E030}-\u{1E06D}\u{1E100}-\u{1E12C}\u{1E137}-\u{1E13D}\u{1E140}-\u{1E149}\u{1E14E}\u{1E290}-\u{1E2AD}\u{1E2C0}-\u{1E2EB}\u{1E2F0}-\u{1E2F9}\u{1E4D0}-\u{1E4EB}\u{1E4F0}-\u{1E4F9}\u{1E5D0}-\u{1E5ED}\u{1E5F0}-\u{1E5FA}\u{1E6C0}-\u{1E6DE}\u{1E6E0}-\u{1E6E2}\u{1E6E4}\u{1E6E5}\u{1E6E7}-\u{1E6ED}\u{1E6F0}-\u{1E6F4}\u{1E6FE}\u{1E6FF}\u{1E7E0}-\u{1E7E6}\u{1E7E8}-\u{1E7EB}\u{1E7ED}\u{1E7EE}\u{1E7F0}-\u{1E7FE}\u{1E800}-\u{1E8C4}\u{1E8C7}-\u{1E8CF}\u{1E900}-\u{1E943}\u{1E94B}\u{1E950}-\u{1E959}\u{1EC71}-\u{1ECAB}\u{1ECAD}-\u{1ECAF}\u{1ECB1}-\u{1ECB4}\u{1ED01}-\u{1ED2D}\u{1ED2F}-\u{1ED3D}\u{1EE00}-\u{1EE03}\u{1EE05}-\u{1EE1F}\u{1EE21}\u{1EE22}\u{1EE24}\u{1EE27}\u{1EE29}-\u{1EE32}\u{1EE34}-\u{1EE37}\u{1EE39}\u{1EE3B}\u{1EE42}\u{1EE47}\u{1EE49}\u{1EE4B}\u{1EE4D}-\u{1EE4F}\u{1EE51}\u{1EE52}\u{1EE54}\u{1EE57}\u{1EE59}\u{1EE5B}\u{1EE5D}\u{1EE5F}\u{1EE61}\u{1EE62}\u{1EE64}\u{1EE67}-\u{1EE6A}\u{1EE6C}-\u{1EE72}\u{1EE74}-\u{1EE77}\u{1EE79}-\u{1EE7C}\u{1EE7E}\u{1EE80}-\u{1EE89}\u{1EE8B}-\u{1EE9B}\u{1EEA1}-\u{1EEA3}\u{1EEA5}-\u{1EEA9}\u{1EEAB}-\u{1EEBB}\u{1F100}-\u{1F10C}\u{1FBF0}-\u{1FBF9}\u{20000}-\u{2A6DF}\u{2A700}-\u{2B81D}\u{2B820}-\u{2CEAD}\u{2CEB0}-\u{2EBE0}\u{2EBF0}-\u{2EE5D}\u{2F800}-\u{2FA1D}\u{30000}-\u{3134A}\u{31350}-\u{33479}]+/gu, '').toLowerCase();
    const w = norm(gameState.word),
      m = norm(v);
    if (w && m && (m.includes(w) || w.includes(m))) {
      toast('نمی‌توانید موضوع نقاشی را بنویسید', 'error');
      return;
    }
  }
  send('game-quick-msg', {
    kind: 'custom',
    type: 'custom',
    content: v
  });
  ci.value = '';
  closeGameChatDialog();
};

// Legacy toggle (kept for backward compat — opens new dialog)
window.toggleGameQuickBar = openGameChatDialog;
function showWord(word, length) {
  const div = $('game-word');
  if (!div) return;
  if (word) div.innerHTML = word.split('').map(c => `<div class="ch">${c}</div>`).join('');else div.innerHTML = Array(length).fill('<div class="ch">_</div>').join('');
}
function updateGamePlayers(players) {
  gameState.players = players;
  const gp = $('game-players');
  if (gp) {
    gp.innerHTML = '';
    gp.style.display = 'none';
  }
  updateGameHeader3Box();
}

// sendGuess is now disabled — guesses are made via chat (not via input)
// Kept as no-op stub for backward compatibility
function sendGuess() {}
window.sendGuess = sendGuess;
/* آیتم ۱ (دستهٔ نوزدهم): «تایم اضافه رو از داخل بازی ها حذف کن». دکمهٔ «+۳۰ث» در هر شش
   حالتِ بازی مخفی شد؛ این تابع هم به no-op تبدیل شد تا اگر کلاینتِ کهنهٔ کش‌شده یا مسیرِ
   دیگری هنوز صداش بزند، هیچ درخواستِ خریدِ زمانی به سرور نرود (دفاع در عمق). */
function buyExtraTime() {}
window.buyExtraTime = buyExtraTime;
async function reportDrawer() {
  const ok = await customConfirm({
    title: 'گزارش نقاش',
    message: 'نقاش به دلیل تقلب گزارش شود؟',
    icon: 'flag',
    iconClass: 'red',
    confirmText: 'گزارش',
    confirmClass: 'red'
  });
  if (ok) send('game-report');
}
window.reportDrawer = reportDrawer;
function onGameEnd(data) {
  gameState.inGame = false;
  gameState.sessionId = null;
  if (data.cancelled) {
    $('ready-overlay')?.classList.remove('active');
    closeWinDialog();
    toast('بازی پیش از شروع لغو شد');
    return;
  }
  const sorted = (data.scores || []).slice().sort((a, b) => b.score - a.score);
  const ov = $('win-dialog-overlay');
  if (!ov) return;
  const list = $('end-game-list');
  if (!list) return;
  list.innerHTML = sorted.map((s, i) => {
    const rank = i + 1;
    const medalClass = rank === 1 ? 'gold' : rank === 2 ? 'silver' : rank === 3 ? 'bronze' : '';
    const avatar = s.avatar && s.avatar !== '/cdn/default-avatar.png' ? `<img src="${escapeHtml(s.avatar)}">` : `<span>${getInitial(s.username)}</span>`;
    const coinsHtml = (s.coinsEarned || 0) > 0 ? `<div class="grl-coins">+${s.coinsEarned} <svg viewBox="0 0 24 24" width="11" height="11" fill="#fbbf24"><path d="M12 2l3 7h7l-5.5 4.5 2 7L12 16l-6.5 4.5 2-7L2 9h7z"/></svg></div>` : '';
    return `<div class="grl-row ${rank === 1 ? 'first' : ''}">
      <div class="grl-rank ${medalClass}">${rank}</div>
      <div class="grl-avatar">${avatar}</div>
      <div class="grl-name">${escapeHtml(s.username)}</div>
      ${coinsHtml}
      <div class="grl-score">${s.score || 0}</div>
    </div>`;
  }).join('');
  ov.classList.add('active');
  let count = 15;
  const cEl = $('end-game-countdown');
  if (cEl) cEl.innerText = count;
  if (gameState._endTimer) clearInterval(gameState._endTimer);
  gameState._endTimer = setInterval(() => {
    count--;
    if (cEl) cEl.innerText = count;
    if (count <= 0) {
      clearInterval(gameState._endTimer);
      gameState._endTimer = null;
      closeWinDialog();
    }
  }, 1000);
}
function closeWinDialog() {
  if (gameState._endTimer) {
    clearInterval(gameState._endTimer);
    gameState._endTimer = null;
  }
  $('win-dialog-overlay').classList.remove('active');
  $('game-screen').classList.remove('active');
  resetGameState();
  goto('playboard');
}
window.closeWinDialog = closeWinDialog;

// Send a quick message or sticker in game
window.sendGameQuick = (type, content) => {
  send('game-quick-msg', {
    kind: type,
    content
  });
};

// Display incoming quick message
function showGameQuickMsg(payload) {
  const {
    username,
    content,
    kind,
    type
  } = payload;
  const k = kind || type;
  if (k === 'sticker') {
    const url = `/sticker/${content}.webp`;
    const toastEl = document.createElement('div');
    toastEl.className = 'game-sticker-toast';
    toastEl.innerHTML = `
      <div class="gst-username">${escapeHtml(username)}</div>
      <img src="${url}" alt="" onerror="this.outerHTML='<span style=&quot;font-size:32px&quot;>${escapeHtml(content)}</span>'">
    `;
    document.body.appendChild(toastEl);
    setTimeout(() => toastEl.remove(), 3500);
  } else {
    toast(`${username}: ${content}`);
  }
}

// Intermission dialog (6s between rounds) — friend-req style
function showIntermissionDialog(payload) {
  var _guessers$;
  /* آیتم ۳ (دستهٔ نوزدهم): «تایم معکوس شروع دور بعدی رو هم به ۶ ثانیه تغییر بده». سرور همیشه
     seconds را می‌فرستد (حالا ۶)، ولی fallback هم برای هماهنگی از ۱۵ به ۶ رسید. */
  let seconds = payload.seconds || 6;
  const overlay = $('intermission-overlay');
  if (!overlay) return;
  const ph = $('inter-prev-word');
  if (ph) ph.innerText = payload.previousWord || '-';
  const prevDrawer = payload.previousDrawer || gameState.drawerName;
  const all = (payload.scores || []).slice();
  // Sort: drawer first, then guessers by score
  const drawerData = all.find(s => s.username === prevDrawer);
  const guessers = all.filter(s => s.username !== prevDrawer).sort((a, b) => (b.score || 0) - (a.score || 0));
  const ordered = drawerData ? [drawerData, ...guessers] : guessers;
  const list = $('inter-result-list');
  if (list) {
    list.innerHTML = ordered.map(s => {
      const isDrawer = s.username === prevDrawer;
      const avatarH = s.avatar && s.avatar !== '/cdn/default-avatar.png' ? `<img src="${escapeHtml(s.avatar)}">` : `<span>${getInitial(s.username)}</span>`;
      return `<div class="grl-row ${isDrawer ? 'drawer' : ''}">
        <div class="grl-role">${isDrawer ? '🖌' : '👁'}</div>
        <div class="grl-avatar">${avatarH}</div>
        <div class="grl-name">${escapeHtml(s.username)}</div>
        <div class="grl-score">+${s.score || 0}</div>
      </div>`;
    }).join('');
  }
  const nextDrawerName = ((_guessers$ = guessers[0]) === null || _guessers$ === void 0 ? void 0 : _guessers$.username) || '-';
  const nd = $('inter-next-drawer-name');
  if (nd) nd.innerText = nextDrawerName;
  overlay.classList.add('active');
  $('inter-countdown').innerText = seconds;
  if (window._interTimer) clearInterval(window._interTimer);
  window._interTimer = setInterval(() => {
    seconds--;
    if (seconds <= 0) {
      clearInterval(window._interTimer);
      overlay.classList.remove('active');
    } else {
      $('inter-countdown').innerText = seconds;
    }
  }, 1000);
}

// Render waiting players in queue (2x2 grid)
function renderGameWaitingPlayers(players) {
  const el = $('game-waiting-players') || createWaitingPlayersEl();
  el.innerHTML = players.slice(0, 4).map(p => {
    const avatar = p.avatar && p.avatar !== '/cdn/default-avatar.png' ? `<img src="${escapeHtml(p.avatar)}">` : `<span>${getInitial(p.username)}</span>`;
    return `<div class="waiting-player"><div class="wp-avatar">${avatar}</div><div class="wp-name">${escapeHtml(p.username)}</div></div>`;
  }).join('');
}
function createWaitingPlayersEl() {
  const div = document.createElement('div');
  div.id = 'game-waiting-players';
  div.className = 'game-waiting-players';
  // Try to insert after queue-info
  const qi = $('queue-info');
  if (qi && qi.parentElement) qi.parentElement.appendChild(div);else document.body.appendChild(div);
  return div;
}

// ============ SPLASH SCREEN ============
let splashHidden = false;
function setSplashStatus(text, type = '') {
  const el = document.getElementById('splash-status');
  if (!el) return;
  el.innerText = text;
  el.className = 'splash-status' + (type ? ' ' + type : '');
}
function showSplashRetry(show) {
  const btn = document.getElementById('splash-retry');
  if (btn) btn.style.display = show ? 'inline-flex' : 'none';
  const dots = document.querySelector('.splash-dots');
  if (dots) dots.style.display = show ? 'none' : 'flex';
}
function hideSplashInitial() {
  if (splashHidden) return;
  splashHidden = true;
  const sp = document.getElementById('splash-screen');
  if (sp) {
    sp.classList.add('hidden');
    setTimeout(() => {
      try { sp.style.display = 'none'; } catch (_unused47) {}
    }, 400);
  }
  // Also call the WS-layer hideSplash so both code paths are covered
  try { hideSplash(); } catch (_e) {}
  // Handle ZarinPal payment return
  try {
    const _params = new URLSearchParams(window.location.search);
    const _pay = _params.get('pay');
    const _ref = _params.get('ref');
    if (_pay === 'ok' && _ref) {
      // Payment success — show toast and refresh user data
      setTimeout(() => {
        toast(`✅ پرداخت موفق! کد پیگیری: ${_ref}`);
        // Refresh coins from server
        fetch('/api/me', { headers: { Authorization: 'Bearer ' + authToken } })
          .then(r => r.json()).then(d => {
            if (d.success && d.user && currentUser) {
              currentUser.coins = d.user.coins;
              updateUserUI();
            }
          }).catch(() => {});
      }, 1000);
      history.replaceState({}, '', window.location.pathname);
    } else if (_pay === 'cancel') {
      setTimeout(() => toast('پرداخت لغو شد'), 800);
      history.replaceState({}, '', window.location.pathname);
    } else if (_pay === 'failed' || _pay === 'error') {
      setTimeout(() => toast('❌ پرداخت ناموفق بود'), 800);
      history.replaceState({}, '', window.location.pathname);
    }
  } catch (_) {}
}
async function checkConnectivity() {
  // 1. Check navigator.onLine
  if (!navigator.onLine) throw new Error('offline');
  // 2. Try a small HEAD request to our own origin
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const r = await fetch('/api/ping?_=' + Date.now(), {
      method: 'GET',
      signal: ctrl.signal,
      cache: 'no-store'
    });
    clearTimeout(timer);
    if (!r.ok) throw new Error('server ' + r.status);
  } catch (e) {
    // If /api/ping doesn't exist, try root
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      const r = await fetch('/', {
        method: 'HEAD',
        signal: ctrl.signal,
        cache: 'no-store'
      });
      clearTimeout(timer);
      if (!r.ok) throw new Error('root ' + r.status);
    } catch (e2) {
      throw new Error('connectivity');
    }
  }
}
async function bootApp() {
  setSplashStatus('بررسی اتصال اینترنت...');
  try {
    await checkConnectivity();
  } catch (e) {
    setSplashStatus('اتصال برقرار نیست!', 'error');
    showSplashRetry(true);
    return;
  }
  // Apply site settings early (maintenance overlay must show even before/without login)
  await fetchAndApplySettings();
  setSplashStatus('بررسی توکن ورود...');
  const saved = getCookie('bb_token');
  if (!saved) {
    // No token → go straight to login
    setSplashStatus('آماده', 'success');
    setTimeout(() => {
      hideSplashInitial();
      $('login-page').style.display = 'flex';
    }, 200);
    return;
  }
  authToken = saved;
  setSplashStatus('در حال اتصال زنده...');
  // Try WebSocket; if fails after 6s → show error/retry
  // Longer timeout for WebView on mobile networks (was 6500ms)
  let wsTimeout = setTimeout(() => {
    setSplashStatus('اتصال زنده کُند است، تلاش مجدد...', 'error');
    showSplashRetry(true);
  }, 12000);
  connectWS(() => {
    // onSuccess
    clearTimeout(wsTimeout);
    setSplashStatus('وارد شدید ✓', 'success');
    setTimeout(() => hideSplashInitial(), 300);
  }, () => {
    // onFail - check if token is actually valid via HTTP before going to login
    clearTimeout(wsTimeout);
    fetch('/api/me', { headers: { Authorization: 'Bearer ' + authToken }, cache: 'no-store' })
      .then(r => r.json())
      .then(d => {
        if (d && d.success && d.user) {
          // Token valid, WS just failed - show app anyway, WS will reconnect
          currentUser = d.user;
          authToken = authToken;
          setSplashStatus('وارد شدید ✓', 'success');
          setTimeout(() => {
            hideSplashInitial();
            $('login-page').style.display = 'none';
            $('register-page').style.display = 'none';
            $('chat-app').style.display = 'flex';
            goto('playboard');
            updateUserUI();
            loadMyInventory();
            loadAnnouncements();
          }, 300);
          // Keep retrying WS in background
          setTimeout(() => connectWS(), 2000);
        } else {
          // Token truly invalid
          setSplashStatus('توکن نامعتبر، بازگشت به ورود...', 'error');
          setTimeout(() => {
            hideSplashInitial();
            authToken = null;
            delCookie('bb_token');
            $('login-page').style.display = 'flex';
          }, 800);
        }
      })
      .catch(() => {
        // Network error
        setSplashStatus('خطای شبکه - دوباره تلاش کنید', 'error');
        showSplashRetry(true);
      });
  });
}
window.retrySplashConnection = () => {
  _wsRetries = 0;
  setSplashStatus && setSplashStatus('در حال تلاش مجدد...');
  showSplashRetry && showSplashRetry(false);
  if (authToken) {
    connectWS(() => {
      hideSplash();
      hideDisconnect();
    }, () => {
      showConnectionLost('اتصال ناموفق - دوباره تلاش کنید');
    });
  } else {
    bootApp();
  }
};

// ============ START ============
bootApp();

/* دستهٔ بیست‌وپنجم: میدان نبرد زنده و بازی‌های تمرینیِ playboard.
   این لایه عمداً از gameState/canvas/WS بازی نقاشی جداست؛ بازی‌های محلی رایگان‌اند و هیچ‌وقت
   currentUser.coins/gems یا دیتابیس را تغییر نمی‌دهند. */
const LOCAL_ARENA_GAMES = [
  { id:'doz', title:'دوز آنلاین', sub:'سریع‌ترین دوئل ذهن', cat:'mind', art:'doz', seats:2, fee:5, reward:15, xp:2, accent:'#22d3ee' },
  { id:'hoosh', title:'بازی هوش برتر', sub:'جفت‌ها را حفظ کن و پیدا کن', cat:'mind', art:'hoosh', seats:1, fee:4, reward:12, xp:2, accent:'#a78bfa' },
  { id:'rang', title:'حدس رنگ', sub:'رمز مخفی رنگی را بشکاف', cat:'skill', art:'rang', seats:1, fee:4, reward:16, xp:3, accent:'#f472b6' },
  { id:'toop', title:'توپ توی لیوان', sub:'چشمت دنبال توپ باشد!', cat:'skill', art:'toop', seats:1, fee:5, reward:15, xp:2, accent:'#fbbf24' },
  { id:'nokte', title:'نقطه و خط', sub:'خانه‌ها را تصاحب کن', cat:'mind', art:'nokte', seats:2, fee:5, reward:18, xp:3, accent:'#34d399' },
  { id:'marpele', title:'مار و پله', sub:'نردبان برو، از مار فرار کن', cat:'luck', art:'marpele', seats:2, fee:6, reward:20, xp:3, accent:'#a3e635' },
  { id:'tank', title:'نبرد تانک', sub:'زاویه بگیر، شلیک کن!', cat:'battle', art:'tank', seats:2, fee:8, reward:28, xp:5, accent:'#f87171' },
  { id:'gol', title:'گل یا پوچ', sub:'شانست را یک بار امتحان کن', cat:'luck', art:'gol', seats:1, fee:10, reward:40, xp:4, accent:'#fb923c' }
];
const LOCAL_ARENA_ONLINE = [
  { id:'chess', title:'شطرنج ۳بعدی', sub:'دوئل آنلاین و تمرین با بات ۳بعدی', cat:'mind', art:'chess', seats:2, fee:2, reward:4, xp:6, accent:'#818cf8' },
  { id:'ludo', title:'منچ ۳بعدی', sub:'۲ یا ۴ نفره آنلاین یا تمرین با ربات', cat:'luck', art:'ludo', seats:4, fee:2, reward:8, xp:5, accent:'#fb923c' }
];
const LOCAL_CAT_FA = { mind:'🧠 فکری', skill:'⚡ مهارتی', battle:'⚔️ هیجانی', luck:'🎲 شانسی' };
let _localGame = null;
let _localTimers = [];
function _localGameDef(id) { return LOCAL_ARENA_GAMES.find(g => g.id === id) || null; }
function _localClearTimers() { _localTimers.forEach(t => clearTimeout(t)); _localTimers = []; if (_localGame && _localGame.state && _localGame.state.raf) { cancelAnimationFrame(_localGame.state.raf); _localGame.state.raf = 0; } }
function _localLater(fn, ms) { const t = setTimeout(fn, ms); _localTimers.push(t); return t; }
function _localHtml(s) { return escapeHtml(String(s == null ? '' : s)); }
/* تایمر معکوسِ فارسی برای پیل‌زیرِ کارت‌های gc2 («تا پایان: ۲۰:۱۸:۳۳») */
function _formatFaTimer(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const r = String(s % 60).padStart(2, '0');
  return faDigits(`${h}:${m}:${r}`);
}
function dominoSceneSvg(scene) {
  if (scene === 'podium') {
    return `<svg viewBox="0 0 200 150" class="domino-scene-svg" aria-hidden="true">
      <g transform="translate(18, 68) rotate(-22)">
        <rect x="0" y="0" width="42" height="58" rx="9" fill="#f8fafc" stroke="#94a3b8" stroke-width="2"/>
        <circle cx="13" cy="16" r="3.5" fill="#1e293b"/><circle cx="29" cy="16" r="3.5" fill="#1e293b"/>
        <path d="M12 26 Q21 35 30 26 Z" fill="#7f1d1d"/>
      </g>
      <g transform="translate(138, 56) rotate(18)">
        <rect x="0" y="0" width="44" height="62" rx="9" fill="#f8fafc" stroke="#94a3b8" stroke-width="2"/>
        <circle cx="14" cy="16" r="3.5" fill="#1e293b"/><circle cx="30" cy="16" r="3.5" fill="#1e293b"/>
        <path d="M13 25 Q22 36 31 25 Z" fill="#7f1d1d"/>
        <path d="M15 30 Q22 34 29 30" stroke="#f87171" stroke-width="3" fill="none"/>
      </g>
      <path d="M44 96 L156 96 L166 146 L34 146 Z" fill="#0284c7" stroke="#7dd3fc" stroke-width="2"/>
      <rect x="52" y="88" width="96" height="14" rx="4" fill="#7dd3fc"/>
      <text x="100" y="136" font-size="34" font-weight="950" fill="#bae6fd" text-anchor="middle" opacity="0.7">1</text>
      <g transform="translate(68, 14)">
        <rect x="0" y="0" width="64" height="78" rx="13" fill="#ffffff" stroke="#94a3b8" stroke-width="2.5"/>
        <line x1="8" y1="42" x2="56" y2="42" stroke="#cbd5e1" stroke-width="2"/>
        <circle cx="19" cy="18" r="4.5" fill="#1e293b"/><circle cx="45" cy="18" r="4.5" fill="#1e293b"/>
        <path d="M14 10 Q19 6 24 10" stroke="#475569" stroke-width="2.5" fill="none" stroke-linecap="round"/>
        <path d="M40 10 Q45 6 50 10" stroke="#475569" stroke-width="2.5" fill="none" stroke-linecap="round"/>
        <path d="M16 26 Q32 42 48 26 Z" fill="#7f1d1d"/>
        <path d="M20 27 L44 27 L42 31 L22 31 Z" fill="#ffffff"/>
        <path d="M8 42 Q32 58 56 42" stroke="#0284c7" stroke-width="6" fill="none" stroke-linecap="round"/>
        <circle cx="32" cy="58" r="14" fill="#f59e0b" stroke="#fef08a" stroke-width="2"/>
        <text x="32" y="64" font-size="16" font-weight="950" fill="#78350f" text-anchor="middle">1</text>
      </g>
    </svg>`;
  }
  if (scene === 'runner') {
    return `<svg viewBox="0 0 200 150" class="domino-scene-svg" aria-hidden="true">
      <rect x="16" y="18" width="22" height="22" rx="5" fill="#f59e0b" stroke="#fef08a" stroke-width="1.5" transform="rotate(-18 27 29)"/>
      <circle cx="24" cy="26" r="2" fill="#78350f"/><circle cx="31" cy="33" r="2" fill="#78350f"/>
      <g transform="translate(20, 48) rotate(-14)">
        <rect x="0" y="0" width="38" height="54" rx="8" fill="#f8fafc" stroke="#94a3b8" stroke-width="1.5"/>
        <circle cx="12" cy="15" r="3" fill="#1e293b"/><circle cx="26" cy="15" r="3" fill="#1e293b"/>
        <path d="M12 26 L26 24" stroke="#7f1d1d" stroke-width="3" stroke-linecap="round"/>
      </g>
      <g transform="translate(144, 54) rotate(16)">
        <rect x="0" y="0" width="34" height="48" rx="7" fill="#f8fafc" stroke="#94a3b8" stroke-width="1.5"/>
        <circle cx="11" cy="14" r="2.8" fill="#1e293b"/><circle cx="23" cy="14" r="2.8" fill="#1e293b"/>
      </g>
      <g transform="translate(66, 16)">
        <rect x="0" y="0" width="66" height="86" rx="13" fill="#ffffff" stroke="#94a3b8" stroke-width="2.5"/>
        <rect x="-1" y="8" width="68" height="12" rx="4" fill="#6d28d9"/>
        <rect x="-1" y="12" width="68" height="4" fill="#ffffff"/>
        <circle cx="20" cy="30" r="4.5" fill="#1e293b"/><circle cx="46" cy="30" r="4.5" fill="#1e293b"/>
        <path d="M15 38 Q33 54 51 38 Z" fill="#7f1d1d"/>
        <path d="M18 39 L48 39 L45 44 L21 44 Z" fill="#ffffff"/>
        <circle cx="23" cy="60" r="3.5" fill="#475569"/><circle cx="43" cy="60" r="3.5" fill="#475569"/>
        <circle cx="23" cy="71" r="3.5" fill="#475569"/><circle cx="43" cy="71" r="3.5" fill="#475569"/>
        <path d="M2 74 L64 74 L62 92 L38 92 L33 84 L28 92 L4 92 Z" fill="#6d28d9" stroke="#facc15" stroke-width="2"/>
      </g>
      <path d="M6 94 Q60 76 100 92 Q142 106 194 86" stroke="#dc2626" stroke-width="9" fill="none" stroke-linecap="round"/>
      <path d="M6 94 Q60 76 100 92 Q142 106 194 86" stroke="#fca5a5" stroke-width="2" fill="none" stroke-linecap="round"/>
    </svg>`;
  }
  if (scene === 'minecart') {
    return `<svg viewBox="0 0 200 150" class="domino-scene-svg" aria-hidden="true">
      <path d="M0 110 Q90 85 200 125 L200 150 L0 150 Z" fill="#15803d"/>
      <line x1="10" y1="126" x2="190" y2="112" stroke="#78350f" stroke-width="5"/>
      <g transform="translate(38, 16) rotate(-6)">
        <rect x="18" y="0" width="60" height="68" rx="12" fill="#ffffff" stroke="#94a3b8" stroke-width="2.5"/>
        <path d="M30 20 Q36 14 42 20" stroke="#1e293b" stroke-width="3.5" fill="none" stroke-linecap="round"/>
        <circle cx="58" cy="20" r="4.5" fill="#1e293b"/>
        <path d="M30 30 Q48 46 64 30 Z" fill="#7f1d1d"/>
        <ellipse cx="54" cy="39" rx="7" ry="5" fill="#fb7185"/>
        <circle cx="24" cy="64" r="9" fill="#facc15"/><circle cx="42" cy="60" r="10" fill="#eab308"/><circle cx="62" cy="62" r="9" fill="#facc15"/><circle cx="78" cy="65" r="8" fill="#eab308"/>
        <path d="M6 62 L94 62 L84 102 L16 102 Z" fill="#b45309" stroke="#78350f" stroke-width="3"/>
        <line x1="28" y1="62" x2="32" y2="102" stroke="#78350f" stroke-width="3"/>
        <line x1="72" y1="62" x2="68" y2="102" stroke="#78350f" stroke-width="3"/>
        <circle cx="28" cy="105" r="11" fill="#451a03" stroke="#facc15" stroke-width="3"/>
        <circle cx="72" cy="105" r="11" fill="#451a03" stroke="#facc15" stroke-width="3"/>
        <circle cx="96" cy="40" r="13" fill="#facc15" stroke="#ca8a04" stroke-width="2"/>
        <text x="96" y="45" font-size="14" font-weight="950" fill="#78350f" text-anchor="middle">1</text>
      </g>
    </svg>`;
  }
  if (scene === 'cowboy') {
    return `<svg viewBox="0 0 200 150" class="domino-scene-svg" aria-hidden="true">
      <g transform="translate(52, 22)">
        <path d="M8 52 L-18 102 L30 98 Z" fill="#78350f"/>
        <rect x="14" y="24" width="64" height="76" rx="12" fill="#ffffff" stroke="#94a3b8" stroke-width="2.5"/>
        <circle cx="34" cy="48" r="4.5" fill="#1e293b"/><circle cx="58" cy="48" r="4.5" fill="#1e293b"/>
        <path d="M30 60 Q46 70 62 58 Z" fill="#e2e8f0" stroke="#475569" stroke-width="1.5"/>
        <ellipse cx="46" cy="24" rx="46" ry="11" fill="#78350f" stroke="#451a03" stroke-width="2"/>
        <path d="M20 22 Q28 -6 46 2 Q64 -6 72 22 Z" fill="#92400e" stroke="#451a03" stroke-width="2"/>
        <rect x="23" y="16" width="46" height="5" rx="2" fill="#d97706"/>
      </g>
      <path d="M12 114 L188 106 L196 146 L4 146 Z" fill="#b45309" stroke="#78350f" stroke-width="2.5"/>
      <rect x="92" y="116" width="32" height="18" rx="3" fill="#e2e8f0" transform="rotate(-12 108 125)"/>
    </svg>`;
  }
  return '';
}
function _featuredCardHtml(f) {
  const badgeHtml = f.ticket
    ? `<span class="gc2-ticket-ic" aria-hidden="true">100</span>`
    : `<span class="gc2-dice-ic" aria-hidden="true"></span>`;
  return `<article class="arena-game-card gc2-card gc2-theme-${f.theme} gc-arena-practice" data-arena-mode="${f.mode}" data-gcat="${f.cat}" role="button" tabindex="0" onclick="showGameModeDetail('${f.mode}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();showGameModeDetail('${f.mode}')}">
    <div class="gc2-inner">
      <div class="gc2-rays" aria-hidden="true"></div>
      <div class="gc2-header">
        <div class="gc-title gc2-title">${_localHtml(f.title)}</div>
        <div class="gc2-prize-pill">
          <span class="gc2-prize-lbl">جایزه</span>
          <b class="gc2-prize-val">${_localHtml(f.prize)}</b>
          ${badgeHtml}
        </div>
      </div>
      <div class="arena-card-art gc2-art has-domino-svg">${dominoSceneSvg(f.scene)}</div>
      <div class="gc2-footer">
        <span class="gc2-new-badge">جدید</span>
        <span class="gc-go gc2-cta-text">${_localHtml(f.cta)}</span>
      </div>
    </div>
    <div class="gc2-timer-pill">
      <span class="gc2-timer-txt" data-countdown="${f.timerSec}">تا پایان: ${_formatFaTimer(f.timerSec)}</span>
      <span class="gc2-timer-clock" aria-hidden="true"></span>
    </div>
  </article>`;
}
function _arenaCardHtml(g, soon) {
  const isChess = g.id === 'chess';
  const unavailable = soon && !isChess;
  const disabled = unavailable ? ' gc-arena-soon' : ' gc-arena-practice';
  const action = unavailable ? ''
    : ` onclick="arenaLaunchGame('${g.id}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();arenaLaunchGame('${g.id}')}"`;
  const theme = g.theme || 'blue';
  const prizeVal = isChess ? '۴ جم' : faDigits(g.reward || 2000);
  const timerSec = g.timerSec || 36000;
  return `<article class="arena-game-card gc2-card gc2-theme-${theme}${disabled}" data-game-id="${g.id}" data-gcat="${g.cat}"${unavailable ? ' aria-disabled="true"' : ' role="button" tabindex="0"'}${action}>
    <div class="gc2-inner">
      <div class="gc2-rays" aria-hidden="true"></div>
      <div class="gc2-header">
        <div class="gc-title gc2-title">${_localHtml(g.title)}</div>
        <div class="gc2-prize-pill">
          <span class="gc2-prize-lbl">${isChess ? 'جایزه' : 'جایزه'}</span>
          <b class="gc2-prize-val">${prizeVal}</b>
          ${isChess ? '' : '<span class="gc2-dice-ic" aria-hidden="true"></span>'}
        </div>
      </div>
      <div class="arena-card-art gc2-art">${sourceGameArt(g.id)}</div>
      <div class="gc2-footer">
        <span class="gc2-new-badge">${isChess ? 'آنلاین + بات' : (soon ? 'آنلاین' : 'جدید')}</span>
        <span class="gc-go gc2-cta-text">${unavailable ? 'به‌زودی' : 'شروع'}</span>
      </div>
    </div>
    <div class="gc2-timer-pill">
      <span class="gc2-timer-txt" data-countdown="${timerSec}">تا پایان: ${_formatFaTimer(timerSec)}</span>
      <span class="gc2-timer-clock" aria-hidden="true"></span>
    </div>
  </article>`;
}
/* صفحه‌های مستقلِ شطرنج و منچ سه‌بعدی از همان میزبان سایت بارگذاری می‌شوند. */
function hostedGameUrl(id) {
  if (id === 'chess' || id === 'chess3d') return '/chess/';
  if (id === 'ludo' || id === 'manch') return '/ludo/';
  if (id === 'billiards') return '/billiards/';
  return null;
}
function openHostedGame(id, query) {
  const base = hostedGameUrl(id);
  if (!base) return false;
  /* در وب‌ویو ممکن است کوکی برای صفحهٔ مستقل در دسترس نباشد؛ توکن در localStorage همان مبدأ
     ذخیره می‌شود تا لودو/شطرنج/بیلیارد بدون رفتن به سایت وارد حساب کاربر شوند. */
  try { if (authToken) localStorage.setItem('bb_token', authToken); } catch (_) {}
  const q = query ? ('?' + query) : '';
  if (window.BBRoomVoice?.active()) {
    if ($('voice-hosted-game')) return false;
    const layer = document.createElement('div'); layer.id = 'voice-hosted-game';
    const leave = document.createElement('button'); leave.type = 'button'; leave.className = 'dialog-btn'; leave.textContent = 'بازگشت به گپ';
    leave.onclick = () => layer.remove();
    const frame = document.createElement('iframe'); frame.title = ({ chess:'شطرنج',ludo:'منچ',billiards:'بیلیارد' })[id] || 'بازی';
    frame.allowFullscreen = true; frame.src = base + q;
    layer.append(leave, frame); document.body.append(layer); leave.focus();
  } else window.location.assign(base + q);
  return true;
}
window.openHostedGame = openHostedGame;
/* یک درِ واحد برای بازکردنِ بازی، از همهٔ کارت‌ها و نماهای پلی‌بورد.
   شطرنج و منچ اول دیالوگِ انتخابِ حالت را می‌آورند (مثل بازیِ نقاشی). */
function arenaLaunchGame(id) {
  if (id === 'chess' || id === 'chess3d') return openChessPicker();
  if (id === 'ludo' || id === 'manch') return openLudoPicker();
  if (id === 'billiards') return openBilliardsPicker();
  if (hostedGameUrl(id)) return openHostedGame(id);
  return openLocalGame(id);
}
window.arenaLaunchGame = arenaLaunchGame;

/* ===== انتخاب‌گرِ حالتِ بازی‌های سه‌بعدی (شطرنج و منچ) =====
   کاربر گفت کارتِ شطرنج/منچ موقع کلیک، مثل بازی نقاشی، دیالوگِ «دو نفره یا با ربات»
   بیاورد. یک تابعِ واحد است تا ظاهر و رفتار هر دو یکسان باشد؛ ورودی‌ها به‌صورت
   ?mode=bot|online&count=2|4 به صفحهٔ مستقل می‌روند و همان‌جا مستقیم شروع می‌شوند. */
function _g3dPicker(cfg) {
  document.getElementById('g3d-mode-modal')?.remove();
  const fa = n => Number(n || 0).toLocaleString('fa-IR');
  const gems = (currentUser && currentUser.gems) || 0;
  const ov = document.createElement('div');
  ov.id = 'g3d-mode-modal';
  ov.className = 'g-dlg';
  ov.setAttribute('role', 'dialog');
  ov.setAttribute('aria-modal', 'true');
  ov.setAttribute('aria-label', cfg.title);
  ov.innerHTML = cfg.html(fa, gems);
  document.body.appendChild(ov);
  const close = () => ov.remove();
  ov.querySelectorAll('[data-g3d-close]').forEach(b => { b.onclick = close; });
  ov.onclick = e => { if (e.target === ov) close(); };
  ov.querySelectorAll('[data-g3d-go]').forEach(b => {
    b.onclick = () => {
      const extra = cfg.params ? cfg.params(ov) : '';
      const origin = ['chat','private'].includes(cfg.source) ? '&source=' + cfg.source : '';
      close(); openHostedGame(cfg.id, b.getAttribute('data-g3d-go') + origin + extra);
    };
  });
  ov.onkeydown = e => { if (e.key === 'Escape') close(); };
  ov.querySelector('[data-g3d-go], [data-g3d-close]')?.focus();
  return ov;
}

function openChessPicker(source) {
  return _g3dPicker({
    id: 'chess',
    source,
    title: 'شطرنج سه‌بعدی',
    html: () =>
      '<div class="g-card" style="--a:#c98fff;--b:#7a3ae0;--e:#3f1d93;--gl:rgba(140,70,230,.5);--t:#fff">' +
        '<button type="button" class="g-x" data-g3d-close aria-label="بستن"><svg viewBox="0 0 24 24"><path d="M5 5l14 14M19 5L5 19" stroke="currentColor" stroke-width="4" stroke-linecap="round"/></svg></button>' +
        '<div class="g-dico"><div class="g-dsvg">' + sourceGameArt('chess') + '</div></div>' +
        '<h3 class="g-dt">شطرنج سه‌بعدی</h3>' +
        '<div class="g-rules"><small>حالت بازی</small>' +
          '<p>دوئلِ آنلاینِ دو نفره با ورودی و جایزهٔ بلک‌جم، یا تمرینِ رایگان با سه سطح ربات.</p>' +
        '</div>' +
        '<button type="button" class="g-more g-start" data-g3d-go="mode=online"><svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z" fill="currentColor"/></svg><span>دوئل آنلاین (۲ نفره)</span></button>' +
        '<button type="button" class="g-more g-start" data-g3d-go="mode=bot" style="margin-top:8px;filter:hue-rotate(40deg)"><svg viewBox="0 0 24 24"><path d="M12 2a5 5 0 015 5v3a5 5 0 01-10 0V7a5 5 0 015-5zm-7 18a7 7 0 0114 0z" fill="currentColor"/></svg><span>بازی با ربات (رایگان)</span></button>' +
      '</div>'
  });
}
window.openChessPicker = openChessPicker;

function openLudoPicker(source) {
  return _g3dPicker({
    id: 'ludo',
    source,
    title: 'منچ سه‌بعدی',
    html: () =>
      '<div class="g-card" style="--a:#ff9d5c;--b:#e2620f;--e:#7c2d12;--gl:rgba(234,88,12,.45);--t:#fff">' +
        '<button type="button" class="g-x" data-g3d-close aria-label="بستن"><svg viewBox="0 0 24 24"><path d="M5 5l14 14M19 5L5 19" stroke="currentColor" stroke-width="4" stroke-linecap="round"/></svg></button>' +
        '<div class="g-dico"><div class="g-dsvg">' + sourceGameArt('ludo') + '</div></div>' +
        '<h3 class="g-dt">منچ سه‌بعدی</h3>' +
        '<div class="g-rules"><small>حالت بازی</small>' +
          '<p>۲ یا ۴ نفره با تاسِ سه‌بعدی — آنلاین با بازیکنانِ واقعی یا تمرین با ربات.</p>' +
        '</div>' +
        '<button type="button" class="g-more g-start" data-g3d-go="mode=online&count=2"><svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z" fill="currentColor"/></svg><span>۲ نفره آنلاین</span></button>' +
        '<button type="button" class="g-more g-start" data-g3d-go="mode=online&count=4" style="margin-top:8px"><svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z" fill="currentColor"/></svg><span>۴ نفره آنلاین</span></button>' +
        '<button type="button" class="g-more g-start" data-g3d-go="mode=bot&count=4" style="margin-top:8px;filter:hue-rotate(40deg)"><svg viewBox="0 0 24 24"><path d="M12 2a5 5 0 015 5v3a5 5 0 01-10 0V7a5 5 0 015-5zm-7 18a7 7 0 0114 0z" fill="currentColor"/></svg><span>بازی با ربات (۴ نفره)</span></button>' +
      '</div>'
  });
}
window.openLudoPicker = openLudoPicker;

function openBilliardsPicker(source) {
  const previous = (() => { try { return JSON.parse(localStorage.getItem('b8prefs')) || {}; } catch (_) { return {}; } })();
  return _g3dPicker({ id:'billiards', source, title:'بیلیارد هشت توپ',
    params(view) {
      const d = new FormData(view.querySelector('form'));
      return '&' + new URLSearchParams(d);
    },
    html: () => {
      const options = (items, selected) => items.map(([key,label]) => `<option value="${key}" ${key === selected ? ' selected' : ''}>${label}</option>`).join('');
      return `<div class="g-card bb-pool-picker" style="--a:#57dfcb;--b:#15877e;--e:#124050;--gl:rgba(40,194,172,.4);--t:#fff">
        <button type="button" class="g-x" data-g3d-close aria-label="بستن">×</button>
        <div class="g-dico"><div class="g-dsvg">${sourceGameArt('billiards')}</div></div><h3 class="g-dt">بیلیارد هشت توپ</h3>
        <div class="g-rules"><small>دوئل آنلاین یا تمرین با ربات</small><p>ورودی آنلاین: ۲ بلک جم • جایزهٔ برنده: ۴ بلک جم</p></div>
        <form class="bb-pool-prefs">
          <label>میز<select name="table">${options([['tournament','آبی تورنمنت'],['classic','سبز کلاسیک'],['burgundy','شرابی سلطنتی']], previous.table)}</select></label>
          <label>چوب<select name="cue">${options([['maple_gold','افرا و طلا'],['carbon_neon','کربن نئونی'],['crimson_dragon','اژدهای سرخ']], previous.cue)}</select></label>
          <label>سطح ربات<select name="difficulty">${options([['medium','متوسط'],['easy','آسان'],['hard','سخت']],previous.difficulty)}</select></label>
        </form>
        <button type="button" class="g-more g-start" data-g3d-go="mode=online">دوئل آنلاین</button>
        <button type="button" class="g-more g-start" data-g3d-go="mode=bot">بازی با ربات (رایگان)</button></div>`;
    }
  });
}
window.openBilliardsPicker = openBilliardsPicker;
window.addEventListener('message', e => {
  const layer = $('voice-hosted-game');
  if (layer && e.origin === location.origin && e.source === layer.querySelector('iframe')?.contentWindow && e.data === 'bb-game-exit') layer.remove();
});
function renderArena() {
  const feat = $('arena-featured-games');
  if (feat) feat.innerHTML = ARENA_FEATURED_MODES.map(f => _featuredCardHtml(f)).join('');
  const games = $('arena-games'), online = $('arena-online-list');
  if (!games || !online) return;
  games.innerHTML = LOCAL_ARENA_GAMES.map(g => _arenaCardHtml(g, false)).join('');
  online.innerHTML = LOCAL_ARENA_ONLINE.map(g => _arenaCardHtml(g, true)).join('');
  initGameChips();
  if (initGameChips.refresh) initGameChips.refresh();
}
window.renderArena = renderArena;
function openArena(focusMode) {
  /* صفحهٔ «میدان نبرد» حذف شد — به playboard برمی‌گردیم. */
  goto('playboard');
  if (focusMode) {
    setTimeout(() => {
      const target = document.querySelector(`#page-arena [data-arena-mode="${focusMode}"], #page-arena [data-game-id="${focusMode}"]`);
      if (target) {
        document.querySelectorAll('#page-arena .gc2-card.is-arena-focus').forEach(el => el.classList.remove('is-arena-focus'));
        target.classList.add('is-arena-focus');
        try { target.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) {}
      }
    }, 80);
  }
}
window.openArena = openArena;

/* منطق اسلایدر سه‌بعدی کمانی پلی‌بورد */
let _pbSlideIdx = 0;
let _pbDragStartX = null;
let _pbDragDeltaX = 0;
let _pbDragged = false;

function _hydrateDominoScenes() {
  document.querySelectorAll('[data-domino-scene]').forEach(box => {
    if (box.querySelector('.domino-scene-svg')) return;
    const svg = dominoSceneSvg(box.dataset.dominoScene);
    if (svg) {
      box.insertAdjacentHTML('afterbegin', svg);
      box.classList.add('has-domino-svg');
    }
  });
}

function setPbSlide(idx) {
  const cards = document.querySelectorAll('#pb-slider-track .gc2-card[data-slide-idx]');
  const N = cards.length;
  if (!N) return;
  _pbSlideIdx = ((idx % N) + N) % N;
  cards.forEach((card, i) => {
    card.classList.remove('is-center', 'is-right', 'is-left', 'is-back');
    const diff = (i - _pbSlideIdx + N) % N;
    if (diff === 0) card.classList.add('is-center');
    else if (diff === 1) card.classList.add('is-right');
    else if (diff === N - 1) card.classList.add('is-left');
    else card.classList.add('is-back');
  });
  document.querySelectorAll('#pb-slider-dots .pb-slider-dot').forEach((dot, i) => {
    dot.classList.toggle('active', i === _pbSlideIdx);
  });
}
window.setPbSlide = setPbSlide;

function stepPbSlider(dir) {
  setPbSlide(_pbSlideIdx + (dir || 1));
}
window.stepPbSlider = stepPbSlider;

function handlePbSlideClick(ev, idx, mode) {
  if (_pbDragged) {
    _pbDragged = false;
    return;
  }
  if (idx !== _pbSlideIdx) {
    setPbSlide(idx);
  }
  /* این کارت‌ها حالت‌های واقعیِ بازی‌اند، پس روی همان دیالوگِ حالت می‌روند — نه به arena.
     (در پروژهٔ طراحی arena صدا زده می‌شد چون آن کارت‌ها تمرینی بودند.) */
  showGameModeDetail(mode);
}
window.handlePbSlideClick = handlePbSlideClick;

function initPbSlider() {
  _hydrateDominoScenes();
  setPbSlide(_pbSlideIdx);
  const stage = $('pb-slider-stage');
  if (!stage || stage._pbBound) return;
  stage._pbBound = true;

  const onStart = x => {
    _pbDragStartX = x;
    _pbDragDeltaX = 0;
    _pbDragged = false;
  };
  const onMove = x => {
    if (_pbDragStartX === null) return;
    _pbDragDeltaX = x - _pbDragStartX;
    if (Math.abs(_pbDragDeltaX) > 14) _pbDragged = true;
  };
  const onEnd = () => {
    if (_pbDragStartX === null) return;
    const dx = _pbDragDeltaX;
    _pbDragStartX = null;
    _pbDragDeltaX = 0;
    if (Math.abs(dx) > 36) {
      stepPbSlider(dx > 0 ? -1 : 1);
      setTimeout(() => { _pbDragged = false; }, 60);
    } else {
      _pbDragged = false;
    }
  };

  stage.addEventListener('touchstart', e => {
    if (e.touches && e.touches.length === 1) onStart(e.touches[0].clientX);
  }, { passive: true });
  stage.addEventListener('touchmove', e => {
    if (e.touches && e.touches.length === 1) onMove(e.touches[0].clientX);
  }, { passive: true });
  stage.addEventListener('touchend', onEnd, { passive: true });

  stage.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch') return;
    onStart(e.clientX);
  });
  stage.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch') return;
    onMove(e.clientX);
  });
  stage.addEventListener('pointerup', e => {
    if (e.pointerType === 'touch') return;
    onEnd();
  });
}
window.initPbSlider = initPbSlider;
initPbSlider();

/* دستهٔ بیست‌ویکم: تمایل سه‌بعدی کارتهای «بازی‌های آنلاین». روی موبایل فقط حالتِ
   فشردهشدن (:active) فعال است؛ تمایل فقط برای pointer ماوس اعمال می‌شود. */
if (typeof document !== 'undefined' && !window._gTilesBound) {
  window._gTilesBound = true;
  document.querySelectorAll('.g-tile').forEach(function (t) {
    t.addEventListener('pointermove', function (e) {
      if (e.pointerType !== 'mouse') return;
      var r = t.getBoundingClientRect();
      t.style.setProperty('--ry', ((e.clientX - r.left) / r.width - .5) * 12 + 'deg');
      t.style.setProperty('--rx', (.5 - (e.clientY - r.top) / r.height) * 12 + 'deg');
    });
    t.addEventListener('pointerleave', function () {
      t.style.removeProperty('--rx'); t.style.removeProperty('--ry');
    });
  });
}

/* تایمر زندهٔ معکوس کارتهای gc2 */
if (!window._gc2TimerInterval) {
  window._gc2TimerInterval = setInterval(() => {
    document.querySelectorAll('.gc2-timer-txt[data-countdown]').forEach(el => {
      let sec = parseInt(el.getAttribute('data-countdown'), 10);
      if (isNaN(sec) || sec <= 0) sec = 72000;
      else sec -= 1;
      el.setAttribute('data-countdown', String(sec));
      el.textContent = 'تا پایان: ' + _formatFaTimer(sec);
    });
  }, 1000);
}

function closeLocalGame() {
  _localClearTimers(); _localGame = null;
  const ov = $('arena-game-overlay');
  if (ov) { ov.hidden = true; ov.classList.remove('on'); }
  if (currentPage !== 'arena') goto('playboard');
}
window.closeLocalGame = closeLocalGame;
function openLocalGame(id) {
  const g = _localGameDef(id); if (!g) return;
  if (currentPage !== 'arena') goto('playboard');
  _localClearTimers();
  _localGame = { id, def:g, state:{} };
  const ov = $('arena-game-overlay'); if (!ov) return;
  const title = $('arena-game-title'), sub = $('arena-game-sub'), art = $('arena-game-art');
  if (title) title.textContent = g.title;
  if (sub) sub.textContent = g.sub + ' · تمرینی رایگان — بدون تغییر سکه و جم';
  if (art) { art.className = 'arena-game-art-source'; art.innerHTML = sourceGameArt(g.id); }
  ov.hidden = false; ov.classList.add('on');
  try { history.pushState({ page:'arena', localGame:id }, '', '#arena-' + id); } catch (_) {}
  resetLocalGame();
}
window.openLocalGame = openLocalGame;
function resetLocalGame() {
  if (!_localGame) return;
  _localClearTimers(); _localGame.state = {};
  const b = $('arena-game-board'), s = $('arena-game-status');
  if (!b || !s) return;
  s.textContent = 'تمرینی و رایگان — نتیجه روی حساب شما اثر ندارد.';
  b.innerHTML = '';
  document.querySelector('.source-game-result')?.remove();
  const fn = { doz:renderLocalDoz, hoosh:renderLocalHoosh, rang:renderLocalRang, toop:renderLocalToop,
    nokte:renderLocalNokte, marpele:renderLocalMarpele, tank:renderLocalTank, gol:renderLocalGol }[_localGame.id];
  if (fn) fn(b, s);
}
window.resetLocalGame = resetLocalGame;
function _localFinish(msg, won, draw) {
  const st=$('arena-game-status'); if(st) st.textContent=msg;
  const sheet=$('arena-game-sheet'); if(!sheet || sheet.querySelector('.source-game-result')) return;
  const ov=document.createElement('div'); ov.className='source-game-result';
  const icon=draw?'🤝':won?'🏆':'💀'; const title=draw?'مساوی شدی!':won?'بردی!':'پوچ!';
  const text=draw?'جایزه‌ای در کار نیست':won?'این فقط یک بازی تمرینی رایگان است':'دفعه بعد شانس بیشتری داری';
  ov.innerHTML='<div class="source-game-result-card"><span class="source-result-icon">'+icon+'</span><h2>'+title+'</h2><p>'+text+'</p><div><button type="button" class="source-game-primary">بازی دوباره</button><button type="button" class="source-result-back">بازگشت به میدان</button></div></div>';
  ov.querySelector('.source-game-primary').onclick=()=>{ov.remove();resetLocalGame();};
  ov.querySelector('.source-result-back').onclick=()=>{ov.remove();closeLocalGame();};
  sheet.appendChild(ov);
}
function renderLocalDoz(b, s) {
  const st = _localGame.state;
  st.cells = Array(9).fill(null); st.turn = 'O'; st.done = false;
  const wins = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
  const outcome = () => { const line=wins.find(x=>st.cells[x[0]]&&st.cells[x[0]]===st.cells[x[1]]&&st.cells[x[1]]===st.cells[x[2]]); return line ? {value:st.cells[line[0]],line} : st.cells.every(Boolean) ? {value:'draw',line:[]} : null; };
  const mark = v => v === 'O' ? '<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="17" fill="none" stroke="#38bdf8" stroke-width="7" stroke-linecap="round"/></svg>' : '<svg viewBox="0 0 48 48" aria-hidden="true"><g stroke="#f87171" stroke-width="7" stroke-linecap="round"><path d="M12 12l24 24M36 12L12 36"/></g></svg>';
  const grid=document.createElement('div'); grid.className='source-doz-grid'; b.appendChild(grid);
  const paint=()=>{ const o=outcome(); s.textContent=st.done?'':(st.turn==='O'?'نوبت تو — بذار':'حریف داره فکر می‌کنه…'); grid.querySelectorAll('button').forEach((x,i)=>{x.innerHTML=st.cells[i]?mark(st.cells[i]):'';x.disabled=!!st.cells[i]||!!o||st.turn!=='O';x.classList.toggle('winner',!!o?.line.includes(i));}); };
  const minimax=(cells,turn)=>{ const o=(()=>{const line=wins.find(x=>cells[x[0]]&&cells[x[0]]===cells[x[1]]&&cells[x[1]]===cells[x[2]]);return line?cells[line[0]]:cells.every(Boolean)?'draw':''})(); if(o==='X')return 10;if(o==='O')return -10;if(o==='draw')return 0;const moves=[];cells.forEach((v,i)=>{if(v)return;const c=cells.slice();c[i]=turn;moves.push({i,score:minimax(c,turn==='X'?'O':'X')});});return turn==='X'?Math.max(...moves.map(x=>x.score)):Math.min(...moves.map(x=>x.score));};
  const ai=()=>{if(st.done||st.turn!=='X')return;const empty=st.cells.map((v,i)=>v?null:i).filter(v=>v!==null);if(!empty.length)return;let best=-Infinity,choices=[];for(const i of empty){const c=st.cells.slice();c[i]='X';const score=minimax(c,'O');if(score>best){best=score;choices=[i];}else if(score===best)choices.push(i);}const i=Math.random()<.75?choices[Math.floor(Math.random()*choices.length)]:empty[Math.floor(Math.random()*empty.length)];st.cells[i]='X';st.turn='O';const o=outcome();if(o){st.done=true;_localFinish(o.value==='draw'?'مساوی شد!':'حریف برد!',false,o.value==='draw');}paint();};
  for(let i=0;i<9;i++){const x=document.createElement('button');x.type='button';x.setAttribute('aria-label','خانه '+(i+1));x.onclick=()=>{if(st.done||st.turn!=='O'||st.cells[i])return;st.cells[i]='O';st.turn='X';const o=outcome();if(o){st.done=true;_localFinish(o.value==='draw'?'مساوی شدی!':'بردی! 🎉',o.value==='O',o.value==='draw');paint();return;}paint();_localLater(ai,550);};grid.appendChild(x);} paint();
}
function renderLocalHoosh(b,s){
  const st=_localGame.state; const syms=['🎯','🍒','⚡','🌟','🔮','🚀','🎮','💎']; const cards=[]; syms.forEach((sym,i)=>{cards.push({id:i*2,sym,flipped:false,matched:false});cards.push({id:i*2+1,sym,flipped:false,matched:false});});for(let i=cards.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[cards[i],cards[j]]=[cards[j],cards[i]];}st.cards=cards;st.open=[];st.moves=0;st.lock=false;st.done=false;
  const wrap=document.createElement('div');wrap.className='source-memory-wrap';const head=document.createElement('div');head.className='source-memory-head';const grid=document.createElement('div');grid.className='source-memory-grid';wrap.append(head,grid);b.appendChild(wrap);
  const paint=()=>{head.textContent='جفت‌های پیدا شده: '+cards.filter(x=>x.matched).length/2+' از ۸ · حرکت: '+st.moves;grid.innerHTML='';cards.forEach(card=>{const x=document.createElement('button');x.type='button';x.className='flip-card press';x.setAttribute('aria-label','کارت حافظه');x.innerHTML='<span class="flip-inner '+(card.flipped||card.matched?'flipped':'')+'"><span class="flip-face source-memory-back">؟</span><span class="flip-face source-memory-front '+(card.matched?'matched':'')+'">'+card.sym+'</span></span>';x.onclick=()=>flip(card.id);grid.appendChild(x);});};
  const flip=id=>{if(st.lock||st.done)return;const card=cards.find(x=>x.id===id);if(!card||card.flipped||card.matched)return;card.flipped=true;st.open.push(id);paint();if(st.open.length!==2)return;st.moves++;const a=cards.find(x=>x.id===st.open[0]),c=cards.find(x=>x.id===st.open[1]);if(a.sym===c.sym){a.matched=c.matched=true;st.open=[];if(cards.every(x=>x.matched)){st.done=true;_localLater(()=>_localFinish('همهٔ جفت‌ها را پیدا کردی! 🎉',true,false),800);}paint();}else{st.lock=true;_localLater(()=>{a.flipped=c.flipped=false;st.open=[];st.lock=false;paint();},750);}};
  paint();
}
function renderLocalRang(b,s){
  const colors=[['red','#f87171'],['blue','#60a5fa'],['green','#4ade80'],['yellow','#facc15'],['purple','#c084fc'],['orange','#fb923c']];const st=_localGame.state;st.secret=colors.map(x=>x[0]).sort(()=>Math.random()-.5).slice(0,4);st.guess=[];st.history=[];st.done=false;st.attempts=8;
  const wrap=document.createElement('div');wrap.className='source-rang-wrap';const hint=document.createElement('p');hint.className='source-game-hint';const slots=document.createElement('div');slots.className='source-rang-slots';const picks=document.createElement('div');picks.className='source-rang-picks';const submit=document.createElement('button');submit.className='source-game-primary';submit.type='button';submit.textContent='ثبت حدس';const history=document.createElement('div');history.className='source-rang-history';wrap.append(hint,slots,picks,submit,history);b.appendChild(wrap);
  const paint=()=>{hint.textContent=st.done?'':st.attempts+' فرصت مانده — رمز ۴ رنگه را حدس بزن';slots.innerHTML='';for(let i=0;i<4;i++){const q=document.createElement('button');q.type='button';q.className='source-rang-slot';q.innerHTML=st.guess[i]?'<span style="background:'+colors.find(x=>x[0]===st.guess[i])[1]+'"></span>':'؟';q.onclick=()=>{st.guess[i]=null;paint();};slots.appendChild(q);}picks.innerHTML='';colors.forEach(([id,hex])=>{const q=document.createElement('button');q.type='button';q.style.background=hex;q.setAttribute('aria-label','رنگ '+id);q.onclick=()=>{const i=st.guess.indexOf(null);if(i>=0)st.guess[i]=id;else if(st.guess.length<4)st.guess.push(id);paint();};picks.appendChild(q);});history.innerHTML=st.history.slice().reverse().map((h,i)=>'<div class="source-rang-row"><span>'+ (st.history.length-i)+'</span><div>'+h.guess.map(x=>'<i style="background:'+colors.find(c=>c[0]===x)[1]+'"></i>').join('')+'</div><b>'+('●'.repeat(h.black)+'○'.repeat(h.white))+'</b></div>').join('');submit.disabled=st.guess.length!==4||st.done;};
  submit.onclick=()=>{if(st.done||st.guess.length!==4)return;let black=0,remaining=[],secret=[];for(let i=0;i<4;i++)if(st.guess[i]===st.secret[i])black++;else{remaining.push(st.guess[i]);secret.push(st.secret[i]);}let white=0;remaining.forEach(x=>{const i=secret.indexOf(x);if(i>=0){white++;secret.splice(i,1);}});st.history.push({guess:st.guess.slice(),black,white});st.attempts--;st.guess=[];if(black===4){st.done=true;_localFinish('رمز را شکستی! 🎉',true,false);}else if(st.attempts<=0){st.done=true;_localFinish('فرصت‌ها تمام شد.',false,false);}paint();};paint();
}
function renderLocalToop(b,s){
  const st=_localGame.state;st.order=[0,1,2];st.ball=Math.floor(Math.random()*3);st.phase='show';st.picked=null;st.done=false;const wrap=document.createElement('div');wrap.className='source-toop-wrap';const hint=document.createElement('p');hint.className='source-game-hint';const stage=document.createElement('div');stage.className='source-toop-stage';wrap.append(hint,stage);b.appendChild(wrap);
  const cup=()=>'<svg viewBox="0 0 88 100" aria-hidden="true"><defs><linearGradient id="toop-cup-'+Math.random().toString(36).slice(2)+'" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fcd34d"/><stop offset=".5" stop-color="#f59e0b"/><stop offset="1" stop-color="#b45309"/></linearGradient></defs><path d="M8 12l8 80h56l8-80z" fill="#f59e0b"/><ellipse cx="44" cy="12" rx="36" ry="7" fill="#d97706"/><ellipse cx="44" cy="12" rx="27" ry="4.5" fill="#92400e"/><ellipse cx="28" cy="46" rx="5" ry="16" fill="#fff" opacity=".22"/></svg>';
  const paint=()=>{hint.textContent=st.phase==='show'?'توپ کجاست؟ یادش باش…':st.phase==='shuffle'?'دارم می‌زنم… مراقب باش! 👀':st.phase==='pick'?'حالا کدوم لیوان؟':st.picked===st.ball?'درست گفتی! 🎉':'لیوان اشتباه بود!';stage.innerHTML='';for(let slot=0;slot<3;slot++){const i=st.order[slot],q=document.createElement('button');q.type='button';q.className='source-cup';q.style.left=(slot*108+4)+'px';q.innerHTML=(st.picked===i&&i===st.ball?'<span class="source-ball"></span>':'')+cup();q.disabled=st.phase!=='pick';q.onclick=()=>{if(st.phase!=='pick')return;st.picked=i;st.phase='done';paint();_localLater(()=>{st.done=true;_localFinish(i===st.ball?'پیداش کردی! 🎉':'این یکی نبود.',i===st.ball,false);},900);};stage.appendChild(q);}};
  const shuffle=step=>{if(!_localGame||st.phase!=='shuffle')return;if(step>=7){st.phase='pick';paint();return;}let a=Math.floor(Math.random()*3),c=Math.floor(Math.random()*3);if(a===c)c=(c+1)%3;[st.order[a],st.order[c]]=[st.order[c],st.order[a]];paint();_localLater(()=>shuffle(step+1),340);};paint();_localLater(()=>{st.phase='shuffle';paint();shuffle(0);},1400);
}
function renderLocalNokte(b,s){
  const st=_localGame.state;const N=4,edges={};const boxes={};st.turn='P';st.done=false;const key=(a,b)=>a+'-'+b;const all=[];for(let r=0;r<=N;r++)for(let c=0;c<N;c++)all.push({k:'h-'+r+'-'+c,x1:c,y1:r,x2:c+1,y2:r});for(let r=0;r<N;r++)for(let c=0;c<=N;c++)all.push({k:'v-'+r+'-'+c,x1:c,y1:r,x2:c,y2:r+1});const wrap=document.createElement('div');wrap.className='source-nokte-wrap';const score=document.createElement('div');score.className='source-nokte-score';const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 284 284');svg.classList.add('source-nokte-svg');wrap.append(score,svg);b.appendChild(wrap);
  const close=(ed)=>{const [kind,r,c]=ed.split('-');let got=0;if(kind==='h'){if(r>0&&boxes[r-1+'-'+c]===undefined&&edges['v-'+(r-1)+'-'+c]&&edges['v-'+(r-1)+'-'+(c+1)]&&edges['h-'+r+'-'+c]&&edges['h-'+(r-1)+'-'+c]===undefined){boxes[(r-1)+'-'+c]=st.turn;got++;}if(r<N&&boxes[r+'-'+c]===undefined&&edges['v-'+r+'-'+c]&&edges['v-'+r+'-'+(c+1)]&&edges['h-'+r+'-'+c]&&edges['h-'+(r+1)+'-'+c]===undefined){boxes[r+'-'+c]=st.turn;got++;}}else{if(c>0&&boxes[r+'-'+(c-1)]===undefined&&edges['h-'+r+'-'+(c-1)]&&edges['h-'+(r+1)+'-'+(c-1)]&&edges['v-'+r+'-'+c]&&edges['v-'+r+'-'+(c-1)]===undefined){boxes[r+'-'+(c-1)]=st.turn;got++;}if(c<N&&boxes[r+'-'+c]===undefined&&edges['h-'+r+'-'+c]&&edges['h-'+(r+1)+'-'+c]&&edges['v-'+r+'-'+c]&&edges['v-'+r+'-'+(c+1)]===undefined){boxes[r+'-'+c]=st.turn;got++;}}return got;};
  // The compact board uses one owner per edge and checks completed cells after each move.
  const completed=(ed)=>{const [kind,r,c]=ed.split('-').map((x,i)=>i?Number(x):x);let got=0;for(let rr=0;rr<N;rr++)for(let cc=0;cc<N;cc++){const e=['h-'+rr+'-'+cc,'h-'+(rr+1)+'-'+cc,'v-'+rr+'-'+cc,'v-'+rr+'-'+(cc+1)];if(e.includes(ed)&&!boxes[rr+'-'+cc]&&e.every(x=>edges[x])){boxes[rr+'-'+cc]=st.turn;got++;}}return got;};
  const paint=()=>{score.innerHTML='<span>تو: '+Object.values(boxes).filter(x=>x==='P').length+'</span><span>حریف: '+Object.values(boxes).filter(x=>x==='A').length+'</span>';svg.innerHTML='';for(let r=0;r<N;r++)for(let c=0;c<N;c++)if(boxes[r+'-'+c]){const z=document.createElementNS('http://www.w3.org/2000/svg','rect');z.setAttribute('x',c*58+4);z.setAttribute('y',r*58+4);z.setAttribute('width',50);z.setAttribute('height',50);z.setAttribute('rx',10);z.setAttribute('fill',boxes[r+'-'+c]==='P'?'rgba(34,211,238,.32)':'rgba(248,113,113,.32)');svg.appendChild(z);}for(let r=0;r<=N;r++)for(let c=0;c<=N;c++){const d=document.createElementNS('http://www.w3.org/2000/svg','circle');d.setAttribute('cx',c*58+26);d.setAttribute('cy',r*58+26);d.setAttribute('r',4.5);d.setAttribute('fill','#fff');svg.appendChild(d);}all.forEach(ed=>{const l=document.createElementNS('http://www.w3.org/2000/svg','line');l.dataset.edge=ed.k;l.setAttribute('x1',ed.x1*58+26);l.setAttribute('y1',ed.y1*58+26);l.setAttribute('x2',ed.x2*58+26);l.setAttribute('y2',ed.y2*58+26);l.setAttribute('stroke',edges[ed.k]?(edges[ed.k]==='P'?'#22d3ee':'#f87171'):'rgba(255,255,255,.12)');l.setAttribute('stroke-width',edges[ed.k]?6:2.5);l.setAttribute('stroke-linecap','round');if(!edges[ed.k]){l.style.cursor='pointer';l.addEventListener('click',()=>move(ed.k));}svg.appendChild(l);});};
  const finish=()=>{if(Object.keys(boxes).length===N*N){const p=Object.values(boxes).filter(x=>x==='P').length,a=Object.values(boxes).filter(x=>x==='A').length;st.done=true;_localFinish(p>a?'همه خانه‌ها مال تو شد! 🎉':p===a?'مساوی شد!':'حریف بیشتر گرفت!',p>a,p===a);return true;}return false;};
  const move=ed=>{if(st.done||st.turn!=='P'||edges[ed])return;edges[ed]='P';const got=completed(ed);paint();if(finish())return;if(!got){st.turn='A';_localLater(ai,650);}};
  const ai=()=>{if(st.done)return;const open=all.filter(x=>!edges[x.k]);if(!open.length)return;let pick=open.find(x=>{const copy={...edges,[x.k]:'A'};return false;})||open[Math.floor(Math.random()*open.length)];edges[pick.k]='A';const got=completed(pick.k);paint();if(finish())return;if(!got){st.turn='P';}};paint();
}
function renderLocalMarpele(b,s){
  const st=_localGame.state;st.p=1;st.a=1;st.busy=false;st.done=false;const ladders={4:25,13:46,33:49,42:63,50:69,62:81,74:92},snakes={27:5,40:3,43:18,54:31,66:45,76:58,89:53,99:41};const wrap=document.createElement('div');wrap.className='source-marpele-wrap';const status=document.createElement('p');status.className='source-game-hint';const board=document.createElement('div');board.className='source-marpele-board';const roll=document.createElement('button');roll.type='button';roll.className='source-game-primary';roll.textContent='تاس بنداز!';wrap.append(status,board,roll);b.appendChild(wrap);const cell=i=>{const row=Math.floor((i-1)/10),col=row%2?(9-(i-1)%10):(i-1)%10;return {row,col};};const paint=()=>{board.innerHTML='';for(let i=100;i>=1;i--){const q=document.createElement('span');q.textContent=i;q.className=((i+Math.floor((i-1)/10))%2?'alt':'');const p=cell(i);q.style.gridRow=(10-p.row);q.style.gridColumn=(p.col+1);if(st.p===i)q.innerHTML+='<i class="player-p"></i>';if(st.a===i)q.innerHTML+='<i class="player-a"></i>';board.appendChild(q);}status.textContent=st.busy?'در حال حرکت…':st.done?'': 'نوبت تو — تاس بنداز!';};const move=async(who,d)=>{let pos=who==='p'?st.p:st.a;for(let i=0;i<d&&pos<100;i++){pos++;if(who==='p')st.p=pos;else st.a=pos;paint();await new Promise(r=>_localLater(r,90));}const jump=ladders[pos]||snakes[pos];if(jump){await new Promise(r=>_localLater(r,220));pos=jump;if(who==='p')st.p=pos;else st.a=pos;paint();}return pos;};const ai=async()=>{const d=1+Math.floor(Math.random()*6);await move('a',d);if(st.a>=100){st.done=true;roll.disabled=true;_localFinish('حریف زودتر رسید!',false,false);}else{st.busy=false;roll.disabled=false;paint();}};roll.onclick=async()=>{if(st.busy||st.done)return;st.busy=true;roll.disabled=true;const d=1+Math.floor(Math.random()*6);status.textContent='تاس: '+d;await move('p',d);if(st.p>=100){st.done=true;_localFinish('به ۱۰۰ رسیدی! 🎉',true,false);return;}if(snakes[st.p])status.textContent='آخ! مار خوردت 😱';else if(ladders[st.p])status.textContent='نردبان! برو بالا 🚀';await new Promise(r=>_localLater(r,900));status.textContent='نوبت حریف…';await ai();};paint();
}
function renderLocalTank(b,s){
  const st=_localGame.state;st.hp={p:100,e:100};st.turn='p';st.wind=Math.random()*8-4;st.done=false;const wrap=document.createElement('div');wrap.className='source-tank-wrap';const hp=document.createElement('div');hp.className='source-tank-hp';hp.innerHTML='<span>تو <i></i></span><b>باد '+(st.wind>0?'→':'←')+' '+Math.abs(st.wind).toFixed(1)+'</b><span>حریف <i></i></span>';const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 600 320');svg.classList.add('source-tank-svg');const controls=document.createElement('div');controls.className='source-tank-controls';controls.innerHTML='<label>زاویه <output>50°</output><input type="range" min="15" max="80" value="50"></label><label>قدرت <output>65</output><input type="range" min="25" max="100" value="65"></label><button type="button">🔥 شلیک!</button>';wrap.append(hp,svg,controls);b.appendChild(wrap);const angle=controls.querySelectorAll('input')[0],power=controls.querySelectorAll('input')[1],go=controls.querySelector('button');angle.oninput=()=>controls.querySelectorAll('output')[0].textContent=angle.value+'°';power.oninput=()=>controls.querySelectorAll('output')[1].textContent=power.value;const terrain=x=>240+30*Math.sin(Math.PI*x/600);const draw=shot=>{svg.innerHTML='<defs><linearGradient id="source-tank-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#312e81"/><stop offset="1" stop-color="#7f1d1d"/></linearGradient></defs><rect width="600" height="320" fill="url(#source-tank-sky)"/><path d="M0 240 '+Array.from({length:31},(_,i)=>'L'+(i*20)+' '+terrain(i*20).toFixed(1)).join(' ')+' L600 320 L0 320Z" fill="#44403c"/><g class="tank-player" transform="translate(80 '+(terrain(80)-4)+')"><circle cx="-14" cy="-4" r="7" fill="#1c1917"/><circle cx="0" cy="-2" r="8" fill="#1c1917"/><circle cx="14" cy="-4" r="7" fill="#1c1917"/><rect x="-22" y="-14" width="44" height="14" rx="5" fill="#ef4444"/><circle cx="0" cy="-16" r="7" fill="#f87171"/></g><g transform="translate(520 '+(terrain(520)-4)+')"><circle cx="-14" cy="-4" r="7" fill="#1c1917"/><circle cx="0" cy="-2" r="8" fill="#1c1917"/><circle cx="14" cy="-4" r="7" fill="#1c1917"/><rect x="-22" y="-14" width="44" height="14" rx="5" fill="#3b82f6"/><circle cx="0" cy="-16" r="7" fill="#60a5fa"/></g>';if(shot)svg.innerHTML+='<circle cx="'+shot.x+'" cy="'+shot.y+'" r="6" fill="#fde68a"/>';hp.querySelectorAll('i')[0].style.width=st.hp.p+'%';hp.querySelectorAll('i')[1].style.width=st.hp.e+'%';};const fire=(who,a,p)=>{const start=who==='p'?80:520,dir=who==='p'?1:-1,rad=a*Math.PI/180;let x=start+dir*28*Math.cos(rad),y=terrain(start)-18-Math.sin(rad)*28,vx=dir*Math.cos(rad)*p*.12,vy=-Math.sin(rad)*p*.12;const step=()=>{if(st.done)return;x+=vx;y+=vy;vy+=.16;vx+=st.wind*.004;draw({x,y});if(y>=terrain(x)||x<0||x>600){const target=who==='p'?520:80;const dist=Math.hypot(x-target,y-(terrain(target)-12));const dmg=dist<22?30+Math.floor(Math.random()*16):dist<48?10+Math.floor(Math.random()*10):0;const enemy=who==='p'?'e':'p';st.hp[enemy]=Math.max(0,st.hp[enemy]-dmg);s.textContent=dmg?'برخورد! '+dmg+' آسیب 💥':'به زمین خورد! دوباره نشانه بگیر';if(st.hp[enemy]<=0){st.done=true;_localFinish(who==='p'?'بردی! 💥':'حریف برد!',who==='p',false);return;}st.turn=who==='p'?'e':'p';if(st.turn==='e')_localLater(()=>fire('e',45+Math.random()*16,50+Math.random()*25),900);return;}st.raf=requestAnimationFrame(step);};st.raf=requestAnimationFrame(step);};go.onclick=()=>{if(st.done||st.turn!=='p')return;fire('p',Number(angle.value),Number(power.value));};draw();
}
function renderLocalGol(b,s){
  const st=_localGame.state;st.card=null;st.done=false;const ranks=['2','3','4','5','6','7','8','9','10','J','Q','K','A'],suits=[['♥','#ef4444'],['♦','#ef4444'],['♣','#1e293b'],['♠','#1e293b']];const wrap=document.createElement('div');wrap.className='source-gol-wrap';const hint=document.createElement('p');hint.className='source-game-hint';const card=document.createElement('button');card.type='button';card.className='source-playing-card';const draw=document.createElement('button');draw.type='button';draw.className='source-game-primary';draw.textContent='برگ را بکش!';wrap.append(hint,card,draw);b.appendChild(wrap);const paint=()=>{hint.textContent=st.card?(st.card.rank==='J'?'گل! 🌺':'پوچ!'): 'یک برگ بکش — سرباز (J) گل است!';card.innerHTML=st.card?'<span class="card-rank" style="color:'+st.card.color+'">'+st.card.rank+' '+st.card.suit+'</span><strong style="color:'+st.card.color+'">'+st.card.suit+'</strong><small style="color:'+st.card.color+'">'+(st.card.rank==='J'?'سرباز':st.card.rank==='Q'?'بی‌بی':st.card.rank==='K'?'شاه':st.card.rank==='A'?'آس':st.card.rank)+'</small>':'<span>❔</span>';card.classList.toggle('flipped',!!st.card);draw.style.display=st.card?'none':'block';};draw.onclick=()=>{if(st.card||st.done)return;const rank=ranks[Math.floor(Math.random()*ranks.length)],su=suits[Math.floor(Math.random()*suits.length)];st.card={rank,suit:su[0],color:su[1]};paint();_localLater(()=>{st.done=true;_localFinish(rank==='J'?'گل! 🌺':'پوچ!',rank==='J',false);},1300);};paint();
}

function sourceGameArt(id) {
  const arts={"doz":"<svg viewBox=\"0 0 120 120\" class=\"source-art\" aria-hidden=\"true\"><defs><linearGradient id=\"doz-b\" x1=\"0\" y1=\"0\" x2=\"1\" y2=\"1\"><stop offset=\"0\" stop-color=\"#1e3a5f\"></stop><stop offset=\"1\" stop-color=\"#0b1220\"></stop></linearGradient><linearGradient id=\"doz-o\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#7dd3fc\"></stop><stop offset=\"1\" stop-color=\"#0284c7\"></stop></linearGradient></defs><rect x=\"16\" y=\"16\" width=\"88\" height=\"88\" rx=\"16\" fill=\"url(#doz-b)\" stroke=\"#3b82f6\" stroke-width=\"1.5\"></rect><g stroke=\"#475569\" stroke-width=\"3\" stroke-linecap=\"round\"><path d=\"M45 24v72M75 24v72M24 45h72M24 75h72\"></path></g><g stroke=\"#f87171\" stroke-width=\"6.5\" stroke-linecap=\"round\"><path d=\"M28 30l13 13M41 30l-13 13\"></path></g><circle cx=\"60\" cy=\"60\" r=\"9.5\" fill=\"none\" stroke=\"url(#doz-o)\" stroke-width=\"6.5\"></circle><g stroke=\"#f87171\" stroke-width=\"6.5\" stroke-linecap=\"round\"><path d=\"M79 79l13 13M92 79l-13 13\"></path></g><circle cx=\"88\" cy=\"37\" r=\"10\" fill=\"none\" stroke=\"#475569\" stroke-width=\"5\" opacity=\"0.5\"></circle></svg>","hoosh":"<svg viewBox=\"0 0 120 120\" class=\"source-art\" aria-hidden=\"true\"><defs><linearGradient id=\"ho-c\" x1=\"0\" y1=\"0\" x2=\"1\" y2=\"1\"><stop offset=\"0\" stop-color=\"#a78bfa\"></stop><stop offset=\"1\" stop-color=\"#6d28d9\"></stop></linearGradient></defs><rect x=\"20\" y=\"26\" width=\"46\" height=\"58\" rx=\"10\" fill=\"url(#ho-c)\" transform=\"rotate(-10 43 55)\"></rect><rect x=\"52\" y=\"30\" width=\"46\" height=\"58\" rx=\"10\" fill=\"#f8fafc\" transform=\"rotate(8 75 59)\"></rect><text x=\"75\" y=\"70\" font-size=\"30\" text-anchor=\"middle\" transform=\"rotate(8 75 59)\">🧠</text><text x=\"40\" y=\"62\" font-size=\"24\" text-anchor=\"middle\" transform=\"rotate(-10 43 55)\" fill=\"#fff\" font-weight=\"bold\">؟</text><path d=\"M88 18l3 7 7 3-7 3-3 7-3-7-7-3 7-3z\" fill=\"#fde68a\"></path></svg>","rang":"<svg viewBox=\"0 0 120 120\" class=\"source-art\" aria-hidden=\"true\"><rect x=\"16\" y=\"30\" width=\"88\" height=\"34\" rx=\"10\" fill=\"#1e1b3a\" stroke=\"#ec4899\" stroke-width=\"1.5\"></rect><circle cx=\"28\" cy=\"47\" r=\"5.5\" fill=\"#f87171\"></circle><circle cx=\"41\" cy=\"47\" r=\"5.5\" fill=\"#60a5fa\"></circle><circle cx=\"54\" cy=\"47\" r=\"5.5\" fill=\"#4ade80\"></circle><circle cx=\"67\" cy=\"47\" r=\"5.5\" fill=\"#facc15\"></circle><circle cx=\"80\" cy=\"47\" r=\"5.5\" fill=\"#c084fc\"></circle><circle cx=\"93\" cy=\"47\" r=\"5.5\" fill=\"#fb923c\"></circle><rect x=\"30\" y=\"76\" width=\"60\" height=\"24\" rx=\"8\" fill=\"#f472b6\" opacity=\"0.9\"></rect><text x=\"60\" y=\"94\" font-size=\"15\" text-anchor=\"middle\" fill=\"#fff\" font-weight=\"900\">؟؟؟؟</text><circle cx=\"100\" cy=\"20\" r=\"6\" fill=\"#f9a8d4\"></circle></svg>","toop":"<svg viewBox=\"0 0 120 120\" class=\"source-art\" aria-hidden=\"true\"><rect x=\"14\" y=\"88\" width=\"92\" height=\"10\" rx=\"5\" fill=\"#7c2d12\"></rect><circle cx=\"60\" cy=\"82\" r=\"9\" fill=\"#ef4444\"></circle><path d=\"M36 40l-7 48h22l-7-48z\" fill=\"#f59e0b\" opacity=\"0.35\"></path><g><path d=\"M46 34l-8 52h26l-8-52z\" fill=\"url(#tp-c)\"></path><linearGradient id=\"tp-c\" x1=\"0\" y1=\"0\" x2=\"1\" y2=\"0\"><stop offset=\"0\" stop-color=\"#fbbf24\"></stop><stop offset=\"1\" stop-color=\"#b45309\"></stop></linearGradient></g><path d=\"M86 40l-7 48h22l-7-48z\" fill=\"#f59e0b\" opacity=\"0.35\"></path><ellipse cx=\"57\" cy=\"42\" rx=\"5\" ry=\"3\" fill=\"#fff\" opacity=\"0.4\"></ellipse></svg>","nokte":"<svg viewBox=\"0 0 120 120\" class=\"source-art\" aria-hidden=\"true\"><rect x=\"22\" y=\"22\" width=\"60\" height=\"60\" rx=\"6\" fill=\"#34d399\" opacity=\"0.25\"></rect><rect x=\"42\" y=\"42\" width=\"56\" height=\"40\" rx=\"6\" fill=\"#f87171\" opacity=\"0.25\"></rect><g stroke=\"#e2e8f0\" stroke-width=\"3\" stroke-linecap=\"round\"><path d=\"M22 82H42M62 42v20M82 42v40M22 42H42M42 62h20M62 62v20M42 82h40M102 42v20\"></path></g><g><circle cx=\"22\" cy=\"22\" r=\"4.5\" fill=\"#fff\"></circle><circle cx=\"42\" cy=\"22\" r=\"4.5\" fill=\"#fff\"></circle><circle cx=\"62\" cy=\"22\" r=\"4.5\" fill=\"#fff\"></circle><circle cx=\"82\" cy=\"22\" r=\"4.5\" fill=\"#fff\"></circle></g><g><circle cx=\"22\" cy=\"42\" r=\"4.5\" fill=\"#fff\"></circle><circle cx=\"42\" cy=\"42\" r=\"4.5\" fill=\"#fff\"></circle><circle cx=\"62\" cy=\"42\" r=\"4.5\" fill=\"#fff\"></circle><circle cx=\"82\" cy=\"42\" r=\"4.5\" fill=\"#fff\"></circle></g><g><circle cx=\"22\" cy=\"62\" r=\"4.5\" fill=\"#fff\"></circle><circle cx=\"42\" cy=\"62\" r=\"4.5\" fill=\"#fff\"></circle><circle cx=\"62\" cy=\"62\" r=\"4.5\" fill=\"#fff\"></circle><circle cx=\"82\" cy=\"62\" r=\"4.5\" fill=\"#fff\"></circle></g><g><circle cx=\"22\" cy=\"82\" r=\"4.5\" fill=\"#fff\"></circle><circle cx=\"42\" cy=\"82\" r=\"4.5\" fill=\"#fff\"></circle><circle cx=\"62\" cy=\"82\" r=\"4.5\" fill=\"#fff\"></circle><circle cx=\"82\" cy=\"82\" r=\"4.5\" fill=\"#fff\"></circle></g></svg>","marpele":"<svg viewBox=\"0 0 120 120\" class=\"source-art\" aria-hidden=\"true\"><rect x=\"14\" y=\"14\" width=\"92\" height=\"92\" rx=\"14\" fill=\"#1a2e05\" stroke=\"#65a30d\" stroke-width=\"1.5\"></rect><path d=\"M22 98h20V78h20V58h20V38h16\" stroke=\"#a3e635\" stroke-width=\"10\" fill=\"none\" stroke-linecap=\"round\" stroke-dasharray=\"2 7\"></path><path d=\"M30 30c14 0 14 16 28 16s14 16 28 16\" stroke=\"#22c55e\" stroke-width=\"5\" fill=\"none\" stroke-linecap=\"round\"></path><circle cx=\"30\" cy=\"30\" r=\"4\" fill=\"#22c55e\"></circle><g stroke=\"#fbbf24\" stroke-width=\"4\"><path d=\"M88 98V72M100 98V72\"></path><path d=\"M88 92h12M88 84h12\" stroke-width=\"2.5\"></path></g><circle cx=\"24\" cy=\"94\" r=\"5\" fill=\"#f472b6\"></circle></svg>","tank":"<svg viewBox=\"0 0 120 120\" class=\"source-art\" aria-hidden=\"true\"><defs><linearGradient id=\"tk-sky\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#450a0a\"></stop><stop offset=\"1\" stop-color=\"#1c1917\"></stop></linearGradient></defs><rect width=\"120\" height=\"120\" rx=\"16\" fill=\"url(#tk-sky)\"></rect><path d=\"M0 92c20-14 34-20 50-10 14 8 30-12 46-8 12 3 20 8 24 12v34H0z\" fill=\"#44403c\"></path><g fill=\"#ef4444\"><rect x=\"16\" y=\"66\" width=\"26\" height=\"12\" rx=\"4\"></rect><circle cx=\"29\" cy=\"66\" r=\"6\"></circle><rect x=\"38\" y=\"56\" width=\"16\" height=\"4\" rx=\"2\" transform=\"rotate(-35 38 56)\"></rect></g><g fill=\"#60a5fa\"><rect x=\"80\" y=\"58\" width=\"26\" height=\"12\" rx=\"4\"></rect><circle cx=\"93\" cy=\"58\" r=\"6\"></circle><rect x=\"66\" y=\"48\" width=\"16\" height=\"4\" rx=\"2\" transform=\"rotate(35 82 48)\"></rect></g><path d=\"M56 40q6-8 12 0t8-4\" stroke=\"#fbbf24\" stroke-width=\"2.5\" fill=\"none\" stroke-linecap=\"round\"></path><circle cx=\"62\" cy=\"34\" r=\"4\" fill=\"#fbbf24\" opacity=\"0.85\"></circle></svg>","gol":"<svg viewBox=\"0 0 120 120\" class=\"source-art\" aria-hidden=\"true\"><rect x=\"30\" y=\"24\" width=\"52\" height=\"72\" rx=\"9\" fill=\"#e2e8f0\" opacity=\"0.5\" transform=\"rotate(-12 56 60)\"></rect><rect x=\"40\" y=\"20\" width=\"52\" height=\"76\" rx=\"9\" fill=\"#f8fafc\" transform=\"rotate(7 66 58)\"></rect><g transform=\"rotate(7 66 58)\"><circle cx=\"66\" cy=\"46\" r=\"9\" fill=\"#ef4444\"></circle><circle cx=\"58\" cy=\"54\" r=\"9\" fill=\"#ef4444\"></circle><circle cx=\"74\" cy=\"54\" r=\"9\" fill=\"#ef4444\"></circle><circle cx=\"66\" cy=\"58\" r=\"8\" fill=\"#b91c1c\"></circle><path d=\"M66 66v14M60 74l6 6 6-6\" stroke=\"#16a34a\" stroke-width=\"3\" fill=\"none\" stroke-linecap=\"round\"></path></g><circle cx=\"26\" cy=\"88\" r=\"9\" fill=\"#fbbf24\" stroke=\"#b45309\" stroke-width=\"2\"></circle><text x=\"26\" y=\"92\" font-size=\"10\" text-anchor=\"middle\" fill=\"#92400e\" font-weight=\"900\">۵۰۰</text></svg>","ludo":"<svg viewBox=\"0 0 120 120\" class=\"source-art\" aria-hidden=\"true\"><rect x=\"14\" y=\"14\" width=\"92\" height=\"92\" rx=\"14\" fill=\"#f8fafc\"></rect><rect x=\"20\" y=\"20\" width=\"24\" height=\"24\" rx=\"5\" fill=\"#ef4444\"></rect><rect x=\"76\" y=\"20\" width=\"24\" height=\"24\" rx=\"5\" fill=\"#3b82f6\"></rect><rect x=\"20\" y=\"76\" width=\"24\" height=\"24\" rx=\"5\" fill=\"#22c55e\"></rect><rect x=\"76\" y=\"76\" width=\"24\" height=\"24\" rx=\"5\" fill=\"#eab308\"></rect><rect x=\"46\" y=\"20\" width=\"28\" height=\"80\" fill=\"#e2e8f0\"></rect><rect x=\"20\" y=\"46\" width=\"80\" height=\"28\" fill=\"#e2e8f0\"></rect><g stroke=\"#94a3b8\" stroke-width=\"1.5\"><path d=\"M46 34h28M46 48h28M46 62h28M46 76h28M34 46v28M48 46v28M62 46v28M76 46v28\"></path></g><circle cx=\"34\" cy=\"32\" r=\"6\" fill=\"#b91c1c\"></circle><circle cx=\"88\" cy=\"32\" r=\"6\" fill=\"#1d4ed8\"></circle><circle cx=\"60\" cy=\"60\" r=\"6\" fill=\"#334155\"></circle><circle cx=\"34\" cy=\"88\" r=\"6\" fill=\"#15803d\"></circle><circle cx=\"88\" cy=\"88\" r=\"6\" fill=\"#a16207\"></circle></svg>","chess":"<svg viewBox=\"0 0 120 120\" class=\"source-art\" aria-hidden=\"true\"><defs><linearGradient id=\"ch-k\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#e2e8f0\"></stop><stop offset=\"1\" stop-color=\"#64748b\"></stop></linearGradient></defs><ellipse cx=\"60\" cy=\"98\" rx=\"34\" ry=\"9\" fill=\"#312e81\"></ellipse><rect x=\"36\" y=\"88\" width=\"48\" height=\"10\" rx=\"5\" fill=\"#4338ca\"></rect><path d=\"M44 88c-2-18 2-28 10-36-6-2-9-8-7-14-6-3-6-10-2-14 3 4 7 5 12 4 12-2 22 8 24 22 1 8-1 16-1 24 0 5 1 10 3 14z\" fill=\"url(#ch-k)\"></path><circle cx=\"52\" cy=\"34\" r=\"2.2\" fill=\"#1e1b4b\"></circle></svg>","billiard":"<svg viewBox=\"0 0 120 120\" class=\"source-art\" aria-hidden=\"true\"><defs><radialGradient id=\"bl-b\" cx=\"0.35\" cy=\"0.3\"><stop offset=\"0\" stop-color=\"#64748b\"></stop><stop offset=\"0.55\" stop-color=\"#0f172a\"></stop><stop offset=\"1\" stop-color=\"#000\"></stop></radialGradient></defs><rect x=\"10\" y=\"38\" width=\"100\" height=\"56\" rx=\"10\" fill=\"#14532d\"></rect><rect x=\"18\" y=\"46\" width=\"84\" height=\"40\" rx=\"6\" fill=\"#16a34a\"></rect><circle cx=\"64\" cy=\"66\" r=\"15\" fill=\"url(#bl-b)\"></circle><circle cx=\"59\" cy=\"60\" r=\"4\" fill=\"#f8fafc\" opacity=\"0.5\"></circle><circle cx=\"64\" cy=\"66\" r=\"7.5\" fill=\"#f8fafc\"></circle><text x=\"64\" y=\"70\" font-size=\"10\" text-anchor=\"middle\" font-weight=\"900\" fill=\"#0f172a\">۸</text><circle cx=\"34\" cy=\"72\" r=\"7\" fill=\"#f8fafc\"></circle><rect x=\"78\" y=\"24\" width=\"42\" height=\"5\" rx=\"2.5\" fill=\"#b45309\" transform=\"rotate(24 78 24)\"></rect></svg>","nard":"<svg viewBox=\"0 0 120 120\" class=\"source-art\" aria-hidden=\"true\"><rect x=\"12\" y=\"26\" width=\"96\" height=\"68\" rx=\"8\" fill=\"#78350f\"></rect><g><path d=\"M16 30l6 26 6-26z\" fill=\"#92400e\"></path><path d=\"M32 30l6 26 6-26z\" fill=\"#fde68a\"></path><path d=\"M48 30l6 26 6-26z\" fill=\"#92400e\"></path><path d=\"M64 30l6 26 6-26z\" fill=\"#fde68a\"></path><path d=\"M80 30l6 26 6-26z\" fill=\"#92400e\"></path><path d=\"M96 30l6 26 6-26z\" fill=\"#fde68a\"></path><path d=\"M16 90l6-26 6 26z\" fill=\"#fde68a\"></path><path d=\"M32 90l6-26 6 26z\" fill=\"#92400e\"></path><path d=\"M48 90l6-26 6 26z\" fill=\"#fde68a\"></path><path d=\"M64 90l6-26 6 26z\" fill=\"#92400e\"></path><path d=\"M80 90l6-26 6 26z\" fill=\"#fde68a\"></path><path d=\"M96 90l6-26 6 26z\" fill=\"#92400e\"></path></g><circle cx=\"38\" cy=\"62\" r=\"6\" fill=\"#e2e8f0\"></circle><circle cx=\"50\" cy=\"62\" r=\"6\" fill=\"#7f1d1d\"></circle><rect x=\"30\" y=\"6\" width=\"20\" height=\"12\" rx=\"3\" fill=\"#fff\" stroke=\"#94a3b8\"></rect><circle cx=\"35\" cy=\"12\" r=\"1.6\" fill=\"#0f172a\"></circle><circle cx=\"45\" cy=\"12\" r=\"1.6\" fill=\"#0f172a\"></circle></svg>"};
  return arts[id] || "";
}
function renderSourceGameArt() {
  document.querySelectorAll('.gc-card[data-game-id], .arena-game-card[data-game-id]').forEach(card => {
    const svg=sourceGameArt(card.dataset.gameId);
    const box=card.querySelector('.gc-art, .arena-card-art');
    if(svg && box) box.innerHTML=svg;
  });
}
renderSourceGameArt();
