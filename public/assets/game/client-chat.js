// ============ NAV ============
/* جابه‌جاییِ صفحه در همان فریمِ لمس انجام می‌شود و کارهای سنگینِ ورود به هر صفحه (شبکه،
   ساختِ DOM، انیمیشن) دو فریم بعد از رنگ‌شدنِ صفحهٔ تازه اجرا می‌شوند تا کلیک روی تب
   معطلِ fetch و رندر نشود. توکن جلوی اجرای کارِ صفحهٔ قبلی را اگر کاربر سریع جابه‌جا شد می‌گیرد. */
let _pageEnterToken = 0;
function _afterPageEnter(page, fn) {
  const token = ++_pageEnterToken;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (token !== _pageEnterToken || currentPage !== page) return;
    fn();
  }));
}
function _showShopTab(requestedTab, tabBeforeLoad) {
  if (currentPage !== 'shop') return;
  const coinsVisible = window._setting_showShopCoins !== false;
  const premiumVisible = window._setting_showShopPremium !== false;
  window._shopCoinsVisible = coinsVisible;
  window._shopPremiumVisible = premiumVisible;
  const coinTab = document.querySelector('.shop-tab[data-shop-tab="coin"]');
  const premiumTab = document.querySelector('.shop-tab[data-shop-tab="premium"]');
  if (coinTab) coinTab.style.display = coinsVisible ? '' : 'none';
  if (premiumTab) premiumTab.style.display = premiumVisible ? '' : 'none';
  const firstVisible = document.querySelector('#page-shop .shop-tab:not([style*="display: none"])')?.dataset.shopTab || 'gift';
  renderShop(_activeShopTab !== tabBeforeLoad ? _activeShopTab : (requestedTab || _activeShopTab || firstVisible));
}
function goto(page) {
  var _$12;
  /* صفحهٔ «میدان نبرد» حذف شد؛ لینک قدیمی همچنان پلی‌بورد را باز کند. */
  if (page === 'arena') page = 'playboard';
  // Push new state to history (so browser back button can return)
  if (window._suppressHistoryPush !== true) {
    try {
      history.pushState({
        page
      }, '', '#' + page);
    } catch (_unused17) {}
  }
  currentPage = page;
  $('chat-app').dataset.page = page;
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  (_$12 = $('page-' + page)) === null || _$12 === void 0 || _$12.classList.add('active');
  window.BBGameDock?.select(page);
  if (page === 'shop') {
    const requestedTab = window._shopOpenTab;
    window._shopOpenTab = null;
    const tabBeforeLoad = _activeShopTab;
    _afterPageEnter('shop', () => {
      if (_myketLoaded && _myketCacheAuth === authToken) {
        _showShopTab(requestedTab, tabBeforeLoad);
        if (Date.now() - _myketCacheAt > 30_000) {
          loadMyketProducts(true).then(() => {
            if (currentPage === 'shop' && _activeShopTab) renderShop(_activeShopTab);
          });
        } else {
          loadStickerPacksForShop();
        }
      } else {
        loadMyketProducts().then(() => {
          if (currentPage === 'shop') _showShopTab(requestedTab, tabBeforeLoad);
        });
      }
    });
  }
  if (page === 'leaderboard') {
    _afterPageEnter('leaderboard', () => { renderRankings(); refreshRankings(); });
  }
  /* Item 1: the settings hero shows a ring of your own gifts around the avatar, so the list is
     fetched on entry rather than waiting for the هدیه‌ها tab to be opened. */
  if (page === 'settings') {
    _afterPageEnter('settings', () => {
      updateSettingsHero();
      /* قفسهٔ ذخیره‌شده فوراً بعد از رنگ‌شدنِ صفحه کشیده می‌شود و پاسخ تازهٔ سرور در
         پس‌زمینه همان قفسه را به‌روز می‌کند؛ پیش‌تر تا رسیدنِ fetch قفسه خالی می‌ماند. */
      if (currentUser && _myGiftsLoaded && _myGiftsAuth === authToken) paintMyGifts(_myGifts);
      loadMyGifts();
      renderBgPackGrid();
    });
  }
  if (page === 'chats') {
    _afterPageEnter('chats', refreshVisibleChatLists);
  }
}
window.goto = goto;

/* The visually front-most open overlay: highest stacking tier, and within a tier the last
   one in document order, which is what the browser paints on top. */
function topmostDialog() {
  const list = document.querySelectorAll('.dialog-overlay.active');
  let best = null, bestZ = -1;
  for (let i = 0; i < list.length; i++) {
    const z = parseInt(getComputedStyle(list[i]).zIndex, 10) || 0;
    if (z >= bestZ) { bestZ = z; best = list[i]; }
  }
  return best;
}

// Back button handling — navigate back instead of exiting the app
window.addEventListener('popstate', e => {
  window._suppressHistoryPush = true;
  try {
    /* If a dialog overlay is open, close it — the topmost one. querySelector returns the
       first in document order, which is not the one the user is looking at when dialogs are
       stacked (a gift opened from a profile, say). */
    if (window.BBFriendStories?.back?.()) {
      try { history.pushState({ page: currentPage }, '', '#' + currentPage); } catch (_) {}
      return;
    }
    const openDialog = topmostDialog();
    if (openDialog) {
      if (openDialog.id === 'as-overlay') openDialog.remove();
      else if (openDialog.id === 'roominfo-dialog') backRoomInfo();
      else if (openDialog.id === 'chat-stories-dialog') closeConversationStories();
      else if (openDialog.id === 'avatar-zoom') closeAvatarZoom();
      else openDialog.classList.remove('active');
      // re-push state so user doesn't double-back-exit
      try {
        history.pushState({
          page: currentPage
        }, '', '#' + currentPage);
      } catch (_unused18) {}
      return;
    }
    // Local arena game surface gets the first Back press. Replace the popped game entry
    // instead of pushing another copy, so the next Back really reaches the arena/playboard.
    const localOverlay = $('arena-game-overlay');
    if (localOverlay && !localOverlay.hidden) {
      closeLocalGame();
      try { history.replaceState({ page: 'arena' }, '', '#arena'); } catch (_unusedArena1) {}
      return;
    }
    // Arena itself returns to the playboard before normal page navigation.
    if (currentPage === 'arena') {
      goto('playboard');
      try { history.replaceState({ page: 'playboard' }, '', '#playboard'); } catch (_unusedArena2) {}
      return;
    }
    // If in chatroom, exit it back to chats
    if (chatState.inChatroom) {
      if (typeof exitChatroom === 'function') exitChatroom();
      try {
        history.pushState({
          page: currentPage
        }, '', '#' + currentPage);
      } catch (_unused19) {}
      return;
    }
    // If in game screen, exit it
    if ($('game-screen') && $('game-screen').classList.contains('active')) {
      if (typeof exitGame === 'function') exitGame();
      try {
        history.pushState({
          page: currentPage
        }, '', '#' + currentPage);
      } catch (_unused20) {}
      return;
    }
    // Otherwise navigate to previous nav page (default: playboard)
    const target = e.state && e.state.page || 'playboard';
    if (target !== currentPage) goto(target);
  } finally {
    window._suppressHistoryPush = false;
  }
});

// ============ NOTIFICATIONS ============
function isVisibleNotification(notice) {
  return !!notice && !['pm', 'message', 'reply', 'reaction'].includes(notice.type) &&
    (notice.type !== 'mention' || /^(?:public|[rp]_[a-z0-9_]{2,24})$/.test(notice.link_room || ''));
}

function toggleNotifications() {
  const p = $('notif-panel');
  const open = p.classList.toggle('visible');
  $('tb-notif-btn')?.setAttribute('aria-expanded', String(open));
  if (open) {
    renderNotifications();
    // Mark read
    send('read-notifications');
    notifications.forEach(n => n.is_read = 1);
    setTimeout(() => updateNotifDot(), 100);
  }
}
window.toggleNotifications = toggleNotifications;
function updateNotifDot() {
  const unread = notifications.filter(n => !n.is_read).length;
  $('notif-dot').classList.toggle('visible', unread > 0);
  $('notif-dot').textContent = unread > 9 ? '۹+' : Number(unread).toLocaleString('fa-IR');
}
function renderNotifications() {
  const list = $('notif-list');
  if (!notifications.length) {
    list.innerHTML = '<div style="text-align:center; padding:30px; color:var(--text-dim);">📭 اعلانی نیست</div>';
    return;
  }
  const icons = {
    pm: '💬',
    private_message: '💬',
    friend_request: '🤝',
    friend_accept: '✅',
    friend_reject: '❌',
    gift: '🎁',
    report_result: '⚖️',
    mention: '📣',
    /* 'gems' is written by reset-coins.js when the one-time economy reset converts a paying
       user's black coins into black gems - the notice is a receipt, so it gets the 💎. */
    gems: '💎',
    system: '🔔'
  };
  /* Item 19: a mention row carries the room and the message it came from, so it is a way back to
     the message instead of only a record that something happened - and reaching the message is
     also how the user sees who tagged them, since the post is right there under its author. The ✕
     stops its click from reaching the row, or dismissing a mention would navigate to it on the way
     out. Rows without a link render exactly as they did before. */
  list.innerHTML = notifications.slice(0, 30).map(n => {
    const nid = escapeAttr(String(n.id));
    const linked = !!(n.link_room && n.link_msg);
    const jump = linked
      ? ` onclick="openNotifTarget(this,'${escapeAttr(String(n.link_room))}','${escapeAttr(String(n.link_msg))}')"`
      : '';
    return `
    <div class="notif-item ${n.is_read ? '' : 'unread'}${linked ? ' notif-link' : ''}" data-nid="${nid}"${jump}>
      <button type="button" class="ni-x" onclick="event.stopPropagation();dismissNotification('${nid}')" aria-label="بستن">
        <svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-x"></use></svg>
      </button>
      <div>${icons[n.type] || '🔔'} <b>${escapeHtml(n.title || '')}</b></div>
      <div style="font-size:12px; color:var(--text-dim); margin-top:3px;">${escapeHtml(n.message || '')}</div>
      <div class="ni-foot">
        <span>${timeAgo(n.created_at)}</span>
        ${linked ? '<span class="ni-go">مشاهده پیام ›</span>' : ''}
      </div>
    </div>`;
  }).join('');
}

/* Item 19: following a stored mention. The bell panel is closed first - jumpToMention may switch
   page and open a chat room underneath it, and a panel left over the top would hide the message it
   just scrolled to. The row stops glowing straight away because the click is the moment it was
   read; the server marks the whole list read when the panel opens, so nothing else is needed. */
window.openNotifTarget = (el, roomId, messageId) => {
  if (el && el.classList) el.classList.remove('unread');
  $('notif-panel')?.classList.remove('visible');
  $('tb-notif-btn')?.setAttribute('aria-expanded', 'false');
  jumpToMention(roomId, messageId);
};

/* Item 6: a notification is dropped locally first so the row disappears under the thumb, then
   deleted on the server. A failed request is deliberately not rolled back — the next
   /api/notifications load is the source of truth and brings it back if it survived. */
window.dismissNotification = async id => {
  const key = String(id);
  notifications = notifications.filter(n => String(n.id) !== key);
  renderNotifications();
  updateNotifDot();
  if (!authToken) return;
  try {
    await fetch('/api/notifications/' + encodeURIComponent(key), {
      method: 'DELETE', headers: { Authorization: 'Bearer ' + authToken }
    });
  } catch (_e) {}
};

window.clearAllNotifications = async () => {
  if (!notifications.length) return;
  const ok = await customConfirm({
    title: 'پاک کردن اعلان‌ها',
    message: 'همه اعلان‌ها حذف شوند؟',
    icon: 'trash',
    confirmText: 'پاک کن'
  });
  if (!ok) return;
  notifications = [];
  renderNotifications();
  updateNotifDot();
  if (!authToken) return;
  try {
    await fetch('/api/notifications/clear', {
      method: 'POST', headers: { Authorization: 'Bearer ' + authToken }
    });
  } catch (_e) {}
  toast('اعلان‌ها پاک شد', 'success');
};

// ============ CHAT TABS ============
/* آیتم ۷: برگهٔ «پرسنل» جایش را به «راهنمای بازی» داد. فهرست پرسنل پاک نشده - همان
   id قبلی (#staff-dir-list) حالا داخل یکی از سوالهای متداولِ راهنما نشسته، پس تنها چیزی
   که عوض شد نامِ برگه‌ای است که loadStaffDirectory را صدا می‌زند.
   چهار برگه با یک جدول اداره می‌شوند تا برگهٔ بعدی یک تغییر در جدول باشد، نه یک خطِ
   style.displayِ دیگر که باید با HTML هم‌گام نگه داشته شود. */
const CHAT_TAB_PANES = ['chats', 'search', 'guide'];
function switchChatTab(tab) {
  /* HTMLِ کش‌شدهٔ قدیمی ممکن است هنوز برگهٔ «مدیریت» یا «پرسنل» را صدا بزند؛ هر دو به
     همان مقصدِ تازه برمی‌گردند تا لینکِ قدیمی هیچ‌وقت به برگهٔ خالی نرسد. */
  if (tab === 'mgmt' || tab === 'staff') tab = 'guide';
  if (tab === 'requests') return openChatRequests();
  if (CHAT_TAB_PANES.indexOf(tab) < 0) tab = 'chats';
  document.querySelectorAll('[data-chat-tab]').forEach(t => t.classList.remove('active'));
  const btn = document.querySelector(`[data-chat-tab="${tab}"]`);
  if (btn) btn.classList.add('active');
  CHAT_TAB_PANES.forEach(p => {
    const el = $('chat-tab-' + p);
    if (el) el.style.display = p === tab ? 'block' : 'none';
  });
  if (tab === 'guide') {
    /* انیمیشنِ ورودِ جعبه‌های سه‌بعدی هر بار که کاربر به راهنما برمی‌گردد از نو پخش
       می‌شود: کلاس run برداشته و با یک reflow برگردانده می‌شود تا مرورگر انیمیشن را از
       صفر شروع کند. شناورِ همیشگیِ لایهٔ داخلی (.g3d-face) به این کلاس کاری ندارد، پس
       دو انیمیشن سرِ یک property دعوا نمی‌کنند. */
    const stage = $('guide-stage');
    if (stage) {
      stage.classList.remove('run');
      void stage.offsetWidth;
      stage.classList.add('run');
    }
  }
  /* آیتم ۸: برگهٔ زیرمجموعهٔ انتخابی کاربر یادش می‌ماند، پس هر بار که گفتگوها باز
     می‌شود همان انتخاب اعمال می‌شود، نه همیشه «چت رومها». */
  if (tab === 'chats') applyChatSub();
}
window.switchChatTab = switchChatTab;

/* ===== آیتم ۸: دو برگهٔ زیرمجموعهٔ گفتگوها - چت رومها (راست) و پیوی شخصی (چپ) =====
   هیچ محتوایی جابه‌جا نمی‌شود؛ فقط گروهش پنهان و پیدا می‌شود. #chat-sub-rooms دو کارتِ
   روم را دارد (کانال رسمی و چت روم) و #chat-sub-pv فهرستِ پیوی‌ها و «پشتیبانان و مدیران»
   را. نوارِ استوریها عمداً بیرونِ هر دو گروه مانده: استوریها اطلاعیهٔ رسمی‌اند، نه روم و
   نه پیوی، و پنهان‌شدنشان با عوض کردن برگه یعنی پنهان کردنِ چیزی که کاربر نخواسته.
   هیچ renderer‌ای عوض نشده - updatePrivateChatsList و renderStaffOnList و renderRoomCard
   همان idها را هدف می‌گیرند که فقط داخل یک divِ پوششی رفته‌اند. */
const defaultChatSub = document.querySelector('[data-chat-sub="all"]') ? 'all' : 'rooms';
let _chatSub = defaultChatSub;
try {
  const saved = localStorage.getItem('chatFolder');
  if (saved === 'rooms' || saved === 'pv') _chatSub = saved;
} catch (_eChatSub) {}
function switchChatSub(sub) {
  if (sub !== 'rooms' && sub !== 'pv') sub = defaultChatSub;
  _chatSub = sub;
  try {
    localStorage.setItem('chatFolder', sub);
  } catch (_eChatSub2) {}
  applyChatSub();
}
window.switchChatSub = switchChatSub;
function applyChatSub() {
  const rooms = $('chat-sub-rooms'), pv = $('chat-sub-pv');
  if (rooms) rooms.style.display = _chatSub === 'pv' ? 'none' : '';
  if (pv) pv.style.display = _chatSub === 'rooms' ? 'none' : '';
  document.querySelectorAll('[data-chat-sub]').forEach(t => {
    const active = t.dataset.chatSub === _chatSub;
    t.classList.toggle('active',active); t.setAttribute('aria-pressed',String(active));
  });
  updatePvSubBadge();
  refreshVisibleChatLists();
}
/* نشانِ شمارِ نخوانده‌ها روی برگهٔ «پیوی شخصی». وقتی کاربر در تبِ چت رومهاست پیامِ
   خصوصیِ خوانده‌نشده را نمی‌بیند، پس این نشان تنها راهِ فهمیدنِ این است که چیزی در
   انتظارش هست. گفتگوهای حذف‌شده شمرده نمی‌شوند چون ردیفشان هم در فهرست نیست - نشانِ
   دروغ که نباید روی برگه بماند. */
function updatePvSubBadge() {
  const el = $('pv-sub-badge');
  if (!el) return;
  let n = 0;
  for (const f of friends) {
    if (chatHiddenLocally(f)) continue;
    n += Number(f.unread) || 0;
  }
  el.textContent = n > 99 ? '99+' : String(n);
  el.style.display = n > 0 ? '' : 'none';
}
window.updatePvSubBadge = updatePvSubBadge;

/* ===== آیتم ۷: آکاردئونِ سوالهای متداولِ راهنما =====
   باز و بسته شدن با کلاس open است، ولی ارتفاع را JS اندازه می‌گیرد و روی max-height
   می‌گذارد: transition روی height از none به یک عدد کار نمی‌کند و در WebView قدیمی هم
   max-heightِ عددی قابل اتکاتر است.
   پس از پایانِ انیمیشن، سقف برداشته می‌شود (max-height:none) تا محتوایی که بعداً بزرگ‌تر
   می‌شود - مثل فهرستِ پرسنل که با fetch پر می‌شود - بریده نشود. */
function toggleGuideFaq(qEl) {
  const item = qEl && qEl.parentElement;
  if (!item) return;
  const body = item.querySelector('.gfaq-a');
  if (item.classList.contains('open')) {
    /* از ارتفاعِ واقعی شروع کن، وگرنه از none به 0 هیچ انیمیشنی دیده نمی‌شود */
    if (body) {
      body.style.maxHeight = body.scrollHeight + 'px';
      void body.offsetHeight;
      body.style.maxHeight = '0px';
    }
    item.classList.remove('open');
  } else {
    item.classList.add('open');
    if (body?.querySelector('#staff-dir-list')) loadStaffDirectory();
    if (body) {
      body.style.maxHeight = body.scrollHeight + 'px';
      setTimeout(() => {
        if (item.classList.contains('open')) body.style.maxHeight = 'none';
      }, 340);
    }
  }
}
window.toggleGuideFaq = toggleGuideFaq;

/* ===== Item 29: staff directory («پرسنل») and «مدیریت بلک بورد» ===== */

/* Both tabs read one endpoint, so they share one cache. 60s is long enough that flicking between the
   two tabs costs nothing and short enough that a fresh appointment shows up without a reload. */
let staffDir = null;

/* One row shared by both tabs. `action` is the extra control the management tab needs and the
   roster tab does not, so the markup stays identical everywhere else. */
function staffDirRow(m, action) {
  const av = m.avatar && m.avatar !== '/cdn/default-avatar.png'
    ? `<img src="${escapeHtml(m.avatar)}" alt="">`
    : `<span>${getInitial(m.username)}</span>`;
  const badge = m.customBadge
    ? `<img class="custom-badge" src="${escapeHtml(m.customBadge)}" alt="" onerror="this.style.display='none'">`
    : badgeSvg(m.role);
  const tick = m.verified ? badgeSvg('verified') : '';
  const sub = roleLabel(m.role) + (m.code ? ' • کد ' + escapeHtml(m.code) : '');
  return `<div class="channel-staff-row staff-dir-row" onclick="showUserProfile('${escapeAttr(m.username)}')">
    <div class="cs-av">${av}${m.online ? '<span class="online-dot cs-dot"></span>' : ''}</div>
    <div class="cs-info">
      <div class="cs-name">${badge}${tick} ${escapeHtml(m.username)}</div>
      <div class="cs-role">${sub}</div>
    </div>
    ${action || ''}
  </div>`;
}

function renderStaffDir() {
  const box = $('staff-dir-list');
  if (!box || !staffDir) return;
  const list = staffDir.staff || [];
  if (!list.length) { box.innerHTML = '<div class="channel-empty">پرسنلی ثبت نشده است</div>'; return; }
  const c = staffDir.counts || {};
  /* A rank heading is printed once, when the rank changes — the server already sorted the list, so
     the client never re-orders it and the two views cannot disagree about who outranks whom. */
  const mgNote = (staffDir.management && staffDir.management.note) || '';
  let last = '', html = '';
  for (const m of list) {
    if (m.role !== last) {
      last = m.role;
      const n = c[m.role];
      html += `<div class="staff-dir-head">${roleLabel(m.role)}${n ? ` <span>${Number(n).toLocaleString('fa-IR')}</span>` : ''}</div>`;
      // آیتم ۲۶: همان توضیحِ برگه‌ی «مدیریت»، اینجا و فقط یک بار، بالای پشتیبان‌های ارشد.
      if (m.role === 'senior' && mgNote) html += `<div class="staff-dir-note">${escapeHtml(mgNote)}</div>`;
    }
    html += staffDirRow(m, m.role === 'senior'
      ? `<button class="mgmt-pm-btn" onclick="event.stopPropagation(); enterPM('${escapeAttr(m.username)}')">پیام</button>`
      : '');
  }
  box.innerHTML = html;
}

function openChatRequests() {
  const dialog = $('chat-requests-dialog');
  if (!dialog) return;
  if (!dialog.open) dialog.showModal();
  if (chatListReady('requests')) renderFriendRequests();
  else $('friend-requests-list').innerHTML = '<div class="channel-empty">در حال بارگذاری…</div>';
  loadFriendRequests().then(ok => {
    if (!ok && dialog.open && !chatListReady('requests')) {
      $('friend-requests-list').innerHTML = '<button type="button" class="fr-bulk-btn" onclick="openChatRequests()">دریافت ناموفق بود؛ دوباره تلاش کن</button>';
    }
  });
}

function updateRequestsBadge() {
  const c = friendRequests.length;
  const badge = $('req-badge-wrap');
  if (!badge) return;
  badge.textContent = c ? faNum(c) : '';
  badge.hidden = !c;
}
function renderFriendRequests() {
  const div = $('friend-requests-list');
  if (!div || !$('chat-requests-dialog')?.open || !chatListReady('requests')) return;
  if (!friendRequests.length) {
    div.innerHTML = '<div style="text-align:center; padding:30px; color:var(--text-dim);">درخواستی نیست</div>';
    return;
  }
  /* آیتم ۹: دو دکمه‌ی یکجا بالای فهرست، وقتی بیش از یک درخواست در صف است */
  const _frN = friendRequests.length;
  const _frBulk = _frN > 1 ? `
    <div class="fr-bulk">
      <button type="button" class="fr-bulk-btn accept" onclick="acceptAllFriends()">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M9 16.2L4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>
        قبول کردن همه (${_frN.toLocaleString('fa-IR')})
      </button>
      <button type="button" class="fr-bulk-btn reject" onclick="rejectAllFriends()">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M19 6.4L17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg>
        رد کردن همه (${_frN.toLocaleString('fa-IR')})
      </button>
    </div>` : '';
  div.innerHTML = _frBulk + friendRequests.map(r => {
    const isPremium = r.is_premium;
    const cardClass = isPremium ? 'user-row friend-req-premium' : 'user-row friend-req-normal';
    const premiumBanner = isPremium ? `
      <div class="fr-premium-banner">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M12 2l2.4 7.4H22l-6.2 4.5 2.4 7.4L12 16.8 5.8 21.3l2.4-7.4L2 9.4h7.6z"/></svg>
        درخواست ویژه — جایزه قبول: ۱۰ سکه
      </div>` : '';
    return `
      <div class="${cardClass}">
        ${premiumBanner}
        <div class="fr-row-main">
          <div class="avatar-circle">${r.from_avatar && r.from_avatar !== '/cdn/default-avatar.png' ? `<img src="${escapeAttr(r.from_avatar)}" alt="">` : `<span class="name-initial">${escapeHtml(getInitial(r.from_username))}</span>`}</div>
          <div class="info">
            <div class="name"><bdi>${escapeHtml(r.from_username)}</bdi>${isPremium ? '<svg class="fr-star" viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M12 2l2.4 7.4H22l-6.2 4.5 2.4 7.4L12 16.8 5.8 21.3l2.4-7.4L2 9.4h7.6z"/></svg>' : ''}</div>
            <div class="role-line">${r.message ? escapeHtml(r.message) : 'می‌خواهد دوست شما باشد'}</div>
          </div>
          <div class="fr-row-actions">
            <button type="button" class="fr-btn fr-btn-accept" onclick="acceptFriend('${r.id}')" aria-label="قبول درخواست">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M9 16.2L4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>
            </button>
            <button type="button" class="fr-btn fr-btn-reject" onclick="rejectFriend('${r.id}')" aria-label="رد درخواست">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M19 6.4L17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg>
            </button>
          </div>
        </div>
      </div>`;
  }).join('');
}
/* آیتم ۹: «قبول کردن همه» و «رد کردن همه». سرور هر درخواست را جدا و پشتِ سرِ هم
   پردازش میکند، پس فرستادنِ یکباره‌ی همه‌ی شناسه‌ها درست است؛ ظرفیتِ فهرستِ دوستان را
   هم خودِ سرور برای هر ردیف میسنجد و در صورتِ پری، پیامش را میفرستد. */
window.acceptAllFriends = () => {
  if (!friendRequests.length) return;
  const n = friendRequests.length;
  friendRequests.forEach(r => send('friend-accept', { requestId: r.id }));
  friendRequests = [];
  renderFriendRequests();
  updateRequestsBadge();
  toast(n.toLocaleString('fa-IR') + ' درخواست پذیرفته شد');
};
window.rejectAllFriends = () => {
  if (!friendRequests.length) return;
  const n = friendRequests.length;
  friendRequests.forEach(r => send('friend-reject', { requestId: r.id }));
  friendRequests = [];
  renderFriendRequests();
  updateRequestsBadge();
  toast(n.toLocaleString('fa-IR') + ' درخواست رد شد');
};
window.acceptFriend = id => {
  send('friend-accept', {
    requestId: id
  });
  friendRequests = friendRequests.filter(r => r.id !== id);
  renderFriendRequests();
  updateRequestsBadge();
};
window.rejectFriend = id => {
  send('friend-reject', {
    requestId: id
  });
  friendRequests = friendRequests.filter(r => r.id !== id);
  renderFriendRequests();
  updateRequestsBadge();
};

// ============ SEARCH ============
$('user-search-input').oninput = () => {
  const q = $('user-search-input').value.trim();
  clearTimeout(window._searchTimer);
  window._userSearchRequest?.abort();
  if (q.length < 2) {
    $('search-results').innerHTML = '';
    return;
  }
  window._searchTimer = setTimeout(async () => {
    const request = window._userSearchRequest = new AbortController();
    try {
      const r = await fetch('/api/search?q=' + encodeURIComponent(q), {
        signal:request.signal,
        headers: {
          Authorization: 'Bearer ' + authToken
        }
      });
      const d = await r.json();
      if (!request.signal.aborted && $('user-search-input').value.trim() === q) renderSearchResults(d.list || []);
    } catch (_unused21) {}
  }, 300);
};
function renderSearchResults(results) {
  const div = $('search-results');
  if (!results.length) {
    div.innerHTML = '<div style="text-align:center; padding:30px; color:var(--text-dim);">یافت نشد</div>';
    return;
  }
  div.innerHTML = results.filter(u => u.username !== currentUser.username).map(u => {
    let ringCls = 'green-ring';
    if (u.role === 'moderator') ringCls = 'purple-ring';else if (u.role === 'senior') ringCls = 'blue-ring';else if (u.role === 'support') ringCls = 'orange-ring';
    const genderIc = u.gender === 1 ? '👦' : u.gender === 2 ? '👧' : '';
    const ageBit = u.age != null ? `<span>🎂 ${String(u.age)} سال</span>` : '';
    const genderBit = genderIc ? `<span>${genderIc} ${u.gender === 1 ? 'پسر' : 'دختر'}</span>` : '';
    return `
      <div class="user-row" onclick="showUserProfile('${escapeAttr(u.username)}')">
        <button type="button" class="avatar-circle ${ringCls}" data-story-user="${escapeAttr(u.username)}" aria-label="${escapeAttr(u.username)}" onclick="event.stopPropagation(); openChatSenderAvatar(this)">${u.avatar && u.avatar !== '/cdn/default-avatar.png' ? `<img src="${escapeAttr(u.avatar)}" alt="">` : `<span class="name-initial">${getInitial(u.username)}</span>`}</button>
        <div class="info">
          <div class="name">${badgeSvg(u.badge)} ${escapeHtml(u.username)}</div>
          <div class="role-line">${roleLabel(u.role)} | ${leagueLabel(u.league)}</div>
          <div class="stats"><span>🎮 ${u.plays || 0}</span> <span>🏆 ${u.wins || 0}</span> ${ageBit} ${genderBit}</div>
        </div>
        <div class="online-tag ${u.online ? 'online' : 'offline'}"><div class="dot" style="background:currentColor"></div>${u.online ? 'آنلاین' : 'آفلاین'}</div>
      </div>`;
  }).join('');
  window.BBFriendStories?.paintProfiles(div);
}

// ============ CHAT LIST ============
function roomCardRoomId() { return 'public'; }
function enterRoomCard() { enterRoom('public'); }
function renderRoomCard() {
  $('room-switch-btn')?.remove();
  updatePublicLastMsg();
  updateOfficialCard();
}
function updatePublicLastMsg() {
  const msgEl = $('public-last-msg');
  const timeEl = $('public-last-time');
  if (!msgEl) return;
  const msgs = allMessages[roomCardRoomId()] || [];
  const live = msgs[msgs.length - 1];
  const last = chatListTime(live) >= chatListTime(publicRoomPreview) ? live : publicRoomPreview;
  if (!last) {
    msgEl.innerText = 'پیام جدیدی نیست';
    if (timeEl) timeEl.innerText = '';
    return;
  }
  const preview = last.kind === 'sticker' ? '😊' : last.kind === 'image' ? '📷' : last.kind === 'voice' ? '🎤' : last.kind === 'poll' ? '📊' : last.kind === 'gameroom' ? '🎮' : last.content || '';
  msgEl.innerHTML = `${escapeHtml(last.username)}: ${escapeHtml(String(preview).slice(0, 40))}`;
  if (timeEl) timeEl.innerText = fmtTime(last.created_at || last.time);
}
/* ===== آیتم ۴۰: فهرست گفت‌وگوها در هر پیامِ خصوصی از نو ساخته نمی‌شود =====
   updatePrivateChatsList کلِ innerHTML فهرست را دوباره می‌نویسد: مرتب‌سازی، ساختنِ رشته و
   دور ریختن و ساختنِ دوباره‌ی همه‌ی ردیف‌ها با آواتارهایشان. صدا زدنش به ازای هر پیامِ رسیده
   یعنی دسته‌ای که پس از یک قطعیِ کوتاه یکجا می‌رسد، ده بار این کار را انجام می‌دهد - و در آن
   لحظه کاربر معمولاً داخلِ گفت‌وگو است و این فهرست را حتی نمی‌بیند.
   فقط همین یک صداکننده جمع می‌شود، نه خودِ تابع: جاهای دیگر پس از تغییرِ دوستی یا پاک کردنِ
   مکالمه صدا می‌زنند و آنجا رفتارِ فوریِ فعلی دست نخورده می‌ماند. */
/* Item 13: cutoffs written by "delete conversation", username -> timestamp.
   The server filters both of its own lists, but this map is what makes the row
   vanish the moment the sheet closes instead of on the next reload, and what
   stops a preview already sitting in `friends` from putting the row back. */
const _hiddenChats = Object.create(null);
let _pinLimit = 3;
function chatHiddenLocally(f) {
  const c = _hiddenChats[f.username];
  if (!c) return false;
  const last = f.lastMessage;
  return Number(last ? (last.created_at || last.time || 0) : 0) <= Number(c);
}
let _pcTimer = null;
function schedulePrivateChatsList() {
  chatPrivateListDirty = true;
  if (_pcTimer || !privateChatListVisible()) return;
  _pcTimer = setTimeout(() => { _pcTimer = null; updatePrivateChatsList(); }, 200);
}
function updatePrivateChatsList() {
  chatPrivateListDirty = true;
  if (!privateChatListVisible()) return;
  const div = $('private-chats-list');
  if (!div) return;
  chatPrivateListDirty = false;
  initChatRowLongPress(div);
  if (!friends.length) {
    /* دستهٔ سی‌ودوم: حتی وقتی هیچ گفتگویی نیست، «پیام‌های ذخیره‌شده» را بالای لیست بنشان تا
       کاربر از همان لحظهٔ اول آن را داشته باشد (مثلِ تلگرام که همیشه self-chat را نشان می‌دهد). */
    div.innerHTML = currentUser && currentUser.username
      ? `<div class="chat-list-row compact is-saved" data-user="${escapeHtml(currentUser.username)}" onclick="enterPM('${escapeHtml(currentUser.username)}')">
          <div class="avatar-circle saved-avatar"><span class="name-initial" style="font-size:18px">🔖</span></div>
          <div class="info">
            <div class="name">پیام‌های ذخیره‌شده</div>
            <div class="last">نکته‌ها و فایل‌های ذخیره‌شده‌ی شما</div>
          </div>
        </div>`
      : '';
    renderStaffOnList();
    return;
  }

  /* Item 13: pinned conversations form their own block at the top, ordered by
     the moment they were pinned so the block does not reshuffle every time a
     message arrives; everything below keeps the newest-message order it had.
     Deleted rows are dropped here and not only on the server, because
     `friends` outlives any single response. */
  const _rowTs = x => {
    const l = x.lastMessage;
    return Number(l ? (l.created_at || l.time || 0) : 0) || 0;
  };
  const _visible = friends.filter(f => !chatHiddenLocally(f));
  /* دستهٔ سی‌ویک: «پیام‌های ذخیره‌شده» (self-chat) همیشه بالای فهرست می‌ماند، حتی اگر سنجاق‌شده
     نباشد — مثلِ تلگرام که آن را در بالای لیست نگه می‌دارد. */
  let _selfRow = _visible.find(f => f.saved || (currentUser && f.username === currentUser.username));
  /* دستهٔ سی‌ودوم: اگر هنوز self-PMای در دیتابیس نیست (کاربر هنوز به خودش چیزی نفرستاده)، ردیفِ
     «پیام‌های ذخیره‌شده» را هم‌جا می‌سازیم تا همیشه بالای فهرست باشد — چون تلگرام هم آن را همیشه
     نشان می‌دهد نه فقط وقتی چیزی فرستاده باشی. */
  if (!_selfRow && currentUser && currentUser.username) {
    _selfRow = {
      username: currentUser.username, saved: true, unread: 0, lastMessage: null,
      avatar: currentUser.avatar || '', online: true, isPmContact: true
    };
  }
  const _others = _visible.filter(f => !(f.saved || (currentUser && f.username === currentUser.username)));
  const sorted = _others.filter(f => f.pinned)
    .sort((a, b) => (Number(a.pinnedAt) || 0) - (Number(b.pinnedAt) || 0))
    .concat(_others.filter(f => !f.pinned).sort((a, b) => _rowTs(b) - _rowTs(a)));
  if (_selfRow) sorted.unshift(_selfRow);
  div.innerHTML = sorted.map(f => {
    const last = f.lastMessage;
    /* دستهٔ سی‌ویک: self-chat نام/آواتارِ ویژه دارد تا از پیویِ معمولی متمایز شود. */
    const isSaved = f.saved || (currentUser && f.username === currentUser.username);
    const dispName = isSaved ? 'پیام‌های ذخیره‌شده' : f.username;
    const dispAvatar = isSaved
      ? `<div class="avatar-circle saved-avatar"><span class="name-initial" style="font-size:18px">🔖</span></div>`
      : `<div class="avatar-circle">${f.avatar && f.avatar !== '/cdn/default-avatar.png' ? `<img src="${f.avatar}">` : `<span class="name-initial">${getInitial(f.username)}</span>`}</div>`;
    /* آیتم ۶: «پیام خصوصی» یک برچسب بی‌معلومات بود؛ هر ردیف یا پیامِ واقعیِ خودش را
       نشان میدهد یا - وقتی هنوز چیزی رد و بدل نشده - دعوت به شروعِ گفتگو را. */
    let preview = isSaved ? 'نکته‌ها و فایل‌های ذخیره‌شده' : ((f.unread || 0) > 0 ? 'پیام خوانده نشده' : 'گفتگو را شروع کنید');
    let prefix = '';
    if (last) {
      var _currentUser4, _currentUser5, _currentUser6;
      // Check if I sent this message
      const isMine = last.from === ((_currentUser4 = currentUser) === null || _currentUser4 === void 0 ? void 0 : _currentUser4.username) || last.from_username === ((_currentUser5 = currentUser) === null || _currentUser5 === void 0 ? void 0 : _currentUser5.username) || last.from_user_id === ((_currentUser6 = currentUser) === null || _currentUser6 === void 0 ? void 0 : _currentUser6.id);
      if (isMine) prefix = 'شما: ';
      if (last.kind === 'sticker') preview = 'استیکر';else if (last.kind === 'image') preview = 'تصویر';else if (last.kind === 'voice') preview = 'پیام صوتی';else if (last.kind === 'poll') preview = '📊 ' + (last.content || 'نظرسنجی');else if (last.kind === 'gameroom') preview = '🎮 روم بازی';else preview = last.content || preview;
    }
    // Unread count badge
    const unread = f.unread || 0;
    const unreadBadge = unread > 0 ? `<span class="chat-unread-badge">${unread > 99 ? '99+' : unread}</span>` : '';
    /* Item 13: the username rides along in a data attribute so the long-press
       handler can find the conversation without parsing the onclick, and the
       pin mark sits inside the name line so the pinned block reads as pinned
       before the order has even registered. */
    const pinMark = f.pinned ? `<span class="chat-pin-mark">${svgIcon('pin', 11)}</span>` : '';
    return `
      <div class="chat-list-row compact${f.pinned ? ' is-pinned' : ''}${isSaved ? ' is-saved' : ''}" data-user="${escapeHtml(f.username)}" onclick="enterPM('${escapeHtml(f.username)}')">
        ${dispAvatar}
        <div class="info">
          <div class="name">${pinMark}${nameMarksHtml(f, badgeSvg(f.badge))}<bdi>${escapeHtml(dispName)}</bdi></div>
          <div class="last"><span class="last-prefix">${prefix}</span><bdi>${escapeHtml(String(preview).slice(0, 40))}</bdi></div>
        </div>
        <div class="meta-side">
          <div class="time-side">${last ? fmtTime(last.created_at || last.time) : ''}</div>
          ${unreadBadge}
        </div>
      </div>`;
  }).join('');
  renderStaffOnList();
}
function renderStaffOnList() {
  /* دستهٔ بیست‌وسوم: «کد پرسنل از عدد 1 به بالا ... عدد یک یعنی اول لیست نمایش داده میشه و
     مقامش بیشتره». ترتیبِ دستیِ قبلی (priorityOrder) حذف شد؛ حالا ترتیبِ عددیِ صعودیِ staff_code
     است (۱ اول، بعد ۲، ...) و کدهای خالی/غیرعددی در انتها. */
  const excludeUsernames = ['moros'];
  const eligible = staffList.filter(u =>
    u.role !== 'creator' &&
    !excludeUsernames.includes(String(u.username || '').toLowerCase()) &&
    !!(u.staff_code || u.staffCode)
  );
  const codeNum = v => {
    const m = String(v == null ? '' : v).trim();
    return /^[0-9]+$/.test(m) ? parseInt(m, 10) : null;
  };
  const sortFn = (a, b) => {
    const ca = codeNum(a.staff_code || a.staffCode), cb = codeNum(b.staff_code || b.staffCode);
    if (ca !== null && cb !== null) return (ca - cb) || String(a.username || '').localeCompare(String(b.username || ''));
    if (ca !== null) return -1;
    if (cb !== null) return 1;
    return String(a.username || '').localeCompare(String(b.username || ''));
  };
  const ordered = eligible.sort(sortFn);
  const list = $('staff-list');
  if (!list) return;
  list.innerHTML = ordered.map(u => {
    let ringCls = u.role === 'moderator' ? 'purple-ring' : u.role === 'senior' ? 'blue-ring' : 'orange-ring';
    let roleTxt = u.role === 'moderator' ? `ناظر ${u.staff_code || ''}` : u.role === 'senior' ? `پشتیبان ارشد ${u.staff_code || ''}` : `پشتیبان ${u.staff_code || ''}`;
    const cachedSrc = u.avatar && u.avatar !== '/cdn/default-avatar.png' ? escapeHtml(cachedImgSrc(u.avatar)) : null;
    const avatarHtml = cachedSrc ? `<img src="${cachedSrc}" loading="lazy">` : `<span class="name-initial">${getInitial(u.username)}</span>`;
    return `<div class="chat-list-row compact" onclick="enterPM('${escapeHtml(u.username)}')">
        <div class="avatar-circle ${ringCls}">${avatarHtml}</div>
        <div class="info">
          <div class="name">${badgeSvg(u.badge)} ${escapeHtml(u.username)}</div>
          <div class="last">${roleTxt}</div>
        </div>
        <div class="meta-side">
          <div class="time-side"><span class="online-dot-mini"></span></div>
        </div>
      </div>`;
  }).join('');
}

// ============= GEM SHOP =============
let _gemShopData = null;

async function renderGemShop() {
  const grid = $('shop-grid');
  if (!grid || !isShopTabOpen('gem')) return;
  const paint = ++_gemShopPaint;
  try {
    const er = await fetch('/api/economy', { headers: { Authorization: 'Bearer ' + authToken } });
    const ed = await er.json();
    if (ed.success) { _gemShopData = ed; if (ed.economy) { _economyInfo = ed.economy; updateGameModeCards(); } }
  } catch(_) {}
  const convRate = _gemShopData?.coinToGemRate || { coins: 100, gems: 10 };
  const taskRewards = _gemShopData?.taskRewards || {};
  const socialLinks = _gemShopData?.socialLinks || {};
  let dailyClaimed = false;
  try {
    const ud = await fetch('/api/me', { headers: { Authorization: 'Bearer ' + authToken } });
    const um = await ud.json();
    if (um.success && um.user) {
      const today = new Date().toISOString().slice(0,10);
      dailyClaimed = um.user.last_daily_reward && String(um.user.last_daily_reward).slice(0,10) === today;
    }
  } catch(_) {}
  if (paint !== _gemShopPaint || !isShopTabOpen('gem')) return;
  const gems = currentUser?.gems || 0;
  const coins = currentUser?.coins || 0;
  const tasks = [
    { type: 'telegram',      icon: '📱', name: 'تلگرام',        reward: taskRewards.telegram||50,
      link: socialLinks.telegram?.link||'#', linkText: socialLinks.telegram?.id||'@BlackBoard_ir',
      desc: socialLinks.telegram?.desc||'عضویت در کانال تلگرام', placeholder: 'آیدی تلگرام (@username)' },
    { type: 'rubika',        icon: '📲', name: 'روبیکا',         reward: taskRewards.rubika||40,
      link: socialLinks.rubika?.link||'#', linkText: socialLinks.rubika?.id||'@BlackBoard_ir',
      desc: socialLinks.rubika?.desc||'عضویت در کانال روبیکا', placeholder: 'شناسه روبیکا' },
    { type: 'myket_review',  icon: '⭐', name: 'نظر مایکت',      reward: taskRewards.myket_review||60,
      link: socialLinks.myket_review?.link||'myket://details?id=ir.BlackBoard', linkText: 'مشاهده در مایکت',
      desc: socialLinks.myket_review?.desc||'امتیاز ۵ ستاره در مایکت', placeholder: 'نام کاربری مایکت' },
    { type: 'bazaar_review', icon: '🏪', name: 'نظر کافه‌بازار',  reward: taskRewards.bazaar_review||50,
      link: socialLinks.bazaar_review?.link||'bazaar://details?id=ir.BlackBoard', linkText: 'مشاهده در بازار',
      desc: socialLinks.bazaar_review?.desc||'امتیاز ۵ ستاره در کافه‌بازار', placeholder: 'نام کاربری کافه‌بازار' }
  ];
  grid.innerHTML = `
    <div style="grid-column:1/-1;background:linear-gradient(135deg,rgba(134,239,172,.08),rgba(167,139,250,.08));border:1px solid rgba(134,239,172,.15);border-radius:18px;padding:18px;display:grid;grid-template-columns:1fr 1fr;gap:12px">
      <div style="text-align:center;background:rgba(0,0,0,.2);border-radius:12px;padding:12px">
        <div style="font-size:10px;color:var(--text-dim);margin-bottom:4px">💎 بلک جم</div>
        <div style="font-size:26px;font-weight:900;color:#86efac" id="gem-balance-display">${gems.toLocaleString('fa-IR')}</div>
      </div>
      <div style="text-align:center;background:rgba(0,0,0,.2);border-radius:12px;padding:12px">
        <div style="font-size:10px;color:var(--text-dim);margin-bottom:4px">🪙 بلک کوین</div>
        <div style="font-size:26px;font-weight:900;color:#fbbf24">${coins.toLocaleString('fa-IR')}</div>
      </div>
    </div>
    <div style="grid-column:1/-1;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:16px;padding:16px">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px">
        <span style="font-size:28px">🎰</span>
        <div style="flex:1"><div style="font-weight:800;font-size:15px">جایزه روزانه</div><div style="font-size:12px;color:var(--text-dim)">هر روز بین ۱۰ تا ۵۰ بلک جم رایگان</div></div>
        <div style="background:rgba(134,239,172,.15);color:#86efac;border-radius:10px;padding:4px 10px;font-size:11px;font-weight:800">تا ۵۰ 💎</div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:12px">
        <span style="background:rgba(255,255,255,.06);border-radius:20px;padding:3px 8px;font-size:11px">10💎 ۵۰٪</span>
        <span style="background:rgba(255,255,255,.06);border-radius:20px;padding:3px 8px;font-size:11px">20💎 ۲۸٪</span>
        <span style="background:rgba(255,255,255,.06);border-radius:20px;padding:3px 8px;font-size:11px">30💎 ۱۴٪</span>
        <span style="background:rgba(255,255,255,.06);border-radius:20px;padding:3px 8px;font-size:11px">40💎 ۶٪</span>
        <span style="background:rgba(255,255,255,.06);border-radius:20px;padding:3px 8px;font-size:11px">50💎 ۲٪</span>
      </div>
      <button id="daily-reward-btn" onclick="claimDailyReward()" style="width:100%;padding:12px;border-radius:12px;font-size:14px;font-weight:800;cursor:pointer;border:1px solid;background:${dailyClaimed ? 'rgba(255,255,255,.05)' : 'linear-gradient(180deg,rgba(0,230,118,.35),rgba(0,77,30,.5))'};border-color:${dailyClaimed ? 'rgba(255,255,255,.1)' : 'rgba(0,230,118,.6)'};color:#fff;${dailyClaimed ? 'opacity:.6;cursor:default' : ''}" ${dailyClaimed ? 'disabled' : ''}>
        ${dailyClaimed ? '✓ جایزه امروز دریافت شده — فردا بیا' : '🎁 دریافت جایزه روزانه'}
      </button>
      <div id="daily-reward-msg" style="margin-top:8px;font-size:12px;text-align:center"></div>
    </div>
    <div style="grid-column:1/-1;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:16px;padding:16px">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px">
        <span style="font-size:28px">🔄</span>
        <div><div style="font-weight:800;font-size:15px">تبدیل بلک کوین به بلک جم</div>
        <div style="font-size:12px;color:var(--text-dim)">هر <b style="color:#fbbf24">${convRate.coins} 🪙 کوین</b> = <b style="color:#86efac">${convRate.gems} 💎 جم</b></div></div>
      </div>
      <div style="display:flex;gap:8px;margin-bottom:8px">
        <input id="convert-amount" type="number" min="${convRate.coins}" step="${convRate.coins}" placeholder="${convRate.coins} کوین" style="flex:1;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.15);border-radius:12px;padding:12px;color:#fff;font-size:14px;text-align:center">
        <button onclick="setMaxConvert()" style="padding:12px;border-radius:12px;background:rgba(167,139,250,.2);color:#c4b5fd;border:1px solid rgba(167,139,250,.3);font-size:12px;font-weight:800;white-space:nowrap">حداکثر</button>
      </div>
      <div id="convert-preview" style="font-size:13px;color:var(--text-dim);margin-bottom:10px;min-height:20px;text-align:center"></div>
      <button onclick="doConvert()" style="width:100%;padding:12px;border-radius:12px;font-size:14px;font-weight:800;cursor:pointer;background:linear-gradient(180deg,rgba(64,196,255,.35),rgba(1,87,155,.5));border:1px solid rgba(64,196,255,.6);color:#fff">🔄 تبدیل</button>
    </div>
    <div style="grid-column:1/-1"><div class="shop-section-title" style="margin-bottom:8px">💎 دریافت رایگان بلک جم</div><div style="font-size:12px;color:var(--text-dim);margin-bottom:14px">مأموریت را انجام دهید، شناسه خود را وارد کنید. پس از بررسی بلک جم واریز می‌شود.</div></div>
    ${tasks.map(task => `
      <div style="grid-column:1/-1;background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.07);border-radius:16px;padding:14px">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
          <span style="font-size:28px">${task.icon}</span>
          <div style="flex:1"><div style="font-weight:800;font-size:14px">${task.name}</div><div style="font-size:12px;color:var(--text-dim)">${task.desc}</div></div>
          <div style="background:rgba(134,239,172,.15);color:#86efac;border-radius:10px;padding:4px 10px;font-size:12px;font-weight:800">+${task.reward} 💎</div>
        </div>
        <a href="${task.link}" target="_blank" rel="noopener" style="display:block;background:rgba(167,139,250,.15);border:1px solid rgba(167,139,250,.25);border-radius:10px;padding:8px 12px;color:#c4b5fd;font-size:12px;text-decoration:none;text-align:center;margin-bottom:8px;font-weight:700">🔗 ${task.linkText}</a>
        <div style="display:flex;gap:8px">
          <input type="text" placeholder="${task.placeholder}" id="task-input-${task.type}" style="flex:1;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:10px 12px;color:#fff;font-size:13px">
          <button onclick="submitTask('${task.type}')" style="padding:10px 16px;border-radius:10px;font-size:13px;font-weight:800;cursor:pointer;white-space:nowrap;background:linear-gradient(180deg,rgba(255,145,0,.4),rgba(127,80,0,.5));border:1px solid rgba(255,145,0,.6);color:#fff">ثبت ✓</button>
        </div>
      </div>`).join('')}`;
  const ci = document.getElementById('convert-amount');
  if (ci) ci.oninput = () => {
    const amt = parseInt(ci.value)||0, prev = document.getElementById('convert-preview');
    if (!prev) return;
    if (amt < convRate.coins) { prev.innerHTML = amt > 0 ? `<span style="color:#f87171">حداقل ${convRate.coins} کوین</span>` : ''; }
    else if (amt % convRate.coins !== 0) { prev.innerHTML = `<span style="color:#f87171">مضربی از ${convRate.coins}</span>`; }
    else { prev.innerHTML = `<span style="color:#86efac">دریافت: ${Math.floor(amt/convRate.coins)*convRate.gems} 💎 بلک جم</span>`; }
  };
}
function setMaxConvert() {
  const cr = _gemShopData?.coinToGemRate||{coins:100,gems:10};
  const max = Math.floor((currentUser?.coins||0)/cr.coins)*cr.coins;
  const inp = document.getElementById('convert-amount');
  if (inp) { inp.value = max; inp.dispatchEvent(new Event('input')); }
}
window.setMaxConvert = setMaxConvert;
async function claimDailyReward() {
  const btn = document.getElementById('daily-reward-btn');
  const msg = document.getElementById('daily-reward-msg');
  if (btn) btn.disabled = true;
  try {
    const d = await fetch('/api/gems/daily', { method:'POST', headers:{ Authorization:'Bearer '+authToken } }).then(r=>r.json());
    if (d.success) {
      if (currentUser) { currentUser.gems = d.gems; updateUserUI(); }
      const gd = document.getElementById('gem-balance-display');
      if (gd) gd.innerText = d.gems.toLocaleString('fa-IR');
      toast(`🎁 +${d.reward} 💎 بلک جم دریافت کردید!`);
      if (msg) msg.innerHTML = `<span style="color:#86efac">✓ ${d.reward} جم دریافت شد — فردا برگرد</span>`;
      if (btn) { btn.innerText = '✓ جایزه امروز دریافت شده'; btn.style.opacity = '.5'; }
    } else {
      if (msg) msg.innerHTML = `<span style="color:#f87171">${d.error||'خطا'}</span>`;
      if (btn) btn.disabled = false;
    }
  } catch(e) { if (btn) btn.disabled = false; toast('خطا', 'error'); }
}
window.claimDailyReward = claimDailyReward;
async function doConvert() {
  const cr = _gemShopData?.coinToGemRate||{coins:100,gems:10};
  const amount = parseInt(document.getElementById('convert-amount')?.value)||0;
  if (amount < cr.coins) { toast(`حداقل ${cr.coins} بلک کوین`,'error'); return; }
  if (amount % cr.coins !== 0) { toast(`مضربی از ${cr.coins}`,'error'); return; }
  try {
    const d = await fetch('/api/gems/convert',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+authToken},body:JSON.stringify({coins:amount})}).then(r=>r.json());
    if (d.success) { if (currentUser) { currentUser.coins=d.coins; currentUser.gems=d.gems; updateUserUI(); } toast(`✓ ${amount}🪙 → ${d.gemsAdded}💎`); renderGemShop(); }
    else toast(d.error,'error');
  } catch(e) { toast('خطا','error'); }
}
window.doConvert = doConvert;
async function submitTask(taskType) {
  const inp = document.getElementById('task-input-'+taskType);
  const socialId = inp?.value?.trim();
  if (!socialId) { toast('شناسه را وارد کنید','error'); return; }
  try {
    const d = await fetch('/api/gems/task',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+authToken},body:JSON.stringify({taskType,socialId})}).then(r=>r.json());
    if (d.success) { toast(`✓ ثبت شد — +${d.reward}💎 پس از بررسی`); if (inp) { inp.disabled=true; inp.value='✓ ثبت شد'; } }
    else toast(d.error,'error');
  } catch(e) { toast('خطا','error'); }
}
window.submitTask = submitTask;
/* ===== آیتم ۲۰ (دستهٔ سوم): چترومهای ساختهشده در پنلِ سازنده =====
   کاربر خواست «۲ تا چت روم دیگه هم اضافه بشه در پایین چت روم عمومی» و «چت روم ها از پنل
   سازنده توسط سازنده بشه اسم شون عکس پروفایل شون ویرایش کرد و حذف یا اضافه کرد چت روم رو».
   یک چتروم در این اپ یک *سطر* در جدول chat_rooms است، نه یک عضوِ enum: سرور همهجا roomId
   را رشته میگیرد و با SELECT راستیآزمایی میکند (handleMessage، handleRoomHistory،
   handlePin، POST /api/send-message). تنها جایی که سه نوعِ قدیمی را hardcode کرده بود همین
   کلاینت بود - enterRoom فقط public/province/official را میپذیرفت و بعد return میکرد.
   پس اینجا یک مسیرِ چهارمِ «بر اساسِ id» اضافه شد، نه بازنویسیِ آن سه مسیر.
   فهرست از /api/rooms میآید نه از یک آرایهٔ محلی، چون isMod و mutedUntil و banned وضعیتِ
   *همین کاربر* در *همین لحظه*اند: هیچ حدسِ محلی نمیتواند جایشان را بگیرد (قاعدهٔ کلیِ
   امنیتیِ پروژه - هر gate سمت کلاینت باید از دادهٔ سرور بخواند نه از تستِ نامِ نقش). */
let ROOMS = [];

function findRoom(id) {
  return ROOMS.find(r => r.id === id) || null;
}
function isRoomModOf(id) {
  const r = findRoom(id);
  return !!(r && r.isMod);
}
/* تا وقتی فهرست نرسیده هیچ اختیاری داده نمیشود؛ شک به نفعِ «نداری» است نه «داری». دکمهٔ
   اشتباهِ دیدهشده بدتر از دکمهٔ ندیدهشده است: سرور هم ردش میکند و کاربر یک خطای بیهدف
   میبیند. به همان دلیل خطا در fetch بیصداست - نبودنِ چترومهای دستی اپ را خراب نمیکند،
   دو کارتِ ثابتِ بالا همیشه از راهِ init_data کار میکنند. */
function applyRoomDirectory(rooms) {
  ROOMS = rooms;
  const allowed = new Set(ROOMS.filter(room => !room.banned || isStaff()).map(room => room.id));
  for (const id of groupAttention.keys()) if (!allowed.has(id)) groupAttention.delete(id);
  for (const room of ROOMS) if (allowed.has(room.id)) groupReceipt(room.id,room.attention,false);
  const room = findRoom(currentRoom?.id);
  if (room && chatState.type === 'room' && currentRoom.id !== OFFICIAL_ROOM_ID) {
    currentRoom.name = room.name;
    $('ch-title').textContent = room.name;
    if (room.isMod) $('ch-title').insertAdjacentHTML('beforeend',' <span class="ch-mod-tag">سرناظر</span>');
    if (room.avatar) $('ch-avatar').innerHTML = roomAvatarHtml(room);
  }
  const general = findRoom('public');
  if (general) {
    const label = $('room-card')?.querySelector('.name');
    const avatar = $('room-card')?.querySelector('.avatar-circle');
    if (label) label.textContent = general.name;
    if (avatar && general.avatar) {
      avatar.style.position = 'relative'; avatar.innerHTML = roomAvatarHtml(general);
    }
  }
  renderCustomRoomCards();
  paintGroupUnread();
}


/* حرفِ نخستِ نام *زیرِ* عکس میآید، نه کنارش: اگر عکس بارگذاری نشد onerror همان img را
   remove میکند و حرفِ پشتش دیده میشود. با display:none پنهانش نکردم چون آنوقت هم جای
   خالیِ img در چیدمان میماند و هم حرف زیرش وسط نمیافتد. */
function roomAvatarHtml(room) {
  const nm = String((room && room.name) || '').trim();
  const ch = escapeHtml(nm.slice(0, 1) || 'B');
  const src = room && room.avatar ? escapeHtml(String(room.avatar)) : '';
  return `<span class="rm-av-ch">${ch}</span>` +
    (src ? `<img class="rm-av-img" src="${src}" alt="" onerror="this.remove()">` : '');
}

/* چترومهای دستی *بعد از* کارتِ چترومِ عمومی رندر میشوند، چون کاربر جای دقیقشان را گفت.
   ظرفشان یک div جداست (custom-rooms-wrap) تا رندرِ دوبارۀ این فهرست هرگز به دو کارتِ ثابتِ
   بالای آن (#channel-card و #room-card) دست نزند - آن دو منطقِ roomCardKind و کانال رسمی
   را دارند و بازنویسی‌شان یعنی شکستنِ چیزی که کار میکند. */
function renderCustomRoomCards() {
  const box = $('custom-rooms-wrap');
  if (!box) return;
  /* system=true یعنی public / کانال رسمی / p_ استان. آن سه کارتِ خودشان را دارند، پس اینجا
     فقط چترومهای r_* میمانند. فیلتر از کلاینت است نه سرور، چون همان /api/rooms باید به
     کارتِ استان هم isMod بدهد و یک فهرستِ دوم ساختن دو round-trip به ازای هر اتصال است. */
  const provinces = ROOMS.filter(r => r.kind === 'province');
  const provinceBox = $('province-rooms-wrap');
  if (provinceBox) {
    provinceBox.innerHTML = provinces.map(customRoomCardHtml).join('');
    provinces.forEach(updateCustomRoomPreview);
  }
  const list = [...(provinceBox ? [] : provinces), ...ROOMS.filter(r => !r.system)];
  if (!list.length) { box.innerHTML = ''; return; }
  box.innerHTML = list.map(customRoomCardHtml).join('');
  list.forEach(updateCustomRoomPreview);
}

function customRoomCardHtml(r) {
  const banned = !!r.banned;
  const muted = !!(r.mutedUntil && r.mutedUntil > Date.now());
  /* کارتِ اخراج‌شده onclick نمیگیرد. اگر میگرفت و enterCustomRoom ردش میکرد، کاربر یک
     «تلنگرِ مرده» حس میکرد که بدتر از نبودنِ دکمه است. */
  const click = banned ? '' : ` onclick="enterCustomRoom('${escapeAttr(r.id)}')"`;
  const tag = r.isMod
    ? '<span class="rm-tag rm-tag-mod">سرناظر</span>'
    : banned ? '<span class="rm-tag rm-tag-ban">اخراج</span>'
    : muted ? '<span class="rm-tag rm-tag-mute">سکوت</span>'
    : `<span class="rm-tag">${r.kind === 'province' ? 'استانی' : 'چتروم'}</span>`;
  return `<div class="chat-list-row custom-room-card${banned ? ' is-banned' : ''}${r.isMod ? ' is-mod' : ''}" id="cr-${escapeAttr(r.id)}" data-room-unread="${escapeAttr(r.id)}"${click}>
    <div class="avatar-circle rm-av">${roomAvatarHtml(r)}</div>
    <div class="info">
      <div class="name">${escapeHtml(r.name || r.id)}</div>
      <div class="last" id="cr-last-${escapeAttr(r.id)}">پیام جدیدی نیست</div>
    </div>
    <div class="room-card-side">
      <div class="time-side" id="cr-time-${escapeAttr(r.id)}"></div>
      ${tag}
    </div>
  </div>`;
}

function enterCustomRoom(id) {
  const r = findRoom(id);
  /* نبودنِ چتروم در فهرست سه علت دارد: حذف شده، rooms_changed نرسیده، یا id دستی ساخته شده.
     هر سه با یک گرفتنِ دوباره حل میشوند، پس همان کار را میکنیم و کاربر را در یک خطای خشک
     رها نمیکنیم. */
  if (!r) { toast('این چتروم پیدا نشد', 'error'); loadRooms(true); return; }
  /* اخراج ممنوعیتِ *ورود* است نه فقط ممنوعیتِ نوشتن. اگر صفحه باز شود و سرور تاریخچه را
     رد کند، کاربر یک اتاقِ خالیِ بیخطا میبیند و «اخراج» تشریفاتی میشود. */
  if (r.banned) { toast('شما از این چتروم اخراج شدهاید', 'error'); return; }
  enterRoom(id);
}
window.enterCustomRoom = enterCustomRoom;

/* پیشنمایشِ آخرین پیام، با همان نگاشتِ اموجیِ updatePublicLastMsg (😊 📷 🎤 📊 🎮).
   جدا نوشتنش بهجای تعمیمِ آن تابع عمدی است: updatePublicLastMsg به roomCardRoomId() و
   کارتِ roomCardKind گره خورده و دستکاریاش همان دو کارتِ ثابت را به خطر میانداخت.
   innerText است نه innerHTML: نامِ نویسنده دادهٔ کاربر است و این مسیر escapeHtml را دور
   میزند، پس جایی برای markupِ تزریقشده نمیماند (کارتِ عمومی innerHTML دارد و escape میکند). */
function updateCustomRoomPreview(r) {
  const msgEl = document.getElementById('cr-last-' + r.id);
  const timeEl = document.getElementById('cr-time-' + r.id);
  if (!msgEl) return;
  if (r.banned) {
    msgEl.innerText = 'از این چتروم اخراج شدهاید';
    if (timeEl) timeEl.innerText = '';
    return;
  }
  const msgs = allMessages[r.id] || [];
  const last = msgs[msgs.length - 1];
  if (!last) {
    msgEl.innerText = r.isMod ? 'شما سرناظرِ این چتروم هستید' : 'پیام جدیدی نیست';
    if (timeEl) timeEl.innerText = '';
    return;
  }
  const preview = last.kind === 'sticker' ? '😊' : last.kind === 'image' ? '📷'
    : last.kind === 'voice' ? '🎤' : last.kind === 'poll' ? '📊'
    : last.kind === 'gameroom' ? '🎮' : String(last.content || '');
  const who = String(last.username || '');
  msgEl.innerText = who ? `${who}: ${preview.slice(0, 40)}` : preview.slice(0, 40);
  if (timeEl) timeEl.innerText = fmtTime(last.created_at || last.time || Date.now());
}
/* با هر پیامِ تازه فقط همان یک کارت بهروز میشود، نه کلِ فهرست - فهرستِ چترومها کوچک است
   ولی این در هر پیامِ هر اتاقی صدا زده میشود. id از روی roomId ساخته میشود و قالبش
   r_[a-z0-9_]{2,22} است (validRoomIdِ سرور)، پس همیشه id معتبری است. اگر کارت در DOM
   نباشد - یعنی کاربر در زیربرگهٔ «پیوی شخصی» است - بیصدا رد میشود. */
function updateCustomRoomPreviewById(roomId) {
  const r = findRoom(roomId);
  if (r && !r.system) updateCustomRoomPreview(r);
}

/* ===== سرناظرِ چتروم =====
   کاربر سه دسترسی خواست و نه بیشتر: «فقط دسترسی سکوت کاربران دیگر و اخراج شونو داشته
   باشند و سنجاق کردن». سنجاق در همان ردیفِ کنشهای پیام نشست (دکمهٔ همیشگی، فقط gate‌اش
   عوض شد)، و این چهار کنشِ باقیمانده در یک برگه - چون چهار دکمهٔ جدا در ردیفِ کنشها
   کنارِ هفت دکمهٔ موجود جای ردیف را میگرفت و از صفحه بیرون میزد. برگه از modPrompt
   میرود (قاعدهٔ پروژه: هرگز window.prompt) تا همان لایهبندی و همان استایلِ بقیهٔ
   دیالوگهای مدیریت را داشته باشد و یک لایهٔ تازه زیرِ لایهٔ بازکننده‌اش ساخته نشود. */
const ROOM_MOD_ACTS = { mute: 1, unmute: 1, kick: 1, unkick: 1 };
async function openRoomModSheet(username, roomId) {
  const r = findRoom(roomId);
  if (!r || !r.isMod) {
    toast('شما سرناظرِ این چتروم نیستید', 'error');
    loadRooms(true);
    return;
  }
  const res = await modPrompt({
    title: 'سرناظرِ ' + r.name,
    note: 'کنش روی @' + username,
    fields: [
      { key: 'act', label: 'کنش', type: 'select', options: [
        ['mute', 'سکوت دادن'],
        ['unmute', 'برداشتن سکوت'],
        ['kick', 'اخراج از چتروم'],
        ['unkick', 'بازگرداندن به چتروم']
      ] },
      { key: 'hours', label: 'مدت', type: 'select', value: '24', options: [
        ['1', '۱ ساعت'],
        ['6', '۶ ساعت'],
        ['24', '۲۴ ساعت'],
        ['168', '۷ روز'],
        ['0', 'دائم']
      ] },
      { key: 'reason', label: 'دلیل (اختیاری)', type: 'textarea', max: 200, ph: 'چرا این کنش؟' }
    ],
    confirmText: 'اعمال',
    confirmClass: 'blue'
  });
  if (!res) return;
  /* whitelist دوباره از نوعِ کنش، هرچند از selectِ خودمان میآید: نوع مستقیماً در *نامِ*
     پیامِ WS ساخته میشود و یک مقدارِ دستکاریشده میتوانست به هر شاخهٔ room-mod-* برسد،
     از جمله شاخه‌هایی که بعداً اضافه میشوند. یک object ثابت، نه startsWith. */
  if (!ROOM_MOD_ACTS[res.act]) return;
  const hours = parseInt(res.hours);
  /* hours=0 یعنی دائم و سرور هم همان قرارداد را دارد (permanent → until_ts=0). یک ساعتِ
     پیشفرضِ ۱ گذاشتم تا parseIntِ خالی تصادفاً «دائم» نسازد - دائم باید *انتخاب* شود. */
  send('room-mod-' + res.act, {
    roomId,
    username,
    hours: hours > 0 ? hours : 1,
    permanent: hours === 0,
    reason: String(res.reason || '').slice(0, 200)
  });
}
window.openRoomModSheet = openRoomModSheet;


/* وضعیتِ مجازاتِ چتروم برای خودِ کاربرِ واردشده. سرور پیشتر این دو را با
   getRoomPens محاسبه کرده و در پاسخِ /api/rooms گذاشته است؛ اینجا فقط از همان
   کشِ ROOMS میخوانیم تا applyComposerAccess یک درخواستِ شبکه اضافه نکند.
   mutedUntil صفر یعنی دائم (kick تا اطلاعِ بعدی)، پس مقایسه با now کافی است. */
function roomPenOf(id) {
  const r = findRoom(id);
  if (!r) return { muted: false, banned: false };
  return {
    muted: !!(r.mutedUntil && Number(r.mutedUntil) > Date.now()),
    banned: !!r.banned
  };
}
window.roomPenOf = roomPenOf;

let groupLinkOpened = false;
let storyLinkOpened = false;
function openFriendStoryLink() {
  if (storyLinkOpened || !authToken) return;
  const id = new URLSearchParams(location.search).get('story');
  if (!/^[a-f0-9]{32}$/.test(id || '')) return;
  storyLinkOpened = true;
  goto('chats');
  window.BBFriendStories?.openLink(id);
}
function openGroupChatLink() {
  if (groupLinkOpened) return;
  const room = new URLSearchParams(location.search).get('group');
  if (!room || !/^(public|official|staff_private|[rp]_[a-z0-9_]{2,24})$/.test(room)) return;
  groupLinkOpened = true;
  goto('chats');
  if (room === 'public' || room === OFFICIAL_ROOM_ID) enterRoom(room);
  else loadRooms().then(() => enterRoom(room));
}

function renderStaffHistory(items, replace) {
  if (!chatState.inChatroom || currentRoom?.id !== 'staff_private') return;
  const messages = items.map(item => ({
    id: item.id, roomId: 'staff_private', username: String(item.author || ''), bot: Boolean(item.bot),
    badge: item.bot ? 'verified' : null, kind: item.kind || 'text', content: String(item.content || ''),
    url: item.url, poll: item.poll, time: Number(item.time) || Date.now()
  }));
  if (replace) {
    allMessages.staff_private = messages;
    renderMessages(messages);
    return;
  }
  const known = allMessages.staff_private || (allMessages.staff_private = []);
  for (const msg of messages) {
    if (known.some(other => other.id === msg.id)) continue;
    known.push(msg);
    addMessageToDOM(msg);
  }
  if (known.length > 200) {
    for (const old of known.splice(0, known.length - 200)) $('msg-' + old.id)?.remove();
  }
  scrollChatToBottom();
}

function enterRoom(type) {
  flushChatRead();
  saveChatPosition();
  window.pauseChatVoice?.();
  closeEditDialog();
  window.BBStaffRoom?.close();
  resetConversationTools();
  // Hide PM-only header buttons
  const scrollTopBtn = $('ch-scroll-top-btn');
  const deleteBtn = $('ch-delete-btn');
  if (scrollTopBtn) scrollTopBtn.style.display = 'none';
  if (deleteBtn) deleteBtn.style.display = 'none';
  let roomId, name, customRoom = null;
  if (type === 'public') {
    roomId = 'public';
    name = findRoom(roomId)?.name || 'چت روم عمومی بلک بورد';
  } else if (type === 'province') {
    roomId = `p_${currentUser.province || 'tehran'}`;
    name = findRoom(roomId)?.name || provinceLabel(currentUser.province);
  } else if (type === 'official') {
    roomId = OFFICIAL_ROOM_ID;
    name = 'کانال رسمی بلک بورد';
  } else {
    /* آیتم ۲۰ (دستهٔ سوم): چهارمین مسیر - چترومِ دستی. enterRoom تا امروز تنها سه نوعِ
       hardcode را میپذیرفت و بقیه را با return رد میکرد، پس چترومهای ساختهشده در پنلِ
       سازنده هیچ راهی به صفحهٔ چت نداشتند. اینجا خودِ type یک roomId است (همان رسمِ
       validRoomIdِ سرور: r_ و بعد ۲ تا ۲۲ نویسهٔ کوچک). نام و عکس از فهرستی خوانده
       میشود که /api/rooms برگردانده، نه از یک حدسِ محلی - یک چترومِ تغییرنامیافته باید
       همان نامِ تازه را نشان بدهد، بدونِ اینکه کلاینت از چیزی خبر داشته باشد. */
    const _cr = findRoom(type);
    if (!_cr) {
      /* فهرست کهنه، یا چترومی که سازنده حذفش کرده. کلیکِ بیسر و صدا بدترین پاسخ است:
         کاربر فکر میکند اپ خراب شده. پس یک پیامِ روشن و یک گرفتنِ دوبارهٔ فهرست. */
      toast('این چت روم پیدا نشد', 'error');
      loadRooms(true);
      return;
    }
    customRoom = _cr;
    roomId = _cr.id;
    name = _cr.name || _cr.id;
  }
  /* دستهٔ نیتیو (اسکچور‌پرو): اگر اپ اندروید پلِ «Android.openChatroom» را به WebView
     تزریق کرده باشد، به‌جای صفحهٔ چتِ داخلِ WebView اکتیویتیِ نیتیو را باز می‌کنیم —
     UIِ جاوا/XMLِ جدا که به همان WebSocket وصل می‌شود. در مرورگرِ معمولی (بدونِ پل)
     به رفتارِ قبلی می‌افتیم. */
  try {
    if (type === 'official' && typeof window.Android === 'object' && typeof window.Android.openChatroom === 'function') {
      window.Android.openChatroom(roomId, name);
      return;
    }
  } catch (_eNative) {}
  chatState.inChatroom = true;
  chatState.type = 'room';
  syncPrivateView();
  chatState.partner = null;
  cancelReply();
  currentRoom = {
    id: roomId,
    name,
    /* آیتم ۲۰: برای چترومِ دستی type همان id میشود که بی‌معناست. 'custom' گذاشتم چون
       تنها خوانندهٔ currentRoom.type (شاخهٔ room_history) همان مقدار را بازمیگرداند و
       هیچ منطقی به 'public' بودنش وابسته نیست - ولی یک فیلدِ کج‌نام در state مشترک،
       دامِ نفرِ بعدی است. */
    type: customRoom ? 'custom' : type
  };
  window.BBRoomVoice?.watch(roomId);
  setRoomHistoryWindow(roomId);
  roomHistoryWindow.seekUnread = !!groupAttention.get(roomId)?.count;
  /* The channel is a broadcast room, so the composer is removed rather than disabled for
     readers — a greyed-out input invites tapping and the server would refuse anyway. */
  applyComposerAccess();
  $('chatroom-screen').classList.add('active');
  window.BBMatchOffers?.render();
  $('ch-title').innerHTML = escapeHtml(name);
  $('ch-sub').innerHTML = `<span class="online-dot"></span><span id="ch-online-count">...</span> آنلاین`;
  $('ch-avatar').innerHTML = '<img src="/cdn/logo-icon.png" onerror="this.outerHTML=\'<span style=&quot;color:#ffd54f; font-weight:900; font-size:22px;&quot;>' + (type === 'public' ? 'B' : '⌂') + '</span>\'">';
  if (findRoom(roomId)?.avatar) $('ch-avatar').innerHTML = roomAvatarHtml(findRoom(roomId));
  refreshStoryAvatar();
  if (roomId === 'staff_private') {
    $('ch-sub').textContent = 'فقط برای پرسنل';
    $('pinned-area')?.classList.remove('visible');
    allMessages.staff_private = [];
    renderMessages([]);
    renderChatroomSong();
    window.BBStaffRoom?.open();
    return;
  }
  // Request room members to update online count
  send('get-room-members', {
    roomId
  });
  /* Render whatever is cached so the screen is never blank, then always ask for the
     full history: the connection bootstrap only preloads a short preview of each
     room, while this request returns the whole 500-message window. */
  const msgs = trimMsgList(allMessages[roomId] || [], displayHistoryLimit(false));
  const resume = roomHistoryWindow.anchor && msgs.some(item => item.id === roomHistoryWindow.anchor.id);
  renderMessages(msgs);
   if (resume) roomHistoryWindow.hydrated = true;
   if (!resume || groupAttention.get(roomId)?.count) send('get-room-history', { roomId, page: true });
  send('get-reactions', { roomId }); // item 7
  /* آیتم ۲۰: عکسِ چترومِ دستی از سرور میآید. سه مسیرِ بالاتر عمداً دست‌نخورده ماندند -
     آواتارِ /cdn/logo-icon.png مالِ خودِ اپ است و عوض کردنش یک رگرسیونِ بصری بود بدونِ
     هیچ سود. برچسبِ «سرناظر» کنارِ عنوان می‌نشیند تا کسی که اختیار دارد بداند چرا
     دکمهٔ مدیریت را در ردیفِ کنشهای پیام می‌بیند؛ اختیارِ واقعی از isModِ سرور است
     و این فقط نمایشش است. */
  if (customRoom) {
    const _av = $('ch-avatar');
    if (_av) _av.innerHTML = roomAvatarHtml(customRoom);
    const _tt = $('ch-title');
    if (_tt && customRoom.isMod) {
      _tt.innerHTML = escapeHtml(name) + ' <span class="ch-mod-tag">سرناظر</span>';
    }
    if (!customRoom.isOpen) {
      const _sb = $('ch-sub');
      if (_sb) _sb.innerHTML = '<span class="ch-muted-note">این چتروم بسته است - فقط خواندنی</span>';
    }
  }
  if (type === 'official') {
    $('ch-title').innerHTML = escapeHtml(name) +
      ' <svg class="ch-verified-svg"><use href="#badge-official"></use></svg>';
    $('ch-sub').innerHTML = '<span id="ch-online-count" style="display:none"></span>کانال رسمی • فقط خواندنی';
  }
  setTimeout(() => window._initScrollBtn && window._initScrollBtn(), 100);
  /* آیتم ۱۰ (دستهٔ چهاردهم): «زیرِ کادرِ چت‌رومِ عمومی یک WAVY seekbar اضافه کن … فقط
     چترومِ عمومی». هر بار که واردِ اتاقی می‌شویم نوار را هم‌گام کن: در عمومی (و روشن‌بودنِ
     گزینه) دیده می‌شود، در بقیهٔ اتاق‌ها پنهان و آهنگ متوقف می‌شود. */
  if (roomId === 'public') {
    /* با ورود مجدد به چت‌روم، قطع‌کردنِ آهنگ از دیالوگ قبلی فراموش می‌شود تا آهنگ دوباره پخش شود؛
       اما دیالوگ درخواستیِ آهنگ فقط با دکمه‌های خودش (قطع/باشه/بستن) بسته می‌شود و ورود به چت‌روم آن را مخفی نمی‌کند. */
    _crSongManualPause = false;
  }
  renderChatroomSong();
}
function enterOfficialChannel() { enterRoom('official'); }
window.enterOfficialChannel = enterOfficialChannel;
function updateOfficialCard() {
  const msgEl = $('official-last-msg');
  if (!msgEl) return;
  const msgs = allMessages[OFFICIAL_ROOM_ID] || [];
  const last = msgs[msgs.length - 1];
  const timeEl = $('official-last-time');
  if (!last) {
    msgEl.innerText = 'اطلاعیه‌ها و آپدیت‌های رسمی';
    if (timeEl) timeEl.innerText = '';
    return;
  }
  const preview = last.kind === 'sticker' ? '😊' : last.kind === 'image' ? '📷'
    : last.kind === 'voice' ? '🎤' : last.kind === 'poll' ? '📊' : last.kind === 'gameroom' ? '🎮' : last.content || '';
  /* Item 16: the preview is the post itself. Naming the admin who published it here would leak the
     one thing the channel hides — Telegram shows the text alone, and so does this. */
  msgEl.innerHTML = escapeHtml(String(preview).replace(/\s+/g, ' ').slice(0, 40));
  if (timeEl) timeEl.innerText = fmtTime(last.created_at || last.time);
}
window.updateOfficialCard = updateOfficialCard;
async function openChannelDialog() {
  $('channel-dialog').classList.add('active');
  const box = $('chd-staff');
  box.innerHTML = '<div class="channel-empty">در حال بارگذاری...</div>';
  try {
    const r = await fetch('/api/official-channel', { headers: { Authorization: 'Bearer ' + authToken } });
    const d = await r.json();
    if (!d.success) { box.innerHTML = '<div class="channel-empty">دریافت اطلاعات ناموفق بود</div>'; return; }
    $('chd-about').innerText = (d.channel && d.channel.about) || '';
    $('chd-posts').innerText = Number((d.channel && d.channel.posts) || 0).toLocaleString('fa-IR');
    if (!d.staff || !d.staff.length) { box.innerHTML = '<div class="channel-empty">گرداننده‌ای ثبت نشده است</div>'; return; }
    box.innerHTML = d.staff.map(m => {
      const av = m.avatar && m.avatar !== '/cdn/default-avatar.png'
        ? `<img src="${escapeHtml(m.avatar)}" alt="">`
        : `<span>${getInitial(m.username)}</span>`;
      const badge = m.customBadge
        ? `<img class="custom-badge" src="${escapeHtml(m.customBadge)}" alt="" onerror="this.style.display='none'">`
        : badgeSvg(m.role === 'creator' ? 'creator' : 'senior');
      return `<div class="channel-staff-row" onclick="closeChannelDialog(); showUserProfile('${escapeHtml(m.username)}')">
        <div class="cs-av">${av}${m.online ? '<span class="online-dot cs-dot"></span>' : ''}</div>
        <div class="cs-info">
          <div class="cs-name">${badge} ${escapeHtml(m.username)}</div>
          <div class="cs-role">${roleLabel(m.role)}${m.code ? ' • کد ' + escapeHtml(m.code) : ''}</div>
        </div>
      </div>`;
    }).join('');
  } catch (_eCh) {
    box.innerHTML = '<div class="channel-empty">خطای شبکه</div>';
  }
}
window.openChannelDialog = openChannelDialog;
window.closeChannelDialog = () => $('channel-dialog').classList.remove('active');
async function enterPM(username, forceWeb = false) {
  resetConversationTools();
  var _currentUser7, _partnerData, _partnerData2, _partnerData3;
  if (!username) return;
  const token = authToken;
  /* دستهٔ سی‌ویک: پیام‌های ذخیره‌شده = self-chat تلگرام. پیام به خودِ کاربر مجاز است تا
     نکته/فایل را برای خودش نگه دارد؛ بقیهٔ جریان همان است، فقط گیتِ دوستی برای self رد می‌شود. */
  const isSelfPm = currentUser && username === currentUser.username;
  if (!isSelfPm && !chatListMembershipReady) await loadPmPreviews();
  if (token !== authToken || !currentUser) return;
  const isFriend = isSelfPm ? true : friendEntry(username);
  const amStaff = currentUser && currentUser.role !== 'user';
  let partnerData = friends.find(f => f.username === username) || leaderboard.find(u => u.username === username);
  let otherIsStaff = partnerData && partnerData.role && partnerData.role !== 'user';

  // If we don't know partner status yet, fetch from API (so support/moderator can be detected)
  if (!partnerData || !partnerData.role) {
    try {
      const r = await fetch('/api/user/' + encodeURIComponent(username));
      const d = await r.json();
      if (d.success && d.user) {
        partnerData = d.user;
        otherIsStaff = d.user.role && d.user.role !== 'user';
      }
    } catch (_unused22) {}
  }
  if (token !== authToken || !currentUser) return;
  if (!isFriend && !amStaff && !otherIsStaff) {
    toast('برای پیام دادن باید دوست شوید', 'error');
    return;
  }
  /* دستهٔ نیتیو (اسکچور‌پرو): در اپِ اندروید با پلِ «Android.openPm» پیوی به‌جای صفحهٔ
     WebView در اکتیویتیِ نیتیو باز می‌شود — همان UIِ جاوا. در مرورگر fallback می‌ماند. */
  try {
    if (!forceWeb && typeof window.Android === 'object' && typeof window.Android.openPm === 'function') {
      window.Android.openPm(username, username);
      return;
    }
  } catch (_eNativePm) {}
  saveChatPosition();
  flushChatRead();
  window.BBStaffRoom?.close();
  chatState.inChatroom = true;
  chatState.type = 'pm';
  window.BBRoomVoice?.watch('');
  closeEditDialog();
  setRoomHistoryWindow(username, true);
  chatState.partner = username;
  syncPrivateView();
  cancelReply();
  chatState.partnerData = partnerData;
  currentRoom = null;
  applyComposerAccess(); // item 37: a private chat always has its composer
  markPmRead(username); // آیتم ۶: پاک شدنِ نقطه‌ی قرمز پیش از رسیدنِ تاریخچه
  $('chatroom-screen').classList.add('active');
  /* دستهٔ سی‌ویک: self-chat را «پیام‌های ذخیره‌شده» عنوان و آیکونِ ذخیره می‌دهیم تا کاربر
     آن را از یک پیویِ معمولی تشخیص دهد (مثلِ تلگرام). */
  const selfTitle = isSelfPm ? 'پیام‌های ذخیره‌شده' : username;
  $('ch-title').innerHTML = `${badgeSvg((_partnerData = partnerData) === null || _partnerData === void 0 ? void 0 : _partnerData.badge)} ${escapeHtml(selfTitle)}`;
  $('ch-sub').innerText = isSelfPm ? 'نکته‌ها و فایل‌های ذخیره‌شده‌ی شما' : ((_partnerData2 = partnerData) !== null && _partnerData2 !== void 0 && _partnerData2.online ? 'آنلاین' : 'آفلاین');
  $('ch-avatar').innerHTML = isSelfPm
    ? `<span style="color:var(--accent-yellow); font-weight:900; font-size:20px;">🔖</span>`
    : ((_partnerData3 = partnerData) !== null && _partnerData3 !== void 0 && _partnerData3.avatar && partnerData.avatar !== '/cdn/default-avatar.png' ? `<img src="${partnerData.avatar}">` : `<span style="color:var(--accent-yellow); font-weight:900;">${getInitial(username)}</span>`);
  refreshStoryAvatar();
  window.BBFriendStories?.primeProfiles();
  $('pinned-area').classList.remove('visible');
  // Show only delete button for PM (no scroll-to-top in private chat)
  const scrollTopBtn = $('ch-scroll-top-btn');
  const deleteBtn = $('ch-delete-btn');
  if (scrollTopBtn) scrollTopBtn.style.display = 'none';
  if (deleteBtn) deleteBtn.style.display = 'flex';
  const msgs = trimMsgList(pmMessages[username] || [], displayHistoryLimit(true));
  const resume = roomHistoryWindow.anchor && msgs.some(item => item.id === roomHistoryWindow.anchor.id);
  renderMessages(msgs, true);
  if (resume) roomHistoryWindow.hydrated = true;
  if (!resume) send('get-pm-history', { withUsername: username, page: true });
  send('get-reactions', { pmWith: username }); // آیتم ۳۸
}
window.enterPM = enterPM;
function exitChatroom() {
  flushChatRead();
  window.pauseChatVoice?.();
  saveChatPosition();
  closeEditDialog();
  window.BBStaffRoom?.close();
  resetConversationTools();
  ++_renderGen;
  chatState.inChatroom = false;
  syncPrivateView();
  window.BBRoomVoice?.watch('');
  setRoomHistoryWindow();
  $('chatroom-screen').classList.remove('active');
  window.BBMatchOffers?.render();
  closeComposerPicker();
  refreshVisibleChatLists();
}
window.exitChatroom = exitChatroom;

let lastFocusedDm = '';
function focusedDm() {
  return !document.hidden && chatState.inChatroom && chatState.type === 'pm' ? chatState.partner || '' : '';
}
function syncPrivateView(clear = false) {
  const peer = clear ? '' : focusedDm();
  if (peer || lastFocusedDm) send('chat-view',{peer});
  lastFocusedDm = peer;
}
document.addEventListener('visibilitychange', () => syncPrivateView());
window.addEventListener('pagehide', () => syncPrivateView(true));
window.addEventListener('pageshow', () => syncPrivateView());
setInterval(() => {
  if (document.hidden) return;
  syncPrivateView();
  if (chatState.inChatroom && chatState.type === 'room' && currentRoom?.id) {
    send('get-room-members',{roomId:currentRoom.id,countOnly:true});
  }
},60000);
// آهنگ متعلق به نشستِ اپ است. عوض‌شدن صفحه یا گفت‌وگو، پخش جاری را قطع نمی‌کند.
let _crSongAudio, _crSongRoom, _crSongUrl, _crSongUnlock, _crSongManualPause = false;
function musicOn() { return gamePref('music'); }
function syncSongAutoplay() { renderChatroomSong(); }
function roomSongUrl(room = currentRoom) {
  if (room?.id === 'public') return window._setting_songEnabled === true ? window._setting_songUrl || '' : '';
  return room?.song || '';
}
function stopChatroomSong() {
  _crSongUnlock?.abort(); _crSongUnlock = null;
  if (_crSongAudio) { _crSongAudio.pause(); _crSongAudio.removeAttribute('src'); _crSongAudio.load(); }
  _crSongAudio = _crSongRoom = _crSongUrl = null;
  _crSongManualPause = false;
  updateRoomMusicControl();
}
function updateRoomMusicControl() {
  const control = $('ri-play-song');
  if (!control) return;
  const playing = !!_crSongAudio && _crSongRoom === currentRoom?.id && !_crSongAudio.paused && !_crSongAudio.ended;
  control.setAttribute('aria-pressed',String(playing));
  control.lastElementChild.textContent = playing ? 'توقف آهنگ' : 'پخش آهنگ';
}
function roomPlayer(room, url) {
  if (_crSongUrl !== url || _crSongRoom !== room.id) {
    stopChatroomSong();
    _crSongAudio = new Audio(url);
    _crSongRoom = room.id; _crSongUrl = url;
    for (const event of ['play','pause','ended']) _crSongAudio.addEventListener(event,updateRoomMusicControl);
  }
  return _crSongAudio;
}
function publicSongAllowedNow() {
  if (window._setting_songEnabled !== true || !window._setting_songUrl) return false;
  if (window._setting_songAutoplay !== true) return false;
  if (!musicOn() || _crSongManualPause) return false;
  /* داخل چت‌رومِ غیرعمومی آهنگِ عمومی پخش نمی‌شود؛ بیرون از چت‌روم و در چت‌روم عمومی مجاز است. */
  if (chatState.inChatroom && chatState.type === 'room' && currentRoom && currentRoom.id !== 'public') return false;
  return true;
}
function maybeAutoplayChatroomSong() {
  if (!publicSongAllowedNow()) return;
  const url = window._setting_songUrl || '';
  if (!url) return;
  /* آهنگ چت‌روم عمومی بیرون از چت‌روم هم پخش می‌شود؛ شناسهٔ پخش‌کننده همان public است تا
     با ورود/خروج از چت‌روم، صدا از نو شروع نشود. */
  const room = (chatState.inChatroom && currentRoom && currentRoom.id === 'public') ? currentRoom : { id: 'public' };
  if (_crSongAudio && _crSongUrl === url && !_crSongAudio.paused && !_crSongAudio.ended) return;
  const audio = roomPlayer(room, url);
  Promise.resolve(audio.play()).catch(error => {
    if (error?.name !== 'NotAllowedError' || _crSongUnlock || _crSongAudio !== audio) return;
    const controller = _crSongUnlock = new AbortController();
    const retry = () => {
      controller.abort(); _crSongUnlock = null;
      if (_crSongAudio === audio && publicSongAllowedNow()) Promise.resolve(audio.play()).catch(() => {});
    };
    for (const event of ['pointerdown','keydown','touchstart']) document.addEventListener(event,retry,{ signal:controller.signal });
  });
}
function renderChatroomSong() {
  if (_crSongRoom === 'public' && window._setting_songEnabled === false) stopChatroomSong();
  maybeAutoplayChatroomSong();
  updateRoomMusicControl();
  /* دیالوگ آهنگ بیرون از چت‌روم هم نمایش داده می‌شود و تا کلیک روی قطع/باشه/بستن باقی می‌ماند. */
  if (window._setting_songEnabled === true && window._setting_songUrl) showChatroomSongNotice();
  else hideChatroomSongNotice(false);
}
/* دیالوگ کوچکِ آهنگ چت‌روم: وقتی آهنگ از پنل فعال است و کاربر وارد چت‌روم عمومی می‌شود،
   یک کارت کوچک نشان می‌دهد که آهنگ فعال است و دکمهٔ «قطع آهنگ» دارد. قطع‌کردن فقط برای
   همین ورود است؛ با خروج و ورود مجدد، آهنگ دوباره پخش و دیالوگ دوباره نمایش داده می‌شود. */
let _crSongNoticeDismissed = false;
function hideChatroomSongNotice(markDismissed = true) {
  if (markDismissed) _crSongNoticeDismissed = true;
  const el = document.getElementById('cr-song-notice');
  if (el) el.hidden = true;
}
function cutChatroomSongFromNotice() {
  _crSongManualPause = true;
  _crSongUnlock?.abort(); _crSongUnlock = null;
  if (_crSongAudio) { try { _crSongAudio.pause(); } catch (_) {} }
  updateRoomMusicControl();
  hideChatroomSongNotice(true);
  if (typeof toast === 'function') toast('آهنگ چت‌روم قطع شد');
}
window.cutChatroomSongFromNotice = cutChatroomSongFromNotice;
function keepChatroomSongFromNotice() {
  hideChatroomSongNotice(true);
  if (!_crSongManualPause) maybeAutoplayChatroomSong();
}
window.keepChatroomSongFromNotice = keepChatroomSongFromNotice;
function showChatroomSongNotice() {
  if (window._setting_songEnabled !== true || !window._setting_songUrl) return;
  if (_crSongNoticeDismissed) return;
  let el = document.getElementById('cr-song-notice');
  if (!el) {
    el = document.createElement('div');
    el.id = 'cr-song-notice';
    el.className = 'cr-song-notice';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('aria-label', 'آهنگ چت‌روم فعال است');
    el.hidden = true;
    el.innerHTML =
      '<div class="cr-song-notice-card">' +
        '<div class="cr-song-notice-ic" aria-hidden="true">🎵</div>' +
        '<div class="cr-song-notice-body">' +
          '<div class="cr-song-notice-title">آهنگ چت‌روم فعال است</div>' +
          '<div class="cr-song-notice-sub">اگر نمی‌خواهید پخش شود، از همین‌جا قطعش کنید. با ورود بعدی دوباره پخش می‌شود.</div>' +
          '<div class="cr-song-notice-actions">' +
            '<button type="button" class="cr-song-notice-btn cut" onclick="cutChatroomSongFromNotice()">قطع آهنگ</button>' +
            '<button type="button" class="cr-song-notice-btn keep" onclick="keepChatroomSongFromNotice()">باشه</button>' +
          '</div>' +
        '</div>' +
        '<button type="button" class="cr-song-notice-x" onclick="keepChatroomSongFromNotice()" aria-label="بستن">×</button>' +
      '</div>';
    document.body.appendChild(el);
  }
  el.hidden = false;
}
function toggleChatroomSong() {
  const url = roomSongUrl();
  if (!currentRoom || !url) return;
  hideChatroomSongNotice(true);
  const audio = roomPlayer(currentRoom,url);
  _crSongUnlock?.abort(); _crSongUnlock = null;
  _crSongManualPause = !audio.paused && !audio.ended;
  if (_crSongManualPause) audio.pause();
  else Promise.resolve(audio.play()).catch(() => toast('پخش آهنگ ممکن نشد','error'));
}


/* ===== آیتم ۴۰: تاریخچه تکه‌تکه ساخته می‌شود، نه یکجا =====
   سقفِ اتاق ۵۰۰ پیام است و همان ۵۰۰ حباب در یک حلقه‌ی همگام ساخته می‌شدند: تا آخرین حباب
   ساخته نمی‌شد، نه رنگی روی صفحه می‌آمد و نه لمسی جواب می‌گرفت - این همان «هنگ» است.
   حالا ۴۰ پیامِ آخر - تنها چیزی که کاربر می‌بیند - همگام ساخته می‌شود و بقیه در فریم‌های
   بعدی از بالا اضافه می‌شوند. کاربر بلافاصله می‌تواند بخواند، بنویسد و بفرستد.
   `_renderGen` لازم است چون ورود به اتاق دو بار رندر می‌کند (اول پیش‌نمایشِ کش‌شده، بعد
   تاریخچه‌ی کامل)؛ بی این نشانه، تکه‌های رندرِ اول لابه‌لای رندرِ دوم می‌نشستند و پیام‌ها
   دو بار روی صفحه می‌آمدند. */
let _renderGen = 0;
let _msgTarget = null;        // مقصدِ addMessageToDOM؛ در ساختِ تکه‌ای یک DocumentFragment است
const RENDER_TAIL = 40;
const RENDER_CHUNK = 30;
function renderMessages(messages, isPm = false) {
  const gen = ++_renderGen;
  const list = $('messages-list');
  const all = Array.isArray(messages) ? messages : [];
  _msgTarget = null;
  _openActions = null;        // ردیفِ باز داخل حبابی بود که همین حالا پاک شد
  /* لاتيِ استیکرهای TGSِ حباب‌هایی که همین حالا پاک می‌شوند را متوقف کن — جداشدن از DOM آن‌ها را
     نمی‌ایستد و بدونِ destroy همچنان rAF می‌زنند و _lottieLive را نگه می‌دارند (نشتِ سقفِ هم‌زمانی). */
  try { stopGiftsIn(list); } catch (_e) {}
  list.innerHTML = '';
  const idx = new Map();
  for (let i = 0; i < all.length; i++) if (all[i] && all[i].id) idx.set(all[i].id, all[i]);
  const state = roomHistoryWindow, anchor = state.anchor;
  state.cancelPaint = false;
  state.resumePaint = null;
  const anchorIndex = anchor ? all.findIndex(m => m.id === anchor.id) : -1;
  const start = Math.max(0, (anchorIndex < 0 ? all.length : anchorIndex + 20) - RENDER_TAIL);
  let tail = anchorIndex < 0 ? all.length : Math.min(all.length, anchorIndex + 28);
  for (let i = start; i < tail; i++) addMessageToDOM(all[i], isPm, idx);
  state.anchor = null;
  const focus = anchorIndex >= 0 && $('msg-' + anchor.id);
  const scroller = $('messages-container');
  if (focus && scroller) {
    state.pinBottom = false;
    scroller.scrollTop += focus.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset;
    if (!chatNearBottom()) showScrollBtn();
  } else if (!state.jump && !state.seekUnread) scrollChatToBottom(true,true);
  let end = start;
  state.painting = end > 0 || tail < all.length;
  if (!state.painting) { resolveChatJump(state); queueChatRead(); return; }
  const step = () => {
    if (gen !== _renderGen) return;   // رندرِ تازه‌تری شروع شده؛ این یکی رها می‌شود
    /* اگر کاربر روی فلشِ «آخرین پیام» زد، صفحه‌گیریِ تاریخچهٔ قدیمی همین‌جا متوقف و برای
       بازگشتِ بعدیِ کاربر به بالای فهرست نگه داشته می‌شود تا پرش به آخرین پیام فوری باشد. */
    if (state.cancelPaint) { state.resumePaint = { gen, fn: step }; return; }
    const c = $('messages-container');
    const from = Math.max(0, end - RENDER_CHUNK);
    const fragileTail = tail === all.length && anchorIndex < 0;
    const frag = document.createDocumentFragment();
    _msgTarget = frag;
    for (let i = from; i < end; i++) addMessageToDOM(all[i], isPm, idx);
    _msgTarget = null;
    /* افزودن به بالای فهرست ارتفاع را زیاد می‌کند و مرورگر scrollTop را دست نمی‌زند، پس
       اگر جبران نشود صفحه زیر دستِ کاربر می‌لغزد. دو حالت دارد: اگر ته فهرست بود همان‌جا
       نگه داشته می‌شود، اگر داشت می‌خواند به همان اندازه‌ی ارتفاعِ اضافه‌شده جبران می‌شود. */
    const wasBottom = fragileTail && (!c || (c.scrollHeight - c.scrollTop - c.clientHeight < 60));
    const prevH = c ? c.scrollHeight : 0;
    list.insertBefore(frag, list.firstChild);
    if (c) {
      if (wasBottom) c.scrollTop = c.scrollHeight;
      else c.scrollTop += (c.scrollHeight - prevH);
    }
    end = from;
    if (tail < all.length) {
      const more = document.createDocumentFragment(), to = Math.min(tail + RENDER_CHUNK, all.length);
      _msgTarget = more;
      for (let i = tail; i < to; i++) addMessageToDOM(all[i], isPm, idx);
      _msgTarget = null;
      list.append(more);
      tail = to;
    }
    state.painting = end > 0 || tail < all.length;
    if (state.painting) requestAnimationFrame(step);
    else { resolveChatJump(state); queueChatRead(); }
  };
  setTimeout(step, 60);       // بعد از نشستنِ اسکرولِ اولیه
}
// Inline SVG icon set for the Telegram-style message action row (see .msg-actions-popup).
// Kept as one shared object so every bubble reuses the same strings instead of rebuilding them.
const MSG_ICONS = {
  reply: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h8a6 6 0 0 1 6 6v3"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5.5 15.5A2.5 2.5 0 0 1 4 13.2V6.5A2.5 2.5 0 0 1 6.5 4h6.7A2.5 2.5 0 0 1 15.5 5.5"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.5 2.5 0 0 0-3.5-3.5L4 16v4z"/><path d="M14.5 6.5l3 3"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16v6"/><path d="M8.5 3h7l-1.2 6.6 2.7 2.6v1.8H6.9v-1.8l2.8-2.6L8.5 3z"/></svg>',
  report: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5 2.8 19.5h18.4L12 3.5z"/><path d="M12 9.5v4.2"/><path d="M12 16.9h.01"/></svg>',
  del: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M9.5 7V4.5h5V7"/><path d="M6.5 7l.9 12.5h9.2L17.5 7"/></svg>',
  ban: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M6.5 6.5l11 11"/></svg>',
  mod: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.2 5 6v5.4c0 4.2 2.9 7.6 7 9.4 4.1-1.8 7-5.2 7-9.4V6l-7-2.8z"/><path d="m9.3 12 1.9 2 3.5-3.8"/></svg>'
};

/* ===== Item 7: reactions on chat-room messages =====
   The list is the server's list, in the server's order, and the index into it is what travels - the
   emoji character itself is never sent up, so nothing a modified client types can reach another
   person's markup. Rendering walks this array rather than the keys of the count map, which keeps the
   chips in one fixed order for everybody and silently drops anything not on the list. */
const REACTION_EMOJIS = ['❤️', '😂', '👍', '😮', '😢', '🔥', '🎉', '👏'];
let msgReactions = {};   // messageId -> { emoji: count }
let myReactions = {};    // messageId -> the one emoji this account holds on that message
let reactionPeopleByMessage = {};
// The chips under a bubble. Empty string when nobody has reacted, so the row is absent rather
// than present and zero-height.
/* Item 22: is this message sitting inside an official-channel bubble? The walk
   is by hand rather than with closest(), which an old WebView may not have, and
   the fallback to currentRoom covers paintReactions running before the bubble
   exists at all. */
function isChannelMsgId(msgId) {
  let n = document.querySelector('[data-msg-id="' + msgId + '"]');
  while (n && n !== document.body) {
    if (n.getAttribute && n.getAttribute('data-channel') === '1') return true;
    n = n.parentNode;
  }
  return !!(currentRoom && currentRoom.id === OFFICIAL_ROOM_ID && chatState.type !== 'pm');
}
function reactionsHtml(msgId, isChannel) {
  const c = msgReactions[msgId];
  if (!c) return '';
  const mine = myReactions[msgId] || '';
  let out = '';
  for (let i = 0; i < REACTION_EMOJIS.length; i++) {
    const e = REACTION_EMOJIS[i], n = c[e];
    if (!n) continue;
    out += '<button type="button" class="rx-chip' + (mine === e ? ' rx-mine' : '') +
      '" onclick="event.stopPropagation();toggleReaction(\'' + msgId + '\',' + i + ')">' +
      '<span class="rx-e">' + e + '</span><span class="rx-n">' + faDigits(n) + '</span></button>';
  }
  /* آیتم ۳۸: فلشِ کوچکِ پایینِ واکنش‌ها. تا کسی واکنش نداده باشد ردیف اصلاً ساخته نمی‌شود،
     پس فلش هم فقط وقتی هست که چیزی برای دیدن وجود دارد. */
  /* Item 22: the counts stay in the channel - seeing that forty people loved a
     post is the point of a channel - but the arrow that names them does not. A
     channel speaks to everybody and about nobody; the reactor list is a
     chat-room thing. */
  if (out && !isChannel) {
    const people = (reactionPeopleByMessage[msgId] || []).filter(p => p.username !== currentUser?.username).slice(0,3);
    out += '<button type="button" class="rx-more' + (people.length ? ' bb-has-avatars' : '') + '" aria-label="چه کسانی واکنش دادند"' +
      ' onclick="event.stopPropagation();openReactionUsers(\'' + msgId + '\')">' +
      (people.length ? people.map(p => `<span class="bb-react-avatar" data-story-user="${escapeAttr(p.username)}">${p.avatar ? `<img src="${escapeAttr(p.avatar)}" alt="" loading="lazy">` : escapeHtml(getInitial(p.username))}</span>`).join('') : '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 10l5 5 5-5z"/></svg>') + '</button>';
  }
  return out;
}
// The strip along the top of the action popup: eight faces, one tap each.
function reactionPickerHtml(msgId) {
  let out = '';
  for (let i = 0; i < REACTION_EMOJIS.length; i++) {
    out += '<button type="button" class="rx-pick" aria-label="واکنش ' + REACTION_EMOJIS[i] +
      '" onclick="event.stopPropagation();toggleReaction(\'' + msgId + '\',' + i + ')">' +
      REACTION_EMOJIS[i] + '</button>';
  }
  return '<div class="ma-react-row">' + out + '</div>';
}
/* One bubble's chips, rewritten in place. A reaction arriving in a busy room must not re-render the
   room: five hundred bubbles rebuilt to change a number from ۲ to ۳ is exactly the stutter item 40
   is about. The row is created on first use and removed again when the last reaction goes, so a
   message nobody reacted to carries no extra element at all. */
function paintReactions(msgId) {
  const bubble = document.querySelector('[data-msg-id="' + msgId + '"]');
  if (!bubble) return;
  const html = reactionsHtml(msgId, isChannelMsgId(msgId));
  let row = bubble.querySelector('.msg-reacts');
  if (!html) { if (row) row.remove(); return; }
  if (!row) {
    row = document.createElement('div');
    row.className = 'msg-reacts';
    const foot = bubble.querySelector('.msg-foot');
    if (foot) bubble.insertBefore(row, foot); else bubble.appendChild(row);
  }
  row.innerHTML = html;
  window.BBFriendStories?.paintProfiles(row);
}
/* Tapping the emoji already held removes it - the server decides that, so the client sends the same
   message either way and never has to guess the outcome. The popup closes on the way out, the way
   Telegram's does: the reaction was the errand. */
window.toggleReaction = (msgId, idx) => {
  send('react-message', { messageId: msgId, emoji: idx });
  closeMsgActions();
  buzz(12);
};
/* آیتم ۳۸: «دیده بشه چه کاربرانی ری اکشن زده‌اند». فهرست از سرور می‌آید و کش نمی‌شود -
   واکنش‌ها لحظه‌ای عوض می‌شوند و فهرستِ کهنه بدتر از نبودنش است. */
window.openReactionUsers = msgId => {
  const dlg = $('rxusers-dialog');
  if (!dlg) return;
  /* Item 22: the arrow is never rendered in the channel, so arriving here from
     there means a client that was edited by hand. */
  if (isChannelMsgId(msgId)) return;
  $('rxu-list').innerHTML = '<div class="rxu-empty">در حال بارگذاری...</div>';
  dlg.dataset.messageId = msgId;
  dlg.classList.add('active');
  send('get-reaction-users', { messageId: msgId });
};
window.closeReactionUsers = () => {
  const dlg = $('rxusers-dialog');
  if (dlg) dlg.classList.remove('active');
};
function renderReactionUsers(data) {
  const box = $('rxu-list');
  if (!box || $('rxusers-dialog')?.dataset.messageId !== data.messageId) return;
  const list = (data.users || []).filter(u => u.username !== currentUser?.username);
  if (!list.length) {
    box.innerHTML = '<div class="rxu-empty">هنوز کسی واکنش نداده است</div>';
    return;
  }
  box.innerHTML = list.map(u => {
    const av = u.avatar && u.avatar !== '/cdn/default-avatar.png'
      ? '<img src="' + escapeHtml(u.avatar) + '" onerror="this.style.display=\'none\'">'
      : '<span>' + getInitial(u.username) + '</span>';
    return '<button type="button" class="rxu-row" onclick="closeReactionUsers(); showUserProfile(\'' + escapeAttr(u.username) + '\')">' +
      '<div class="rxu-av" data-story-user="' + escapeAttr(u.username) + '">' + av + '</div>' +
      '<div class="rxu-name">' + badgeSvg(u.badge) + ' ' + escapeHtml(u.username) + '</div>' +
      '<div class="rxu-e">' + escapeHtml(u.emoji || '') + '</div>' +
      '</button>';
  }).join('');
  window.BBFriendStories?.paintProfiles(box);
}

// The action row normally floats above the bubble. For messages sitting near the top
// of the scroller there is no room up there and the row would be clipped, so flip it
// underneath instead (same idea as Telegram's context menu).
/* ===== آیتم ۴۰: ردیفِ کنش‌های پیام دیگر با هر حباب ساخته نمی‌شود =====
   هر حباب تا امروز پاپ‌آپی کامل هم به همراه داشت: نوارِ هشت واکنش، هفت دکمه با SVG درجا و
   برچسبشان. یعنی نزدیک به ۴۵ گره‌ی DOM که تا لمس نشدن دیده نمی‌شوند، ضربدر ۵۰۰ پیامی که
   سقفِ اتاق است - بیش از بیست هزار گره‌ی نامرئی. همین است که باز کردن اتاق چند ثانیه فریز
   می‌کند و اسکرول تکه‌تکه می‌شود. حالا ردیف در نخستین لمس ساخته می‌شود و همان‌جا می‌ماند؛
   چیزی که کاربر می‌بیند تغییری نمی‌کند.
   داده‌های لازم روی خودِ حباب به شکل data-* می‌نشیند نه در یک Map: هر حبابِ قدیمی که
   trimMsgList بیرون می‌اندازد داده‌اش را با خودش می‌برد، پس چیزی نشت نمی‌کند. */
function msgActionsHtml(wrap) {
  const id = wrap.id.slice(4);
  const d = wrap.dataset;
  const kind = d.k || 'text';
  const isOwn = d.own === '1', isPm = d.pm === '1', isChannel = d.ch === '1';
  const rid = d.rid || '';
  const staff = isStaff();
  const canEdit = isOwn && kind !== 'poll' && kind !== 'gameroom';
  const canDel = isOwn || staff;
  const canPin = (staff || isRoomModOf(rid)) && !isPm;
  const canBan = staff && (d.role || 'user') === 'user' && !isOwn && !isPm;
  const canRoomMod = !isOwn && !isPm && !staff && isRoomModOf(rid) && (d.role || 'user') === 'user';
  const canCopy = kind !== 'sticker' && kind !== 'image' && kind !== 'voice' && kind !== 'poll' && kind !== 'gameroom';
  return `
    <div class="msg-actions-popup" onclick="event.stopPropagation()">
      ${reactionPickerHtml(id)}
      <div class="ma-row">
      ${_mAct('پاسخ', MSG_ICONS.reply, `replyToMsg('${id}')`)}
      ${canCopy ? _mAct('کپی', MSG_ICONS.copy, `copyMessageById('${id}')`) : ''}
      ${canEdit ? _mAct('ویرایش', MSG_ICONS.edit, `openEditDialog('${id}')`) : ''}
      ${canPin ? _mAct('سنجاق', MSG_ICONS.pin, `pinMessage('${id}','${rid}')`) : ''}
      ${!isOwn && !isChannel ? _mAct('گزارش', MSG_ICONS.report, `reportMessage('${id}')`, 'warn') : ''}
      ${canDel ? _mAct('حذف', MSG_ICONS.del, `deleteMessage('${id}','${rid}')`, 'danger') : ''}
      ${canBan ? _mAct('بن', MSG_ICONS.ban, `openBanDialog('${escapeAttr(d.u || '')}')`, 'danger') : ''}
      ${canRoomMod ? _mAct('سرناظر', MSG_ICONS.mod, `openRoomModSheet('${escapeAttr(d.u || '')}','${rid}')`, 'warn') : ''}
      </div>
    </div>`;
}
/* ردیف در بسته شدن از DOM برداشته می‌شود، نه فقط پنهان. اگر بماند، هر حبابی که یک بار لمس
   شده وزنِ ردیفش را تا آخرِ عمرِ فهرست با خود می‌کشد و کم‌کم همان بیست هزار گره از راهِ دیگری
   برمی‌گردد؛ این‌طور در هر لحظه دست‌بالا یک ردیف در کلِ فهرست هست. ساختنِ دوباره در لمسِ بعد
   ارزان است - یک ردیف، نه پانصد - و سودِ دومی هم دارد: ردیف همیشه با وضعیتِ همان لحظه ساخته
   می‌شود، پس اگر کاربر بین دو لمس ناظر شد یا شدنش برداشته شد، دکمه‌ها درست‌اند. */
function ensureMsgActions(wrap) {
  const old = wrap.querySelector('.msg-actions-popup');
  if (old) old.remove();
  const body = wrap.querySelector('.message');
  if (body) body.insertAdjacentHTML('afterbegin', msgActionsHtml(wrap));
}
/* فقط یک ردیف در هر لحظه باز است، پس بستنش نیازی به گشتن در پانصد حباب ندارد. هر بار
   querySelectorAll('.message-wrap') یعنی یک پیمایشِ کاملِ فهرست برای کاری که یک اشاره‌گر
   انجامش می‌دهد - و این کار در هر لمس، هر پاسخ و هر باز شدنِ دیالوگ تکرار می‌شد. */
let _openActions = null;
function closeMsgActions() {
  const w = _openActions;
  _openActions = null;
  if (!w) return;
  w.classList.remove('show-actions');
  w.classList.remove('actions-below');
  const pop = w.querySelector('.msg-actions-popup');
  if (pop) pop.remove();
}
window.closeMsgActions = closeMsgActions;
function toggleMsgActions(wrap) {
  if (_openActions === wrap) { closeMsgActions(); return; }
  closeMsgActions();
  ensureMsgActions(wrap);
  wrap.classList.add('show-actions');
  _openActions = wrap;
  placeMsgActions(wrap);
}
document.addEventListener('click', e => {
  if (!_openActions) return;
  const t = e.target;
  if (t && t.closest && t.closest('.message-wrap') === _openActions) return;
  closeMsgActions();
}, false);
/* لمس هم مثل کلیک: در وب‌ویو گاهی click پس از یک اسکرولِ کوچک صادر نمی‌شود، پس بستنِ منو
   نباید تنها به آن وابسته باشد. */
document.addEventListener('touchstart', e => {
  if (!_openActions) return;
  const t = e.target;
  if (t && t.closest && t.closest('.message-wrap') === _openActions) return;
  closeMsgActions();
}, { passive: true });
function placeMsgActions(wrap) {
  wrap.classList.remove('actions-below');
  if (!wrap.classList.contains('show-actions')) return;
  const pop = wrap.querySelector('.msg-actions-popup');
  const cont = document.querySelector('.messages-container');
  if (!pop || !cont) return;
  const needed = pop.offsetHeight + 12;
  const room = wrap.getBoundingClientRect().top - cont.getBoundingClientRect().top;
  if (room < needed) wrap.classList.add('actions-below');
}

// One action button for the row: icon on top, short Persian label under it.
function _mAct(label, icon, call, cls) {
  return `<button type="button" class="ma-btn${cls ? ' ' + cls : ''}" aria-label="${label}" title="${label}" onclick="event.stopPropagation(); ${call}">${icon}<span>${label}</span></button>`;
}

/* ===== Item 17: polls in the official channel =====
   A poll bubble is drawn from msg.poll, which the server hangs on the message when the history is
   served and refreshes by broadcast when anybody votes. Everything here is idempotent and reads only
   that object, so the same function paints the first render, a vote, and somebody else's vote.
   Results are always visible, including before you answer. A "hidden until you vote" gate was
   considered and dropped: the tallies arrive in the same broadcast every client gets, so hiding them
   in the markup would be privacy theatre - and the point of a channel poll is to show the room. */
function pollPct(n, total) {
  const t = Number(total) || 0;
  return t > 0 ? Math.round((Number(n) || 0) * 100 / t) : 0;
}
/* Poll messages only ever live in the channel, but the lookup walks every room anyway: the WS update
   can land while a different room is on screen, and the object still has to be corrected so the poll
   is right when the reader goes back to it. */
/* Item 33: private conversations are searched too. This only ever had to find a poll before, and a poll
   is a channel post, so rooms were the whole world - a game invite is posted in a private chat as well
   («این عمل در پیوی هم پیاده شود»). Message ids are random and unique across both tables, so
   widening the search cannot make an older caller find the wrong thing. */
function findMessageById(id) {
  for (const k in allMessages) {
    const list = allMessages[k];
    if (!list || !list.length) continue;
    for (let i = list.length - 1; i >= 0; i--) if (list[i] && list[i].id === id) return list[i];
  }
  for (const k in pmMessages) {
    const list = pmMessages[k];
    if (!list || !list.length) continue;
    for (let i = list.length - 1; i >= 0; i--) if (list[i] && list[i].id === id) return list[i];
  }
  return null;
}
function renderPollHtml(msg) {
  const p = msg && msg.poll;
  // No poll payload means the tables are missing or the post is older than the feature; the question
  // was copied into content on purpose so this degrades to a readable text post instead of a blank.
  if (!p) return linkifyText(escapeHtml((msg && msg.content) || ''));
  const total = Number(p.total) || 0;
  const mine = Array.isArray(p.myVote) ? p.myVote.map(Number) : [];
  const closed = !!p.closed;
  const opts = (p.options || []).map((o, i) => {
    const pct = pollPct(o.votes, total);
    const on = mine.indexOf(i) !== -1;
    return '<button type="button" class="poll-opt' + (on ? ' on' : '') + '"' +
      (closed ? ' disabled' : ' onclick="event.stopPropagation(); votePoll(' + "'" + msg.id + "'," + i + ')"') + '>' +
      '<span class="poll-mark" aria-hidden="true"></span>' +
      '<span class="poll-otext">' + escapeHtml(o.text || '') + '</span>' +
      '<span class="poll-opct">' + pct.toLocaleString('fa-IR') + '٪</span>' +
      '<span class="poll-bar"><i style="width:' + pct + '%"></i></span>' +
      '</button>';
  }).join('');
  const head = closed ? 'نظرسنجی بسته شد'
    : (p.multi ? 'نظرسنجی — چند گزینه قابل انتخاب است' : 'نظرسنجی');
  const foot = total > 0
    ? total.toLocaleString('fa-IR') + ' نفر رأی داده‌اند'
    : 'هنوز کسی رأی نداده است';
  /* The close control sits on the bubble rather than in the message menu because closing a poll is
     not a moderation act on somebody else's post - it is the author finishing their own, and it is
     the one thing they will want to do from here. */
  const admin = msg.roomId !== 'staff_private' && canPostOfficial()
    ? '<button type="button" class="poll-admin" onclick="event.stopPropagation(); togglePollClosed(' +
      "'" + msg.id + "'," + (closed ? 'true' : 'false') + ')">' +
      (closed ? 'بازگشایی نظرسنجی' : 'بستن نظرسنجی') + '</button>'
    : '';
  return '<div class="poll' + (closed ? ' closed' : '') + '" data-poll="' + escapeHtml(msg.id) + '">' +
    '<div class="poll-head">' + escapeHtml(head) + '</div>' +
    '<div class="poll-q">' + linkifyText(escapeHtml(p.question || msg.content || '')) + '</div>' +
    '<div class="poll-opts">' + opts + '</div>' +
    '<div class="poll-foot">' + escapeHtml(foot) + '</div>' + admin +
    '</div>';
}
/* Redraws one poll in place instead of the whole bubble: the message wrap carries reactions, the
   pinned marker and an open action menu, and rebuilding it would drop all three every time a vote
   landed anywhere in the room. */
function repaintPoll(messageId) {
  const div = $('msg-' + messageId);
  const m = findMessageById(messageId);
  if (!div || !m) return;
  const host = div.querySelector('.poll');
  if (!host || !host.parentNode) return;
  const tmp = document.createElement('div');
  tmp.innerHTML = renderPollHtml(m);
  const fresh = tmp.firstElementChild;
  if (fresh) host.parentNode.replaceChild(fresh, host);
}
/* One tap is the whole interaction. Tapping a fresh option answers, tapping your own answer again
   takes it back, and on a multiple-choice poll each tap toggles that one option - the request always
   carries the complete list, so the server never has to guess what "add" or "remove" meant. */
window.votePoll = async function (messageId, idx) {
  const m = findMessageById(messageId);
  const p = m && m.poll;
  if (!p || p.closed || !authToken) return;
  const cur = Array.isArray(p.myVote) ? p.myVote.map(Number) : [];
  const had = cur.indexOf(idx) !== -1;
  let picks;
  if (p.multi) picks = had ? cur.filter(x => x !== idx) : cur.concat([idx]);
  else picks = (had && cur.length === 1) ? [] : [idx];
  const host = document.querySelector('#msg-' + messageId + ' .poll');
  if (host) host.classList.add('busy');
  try {
    const r = await fetch((m.roomId === 'staff_private' ? '/api/staff-room/poll/' : '/api/channel/poll/') + messageId + '/vote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ options: picks })
    });
    const d = await r.json();
    if (!d.success) { toast(d.error || 'رأی ثبت نشد', 'error'); if (host) host.classList.remove('busy'); return; }
    /* Painted from the server's own tallies rather than optimistically: the counts have to agree with
       what every other reader is about to be told by the broadcast, and a poll where your own number
       jumps and then corrects itself looks broken. */
    m.poll = Object.assign({}, d.poll || p, { myVote: d.myVote || [] });
    repaintPoll(messageId);
  } catch (_e) {
    toast('خطای شبکه', 'error');
    if (host) host.classList.remove('busy');
  }
};
window.togglePollClosed = async function (messageId, isClosed) {
  if (!canPostOfficial() || !authToken) return;
  const open = !!isClosed; // currently closed -> the button reopens it
  try {
    const r = await fetch('/api/channel/poll/' + messageId + '/close', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ open })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'انجام نشد', 'error');
    const m = findMessageById(messageId);
    if (m && m.poll) { m.poll.closed = !!d.closed; repaintPoll(messageId); }
    toast(d.closed ? 'نظرسنجی بسته شد' : 'نظرسنجی باز شد');
  } catch (_e) { toast('خطای شبکه', 'error'); }
};
/* ===== Item 17: the poll composer =====
   Its own sheet rather than a customConfirm, because that helper takes a title and a line of text and
   this needs a growing list of inputs. The class vocabulary is deliberately the same one, so it looks
   like every other dialog in the app without a second set of styles to keep in step. */
const POLL_MAX_OPTIONS = 10;
window.openPollComposer = function () {
  const staff = chatState.type === 'room' && currentRoom?.id === 'staff_private';
  if (!staff && (currentRoom?.id !== OFFICIAL_ROOM_ID || !canPostOfficial())) return toast('دسترسی ساخت نظرسنجی نداری', 'error');
  const prev = document.getElementById('poll-composer');
  if (prev) prev.remove();
  const div = document.createElement('div');
  div.id = 'poll-composer';
  div.className = 'dialog-overlay center active';
  div.innerHTML = `
    <div class="dialog-sheet" style="max-width:400px;">
      <button class="dialog-close-btn" id="pc-close">
        <svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-x"/></svg>
      </button>
      <div class="dialog-header">
        <div class="dialog-header-icon purple">
          <svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-poll"/></svg>
        </div>
        <div class="dialog-header-title">نظرسنجی جدید</div>
        <div class="dialog-header-sub" style="font-size:13px; margin-top:6px;">${staff ? 'فقط در اتاق محرمانهٔ پرسنل' : 'در کانال رسمی منتشر می‌شود'}</div>
      </div>
      <div class="pc-body">
        <div class="gs-label">سؤال</div>
        <textarea id="pc-q" class="glass-input" rows="2" maxlength="300"
                  placeholder="سؤال نظرسنجی..."></textarea>
        <div class="gs-label" style="margin-top:12px;">گزینه‌ها</div>
        <div id="pc-opts"></div>
        <button type="button" class="pc-add" id="pc-add">+ افزودن گزینه</button>
        <label class="pc-multi"><input type="checkbox" id="pc-multi">
          <span>انتخاب چند گزینه مجاز باشد</span></label>
      </div>
      <div class="profile-dlg-actions two" style="margin-top:14px;">
        <button class="dialog-btn glass" id="pc-cancel">انصراف</button>
        <button class="dialog-btn purple" id="pc-send">انتشار نظرسنجی</button>
      </div>
    </div>`;
  document.body.appendChild(div);
  const box = div.querySelector('#pc-opts');
  /* Renumbered after every add and remove so the placeholders never lie about which row is which -
     with two of them it hardly matters, with nine it is the only way to keep your place. */
  const renumber = () => {
    const rows = box.querySelectorAll('.pc-opt');
    rows.forEach((r, i) => {
      const inp = r.querySelector('input');
      if (inp) inp.placeholder = 'گزینه ' + (i + 1).toLocaleString('fa-IR');
      const del = r.querySelector('.pc-del');
      if (del) del.style.visibility = rows.length > 2 ? 'visible' : 'hidden';
    });
    div.querySelector('#pc-add').style.display = rows.length >= POLL_MAX_OPTIONS ? 'none' : 'block';
  };
  const addRow = (val) => {
    const rows = box.querySelectorAll('.pc-opt').length;
    if (rows >= POLL_MAX_OPTIONS) return;
    const row = document.createElement('div');
    row.className = 'pc-opt';
    row.innerHTML = '<input type="text" class="glass-input" maxlength="100">' +
      '<button type="button" class="pc-del" aria-label="حذف گزینه">✕</button>';
    const inp = row.querySelector('input');
    if (val) inp.value = val;
    row.querySelector('.pc-del').onclick = () => {
      if (box.querySelectorAll('.pc-opt').length <= 2) return;
      row.remove();
      renumber();
    };
    box.appendChild(row);
    renumber();
    return inp;
  };
  addRow(); addRow();
  div.querySelector('#pc-add').onclick = () => { const i = addRow(); if (i) i.focus(); };
  const close = () => div.remove();
  div.querySelector('#pc-close').onclick = close;
  div.querySelector('#pc-cancel').onclick = close;
  div.onclick = e => { if (e.target === div) close(); };
  div.querySelector('#pc-send').onclick = async () => {
    const question = (div.querySelector('#pc-q').value || '').trim();
    const options = [].slice.call(box.querySelectorAll('.pc-opt input'))
      .map(i => (i.value || '').trim()).filter(Boolean);
    if (!question) return toast('سؤال نظرسنجی را بنویسید', 'error');
    if (options.length < 2) return toast('حداقل دو گزینه لازم است', 'error');
    const btn = div.querySelector('#pc-send');
    btn.disabled = true;
    btn.textContent = 'در حال انتشار...';
    try {
      const r = await fetch(staff ? '/api/staff-room/poll' : '/api/channel/poll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
        body: JSON.stringify({ question, options, multi: div.querySelector('#pc-multi').checked })
      });
      const d = await r.json();
      if (!d.success) { toast(d.error || 'منتشر نشد', 'error'); btn.disabled = false; btn.textContent = 'انتشار نظرسنجی'; return; }
      if (staff) window.BBStaffRoom?.append(d.item);
      /* Nothing is appended here: the poll goes out over the same new_message broadcast as any other
         channel post, so this client receives its own poll exactly the way everyone else does and one
         code path draws it. Appending as well is how a post ends up on screen twice. */
      close();
      toast('نظرسنجی منتشر شد');
    } catch (_e) {
      toast('خطای شبکه', 'error');
      btn.disabled = false;
      btn.textContent = 'انتشار نظرسنجی';
    }
  };
};

/* ============ آیتم ۳۰: استوری‌ها و دوست‌یاب ============
   «۳ تا استوری اضافه کن مثل تلگرام» — نوارِ بالای کانال رسمی از سرور پر می‌شود، پس تعداد و متن
   استوری‌ها از پنل سازنده قابل تغییر است و این کد چیزی را ثابت فرض نمی‌کند. تنها چیزی که به
   `kind` وابسته است، دکمه‌های پایین استوری است. */
let _stories = [];
let _storyIdx = -1;
let _storyTimer = null;
let _storyLocEnabled = false;
const STORY_MS = 8000;
const STORY_SEEN_KEY = 'bb_stories_seen';

/* «دیده شده» فقط یک نشانه‌ی ظاهری است (حلقه‌ی خاکستری، مثل تلگرام) و روی دستگاه می‌ماند —
   ارزش یک رفت‌وبرگشت به سرور را ندارد و اگر localStorage نبود، همه‌چیز نو به نظر می‌رسد. */
function storySeenSet() {
  try {
    const raw = localStorage.getItem(STORY_SEEN_KEY);
    return new Set(raw ? JSON.parse(raw) : []);
  } catch (_) { return new Set(); }
}
function markStorySeen(id) {
  if (!id) return;
  try {
    const set = storySeenSet();
    if (set.has(id)) return;
    set.add(id);
    // فقط شناسه‌های استوری‌های فعلی نگه داشته می‌شود تا این کلید بی‌نهایت رشد نکند.
    const live = new Set(_stories.map(s => s.id));
    localStorage.setItem(STORY_SEEN_KEY, JSON.stringify([...set].filter(x => live.has(x))));
  } catch (_) {}
}

async function loadStories() {
  /* آیتم ۵ (دستهٔ نوزدهم): «استوری هارو هم از بخش گفتگو ها حذف کن». دیگر استوری واکشی نمی‌شود
     و نوارِ #stories-strip پنهان می‌ماند. تابع نگه داشته شد (نه حذف) تا هر فراخوانیِ موجود
     (باز شدنِ برگهٔ گفتگوها/راهنما) بی‌خطر بماند. markup در public/index.html است پس با
     null-guard فقط پنهانش می‌کنیم، نه دستکاریِ markup. */
  const box = $('stories-strip');
  if (box) { box.style.display = 'none'; box.innerHTML = ''; }
}
window.loadStories = loadStories;

function renderStoriesStrip() {
  const box = $('stories-strip');
  if (!box) return;
  // آیتم ۵ (دستهٔ نوزدهم): نوارِ استوری از بخشِ گفتگوها حذف شد؛ تنها نقطهٔ رندر همیشه پنهان می‌کند.
  box.style.display = 'none'; box.innerHTML = ''; return;
  if (!_stories.length) { box.style.display = 'none'; box.innerHTML = ''; return; }
  const seen = storySeenSet();
  box.innerHTML = _stories.map((s, i) => {
    const inner = s.image
      ? `<img src="${escapeAttr(s.image)}" alt="" onerror="this.style.display='none'">`
      : `<span class="st-emoji">${escapeHtml(s.emoji || '📣')}</span>`;
    return `<div class="story-item${seen.has(s.id) ? ' seen' : ''}" onclick="openStory(${i})">
        <div class="st-ring"><div class="st-av">${inner}</div></div>
        <div class="st-name">${escapeHtml(s.title || '')}</div>
      </div>`;
  }).join('');
  box.style.display = 'flex';
}

window.openStory = i => {
  if (i < 0 || i >= _stories.length) return;
  _storyIdx = i;
  const v = $('story-viewer');
  if (!v) return;
  v.classList.add('active');
  document.body.classList.add('story-open');
  renderStory();
};
window.closeStory = () => {
  clearTimeout(_storyTimer); _storyTimer = null;
  _storyIdx = -1;
  const v = $('story-viewer');
  if (v) v.classList.remove('active');
  document.body.classList.remove('story-open');
  // حلقه‌ها باید بی‌درنگ خاکستری شوند، وگرنه کاربر فکر می‌کند استوری خوانده نشده.
  renderStoriesStrip();
};
window.storyNext = () => {
  if (_storyIdx + 1 >= _stories.length) return closeStory();
  openStory(_storyIdx + 1);
};
window.storyPrev = () => {
  if (_storyIdx <= 0) { renderStory(); return; }   // اولین استوری: از نو پخش شود، بسته نشود
  openStory(_storyIdx - 1);
};

function renderStory() {
  const s = _stories[_storyIdx];
  if (!s) return closeStory();
  markStorySeen(s.id);
  const em = $('sv-emoji'); if (em) em.textContent = s.emoji || '📣';
  const nm = $('sv-name'); if (nm) nm.textContent = s.title || 'استوری';
  const img = $('sv-image');
  if (img) {
    if (s.image) { img.src = s.image; img.style.display = 'block'; }
    else { img.removeAttribute('src'); img.style.display = 'none'; }
  }
  const tx = $('sv-text');
  // متن استوری از پنل می‌آید و ممکن است لینک داشته باشد؛ آیتم ۱۸ می‌گوید لینک آبی و قابل کلیک.
  if (tx) tx.innerHTML = linkifyText(escapeHtml(s.body || ''));
  const bd = $('sv-body'); if (bd) bd.scrollTop = 0;
  renderStoryActions(s);
  renderStoryBars();
}

/* نوارهای پیشرفت: گذشته‌ها پر، آینده‌ها خالی، و فعلی با یک انیمیشن CSS پر می‌شود. نوار جاری هر بار
   دوباره ساخته می‌شود چون انیمیشن باید از صفر شروع شود و صرفِ عوض کردن کلاس آن را از سر نمی‌گیرد. */
function renderStoryBars() {
  const bars = $('sv-bars');
  if (!bars) return;
  bars.innerHTML = _stories.map((_, i) =>
    `<div class="sv-bar${i < _storyIdx ? ' done' : ''}">${i === _storyIdx
      ? `<i style="animation-duration:${STORY_MS}ms"></i>` : ''}</div>`).join('');
  clearTimeout(_storyTimer);
  _storyTimer = setTimeout(() => { if (_storyIdx >= 0) storyNext(); }, STORY_MS);
}

/* دکمه‌ها با DOM ساخته می‌شوند و نه با رشته‌ی HTML: نشانی لینک از پنل می‌آید و اگر داخل یک
   onclick درون attribute بنشیند، یک کوتیشن در نشانی از آن بیرون می‌زند. اینجا نشانی هرگز
   تبدیل به کد نمی‌شود. */
function renderStoryActions(s) {
  const box = $('sv-actions');
  if (!box) return;
  box.innerHTML = '';
  const add = (label, cls, fn) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sv-btn ' + cls;
    b.textContent = label;
    b.onclick = fn;
    box.appendChild(b);
  };
  if (s.kind === 'nearby') {
    /* آیتم ۱۶ (دستهٔ سوم): راهِ ورود همیشه اینجاست، چون فهرست دیگر به مجوزِ مرورگر وابسته نیست.
       فعال‌کردنِ مکان از «کلیدِ ورود» به «ارتقای فهرست» تبدیل شده - همشهری‌ها که همیشه هستند، با
       مکان فقط شعاعِ جستجو و ستونِ کیلومتر اضافه می‌شود. */
    add(_storyLocEnabled ? 'مشاهده کاربران نزدیک' : 'دوستیاب همشهری‌ها', 'primary', () => openNearby());
    add(_storyLocEnabled ? 'خاموش کردن موقعیت' : 'فعال‌سازی موقعیت', 'ghost',
      () => (_storyLocEnabled ? disableMyLocation() : enableNearby()));
    return;
  }
  if (s.link) add(s.linkLabel || 'مشاهده', 'primary', () => openExternalLink(s.link));
  if (s.link2) add(s.link2Label || 'مشاهده', s.link ? 'ghost' : 'primary', () => openExternalLink(s.link2));
}

/* ===== آیتم ۴۱: «مکانم را بگیر» می‌گفت اجازه‌ی دسترسی داده نشد =====
   خطای code === 1 بی‌درنگ برمی‌گشت و دو دلیلِ آن هیچ‌کدام از سمتِ جاوااسکریپت درست‌شدنی
   نیست: یا صفحه روی http ساده بالا آمده (مرورگرها موقعیت مکانی را فقط در بسترِ امن
   می‌دهند) یا لایهٔ اندرویدِ برنامه به پرسشِ مجوزِ وب‌ویو جواب نمی‌دهد. کاری که از این‌جا
   می‌شود کرد سه چیز است: پیش از پرسیدن بگوییم مشکل کجاست تا کاربر سراغِ تنظیماتِ درست
   برود، یک تلاشِ دوم با GPS بکنیم (روی خیلی از گوشی‌ها منبعِ کم‌دقتِ شبکه خاموش است و
   همان خطا را می‌سازد)، و در آخر راهِ جایگزینِ استان را پیش پایش بگذاریم - دوست‌یاب از
   اول هم فقط «فاصله‌ی تقریبی بر حسب کیلومتر» را وعده داده، پس مرکزِ استان برای کارش بس
   است و هیچ ادعای دقتی هم پشتش نیست. */
const PROVINCE_CENTER = {
  tehran: [35.70, 51.42], isfahan: [32.65, 51.67], fars: [29.59, 52.58],
  khorasan_razavi: [36.30, 59.57], khuzestan: [31.32, 48.67],
  azarbaijan_sharghi: [38.08, 46.29], azarbaijan_gharbi: [37.55, 45.07],
  mazandaran: [36.56, 53.06], kerman: [30.29, 57.06], gilan: [37.28, 49.58],
  sistan_baluchestan: [29.50, 60.86], alborz: [35.83, 50.99], ardabil: [38.25, 48.29],
  bushehr: [28.92, 50.84], chaharmahal_bakhtiari: [32.33, 50.86], golestan: [36.84, 54.44],
  hamedan: [34.80, 48.52], hormozgan: [27.19, 56.28], ilam: [33.63, 46.42],
  kermanshah: [34.31, 47.07], kohgiluyeh_boyerahmad: [30.67, 51.59], kurdistan: [35.31, 46.99],
  lorestan: [33.49, 48.36], markazi: [34.09, 49.70], north_khorasan: [37.47, 57.33],
  qazvin: [36.27, 50.00], qom: [34.64, 50.88], semnan: [35.58, 53.39],
  south_khorasan: [32.87, 59.22], yazd: [31.90, 54.37], zanjan: [36.68, 48.49]
};
async function postMyLocation(lat, lng) {
  try {
    const r = await fetch('/api/location', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ lat, lng })
    });
    const d = await r.json();
    if (!d.success) { toast(d.error || 'ثبت موقعیت ناموفق بود', 'error'); return false; }
    _storyLocEnabled = true;
    return true;
  } catch (_) { toast('ثبت موقعیت ناموفق بود', 'error'); return false; }
}
// getCurrentPosition پاسخش را با callback می‌دهد؛ اینجا به Promise تبدیل می‌شود تا بشود دو بار پشت هم صدایش زد.
function geoOnce(opts) {
  return new Promise(resolve => {
    try {
      navigator.geolocation.getCurrentPosition(p => resolve({ pos: p }), e => resolve({ err: e || {} }), opts);
    } catch (_e) { resolve({ err: {} }); }
  });
}
async function provinceLocationFallback() {
  const pid = (currentUser && currentUser.province) || 'tehran';
  const c = PROVINCE_CENTER[pid] || PROVINCE_CENTER.tehran;
  const ok = await customConfirm({
    title: 'استفاده از استان من',
    message: 'مرورگر اجازه‌ی دسترسی به مکان دقیق را نداد. به‌جای آن می‌توانیم مرکز استان «' + provinceLabel(pid) + '» را ثبت کنیم؛ دوست‌یاب فقط فاصله‌ی تقریبی بر حسب کیلومتر را نشان می‌دهد و برای پیدا کردن کاربران نزدیک همین کافی است. هر زمان خواستید می‌توانید خاموشش کنید.',
    icon: 'users',
    iconClass: 'purple',
    confirmText: 'ثبت با استان من',
    confirmClass: 'purple',
    cancelText: 'بی‌خیال'
  });
  if (!ok) { if (_storyIdx >= 0) renderStoryBars(); return; }
  if (await postMyLocation(c[0], c[1])) {
    toast('دوست‌یاب با مکان تقریبی استان فعال شد', 'success');
    openNearby();
  }
}

/* «مجوز مکان رو بگیره و هشدار بده که با فعال کردن سایر کاربران میتوانند محل سکونت شما را ببینند»
   — هشدار *قبل* از پرسیدن مجوز مرورگر، چون رضایت وقتی معنا دارد که کاربر بداند به چه چیزی رضا
   می‌دهد. تایمر استوری هم متوقف می‌شود، وگرنه کارت زیر پای دیالوگ عوض می‌شود. */
window.enableNearby = async () => {
  clearTimeout(_storyTimer); _storyTimer = null;
  const ok = await customConfirm({
    title: 'فعال‌سازی دوست‌یاب',
    message: 'با فعال کردن دوست‌یاب، سایر کاربران می‌توانند محل سکونت شما را ببینند؛ فاصله‌ی تقریبی شما تا آن‌ها بر حسب کیلومتر نمایش داده می‌شود. مکان دقیق شما هرگز به کسی نشان داده نمی‌شود و هر زمان می‌توانید این گزینه را خاموش کنید.',
    icon: 'users',
    iconClass: 'purple',
    confirmText: 'موافقم، مکانم را بگیر',
    confirmClass: 'purple',
    cancelText: 'بی‌خیال'
  });
  if (!ok) { if (_storyIdx >= 0) renderStoryBars(); return; }
  if (!navigator.geolocation) { toast('دستگاه شما موقعیت مکانی را پشتیبانی نمی‌کند', 'error'); return; }
  /* بسترِ ناامن را نمی‌شود با تلاشِ بیشتر دور زد؛ گفتنش بهتر از «اجازه داده نشد» است. */
  if (window.isSecureContext === false) {
    toast('گرفتن مکان فقط وقتی کار می‌کند که سایت با https باز شده باشد', 'error');
    return provinceLocationFallback();
  }
  // همان کاری که برای میکروفن می‌کنیم: مجوزِ رد‌شده را پیش از پرسیدن دوباره تشخیص بده.
  if (navigator.permissions && navigator.permissions.query) {
    try {
      const perm = await navigator.permissions.query({ name: 'geolocation' });
      if (perm.state === 'denied') {
        toast('دسترسی به مکان رد شده است؛ در تنظیمات اندروید مجوز موقعیت مکانی را برای بلک بورد روشن کنید', 'error');
        return provinceLocationFallback();
      }
    } catch (_) {}
  }
  toast('در حال گرفتن موقعیت مکانی...', 'info');
  let g = await geoOnce({ enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 });
  if (g.err) g = await geoOnce({ enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  if (g.err) {
    // پیام مرورگر انگلیسی است؛ رد کردن مجوز و خطای سرویس مکان دو چیز جدا هستند.
    toast(g.err.code === 1 ? 'اجازه‌ی دسترسی به مکان داده نشد' : 'موقعیت مکانی پیدا نشد', 'error');
    return provinceLocationFallback();
  }
  if (await postMyLocation(g.pos.coords.latitude, g.pos.coords.longitude)) {
    toast('دوست‌یاب فعال شد', 'success');
    openNearby();
  }
};

window.disableMyLocation = async () => {
  clearTimeout(_storyTimer); _storyTimer = null;
  const ok = await customConfirm({
    title: 'خاموش کردن دوست‌یاب',
    message: 'موقعیت شما پاک میشود و دیگر فاصله‌ی شما به کسی نشان داده نمیشود. فهرست همشهری‌ها بدونِ موقعیت هم برای شما باز میماند؛ فقط شعاعِ جستجو و ستونِ کیلومتر از کار میافتد.',
    icon: 'ban', iconClass: 'red', confirmText: 'خاموش کن', confirmClass: 'red'
  });
  if (!ok) { if (_storyIdx >= 0) renderStoryBars(); return; }
  try {
    const r = await fetch('/api/location', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ clear: true })
    });
    const d = await r.json();
    if (!d.success) { toast('خطا در خاموش کردن', 'error'); return; }
    _storyLocEnabled = false;
    toast('دوست‌یاب خاموش شد', 'success');
    closeNearby();
    if (_storyIdx >= 0) { renderStoryActions(_stories[_storyIdx] || {}); renderStoryBars(); }
  } catch (_) { toast('خطا در خاموش کردن', 'error'); }
};

/* ===== صفحه‌ی کاربران نزدیک =====
   آیتم ۱۶ (دستهٔ سوم): «توی دوستیاب لیست تمام کاربران هم شهری رو نمایش بده بدون نیاز به فعال بودن
   مکان، برای افراد پرمیوم فاصله‌شونم اگه مکان دسترسی شو گرفتی نمایش بده».
   فهرست دیگر به مجوزِ مرورگر گره نخورده - همشهری‌ها همیشه هستند. موقعیت یک *ارتقا* به این فهرست
   است نه کلیدِ ورود به آن، و کیلومتر هم فقط وقتی نشان داده می‌شود که سرور گفته باشد ممکن است
   (`showKm`) - طبق قاعدهٔ همیشگیِ این کدبیس، هیچ gate سمتِ کلاینتی از نامِ نقش یا از فلگِ لوکال
   خوانده نمی‌شود. */
let _nearbyKm = 0;            // صفر = کل شهر
let _nearbyBusy = false;
let _nearbyCanLoc = false;
let _nearbyShowKm = false;
let _nearbyCity = '';

window.openNearby = () => {
  closeStory();
  const sc = $('nearby-screen');
  if (!sc) return;
  sc.classList.add('active');
  const off = $('nearby-off-btn'); if (off) off.style.display = _storyLocEnabled ? 'block' : 'none';
  /* شعاع از یک نقطه اندازه گرفته می‌شود؛ بدونِ موقعیت آن نقطه نیست، پس کلِ جعبهٔ اسلایدر می‌رود
     کنار. کنترلِ ازکارافتاده از نبودنِ کنترل بدتر است، و فهرستِ پایین همچنان پر است. */
  const rg = $('nb-range'); if (rg) rg.style.display = _storyLocEnabled ? '' : 'none';
  if (!_storyLocEnabled) _nearbyKm = 0;
  const sl = $('nearby-km'); if (sl) sl.value = String(_nearbyKm);
  onNearbyKmInput(_nearbyKm);
  loadNearby();
};
window.closeNearby = () => {
  const sc = $('nearby-screen');
  if (sc) sc.classList.remove('active');
};
// فقط برچسب را عوض میکند؛ درخواست تازه روی change میرود تا کشیدن اسلایدر سرور را بمباران نکند.
window.onNearbyKmInput = v => {
  _nearbyKm = Math.max(0, Math.min(500, parseInt(v, 10) || 0));
  const lb = $('nearby-km-label');
  if (lb) lb.textContent = _nearbyKm ? _nearbyKm.toLocaleString('fa-IR') + ' کیلومتر' : 'کل شهر';
};

window.loadNearby = async () => {
  const box = $('nearby-list');
  if (!box || _nearbyBusy) return;
  _nearbyBusy = true;
  box.innerHTML = '<div class="nb-empty">در حال جستجو...</div>';
  try {
    const r = await fetch('/api/nearby?km=' + (_storyLocEnabled ? _nearbyKm : 0),
      { headers: { Authorization: 'Bearer ' + authToken } });
    const d = await r.json();
    if (!d.success) { box.innerHTML = '<div class="nb-empty">خطا در دریافت فهرست</div>'; return; }
    /* شاخهٔ `needsLocation` دیگر وجود ندارد - سرور بدونِ مکان هم فهرستِ همشهری‌ها را برمی‌گرداند.
       این دو پرچم از همان پاسخ خوانده می‌شوند تا صفحه بداند کی چه چیزی را حق دارد نشان بدهد. */
    _nearbyCanLoc = !!d.canLoc;
    _nearbyShowKm = !!d.showKm;
    _nearbyCity = String(d.city || '');
    _storyLocEnabled = _nearbyCanLoc;
    const off = $('nearby-off-btn'); if (off) off.style.display = _nearbyCanLoc ? 'block' : 'none';
    const rg = $('nb-range'); if (rg) rg.style.display = _nearbyCanLoc ? '' : 'none';
    applyNearbyHint();
    renderNearby(d.users || [], d);
  } catch (_) {
    box.innerHTML = '<div class="nb-empty">خطا در دریافت فهرست</div>';
  } finally { _nearbyBusy = false; }
};

// راهنمای پایینِ اسلایدر سه حالت دارد و هر سه را از همان پرچمهای سرور میسازد.
function applyNearbyHint() {
  const h = $('nb-hint');
  if (!h) return;
  h.textContent = !_nearbyCanLoc
    ? 'فهرست همشهریها بدون موقعیت هم کامل است. اگر موقعیتت را فعال کنی، کاربران نزدیکتر پیدا میشوند و میتوانید شعاع جستجو را کم و زیاد کنید.'
    : (_nearbyShowKm
      ? 'موقعیت تو فقط به صورت فاصله (کیلومتر) به دیگران نشان داده میشود، نه مکان دقیق.'
      : 'فاصلهی دقیق کاربران فقط برای اعضای پرمیوم نمایش داده میشود. موقعیت تو در هر صورت به شکل فاصله به دیگران نشان داده میشود، نه مکان دقیق.');
}

function renderNearby(list, d) {
  const box = $('nearby-list');
  if (!box) return;
  const km = d && typeof d.km === 'number' ? d.km : _nearbyKm;
  const sub = $('nearby-sub');
  if (sub) {
    sub.textContent = !list.length
      ? (_nearbyCity ? 'همشهریهای تو در ' + _nearbyCity : 'کاربران نزدیک تو')
      : (km
        ? list.length.toLocaleString('fa-IR') + ' کاربر تا ' + km.toLocaleString('fa-IR') + ' کیلومتر'
        : list.length.toLocaleString('fa-IR') + ' همشهری' + (_nearbyCity ? ' در ' + _nearbyCity : ''));
  }
  if (!list.length) {
    box.innerHTML = '<div class="nb-empty">' + (km
      ? 'کاربری در این شعاع پیدا نشد.<br>شعاع را بیشتر کنید یا اسلایدر را روی «کل شهر» بگذارید.'
      : 'هنوز همشهری دیگری اینجا نیست.<br>با فعال کردن موقعیت، کاربران نزدیک‌تری هم پیدا می‌شوند.')
      + '</div>';
    return;
  }
  box.innerHTML = list.map(u => {
    const av = u.avatar && u.avatar !== '/cdn/default-avatar.png'
      ? `<img src="${escapeAttr(u.avatar)}" alt="">`
      : `<span>${escapeHtml(getInitial(u.username))}</span>`;
    // provinceLabel روی مقدار خالی «تهران» برمیگرداند، پس فقط وقتی استانی ثبت شده صدا زده میشود.
    const place = u.province
      ? (u.city ? escapeHtml(u.city) + '، ' + escapeHtml(provinceLabel(u.province)) : escapeHtml(provinceLabel(u.province)))
      : '';
    const meta = [place, 'سطح ' + (u.level || 1).toLocaleString('fa-IR'), leagueLabel(u.league)]
      .filter(Boolean).join(' • ');
    /* ستونِ کیلومتر تنها چیزی است که مشروط مانده. سه حالتِ ممکن است و هیچ‌کدام عدد نمی‌سازد:
       فاصلهٔ واقعی (سرور فرستاده)، «مکان خاموش» وقتی بیننده پرمیوم است و نامزد مکانی نداده، و
       «پرمیوم» وقتی بیننده مکان را داده ولی پرمیوم نیست. وقتی خودِ بیننده مکانی ندارد هیچ چیپ
       سمتِ راستی نمی‌آید - نه حتی همشهری، چون آن را خطِ meta پایین می‌گوید. */
    let right = '';
    if (u.km != null) {
      right = `<div class="nb-dist"><b>${u.km.toLocaleString('fa-IR')}</b><span>کیلومتر</span></div>`;
    } else if (_nearbyShowKm) {
      right = `<div class="nb-dist nb-dist-off"><span>مکان‌خاموش</span></div>`;
    } else if (_nearbyCanLoc) {
      right = `<div class="nb-dist nb-dist-off"><span>🔒 پرمیوم</span></div>`;
    } else if (u.sameCity) {
      right = `<div class="nb-dist nb-dist-off"><span>همشهری</span></div>`;
    }
    return `<div class="nb-row" onclick="showUserProfile('${escapeAttr(u.username)}')">
        <div class="nb-av ${leagueRingClass(u.league)}">${av}</div>
        <div class="nb-info-col">
          <div class="nb-name">${badgeSvg(u.badge)}${escapeHtml(u.username)}</div>
          <div class="nb-meta">${meta}</div>
        </div>
        ${right}
      </div>`;
  }).join('');
}

/* ===== Item 33: game invite cards =====
   The card in the conversation IS the lobby - there is no separate waiting screen to open, and no
   lobby that exists without a post. Everything below mirrors the poll code above it on purpose: one
   render function, one in-place repaint, one broadcast case. That shape is already proven here, and a
   second pattern for the same problem would be two things to keep in step.
   `mine` and `isHost` never arrive on a broadcast - they differ for every reader - so they are kept
   from whatever this client already knew, exactly as myVote is for a poll. */
const LOBBY_MODE_META = {
  competitive: { emoji: '🥊', name: 'دوئل', desc: 'رقابتی — ۲ نفره' },
  scoring: { emoji: '👥', name: 'نبرد گروهی', desc: 'گروهی — ۴ نفره' },
  ludo: { emoji: '🎲', name: 'منچ', desc: '۲ نفره آنلاین' },
  billiards: { emoji: '🎱', name: 'بیلیارد', desc: '۲ نفره آنلاین' },
  chess: { emoji: '♟️', name: 'شطرنج', desc: '۲ نفره آنلاین' }
};
/* Whether this reader is in the room is worked out here, from the member list, and never taken from the
   payload. The card goes out on one broadcast to everybody, so a `mine` on the wire would be one
   reader's answer given to all of them - and a stored one would go stale the moment the same account
   joined from a second device. The list is complete and carries usernames, so it is the truth. */
function normalizeLobby(l) {
  if (!l) return l;
  const me = (currentUser && currentUser.username) || '';
  l.isHost = !!me && l.host === me;
  l.mine = !!me && (l.members || []).some(mm => mm && mm.username === me);
  return l;
}
function renderGameRoomHtml(msg) {
  const l = normalizeLobby(msg && msg.lobby);
  // No payload means an old build or a pruned row: the text the server wrote is a whole sentence.
  if (!l) return linkifyText(escapeHtml((msg && msg.content) || ''));
  const cap = Number(l.capacity) || 2;
  const count = Number(l.count) || 0;
  const started = l.status === 1;
  const finished = l.status === 3;
  const closed = l.status === 2 || !!l.expired;
  const full = count >= cap;
  const pct = Math.max(0, Math.min(100, Math.round((count / cap) * 100)));
  const head = (l.emoji || '🎮') + ' ' + escapeHtml(l.modeName || 'بازی') +
    ' — ' + cap.toLocaleString('fa-IR') + ' نفره';
  /* «تعداد کاربرانی که به بازی ساخته شده پیوسته اند رو ببینه» - the count is the point of the card, so
     it is the largest thing on it and it is a fraction, not a bare number: 2 means nothing without 4. */
  const state = finished ? 'این بازی تمام شده است'
    : started ? 'بازی شروع شد'
    : closed ? 'این روم بسته شد'
    : count.toLocaleString('fa-IR') + ' از ' + cap.toLocaleString('fa-IR') + ' نفر پیوسته‌اند';
  const faces = (l.members || []).slice(0, 8).map(mm =>
    '<span class="gl-face" title="' + escapeAttr(mm.username || '') + '">' +
    (mm.avatar
      ? '<img src="' + escapeAttr(mm.avatar) + '" loading="lazy" decoding="async" alt="">'
      : escapeHtml((mm.username || '؟').slice(0, 1))) +
    '</span>').join('');
  let btn = '';
  if (finished) btn = '<div class="gl-note gl-done">' + escapeHtml(l.result || 'نتیجه ثبت شد') + '</div>';
  else if (started) btn = '<div class="gl-note">' + escapeHtml('این بازی در جریان است') + '</div>';
  else if (closed) btn = '<div class="gl-note">' + escapeHtml('مهلت پیوستن گذشته است') + '</div>';
  else if (l.mine) {
    /* Leaving is on the card because it is the only way out of a room you joined by mistake - and for
       the host it is how the room gets closed, which is why the label says so. */
    btn = '<button type="button" class="gl-btn out" onclick="event.stopPropagation(); leaveGameRoom(' +
      "'" + msg.id + "'," + (l.isHost ? 'true' : 'false') + ')">' +
      (l.isHost ? 'بستن روم' : 'خروج از روم') + '</button>';
  } else if (full) btn = '<div class="gl-note">' + escapeHtml('ظرفیت پر است') + '</div>';
  else {
    btn = '<button type="button" class="gl-btn" onclick="event.stopPropagation(); joinGameRoom(' +
      "'" + msg.id + "')\">پیوستن به بازی" +
      (Number(l.fee) > 0 ? ' <b>' + Number(l.fee).toLocaleString('fa-IR') + ' 💎</b>' : '') +
      '</button>';
  }
  return '<div class="globby' + (started ? ' started' : '') + (closed ? ' closed' : '') + (finished ? ' finished' : '') +
    '" data-lobby="' + escapeAttr(msg.id) + '">' +
    '<div class="gl-head">' + head + '</div>' +
    '<div class="gl-state">' + escapeHtml(state) + '</div>' +
    '<div class="gl-bar"><i style="width:' + pct + '%"></i></div>' +
    (faces ? '<div class="gl-faces">' + faces + '</div>' : '') +
    btn +
    '<div class="gl-host">' + escapeHtml('سازنده: ' + (l.host || '')) + '</div>' +
    '</div>';
}
/* Redraws one card in place, for the same reason repaintPoll does: the wrap around it carries
   reactions, the pinned marker and possibly an open action menu, and rebuilding the bubble would
   throw all three away every time somebody joined a room anywhere in the conversation. */
function repaintLobby(messageId) {
  const div = $('msg-' + messageId);
  const m = findMessageById(messageId);
  if (!div || !m) return;
  const host = div.querySelector('.globby');
  if (!host || !host.parentNode) return;
  const tmp = document.createElement('div');
  tmp.innerHTML = renderGameRoomHtml(m);
  const fresh = tmp.firstElementChild;
  if (fresh) host.parentNode.replaceChild(fresh, host);
}
/* Both actions are fire-and-forget over the socket: the server answers with lobby_update to everyone,
   so painting anything optimistically here would only mean a number that jumps and then corrects
   itself. The button is disabled meanwhile so a double tap cannot queue two joins. */
/* Shared by every refusal path: the card keeps its pressed button until something says otherwise, and
   there is more than one way for a join to be turned down. */
function releaseLobbyButtons() {
  document.querySelectorAll('.globby .gl-btn.busy').forEach(b => {
    b.disabled = false; b.classList.remove('busy');
  });
}
window.joinGameRoom = function (messageId) {
  const m = findMessageById(messageId);
  if (!m || !m.lobby || m.lobby.status !== 0) return;
  const b = document.querySelector('#msg-' + messageId + ' .gl-btn');
  if (b) { b.disabled = true; b.classList.add('busy'); }
  send('join-game-room', { messageId });
};
window.leaveGameRoom = async function (messageId, isHost) {
  const ok = await customConfirm({
    title: isHost ? 'بستن روم بازی' : 'خروج از روم',
    message: isHost
      ? 'روم بسته می‌شود و کسی نمی‌تواند به آن بپیوندد. مطمئنی؟'
      : 'از این روم خارج می‌شوی؟ می‌توانی بعداً دوباره بپیوندی.',
    icon: 'x', iconClass: 'red',
    confirmText: isHost ? 'ببند' : 'خارج شو', confirmClass: 'red'
  });
  if (!ok) return;
  send('leave-game-room', { messageId });
};
/* The composer. «وقتی روش کلیک شد دیالوگ یا اسپینر بیاد و ۲ بازی گروهی و رقابتی رو نمایش بده» - the
   two the request names and only those, because a six- or eight-player room posted in a chat would sit
   half full until it expired, which is worse than not offering it. */
window.openGameRoomComposer = function () {
  const isPm = chatState.type === 'pm';
  const toUsername = isPm ? (chatState.partner || (chatState.partnerData && chatState.partnerData.username) || '') : '';
  const roomId = !isPm && currentRoom ? currentRoom.id : '';
  if (!isPm && !roomId) return;
  if (isPm && !toUsername) return;
  const prev = document.getElementById('gameroom-composer');
  if (prev) prev.remove();
  const div = document.createElement('div');
  div.id = 'gameroom-composer';
  div.className = 'g-dlg';
  div.setAttribute('role','dialog'); div.setAttribute('aria-modal','true'); div.setAttribute('aria-label','ساخت روم نقاشی');
  const cards = ['competitive', 'scoring'].map(k => {
    const meta = LOBBY_MODE_META[k];
    /* The fee comes from the same /api/economy payload the game-mode cards use, so the number on
       this card cannot drift from the number on those. Null means it has not loaded yet - better no
       price than a wrong one. */
    const eco = (_economyInfo && _economyInfo[k]) || null;
    const fee = eco && eco.entryFee !== undefined ? eco.entryFee : null;
    return '<button type="button" class="g-more g-start grc-card" data-mode="' + k + '">' +
      '<span class="grc-emoji">' + sourceGameArt(k) + '</span>' +
      '<span class="grc-txt"><b>' + escapeHtml(meta.name) + '</b>' +
      '<i>' + escapeHtml(meta.desc) + '</i></span>' +
      (fee !== null ? '<span class="grc-fee">' + Number(fee).toLocaleString('fa-IR') + ' 💎</span>' : '') +
      '</button>';
  }).join('');
  div.innerHTML = '<section class="g-card" style="--a:#c98fff;--b:#7a3ae0;--e:#3f1d93;--gl:rgba(140,70,230,.5);--t:#fff">' +
    '<button type="button" class="g-x" id="grc-close" aria-label="بستن">×</button>' +
    '<div class="g-dico"><div class="g-dsvg">' + sourceGameArt('scoring') + '</div></div><h3 class="g-dt">ساخت روم نقاشی</h3>' +
    '<div class="g-rules"><small>' + (isPm ? 'ارسال در پیوی' : 'ارسال در چت‌روم') + '</small>' +
    '<p>ورودی فقط هنگام شروع کسر می‌شود. بازی به‌محض تکمیل نفرات شروع می‌شود.</p></div>' +
    '<div class="bb-dialog-game-list">' + cards + '</div></section>';
  document.body.appendChild(div);
  const close = () => div.remove();
  div.querySelector('#grc-close').onclick = close;
  div.onkeydown = e => { if (e.key === 'Escape') close(); };
  div.querySelector('.grc-card')?.focus();
  div.onclick = e => { if (e.target === div) close(); };
  /* The sheet is NOT closed here. «وقتی بازی در چت روم ارسال شد دیالوگ پنهان شود» - when it was sent,
     which is the lobby_created event, not the tap: a mute or a full room refuses the card, and closing
     on the tap would hide the sheet and leave nothing behind to say why. */
  div.querySelectorAll('.grc-card').forEach(c => {
    c.onclick = () => {
      const mode = c.getAttribute('data-mode');
      div.querySelectorAll('.grc-card').forEach(x => { x.disabled = true; });
      c.classList.add('busy');
      send('create-game-room', isPm ? { mode, toUsername } : { mode, roomId });
      /* A refusal arrives as a system toast, not as an answer to this - so the sheet reopens itself for
         another try after a moment rather than sitting there dead. */
      setTimeout(() => {
        if (!document.body.contains(div)) return;
        div.querySelectorAll('.grc-card').forEach(x => { x.disabled = false; });
        c.classList.remove('busy');
      }, 4000);
    };
  });
};
/* بخش «بازی‌ها» در منوی سه‌نقطهٔ چت‌روم/پیوی: فهرست بازی‌های قابل ارسال در گفتگو را نشان می‌دهد و
   انتخاب کاربر به‌صورت کارت دعوت در همان گفتگو ارسال می‌شود تا بقیه بپیوندند. */
window.openYaldaGameFab = function () {
  const isPm = chatState.type === 'pm';
  const toUsername = isPm ? (chatState.partner || (chatState.partnerData && chatState.partnerData.username) || '') : '';
  const roomId = !isPm && currentRoom ? currentRoom.id : '';
  if (!isPm && !roomId) return;
  if (isPm && !toUsername) return;
  const prev = document.getElementById('gameroom-composer');
  if (prev) prev.remove();
  const div = document.createElement('div');
  div.id = 'gameroom-composer';
  div.className = 'g-dlg yalda-fab-dialog';
  div.setAttribute('role','dialog'); div.setAttribute('aria-modal','true'); div.setAttribute('aria-label','بازی‌ها');
  const games = [
    { mode: 'competitive', name: 'دوئل نقاشی', desc: '۲ نفره — نقاشی و حدس سریع', emoji: '🎨', art: '', fee: 8 },
    { mode: 'ludo', name: 'منچ', desc: '۲ نفره آنلاین', emoji: '🎲', art: 'ludo', fee: 2 },
    { mode: 'billiards', name: 'بیلیارد', desc: '۲ نفره آنلاین', emoji: '🎱', art: 'billiard', fee: 2 },
    { mode: 'chess', name: 'شطرنج', desc: '۲ نفره آنلاین', emoji: '♟️', art: 'chess', fee: 12 }
  ];
  const cards = games.map(g => {
    const eco = (window._economyInfo && window._economyInfo[g.mode]) || (_economyInfo && _economyInfo[g.mode]) || null;
    const fee = (g.mode === 'ludo' || g.mode === 'billiards') ? 2 : (eco && eco.entryFee !== undefined ? eco.entryFee : g.fee);
    const art = g.art && typeof sourceGameArt === 'function' ? sourceGameArt(g.art) : '';
    return '<button type="button" class="g-more g-start grc-card" data-mode="' + g.mode + '">' +
      '<span class="grc-emoji">' + (art || g.emoji) + '</span>' +
      '<span class="grc-txt"><b>' + escapeHtml(g.name) + '</b><i>' + escapeHtml(g.desc) + '</i></span>' +
      '<span class="grc-fee">' + Number(fee).toLocaleString('fa-IR') + ' 💎</span></button>';
  }).join('');
  div.innerHTML = '<section class="g-card" style="--a:#c98fff;--b:#7a3ae0;--e:#3f1d93;--gl:rgba(140,70,230,.5);--t:#fff">' +
    '<button type="button" class="g-x" id="grc-close" aria-label="بستن">×</button>' +
    '<div class="g-dico"><div class="g-dsvg">🎮</div></div><h3 class="g-dt">بازی‌ها</h3>' +
    '<div class="g-rules"><small>' + (isPm ? 'ارسال در پیوی' : 'ارسال در چت‌روم') + '</small>' +
    '<p>یکی از بازی‌ها را انتخاب کن؛ دعوت در گفتگو ارسال می‌شود و بقیه با پیوستن به کارت وارد بازی می‌شوند.</p></div>' +
    '<div class="bb-dialog-game-list">' + cards + '</div></section>';
  document.body.appendChild(div);
  const close = () => div.remove();
  div.querySelector('#grc-close').onclick = close;
  div.onkeydown = e => { if (e.key === 'Escape') close(); };
  div.querySelector('.grc-card')?.focus();
  div.onclick = e => { if (e.target === div) close(); };
  div.querySelectorAll('.grc-card').forEach(c => {
    c.onclick = () => {
      const mode = c.getAttribute('data-mode');
      div.querySelectorAll('.grc-card').forEach(x => { x.disabled = true; });
      c.classList.add('busy');
      send('create-game-room', isPm ? { mode, toUsername } : { mode, roomId });
      setTimeout(() => {
        if (!document.body.contains(div)) return;
        div.querySelectorAll('.grc-card').forEach(x => { x.disabled = false; });
        c.classList.remove('busy');
      }, 4000);
    };
  });
};
/* آیتم ۴۰: نقلِ پیامِ پاسخ‌داده‌شده دیگر فهرست را نمی‌گردد.
   وقتی reply_to فقط یک شناسه است، این تابع با find در آرایه‌ی پیام‌ها می‌گشت تا اصلِ پیام را
   پیدا کند - یعنی در رندرِ یک اتاقِ پُر، پانصد گشتن در پانصد عضو. اتاقی که در آن مردم به هم
   پاسخ می‌دهند بدترین حالت را می‌سازد: تا دویست و پنجاه هزار مقایسه، فقط برای نوشتنِ شصت
   حرفِ اولِ نقل‌ها. renderMessages یک بار نقشه‌ی شناسه→پیام می‌سازد و همان را می‌دهد؛ پیامِ
   زنده که یکی‌یکی می‌آید نقشه نمی‌گیرد و راهِ قبلی را می‌رود، چون ساختنِ نقشه برای یک پیام
   گران‌تر از خودِ گشتن است. نقشه به‌جای متغیرِ سراسری آرگومان است تا نتواند بینِ دو اتاق کهنه بماند. */
function isOwnChatMessage(msg) {
  return !!currentUser && !msg.bot && msg.username !== 'ربات رسمی بلک بورد' &&
    (msg.username === currentUser.username || msg.from === currentUser.username || msg.from_username === currentUser.username ||
     msg.user_id === currentUser.id || msg.from_user_id === currentUser.id || msg.userId === currentUser.id);
}

function editedMessageLabel() { return '<small class="bb-edited">ویرایش‌شده</small>'; }

function addMessageToDOM(msg, isPm = false, idx = null) {
  const isBotMsg = !!(msg.bot || msg.username === 'ربات رسمی بلک بورد');
  const isOwn = isOwnChatMessage(msg);
  const username = msg.username || msg.from || msg.from_username;
  const content = msg.content !== undefined ? msg.content : msg.text;
  /* Item 16: a channel post belongs to the channel, not to whichever admin typed it — Telegram never
     names the posting admin. So inside the official channel the bubble wears the channel's logo, name
     and tick, tapping either opens the channel card instead of a staff profile, and everything that
     identifies a person (league ring, halo, custom badge, the report button that would carry the
     admin's username into a form) is left off. The room is read off the message when it carries one,
     so a post cannot lose its channel identity just because currentRoom changed underneath it. */
  const _mRoom = msg.room_id || msg.roomId || '';
  const isChannel = !isPm && (_mRoom ? _mRoom === OFFICIAL_ROOM_ID
    : !!(currentRoom && currentRoom.id === OFFICIAL_ROOM_ID));
  const shownName = isChannel ? OFFICIAL_ROOM_NAME : username;
  const wrap = document.createElement('div');
  wrap.className = `message-wrap ${isOwn ? 'own' : 'other'}`;
  wrap.id = 'msg-' + msg.id;
  const sentAt = msg.time || msg.created_at;
  wrap.dataset.sentAt = String(Number(sentAt) || Date.parse(sentAt) || 0);
  if (!isPm && msg.id === roomHistoryWindow.unreadAnchor) wrap.classList.add('bb-first-unread');
  /* Item 22: the channel marker rides on the wrap, so paintReactions can still
     tell a channel post from a room message later on, when all it has is the
     message id and whatever happens to be on screen. */
  if (isChannel) wrap.setAttribute('data-channel', '1');
  let replyHtml = '';
  if (msg.reply_to || msg.replyTo) {
    const r = msg.reply_to || msg.replyTo;
    if (typeof r === 'object') {
      replyHtml = `<div class="reply-quote" onclick="scrollToMessage('${r.id || ''}')"><div class="rq-name">${escapeHtml(isChannel ? OFFICIAL_ROOM_NAME : (r.username || ''))}</div>${escapeHtml((r.text || r.content || '').slice(0, 60))}</div>`;
    } else if (typeof r === 'string' && r) {
      // Lookup by ID across all messages
      let replied = null;
      if (idx) {
        replied = idx.get(r) || null;
      } else if (isPm && chatState.partner && pmMessages[chatState.partner]) {
        replied = pmMessages[chatState.partner].find(x => x.id === r);
      } else if (currentRoom && allMessages[currentRoom.id]) {
        replied = allMessages[currentRoom.id].find(x => x.id === r);
      }
      if (replied) {
        const rName = isChannel ? OFFICIAL_ROOM_NAME
          : (replied.username || replied.from || replied.from_username || '');
        const rContent = replied.content || replied.text || '';
        replyHtml = `<div class="reply-quote" onclick="scrollToMessage('${r}')"><div class="rq-name">${escapeHtml(rName)}</div>${escapeHtml(rContent.slice(0, 60))}</div>`;
      } else {
        replyHtml = `<div class="reply-quote"><div class="rq-name">پیام</div>پیام پاسخ‌داده شده</div>`;
      }
    }
  }
  let contentHtml = '';
  const giftCode = !msg.kind || msg.kind === 'text' ? chatGiftCode(content) : '';
  if (msg.kind === 'poll') contentHtml = renderPollHtml(msg); // item 17
  else if (msg.kind === 'gameroom') contentHtml = renderGameRoomHtml(msg); // item 33
  else if (msg.kind === 'sticker') {
    const _su = msg.url || '/sticker/' + content + '.webp';
    /* استیکرِ .tgs به‌جای <img> یک ظرفِ .sticker-anim در حباب می‌گیرد که بعداً با lottie پر می‌شود
       — چون بدنهٔ gzip است، <img> آن را هیچ‌وقت رندر نمی‌کند و مثلِ یک مربعِ خالی می‌ماند. */
    contentHtml = _su.toLowerCase().split(/[?#]/)[0].endsWith('.webm')
      ? `<span class="bb-sticker-media bb-media-wait"><video class="sticker" src="${escapeHtml(_su)}" autoplay loop muted playsinline onloadeddata="this.parentNode.classList.remove('bb-media-wait')" onerror="this.parentNode.classList.remove('bb-media-wait');this.remove()"></video></span>`
      : isTgsUrl(_su)
        ? `<span class="sticker sticker-anim" data-anim-src="${escapeHtml(_su)}"><span class="gt-em" style="font-size:64px;line-height:1">\u{1F60A}</span></span>`
        : `<span class="bb-sticker-media bb-media-wait"><img class="sticker" src="${escapeHtml(_su)}" alt="استیکر" loading="lazy" decoding="async" onload="this.parentNode.classList.remove('bb-media-wait')" onerror="this.parentNode.classList.remove('bb-media-wait');this.remove()"></span>`;
  } else if (msg.kind === 'image') {
    const url = escapeAttr(msg.url || ''), name = escapeAttr(shownName || '');
    contentHtml = `<figure class="msg-photo bb-media-wait"><img class="msg-image" src="${url}" data-media="${url}" data-sender="${name}" alt="تصویر پیام" loading="lazy" decoding="async"
      onload="this.classList.add('loaded');this.parentNode.classList.remove('bb-media-wait');this.hidden=false;this.nextElementSibling.hidden=true" onerror="this.parentNode.classList.remove('bb-media-wait');this.hidden=true;this.nextElementSibling.hidden=false"
      onclick="event.stopPropagation();openImagePreview(this.dataset.media,this.dataset.sender)">
      <button type="button" class="msg-image-retry" onclick="retryChatImage(this)" hidden>تلاش دوباره برای نمایش تصویر</button>
      ${content ? `<figcaption>${linkifyText(escapeHtml(content))}</figcaption>` : ''}</figure>`;
  } else if (msg.kind === 'voice') {
    contentHtml = chatVoiceHtml(escapeAttr(msg.url || ''));
  } else if (giftCode) {
    contentHtml = `<a class="bb-chat-gift" href="/gift/${giftCode}" data-chat-gift="${giftCode}">
      <span class="bb-chat-gift-art bb-media-wait" aria-hidden="true"></span><b>هدیهٔ بلک بورد</b></a>`;
  } else contentHtml = linkifyText(escapeHtml(content));
  /* آیتم ۴۰: پنج پرچمِ دسترسی که اینجا محاسبه می‌شدند به msgActionsHtml رفتند - جایی که
     واقعاً خوانده می‌شوند. هر حباب چهار بار isStaff() صدا می‌زد برای ردیفی که شاید هیچ‌وقت
     باز نشود. (دلیلِ ویرایش‌نشدنِ نظرسنجی و دعوتِ بازی هم همان‌جا نوشته شده: متنشان روی
     ردیفِ کنارِ پیام هم هست و ویرایشِ متن آن دو را با هم ناهمخوان می‌کند.) */
  /* آیتم ۴۰: ردیفِ کنش‌ها اینجا ساخته نمی‌شود؛ فقط آنچه ساختنش در زمانِ لمس لازم دارد
     روی حباب می‌نشیند. نقش کاربر عمداً ذخیره نمی‌شود تا اگر بین دو لمس ناظر شد یا شدنش
     برداشته شد، ردیف با وضعیتِ همان لحظه ساخته شود. */
  wrap.dataset.k = msg.kind || 'text';
  if (isOwn) wrap.dataset.own = '1';
  if (isBotMsg) wrap.dataset.bot = '1';
  if (isPm) wrap.dataset.pm = '1';
  if (isChannel) wrap.dataset.ch = '1';
  wrap.dataset.role = msg.role || 'user';
  const _mRid = msg.room_id || msg.roomId || '';
  if (_mRid) wrap.dataset.rid = _mRid;
  if (username) wrap.dataset.u = username;
  // Use cached blob URL if available, otherwise fall back to original URL
  const _cachedAvSrc = msg.avatar && msg.avatar !== '/cdn/default-avatar.png' ? escapeHtml(cachedImgSrc(msg.avatar)) : null;
  // Item 16: in the channel the avatar is the channel's logo, so no admin is identifiable by it.
  const avatarContent = isChannel
    ? `<img src="${OFFICIAL_ROOM_AVATAR}" alt="" loading="lazy" onerror="this.style.display='none'">`
    : (_cachedAvSrc ? `<img src="${_cachedAvSrc}" loading="lazy" onerror="this.style.display='none'">` : `<span class="name-initial">${getInitial(username)}</span>`);
  // Item 16: both taps lead to the channel card rather than to the poster's profile.
  /* آیتم ۳۴: اعلانِ «ربات رسمی بلک بورد» صاحبی ندارد که بشود پروفایلش را باز کرد، پس لمسِ
     نام و آواتارش فقط جلوی باز شدنِ منویِ پیام را می‌گیرد و کارِ دیگری نمی‌کند. */
  const identityTap = isChannel
    ? 'onclick="event.stopPropagation(); openChannelDialog()"'
    : msg.bot
      ? 'onclick="event.stopPropagation()"'
      : `onclick="event.stopPropagation(); showUserProfile('${escapeAttr(username)}')"`;
  const avatarIdentity = isChannel || isBotMsg ? identityTap :
    `data-story-user="${escapeAttr(username)}" onclick="event.stopPropagation(); openChatSenderAvatar(this)"`;
  const profile = isOwn ? currentUser : isPm ? chatState.partnerData : null;
  const authorGift = isChannel || isBotMsg ? null : (msg.giftBadge || profile?.giftBadge);
  const authorIdentity = {...profile,...msg,giftBadge:authorGift};
  const headerNameHtml = isChannel
    ? `<span class="msg-name channel-name" ${identityTap}><img class="ch-verified" src="${VERIFIED_TICK}" alt="✓" onerror="this.style.display='none'"> ${escapeHtml(OFFICIAL_ROOM_NAME)}</span>`
    : `<span class="msg-name" ${identityTap}>${nameMarksHtml(authorIdentity, msg.customBadge ? `<img class="custom-badge msg-custom-badge" src="${escapeHtml(msg.customBadge)}" alt="" onerror="this.style.display='none'">` : badgeSvg(msg.badge))}<bdi>${escapeHtml(username)}</bdi></span>`;
  // Room messages carry the sender's league; private messages don't, so take it from
  // whichever side of the conversation this bubble belongs to.
  const msgLeague = msg.league || (isOwn ? currentUser && currentUser.league : isPm && chatState.partnerData && chatState.partnerData.league) || '';
  /* Room messages carry the author's halo from the server; a PM has only two authors, so
     it falls back to the loaded profiles instead of a per-message lookup. */
  const msgHalo = msg.halo || (isOwn ? currentUser && currentUser.halo : isPm && chatState.partnerData && chatState.partnerData.halo) || '';
  /* Item 9: the cover its author bought is painted across the top of their bubble, the same
     gradient as the banner on their profile - so a cover is something the room can see rather than
     something only visible on a card somebody has to open first. A channel post has no author to
     advertise (item 16): the server already blanks cover in maskChannelAuthor, and the isChannel
     guard here covers the own-message fallback, which would otherwise show the posting admin their
     own cover on a post nobody else can attribute. A PM carries no per-message cover for the same
     reason it carries no halo - two authors, so the loaded profiles answer it. Unknown ids are
     dropped rather than written into the attribute, exactly as haloClass does. */
  const _mCov = msg.cover || (isOwn ? currentUser && currentUser.cover
    : isPm && chatState.partnerData && chatState.partnerData.cover) || '';
  const msgCover = (!isChannel && COVER_IDS.indexOf(_mCov) !== -1) ? _mCov : '';
  /* Item 36: the uploaded cover follows the account onto its message card too - item 9 asked for the
     cover to appear there, and a replaced cover is still that account's cover. Same channel guard. */
  const _mCovUrl = isChannel ? '' : safeCoverUrl(msg.coverUrl || (isOwn ? currentUser && currentUser.coverUrl
    : isPm && chatState.partnerData && chatState.partnerData.coverUrl) || '');
  /* آیتم ۳ (دستهٔ چهاردهم): «وقتی گیفتی اعمال میشه بک‌گراندِ اون جایگزینِ کاور بشه» — دامنهٔ تأییدشدهٔ
     کاربر «همه‌جا از جمله حبابِ چت». پس اگر نویسندهٔ پیام گیفتِ اعمال‌شده با پس‌زمینه دارد، گرادیانِ گیفت
     بر عکسِ کاور اولویت می‌گیرد (گیفت > کاور > ساده). منبعِ giftBadge مثلِ کاور است: پیامِ روم از سرور،
     خودی از currentUser، پیوی از partnerData. کانال نویسنده‌ای برای تبلیغ ندارد پس مثلِ کاور رد می‌شود. */
   const _mGiftCss = giftBadgeBgCss(authorGift?.bg, true);
  // آیتم ۳۸: واکنش دیگر مخصوصِ چت روم نیست و در گفتگوی خصوصی هم هست.
  const _rxInner = reactionsHtml(msg.id, isChannel);
  const reactsHtml = _rxInner ? '<div class="msg-reacts">' + _rxInner + '</div>' : '';
  const isPinned = currentRoom && currentRoom.pinned_message_id === msg.id;
  const time = msg.time || msg.created_at;
  // Read receipts (PM only, own messages): double check = read, single = delivered.
  let tickHtml = '';
  if (isPm && isOwn) {
    const isRead = msg.is_read === 1 || msg.is_read === true || msg.read === true;
    tickHtml = svgTicks(isRead);
  }
  wrap.innerHTML = `
    <button type="button" class="message-avatar ${isChannel ? 'channel-msg-av' : leagueRingClass(msgLeague) + ' ' + haloClass(msgHalo)}" aria-label="${escapeAttr(shownName)}" ${avatarIdentity}>${avatarContent}</button>
    <div class="message ${isOwn ? 'own' : ''} ${isPinned ? 'pinned-message' : ''}${_mGiftCss || msgCover || _mCovUrl ? ' msg-cover' : ''}"${_mGiftCss ? ` data-cover="gift" style="--cov:${_mGiftCss}"` : _mCovUrl ? ` data-cover="custom" style="--cov:url('${_mCovUrl}') center/cover no-repeat"` : msgCover ? ` data-cover="${msgCover}"` : ''} data-msg-id="${msg.id}">
      ${!isOwn ? `<div class="msg-header">${headerNameHtml}</div>` : ''}
      ${replyHtml}
      <div class="msg-text" dir="auto">${contentHtml}</div>
      ${reactsHtml}
      <div class="msg-header msg-foot">${msg.edited ? editedMessageLabel() : ''}<span class="msg-time">${fmtTime(time)}</span>${tickHtml}</div>
    </div>
    <button type="button" class="msg-quick-reply" aria-label="پاسخ به این پیام" title="پاسخ" onclick="event.stopPropagation(); replyToMsg('${msg.id}')">${MSG_ICONS.reply}</button>`;
  if (_mRid === 'staff_private') wrap.querySelector('.msg-quick-reply')?.remove();
  wrap.onclick = e => {
    if (_mRid === 'staff_private') return;
    if (e.target.closest && e.target.closest('button')) return;
    if (e.target.tagName === 'BUTTON' || e.target.tagName === 'IMG' || e.target.tagName === 'AUDIO') return;
    if (e.target.classList.contains('message-avatar') || e.target.classList.contains('msg-name')) return;
    toggleMsgActions(wrap);
  };
  /* آیتم ۴: اگر عکس از حافظهٔ نهان فوراً آماده باشد، رویدادِ onload در وبویوی قدیمی
     نمی‌رسد و کادرِ رزروشده همان عکسِ کامل را نصفه نشان میدهد. */
  wrap.querySelectorAll('img.msg-image').forEach(im => { if (im.complete && im.naturalHeight) { im.classList.add('loaded'); im.parentNode.classList.remove('bb-media-wait'); } });
  (_msgTarget || $('messages-list')).appendChild(wrap);
  window.BBFriendStories?.paintProfiles(wrap);
   if (!_mGiftCss) window.paintChatCoverInk?.(wrap.querySelector('.message'), null, _mCovUrl, msgCover);
  if (giftCode) watchChatGift(wrap.querySelector('.bb-chat-gift'));
  /* استیکرهای TGSِ این حباب را به لاتي ببند. در رندرِ تکه‌ای به DocumentFragment می‌رود که
     هنوز در درخت نیست، پس فقط وقتی واقعاً وارد DOM شد (wrap.isConnected) پخش را شروع می‌کنیم —
     وگرنه playGiftAnim روی نمونهٔ جداشده ساخته می‌شود و هزینه‌اش دور می‌رود. */
  try {
    const _tgs = wrap.querySelectorAll('.sticker-anim[data-anim-src]');
    for (let _ti = 0; _ti < _tgs.length; _ti++) {
      const _box = _tgs[_ti], _u = _box.getAttribute('data-anim-src');
      if (_box.isConnected) playStickerAnim(_box, _u);
      else {
        const _o = new MutationObserver(function () { if (_box.isConnected) { try { playStickerAnim(_box, _u); } catch (_e) {} _o.disconnect(); } });
        _o.observe(document.body, { childList: true, subtree: true });
        setTimeout(function () { try { _o.disconnect(); } catch (_e) {} }, 8000);
      }
    }
  } catch (_e) {}
  return wrap;
}

// ===== Chat search (filters currently rendered messages in room or PM) =====
window.toggleChatTools = show => {
  const menu = $('ch-tools-menu');
  if (!menu) return;
  const opened = typeof show === 'boolean' ? show : menu.hidden;
  menu.hidden = !opened;
  $('ch-tools-toggle').setAttribute('aria-expanded',String(opened));
  if (opened) menu.querySelector('button')?.focus();
};
function resetConversationTools() {
  closeRoomInfoDialog(false); closeConversationStories();
  window.BBFriendStories?.trackConversation(null);
  toggleChatTools(false); toggleChatSearch(false);
}
document.addEventListener('click',e => { if (!$('ch-tools-menu')?.hidden && !e.target.closest('.ch-tools')) toggleChatTools(false); });
window.toggleChatSearch = show => {
  const bar = $('chat-search-bar');
  if (!bar) return;
  const showing = typeof show === 'boolean' ? show : !bar.classList.contains('open');
  if (bar.classList.contains('open') === showing) return;
  bar.hidden = !showing; bar.classList.toggle('open',showing);
  roomHistoryWindow.searching = showing;
  $('ch-search-toggle')?.setAttribute('aria-expanded',String(showing));
  const input = $('chat-search-input');
  if (showing) {
    if (input) {
      input.value = '';
      setTimeout(() => input.focus(), 50);
    }
    runChatSearch('');
  } else {
    runChatSearch('');
  }
};
let _chatSearchTimer, _chatSearchRequest;
window.runChatSearch = term => {
  clearTimeout(_chatSearchTimer); _chatSearchRequest?.abort();
  const results = $('chat-search-results'), count = $('chat-search-count');
  if (!results || !count) return;
  const state = roomHistoryWindow;
  term = String(term || '').trim();
  results.replaceChildren(); results.hidden = true; count.textContent = '';
  if (term.replace(/^@/,'').length < 2 || !state.name || !state.searching) return;
  _chatSearchTimer = setTimeout(async () => {
    const request = _chatSearchRequest = new AbortController();
    count.textContent = 'در حال جست‌وجو…';
    try {
      const params = new URLSearchParams({ q:term,[state.isPm ? 'peer' : 'room']:state.name });
      const r = await fetch('/api/search?' + params,{ signal:request.signal,headers:{ Authorization:'Bearer ' + authToken } });
      const data = await r.json();
      if (request.signal.aborted || roomHistoryWindow !== state) return;
      if (!data.success) throw Error();
      const hits = data.messages || [];
      count.textContent = hits.length ? `${faDigits(hits.length)} نتیجه` : 'بدون نتیجه';
      for (const msg of hits) {
        const result = document.createElement('button'); result.type = 'button';
        const author = document.createElement('b'), preview = document.createElement('span');
        author.textContent = msg.username; preview.textContent = msg.content || 'رسانه';
        result.append(author,preview); results.append(result);
        result.onclick = () => { toggleChatSearch(false); jumpWithinChat(msg.id); };
      }
      results.hidden = !hits.length;
    } catch (_) { if (!request.signal.aborted && roomHistoryWindow === state) count.textContent = 'جست‌وجو ناموفق بود'; }
  },320);
};
/* ===== آیتم ۴۰: چسبیدن به پایین یک بار در هر دسته، نه یک بار در هر پیام =====
   هر صدا زدنِ این تابع سه اندازه‌ی چیدمان را می‌خواند و بعد یک تایمر می‌گذارد که scrollTop را
   بنویسد. وقتی چند پیام پشتِ هم می‌رسند - اتاقِ شلوغ یا دسته‌ای که پس از قطعیِ کوتاه یکجا
   می‌آید - این می‌شود خواندن، نوشتن، خواندن، نوشتن؛ و هر نوشتن خواندنِ بعدی را وادار می‌کند
   چیدمان را از نو حساب کند. نوشتن‌ها در یک نوبت جمع می‌شوند: نتیجه یکی است چون همه‌شان
   scrollTop را به تهِ فهرست می‌برند. */
let _scrollPending = false, _scrollRequestGen = 0;
function _flushChatScroll() {
  _scrollPending = false;
  if (_scrollRequestGen !== _renderGen || !chatState.inChatroom) return;
  const c = $('messages-container');
  if (c && roomHistoryWindow.pinBottom) c.scrollTop = c.scrollHeight;
  queueChatRead();
}
let _chatUnreadCount = 0;
function scrollChatToBottom(force = false, initial = false) {
  const c = $('messages-container');
  if (!c) return;
  if (force || chatNearBottom()) {
    if (!initial) { roomHistoryWindow.seekUnread = false; roomHistoryWindow.jump = null; roomHistoryWindow.anchor = null; }
    roomHistoryWindow.pinBottom = true;
    _scrollRequestGen = _renderGen;
    /* پرشِ درخواستی (فلشِ پایین) همان لحظه اعمال می‌شود؛ انتظار برای فریمِ بعد باعث
       دیده‌شدنِ یک لگ کوتاه می‌شود. rAF فقط برای تثبیتِ نهایی بعد از چیدمان می‌ماند. */
    if (force && !initial) c.scrollTop = c.scrollHeight;
    if (!_scrollPending) {
      _scrollPending = true;
      requestAnimationFrame(_flushChatScroll);
    }
    _chatUnreadCount = 0;
    hideSctollBtn();
  } else {
    showScrollBtn();
  }
}
/* پرشِ فوری به آخرین پیام از دکمهٔ فلش: صفحه‌گیریِ پس‌زمینهٔ تاریخچهٔ قدیمی متوقف می‌شود تا
   هنگام خواندنِ پیام‌های تازه، درجِ دسته‌ای باعث کندی نشود؛ با برگشت کاربر به بالای فهرست،
   همان صفحه‌گیری از نقطهٔ توقف ادامه می‌یابد (resumePaint در history.js). */
function jumpChatToLatest() {
  const c = $('messages-container');
  const s = roomHistoryWindow;
  s.seekUnread = false;
  s.jump = null;
  s.anchor = null;
  s.pinBottom = true;
  if (s.painting) {
    s.cancelPaint = true;
    s.painting = false;
  }
  if (c) c.scrollTop = c.scrollHeight;
  _chatUnreadCount = 0;
  hideSctollBtn();
  queueChatRead();
  requestAnimationFrame(() => {
    const pane = $('messages-container');
    if (pane && roomHistoryWindow === s && s.pinBottom) pane.scrollTop = pane.scrollHeight;
  });
}
window.jumpChatToLatest = jumpChatToLatest;
function appendLiveChatMessage(msg,isPm,own) {
  const state = roomHistoryWindow;
  const follow = (state.pinBottom || chatNearBottom()) && !state.seekUnread && !state.jump && !state.searching;
  const row = addMessageToDOM(msg,isPm);
  if (own && row) row.classList.add('bb-msg-sent');
  if (follow) scrollChatToBottom(true,true);
  else {
    if (isPm && !own) _chatUnreadCount++;
    showScrollBtn();
  }
}
function showScrollBtn() {
  let btn = $('scroll-to-bottom-btn');
  if (btn) {
    btn.style.display = 'flex';
    const badge = btn.querySelector('.scroll-unread') || (() => {
      const b = document.createElement('span');
      b.className = 'scroll-unread';
      btn.appendChild(b);
      return b;
    })();
    badge.innerText = _chatUnreadCount > 0 ? faDigits(_chatUnreadCount > 99 ? '99+' : _chatUnreadCount) : '';
    badge.style.display = _chatUnreadCount > 0 ? 'flex' : 'none';
  }
}
function hideSctollBtn() {
  let btn = $('scroll-to-bottom-btn');
  if (btn) btn.style.display = 'none';
  _chatUnreadCount = 0;
}
function scrollChatToTop() {
  const c = $('messages-container');
  if (c) c.scrollTo({ top: 0, behavior: 'smooth' });
}
window.scrollChatToTop = scrollChatToTop;

async function confirmDeleteChatRoom() {
  if (chatState.type !== 'pm') return;
  const partner = chatState.partner;
  const ok = await customConfirm({
    title: 'حذف مکالمه',
    message: `مکالمه با ${partner} پاک شود؟ این عمل قابل بازگشت نیست.`,
    icon: 'trash',
    iconClass: 'red',
    confirmText: 'حذف',
    confirmClass: 'red'
  });
  if (!ok) return;
  try {
    await fetch(`/api/pm-history/${encodeURIComponent(partner)}/clear`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ' + authToken }
    });
  } catch (_) {}
  pmMessages[partner] = [];
  renderMessages([], true);
  const f = friends.find(x => x.username === partner);
  /* Clearing the history clears the badge with it: an unread count that
     outlives the messages it counts leaves a red dot on an empty row. */
  if (f) { f.lastMessage = null; f.unread = 0; }
  updatePrivateChatsList();
  toast('مکالمه پاک شد');
}
window.confirmDeleteChatRoom = confirmDeleteChatRoom;
/* آیتم ۴۰: این تابع در هر ورود به اتاق صدا زده می‌شد و هر بار یک شنونده‌ی scroll تازه
   روی همان عنصر می‌بست - ورودِ دهم یعنی ده شنونده که همه در هر رویدادِ اسکرول سه
   خصیصه‌ی ارتفاعی می‌خوانند و مرورگر را وادار به چیدمانِ همگام می‌کنند. یک بار بس است.
   passive هم اضافه شد: این شنونده هیچ‌وقت preventDefault نمی‌کند، پس مرورگر نباید
   منتظرش بماند تا اسکرول را ادامه دهد. */
window._initScrollBtn = () => { if (chatNearBottom() && !roomHistoryWindow.seekUnread) hideSctollBtn(); };
function scrollToMessage(msgId) {
  const el = document.querySelector('[data-msg-id="' + msgId + '"]');
  if (!el) return;
  el.scrollIntoView({
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    block: 'center'
  });
  el.classList.add('msg-highlight');
  setTimeout(() => el.classList.remove('msg-highlight'), 1500);
}
window.toggleAttachSpinner = () => {
  const sp = $('attach-spinner');
  const tg = document.querySelector('.attach-toggle');
  if (!sp) return;
  const isOpen = sp.classList.contains('open');
  if (isOpen) {
    sp.classList.remove('open');
    tg.classList.remove('open');
  } else {
    sp.classList.add('open');
    tg.classList.add('open');
  }
};
window.closeAttachSpinner = () => {
  const sp = $('attach-spinner');
  const tg = document.querySelector('.attach-toggle');
  if (sp) sp.classList.remove('open');
  if (tg) tg.classList.remove('open');
};
// Click outside to close
document.addEventListener('click', e => {
  const wrap = document.querySelector('.attach-wrap');
  if (wrap && !wrap.contains(e.target)) closeAttachSpinner();
});
/* Item 32: what a pinned message looks like, and the half that was missing - tapping it.
   The old bar was a 📌 and a run of text that did nothing when pressed, so a pin could tell you
   something important had been said but not take you to it. This is the Telegram shape: an accent
   rule, a label, a one-line quote, a thumbnail when the pin is a photo, and a tap that scrolls the
   room to the message and flashes it. The unpin ✕ swallows its own click, or removing a pin would
   scroll to it on the way out. */
/* Item 32: the ring around the pinned bubble is painted by renderMessage, so a pin arriving live
   would not show on the message itself until the next full render - and re-rendering a 500-message
   room to move one class is exactly the kind of thing that makes this screen stutter. The unpin
   broadcast carries messageId null, which clears the ring and adds none. */
function markPinnedBubble(msgId) {
  const prev = document.querySelectorAll('#messages-list .message.pinned-message');
  for (let i = 0; i < prev.length; i++) prev[i].classList.remove('pinned-message');
  if (!msgId) return;
  const el = document.querySelector('[data-msg-id="' + msgId + '"]');
  if (el && el.classList.contains('message')) el.classList.add('pinned-message');
}
function pinnedPreviewText(m) {
  if (m.kind === 'image') return '🖼 عکس';
  if (m.kind === 'voice') return '🎤 پیام صوتی';
  if (m.kind === 'sticker') return '😊 استیکر';
  if (m.kind === 'poll') return '📊 ' + (m.content || 'نظرسنجی');
  if (m.kind === 'gameroom') return '🎮 ' + (m.content || 'روم بازی');
  const t = String(m.content || '').replace(/[\s]+/g, ' ').trim();
  return t ? escapeHtml(t.length > 70 ? t.slice(0, 70) + '…' : t) : 'پیام';
}
function jumpToPinned(msgId) {
  if (!document.querySelector('[data-msg-id="' + msgId + '"]')) {
    if (roomHistoryWindow.next) return loadOlderRoomMessages();
    return toast('این پیام در گفتگوی بارگذاری‌شده نیست', 'error');
  }
  scrollToMessage(msgId);
}
window.jumpToPinned = jumpToPinned;
function updatePinned() {
  const div = $('pinned-area');
  if (!div) return;
  if (!currentRoom || !currentRoom.pinned_message_id) {
    div.classList.remove('visible');
    div.onclick = null;
    return;
  }
  const msgs = allMessages[currentRoom.id] || [];
  const m = msgs.find(x => x.id === currentRoom.pinned_message_id) ||
    (currentRoom.pinnedPreview?.id === currentRoom.pinned_message_id ? currentRoom.pinnedPreview : null);
  if (!m) {
    div.classList.remove('visible');
    div.onclick = null;
    return;
  }
  const unpinBtn = isStaff()
    ? '<button type="button" class="unpin-btn" onclick="event.stopPropagation();doUnpin()"' +
      ' title="حذف سنجاق" aria-label="حذف سنجاق">' +
      '<svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-x"></use></svg></button>'
    : '';
  const thumb = (m.kind === 'image' && m.url)
    ? '<span class="pin-thumb"><img src="' + escapeAttr(m.url) + '" alt="" loading="lazy" decoding="async"></span>'
    : '';
  div.innerHTML =
    '<span class="pin-rule"></span>' +
    '<span class="pin-ico">' + MSG_ICONS.pin + '</span>' +
    thumb +
    '<span class="pin-txt">' +
      '<span class="pin-label">پیام سنجاق‌شده</span>' +
      '<span class="pin-body"><b>' + escapeHtml(m.username || '') + '</b> ' + pinnedPreviewText(m) + '</span>' +
    '</span>' +
    unpinBtn;
  div.classList.add('visible');
  div.onclick = () => jumpToPinned(m.id);
}
window.doUnpin = async () => {
  if (!currentRoom || !isStaff()) return;
  const ok = await customConfirm({
    title: 'برداشتن سنجاق',
    message: 'پیام سنجاق شده برداشته شود؟',
    icon: 'pin',
    iconClass: 'red',
    confirmText: 'بردار',
    confirmClass: 'red'
  });
  if (!ok) return;
  send('unpin-message', {
    roomId: currentRoom.id
  });
};
function handlePMReceived(msg) {
  // Determine the "other" person in this conversation
  const myUsername = currentUser?.username;
  const other = (msg.from === myUsername || msg.from_username === myUsername) ? (msg.to || msg.to_username) : (msg.from || msg.from_username);
  if (!other) return;

  if (!pmMessages[other]) pmMessages[other] = [];
  if (pmMessages[other].some(item => item.id === msg.id)) return;
  pmMessages[other].push(msg);
  trimMsgList(pmMessages[other], displayHistoryLimit(true));
  let f = friends.find(x => x.username === other);

  if (!f) {
    f = {
      username: other,
      avatar: (msg.from === other || msg.from_username === other) ? msg.avatar || '/cdn/default-avatar.png' : '/cdn/default-avatar.png',
      role: msg.role,
      badge: msg.badge,
      isPmContact: true,
      unread: 0,
      lastMessage: null
    };
    friends.push(f);
  }

  // Always update lastMessage (for both sent and received)
  f.lastMessage = msg;

  const isMine = msg.from === myUsername || msg.from_username === myUsername;
  if (chatState.inChatroom && chatState.type === 'pm' && chatState.partner === other) {
    appendLiveChatMessage(msg,true,isMine);
    f.unread = 0;
    if (!isMine) markPmRead(other); // آیتم ۶
  } else if (!isMine) {
    f.unread = (f.unread || 0) + 1;
  }

  schedulePrivateChatsList();
  // Update chats nav badge
  updateChatNavBadge();
}

/* آیتم ۶: نقطه‌ی قرمزِ فهرست باید به محض خواندن برود. صفر کردنِ f.unread در حافظه تنها
   نیمی از کار است - سرور شمارش را از is_read میخواند و بارگذاری بعدیِ پیشنمایشها همان
   نقطه را برمیگرداند، پس همان لحظه یک درخواست هم به سرور میرود. */
const _pmReadAt = new Map();
const _pmReadTimers = new Map();
function markPmRead(username) {
  if (!username) return;
  const f = friends.find(x => x.username === username);
  const hadUnread = !!(f && f.unread);
  if (f && f.unread) { f.unread = 0; updatePrivateChatsList(); }
  updateChatNavBadge();
  if (!authToken) return;
  const sendRead = () => {
    _pmReadAt.set(username, Date.now());
    fetch('/api/pm-read/' + encodeURIComponent(username), {
      method: 'POST', headers: { Authorization: 'Bearer ' + authToken }
    }).catch(() => {});
  };
  const wait = 8000 - (Date.now() - (_pmReadAt.get(username) || 0));
  if (wait <= 0) { sendRead(); return; }
  if (hadUnread && !_pmReadTimers.has(username)) {
    _pmReadTimers.set(username, setTimeout(() => {
      _pmReadTimers.delete(username);
      if (authToken) sendRead();
    }, wait));
  }
}
window.markPmRead = markPmRead;
function updateChatNavBadge() {
  const total = totalGroupUnread() + friends.reduce((s, f) => s + (chatHiddenLocally(f) ? 0 : Number(f.unread) || 0), 0);
  /* آیتم ۸: نشانِ برگهٔ «پیوی شخصی» از همان مجمعی می‌خواند که نشانِ نوارِ
     پایین، پس هر جا شمارِ نخوانده‌ها عوض شد هر دو با هم تازه می‌شوند. */
  updatePvSubBadge();
  const badge = $('nav-chats-badge');
  if (!badge) return;
  badge.textContent = total ? faDigits(total > 99 ? '99+' : total) : '';
  badge.hidden = !total;
}
window.updateChatNavBadge = updateChatNavBadge;

/* ===== آیتم ۴۰: «دارد می‌نویسد» یک بار در هر دوره، نه یک بار در هر کلید =====
   oninput با هر حرف یک فریمِ typing-start به سرور می‌فرستاد و سرور آن را به همه‌ی
   سوکت‌های اتاق پخش می‌کرد؛ نوشتنِ یک جمله‌ی ده‌حرفی یعنی ده پخشِ همگانی و ده بازنویسیِ
   نوارِ «در حال نوشتن» روی گوشیِ همه. کلید اول می‌فرستد و تا دو ثانیه دیگر نمی‌فرستد -
   خودِ نشانه دو ثانیه‌ای است، پس چیزی از دست نمی‌رود. */
let _typingSentAt = 0;
function sendTypingStart(payload) {
  const now = Date.now();
  if (now - _typingSentAt < 2000) return;
  _typingSentAt = now;
  send('typing-start', payload);
}
/* ===== آیتم ۳۵: اینتر پیام را می‌فرستد =====
   «اینتر زدن برای فرستادن پیام رو باز کن ولی ریت لیمیت بزار». دو ثانیه فاصله همان چیزی
   است که سرور هم نگه می‌دارد (chatRateCheck)؛ اینجا هم تکرار می‌شود چون کلاینت پیش از
   فرستادن، متنِ کادر را پاک می‌کند - اگر داوری را تنها به سرور بسپاریم، پیامِ ردشده
   نوشته‌اش را هم با خودش می‌برد. برای رفتن به خط بعد، Shift+Enter. */
let _lastChatSendAt = 0;
window._chatCoolUntil = 0;
function coolWaitText(sec) {
  return sec >= 60 ? Math.ceil(sec / 60) + ' دقیقه' : sec + ' ثانیه';
}
function chatSendGate() {
  const now = Date.now();
  const cool = window._chatCoolUntil || 0;
  if (now < cool) {
    toast('به دلیل ارسال سریع پیام، ' + coolWaitText(Math.ceil((cool - now) / 1000)) + ' صبر کنید', 'error');
    return false;
  }
  if (now - _lastChatSendAt < 2000) {
    toast('هر ۲ ثانیه فقط یک پیام', 'error');
    return false;
  }
  _lastChatSendAt = now;
  return true;
}
let composingChatText = false;
$('chat-input').addEventListener('compositionstart', () => { composingChatText = true; });
$('chat-input').addEventListener('compositionend', () => { composingChatText = false; autoGrowComposer(); });
$('chat-input').addEventListener('blur', () => { composingChatText = false; });
$('chat-input').onkeydown = e => {
  if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.altKey || e.isComposing || e.keyCode === 229 || composingChatText) return;
  /* آیتم ۴ (دستهٔ پانزدهم): «پیام ها با اینتر فرستاده بشن یا هم بجاش فاصله اینتر باشه». اگر گزینهٔ
     «ارسال با اینتر» خاموش باشد، اینتر را دست‌نخورده می‌گذاریم (نه preventDefault، نه send) تا مثلِ
     Shift+Enter یک خطِ تازه در همان کادر بسازد. پیش‌فرض روشن است پس رفتارِ فعلی برای همه حفظ می‌شود. */
  if (typeof gamePref === 'function' && !gamePref('entersend')) return;
  e.preventDefault();
  sendChatMsg();
};
$('chat-input').oninput = () => {
  autoGrowComposer(); // item 20
  if (currentRoom?.id === 'staff_private') return;
  const target = chatState.type === 'room' && currentRoom ? {roomId:currentRoom.id}
    : chatState.type === 'pm' && chatState.partner ? {toUsername:chatState.partner} : null;
  if (!target) return;
  sendTypingStart(target);
  clearTimeout(window._typingTimer);
  window._typingTimer = setTimeout(() => { _typingSentAt = 0; send('typing-end',target); },1200);
};
function sendChatMsg() {
  if (!chatState.inChatroom || composingChatText) return;
  if (_editingMsgId) return submitEdit();
  const t = $('chat-input').value.trim();
  if (!t) return;
  if (chatState.type === 'room' && currentRoom?.id === 'staff_private') {
    const draft = $('chat-input').value;
    window.BBStaffRoom?.post(t).then(ok => {
      if (ok && currentRoom?.id === 'staff_private' && $('chat-input').value === draft) { $('chat-input').value = ''; autoGrowComposer(); }
    });
    return;
  }
  if (!chatSendGate()) return; // آیتم ۳۵
  // replyTo must be string ID (not object) for server
  const replyTo = chatState.replyTo ? chatState.replyTo.id : null;
  if (chatState.type === 'room' && currentRoom) {
    sendReliable('message', {
      roomId: currentRoom.id,
      text: t,
      kind: 'text',
      replyTo
    });
  } else if (chatState.type === 'pm') {
    sendReliable('pm', {
      toUsername: chatState.partner,
      text: t,
      kind: 'text',
      replyTo
    });
  }
  $('chat-input').value = '';
  autoGrowComposer(); // item 20
  cancelReply();
  $('sticker-picker').classList.remove('visible');
}
window.sendChatMsg = sendChatMsg;
function replyToMsg(msgId) {
  if (currentRoom?.id === 'staff_private') return;
  let msg;
  if (chatState.type === 'room' && currentRoom) msg = (allMessages[currentRoom.id] || []).find(m => m.id === msgId);else msg = (pmMessages[chatState.partner] || []).find(m => m.id === msgId);
  if (!msg) return;
  closeEditDialog();
  const username = msg.username || msg.from || msg.from_username;
  chatState.replyTo = {
    id: msg.id,
    username,
    text: msg.content || msg.text || msg.kind
  };
  $('rp-name').innerText = username;
  $('rp-text').innerText = (chatState.replyTo.text || '').slice(0, 60);
  $('reply-preview').classList.add('visible');
  $('chat-input').focus();
  closeMsgActions();
}
window.replyToMsg = replyToMsg;
function cancelReply() {
  chatState.replyTo = null;
  $('reply-preview').classList.remove('visible');
}
window.cancelReply = cancelReply;
function toggleStickerPicker() {
  const picker = $('sticker-picker');
  if (picker.classList.contains('visible')) return closeComposerPicker();
  if (!picker.querySelector('.bb-picker-tabs')) {
    const tabs = document.createElement('div'); tabs.className = 'bb-picker-tabs';
    for (const [mode,label] of [['emoji','اموجی'],['sticker','استیکر'],['gif','گیف']]) {
      const tab = document.createElement('button'); tab.type = 'button'; tab.textContent = label; tab.dataset.mode = mode;
      tab.onclick = () => selectComposerPicker(mode); tabs.append(tab);
    }
    const grid = document.createElement('div'); grid.className = 'bb-picker-emojis';
    for (const emoji of '😀 😄 😂 🤣 😊 😍 🥰 😘 😎 🤔 🙃 😢 😭 😡 😲 😴 👍 👎 👏 🙌 🙏 ✌️ 🤝 💪 ❤️ 💜 💔 🔥 ✨ 🎉 💎 🎮 🫶 ✅ 👀'.split(' ')) {
      const key = document.createElement('button'); key.type = 'button'; key.textContent = emoji;
      key.onpointerdown = e => e.preventDefault();
      key.onclick = () => {
        const input = $('edit-text').hidden ? $('chat-input') : $('edit-text');
        if (input.value.length - (input.selectionEnd-input.selectionStart) + emoji.length > input.maxLength) return;
        input.setRangeText(emoji,input.selectionStart,input.selectionEnd,'end');
        input.dispatchEvent(new Event('input',{ bubbles:true }));
      };
      grid.append(key);
    }
    const upload = document.createElement('button'); upload.type = 'button'; upload.className = 'bb-picker-gif'; upload.textContent = 'انتخاب گیف از گالری';
    upload.onclick = () => {
      const field = $('img-upload'), accept = field.accept;
      field.accept = 'image/gif,.gif'; field.click();
      setTimeout(() => { field.accept = accept; },0);
    };
    picker.prepend(tabs,grid,upload);
  }
  picker.classList.add('visible');
  $('chat-emoji-toggle')?.setAttribute('aria-expanded','true');
  selectComposerPicker(picker.dataset.mode || 'emoji');
}
function closeComposerPicker() {
  $('sticker-picker')?.classList.remove('visible');
  $('chat-emoji-toggle')?.setAttribute('aria-expanded','false');
}
function selectComposerPicker(mode) {
  const picker = $('sticker-picker');
  picker.dataset.mode = mode;
  picker.querySelectorAll('.bb-picker-tabs button').forEach(tab => tab.setAttribute('aria-pressed',String(tab.dataset.mode === mode)));
  if (mode !== 'emoji' && !picker.dataset.packsLoaded && !picker.dataset.loading) {
    picker.dataset.loading = '1';
    loadStickerPacksForPicker().finally(() => { delete picker.dataset.loading; });
  }
}
window.toggleStickerPicker = toggleStickerPicker;

/* استیکرهای متحرکِ TGS: بدنهٔ gzip‌شدهٔ لاتي‌اند (مثلِ فایل‌های گیفت) و با پسوندِ .tgs می‌آیند.
   تشخیص به‌جای تکیه بر پسوندِ نهایی، روی خودِ پسوند متمرکز است تا URLای که کوئری دارد هم کار کند. */
function isTgsUrl(u) {
  const s = String(u || '').toLowerCase();
  const q = s.indexOf('?'); const h = s.indexOf('#');
  const end = (q < 0 ? s.length : q) < (h < 0 ? s.length : h) ? (q < 0 ? s.length : q) : (h < 0 ? s.length : h);
  return s.slice(0, end).slice(-4) === '.tgs';
}
/* استیکرهای TGS به observerِ اختصاصی می‌روند نه observerِ مشترکِ گیفت (_giftIO). باگِ گزارش‌شده:
   «بعد از چند ثانیه جای استیکر اموجی نمایش داده می‌شود». علت: وقتی حباب از دید بیرون می‌رفت،
   هندلرِ _giftIO صدا می‌زد stopGiftAnim که خودش _giftIO.unobserve(box) را هم می‌کند — پس جعبه برای
   همیشه از رصد خارج می‌شد و با برگشتن به دید دیگر playGiftAnim صدا نمی‌خورد و همان اموجیِ .gt-em
   (آرتِ fallback که stopGiftAnim برمی‌گرداند) می‌ماند. observerِ جدا اینجا box را observe نگه
   می‌دارد: خارج از دید → فقط لاتي را نابود می‌کند (stopGiftAnim)، برگشت به دید → دوباره observe +
   playGiftAnim تا انیمیشن برگردد. */
let _stkIO = null;
function _stkObserver() {
  if (_stkIO) return _stkIO;
  if (typeof IntersectionObserver !== 'function') return null;
  _stkIO = new IntersectionObserver(function (ents) {
    for (let i = 0; i < ents.length; i++) {
      const box = ents[i].target;
      if (ents[i].isIntersecting) {
        if (box._animUrl) playGiftAnim(box, box._animUrl, box._animTgs);
      } else {
        /* بیرون از دید: لاتي را نابود کن ولی جعبه را از رصد خارج نکن تا برگردد.
           stopGiftAnim خودش unobserve می‌کند، پس بعدش دوباره observe می‌کنیم. */
        stopGiftAnim(box);
        try { _stkIO.observe(box); } catch (_e) {}
      }
    }
  }, { rootMargin: '40px' });
  return _stkIO;
}
/* یک باکس را به انیمیشنِ لاتيِ TGS می‌پیوندد. از همان موتورِ گیفت (loadLottie/pako/fetchLottieJson)
   استفاده می‌کند چون فرمت دقیقاً همان است. رنگ/پترن لازم ندارد — فقط خودِ انیمیشن. */
function playStickerAnim(box, url) {
  if (!box || !url) return;
  box._animUrl = url; box._animTgs = url;   // tgsFallback همان url است؛ fetchLottieJson خودش gzip را تشخیص می‌دهد
  const io = _stkObserver();
  if (io) { try { io.observe(box); } catch (_e) {} }
  else { try { playGiftAnim(box, url, url); } catch (_e2) {} }
}
// Lazy load observer for sticker images
let _stickerObserver = null;
function getStickerObserver(scrollRoot) {
  if (_stickerObserver) return _stickerObserver;
  _stickerObserver = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting) {
        const el = e.target;
        if (el.dataset.src) {
          el.src = el.dataset.src;
          delete el.dataset.src;
        }
        _stickerObserver.unobserve(el);
      }
    }
  }, { root: scrollRoot, rootMargin: '120px 0px', threshold: 0 });
  return _stickerObserver;
}
function makeStickerDiv(src, packId) {
  const div = document.createElement('div');
  div.className = 'sticker-item';
  if (/\.gif(?:[?#]|$)/i.test(src)) div.classList.add('bb-gif-sticker');
  div.setAttribute('data-pack', packId);
  div.onclick = () => sendSticker(src);
  const isWebm = src.toLowerCase().endsWith('.webm');
  if (isWebm) {
    const vid = document.createElement('video');
    vid.dataset.src = src;
    vid.autoplay = true; vid.loop = true; vid.muted = true;
    vid.setAttribute('playsinline', '');
    vid.style.cssText = 'width:100%;height:100%;object-fit:contain';
    vid.onerror = function() { try { this.parentNode.innerHTML = '😊'; } catch(_) {} };
    div.appendChild(vid);
    // For webm, observe the video element
    getStickerObserver().observe(vid);
    return { div, img: vid };
  }
  /* استیکرِ TGS در پیکر متحرک دیده می‌شود (پیش‌نمایشِ واقعی)؛ box خودِ div است که کلاسِ .gt-anim
     داخلِ آن مطلق پر می‌شود. اگر لاتي نیامد، یک 😊 ثابت می‌ماند تا سلول خالی نباشد. */
  if (isTgsUrl(src)) {
    div.classList.add('sticker-anim');
    /* اموجی با کلاسِ gt-em گذاشته می‌شود تا _giftStaticArt آن را بعد از لودِ موفقِ لاتي پنهان کند
       — دقیقاً همان قراردادِ گیفت (فقط خودِ انیمیشن دیده شود). اگر لاتي نیامد اموجی می‌ماند. */
    const em = document.createElement('span');
    em.className = 'gt-em'; em.textContent = '😊';
    div.appendChild(em);
    playStickerAnim(div, src);
    const stub = document.createElement('img');
    stub.dataset.src = src; stub.style.display = 'none';
    return { div, img: stub };
  }
  const img = document.createElement('img');
  img.dataset.src = src;
  img.alt = '';
  img.decoding = 'async';
  img.onerror = function() { try { this.parentNode.innerHTML = '😊'; } catch(_) {} };
  div.appendChild(img);
  return { div, img };
}
function makePackLabel(text, packId, color) {
  const el = document.createElement('div');
  el.className = 'sticker-pack-label';
  el.setAttribute('data-pack', packId);
  el.style.cssText = 'grid-column:1/-1;text-align:right;font-size:12px;font-weight:800;color:' + (color || '#c4b5fd') + ';padding:8px 4px 4px;border-top:1px solid rgba(255,255,255,.1);margin-top:4px';
  el.textContent = text;
  return el;
}
async function loadStickerPacksForPicker() {
  try {
    const picker = $('sticker-picker');
    if (!picker) return;
    // Unobserve old images
    if (_stickerObserver) {
      picker.querySelectorAll('img[data-src]').forEach(img => _stickerObserver.unobserve(img));
    }
    picker.querySelectorAll('.sticker-item[data-pack], .sticker-pack-label').forEach(el => el.remove());
    const observer = getStickerObserver(picker);
    // Free stickers
    try {
      const fd = await fetch('/api/free-stickers', { headers: { Authorization: 'Bearer ' + authToken } }).then(r => r.json());
      if (fd.success && fd.stickers?.length) {
        picker.appendChild(makePackLabel('🆓 رایگان', 'free', '#86efac'));
        for (const src of fd.stickers) {
          const { div, img } = makeStickerDiv(src, 'free');
          picker.appendChild(div);
          observer.observe(img);
        }
      }
    } catch (_) {}
    // Pack stickers
    const d = await fetch('/api/sticker-packs', { headers: { Authorization: 'Bearer ' + authToken } }).then(r => r.json());
    if (!d.success) return;
    for (const pk of (d.packs || [])) {
      const all = Array.isArray(pk.stickers) ? pk.stickers : [];
      const free = Array.isArray(pk.freeStickers) ? pk.freeStickers : [];
      const show = pk.owned ? all : free;
      if (!show.length) continue;
      const icon = pk.price === 0 ? '🆓 ' : pk.owned ? '📦 ' : '🔓 ';
      picker.appendChild(makePackLabel(icon + pk.name, pk.id));
      for (const src of show) {
        const { div, img } = makeStickerDiv(src, pk.id);
        picker.appendChild(div);
        observer.observe(img);
      }
    }
    picker.dataset.packsLoaded = '1';
  } catch (e) { console.warn('picker:', e.message); }
}
window.loadStickerPacksForPicker = loadStickerPacksForPicker;
function sendSticker(urlOrId, customSrc) {
  var _chatState$replyTo, _chatState$replyTo2;
  const url = customSrc || (urlOrId && urlOrId.startsWith('/') ? urlOrId : `/sticker/${urlOrId}.webp`);
  const payload = { text: url, kind: 'sticker', url };
  if (chatState.type === 'room' && currentRoom) {
    sendReliable('message', { roomId: currentRoom.id, ...payload, replyTo: (_chatState$replyTo = chatState.replyTo)?.id });
  } else if (chatState.type === 'pm') {
    sendReliable('pm', { toUsername: chatState.partner, ...payload, replyTo: (_chatState$replyTo2 = chatState.replyTo)?.id });
  }
  cancelReply();
   closeComposerPicker();
}
window.sendSticker = sendSticker;

