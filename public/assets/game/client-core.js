
// ============ BlackBoard Client v6.0 ============
const PROVINCES = [{
  id: 'tehran',
  name: 'تهران'
}, {
  id: 'isfahan',
  name: 'اصفهان'
}, {
  id: 'fars',
  name: 'فارس'
}, {
  id: 'khorasan_razavi',
  name: 'خراسان رضوی'
}, {
  id: 'khuzestan',
  name: 'خوزستان'
}, {
  id: 'azarbaijan_sharghi',
  name: 'آذربایجان شرقی'
}, {
  id: 'azarbaijan_gharbi',
  name: 'آذربایجان غربی'
}, {
  id: 'mazandaran',
  name: 'مازندران'
}, {
  id: 'kerman',
  name: 'کرمان'
}, {
  id: 'gilan',
  name: 'گیلان'
}, {
  id: 'sistan_baluchestan',
  name: 'سیستان و بلوچستان'
}, {
  id: 'alborz',
  name: 'البرز'
}, {
  id: 'ardabil',
  name: 'اردبیل'
}, {
  id: 'bushehr',
  name: 'بوشهر'
}, {
  id: 'chaharmahal_bakhtiari',
  name: 'چهارمحال و بختیاری'
}, {
  id: 'golestan',
  name: 'گلستان'
}, {
  id: 'hamedan',
  name: 'همدان'
}, {
  id: 'hormozgan',
  name: 'هرمزگان'
}, {
  id: 'ilam',
  name: 'ایلام'
}, {
  id: 'kermanshah',
  name: 'کرمانشاه'
}, {
  id: 'kohgiluyeh_boyerahmad',
  name: 'کهگیلویه و بویراحمد'
}, {
  id: 'kurdistan',
  name: 'کردستان'
}, {
  id: 'lorestan',
  name: 'لرستان'
}, {
  id: 'markazi',
  name: 'مرکزی'
}, {
  id: 'north_khorasan',
  name: 'خراسان شمالی'
}, {
  id: 'qazvin',
  name: 'قزوین'
}, {
  id: 'qom',
  name: 'قم'
}, {
  id: 'semnan',
  name: 'سمنان'
}, {
  id: 'south_khorasan',
  name: 'خراسان جنوبی'
}, {
  id: 'yazd',
  name: 'یزد'
}, {
  id: 'zanjan',
  name: 'زنجان'
}];
let socket = null;
let currentUser = null;
let authToken = null;
/* Item 22: one source for the blue verified tick artwork. It lives in /cdn like the rest of
   the game art, so a swap of the file changes every tick at once. */
const VERIFIED_TICK = '/cdn/verified.png';
let currentPage = 'playboard';
let currentRoom = null; // {id, type, partner?}
/* How many messages a conversation may hold in memory / in the DOM. These mirror
   the server caps (ROOM_HISTORY_LIMIT / PM_HISTORY_LIMIT): the server hard-deletes
   anything past them, so keeping more here would only show messages that no longer
   exist. trimMsgList drops the matching bubbles from the DOM as well. */
function trimMsgList(list, limit) {
  if (!Array.isArray(list) || list.length <= limit) return list;
  const dropped = list.splice(0, list.length - limit);
  for (const m of dropped) {
    const el = m && m.id && document.getElementById('msg-' + m.id);
    /* حبابِ حذف‌شده ممکن است لاتيِ TGSِ زنده داشته باشد؛ پیش از remove آن‌ها را متوقف کن تا
       نمونهٔ جداشده rAF نزند و _lottieLive نشت نکند. */
    if (el) { try { stopGiftsIn(el); } catch (_e) {} el.remove(); }
  }
  return list;
}
let allMessages = {}; // roomId -> array
let pmMessages = {}; // username -> array
let friends = [];
let friendRequests = [];
let sentRequests = {}; // username -> requestId (pending requests I sent)
let friendStatusCache = {}; // username -> { status, requestId }
/* فهرستِ پیوی مخاطبان غیردوست را هم دارد؛ عضویتِ واقعی از روی پرچم خوانده می‌شود. */
function friendEntry(username) {
  if (!username) return null;
  return friends.find(f => f.username === username && !f.isPmContact) || null;
}
function friendCount() {
  return friends.filter(f => !f.isPmContact).length;
}
window.friendEntry = friendEntry;
window.friendCount = friendCount;
let pendingReports = [];
let notifications = [];
let leaderboard = [];
let staffList = [];

// ===== Persistent media/image cache: a downloaded image survives WebView restarts =====
const _avatarBlobCache = new Map();      // url -> object URL | original URL
const _imgCachePending = new Map();      // url -> Promise resolving to a src string
const _imgObjectUrls = new Set();        // every blob: URL this page created
const _MEDIA_CACHE_NAME = 'bb-media-v2';
const _MEDIA_MAX_ENTRIES = 160;
function _rememberMedia(url, src) {
  const old = _avatarBlobCache.get(url);
  if (old && old !== src && String(old).startsWith('blob:')) { try { URL.revokeObjectURL(old); } catch (_) {} _imgObjectUrls.delete(old); }
  _avatarBlobCache.set(url, src);
  while (_avatarBlobCache.size > _MEDIA_MAX_ENTRIES) {
    const first = _avatarBlobCache.keys().next().value;
    const gone = _avatarBlobCache.get(first);
    _avatarBlobCache.delete(first);
    if (gone && String(gone).startsWith('blob:')) { try { URL.revokeObjectURL(gone); } catch (_) {} _imgObjectUrls.delete(gone); }
  }
}
function _mediaSrcFor(url) {
  if (String(url || '').indexOf('https://dl.black-board.ir/uploads/') === 0) return '/api/media-proxy?url=' + encodeURIComponent(url);
  return url;
}
function _mediaImgCacheable(url) {
  if (!url || typeof url !== 'string') return false;
  if (url.startsWith('blob:') || url.startsWith('data:')) return false;
  return url.indexOf('/uploads/') === 0 || url.startsWith('https://dl.black-board.ir/uploads/');
}
async function _mediaWarm(url) {
  const original = String(url || '');
  if (!_mediaImgCacheable(original)) return original;
  if (_avatarBlobCache.has(original)) return _avatarBlobCache.get(original);
  if (_imgCachePending.has(original)) return _imgCachePending.get(original);
  const key = _mediaSrcFor(original);
  const job = (async () => {
    try {
      if (typeof caches !== 'undefined' && window.URL && URL.createObjectURL && window.fetch) {
        const cache = await caches.open(_MEDIA_CACHE_NAME);
        const hit = await cache.match(key);
        if (hit && hit.ok) {
          const obj = URL.createObjectURL(await hit.blob());
          _imgObjectUrls.add(obj);
          _rememberMedia(original, obj);
          return obj;
        }
        const res = await fetch(key, { cache: 'no-store' });
        if (res && res.ok) {
          await cache.put(key, res.clone()).catch(() => {});
          const obj = URL.createObjectURL(await res.blob());
          _imgObjectUrls.add(obj);
          _rememberMedia(original, obj);
          return obj;
        }
      }
    } catch (_) {}
    _rememberMedia(original, original);
    return original;
  })();
  _imgCachePending.set(original, job);
  const out = await job;
  _imgCachePending.delete(original);
  return out;
}
function cachedImgSrc(url) {
  if (!_mediaImgCacheable(url)) return url;
  if (_avatarBlobCache.has(url)) return _avatarBlobCache.get(url);
  _mediaWarm(url);
  return _mediaSrcFor(url);
}
async function getCachedAvatar(url) {
  if (!url || url === '/cdn/default-avatar.png') return null;
  return _mediaWarm(url);
}
function preloadAvatars(urls) {
  if (!urls) return;
  urls.forEach(u => cachedImgSrc(u));
}
window._mediaCache = {
  name: _MEDIA_CACHE_NAME,
  warm: _mediaWarm,
  src: cachedImgSrc,
  reset() {
    _avatarBlobCache.clear();
    _imgObjectUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch (_) {} });
    _imgObjectUrls.clear();
    if (typeof caches !== 'undefined') caches.delete(_MEDIA_CACHE_NAME).catch(() => {});
  }
};
window.addEventListener('pagehide', () => {
  _imgObjectUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch (_) {} });
  _imgObjectUrls.clear();
}, { once: true });

const chatState = {
  inChatroom: false,
  type: null,
  partner: null,
  partnerData: null,
  replyTo: null,
  recording: false,
  mediaRecorder: null,
  audioChunks: []
};
const gameState = {
  inGame: false,
  inQueue: false,
  sessionId: null,
  isDrawer: false,
  word: null,
  timeLeft: 60,
  players: [],
  currentColor: '#ffffff',
  currentSize: 6,
  erasing: false,
  drawing: false,
  lastX: 0,
  lastY: 0,
  canvas: null,
  ctx: null
};
let _selectedProvince = 'tehran';
let _rulesAccepted = false;
let _regPhone = null;
let _editingMsgId = null;
let _reportContext = null;
let _banTargetUser = null;
let _banSelectedHours = 24;
let _viewingProfileOf = null;
let _frTarget = null;

// === [CLIENT] In-game quick messages: 6 free + coin-pack messages (must mirror server) ===
const GAME_MSG_FREE = ["خیلی سخت بود", "زود باش دیگه!", "خیلی راحته", "بفهمید", "بازی خوبی بود", "چیشد خوابت برد؟"];
const GAME_MSG_PACKS = {
  "msg_sarcasm": {
    title: "تیکه و کنایه",
    price: 64,
    messages: ["د آخه😐", "این چیه الان؟😐", "چی بگم والا😐", "خودت فهمیدی چی کشیدی؟😐", "سطح رو😂😐", "به زور فهمیدم😐", "یکم فکر کنید بعد حدس بزنید😐", "یکی از یکی بدتر😐", "خیلی خنگید😐🧠", "مغز ندارید؟🧠", "مشکلی داری؟😐", "تعجبی نداره", "نفهمیدم", "عجب", "ای خدا"]
  },
  "msg_praise": {
    title: "تحسین و تشویق",
    price: 62,
    messages: ["عالی😍", "شاهکار به معنای واقعی", "زیبااا😍", "هنر رو نگاه فقط😍", "حقیقتا زیبا بود", "محشره", "خیلی باهوشی🧠", "گل کاشتی", "دست خوش", "خوشم اومد", "پیش به سوی پیروزی🤩", "تبریک🎉", "آفرین!", "چه سریع", "پرام ریخت حقیقتش"]
  },
  "msg_funny": {
    title: "شوخی و خنده",
    price: 60,
    messages: ["ترکیدم🤯😂", "خندیدم سید😂", "دلقک🤡", "نکشیمون جومونگ😂", "چشمم نزنید😂", "مورد عنایت قرار میدمت🤣", "گرخیدم", "عجب چیزی کشیدم😍", "چطور ممکنه؟🤯", "مگه میتونی؟😂", "نمیتونی!", "عددی نیستی برام جوجه🤡", "جوجه ای🤫", "الان با منی؟", "چی میگی تو؟ ها؟"]
  },
  "msg_friendly": {
    title: "صمیمی و رفاقتی",
    price: 62,
    messages: ["دمت گرم", "گل برای گل🌹", "قلبمی ستون❤️", "خاک پاتم مشتی", "چاکرم", "مخلصم", "عاشقتونم😍", "دیوونه ی دوست داشتنی😍", "چشامی😍", "عشقی❤️", "حال کردم باهاتون", "ما اینیم دیگه😎", "تخصصم همینه", "خوشم نیومد", "نیازی نبود ها"]
  },
  "msg_quick": {
    title: "واکنش سریع",
    price: 61,
    messages: ["آره", "نه", "منتظرم", "پارت میکنم", "اندکی صبر!", "شرمسارم😔", "چرا انقدر دیر؟", "بس کن", "ساکت!🤫", "ساکت شو", "بگیر بشین سر جات", "اوه نه!", "ای وای اشتباه شد", "جدی؟!", "پیوی میبینمت😉", "خیلی راحت بود"]
  }
};
const $ = id => document.getElementById(id);
/* آیتم ۴۰: نقشه‌ی جانشینی یک بار ساخته می‌شود. پیش از این به ازای هر کاراکترِ فراری
   یک شیء تازه ساخته می‌شد - و این تابع برای هر نام، هر متن و هر نشانیِ هر پیام صدا
   زده می‌شود. */
const _ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/* آیتم ۴۰: همین‌طور نقشه‌ی رقم‌های فارسی، که پیش از این در هر صدا زدنِ faDigits از نو
   ساخته می‌شد. جایش اینجاست نه کنارِ خودِ تابع: تابع پایینِ فایل است و یک const تا اجرا
   نشدنِ خطش در دسترس نیست، پس بالا آوردنش از هر ترتیبِ صدا زدنی جلوتر می‌ماند. */
const _FA_D = ['۰','۱','۲','۳','۴','۵','۶','۷','۸','۹'];
function escapeHtml(s) {
  if (!s) return '';
  return String(s).replace(/[&<>"']/g, m => _ESC[m]);
}
/* An Iranian keyboard produces Persian digits, and they are indistinguishable from ASCII ones to
   the person typing - so a phone field is normalised before it is validated or sent, rather than
   rejecting a number that looks perfectly correct on screen. */
function phoneDigits(s) {
  const fa = '۰۱۲۳۴۵۶۷۸۹';
  const ar = '٠١٢٣٤٥٦٧٨٩';
  let out = '';
  for (const ch of String(s == null ? '' : s)) {
    let i = fa.indexOf(ch);
    if (i < 0) i = ar.indexOf(ch);
    if (i >= 0) out += String(i);
    else if (ch >= '0' && ch <= '9') out += ch;
  }
  return out;
}
window.phoneDigits = phoneDigits;
/* Item 18: a URL inside a message renders as a blue, tappable link, and @mentions stay tappable
   too. Both happen in ONE regex pass so neither can rewrite the other's output: a URL match
   swallows any @ inside it (userinfo, or a /@handle path), and the scan never revisits text it
   has already replaced. Input MUST already be HTML-escaped.
   A scheme-less domain is only accepted for a shortlist of TLDs, and only when the TLD ends the
   word or is followed by a path - anything wider starts turning ordinary Persian sentences that
   happen to contain a dot, or a filename like client.js, into links. */
const LINK_RE = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+|(?:[A-Za-z0-9-]{1,63}\.)+(?:com|ir|net|org|me|io|co|info|app|dev|tv|xyz|shop|site|online|ly|to|ai)(?:\/[^\s<>"']*|(?![A-Za-z0-9-])))|@([A-Za-z0-9_؀-ۿ]{2,30})/g;
/* A link at the end of a sentence must not swallow the full stop, and a quote or bracket written
   around it must not end up inside the href - so trailing punctuation and trailing HTML entities
   are peeled off the match and re-emitted after the anchor. */
function trimLinkTail(u) {
  let tail = '';
  for (;;) {
    const ent = /(&(?:amp|quot|#39|lt|gt|nbsp);)$/.exec(u);
    if (ent) { tail = ent[1] + tail; u = u.slice(0, -ent[1].length); continue; }
    const p = /[.,!?:;؛،؟)\]}»«…]$/.exec(u);
    if (p) { tail = p[0] + tail; u = u.slice(0, -1); continue; }
    break;
  }
  return [u, tail];
}
function linkifyText(escapedText) {
  if (!escapedText) return '';
  return String(escapedText).replace(LINK_RE, (m, url, name) => {
    if (url) {
      const [clean, tail] = trimLinkTail(url);
      if (!clean) return m;
      const href = /^https?:\/\//i.test(clean) ? clean : 'https://' + clean;
      return '<a class="msg-link" href="' + href + '" target="_blank" rel="noopener noreferrer"' +
        ' onclick="event.stopPropagation(); return openExternalLink(this.href);">' + clean + '</a>' + tail;
    }
    const safe = name.replace(/'/g, '');
    const me = window.currentUser && String(currentUser.username || '').toLowerCase() === name.toLowerCase() ? ' me' : '';
    return '<span class="mention' + me + '" onclick="event.stopPropagation(); openMentionPV(\'' + safe + '\')">@' + name + '</span>';
  });
}
// Kept under the old name so any remaining caller keeps its mentions.
const linkifyMentions = linkifyText;
window.linkifyText = linkifyText;
/* The game runs in an Android WebView, where target=_blank is only honoured if the host turned on
   multiple windows. window.open is the idiom the announcement overlay already uses; when it is
   refused the address is copied to the clipboard instead, so it is never simply swallowed. */
window.openExternalLink = url => {
  try {
    const link = new URL(url, location.href), id = link.searchParams.get('story');
    if (link.origin === location.origin && /^\/game\/?$/i.test(link.pathname) && /^[a-f0-9]{32}$/.test(id || '')) {
      window.BBFriendStories?.openLink(id); return false;
    }
  } catch (_) {}
  if (!url) return false;
  try {
    const w = window.open(url, '_blank');
    if (w) return false;
  } catch (_unused) {}
  try { copyTextToClipboard(url); } catch (_unused) { toast('لینک باز نشد', 'error'); }
  return false;
};
// Open the PV for a mentioned username (closes any open dialogs first).
window.openMentionPV = username => {
  if (!username) return;
  try {
    closeProfileDialog && closeProfileDialog();
  } catch (_unused) {}
  enterPM(username);
};

// ============ اعلان‌های گفتگو ============
let _chatNoticeTimer = null;
function showChatNoticeBanner(p) {
  if (!p || !p.messageId) return;
  let el = $('mention-banner');
  if (!el) {
    el = document.createElement('div');
    el.id = 'mention-banner';
    el.className = 'mention-banner';
    document.body.appendChild(el);
  }
  const av = p.avatar
    ? '<img src="' + escapeAttr(p.avatar) + '" alt="">'
    : '<span>' + escapeHtml(String(p.from || '?').charAt(0).toUpperCase()) + '</span>';
  el.innerHTML = '<button class="mb-open" type="button">' +
    '<span class="mb-av" aria-hidden="true">' + av + '</span>' +
    '<span class="mb-txt">' +
      '<span class="mb-title">' + escapeHtml(p.title || `${p.from || ''} به شما اشاره کرد`) + '</span>' +
      '<span class="mb-sub">' + escapeHtml(p.roomName || 'چت روم') + ' • ' + escapeHtml(p.preview || '') + '</span>' +
    '</span></button>' +
    '<button class="mb-x" type="button" aria-label="بستن">✕</button>';
  el.querySelector('.mb-x').onclick = hideChatNoticeBanner;
  el.querySelector('.mb-open').onclick = () => { hideChatNoticeBanner(); jumpToMention(p.roomId, p.messageId); };
  clearTimeout(_chatNoticeTimer);
  _chatNoticeTimer = setTimeout(hideChatNoticeBanner, 6000);
  requestAnimationFrame(() => { if (_chatNoticeTimer) el.classList.add('show'); });
}
function hideChatNoticeBanner() {
  clearTimeout(_chatNoticeTimer);
  _chatNoticeTimer = null;
  $('mention-banner')?.classList.remove('show');
}
// Opening the right room is the tricky half: the id says which of the three rooms it is, and
// history arrives asynchronously, so poll briefly until the message node exists.
function jumpToMention(roomId, messageId) {
  if (!/^[A-Za-z0-9_-]+$/.test(String(messageId || ''))) return;
  if (roomId?.startsWith('pm:')) {
    const peer = roomId.slice(3);
    if (chatState.inChatroom && chatState.type === 'pm' && chatState.partner === peer) return jumpWithinChat(messageId);
    goto('chats');
    enterPM(peer,true).then(() => { if (chatState.partner === peer && chatState.inChatroom) jumpWithinChat(messageId); });
    return;
  }
  const open = chatState.inChatroom && chatState.type === 'room' && currentRoom && currentRoom.id === roomId;
  if (!open) {
    const type = roomId === 'public' ? 'public'
      : roomId === OFFICIAL_ROOM_ID ? 'official'
      : String(roomId || '').startsWith('p_') ? 'province' : findRoom(roomId)?.id;
    if (!type) return toast('این چت روم در دسترس نیست', 'error');
    if (type === 'province' && roomId !== 'p_' + (currentUser.province || 'tehran'))
      return toast('این پیام در چت روم استان دیگری است', 'error');
    goto('chats');
    enterRoom(type);
  }
  if (roomHistoryWindow.name === roomId) jumpWithinChat(messageId);
}
window.jumpToMention = jumpToMention;
// Copy arbitrary text to clipboard with a toast.
window.copyTextToClipboard = async text => {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast('کپی شد', 'success');
  } catch (_unused2) {
    toast('خطا در کپی', 'error');
  }
};
// Copy a message's text by id (looks it up in the current room or PM).
window.copyMessageById = msgId => {
  let msg = null;
  if (chatState.type === 'pm' && chatState.partner && pmMessages[chatState.partner]) {
    msg = pmMessages[chatState.partner].find(x => x.id === msgId);
  } else if (currentRoom && allMessages[currentRoom.id]) {
    msg = allMessages[currentRoom.id].find(x => x.id === msgId);
  }
  const txt = msg ? msg.content !== undefined ? msg.content : msg.text : '';
  if (txt) copyTextToClipboard(txt);
};
/* In-game notifications carry a close control now: the text sits in its own span
   and an X button beside it hides the toast at once and cancels the pending
   auto-hide, so a notice that lands mid-round can be pushed out of the way instead
   of waiting it out. The signature is unchanged, so every existing caller is fine. */
/* آیتم ۲ (دستهٔ چهارم): «موقع وارد کردن شماره که میره صفحه ثبت نام توست سبز در
   بالای صفحه گیر میکنه».
   ریشه‌اش این بود که پنهان شدنِ توست فقط به دو چیزِ شکننده تکیه داشت: یک
   setTimeoutِ تنها - چون hideToast() هیچ‌جای کد صدا زده نمیشد و دکمهٔ × تنها راهِ
   دستیِ بستنش بود - و یک transition روی visibility با ۰٫۳ ثانیه تأخیر. در WebView
   اندروید هر دو شکست میخورند: وقتی اپ به پس‌زمینه میرود تایمر throttle میشود و
   دقیقه‌ها دیرتر برمیگردد؛ و transitionِ visibility اگر دقیقاً در همان لحظه‌ای
   برنامهریزی شود که displayِ صفحهٔ ورود/ثبتنام عوض میشود گاهی اصلاً run نمیشود.
   آنوقت عنصر opacity:0 دارد ولی visibility:visible میماند، یعنی دیده نمیشود اما
   دکمهٔ بستنش (که عمداً pointer-events:auto دارد تا توستِ روی صفحهٔ بازی مزاحمِ
   ضربه نشود) یک هدفِ نامرئیِ ۲۲ پیکسلی میسازد که ضربه‌های بالای صفحه را
   میبلعد. تجربهٔ کاربری‌اش دقیقاً همان «گیر کردن» است.
   پس چهار لایهٔ مستقل گذاشتیم که هیچ‌کدام به سالم بودنِ دیگری وابسته نیست:
   ۱. قفلِ سختِ inline. style بر هر قانونِ stylesheet بدون !important غلبه دارد و
      برای اعمال شدن به هیچ transition نیاز ندارد.
   ۲. مهلتِ مطلق با Date.now که در visibilitychange بازبینی میشود؛ تایمرِ
      throttleشده دیگر نمیتواند توست را روی صفحه نگه دارد.
   ۳. خوددرمانی در ابتدای هر فراخوانیِ toast(): هر stateِ مانده از قبل صفر میشود.
   ۴. hideToast() در هر جابه‌جایی بین صفحه‌های ورود/ثبتنام و در onLoginSuccess،
      تا توستِ یک صفحه هرگز روی صفحهٔ بعد نماند.
   چرا inline و نه !important در CSS؟ چون !important در stylesheet راهِ «توستِ
   نشانده» را هم میبندد؛ inline اما فقط همان لحظه‌ای دستِ ما را میگیرد که خودمان
   تصمیم به پنهان کردن گرفتهایم. */
let _toastTimer = null;
let _toastLockTimer = null;   // قفلِ سخت را بعد از پایانِ انیمیشنِ خروج میگذارد
let _toastUntil = 0;          // مهلتِ مطلقِ پنهان شدن (Date.now)؛ صفر = توستِ زنده نیست
const TOAST_LIFE = 2500;
const TOAST_EXIT = 400;       // همان .3sِ transformِ خروج به‌علاوهٔ کمی حاشیه

/* لایهٔ ۱: قفلِ سخت. این سه مقدار همان سه چیزی‌اند که stateِ پنهانِ .toast در CSS
   تعریف میکند، پس توستِ بستهشده با قفلِ inline و با stateِ کلاسی مو نمی‌زند و
   هیچ پرشی دیده نمیشود. */
function _toastLock(t) {
  t.style.visibility = 'hidden';
  t.style.opacity = '0';
  t.style.pointerEvents = 'none';
}
function _toastUnlock(t) {
  t.style.visibility = '';
  t.style.opacity = '';
  t.style.pointerEvents = '';
}
function hideToast() {
  const t = $('toast');
  clearTimeout(_toastTimer); _toastTimer = null;
  clearTimeout(_toastLockTimer); _toastLockTimer = null;
  _toastUntil = 0;
  if (!t) return;
  t.classList.remove('show');
  _toastLock(t);
}
window.hideToast = hideToast;
/* لایهٔ ۲: اگر WebView از پس‌زمینه برگشت و مهلت گذشته بود، توست را ببند. این همان
   لایه‌ای است که تایمرِ throttleشده را بی‌اثر میکند - بازگشت به پیش‌زمینه خودش یک
   رویدادِ مطمئن است، پس منتظرِ تایمرِ مشکوک نمی‌مانیم. */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && _toastUntil && Date.now() > _toastUntil) hideToast();
});
function toast(msg, type = 'success') {
  /* A user who turned floating notifications off still needs to see failures, so the
     preference only silences the chatter. */
  if (type !== 'error' && typeof gamePref === 'function' && !gamePref('toasts')) return;
  const t = $('toast');
  if (!t) return;
  let body = t.querySelector('.toast-text');
  if (!body) {
    t.innerHTML = '<span class="toast-text"></span>' +
      '<button type="button" class="toast-close" aria-label="بستن" onclick="hideToast()">' +
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round">' +
      '<path d="M6 6l12 12M18 6L6 18"/></svg></button>';
    body = t.querySelector('.toast-text');
  }
  body.innerText = msg;
  /* لایهٔ ۳: پیش از نمایش، هر چیزِ مانده را پاک کن. بدونِ این، اگر فراخوانیِ قبلی به
     هر دلیلی توست را نشانده نگه داشته باشد، توستِ تازه روی همان stateِ خراب سوار
     میشود و دو پیام روی هم انبار می‌شوند. */
  clearTimeout(_toastTimer);
  clearTimeout(_toastLockTimer);
  t.classList.remove('show');
  _toastLock(t);
  void t.offsetWidth;   // reflowِ عمدی: تا ورود از حالتِ پنهان animate شود نه از هیچ
  t.className = 'toast show ' + (type === 'error' ? 'error' : '');
  _toastUnlock(t);
  _toastUntil = Date.now() + TOAST_LIFE;
  _toastTimer = setTimeout(() => {
    _toastTimer = null;
    t.classList.remove('show');
    /* قفلِ سخت را فوراً نمیگذاریم، وگرنه انیمیشنِ نرمِ خروج اصلاً دیده نمیشود و
       توست یکدفعه غیب میشود. به اندازهٔ مدتِ خروج صبر میکنیم؛ اگر در این فاصله
       توستِ تازه‌ای آمده باشد _toastUntil عوض شده و ما دست به چیزی نمیزنیم. */
    const until = _toastUntil;
    _toastLockTimer = setTimeout(() => {
      _toastLockTimer = null;
      if (_toastUntil === until) _toastLock(t);
    }, TOAST_EXIT);
  }, TOAST_LIFE);
}

// === Announcements (info=blue, update=green, ad=yellow, warning=red) ===
const _seenAnnouncements = new Set();
/* دستهٔ هشتم: «باشه» یعنی این اعلان دیگر هرگز نشان داده نشود (ماندگار در localStorage)،
   در برابرِ «پنهان کردن» که فقط این نشست را می‌بندد و دفعهٔ بعدِ ورود به بازی دوباره می‌آید.
   اعلانِ اجباری (mandatory) هرگز ماندگار بسته نمی‌شود — باید هر بار دیده و تأیید شود. */
const _ANNOUNCE_DISMISS_KEY = 'bb_dismissed_announcements';
function _announceDismissedPerm(id) {
  if (!id) return false;
  try {
    const arr = JSON.parse(localStorage.getItem(_ANNOUNCE_DISMISS_KEY) || '[]');
    return Array.isArray(arr) && arr.indexOf(id) !== -1;
  } catch (e) { return false; }
}
window.dismissAnnounce = function (btn, id, perm) {
  if (perm && id) {
    try {
      let arr = JSON.parse(localStorage.getItem(_ANNOUNCE_DISMISS_KEY) || '[]');
      if (!Array.isArray(arr)) arr = [];
      if (arr.indexOf(id) === -1) { arr.push(id); localStorage.setItem(_ANNOUNCE_DISMISS_KEY, JSON.stringify(arr.slice(-500))); }
    } catch (e) { /* localStorage پر/مسدود — همان بستنِ نشستی */ }
  }
  const ov = btn && btn.closest ? btn.closest('.announce-overlay') : null;
  if (ov) ov.remove();
  document.body.classList.remove('announce-lock');
};
/* دیالوگ هدیهٔ ۲۰۰ بلک جم: کارتِ تصویری با شخصیت پسر و دخترِ بنر یلدایی؛ متن هدیه داخل
   همان کادر خالیِ تصویر (جایی که دست‌هایشان روی آن است) نوشته می‌شود و فقط با «باشه» بسته می‌شود. */
function showGemsGiftDialog(p = {}) {
  const old = document.getElementById('gems-gift-dialog');
  if (old) old.remove();
  const msg = p.message || '200 بلک جم از طرف مدیریت بازی واریز شد برای شروع تورنمنت تون خیلی هم ناقابله';
  const el = document.createElement('div');
  el.id = 'gems-gift-dialog';
  el.className = 'gift200-overlay';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', 'هدیه مدیریت');
  el.innerHTML =
    '<div class="gift200-card">' +
      '<div class="gift200-art">' +
        '<img src="/cdn/yalda-hero-v2.webp" alt="" onerror="this.style.display=\'none\'">' +
        '<div class="gift200-frame">' +
          '<div class="gift200-badge">🎁 هدیه مدیریت</div>' +
          '<div class="gift200-text">' + escapeHtml(msg) + '</div>' +
          '<button type="button" class="gift200-ok" onclick="dismissGemsGiftDialog()">باشه</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  document.body.appendChild(el);
}
function dismissGemsGiftDialog() {
  const el = document.getElementById('gems-gift-dialog');
  if (el) el.remove();
}
window.showGemsGiftDialog = showGemsGiftDialog;
window.dismissGemsGiftDialog = dismissGemsGiftDialog;
/* === دیالوگ جایزهٔ تورنمنت یلدایی (نسخهٔ ۲.۹۶.۰) ===
   سه نفر اول لیدربورد یلدایی با ورود به اپ کارت تبریک (رتبه/امتیاز/تعداد برد + جایزه) را
   یک بار می‌بینند؛ با «دریافت» سرور بلک‌کوین و ست ۳ گیفت زمستانیِ ارتقایافته را یک‌بارمصرف
   واریز می‌کند. اگر دیالوگ هدیهٔ ۲۰۰ جم باز باشد، تا بسته‌شدن آن صبر می‌کند تا روی هم نیفتند. */
function _yprzEsc(v) {
  return String(v == null ? '' : v).replace(/[&"<>]/g, c => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' }[c]));
}
function showYaldaPrizeDialog(prize) {
  if (!prize || prize.claimed) return;
  if (document.getElementById('yalda-prize-dialog')) return;
  const old = document.getElementById('gems-gift-dialog');
  if (old) old.remove();
  const fa = n => (typeof faDigits === 'function' ? faDigits(String(n)) : String(n));
  const fmt = n => { try { return Number(n).toLocaleString('fa-IR'); } catch (_) { return String(n); } };
  const rank = Number(prize.rank) || 0;
  const rankWord = rank === 1 ? 'اول' : rank === 2 ? 'دوم' : rank === 3 ? 'سوم' : ('رتبهٔ ' + fa(rank));
  const gifts = Array.isArray(prize.gifts) ? prize.gifts : [];
  const giftHtml = gifts.map(g =>
    '<div class="yprz-gift"><img src="' + _yprzEsc(g.png || '') + '" alt="" onerror="this.style.visibility=\'hidden\'"><span>' + escapeHtml(g.title || '') + '</span></div>'
  ).join('');
  const el = document.createElement('div');
  el.id = 'yalda-prize-dialog';
  el.className = 'yprz-overlay';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', 'جایزهٔ تورنمنت یلدایی');
  el.innerHTML = '<div class="yprz-card">' +
    '<div class="yprz-emoji">🏆🎉</div>' +
    '<h3 class="yprz-title">تبریک! جایزهٔ تورنمنت یلدایی</h3>' +
    '<p class="yprz-sub">شما در لیدربورد تورنمنت شب یلدایی به رتبهٔ <b>' + rankWord + '</b> رسیدید و جایزه‌تان آماده است.</p>' +
    '<div class="yprz-stats">' +
      '<div class="yprz-stat"><b>' + fa(prize.rank || 0) + '</b><span>رتبه</span></div>' +
      '<div class="yprz-stat"><b>' + fmt(prize.trophies || 0) + '</b><span>امتیاز</span></div>' +
      '<div class="yprz-stat"><b>' + fmt(prize.wins || 0) + '</b><span>تعداد برد</span></div>' +
    '</div>' +
    '<div class="yprz-prize">🪙 ' + fmt(prize.coins || 0) + ' بلک کوین' +
      (gifts.length ? '<div class="yprz-gifts">' + giftHtml + '</div><small>ست ' + fa(gifts.length) + ' گیفت زمستانی</small>' : '') +
    '</div>' +
    '<button type="button" class="yprz-btn" id="yalda-prize-claim">دریافت جایزه</button>' +
  '</div>';
  document.body.appendChild(el);
  const btn = el.querySelector('#yalda-prize-claim');
  btn.onclick = async () => {
    btn.disabled = true; btn.textContent = 'در حال دریافت…';
    try {
      const res = await fetch('/api/yalda/prize/claim', { method: 'POST', headers: { 'Authorization': 'Bearer ' + authToken } });
      const d = await res.json();
      if (!d.success) {
        if (d.alreadyClaimed) { el.remove(); if (typeof loadMyGifts === 'function') loadMyGifts().catch(() => {}); return; }
        toast(d.error || 'دریافت جایزه ناموفق بود', 'error');
        btn.disabled = false; btn.textContent = 'دریافت جایزه'; return;
      }
      if (currentUser && typeof d.newCoins === 'number') {
        currentUser.coins = d.newCoins;
        if (typeof updateShopHud === 'function') updateShopHud();
      }
      el.remove();
      toast('🎉 جایزهٔ شما واریز شد: ' + fmt(d.coins || 0) + ' بلک کوین و ست گیفت زمستانی', 'success');
      if (typeof loadMyGifts === 'function') loadMyGifts().catch(() => {});
    } catch (_) {
      toast('خطای شبکه در دریافت جایزه', 'error');
      btn.disabled = false; btn.textContent = 'دریافت جایزه';
    }
  };
}
window.showYaldaPrizeDialog = showYaldaPrizeDialog;
async function checkYaldaPrize(tries = 0) {
  if (!authToken) return;
  if (document.getElementById('gems-gift-dialog') || document.getElementById('yalda-prize-dialog')) {
    if (tries < 300) setTimeout(() => checkYaldaPrize(tries + 1), 1000);
    return;
  }
  try {
    const r = await fetch('/api/yalda/prize', { headers: { 'Authorization': 'Bearer ' + authToken }, cache: 'no-store' });
    const d = await r.json();
    if (d && d.success && d.prize && !d.prize.claimed) showYaldaPrizeDialog(d.prize);
  } catch (_) {}
}
window.checkYaldaPrize = checkYaldaPrize;
function showAnnouncement(a, force = false) {
  if (!a) return;
  const cfg = a.config || {};
  const isMandatory = !!cfg.mandatory;
  // «باشه» قبلاً زده شده و اجباری نیست → دیگر نشان نده (هم مسیرِ ورود هم هر صداکنندهٔ دیگر).
  if (!force && !isMandatory && _announceDismissedPerm(a.id)) return;
  if (!force && _seenAnnouncements.has(a.id)) return;
  _seenAnnouncements.add(a.id);
  const kindColors = {
    info: {
      c1: '#3b82f6',
      c2: '#1d4ed8',
      icon: 'ℹ️',
      label: 'اطلاعیه'
    },
    update: {
      c1: '#22c55e',
      c2: '#15803d',
      icon: '🆕',
      label: 'بروزرسانی'
    },
    ad: {
      c1: '#fbbf24',
      c2: '#d97706',
      icon: '📢',
      label: 'تبلیغ'
    },
    warning: {
      c1: '#f87171',
      c2: '#dc2626',
      icon: '⚠️',
      label: 'هشدار'
    },
    gift: {
      c1: '#f59e0b',
      c2: '#7c2d12',
      icon: '🎁',
      label: 'هدیه مدیریت'
    }
  };
  const k = kindColors[a.kind] || kindColors.info;
  const single = !!cfg.single;
  const idJs = escapeHtml(String(a.id || ''));
  const el = document.createElement('div');
  el.className = 'announce-overlay';
  if (isMandatory) el.style.pointerEvents = 'auto'; // backdrop click does nothing (no listener bound to it) — dialog only closes via its own buttons
  // Build buttons
  let btnsHtml = '';
  const hasButtons = Array.isArray(cfg.buttons) && cfg.buttons.length;
  const customBtns = hasButtons ? cfg.buttons.map(b => {
    const t = escapeHtml(b.text || '');
    if (b.url) {
      return `<a class="announce-action-btn" href="${escapeHtml(b.url)}" target="_blank" rel="noopener" onclick="dismissAnnounce(this,'${idJs}',false)">${t}</a>`;
    }
    return `<button class="announce-action-btn" onclick="dismissAnnounce(this,'${idJs}',false)">${t}</button>`;
  }).join('') : '';
  if (single) {
    // دیالوگ تک‌دکمه‌ای (هدیهٔ مدیریت): فقط یک «باشه»؛ بدون بستنِ ماندگار و بدون دکمهٔ اضافه.
    btnsHtml = '<div class="announce-btns">' +
      (customBtns || `<button class="announce-action-btn" onclick="dismissAnnounce(this,'${idJs}',false)">باشه</button>`) +
      '</div>';
  } else if (isMandatory) {
    // اجباری: دکمه‌های سفارشی اگر بود، وگرنه یک «متوجه شدم». هیچ بستنِ ماندگاری نیست.
    btnsHtml = '<div class="announce-btns">' +
      (customBtns || `<button class="announce-action-btn" onclick="dismissAnnounce(this,'${idJs}',false)">متوجه شدم</button>`) +
      '</div>';
  } else {
    // اختیاری: «باشه» (ماندگار — دیگر نشان داده نشود) + «پنهان کردن» (فقط این نشست).
    btnsHtml = '<div class="announce-btns">' + customBtns +
      `<button class="announce-action-btn" onclick="dismissAnnounce(this,'${idJs}',true)">باشه</button>` +
      `<button class="announce-action-btn ghost" onclick="dismissAnnounce(this,'${idJs}',false)">پنهان کردن</button>` +
      '</div>';
  }
  // دکمهٔ ضربدرِ گوشه: برای اجباری و hideClose پنهان است؛ برای اختیاری معادلِ «پنهان کردن» (نشستی).
  const closeBtn = (cfg.hideClose || isMandatory || single)
    ? ''
    : `<button class="announce-close" aria-label="بستن" onclick="dismissAnnounce(this,'${idJs}',false)"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg><span>پنهان</span></button>`;
  // Whole-card clickable as a link?
  const cardClick = (cfg.clickable && cfg.link)
    ? ` onclick="window.open('${escapeHtml(cfg.link)}','_blank'); dismissAnnounce(this,'${idJs}',false);" style="cursor:pointer;"`
    : '';
  const mandatoryTag = isMandatory ? `<div class="announce-mandatory-tag">⛔ نیازمند تایید</div>` : '';
  el.innerHTML = `
    <div class="announce-card-3d" style="background:linear-gradient(160deg, ${k.c1}, ${k.c2});">
      <div class="announce-inner"${cardClick}>
        <div class="announce-badge">${k.icon} ${k.label}</div>
        ${mandatoryTag}
        <div class="announce-title">${escapeHtml(a.title)}</div>
        ${a.body ? `<div class="announce-body">${escapeHtml(a.body)}</div>` : ''}
      </div>
      ${btnsHtml}
      ${closeBtn}
    </div>`;
  if (isMandatory) document.body.classList.add('announce-lock'); // CSS below locks page scroll while shown
  document.body.appendChild(el);
}
async function loadAnnouncements() {
  try {
    const r = await fetch('/api/announcements', {
      headers: {
        Authorization: 'Bearer ' + authToken
      }
    });
    const d = await r.json();
    if (d.success && d.list && d.list.length) {
      // جدیدترین اعلانِ «باشه»‌نخوردهٔ غیراجباری را نشان بده (اجباری‌ها همیشه می‌آیند).
      const next = d.list.find(x => x && (((x.config && x.config.mandatory)) || !_announceDismissedPerm(x.id)));
      if (next) showAnnouncement(next);
    }
  } catch (_unused3) {}
}
window.showAnnouncement = showAnnouncement;
function badgeSvg(b) {
  if (!b) return '';
  /* Item 22: the verified mark is the blue tick artwork everywhere it appears, not the old
     green SVG star. If the image 404s a plain tick stands in, so a verified account never
     silently loses its mark. */
  /* آیتم ۲۹: سرور می‌تواند نشانِ ترکیبی بفرستد («senior+verified») تا اگر حسابی هم نقش
     پرسنلی دارد و هم پرسنل به او تیک تأیید داده‌اند، هر دو نشان دیده شود.
     آیتم ۳۰: نشان پرمیوم حذف شده است؛ اگر از پاسخِ کش‌شده‌ی نسخه‌ی قبل هم برسد چیزی نمی‌کشد. */
  if (String(b).indexOf('+') !== -1) return String(b).split('+').map(x => badgeSvg(x)).join('');
  if (b === 'premium') return '';
  if (b === 'verified') {
    return '<img class="role-badge verified-img" src="' + VERIFIED_TICK + '" alt="✓" ' +
      'onerror="this.replaceWith(Object.assign(document.createElement(&quot;span&quot;),' +
      '{className:&quot;verified-fb&quot;,textContent:&quot;✓&quot;}))">';
  }
  return `<svg class="role-badge"><use href="#badge-${b}"></use></svg>`;
}
window.badgeSvg = badgeSvg;
/* آیتم ۶ (دستهٔ سیزدهم): «اگه کاربر پرمیوم بود بتونه گیفت رو اعمال کنه مثل تلگرام یعنی بیاد
   جلوی یوزرنیمش». نشانِ گیفتِ کوچک جلوی نام. عمداً png/اموجیِ ثابت است و هرگز لاتی نمی‌سازد
   (قیدِ بهینه‌سازیِ همین دسته: کنارِ هر نام در چت/پروفایل نباید پخش‌کنندهٔ سنگین ساخته شود).
   داده از سرور می‌آید (u.giftBadge)، نه تستِ نقش. */
function giftBadgeHtml(u) {
  const gb = u && u.giftBadge;
  if (!gb) return '';
  const image = gb.png ? `<img src="${escapeAttr(gb.png)}" width="20" height="20" alt="" decoding="async" onerror="this.remove()">` : '';
  return `<span class="name-gift-badge" title="${escapeAttr(gb.title || '')}" aria-hidden="true">${image}<span>${escapeHtml(gb.emoji || '🎁')}</span></span>`;
}
window.giftBadgeHtml = giftBadgeHtml;
/* دستهٔ بیست‌ودوم: تگِ هویتِ دلخواه (متن+رنگ) که سازنده از پنل می‌گذارد — حالا «مثل بقیهٔ تگ‌ها
   کنار تگ‌های دیگر» یعنی یک کارتِ .profile-tag در ردیفِ تگ‌های پروفایل، نه متنِ محضِ کنار نام.
   رنگ از سرور می‌آید و با _safeCssColor سبک‌سنجی می‌شود؛ رنگِ خالی به طلاییِ پیش‌فرض می‌رسد. */
function customTagHtml(u) {
  const t = u && u.customTag;
  if (!t || !t.text) return '';
  const col = _safeCssColor(t.color) || '#ffd54f';
  return `<span class="profile-tag custom-tag" style="background:${col}1f;border-color:${col};color:${col}">${escapeHtml(t.text)}</span>`;
}
window.customTagHtml = customTagHtml;
/* آیتم ۲ (دستهٔ چهاردهم): «اگر پرسنلی تا وقتی گیفت جلوی اسمش بود نشان دیگری جز گیفت جلوی اسمش نشان
   داده نشود». تشخیصِ پرسنل از روی نقشِ سرور (نه تستِ نام)؛ همان چهار نقشِ isStaff(). کاربرِ تیک‌دارِ
   غیرپرسنل مشمول نیست، پس تیکش می‌ماند. */
function _isStaffRole(role) {
  return role === 'creator' || role === 'senior' || role === 'moderator' || role === 'support';
}
window._isStaffRole = _isStaffRole;
/* نشان‌های جلوی نام = [نشانِ نقش/سفارشی] + [گیفت]. اگر کاربر پرسنل باشد و گیفتِ اعمال‌شده داشته باشد،
   نشانِ دیگر حذف و فقط گیفت می‌ماند (خواستهٔ آیتم ۲). ترتیب و فاصلهٔ قبلی حفظ می‌شود چون فاصله را
   خودِ آرگومانِ otherBadge می‌آورد، پس در حالتِ فقط-گیفت فاصلهٔ سرگردان نمی‌ماند. */
function nameMarksHtml(u, otherBadgeHtml) {
  const gift = giftBadgeHtml(u);
  const staff = _isStaffRole(u?.role);
  const verified = u?.isVerified || String(u?.badge || '').split('+').includes('verified');
  const custom = u?.customBadge ? `<img class="custom-badge" src="${escapeAttr(u.customBadge)}" alt="">` : '';
  if (staff) return (custom || badgeSvg(u.role)) + (u.preferVerification && verified ? '' : gift);
  if (gift && verified) return u.preferVerification ? badgeSvg('verified') : gift;
  return (custom || otherBadgeHtml || '') + gift;
}
window.nameMarksHtml = nameMarksHtml;
window.toggleNameBadgePreference = async button => {
  if (!currentUser || button.disabled) return;
  button.disabled = true;
  try {
    const result = await modApi('/api/profile/name-badge','POST',{preferVerification:!currentUser.preferVerification});
    if (result?.user) { currentUser = {...currentUser,...result.user}; updateUserUI(); }
  } finally { button.disabled = false; }
};
/* آیتم ۳ (دستهٔ چهاردهم): «وقتی گیفتی اعمال میشه بک‌گراندِ اون که از بک‌دراپ و رنگه … جایگزینِ کاور بشه».
   رنگ‌ها از سرور (giftCollectible → bg.c/bg.e) به‌صورتِ #hex می‌آیند و مستقیم داخلِ inline-style/‏--cov
   می‌نشینند، پس قبلِ تزریق سبک‌سنجی می‌شوند تا مقدارِ مسموم به CSS نرود. الگوی گرادیان دقیقاً همانِ
   giftCardHtml است تا حباب/بنر با کارتِ گیفت یک‌شکل شود. */
function _safeCssColor(c) {
  if (typeof c !== 'string') return '';
  const s = c.trim();
  return /^#[0-9A-Fa-f]{3,8}$/.test(s) || /^rgba?\([0-9.,\s]{1,40}\)$/.test(s) ? s : '';
}
window._safeCssColor = _safeCssColor;
/* آیتم ۱۷ (دستهٔ هفدهم): «فقط روی کاور و کادر پیام‌ها نمایش داده بشه هم». نشانیِ نمادِ نقش‌مایه از
   سرور در bg.sym می‌آید و داخلِ url("…")ی CSS می‌نشیند، پس سخت‌گیرانه سبک‌سنجی می‌شود: فقط httpsِ
   مطلق که به .png ختم شود و کوتیشن/بک‌اسلش/پرانتز/فاصله نداشته باشد (درصدرمزگذاریِ encodeURIComponent
   با % مجاز است). این جلوی نشتِ مقدارِ مسموم به background را می‌گیرد. */
function _safeCssUrl(u) {
  if (typeof u !== 'string') return '';
  return /^https:\/\/[A-Za-z0-9._~:\/%-]{1,200}\.png$/i.test(u) ? u : '';
}
window._safeCssUrl = _safeCssUrl;
/* #rrggbb یا #rgb را به {r,g,b} می‌شکند تا پرده‌ای هم‌رنگِ بک‌دراپ برای کم‌رنگ‌کردنِ نمادِ کاشی‌شده بسازیم. */
function _hexToRgb(h) {
  if (typeof h !== 'string') return null;
  var s = h.trim().replace(/^#/, '');
  if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  if (!/^[0-9A-Fa-f]{6}$/.test(s)) return null;
  return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16) };
}
window._hexToRgb = _hexToRgb;
function giftBadgeBgCss(bg, forMessage = false) {
  if (!bg) return '';
  const c = _safeCssColor(bg.c), e = _safeCssColor(bg.e || bg.c);
  if (!c) return '';
  const grad = `radial-gradient(circle at 50% 34%,${c},${e || c})`;
  /* نقش‌مایهٔ کاشی‌شدهٔ نماد روی گرادیان، دقیقاً مثلِ .dp-gift-wm.sym در کارتِ هدیه (۲۲px، کم‌رنگ ~۰٫۱۶).
     چون --cov یک مقدارِ background است و یک لایهٔ تنها opacity ندارد، کم‌رنگی را با پرده‌ای هم‌رنگِ
     بک‌دراپ (~۰٫۸۴) روی لایهٔ نماد می‌سازیم؛ ترتیبِ لایه: پرده(بالا) روی نماد روی گرادیان(پایین). اگر
     نماد/رنگ معتبر نبود به همان گرادیانِ ساده برمی‌گردیم تا چیزی نشکند. */
  const sym = _safeCssUrl(bg.sym);
  const rgb = _hexToRgb(bg.c);
  if (sym && rgb) {
    const scrim = `rgba(${rgb.r},${rgb.g},${rgb.b},${forMessage ? 0.55 : 0.84})`;
    /* آیتم ۱ (دستهٔ هجدهم): «عکس های png که مربوط به پترن ها هستند ... روی کادر پیام هم نمایش
       داده بشه ... و تنها فقط رنگ خالی نباشه». این مقدار هم از راهِ applyCover (setProperty،
       بی‌مشکل) و هم مستقیم داخلِ صفتِ دابل‌کوتِ style="--cov:..."ِ حباب مصرف می‌شود؛ url("...")ِ
       دابل‌کوت آن صفت را می‌شکست و --cov بی‌اعتبار می‌شد، پس حباب به گرادیانِ خالیِ پیش‌فرض
       برمی‌گشت («فقط رنگ»). سینگل‌کوت در هر دو زمینه (JS و صفتِ HTML) سالم است. */
    return `linear-gradient(${scrim},${scrim}),url('${sym}') center/22px 22px repeat,${grad}`;
  }
  return grad;
}
window.giftBadgeBgCss = giftBadgeBgCss;
function paintGiftRim(avatar, gift) {
  if (!avatar) return;
  let ring = avatar.querySelector(':scope > .bb-gift-rim');
  if (!gift) { ring?.remove(); return; }
  if (!ring) {
    ring = document.createElement('span');
    ring.className = 'bb-gift-rim';
    ring.setAttribute('aria-hidden','true');
    avatar.append(ring);
  }
  const start = _safeCssColor(gift.bg?.c) || '#dfb6ff';
  ring.style.borderColor = `${start} ${_safeCssColor(gift.bg?.e) || '#9870e7'}`;
}
function svgIcon(name, size = 16, cls = '') {
  return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><use href="#i-${name}"></use></svg>`;
}
window.svgIcon = svgIcon;

// Custom confirm dialog (replaces window.confirm with styled UI)
function customConfirm(opts) {
  return new Promise(resolve => {
    var _document$getElementB;
    const {
      title = 'تایید',
      message = 'آیا مطمئن هستید؟',
      icon = 'x',
      iconClass = 'red',
      confirmText = 'تایید',
      confirmClass = 'red',
      cancelText = 'انصراف',
      hideCancel = false
    } = opts || (typeof opts === 'string' ? {
      message: opts
    } : {});

    // Remove any existing
    (_document$getElementB = document.getElementById('cc-dialog')) === null || _document$getElementB === void 0 || _document$getElementB.remove();
    const div = document.createElement('div');
    div.id = 'cc-dialog';
    div.className = 'dialog-overlay center active';
    div.innerHTML = `
      <div class="dialog-sheet" style="max-width:380px;">
        <button class="dialog-close-btn" id="cc-close">
          <svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-x"/></svg>
        </button>
        <div class="dialog-header">
          <div class="dialog-header-icon ${iconClass}">
            <svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-${icon}"/></svg>
          </div>
          <div class="dialog-header-title">${escapeHtml(title)}</div>
          <div class="dialog-header-sub" style="font-size:13.5px; margin-top:6px;">${escapeHtml(message)}</div>
        </div>
        <div class="profile-dlg-actions two" style="margin-top:14px;">
          <button class="dialog-btn glass" id="cc-cancel" style="${hideCancel ? 'display:none;' : ''}">${escapeHtml(cancelText)}</button>
          <button class="dialog-btn ${confirmClass}" id="cc-ok">${escapeHtml(confirmText)}</button>
        </div>
      </div>`;
    document.body.appendChild(div);
    const cleanup = () => div.remove();
    const cancelBtn = div.querySelector('#cc-cancel');
    if (cancelBtn) cancelBtn.onclick = () => {
      cleanup();
      resolve(false);
    };
    div.querySelector('#cc-close').onclick = () => {
      cleanup();
      resolve(false);
    };
    div.querySelector('#cc-ok').onclick = () => {
      cleanup();
      resolve(true);
    };
    div.onclick = e => {
      if (e.target === div) {
        cleanup();
        resolve(false);
      }
    };
  });
}
window.customConfirm = customConfirm;
function getInitial(name) {
  return (name || '?')[0].toUpperCase();
}
function leagueLabel(l) {
  return {
    bronze: 'برنزی',
    silver: 'نقره‌ای',
    gold: 'طلایی',
    davinci: 'داوینچی',
    picasso: 'پیکاسو',
    vangogh: 'ونگوگ'
  }[l] || 'برنزی';
}

// League-coloured avatar frames: the higher the cup, the richer the ring.
// Tier names mirror the server's LEAGUE list; anything unknown or missing returns no
// class at all, so the avatar keeps its default frame instead of being labelled bronze.
const LEAGUE_TIERS = ['bronze', 'silver', 'gold', 'davinci', 'vangogh', 'picasso'];
function leagueRingClass(league) {
  return LEAGUE_TIERS.indexOf(league) === -1 ? '' : `league-ring lg-${league}`;
}
// For elements that are reused across renders (the profile dialog avatar) the old tier
// has to come off first, otherwise two rings would fight over the same border.
function applyLeagueRing(el, league) {
  if (!el) return;
  el.classList.remove('league-ring');
  LEAGUE_TIERS.forEach(t => el.classList.remove('lg-' + t));
  const cls = leagueRingClass(league);
  if (cls) cls.split(' ').forEach(c => el.classList.add(c));
}

// ===== Purchased appearance: app themes, profile covers, animated halos (item 12) =====
// A halo is a bought ring that sits outside the league frame so the two can coexist: the
// border still says which cup the account is in, the halo says what its owner paid for.
const HALO_IDS = ['halo_pulse', 'halo_spin', 'halo_ice', 'halo_neon', 'halo_rainbow', 'halo_fire', 'halo_gold',
  // Item 27: ornament halos - the same ring plus a piece that sits above the avatar.
  'halo_flower', 'halo_heart', 'halo_star', 'halo_crown'];
const COVER_IDS = ['cover_ocean', 'cover_sakura', 'cover_flame', 'cover_neon', 'cover_matrix', 'cover_gold', 'cover_royal',
  // Item 26: weather covers.
  'cover_rain', 'cover_snow', 'cover_leaves', 'cover_wind'];
const THEME_IDS = ['theme_midnight', 'theme_aurora', 'theme_forest', 'theme_sunset', 'theme_candy', 'theme_galaxy',
  /* دستهٔ جدید: تم‌های رنگیِ شادِ گلس‌مورفیسم برای بخشِ تنظیمات (جایگزینِ تم‌های عکس‌دار). */ 'theme_vio', 'theme_cyan', 'theme_amber', 'theme_rose'];
function haloClass(h) {
  return HALO_IDS.indexOf(h) === -1 ? '' : 'halo-ring ' + h.replace('halo_', 'hl-');
}
// Reused elements (the big profile avatar) must lose the previous halo first, or two rings stack.
function applyHalo(el, h) {
  if (!el) return;
  el.classList.remove('halo-ring');
  HALO_IDS.forEach(x => el.classList.remove(x.replace('halo_', 'hl-')));
  const cls = haloClass(h);
  if (cls) cls.split(' ').forEach(c => el.classList.add(c));
}
// The app background is a single body attribute so one CSS rule per theme repaints the whole
// shell. Ownership is re-checked here as well, so a lapsed premium stops seeing a paid skin
// as soon as the inventory list shows it was never actually bought.
function applyAppTheme() {
  const t = (currentUser && currentUser.theme) || '';
  const inv = currentUser && currentUser.inventory;
  const known = THEME_IDS.indexOf(t) !== -1;
  // Until the inventory request lands, trust the server's stored choice instead of flashing
  // the default background and repainting a moment later.
  const ok = known && (!Array.isArray(inv) || hasAllUnlocked() || inv.indexOf(t) !== -1);
  if (ok) document.body.setAttribute('data-app-theme', t);
  else document.body.removeAttribute('data-app-theme');
}
window.applyAppTheme = applyAppTheme;
/* Item 36: a cover the staff uploaded is a url, not one of the shop's ids, and it is only ever the
   path this app's own upload endpoint writes. Everything else is refused rather than escaped: this
   value ends up inside a CSS declaration, and a whitelist is the only sanitiser worth trusting there. */
function safeCoverUrl(u) {
  if (typeof u !== 'string') return '';
  /* آیتم ۵ (دستهٔ چهاردهم): «مشکل حذف کاور و اپلود کاور رو هم حل کن برای افراد پرمیوم کاور اپلود
     میکنن اعمال نمیشه». کاورِ آپلودی حالا آدرسِ مطلقِ dl است (https://dl.black-board.ir/uploads/<hex>)
     نه مسیرِ نسبی؛ قبلاً فقط رشتهٔ آغازشونده با /uploads/ پذیرفته می‌شد، پس مطلق‌ها رد و `--cov` ست
     نمی‌شد (اعمال‌نشدن) و ردیفِ «حذفِ کاور» هم که با همین تابع gate است پنهان می‌ماند. آینهٔ چکِ سرور
     (mediaSendAllowed): مطلقِ https یا نسبی. چون این مقدار داخلِ url("…")ِ CSS می‌نشیند، هم میزبان و هم
     نامِ فایل با whitelist پاک می‌شوند تا تزریقِ CSS ممکن نباشد. */
  let name = '';
  if (u.indexOf('/uploads/') === 0) {
    name = u.slice(9);
  } else {
    const m = u.match(/^https:\/\/([A-Za-z0-9.-]{1,80})\/uploads\/(.+)$/);
    if (!m) return '';
    name = m[2];
  }
  return /^[A-Za-z0-9._-]{1,80}$/.test(name) ? u : '';
}
// Paint a cover into a banner element; anything unknown falls back to the plain header.
/* An uploaded cover wins over a bought one while it is there. The two are stored separately server
   side, so clearing the upload gives the account back the cover it actually paid for. --cov is the
   same custom property the [data-cover] rules set, so one background declaration serves both. */
/* آیتم ۳ (دستهٔ چهاردهم): پارامترِ چهارمِ giftBg افزوده شد تا اگر صاحبِ این بنر/بلوک گیفتِ اعمال‌شده
   با پس‌زمینه داشته باشد، گرادیانِ گیفت جایگزینِ عکسِ کاور شود (اولویت: گیفت > کاور > ساده). چون applyCover
   تنها گلوگاهِ اعمالِ کاور است، همین یک تغییر بنرِ پروفایل و بلوکِ تنظیمات را با هم پوشش می‌دهد. */
function applyCover(el, coverId, coverUrl, giftBg) {
  if (!el) return;
  const giftCss = giftBg ? giftBadgeBgCss(giftBg) : '';
  const custom = safeCoverUrl(coverUrl);
  if (custom) _mediaWarm(custom).then(src => { if (el && el.getAttribute('data-cover') === 'custom') el.style.setProperty('--cov', 'url("' + src + '") center/cover no-repeat'); }).catch(() => {});
  const ok = COVER_IDS.indexOf(coverId) !== -1;
  if (giftCss) el.style.setProperty('--cov', giftCss);
  else if (custom) { preloadAvatars([custom]); el.style.setProperty('--cov', 'url("' + custom + '") center/cover no-repeat'); }
  else el.style.removeProperty('--cov');
  el.setAttribute('data-cover', giftCss ? 'gift' : (custom ? 'custom' : (ok ? coverId : '')));
  el.classList.toggle('has-cover', !!giftCss || !!custom || ok);
}
// Equipping goes through the server rather than a cookie: a cover and a halo are part of what
// other people see, so the account has to be the source of truth. 'none' means take it off.
window.equipAppearance = async (cat, id) => {
  if (!authToken) return;
  try {
    const r = await fetch('/api/profile/appearance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ [cat]: id === 'none' ? '' : id })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'اعمال ظاهر ناموفق بود', 'error');
    if (d.user && currentUser) {
      // publicUser() carries no inventory — keep the list we already loaded.
      const inv = currentUser.inventory;
      currentUser = d.user;
      currentUser.inventory = inv || [];
    }
    applyAppTheme();
    updateUserUI();
    toast('✅ اعمال شد');
    const t = document.querySelector('.shop-tab.active');
    if (t) renderShop(t.dataset.shopTab);
  } catch (_e) {
    toast('خطای شبکه', 'error');
  }
};

// Map league string → league image number (1-6)
function leagueNumberFromString(l) {
  return {
    bronze: 1,
    silver: 2,
    gold: 3,
    davinci: 4,
    vangogh: 5,
    picasso: 6
  }[l] || 1;
}
// Map level → league number (1-6) for icon display
function leagueNumberFromLevel(level) {
  level = Math.max(1, parseInt(level) || 1);
  if (level >= 50) return 6;
  if (level >= 40) return 5;
  if (level >= 30) return 4;
  if (level >= 20) return 3;
  if (level >= 10) return 2;
  return 1;
}
// Get league icon URL
function leagueIconUrl(level) {
  const n = leagueNumberFromLevel(level);
  return `/cdn/League-${n}.png`;
}
// Get league name for level
function leagueNameFromLevel(level) {
  const n = leagueNumberFromLevel(level);
  return {
    1: 'برنزی',
    2: 'نقره‌ای',
    3: 'طلایی',
    4: 'داوینچی',
    5: 'ونگوگ',
    6: 'پیکاسو'
  }[n] || 'برنزی';
}
window.leagueIconUrl = leagueIconUrl;
window.leagueNameFromLevel = leagueNameFromLevel;
function roleLabel(r) {
  return {
    creator: 'توسعه دهنده بلک بورد',
    senior: 'پشتیبان ارشد',
    moderator: 'ناظر',
    support: 'پشتیبان',
    user: 'کاربر عادی'
  }[r] || r;
}
// Only senior support and creators may publish in the official channel; everyone else reads it.
const OFFICIAL_ROOM_ID = 'official';
/* Item 16: the channel's own identity. A post is signed by the channel, so the bubble needs the
   channel's name, logo and tick — never the admin's. */
const OFFICIAL_ROOM_NAME = 'کانال رسمی بلک بورد';
const OFFICIAL_ROOM_AVATAR = '/cdn/logo-icon.png';
/* Item 20: mirrors the server's two ceilings (MSG_MAX / CHANNEL_MSG_MAX). The composer's maxlength
   follows whichever room you are in, so the input stops where the server would have cut the text. */
const MSG_MAX = 4096;
const CHANNEL_MSG_MAX = 8000;
function msgMaxFor(roomId) { return roomId === OFFICIAL_ROOM_ID ? CHANNEL_MSG_MAX : MSG_MAX; }
function canPostOfficial() {
  const r = currentUser && currentUser.role;
  return r === 'creator' || r === 'senior';
}

/* Item 37: the read-only banner used to be switched ON when the channel opened and switched OFF
   only by enterRoom(), so every other way into the chat screen inherited it - a private chat, or a
   room opened from the management panel, would show «کانال رسمی — ارسال پیام فقط برای پشتیبان ارشد
   و سازنده» pinned to the bottom and no composer at all. That is the bug: nothing was closed, the
   channel's own class had simply been left behind. Now the state is computed from where we actually
   are and every entry point asks for it, so it cannot be stale. */
function applyComposerAccess() {
  const screen = $('chatroom-screen');
  if (!screen) return;
  screen.classList.toggle('staff-chat-room', currentRoom?.id === 'staff_private' && chatState.type === 'room');
  const readonly = chatState.type === 'room' && currentRoom &&
    currentRoom.id === OFFICIAL_ROOM_ID && !canPostOfficial();
  screen.classList.toggle('readonly-room', !!readonly);
  /* آیتم ۲۰: سکوتِ چتروم باید *دیده* شود، نه اینکه کاربر بنویسد و پیامش رد شود و نفهمد
     چرا. کلاس روی خودِ صفحه می‌نشیند (نه روی ورودی) تا CSS بتواند هم نوارِ توضیح را
     نشان بدهد هم ورودی را کم‌رنگ کند. roomPenOf برای اتاقهای ناشناخته و سه اتاقِ
     سیستمی همیشه false می‌دهد، پس رفتارِ فعلیِ کانال و چتروم عمومی عوض نمی‌شود.
     readonly بر آن اولویت دارد: کانالِ رسمی «سکوت» نیست، «فقط‌خواندنی» است. */
  const _pen = roomPenOf(chatState.type === 'room' && currentRoom ? currentRoom.id : '');
  screen.classList.toggle('room-muted', !!(_pen.muted && !readonly));
  /* Item 20: the composer's ceiling follows the room. A channel post may run long, so the input
     stops where the server's CHANNEL_MSG_MAX does instead of at the ordinary 500. */
  const input = $('chat-input');
  if (input) {
    const roomId = chatState.type === 'room' && currentRoom ? currentRoom.id : '';
    input.maxLength = msgMaxFor(roomId);
    input.placeholder = (roomId === OFFICIAL_ROOM_ID && canPostOfficial())
      ? 'متن اطلاعیه...' : 'پیام شما...';
    /* Item 17: a poll is a channel post, so its button appears exactly where a channel post can be
       made - in the channel, for the two roles allowed to write there, and nowhere else. */
    const pollBtn = $('poll-spinner-btn');
    if (pollBtn) pollBtn.style.display =
      (roomId === 'staff_private' || (roomId === OFFICIAL_ROOM_ID && canPostOfficial())) ? 'flex' : 'none';
    /* Item 33: a game invite is offered in every conversation except the official channel - «این عمل
       در پیوی هم پیاده شود» is the private half of the request, and the channel is an
       announcement feed where a two-player join button would face thousands of readers. */
    const grBtn = $('gameroom-spinner-btn');
    if (grBtn) grBtn.style.display =
      (chatState.type === 'pm' || (roomId && roomId !== OFFICIAL_ROOM_ID && roomId !== 'staff_private')) ? 'flex' : 'none';
    autoGrowComposer();
  }
}

/* Item 20: the composer is a textarea now, so an announcement can have paragraphs. It grows with the
   text up to four lines and scrolls after that — the conversation has to stay visible above it.
   Enter has never sent in this app (only the send button does), so a newline costs nothing. */
function autoGrowComposer() {
  const sendButton = $('composer-send'), voice = $('voice-btn');
  if (sendButton && voice) {
    const typing = !!$('chat-input')?.value.trim() || !!$('inline-edit-banner') && !$('inline-edit-banner').hidden;
    sendButton.hidden = !typing; voice.hidden = typing;
  }
  const el = $('chat-input');
  if (!el) return;
  el.style.height = 'auto';
  if (el.scrollHeight > 0) el.style.height = Math.max(40,Math.min(el.scrollHeight, 142)) + 'px';
}
window.autoGrowComposer = autoGrowComposer;
function provinceLabel(p) {
  var _PROVINCES$find;
  return ((_PROVINCES$find = PROVINCES.find(x => x.id === p)) === null || _PROVINCES$find === void 0 ? void 0 : _PROVINCES$find.name) || 'تهران';
}
/* ===== آیتم ۴۰: قالب‌بندیِ ساعت یک بار ساخته می‌شود =====
   toLocaleTimeString در هر صدا زدن یک قالب‌بندِ Intl تازه می‌سازد و دور می‌ریزد؛ ساختنِ آن
   گران‌ترین بخشِ کار است، نه خودِ قالب‌بندی. رندرِ یک اتاقِ پُر یعنی ۵۰۰ بار این کار.
   قالب‌بند یک بار ساخته و نگه داشته می‌شود. اگر WebViewی Intl را با locale فارسی نپذیرد،
   خطا گرفته می‌شود و همان راهِ قبلی می‌ماند، پس هیچ ساعتی خالی نمی‌ماند. */
let _timeFmt;
function fmtTime(ts) {
  if (_timeFmt === undefined) {
    try {
      _timeFmt = new Intl.DateTimeFormat('fa-IR', { hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'Asia/Tehran' });
    } catch (e) { _timeFmt = null; }
  }
  const d = new Date(typeof ts === 'string' && /^\d+$/.test(ts) ? Number(ts) : ts);
  if (!Number.isFinite(d.getTime())) return '';
  if (_timeFmt) return _timeFmt.format(d);
  return d.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
}
// SVG read-receipt ticks: single check = delivered, double check = read (blue).
function svgTicks(isRead) {
  const cls = 'msg-ticks' + (isRead ? ' read' : '');
  const title = isRead ? 'خوانده شد' : 'ارسال شد';
  if (isRead) {
    return `<span class="${cls}" title="${title}"><svg viewBox="0 0 22 16" width="18" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 8.5l3.5 3.5L11 5"/><path d="M9 11l1.2 1.2L17 5.5"/></svg></span>`;
  }
  return `<span class="${cls}" title="${title}"><svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8.5l3.5 3.5L13 4.5"/></svg></span>`;
}
function timeAgo(ts) {
  const d = Date.now() - ts;
  const y = Math.floor(d / (365 * 24 * 3600 * 1000));
  if (y > 0) return y + ' سال پیش';
  const mo = Math.floor(d / (30 * 24 * 3600 * 1000));
  if (mo > 0) return mo + ' ماه پیش';
  const w = Math.floor(d / (7 * 24 * 3600 * 1000));
  if (w > 0) return w + ' هفته پیش';
  const dd = Math.floor(d / (24 * 3600 * 1000));
  if (dd > 0) return dd + ' روز پیش';
  const h = Math.floor(d / (3600 * 1000));
  if (h > 0) return h + ' ساعت پیش';
  const m = Math.floor(d / (60 * 1000));
  if (m > 0) return m + ' دقیقه پیش';
  return 'الان';
}
// Friendship duration: live elapsed (seconds→minutes→hours→days→weeks) for the
// first month, then switches to an absolute Persian date.
function friendDuration(ts) {
  if (!ts) return '';
  const d = Date.now() - Number(ts);
  const MONTH = 30 * 24 * 3600 * 1000;
  if (d >= MONTH) {
    return new Date(Number(ts)).toLocaleDateString('fa-IR', { year: 'numeric', month: 'long', day: 'numeric' });
  }
  const w = Math.floor(d / (7 * 24 * 3600 * 1000));
  if (w > 0) return w + ' هفته';
  const dd = Math.floor(d / (24 * 3600 * 1000));
  if (dd > 0) return dd + ' روز';
  const h = Math.floor(d / (3600 * 1000));
  if (h > 0) return h + ' ساعت';
  const m = Math.floor(d / (60 * 1000));
  if (m > 0) return m + ' دقیقه';
  const s = Math.floor(d / 1000);
  return (s > 0 ? s : 0) + ' ثانیه';
}
/* ===== Item 21: invite codes, the arriving half =====
   A code can reach the game three ways and all three end up in the same place. It can be in this
   page's own query string (/Game?ref=CODE), it can have been stashed by landing.html on the way
   through, or - the only path that survives an app-store install, since nothing at all is shared
   across that - it can be typed into the registration form by hand.
   It is kept until a registration actually consumes it, rather than cleared on read: a visitor
   normally looks around before signing up, and losing the code somewhere in between would quietly
   cost them the welcome gift. */
function stashInviteRef() {
  try {
    const m = /[?&]ref=([A-Za-z0-9]{1,16})/.exec(location.search);
    if (m) localStorage.setItem('bb_ref', m[1].toUpperCase());
  } catch (_e) {}
}
stashInviteRef();
// The registration form wins when it has something in it: a code typed on purpose is a clearer
// statement of intent than one left over from an old visit.
function pendingInviteRef() {
  try {
    const f = document.getElementById('reg-invite-code');
    const typed = f && (f.value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (typed) return typed.slice(0, 16);
    return (localStorage.getItem('bb_ref') || '').slice(0, 16);
  } catch (_e) { return ''; }
}
function clearInviteRef() {
  try { localStorage.removeItem('bb_ref'); } catch (_e) {}
}
/* Shows the code the visitor arrived with on the registration form, so it is visible and editable
   rather than a hidden field they have to trust. Called from the auth screen's setup. */
function fillInviteRefField() {
  try {
    const f = document.getElementById('reg-invite-code');
    if (!f) return;
    const stored = (localStorage.getItem('bb_ref') || '');
    if (stored && !f.value) f.value = stored;
  } catch (_e) {}
}

function setCookie(n, v, days = 30) {
  try {
    const d = new Date();
    d.setTime(d.getTime() + days * 24 * 3600 * 1000);
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${n}=${v};expires=${d.toUTCString()};path=/;SameSite=Lax${secure}`;
    // Also save to localStorage as backup (bb_token for standalone game pages in WebView)
    try {
      localStorage.setItem('bb_' + n, v);
      if (n === 'bb_token') localStorage.setItem('bb_token', v);
    } catch (_unused4) {}
  } catch (e) {
    console.error('setCookie err:', e);
  }
}
function getCookie(n) {
  for (const c of document.cookie.split('; ')) {
    const [k, v] = c.split('=');
    if (k === n) return v;
  }
  // Fallback to localStorage
  try {
    return localStorage.getItem('bb_' + n) || (n === 'bb_token' ? localStorage.getItem('bb_token') : null);
  } catch (_unused5) {
    return null;
  }
}
function delCookie(n) {
  document.cookie = `${n}=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/`;
  try {
    localStorage.removeItem('bb_' + n);
    if (n === 'bb_token') localStorage.removeItem('bb_token');
  } catch (_unused6) {}
}

// ============ INIT ============
function populateProvinces() {
  const list = $('province-list');
  if (list) list.innerHTML = PROVINCES.map(p => `<div class="province-item" data-province="${p.id}" onclick="selectProvince('${p.id}','${p.name}')">${p.name}</div>`).join('');
  const select = $('ep-province');
  if (select) select.innerHTML = PROVINCES.map(p => `<option value="${p.id}">${p.name}</option>`).join('');
}
function toggleProvinceList() {
  $('province-list').classList.toggle('visible');
}
function selectProvince(id, name) {
  _selectedProvince = id;
  $('province-selected-label').innerText = name;
  $('province-list').classList.remove('visible');
}
function toggleRules() {
  _rulesAccepted = !_rulesAccepted;
  $('rules-check').classList.toggle('checked', _rulesAccepted);
}
window.toggleProvinceList = toggleProvinceList;
window.selectProvince = selectProvince;
window.toggleRules = toggleRules;
populateProvinces();

// ============ AUTH UI ============
$('show-register').onclick = e => {
  e.preventDefault();
  /* آیتم ۲ (لایهٔ ۴): توستِ یک صفحه نباید روی صفحهٔ بعد بنشیند - وگرنه کاربر دیگر
     نمیداند آن پیام مالِ کدام صفحه بود، و «توستِ سبزِ چسبیده به بالای صفحهٔ
     ثبتنام» هم از همین‌جا می‌آمد. */
  hideToast();
  $('login-page').style.display = 'none';
  $('register-page').style.display = 'flex';
  /* Item 21: an invited visitor should find the code already in the box and the box already open -
     asking them to hunt for a field to paste something they arrived with is a strange greeting. */
  fillInviteRefField();
  try {
    if (localStorage.getItem('bb_ref')) {
      const w = $('reg-invite-wrap'), t = $('reg-invite-toggle');
      if (w) w.style.display = 'block';
      if (t) t.classList.add('open');
    }
  } catch (_e) {}
};
$('show-login').onclick = e => {
  e.preventDefault();
  /* آیتم ۲ (لایهٔ ۴): توستِ یک صفحه نباید روی صفحهٔ بعد بنشیند - وگرنه کاربر دیگر
     نمیداند آن پیام مالِ کدام صفحه بود، و «توستِ سبزِ چسبیده به بالای صفحهٔ
     ثبتنام» هم از همین‌جا می‌آمد. */
  hideToast();
  $('register-page').style.display = 'none';
  $('login-page').style.display = 'flex';
  // Reset to step 1 (phone only)
  const lp = $('login-phone'); if (lp) lp.removeAttribute('readonly');
  const pf = $('login-pass-field'); if (pf) pf.style.display = 'none';
  const of = $('login-otp-field'); if (of) of.style.display = 'none';
  if ($('login-btn')) $('login-btn').style.display = 'none';
  if ($('login-otp-btn')) $('login-otp-btn').style.display = 'none';
  if ($('login-back-btn')) $('login-back-btn').style.display = 'none';
  if ($('login-continue-btn')) $('login-continue-btn').style.display = 'block';
  if ($('login-error')) $('login-error').innerText = '';
};

// OTP input auto-advance
function setupOtpInputs(selector) {
  document.querySelectorAll(selector).forEach((inp, idx) => {
    inp.oninput = e => {
      const v = e.target.value.replace(/\D/g, '');
      e.target.value = v;
      if (v && idx < 5) {
        const next = document.querySelectorAll(selector)[idx + 1];
        if (next) next.focus();
      }
    };
    inp.onkeydown = e => {
      if (e.key === 'Backspace' && !e.target.value && idx > 0) {
        document.querySelectorAll(selector)[idx - 1].focus();
      }
    };
  });
}
setupOtpInputs('[data-otp-idx]');
setupOtpInputs('[data-otp-reg-idx]');
function getOtpValue(selector) {
  return Array.from(document.querySelectorAll(selector)).map(i => i.value).join('');
}
function clearOtp(selector) {
  document.querySelectorAll(selector).forEach(i => i.value = '');
}

// "Forgot password" mode: requests OTP to reset (was: login-otp)
let _loginMode = 'password';
$('login-otp-btn').onclick = async () => {
  const phone = $('login-phone').value.trim();
  if (!/^09\d{9}$/.test(phone)) {
    $('login-error').innerText = 'شماره موبایل نامعتبر';
    return;
  }
  if (_loginMode === 'password') {
    // Send forgot-password OTP (same 60s anti-spam gate as registration)
    if (!otpCanSend('login-resend-btn', 'login-error')) return;
    _otpBusy['login-resend-btn'] = true;
    try {
      const r = await fetch('/api/auth/login-otp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          phone
        })
      });
      const d = await r.json();
      if (!d.success) {
        // If user doesn't exist, redirect them to register
        if (d.error && (d.error.includes('ثبت‌نام') || d.error.includes('یافت نشد') || d.error.includes('not found'))) {
          $('login-error').innerText = '';
          $('reg-phone').value = phone;
          $('login-page').style.display = 'none';
          $('register-page').style.display = 'flex';
          toast('شماره ثبت نشده — به صفحه ثبت‌نام منتقل شدید');
          return;
        }
        if (d.retryAfter) startOtpCountdown('login-resend-btn', d.retryAfter, OTP_RESEND_PATTERN, '🔁 ارسال مجدد کد');
        return $('login-error').innerText = d.error;
      }
      _loginMode = 'otp';
      $('login-pass-field').style.display = 'none';
      $('login-otp-field').style.display = 'block';
      $('login-otp-btn').innerText = '← بازگشت';
      $('login-error').innerText = '';
      $('login-btn').innerText = '🔑 تایید کد و ورود';
      toast('کد بازیابی پیامک شد — لطفاً کد ۶ رقمی را وارد کنید');
      startOtpCountdown('login-resend-btn', d.retryAfter || OTP_RESEND_SECONDS, OTP_RESEND_PATTERN, '🔁 ارسال مجدد کد');
    } catch (_unused7) {
      $('login-error').innerText = 'خطا در اتصال';
    } finally {
      _otpBusy['login-resend-btn'] = false;
    }
  } else {
    _loginMode = 'password';
    $('login-pass-field').style.display = 'block';
    $('login-otp-field').style.display = 'none';
    $('login-otp-btn').innerText = '🔑 فراموشی رمز عبور';
    $('login-btn').innerText = '🎮 ورود به بازی';
    clearOtp('[data-otp-idx]');
  }
};
// Two-step login: step 1 = enter phone → check if it exists; step 2 = password.
const _loginContinueBtn = $('login-continue-btn');
if (_loginContinueBtn) _loginContinueBtn.onclick = async () => {
  const phone = $('login-phone').value.trim();
  if (!/^09\d{9}$/.test(phone)) {
    $('login-error').innerText = 'شماره موبایل نامعتبر';
    return;
  }
  $('login-error').innerText = '';
  _loginContinueBtn.disabled = true;
  _loginContinueBtn.innerText = 'در حال بررسی...';
  try {
    const r = await fetch('/api/auth/check-phone', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone })
    });
    const d = await r.json();
    if (!d.success) { $('login-error').innerText = d.error || 'خطا'; return; }
    if (d.exists) {
      // Account exists → show password step
      _loginMode = 'password';
      $('login-phone').setAttribute('readonly', 'readonly');
      $('login-pass-field').style.display = 'block';
      $('login-continue-btn').style.display = 'none';
      $('login-btn').style.display = 'block';
      $('login-otp-btn').style.display = 'block';
      $('login-back-btn').style.display = 'block';
      setTimeout(() => $('login-password').focus(), 100);
    } else {
      // No account → go to registration
      $('reg-phone').value = phone;
      $('login-page').style.display = 'none';
      $('register-page').style.display = 'flex';
      toast('شماره ثبت نشده — به صفحه ساخت حساب منتقل شدید');
    }
  } catch (e) {
    $('login-error').innerText = 'خطا در اتصال';
  } finally {
    _loginContinueBtn.disabled = false;
    _loginContinueBtn.innerText = 'ادامه ←';
  }
};
const _loginBackBtn = $('login-back-btn');
if (_loginBackBtn) _loginBackBtn.onclick = () => {
  _loginMode = 'password';
  $('login-phone').removeAttribute('readonly');
  $('login-password').value = '';
  $('login-pass-field').style.display = 'none';
  $('login-otp-field').style.display = 'none';
  $('login-btn').style.display = 'none';
  $('login-otp-btn').style.display = 'none';
  $('login-back-btn').style.display = 'none';
  $('login-continue-btn').style.display = 'block';
  $('login-error').innerText = '';
  $('login-phone').focus();
};
$('login-btn').onclick = async () => {
  const phone = $('login-phone').value.trim();
  if (!/^09\d{9}$/.test(phone)) {
    $('login-error').innerText = 'شماره موبایل نامعتبر';
    return;
  }
  try {
    let d;
    if (_loginMode === 'password') {
      const password = $('login-password').value;
      if (!password) {
        $('login-error').innerText = 'رمز عبور را وارد کنید';
        return;
      }
      const r = await fetch('/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          phone,
          password
        })
      });
      d = await r.json();
      // If phone not registered, redirect to register
      if (!d.success && d.error && (d.error.includes('ثبت‌نام') || d.error.includes('یافت نشد') || d.error.includes('not found') || d.error.includes('وجود ندارد'))) {
        $('login-error').innerText = '';
        $('reg-phone').value = phone;
        $('login-page').style.display = 'none';
        $('register-page').style.display = 'flex';
        toast('شماره ثبت نشده — به صفحه ثبت‌نام منتقل شدید');
        return;
      }
    } else {
      const otp = getOtpValue('[data-otp-idx]');
      if (otp.length !== 6) {
        $('login-error').innerText = 'کد ۶ رقمی را وارد کنید';
        return;
      }
      const r = await fetch('/api/auth/login-verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          phone,
          otp
        })
      });
      d = await r.json();
    }
    if (!d.success) return $('login-error').innerText = d.error + (d.code && d.code !== 'UNKNOWN' ? ' [' + d.code + ']' : '');
    authToken = d.token;
    currentUser = d.user;
    setCookie('bb_token', authToken, 30);
    onLoginSuccess();
  } catch (_unused8) {
    $('login-error').innerText = 'خطا در اتصال به سرور';
  }
};

/* ===== OTP anti-spam (client side) =========================================
   Mirrors the server's 60s per-number cooldown (see otpGate in server.js) so a
   second "get code" click is impossible rather than merely rejected.
   The deadline lives in localStorage, so reloading the page — or killing and
   reopening the WebView — does not hand out a free click. Every button that can
   trigger an SMS goes through startOtpCountdown(); _otpBusy additionally blocks
   the double-tap that would otherwise fire two requests before the first
   response lands. */
const OTP_RESEND_SECONDS = 60;
const _otpTimers = {};   // btnId -> interval handle
const _otpBusy = {};     // btnId -> true while its request is in flight

function _otpStoreKey(btnId) { return 'bb_otp_wait_' + btnId; }
function _otpDeadline(btnId) {
  try { return Number(localStorage.getItem(_otpStoreKey(btnId))) || 0; } catch (e) { return 0; }
}
function _otpSaveDeadline(btnId, ts) {
  try {
    if (ts) localStorage.setItem(_otpStoreKey(btnId), String(ts));
    else localStorage.removeItem(_otpStoreKey(btnId));
  } catch (e) {}
}
// Seconds a button still has to wait (0 = free to use).
function otpWaitLeft(btnId) {
  const left = Math.ceil((_otpDeadline(btnId) - Date.now()) / 1000);
  return left > 0 ? left : 0;
}
function _otpTick(btnId) {
  const btn = $(btnId);
  if (!btn) return;
  const left = otpWaitLeft(btnId);
  const pattern = btn.dataset.otpPattern || 'ارسال مجدد ({s}s)';
  if (left <= 0) {
    if (_otpTimers[btnId]) { clearInterval(_otpTimers[btnId]); delete _otpTimers[btnId]; }
    _otpSaveDeadline(btnId, 0);
    btn.disabled = false;
    btn.classList.remove('otp-cooling');
    btn.innerText = btn.dataset.otpIdle || '🔁 ارسال مجدد کد';
    return;
  }
  btn.disabled = true;
  btn.classList.add('otp-cooling');
  btn.innerText = pattern.replace('{s}', left);
}
/* Arms the cooldown on `btnId`. `seconds` falls back to the 60s rule; pass the
   server's retryAfter when it sends one so client and server never disagree. */
function startOtpCountdown(btnId, seconds, pattern, idleLabel) {
  const btn = $(btnId);
  if (!btn) return;
  if (idleLabel) btn.dataset.otpIdle = idleLabel;
  else if (!btn.dataset.otpIdle) btn.dataset.otpIdle = (btn.innerText || '').trim() || '🔁 ارسال مجدد کد';
  if (pattern) btn.dataset.otpPattern = pattern;
  const secs = Math.max(1, Number(seconds) || OTP_RESEND_SECONDS);
  const deadline = Date.now() + secs * 1000;
  // never shorten an existing cooldown
  if (deadline > _otpDeadline(btnId)) _otpSaveDeadline(btnId, deadline);
  if (_otpTimers[btnId]) clearInterval(_otpTimers[btnId]);
  _otpTick(btnId);
  _otpTimers[btnId] = setInterval(() => _otpTick(btnId), 1000);
}
/* Re-attaches a running countdown after a reload. */
function resumeOtpCountdown(btnId, pattern, idleLabel) {
  const btn = $(btnId);
  if (!btn) return false;
  if (idleLabel) btn.dataset.otpIdle = idleLabel;
  if (pattern) btn.dataset.otpPattern = pattern;
  if (otpWaitLeft(btnId) <= 0) { _otpTick(btnId); return false; }
  if (_otpTimers[btnId]) clearInterval(_otpTimers[btnId]);
  _otpTick(btnId);
  _otpTimers[btnId] = setInterval(() => _otpTick(btnId), 1000);
  return true;
}
/* Guard for the click handlers: refuses while cooling down or already in flight
   and tells the user how long is left. Returns true when the send may proceed. */
function otpCanSend(btnId, errorElId) {
  if (_otpBusy[btnId]) return false;
  const left = otpWaitLeft(btnId);
  if (left > 0) {
    if (errorElId && $(errorElId)) $(errorElId).innerText = `برای جلوگیری از اسپم، ${left} ثانیه دیگر صبر کنید`;
    _otpTick(btnId);
    return false;
  }
  return true;
}
// The two send buttons keep their own idle captions while cooling down.
const OTP_WAIT_PATTERN = '⏳ صبر کنید ({s}s)';
const OTP_RESEND_PATTERN = 'ارسال مجدد ({s}s)';

document.addEventListener('DOMContentLoaded', () => {
  resumeOtpCountdown('send-otp-btn', OTP_WAIT_PATTERN, '📱 ارسال کد تأیید');
  resumeOtpCountdown('reg-resend-btn', OTP_RESEND_PATTERN, '🔁 ارسال مجدد کد');
  resumeOtpCountdown('login-resend-btn', OTP_RESEND_PATTERN, '🔁 ارسال مجدد کد');
  /* آیتم ۸: برگهٔ زیرمجموعهٔ انتخابی (چت رومها یا پیوی شخصی) از حافظه
     برگردانده می‌شود، چون HTML همیشه با «چت رومها» بالا می‌آید. */
  applyChatSub();
});

// Register
$('send-otp-btn').onclick = async () => {
  const phone = $('reg-phone').value.trim();
  if (!/^09\d{9}$/.test(phone)) {
    $('reg-error').innerText = 'شماره موبایل نامعتبر';
    return;
  }
  if (!_rulesAccepted) {
    $('reg-error').innerText = 'لطفا قوانین را تایید کنید';
    return;
  }
  // OTP OFF → register directly with phone + password (no code).
  if (window._otpEnabled === false) {
    const pf = $('reg-direct-pass-field'), p2 = $('reg-direct-pass2-field');
    // First click reveals the password fields; second click submits.
    if (pf.style.display === 'none') {
      pf.style.display = 'block'; p2.style.display = 'block';
      $('send-otp-btn').innerText = '✨ ایجاد حساب';
      setTimeout(() => $('reg-direct-password').focus(), 100);
      return;
    }
    const pass = $('reg-direct-password').value;
    const pass2 = $('reg-direct-password2').value;
    if (!pass || pass.length < 4) { $('reg-error').innerText = 'رمز حداقل ۴ کاراکتر'; return; }
    if (pass !== pass2) { $('reg-error').innerText = 'رمزها مطابقت ندارند'; return; }
    try {
      const r = await fetch('/api/auth/register-direct', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        // item 21: the invite code travels with the signup, not after it - the bonus is paid at creation
        body: JSON.stringify({ phone, password: pass, province: _selectedProvince || 'tehran', city: 'تهران', acceptedRules: true, ref: pendingInviteRef() })
      });
      const d = await r.json();
      if (!d.success) {
        if (d.requireOtp) { window._otpEnabled = true; $('reg-error').innerText = 'تأیید شماره فعال شد، لطفا با کد ثبت‌نام کنید'; }
        else $('reg-error').innerText = d.error || 'خطا';
        return;
      }
      authToken = d.token;
      currentUser = d.user;
      clearInviteRef(); // item 21: spent - a second account must not reuse it
      setCookie('bb_token', authToken, 30);
      onLoginSuccess();
    } catch (e) {
      $('reg-error').innerText = 'خطا در اتصال';
    }
    return;
  }
  // OTP ON → original flow: send code.
  // Guarded so a double tap (or a reload-and-retap) cannot fire two SMS.
  if (!otpCanSend('send-otp-btn', 'reg-error')) return;
  _otpBusy['send-otp-btn'] = true;
  try {
    const r = await fetch('/api/auth/send-otp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        phone
      })
    });
    const d = await r.json();
    if (!d.success) {
      // The server hands back retryAfter whenever it started a cooldown of its
      // own — mirror it so both sides agree on the remaining seconds.
      if (d.retryAfter) startOtpCountdown('send-otp-btn', d.retryAfter, OTP_WAIT_PATTERN, '📱 ارسال کد تأیید');
      return $('reg-error').innerText = d.error;
    }
    _regPhone = phone;
    $('reg-step-1').style.display = 'none';
    $('reg-step-2').style.display = 'block';
    $('reg-sub').innerText = 'کد تایید را وارد کنید';
    $('reg-error').innerText = '';
    toast('کد ارسال شد');
    startOtpCountdown('send-otp-btn', d.retryAfter || OTP_RESEND_SECONDS, OTP_WAIT_PATTERN, '📱 ارسال کد تأیید');
    startOtpCountdown('reg-resend-btn', d.retryAfter || OTP_RESEND_SECONDS, OTP_RESEND_PATTERN, '🔁 ارسال مجدد کد');
  } catch (_unused9) {
    $('reg-error').innerText = 'خطا';
  } finally {
    _otpBusy['send-otp-btn'] = false;
  }
};
function backToStep1() {
  $('reg-step-1').style.display = 'block';
  $('reg-step-2').style.display = 'none';
  $('reg-sub').innerText = 'شماره موبایل خود را وارد کنید';
  clearOtp('[data-otp-reg-idx]');
  // The cooldown deliberately survives going back a step — otherwise "back then
  // forward" would be a free extra SMS.
  resumeOtpCountdown('send-otp-btn', OTP_WAIT_PATTERN, '📱 ارسال کد تأیید');
}
window.backToStep1 = backToStep1;

// Resend OTP for registration
const _regResendBtn = $('reg-resend-btn');
if (_regResendBtn) _regResendBtn.onclick = async () => {
  if (!_regPhone) return;
  if (!otpCanSend('reg-resend-btn', 'reg-error')) return;
  _otpBusy['reg-resend-btn'] = true;
  try {
    const r = await fetch('/api/auth/send-otp', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: _regPhone })
    });
    const d = await r.json();
    if (!d.success) {
      if (d.retryAfter) startOtpCountdown('reg-resend-btn', d.retryAfter, OTP_RESEND_PATTERN, '🔁 ارسال مجدد کد');
      $('reg-error').innerText = d.error;
      return;
    }
    toast('کد مجدداً ارسال شد');
    startOtpCountdown('reg-resend-btn', d.retryAfter || OTP_RESEND_SECONDS, OTP_RESEND_PATTERN, '🔁 ارسال مجدد کد');
  } catch { $('reg-error').innerText = 'خطا در ارتباط'; }
  finally { _otpBusy['reg-resend-btn'] = false; }
};

// Resend OTP for forgot password
const _loginResendBtn = $('login-resend-btn');
if (_loginResendBtn) _loginResendBtn.onclick = async () => {
  const phone = $('login-phone').value.trim();
  if (!phone || !/^09\d{9}$/.test(phone)) return;
  if (!otpCanSend('login-resend-btn', 'login-error')) return;
  _otpBusy['login-resend-btn'] = true;
  try {
    const r = await fetch('/api/auth/login-otp', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone })
    });
    const d = await r.json();
    if (!d.success) {
      if (d.retryAfter) startOtpCountdown('login-resend-btn', d.retryAfter, OTP_RESEND_PATTERN, '🔁 ارسال مجدد کد');
      $('login-error').innerText = d.error;
      return;
    }
    toast('کد مجدداً ارسال شد');
    startOtpCountdown('login-resend-btn', d.retryAfter || OTP_RESEND_SECONDS, OTP_RESEND_PATTERN, '🔁 ارسال مجدد کد');
  } catch { $('login-error').innerText = 'خطا در ارتباط'; }
  finally { _otpBusy['login-resend-btn'] = false; }
};
$('verify-otp-btn').onclick = async () => {
  const otp = getOtpValue('[data-otp-reg-idx]');
  const password = $('reg-password').value;
  const password2 = $('reg-password2').value;
  if (otp.length !== 6) {
    $('reg-error').innerText = 'کد ۶ رقمی را وارد کنید';
    return;
  }
  if (!password || password.length < 4) {
    $('reg-error').innerText = 'رمز حداقل ۴ کاراکتر';
    return;
  }
  if (password !== password2) {
    $('reg-error').innerText = 'رمزها مطابقت ندارند';
    return;
  }
  try {
    const r = await fetch('/api/auth/verify-otp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        phone: _regPhone,
        otp,
        password,
        province: _selectedProvince,
        city: provinceLabel(_selectedProvince),
        acceptedRules: _rulesAccepted,
        ref: pendingInviteRef() // item 21
      })
    });
    const d = await r.json();
    if (!d.success) return $('reg-error').innerText = d.error;
    authToken = d.token;
    currentUser = d.user;
    clearInviteRef(); // item 21
    setCookie('bb_token', authToken, 30);
    toast('ثبت‌نام موفق!');
    onLoginSuccess();
  } catch (_unused0) {
    $('reg-error').innerText = 'خطا';
  }
};

// Auto-login from cookie
async function tryAutoLogin() {
  const t = getCookie('bb_token');
  if (!t) return false;
  // Connect WS with token
  authToken = t;
  return new Promise(resolve => {
    connectWS(() => resolve(true), () => resolve(false));
  });
}
function onLoginSuccess() {
  /* آیتم ۲ (لایهٔ ۴): توستِ یک صفحه نباید روی صفحهٔ بعد بنشیند - وگرنه کاربر دیگر
     نمیداند آن پیام مالِ کدام صفحه بود، و «توستِ سبزِ چسبیده به بالای صفحهٔ
     ثبتنام» هم از همین‌جا می‌آمد. */
  hideToast();
  $('login-page').style.display = 'none';
  $('register-page').style.display = 'none';
  $('chat-app').style.display = 'flex';
  goto('playboard');
  updateUserUI();
  loadMyInventory();
  loadAnnouncements();
  fetchAndApplySettings();
  // Wait a tick to ensure DOM/state is settled, then connect WS
  setTimeout(() => connectWS(), 100);
}

/* منوی New بخش‌های واقعی بازی را در همان حساب باز می‌کند؛ پیام فقط از والدِ هم‌مبدأ پذیرفته می‌شود. */
function applyNewGameSection(page) {
  if (window.parent === window || new URLSearchParams(location.search).get('webk') !== '1') return;
  if (!['shop','leaderboard','playboard','settings','chats'].includes(page)) return;
  if (page === 'chats') {
    window.parent.postMessage({type:'bb-game-chat'}, location.origin);
    return;
  }
  document.body.classList.add('bb-new-embedded');
  if (!document.getElementById('bb-new-embedded-style')) {
    const style = document.createElement('style');
    style.id = 'bb-new-embedded-style';
    style.textContent = '.bb-new-embedded .bbn-shell{display:none!important}.bb-new-embedded .page{padding-bottom:16px!important}';
    document.head.appendChild(style);
  }
  goto(page);
}
window.addEventListener('message', event => {
  if (event.origin !== location.origin || event.source !== window.parent || !currentUser) return;
  if (event.data?.type === 'bb-game-section') applyNewGameSection(event.data.page);
});

// Load purchased items so chalk colors unlock in-game
async function loadMyInventory() {
  try {
    const r = await fetch('/api/my-inventory', {
      headers: {
        Authorization: 'Bearer ' + authToken
      }
    });
    const d = await r.json();
    if (d.success && currentUser) {
      currentUser.inventory = d.items || [];
      applyChalkInventory();
      applyAppTheme();
    }
  } catch (_unused1) {}
}
window.loadMyInventory = loadMyInventory;
let _wsRetries = 0;
function connectWS(onSuccess, onFail) {
  // Don't connect without token
  if (!authToken) {
    console.warn('[WS] No token, skipping connection');
    if (onFail) onFail();
    return;
  }
  if (socket) try {
    socket.close();
  } catch (_unused10) {}
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${location.host}`;
  console.log('[WS] Connecting:', wsUrl);
  try {
    socket = new WebSocket(wsUrl);
  } catch (e) {
    console.error('[WS] Create failed:', e);
    if (onFail) onFail();
    return;
  }
  socket.onopen = () => {
    console.log('[WS] Open, sending auth');
    _wsRetries = 0;
    if (!authToken) {
      console.error('[WS] No authToken!');
      if (onFail) onFail();
      try {
        socket.close();
      } catch (_unused11) {}
      return;
    }
    try {
      socket.send(JSON.stringify({
        type: 'auth',
        payload: {
          token: authToken,
          chatLists: true
        }
      }));
    } catch (e) {
      console.error('[WS] Send failed:', e);
    }
  };
  socket.onmessage = ev => {
    let d;
    try {
      d = JSON.parse(ev.data);
    } catch (_unused12) {
      return;
    }
    handleWS(d, onSuccess, onFail);
  };
  socket.onerror = e => {
    console.error('[WS] Error');
    if (onFail) onFail();
  };
  socket.onclose = e => {
    if (socket === e.target) window.BBRoomVoice?.disconnect();
    console.log('[WS] Closed code:', e.code);
    // Internet fully off → splash screen
    if (!navigator.onLine) {
      showConnectionLost('offline');
      // Keep trying silently in background
      scheduleReconnect();
      return;
    }
    // Logged-in user lost connection: retry SILENTLY (no dialog)
    if (currentUser && authToken) {
      // Brief toast only after a couple of failed silent attempts
      if (_wsRetries === 2) toastConnection('اتصال ضعیف، در حال تلاش...');
      scheduleReconnect();
    }
  };
}

// Silent, unlimited background reconnection with backoff
let _reconnectTimer = null;
function scheduleReconnect() {
  if (_reconnectTimer) return;
  _wsRetries++;
  const delay = Math.min(1000 * _wsRetries, 5000);
  _reconnectTimer = setTimeout(() => {
    _reconnectTimer = null;
    if (!socket || socket.readyState !== WebSocket.OPEN) connectWS();
  }, delay);
}

// Connection toast (auto-hides; replaced by reconnect success)
let _connToastEl = null,
  _connToastTimer = null;
function toastConnection(msg) {
  if (!_connToastEl) {
    _connToastEl = document.createElement('div');
    _connToastEl.className = 'conn-toast';
    document.body.appendChild(_connToastEl);
  }
  _connToastEl.innerText = msg;
  _connToastEl.style.display = 'block';
  clearTimeout(_connToastTimer);
  // Auto-hide after a few seconds if not cleared
  _connToastTimer = setTimeout(() => {
    if (_connToastEl) _connToastEl.style.display = 'none';
  }, 4000);
}
function hideConnToast() {
  if (_connToastEl) _connToastEl.style.display = 'none';
  clearTimeout(_connToastTimer);
}
window.hideConnToast = hideConnToast;

// Helper to show splash screen
function showSplash(message, withRetry) {
  const sp = document.getElementById('splash-screen');
  const ss = document.getElementById('splash-status');
  const sr = document.getElementById('splash-retry');
  if (sp) {
    sp.classList.remove('hidden');
    sp.style.display = 'flex';
  }
  if (ss) {
    ss.innerText = message;
    ss.className = 'splash-status error';
  }
  if (sr) sr.style.display = withRetry ? 'inline-flex' : 'none';
}

// --- Site settings: maintenance mode + ad/tournament box visibility ---
function applySettingValue(key, value) {
  if (key === 'showAdBox') {
    const el = document.getElementById('ad-box');
    if (el) el.style.display = (value === false) ? 'none' : '';
  } else if (key === 'showTournamentBox') {
    const el = document.getElementById('tournament-box');
    if (el) el.style.display = (value === false) ? 'none' : '';
  } else if (key === 'showLadderTourney') {
    const el = document.getElementById('tourney-ladder');
    if (el) el.style.display = (value === false) ? 'none' : '';
  } else if (key === 'showOnlineTourney') {
    const el = document.getElementById('tourney-online');
    if (el) el.style.display = (value === false) ? 'none' : '';
  } else if (key === 'showShopCoins') {
    // Hide/show the coin purchase tab in the shop
    const tab = document.querySelector('.shop-tab[data-shop-tab="coin"]');
    if (tab) tab.style.display = (value === false) ? 'none' : '';
    window._shopCoinsVisible = value !== false;
    if (value === false && isShopTabOpen('coin')) renderShop('coin');
  } else if (key === 'showShopPremium') {
    // Hide/show the premium subscription tab in the shop
    const tab = document.querySelector('.shop-tab[data-shop-tab="premium"]');
    if (tab) tab.style.display = (value === false) ? 'none' : '';
    window._shopPremiumVisible = value !== false;
    if (value === false && isShopTabOpen('premium')) renderShop('premium');
  } else if (key === 'maintenance') {
    if (value && value.on) showMaintenance(value); else hideMaintenance();
  } else if (key === 'songEnabled' || key === 'songUrl' || key === 'songAutoplay') {
    /* آیتم ۱۰ (دستهٔ چهاردهم): «این کادر فقط وقتی گزینهٔ آهنگ در پنل فعال است دیده شود».
       تغییرِ زندهٔ گزینهٔ آهنگ یا فایلِ آهنگ از پنلِ سازنده به اینجا می‌رسد (settings_update).
       مقدار پیش از این توسطِ فراخواننده در window['_setting_'+key] ذخیره شده، پس فقط
       نوارِ آهنگ را بازسازی می‌کنیم تا بلافاصله ظاهر/پنهان یا فایلش عوض شود.
       آیتم (دستهٔ جدید): songAutoplay هم همین‌جا — روشن‌شدنش سوییچِ «پخش آهنگ»ی کاربر را
       خودکار فعال و آهنگ را بدونِ لمس شروع می‌کند. */
    syncSongAutoplay();
    renderChatroomSong();
  } else if (key === 'giftShopEnabled') {
    /* دستهٔ بیست‌وسوم: خاموش/روشن‌شدنِ زندهٔ فروشگاه گیفت از پنلِ سازنده. مقدار در window ذخیره
       می‌شود تا در جابه‌جاییِ صفحه‌ها بماند و اگر همان لحظه تبِ گیفت باز است بی‌درنگ بازرسم شود. */
    window._setting_giftShopEnabled = value === true;
    _giftShopEnabled = value === true;
    if (typeof isShopTabOpen === 'function' && isShopTabOpen('gift')) {
      try { renderGiftShop(); } catch (_e) {}
    }
  }
}
function applySettings(s) {
  if (!s) return;
  // Store all settings globally so they survive page navigation inside the SPA
  const keys = ['showAdBox','showTournamentBox','showLadderTourney','showOnlineTourney','showShopCoins','showShopPremium','otpEnabled','maintenance','songEnabled','songUrl','songAutoplay','giftShopEnabled'];
  for (const k of keys) if (k in s) window['_setting_' + k] = s[k];
  applySettingValue('showAdBox', s.showAdBox);
  applySettingValue('showTournamentBox', s.showTournamentBox);
  applySettingValue('showLadderTourney', s.showLadderTourney);
  applySettingValue('showOnlineTourney', s.showOnlineTourney);
  applySettingValue('showShopCoins', s.showShopCoins);
  applySettingValue('showShopPremium', s.showShopPremium);
  applySettingValue('giftShopEnabled', s.giftShopEnabled);
  if (s.maintenance && s.maintenance.on) showMaintenance(s.maintenance);
  /* آیتم ۱۰: پس از بارگذاریِ تنظیمات، نوارِ آهنگِ چترومِ عمومی هم‌گام شود
     (اگر همان لحظه داخلِ چترومِ عمومی باشیم، وگرنه بی‌اثر است). songAutoplay هم سوییچِ
     کاربر را خودکار می‌کند و بعد نوار را می‌سازد تا پخشِ خودکار بلافاصله اعمال شود. */
  syncSongAutoplay();
  renderChatroomSong();
}
async function fetchAndApplySettings() {
  try {
    const r = await fetch('/api/settings');
    const d = await r.json();
    if (d && d.success) { window._otpEnabled = d.otpEnabled !== false; applySettings(d); checkForcedVerify(); }
  } catch (e) {}
}
// If OTP is ON and this user's phone isn't verified (verify_otp=0), force a blocking 3D dialog.
function checkForcedVerify() {
  if (!currentUser) return;
  if (window._otpEnabled === false) { const ex = document.getElementById('force-verify-overlay'); if (ex) ex.remove(); return; }
  if (Number(currentUser.verifyOtp) === 0) showForcedVerifyDialog();
}
function showForcedVerifyDialog() {
  if (document.getElementById('force-verify-overlay')) return;
  const el = document.createElement('div');
  el.className = 'announce-overlay';
  el.id = 'force-verify-overlay';
  el.innerHTML = `
    <div class="announce-card-3d" style="background:linear-gradient(160deg,#7c4dff,#5b21b6);">
      <div class="announce-inner">
        <div class="announce-badge">🔐 تایید شماره</div>
        <div class="announce-title">تایید شماره موبایل الزامی است</div>
        <div class="announce-body">برای استفاده از امکانات، باید شماره‌ی خود را تایید کنید. کد به شماره‌ی شما پیامک می‌شود.</div>
      </div>
      <div id="fv-step1">
        <button class="announce-action-btn" id="fv-send-btn" onclick="fvSendCode()">ارسال کد تایید</button>
      </div>
      <div id="fv-step2" style="display:none; margin-top:10px;">
        <input id="fv-otp" inputmode="numeric" maxlength="6" placeholder="کد ۶ رقمی" style="width:100%; text-align:center; letter-spacing:6px; font-size:20px; padding:12px; border-radius:14px; border:2px solid rgba(255,255,255,0.4); background:rgba(255,255,255,0.95); color:#1a1f36;">
        <button class="announce-action-btn" style="margin-top:10px;" onclick="fvConfirmCode()">تایید</button>
      </div>
      <div id="fv-msg" style="margin-top:10px; font-size:13px; color:#ffe;"></div>
    </div>`;
  document.body.appendChild(el);
}
async function fvSendCode() {
  const btn = document.getElementById('fv-send-btn');
  // Same 60s anti-spam gate as the register/login code buttons.
  if (!otpCanSend('fv-send-btn')) {
    const left = otpWaitLeft('fv-send-btn');
    const msg = document.getElementById('fv-msg');
    if (msg && left > 0) msg.innerText = `برای جلوگیری از اسپم، ${left} ثانیه دیگر صبر کنید`;
    return;
  }
  _otpBusy['fv-send-btn'] = true;
  if (btn) { btn.disabled = true; btn.innerText = 'در حال ارسال...'; }
  try {
    const r = await fetch('/api/auth/send-verify-otp', { method: 'POST', headers: { Authorization: 'Bearer ' + authToken } });
    const d = await r.json();
    if (d.success) {
      document.getElementById('fv-step1').style.display = 'none';
      document.getElementById('fv-step2').style.display = 'block';
      document.getElementById('fv-msg').innerText = 'کد ارسال شد.';
      startOtpCountdown('fv-send-btn', d.retryAfter || OTP_RESEND_SECONDS, OTP_WAIT_PATTERN, 'ارسال کد تایید');
    } else {
      document.getElementById('fv-msg').innerText = d.error || 'خطا در ارسال';
      if (d.retryAfter) startOtpCountdown('fv-send-btn', d.retryAfter, OTP_WAIT_PATTERN, 'ارسال کد تایید');
      else if (btn) { btn.disabled = false; btn.innerText = 'ارسال کد تایید'; }
    }
  } catch (e) {
    document.getElementById('fv-msg').innerText = 'خطا در اتصال';
    if (btn) { btn.disabled = false; btn.innerText = 'ارسال کد تایید'; }
  } finally {
    _otpBusy['fv-send-btn'] = false;
  }
}
async function fvConfirmCode() {
  const otp = (document.getElementById('fv-otp').value || '').trim();
  if (otp.length < 4) { document.getElementById('fv-msg').innerText = 'کد را وارد کنید'; return; }
  try {
    const r = await fetch('/api/auth/confirm-verify-otp', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ otp })
    });
    const d = await r.json();
    if (d.success) {
      if (currentUser) currentUser.verifyOtp = 1;
      const ov = document.getElementById('force-verify-overlay'); if (ov) ov.remove();
      toast('شماره شما تایید شد ✓');
    } else {
      document.getElementById('fv-msg').innerText = d.error || 'کد نادرست';
    }
  } catch (e) {
    document.getElementById('fv-msg').innerText = 'خطا در اتصال';
  }
}
window.fvSendCode = fvSendCode;
window.fvConfirmCode = fvConfirmCode;
function showMaintenance(cfg) {
  const sc = document.getElementById('maintenance-screen');
  if (!sc) return;
  const t = document.getElementById('maint-title');
  const b = document.getElementById('maint-body');
  const bw = document.getElementById('maint-buttons');
  if (t && cfg.title) t.innerText = cfg.title;
  if (b && cfg.body) b.innerText = cfg.body;
  if (bw) {
    bw.innerHTML = '';
    (cfg.buttons || []).forEach(btn => {
      if (!btn || !btn.text) return;
      if (btn.url) {
        const a = document.createElement('a');
        a.className = 'btn-3d primary'; a.href = btn.url; a.target = '_blank';
        a.style.textDecoration = 'none'; a.style.textAlign = 'center';
        a.innerText = btn.text;
        bw.appendChild(a);
      } else {
        const el = document.createElement('button');
        el.className = 'btn-3d primary'; el.innerText = btn.text;
        el.onclick = () => { fetchAndApplySettings(); };
        bw.appendChild(el);
      }
    });
  }
  sc.classList.remove('hidden');
}
function hideMaintenance() {
  const sc = document.getElementById('maintenance-screen');
  if (sc) sc.classList.add('hidden');
}
window.showMaintenance = showMaintenance;
window.hideMaintenance = hideMaintenance;

function hideSplash() {
  const sp = document.getElementById('splash-screen');
  if (sp) {
    sp.classList.add('hidden');
    sp.style.display = 'none';
  }
}
window.hideSplash = hideSplash;

// Connection lost handler: offline=splash, otherwise silent (toast handled elsewhere)
function showConnectionLost(mode) {
  if (mode === 'offline' || !navigator.onLine) {
    // Full internet outage → splash with status
    if (currentUser) {
      showSplash('اتصال اینترنت قطع است — در انتظار شبکه...', false);
    }
  }
  // Otherwise: stay silent, background reconnect handles it
}
window.showConnectionLost = showConnectionLost;
function hideDisconnect() {/* legacy no-op (3D dialog removed) */}
window.hideDisconnect = hideDisconnect;

// Manual retry (kept for splash retry button)
window.retrySplashConnection = function () {
  _wsRetries = 0;
  if (_reconnectTimer) {
    clearTimeout(_reconnectTimer);
    _reconnectTimer = null;
  }
  if (authToken) {
    connectWS(() => {
      hideSplash();
      hideConnToast();
    }, () => {});
  } else {
    location.reload();
  }
};

// Auto-reconnect on page visibility / focus change
let _visibilityReconnectScheduled = false;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && authToken) {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      if (!_visibilityReconnectScheduled) {
        _visibilityReconnectScheduled = true;
        setTimeout(() => {
          _visibilityReconnectScheduled = false;
          if (!socket || socket.readyState !== WebSocket.OPEN) {
            _wsRetries = 0;
            connectWS();
          }
        }, 500);
      }
    }
  }
});
// Window focus also triggers reconnect
window.addEventListener('focus', () => {
  if (authToken && (!socket || socket.readyState !== WebSocket.OPEN)) {
    _wsRetries = 0;
    connectWS();
  }
});
// Offline/online events
window.addEventListener('offline', () => {
  console.warn('[Net] Offline');
  if (currentUser) showSplash('اتصال اینترنت قطع است — در انتظار شبکه...', false);
});
window.addEventListener('online', () => {
  console.log('[Net] Online');
  if (authToken) {
    _wsRetries = 0;
    if (_reconnectTimer) {
      clearTimeout(_reconnectTimer);
      _reconnectTimer = null;
    }
    connectWS(() => {
      hideSplash();
      hideConnToast();
    });
  }
});
function send(type, payload = {}) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({
    type,
    payload
  }));
}
window.BBRoomVoice?.setup({
  send(type, payload) {
    if (!currentUser || !socket || socket.readyState !== WebSocket.OPEN) return false;
    send(type, payload); return true;
  },
  token: () => authToken, notify: toast
});
window.BBStaffRoom?.setup({ send, token: () => authToken, notify: toast, render: (...args) => renderStaffHistory(...args) });
window.BBFriendStories?.setup({ token: () => authToken, notify: toast, profile: () => currentUser, openProfile:(...args) => showUserProfile(...args),
  async targets() {
    await Promise.all([loadRooms(), loadPmPreviews()]);
    const groups = ROOMS.filter(r => r.isOpen && !r.banned && /^(public|[rp]_[a-z0-9_]{2,24})$/.test(r.id))
      .map(r => ({ kind:'room', id:r.id, label:r.name || r.id, avatar:r.avatar }));
    const contacts = friends.filter(f => !f.blockedByMe && f.username && !f.saved)
      .map(f => ({ kind:'pm', username:f.username, label:'@' + f.username, avatar:f.avatar }));
    return [...groups, ...contacts];
  }
});
window.BBMatchOffers?.setup({ send, inGeneral: () => chatState.inChatroom && currentRoom?.id === 'public',
  async enter(offer) {
    if (gameState.inGame || gameState.inQueue) return toast('ابتدا از بازی فعلی خارج شو', 'error');
    const yes = await customConfirm({ title: 'پیوستن به بازی', message: `به صف ${offer.title} بپیوندی؟`, confirmText: 'پیوستن' });
    if (!yes) return;
    if (/^[a-f0-9]{32}$/.test(offer.lobbyId || '')) {
      goto('chats');
      if (!chatState.inChatroom || currentRoom?.id !== 'public') enterRoom('public');
      return send('join-game-room', { messageId: offer.lobbyId });
    }
    if (['chess','ludo','billiards'].includes(offer.mode)) {
      const count = offer.seats === 4 ? 4 : 2;
      return openHostedGame(offer.mode, 'mode=online&source=offer&count=' + count);
    }
    if (['competitive','scoring','friendly','elimination'].includes(offer.mode)) {
      if (chatState.inChatroom) exitChatroom();
      joinGame(offer.mode, 'offer');
    }
  }
});
window.BBChatMedia?.setup({
  token: () => authToken, notify: toast, quota: (...args) => noteMediaQuota(...args), quotaOk: (...args) => mediaQuotaOk(...args),
  target: () => !chatState.inChatroom ? null : chatState.type === 'pm'
    ? { to: chatState.partner, replyTo: chatState.replyTo?.id }
    : currentRoom?.id ? { room: currentRoom.id, replyTo: chatState.replyTo?.id } : null,
  clearReply(target) {
    if (target.replyTo && chatState.replyTo?.id === target.replyTo) cancelReply();
  },
  accept(data, target) {
    if (target.room === 'staff_private') window.BBStaffRoom?.append(data.staffItem);
    else if (data.message) handleWS({ type: target.room ? 'new_message' : 'pm', payload: data.message });
    else if (chatState.inChatroom && chatState.type === 'pm' && chatState.partner === target.to) send('get-pm-history', { withUsername: target.to, page: true });
    else if (chatState.inChatroom && currentRoom?.id === target.room) send('get-room-history', { roomId: target.room, page: true });
  }
});
function handleWS(data, onSuccess, onFail) {
  if (window.BBRoomVoice?.handle(data)) return;
  if (window.BBMatchOffers?.handle(data)) return;
  if (data.type === 'staff-room-item') { window.BBStaffRoom?.append(data.payload); return; }
  if (data.type === 'staff-room-poll') {
    const update = data.payload;
    window.BBStaffRoom?.pollUpdate(update);
    const m = allMessages.staff_private?.find(item => item.id === update.messageId);
    if (m?.poll) { m.poll = { ...m.poll, ...update.poll }; repaintPoll(m.id); }
    return;
  }
  var _data$payload;
  switch (data.type) {
    case 'settings_update':
      // Store the value globally so it persists across page navigations
      if (data.payload?.key) window['_setting_' + data.payload.key] = data.payload.value;
      applySettingValue(data.payload?.key, data.payload?.value);
      // OTP toggle: update runtime flag and re-check forced verification
      if (data.payload?.key === 'otpEnabled') {
        window._otpEnabled = data.payload.value !== false;
        checkForcedVerify();
      }
      // If shop is open right now, force re-apply visibility
      if (currentPage === 'shop') {
        setTimeout(() => applySettingValue(data.payload?.key, data.payload?.value), 100);
      }
      break;
    case 'maintenance_on':
      showMaintenance(data.payload || {});
      break;
    case 'maintenance_off':
      hideMaintenance();
      break;
    case 'announcement_dismiss':
      document.querySelectorAll('.announce-overlay').forEach(el => el.remove());
      document.body.classList.remove('announce-lock');
      break;
    case 'need_verify':
      if (data.payload && data.payload.msg) toast(data.payload.msg, 'error');
      showForcedVerifyDialog();
      break;
    case 'force_logout':
      hideChatNoticeBanner();
      window.BBFriendStories?.close();
      stopChatroomSong();
      window.BBStaffRoom?.close();
      // Logged out from another device/browser → clear local session and go to login
      try { delCookie('bb_token'); } catch (e) {}
      try { localStorage.removeItem('bb_bb_token'); } catch (e) {}
      authToken = null;
      currentUser = null;
      try { if (socket) socket.close(); } catch (e) {}
      location.reload();
      break;
    case 'auth_success':
      const isFirstAuth = !currentUser;
      currentUser = data.payload.user;
      connectChatLists(currentUser.id);
      syncPrivateView();
      window.BBRoomVoice?.reconnect();
      window.BBStaffRoom?.reconnect();
      if (onSuccess) onSuccess();
      $('login-page').style.display = 'none';
      $('register-page').style.display = 'none';
      $('chat-app').style.display = 'flex';
      resetChatAttention(currentUser?.id || '');
      updateUserUI();
      // Hide splash + connection toast on successful (re)connect
      hideSplash();
      hideConnToast();
      if (_reconnectTimer) {
        clearTimeout(_reconnectTimer);
        _reconnectTimer = null;
      }
      _wsRetries = 0;
      flushOutbox();
      checkGiftDeepLink();
      openGroupChatLink();
      openFriendStoryLink();
      setTimeout(() => { try { checkYaldaPrize(); } catch (_) {} }, 900);
      if (isFirstAuth && window.parent !== window && new URLSearchParams(location.search).get('webk') === '1') {
        applyNewGameSection(new URLSearchParams(location.search).get('section') || 'playboard');
        window.parent.postMessage({type:'bb-game-ready'}, location.origin);
      }
      // Only go to playboard on FIRST authentication, not on reconnect
      // (preserves user's current page after disconnect)
      if (isFirstAuth) {
        // On first auth, ensure we're on a valid page
        if (!currentPage || currentPage === 'login') {
          setTimeout(() => goto('playboard'), 50);
        }
        // Load economy info for game mode cards
        loadEconomyInfo();
        loadStories();   // item 30: the stories strip above the official channel
      }
      // Clear stale "loading..." placeholders in chat list
      const ml = $('messages-list');
      if (ml && ml.innerHTML.includes('بارگذاری')) ml.innerHTML = '';
      refreshVisibleChatLists();
      break;
    case 'auth_fail':
      delCookie('bb_token');
      authToken = null;
      currentUser = null;
      if (onFail) onFail();
      hideSplash();
      $('chat-app').style.display = 'none';
      $('register-page').style.display = 'none';
      $('login-page').style.display = 'flex';
      $('login-error').innerText = ((_data$payload = data.payload) === null || _data$payload === void 0 ? void 0 : _data$payload.error) || 'لطفا دوباره وارد شوید';
      break;
    case 'init_data':
      if (data.payload.publicMessages) {
        const next = new Map((allMessages.public || []).map(item => [item.id, item]));
        for (const item of data.payload.publicMessages) next.set(item.id, item);
        allMessages.public = trimMsgList([...next.values()].sort((a,b) => Number(a.created_at || a.time) - Number(b.created_at || b.time)), displayHistoryLimit(false));
      }
      renderRoomCard();
      break;
    case 'chat-list-summary':
      applyChatListSummary(data.payload || {});
      break;
    case 'new_message':
      {
        const m = data.payload;
        if (!allMessages[m.roomId]) allMessages[m.roomId] = [];
        if (allMessages[m.roomId].some(item => item.id === m.id)) break;
        allMessages[m.roomId].push(m);
        const own = isOwnChatMessage(m);
        noteGroupMessage(m,own);
        trimMsgList(allMessages[m.roomId], displayHistoryLimit(false));
        if (m.roomId === 'public') updatePublicLastMsg();
        updateCustomRoomPreviewById(m.roomId);
        if (m.roomId === OFFICIAL_ROOM_ID) updateOfficialCard();
        if (chatState.inChatroom && currentRoom && currentRoom.id === m.roomId) {
          appendLiveChatMessage(m,false,own);
        }
        break;
      }
    case 'mention':
      if (data.payload?.roomId) showChatNoticeBanner(data.payload);
      break;
    case 'room-attention':
      groupReceipt(data.payload.roomId,data.payload.attention);
      break;
    case 'gift_received':
      {
        /* The notification row is already stored server-side; this is the in-the-moment
           signal, and tapping it opens the gift that just arrived. */
        const _gp = data.payload || {};
        toast((_gp.emoji || '🎁') + ' ' + (_gp.from || '') + ' یک ' + (_gp.title || 'هدیه') + ' برای شما فرستاد');
        if (_gp.code) setTimeout(() => openGiftByCode(_gp.code), 900);
        buzz(45);
      }
      break;
    case 'message_deleted':
      {
        /* Messages are keyed by data-msg-id, not by element id, so the old
           $('msg-'+id) lookup never matched and deleted messages stayed on screen. */
        const _dead = document.querySelector('[data-msg-id="' + (data.payload.messageId || '') + '"]');
        if (_dead) _dead.closest('.message-wrap')?.remove();
        if (data.payload.isPm) {
          // Remove from all PM threads (we don't know which one without checking)
          for (const k in pmMessages) {
            pmMessages[k] = pmMessages[k].filter(m => m.id !== data.payload.messageId);
          }
        } else {
          const list = allMessages[data.payload.roomId];
          if (list) allMessages[data.payload.roomId] = list.filter(m => m.id !== data.payload.messageId);
        }
        break;
      }
    case 'message_edited':
      {
        if (data.payload.isPm) {
          for (const k in pmMessages) {
            const m = pmMessages[k].find(x => x.id === data.payload.messageId);
            if (m) {
              m.content = data.payload.newText;
              m.edited = true;
            }
          }
        } else {
          const list = allMessages[data.payload.roomId];
          if (list) {
            const m = list.find(x => x.id === data.payload.messageId);
            if (m) {
              m.content = data.payload.newText;
              m.edited = true;
            }
          }
        }
        const div = $('msg-' + data.payload.messageId);
        if (div) {
          const t = div.querySelector('.msg-text');
          if (t) t.innerHTML = linkifyText(escapeHtml(data.payload.newText));
          const foot = div.querySelector('.msg-foot');
          if (foot && !foot.querySelector('.bb-edited')) foot.insertAdjacentHTML('afterbegin',editedMessageLabel());
        }
        break;
      }
    /* Item 17: a tally is shared state - it changes for every reader the moment anybody votes, so it
       arrives by broadcast rather than being polled. The payload carries no myVote (it is different
       for every reader, so there is no one right value to send), which is why this reader's own
       choice is kept from what was already on the object. */
    case 'poll_update':
      {
        const _pu = data.payload || {};
        const _pm = _pu.messageId && _pu.poll ? findMessageById(_pu.messageId) : null;
        if (_pm) {
          _pm.poll = Object.assign({}, _pu.poll, { myVote: (_pm.poll && _pm.poll.myVote) || [] });
          repaintPoll(_pu.messageId);
        }
      }
      break;
    /* Item 33: a join changes the card for everybody looking at it, so it arrives by broadcast. As with
       a poll tally the payload carries no `mine`/`isHost` - they are different for every reader - so this
       reader's own membership is kept from what was already on the object. A card that has just started
       is the exception: the players are in the game, and status alone tells the rest of the room. */
    case 'lobby_update':
      {
        const _lu = data.payload || {};
        const _lm = _lu.messageId && _lu.lobby ? findMessageById(_lu.messageId) : null;
        if (_lm) {
          /* Assigned outright, not merged: the payload carries the whole member list, and
             normalizeLobby() re-derives this reader's own membership from it on the way to the screen.
             Nothing about the card is worth preserving across an update. */
          _lm.lobby = _lu.lobby;
          repaintLobby(_lu.messageId);
          /* رومِ بازی‌های مستقل (شطرنج/منچ/بیلیارد) با پر شدن شروع می‌شود: اعضای آنلاین
             خودکار به صفحهٔ همان بازی با حالت آنلاین می‌روند تا بازی شروع شود. */
          if (_lm.lobby && _lm.lobby.status === 1 && ['chess','ludo','billiards'].includes(_lm.lobby.mode)) {
            const me = (currentUser && currentUser.username) || '';
            const isMember = me && (_lm.lobby.members || []).some(mm => mm && mm.username === me);
            if (isMember && window._bbHostedLobbyOpen !== _lu.messageId) {
              window._bbHostedLobbyOpen = _lu.messageId;
              try { if (authToken) localStorage.setItem('bb_token', authToken); } catch (_) {}
              const extra = _lm.lobby.mode === 'ludo' ? '&count=2' : (_lm.lobby.mode === 'billiards' ? '&autostart=1' : '');
              const query = 'mode=online&source=chat&lobby=' + encodeURIComponent(_lu.messageId) + extra;
              setTimeout(() => { if (typeof openHostedGame === 'function') openHostedGame(_lm.lobby.mode, query); }, 90);
            }
          }
        }
      }
      break;
    /* «وقتی بازی در چت روم ارسال شد دیالوگ پنهان شود» - on the confirmation that it was really sent, so a
       refusal leaves the sheet up with its toast instead of closing over an invite that never existed. */
    case 'lobby_created':
      {
        const _gc = document.getElementById('gameroom-composer');
        if (_gc) _gc.remove();
        toast('روم بازی ساخته شد — منتطر بقیه باشید');
      }
      break;
    case 'message_pinned':
      if (currentRoom && currentRoom.id === data.payload.roomId) {
        currentRoom.pinned_message_id = data.payload.messageId;
        markPinnedBubble(data.payload.messageId);
        updatePinned();
      }
      break;
    case 'pm':
      handlePMReceived(data.payload);
      break;
    case 'pm_history':
      {
        if (readRoomHistoryPage(data.payload, true)) break;
        const _phMsgs = trimMsgList(data.payload.messages || [], displayHistoryLimit(true));
        const _phWith = data.payload.withUsername;
        pmMessages[_phWith] = _phMsgs;
        // Update lastMessage so the list sorts correctly (newest chat on top)
        if (_phMsgs.length > 0) {
          let _phF = friends.find(x => x.username === _phWith);
          if (!_phF) {
            _phF = { username: _phWith, isPmContact: true, unread: 0, lastMessage: null };
            friends.push(_phF);
          }
          _phF.lastMessage = _phMsgs[_phMsgs.length - 1];
        }
        if (chatState.inChatroom && chatState.type === 'pm' && chatState.partner === _phWith) {
          renderMessages(_phMsgs, true);
          /* Opening the conversation is the moment it counts as seen — the server flips
             is_read on this same request, so clearing the red badge here keeps the two
             in step. Until then the count survives reloads. */
          const _seen = friends.find(x => x.username === _phWith);
          if (_seen) _seen.unread = 0;
          updateChatNavBadge();
        }
        updatePrivateChatsList();
      }
      break;
    case 'room_history':
      {
        const _rh = data.payload;
        if (readRoomHistoryPage(_rh)) break;
        const _rhId = _rh.roomId || (_rh.room && _rh.room.id);
        allMessages[_rhId] = trimMsgList(_rh.messages || [], displayHistoryLimit(false));
        /* Merge instead of replace. The server row carries is_open / pinned_message_id,
           while the display name and type were chosen by enterChatroom; overwriting
           currentRoom outright lost those and — when this reply landed after the user
           had already moved into a PM — silently put a room back into currentRoom,
           which is what leaked room typing into the private chat. */
        const _open = chatState.inChatroom && chatState.type === 'room';
        if (_open && currentRoom && currentRoom.id === _rhId) {
          currentRoom = Object.assign({}, currentRoom, _rh.room || {}, {
            id: _rhId, name: currentRoom.name, type: currentRoom.type, pinnedPreview: _rh.pinned || null
          });
          groupReceipt(_rhId,_rh.attention);
          const s = roomHistoryWindow;
          s.firstRead = _rh.attention;
          if (s.jump || !findUnreadAnchor(allMessages[_rhId],s)) renderMessages(allMessages[_rhId]);
          updatePinned();
        }
      }
      break;
    case 'history-expired': {
      const state = roomHistoryWindow;
      if (state.name && state.name === (state.isPm ? data.payload.withUsername : data.payload.roomId)) {
        clearTimeout(state.timer); state.pending = null; state.next = null;
        state.seekUnread = false;
        renderRoomHistoryButton();
        resolveChatJump(state);
      }
      break;
    }
    /* Item 7: the room's reactions arrive as one map after its history, not attached to each
       message. Order does not matter - if this lands first the maps are simply read by the render
       that follows, and if it lands second the repaint below catches the bubbles already on screen. */
    case 'reactions_list':
      {
        const _rl = data.payload || {};
        if (_rl.counts) Object.assign(msgReactions, _rl.counts);
        if (_rl.mine) Object.assign(myReactions, _rl.mine);
        if (_rl.people) Object.assign(reactionPeopleByMessage, _rl.people);
        Object.keys(_rl.counts || {}).forEach(paintReactions);
      }
      break;
    case 'reaction_users': // آیتم ۳۸
      renderReactionUsers(data.payload || {});
      break;
    case 'message_reaction':
      {
        const _rx = data.payload || {};
        if (!_rx.messageId) break;
        const _n = _rx.counts || {};
        if (Object.keys(_n).length) msgReactions[_rx.messageId] = _n;
        else { delete msgReactions[_rx.messageId]; delete reactionPeopleByMessage[_rx.messageId]; }
        if (_rx.people?.length) reactionPeopleByMessage[_rx.messageId] = _rx.people;
        // Only the reactor learns which emoji is theirs; everyone else just gets the totals.
        if (currentUser && _rx.userId === currentUser.id) {
          if (_rx.emoji) myReactions[_rx.messageId] = _rx.emoji;
          else delete myReactions[_rx.messageId];
        }
        paintReactions(_rx.messageId);
      }
      break;
    case 'leaderboard':
      if (Array.isArray(data.weekly)) applyRankings(data.weekly, data.payload);
      break;
    case 'staff_list':
      staffList = Array.isArray(data.payload) ? data.payload : [];
      renderStaffOnList();
      preloadAvatars(staffList.map(u => u.avatar).filter(Boolean));
      break;
    /* ===== آیتم ۳۸: پاسخِ زنده به نوشتنِ پنل مدیریت =====
       سه مسیرِ /api/mod (بیو، نشان، عکس پروفایل) و لغو پرمیوم، پس از هر نوشتن این پیام را برای
       سوکت‌های همان کاربر می‌فرستند - ولی هیچ‌کس در سمت مشتری گوشش نمی‌داد. یعنی مدیر بیو را
       پاک می‌کرد یا تیک آبی می‌داد و صفحه‌ی خودِ کاربر تا راه‌اندازیِ بعدیِ برنامه همان قبلی
       می‌ماند. ادغام می‌شود نه جانشین: فیلدهای محلی که سرور نمی‌فرستد (توکن و مانندش) باید
       سرِ جایشان بمانند. */
    case 'profile_updated':
      if (currentUser && data.payload && data.payload.user) {
        Object.assign(currentUser, data.payload.user);
        updateUserUI();
        repaintOwnBubbles(); // آیتم ۵
      }
      break;
    /* ===== حذفِ عکس پروفایل از سوی پرسنل (آیتم ۴۳) =====
       سرور آواتار را در پایگاه‌داده به عکس پیش‌فرض برمی‌گرداند، ws.user را تازه می‌کند و همین
       پیام را می‌فرستد - ولی هیچ شنونده‌ای نداشت، پس کاربری که عکسش حذف شده بود تا راه‌اندازیِ
       بعدیِ برنامه همان عکسِ قبلی را روی صفحه‌ی خودش می‌دید. نشانی در payload نیست (پیام فقط
       نامِ ناظر را دارد) و تنها یک مسیرِ سرور این کار را می‌کند، که همیشه همین نشانی را می‌نویسد. */
    case 'avatar_removed_by_admin':
      if (currentUser) {
        currentUser.avatar = '/cdn/default-avatar.png';
        updateUserUI();
        repaintOwnBubbles(); // آیتم ۵
      }
      toast('عکس پروفایل شما از سوی مدیریت حذف شد', 'error');
      break;
    /* ===== پکِ استیکری که پنل به حساب کاربر می‌افزاید =====
       تنها فرستنده‌ی این پیام، مسیرِ «افزودن پک به کاربر» در پنل است. مثل مسیرِ خرید رفتار
       می‌کنیم، ولی موجودی را از خودِ سرور می‌خوانیم (loadMyInventory) نه از payload: پاسخِ
       معتبر همان جدول است، و اگر روزی action:'remove' هم اضافه شود همین شنونده درست کار می‌کند. */
    case 'inventory_update':
      loadMyInventory();
      if (data.payload && (data.payload.category === 'sticker_pack' || data.payload.category === 'sticker')) {
        if (SHOP_ITEMS_CLIENT.sticker) {
          const _ivPack = SHOP_ITEMS_CLIENT.sticker.find(s => s.id === data.payload.itemId);
          /* action:'remove' هم از همان اندپوینتِ ادمین میآید؛ owned را بیقیدوشرط true کردن
             یعنی پکی که پشتیبان پس گرفته در فروشگاه همچنان «✓ دارید» میماند. */
          if (_ivPack) _ivPack.owned = data.payload.action !== 'remove';
        }
        const _ivTab = document.querySelector('.shop-tab.active');
        if (_ivTab && _ivTab.dataset.shopTab === 'sticker' && currentPage === 'shop') renderShop('sticker');
        loadStickerPacksForPicker();
        refreshStickerPackSheet(data.payload.itemId);
      }
      if (data.payload && data.payload.action === 'add') toast('🎁 یک پک استیکر برای شما فعال شد', 'success');
      break;
    /* ===== gifts_updated: مدل/نمایشِ گیفتِ همین کاربر روی دستگاهِ دیگری عوض شد =====
       سرور بعد از ارتقای مدل این پیام را به سوکت‌های زندهٔ همان کاربر می‌فرستد. پیش‌تر هیچ
       شنونده‌ای نبود، پس ارتقا فقط روی همان دستگاه و پس از fetchِ دستی دیده می‌شد و روی
       جلسهٔ دوم کهنه می‌ماند — همان «بعضیاش بروز نمیشه». حالا قفسه/مدار دوباره لود می‌شود. */
    case 'gifts_updated':
      if (typeof loadMyGifts === 'function') loadMyGifts().catch(() => {});
      if (_viewingProfileOf && typeof loadProfileGifts === 'function') loadProfileGifts(_viewingProfileOf).catch(() => {});
      break;
    case 'coins_update':
      if (currentUser) {
        currentUser.coins = data.payload.coins;
        updateShopHud();
      }
      if (data.payload.gift) toast(`🎁 ${data.payload.gift} سکه دریافت کردید`);
      break;
    case 'gems_update':
      if (currentUser) {
        currentUser.gems = data.payload.gems;
        updateUserUI();
        updateGameModeCards();
      }
      if (data.payload.note) toast(`💎 ${data.payload.note}`);
      break;
    case 'gems_gift': {
      const gp = data.payload || {};
      if (typeof showGemsGiftDialog === 'function') showGemsGiftDialog(gp);
      break;
    }
    case 'game-entry-fail':
      toast(data.payload.msg || 'بلک جم کافی نیست', 'error');
      releaseLobbyButtons(); // item 33: a join refused for gems left a spinner on the card
      break;
    case 'level_up':
      // Level-up notification with celebration
      if (currentUser) {
        currentUser.level = data.payload.newLevel;
        currentUser.league = data.payload.newLeague;
        updateUserUI();
      }
      toast(`🎉 سطح ${data.payload.newLevel}! لیگ: ${leagueNameFromLevel(data.payload.newLevel)}`, 'success');
      // Optional: visual celebration on the level pill
      const pill = $('level-pill');
      if (pill) {
        pill.classList.add('level-up-anim');
        setTimeout(() => pill.classList.remove('level-up-anim'), 1500);
      }
      break;
    case 'shop_purchased':
      toast(data.payload.alreadyOwned ? 'این آیتم قبلاً ثبت شده است' : '✅ آیتم دریافت شد');
      if (currentUser) {
        const _prevInv = Array.isArray(currentUser.inventory) ? currentUser.inventory.slice() : [];
        currentUser.coins = data.payload.coins;
        if (typeof data.payload.gems === 'number') currentUser.gems = data.payload.gems;
        if (data.payload.user) {
          currentUser = data.payload.user;
          // publicUser() does not carry inventory — keep what we had loaded.
          currentUser.inventory = _prevInv;
        }
        // Track newly purchased item so chalk/packs unlock immediately
        if (data.payload.item && data.payload.item.id) {
          if (!currentUser.inventory) currentUser.inventory = [];
          if (!currentUser.inventory.includes(data.payload.item.id)) {
            currentUser.inventory.push(data.payload.item.id);
          }
          applyChalkInventory();
          // If sticker pack purchased → mark as owned in SHOP_ITEMS_CLIENT and reload sticker packs
          if (data.payload.item.category === 'sticker_pack' || data.payload.item.category === 'sticker') {
            // Update owned flag in SHOP_ITEMS_CLIENT.sticker
            if (SHOP_ITEMS_CLIENT.sticker) {
              const sp = SHOP_ITEMS_CLIENT.sticker.find(s => s.id === data.payload.item.id);
              if (sp) sp.owned = true;
            }
            // Re-render shop if on sticker tab
            const activeTab = document.querySelector('.shop-tab.active');
            if (activeTab && activeTab.dataset.shopTab === 'sticker' && currentPage === 'shop') {
              renderShop('sticker');
            }
            // Reload sticker picker so new pack appears immediately
            loadStickerPacksForPicker();
            /* آیتم ۱۴: اگر شیتِ پک باز است، همان لحظه از «قیمت 💎» به «✓ دارید» برود؛
               وگرنه کاربر خرید میکند و شیت همچنان دکمهی خرید نشان میدهد. */
            refreshStickerPackSheet(data.payload.item.id);
          }
          /* دستهٔ هشتم: خریدِ تخته (دستهٔ background) بلافاصله همان تخته را انتخاب و روی
             سرور ذخیره کند تا کاربر شکایتِ «خریدم ولی اعمال/ذخیره نشد» نداشته باشد.
             selectBoard خودش کوکی + currentUser.board + POSTِ ماندگاری را انجام می‌دهد. */
          if (data.payload.item.category === 'background' &&
              typeof window.selectBoard === 'function' && BOARD_THEMES[data.payload.item.id]) {
            window.selectBoard(data.payload.item.id);
          }
        }
        updateUserUI();
        loadMyInventory();
        /* Any open tab can change state after a purchase — an appearance card in particular
           has to swap its price button for a select button — so re-render whatever is open. */
        const _shopTab = document.querySelector('.shop-tab.active');
        if (_shopTab && currentPage === 'shop') renderShop(_shopTab.dataset.shopTab);
      }
      break;
    case 'chatroom_status':
      if (chatState.inChatroom && currentRoom?.id === data.payload.roomId) window.BBRoomVoice?.watch(currentRoom.id);
      toast(data.payload.open ? 'چت روم باز شد' : 'چت روم بسته شد', data.payload.open ? 'success' : 'error');
      break;
    case 'user-blocked':
      {
        const un = data.payload.username,
          blocked = data.payload.blocked;
        toast(blocked ? `«${un}» بلاک شد` : `بلاک «${un}» برداشته شد`, blocked ? 'error' : 'success');
        // Update cached viewed user + re-render profile if open
        if (window._lastViewedUser && window._lastViewedUser.username === un) {
          window._lastViewedUser.blockedByMe = blocked;
          renderProfileDialog(window._lastViewedUser, window._lastViewedUserPosts || []);
        }
        // If blocked, remove from local friends list view
        /* Item 13: the row keeps its own block flag, so the long-press sheet on
           a contact who was never a friend still offers the right verb, and an
           unblock puts the conversation back without waiting for a reload. */
        const _bf = friends.find(f => f.username === un);
        if (_bf) _bf.blockedByMe = blocked;
        if (blocked) friends = friends.filter(f => f.username !== un);
        updatePrivateChatsList();
        break;
      }
    /* آیتم ۲۰ (دستهٔ سوم): «چت روم ها از پنل سازنده توسط سازنده بشه اسم شون عکس
       پروفایل شون ویرایش کرد و حذف یا اضافه کرد چت روم رو». سازنده که چیزی را عوض
       کند هر کلاینتِ زنده باید فهرستش را تازه کند، نه اینکه تا اجرای بعدیِ اپ صبر
       کند. loadRooms خطا را بیصدا میخورد: یک بهروزرسانیِ از دست رفته که با rooms_changed
       بعدی جبران میشود بهتر از یک دیالوگِ خطا وسطِ چت است. */
    case 'rooms_changed':
      invalidateChatList('rooms');
      if (chatState.inChatroom && chatState.type === 'room') loadRooms();
      else refreshVisibleChatLists();
      break;

    /* مجازاتِ تازه از طرفِ سرناظرِ چتروم (یا یادآوریِ مجازاتِ موجود وقتی کاربر در
       اتاقِ بسته پیام میفرستد - سرور هر دو را با همین نوع میفرستد). کشِ ROOMS را
       درجا اصلاح میکنیم تا هم کارتِ فهرست و هم ورودیِ پیام از یک منبع بخوانند.
       hours در پیامِ یادآوری نیست، پس از until ساخته میشود. */
    case 'room-pen':
      {
        const rp = data.payload || {};
        const _r = findRoom(rp.roomId);
        if (_r) {
          if (rp.kind === 'ban') { _r.banned = true; _r.mutedUntil = 0; }
          else _r.mutedUntil = Number(rp.until) || 0;
        }
        const _open = chatState.type === 'room' && currentRoom && currentRoom.id === rp.roomId;
        /* اخراج یعنی بیرون: ماندن در اتاقی که سرور دیگر تاریخچه و ارسالش را نمیدهد
           یک صفحهٔ مرده است، نه یک اتاقِ ساکت. */
        if (rp.kind === 'ban' && _open) exitChatroom();
        const _rpHours = rp.hours || (rp.until ? Math.max(1, Math.ceil((Number(rp.until) - Date.now()) / 3600000)) : 0);
        const _rpDur = rp.until ? `${faDigits(_rpHours)} ساعت` : 'بهصورت دائم';
        const _rpLines = [
          `شما ${_rpDur} ${rp.kind === 'ban' ? 'از این چتروم اخراج' : 'در این چتروم سکوت'} شدید.`,
          rp.byUsername ? `توسط: ${rp.byUsername}` : '',
          rp.reason ? `دلیل: ${rp.reason}` : ''
        ].filter(Boolean);
        customConfirm({
          title: rp.kind === 'ban' ? 'اخراج از چتروم' : 'سکوت در چتروم',
          message: _rpLines.join(String.fromCharCode(10)),
          icon: rp.kind === 'ban' ? 'ban' : 'mute',
          iconClass: 'red',
          confirmText: 'متوجه شدم',
          hideCancel: true
        });
        renderCustomRoomCards();
        break;
      }

    /* پاک شدنِ مجازات: همان کش را برعکس میکنیم. اگر کاربر همان لحظه داخلِ همان
       اتاق است ورودی باید بیدرنگ آزاد شود، وگرنه تا خروج و ورودِ دوباره قفل میماند -
       همان دلیلی که applyComposerAccess تنها نقطهٔ گذاشتنِ کلاسِ room-muted است. */
    case 'room-pen-cleared':
      {
        const rc = data.payload || {};
        const _r2 = findRoom(rc.roomId);
        if (_r2) {
          if (rc.kind === 'ban') _r2.banned = false;
          else _r2.mutedUntil = 0;
        }
        if (chatState.type === 'room' && currentRoom && currentRoom.id === rc.roomId) applyComposerAccess();
        toast(rc.kind === 'ban' ? 'به چتروم برگردانده شدید' : 'سکوت شما برداشته شد', 'success');
        renderCustomRoomCards();
        break;
      }
    case 'chat-muted-notice':
      {
        const pm = data.payload || {};
        const codeTxt = pm.byCode ? ` (کد ناظر: ${pm.byCode})` : '';
        const dur = pm.permanent ? 'به‌صورت دائم' : `به مدت ${pm.hours || ''} ساعت`;
        customConfirm({
          title: 'محرومیت از چت روم',
          message: `شما ${dur} از ارسال پیام در چت روم محروم شدید${codeTxt}.${pm.reason ? '\nدلیل: ' + pm.reason : ''}`,
          icon: 'ban',
          iconClass: 'red',
          confirmText: 'متوجه شدم',
          hideCancel: true
        });
        break;
      }
    case 'purchase_done':
      {
        const p = data.payload || {};
        if (currentUser) {
          currentUser.coins = p.coins;
          if (p.isPremium) currentUser.isPremium = true;
          updateUserUI();
          applyChalkInventory && applyChalkInventory();
        }
        /* Item 34: the buyer of a gift must not be congratulated on premium they do not have, and the
           recipient - who pressed nothing - needs to be told where it came from. premiumExpires is
           taken from the payload so the days-left line on the profile is right immediately; the
           buyer's own copy of it arrives unchanged, which is exactly what a gift should do to it. */
        if (p.premiumExpires) currentUser && (currentUser.premiumExpires = p.premiumExpires);
        if (p.giftedTo) _giftPremiumArmed = ''; // spent - the server deleted the row when it claimed it
        if (p.giftedTo) toast(`🎁 اشتراک ${p.daysGranted} روزه به ${p.giftedTo} هدیه داده شد`, 'success');
        else if (p.giftFrom) toast(`🎁 ${p.giftFrom} یک اشتراک ${p.daysGranted} روزه به شما هدیه داد`, 'success');
        else if (p.daysGranted) toast(`✅ اشتراک ${p.daysGranted} روزه فعال شد`, 'success');
        else if (p.coinsGranted) toast(`✅ ${Number(p.coinsGranted).toLocaleString('fa-IR')} سکه اضافه شد`, 'success');
        // Refresh the shop if it's open
        const activeTab = document.querySelector('.shop-tab.active');
        if (activeTab && currentPage === 'shop') renderShop(activeTab.dataset.shopTab);
        // Reload inventory from server so newly purchased chalk/packs unlock immediately
        fetch('/api/my-inventory', { headers: { 'Authorization': 'Bearer ' + (localStorage.getItem('bb_token') || '') } })
          .then(r => r.json()).then(d => { if (d.success && currentUser) { currentUser.inventory = d.items || []; } }).catch(() => {});
        break;
      }
    case 'pm-unread-clear': {
      const f = friends.find(row => row.username === data.payload?.username);
      if (f?.unread && chatListTime(f.lastMessage) <= data.payload.through) {
        f.unread = 0;
        updateChatNavBadge();
        schedulePrivateChatsList();
      }
      break;
    }
    case 'pm-read':
      {
        const by = data.payload.byUsername;
        // Mark all my messages to this partner as read, refresh ticks if that PM is open.
        if (by && pmMessages[by]) {
          pmMessages[by].forEach(m => {
            const mineToThem = currentUser && (m.from === currentUser.username || m.username === currentUser.username || m.from_user_id === currentUser.id);
            if (mineToThem) {
              m.is_read = 1;
              m.isRead = true;
            }
          });
          if (chatState.type === 'pm' && chatState.partner === by) {
            document.querySelectorAll('.msg-ticks').forEach(t => {
              t.classList.add('read');
              t.title = 'خوانده شد';
              t.innerHTML = '<svg viewBox="0 0 22 16" width="18" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 8.5l3.5 3.5L11 5"/><path d="M9 11l1.2 1.2L17 5.5"/></svg>';
            });
          }
        }
        break;
      }
    case 'account-reset':
      if (currentUser) {
        currentUser.coins = data.payload.coins;
        currentUser.inventory = [];
        updateUserUI();
        applyChalkInventory && applyChalkInventory();
      }
      customConfirm({
        title: 'بازنشانی اکانت',
        message: `بخشی از موارد اکانت شما توسط ${data.payload.by || 'ناظر'} بازنشانی شد.`,
        icon: 'ban',
        iconClass: 'red',
        confirmText: 'باشه',
        hideCancel: true
      });
      break;
    case 'system':
      toast(data.payload.msg, 'error');
      /* Item 33: every refusal a join can meet - full, expired, already playing - comes back as a plain
         system line, so this is where the pressed button has to be released. A join that succeeded is
         answered by lobby_update, which replaces the card outright, so nothing here can undo that. */
      releaseLobbyButtons();
      break;
    case 'announcement':
      // Force=true: always show WS-pushed announcements immediately (like maintenance)
      _seenAnnouncements.delete(data.payload?.id); // clear cache so it shows again
      showAnnouncement(data.payload, true);
      break;
    case 'chat-slow':
      toast(data.payload.msg || 'آرام‌تر!', 'error');
      break;
    case 'chat-muted':
      toast(data.payload.msg || 'به دلیل اسپم موقتاً مسدود شدید', 'error');
      window._chatMutedUntil = Date.now() + (data.payload.wait || 180) * 1000;
      break;
    /* آیتم ۳۵: انتظارِ پله‌ای. سرور تصمیم می‌گیرد چند ثانیه، کلاینت فقط همان را نگه
       می‌دارد تا کاربر پیش از تمام شدنش دوباره تلاش نکند. */
    case 'chat-cooldown':
      toast(data.payload.msg || 'کمی صبر کنید', 'error');
      window._chatCoolUntil = Date.now() + (data.payload.wait || 10) * 1000;
      break;
    case 'banned':
      alert(data.payload.message || 'مسدود شدید');
      logout();
      break;
    case 'reports_list':
      pendingReports = data.payload;
      renderAdminReports();
      break;
    case 'new_report':
      /* The broadcast carries only ids, so re-read the joined rows when the panel is
         open; when it is closed just bump the tab badge. */
      pendingReports.unshift(data.payload);
      if ($('admin-panel') && $('admin-panel').classList.contains('active')) loadAdminReports();
      else updateModReportCount();
      if (isStaff()) toast('🚨 گزارش جدید');
      break;
    case 'report_handled':
      pendingReports = pendingReports.filter(r => r.id !== data.payload.reportId);
      renderAdminReports();
      break;
    case 'friend_requests':
      friendRequests = data.payload || [];
      updateRequestsBadge();
      renderFriendRequests();
      break;
    case 'friend_request_new':
      if (friendRequests.some(r => r.id === data.payload.id)) break;
      friendRequests.push(data.payload);
      updateRequestsBadge();
      renderFriendRequests();
      toast('🤝 درخواست دوستی جدید');
      break;
    case 'friend_request_sent':
      // I sent a request - track it for cancel button
      sentRequests[data.payload.toUsername] = data.payload.requestId;
      updateProfileDialogActions(data.payload.toUsername);
      toast('✅ درخواست ارسال شد');
      break;
    case 'friend_request_canceled_self':
      // I canceled my own request
      Object.keys(sentRequests).forEach(k => {
        if (sentRequests[k] === data.payload.requestId) delete sentRequests[k];
      });
      updateProfileDialogActions();
      break;
    case 'friend_request_canceled':
      // The other side canceled their request to me
      friendRequests = friendRequests.filter(r => r.id !== data.payload.requestId);
      updateRequestsBadge();
      renderFriendRequests();
      toast('کاربری درخواست دوستی خود را لغو کرد');
      break;
    /* ===== تأییدِ ردِ درخواست دوستی =====
       سرور این پیام را هم در مسیرِ موفق و هم وقتی درخواست دیگر باز نیست می‌فرستد، ولی شنونده‌ای
       نداشت. rejectFriend خودش ردیف را از فهرست برمی‌داشت، اما rejectFriendFromProfile فقط
       دیالوگ را می‌بست: پس ردکردنِ درخواست از برگه‌ی پروفایل، ردیف و شمارنده‌ی «درخواست‌ها» را
       دست‌نخورده می‌گذاشت. همان کاری که آیینه‌اش friend_request_canceled می‌کند - و روی فهرستی
       که پیش‌تر پالایش شده، بی‌اثر است. */
    case 'friend_request_rejected':
      friendRequests = friendRequests.filter(r => r.id !== (data.payload && data.payload.requestId));
      updateRequestsBadge();
      renderFriendRequests();
      break;
    case 'friend_status':
      // Response to checkFriendStatus
      friendStatusCache[data.payload.username] = data.payload;
      if (data.payload.status === 'sent' && data.payload.requestId) sentRequests[data.payload.username] = data.payload.requestId;
      updateProfileDialogActions(data.payload.username);
      break;
    case 'room_members':
      renderRoomMembers(data.payload);
      break;
    case 'friend_added':
      toast('✅ دوستی برقرار شد');
      if (data.payload.user) {
        /* An existing row may be the isPmContact placeholder for a conversation that predates
           the friendship — upgrade it in place instead of skipping, or the new friend would
           stay marked as a mere contact. */
        const un = data.payload.user.username;
        const at = friends.findIndex(f => f.username === un);
        if (at === -1) friends.push({ ...data.payload.user, online: true });
        else friends[at] = { ...friends[at], ...data.payload.user, isPmContact: false, online: true };
        updatePrivateChatsList();
      }
      friendRequests = friendRequests.filter(r => r.from_username !== data.payload.user.username);
      updateRequestsBadge();
      renderFriendRequests();
      updateChatFriendCount();
      break;
    case 'friend_removed':
      applyFriendRemoval(data.payload);
      break;
    case 'friends_list':
      if (chatListReady('private')) break;
      friends = data.payload || [];
      chatListMembershipReady = true;
      updatePrivateChatsList();
      updateChatFriendCount();
      updateChatNavBadge();
      break;
    case 'user_friends':
      if (data.payload.username === _viewingProfileOf) renderFriendsInProfile(data.payload.list);
      break;
    case 'notifications_list':
      notifications = (data.payload || []).filter(isVisibleNotification);
      updateNotifDot();
      if ($('notif-panel')?.classList.contains('visible')) renderNotifications();
      break;
    case 'notification_new': {
      const notice = data.payload;
      if (!isVisibleNotification(notice) || (notice.id && notifications.some(n => n.id === notice.id))) break;
      if (notice.type === 'private_message' && focusedDm() && notice.link_room?.toLowerCase() === 'pm:' + focusedDm().toLowerCase()) break;
      notifications.unshift({...notice, created_at:notice.created_at || notice.time || Date.now()});
      if (notifications.length > 50) notifications.length = 50;
      updateNotifDot();
      if ($('notif-panel')?.classList.contains('visible')) renderNotifications();
      if (notice.type === 'private_message') {
        // در قابِ New اعلان به‌وسیلهٔ همان نسخه نمایش داده می‌شود؛ زنگ اینجا هم به‌روز می‌ماند.
        if (document.body.classList.contains('bb-new-embedded') || !gamePref('toasts')) break;
        const from = notice.link_room?.startsWith('pm:') ? notice.link_room.slice(3) : '';
        if (from && notice.link_msg) showChatNoticeBanner({
          from, avatar:friends.find(friend => friend.username === from)?.avatar,
          title:notice.title, roomName:'پیوی', preview:notice.message,
          roomId:notice.link_room, messageId:notice.link_msg
        });
        else toast('🔔 ' + notice.title);
        break;
      }
      // اشاره و هدیه هرکدام بنر خودشان را دارند؛ این رویداد فقط شمارِ زنگ را تازه می‌کند.
      if (notice.type !== 'mention' && notice.type !== 'gift') toast('🔔 ' + notice.title);
      break;
    }
    case 'typing':
      {
        /* One indicator element serves both the chat room and private chats, so the
           event has to be matched against the conversation that is open right now: a
           room event may only paint it while that same room is on screen, and a private
           one only inside that partner's chat. Keyed off chatState.type rather than
           "whichever of currentRoom / chatState.partner happens to be set", which is
           what used to let chat-room typing surface inside a PM. */
        const p = data.payload;
        const el = $('typing-indicator');
        if (!el || !chatState.inChatroom) break;
        const isRoomEvent = !!p.roomId;
        const mine = isRoomEvent
          ? (chatState.type === 'room' && currentRoom && currentRoom.id === p.roomId)
          : (chatState.type === 'pm' && chatState.partner === p.username);
        if (!mine) break;
        if (p.isTyping) {
          el.innerText = `✏️ ${p.username} در حال تایپ...`;
          clearTimeout(window._typingHide);
          window._typingHide = setTimeout(() => { el.innerText = ''; }, 2000);
        } else {
          el.innerText = '';
        }
      }
      break;
    case 'game-joined-queue':
      gameState.inQueue = true;
      showGameScreen();
      $('queue-info').innerText = `جایگاه: ${data.payload.position}`;
      break;
    case 'game-queue':
      $('queue-info').innerText = `${data.payload.waitingCount} نفر — ${data.payload.needed} نفر دیگر مانده`;
      if (data.payload.players) renderGameWaitingPlayers(data.payload.players);
      break;
    case 'game-ready':
      /* Item 33: a lobby player is standing in a chat room, not in the queue overlay, and onGameReady
         assumes the game screen is already up because matchmaking got there through joinGame(). Raise it
         here for whoever did not, or the ready countdown runs on a screen nobody can see. */
      if (!$('game-screen').classList.contains('active')) showGameScreen();
      onGameReady(data.payload);
      break;
    case 'game-rejoin':
      onGameRejoin(data.payload);
      if (typeof applyYaldaDuelButtonState === 'function') applyYaldaDuelButtonState();
      break;
    case 'game-player-left':
      toast(`${data.payload.username || 'یک بازیکن'} از بازی خارج شد`);
      break;
    case 'game-start':
      onGameStart(data.payload);
      if (typeof applyYaldaDuelButtonState === 'function') applyYaldaDuelButtonState();
      break;
    case 'game-new-round':
      onNewRound(data.payload);
      if (typeof applyYaldaDuelButtonState === 'function') applyYaldaDuelButtonState();
      break;
    case 'game-time':
      gameState.timeLeft = data.payload.timeLeft;
      $('game-time').innerText = gameState.timeLeft;
      break;
    case 'game-time-extended':
      gameState.timeLeft = data.payload.timeLeft;
      $('game-time').innerText = gameState.timeLeft;
      toast(`⏰ ${data.payload.by} ${data.payload.addedSeconds || 30} ثانیه اضافه کرد`);
      break;
    case 'game-hint-revealed':
      {
        var _data$payload2, _data$payload3;
        const arr = ((_data$payload2 = data.payload) === null || _data$payload2 === void 0 ? void 0 : _data$payload2.revealed) || [];
        arr.forEach(({
          idx,
          ch
        }) => {
          const cell = document.querySelector(`.guess-blank[data-idx="${idx}"]`);
          if (cell) {
            cell.innerText = ch;
            cell.classList.add('hint', 'filled');
          }
        });
        const removed = ((_data$payload3 = data.payload) === null || _data$payload3 === void 0 ? void 0 : _data$payload3.removedOptions) || [];
        removed.forEach(w => {
          const btn = document.querySelector(`.word-option-btn[data-word="${encodeURIComponent(w)}"]`);
          if (btn) {
            btn.classList.add('wrong');
            setTimeout(() => btn.classList.add('removed'), 300);
          }
        });
        break;
      }
    case 'game-topic-changed':
      {
        const p = data.payload || {};
        if (p.word) {
          gameState.word = p.word;
          applyWordBlanks(p.word, p.wordLength, true);
          const wb = $('gwb-word');
          if (wb) wb.innerText = p.word;
        }
        if (p.options) renderWordOptions(p.options);
        clearCanvas();
        toast('موضوع تغییر کرد');
        break;
      }
    case 'game-guess-result':
      {
        const p = data.payload || {};
        if (p.correct) {
          // Lock all options green
          document.querySelectorAll('.word-option-btn').forEach(b => {
            b.classList.add('disabled');
            if (b.dataset.selected) b.classList.add('correct');
          });
          const ub = $('btn-guess-unlock');
          if (ub) ub.style.display = 'none';
          toast('✅ حدس درست بود!' + (p.bonus ? ' +' + p.bonus + ' امتیاز' : ''), 'success');
          buzz(90);
        } else if (p.lockedOut) {
          // Lock all options + show "guess again" button
          document.querySelectorAll('.word-option-btn').forEach(b => {
            b.classList.add('disabled');
            if (b.dataset.word === encodeURIComponent(p.attempted || '')) b.classList.add('wrong');
          });
          const ub = $('btn-guess-unlock');
          if (ub) ub.style.display = 'flex';
          if (typeof applyYaldaDuelButtonState === 'function') applyYaldaDuelButtonState();
          const lockedDuel = typeof yaldaDuelRestricted === 'function' && yaldaDuelRestricted();
          toast(lockedDuel ? '❌ اشتباه بود! حدس دوباره در دوئل تورنمنت یلدا غیرفعال است' : '❌ اشتباه بود! برای حدس دوباره ۳ بلک جم پرداخت کن', 'error');
        }
        break;
      }
    case 'game-guess-unlocked':
      // Re-enable options
      document.querySelectorAll('.word-option-btn').forEach(b => {
        b.classList.remove('disabled', 'wrong');
        delete b.dataset.selected;
      });
      $('btn-guess-unlock').style.display = 'none';
      toast('گزینه‌ها باز شدند', 'success');
      break;
    case 'game-draw':
      drawRemote(data.payload);
      break;
    case 'game-clear':
      clearCanvas();
      break;
    case 'game-correct': {
      const p = data.payload;
      toast(`✅ ${p.username} درست حدس زد!` + (p.bonus ? ` +${p.bonus} امتیاز` : '') + (p.drawerGain ? ` • نقاش +${p.drawerGain}` : ''));
      // Flash the guessing player's card GREEN
      flashPlayerFrame(p.username, 'correct');
      gameState.players = (gameState.players || []).map(pl => {
        const sc = p.scores.find(s => s.username === pl.username);
        return sc ? { ...pl, score: sc.score } : pl;
      });
      updateGamePlayersGrid(gameState.players);
      break;
    }
    case 'game-wrong-guess': {
      const p2 = data.payload;
      toast(`❌ ${p2.username} اشتباه حدس زد!`, 'error');
      // Flash the guessing player's card RED
      flashPlayerFrame(p2.username, 'wrong');
      break;
    }
    case 'game-round-end':
      toast(`کلمه: ${data.payload.word}` + (data.payload.drawerPenalty ? ` • نقاش ${data.payload.drawerPenalty}- جریمه شد` : ''));
      gameState.players = (gameState.players || []).map(p => {
        const sc = data.payload.scores.find(s => s.username === p.username);
        return sc ? {
          ...p,
          score: sc.score
        } : p;
      });
      updateGamePlayersGrid(gameState.players);
      break;
    case 'game-intermission':
      showIntermissionDialog(data.payload);
      break;
    case 'game-quick-msg':
      showGameQuickMsg(data.payload);
      break;
    case 'game-end':
      onGameEnd(data.payload);
      break;
    /* ===== شطرنج =====
       صفحهٔ شطرنج سه‌بعدی حالا یک صفحهٔ مستقل در /chess/ است و سوکت و وضعیتِ
       بازی را خودش مدیریت می‌کند؛ این سوکتِ چت به پیام‌های شطرنج کاری ندارد. */
    case 'chess-queue': case 'chess-start': case 'chess-rejoin': case 'chess-move':
    case 'chess-clock': case 'chess-move-ack': case 'chess-draw-offer':
    case 'chess-draw-declined': case 'chess-end':
      break;
  }
}
function isStaff() {
  return currentUser && ['creator', 'senior', 'moderator', 'support'].includes(currentUser.role);
}
function updateUserUI() {
  if (!currentUser) return;
  updateShopHud();
  // Cheap and idempotent, and this runs after every profile refresh, so the purchased
  // background follows the account without a separate boot hook.
  applyAppTheme();

  // ---- Topbar avatar + level badge ----
  // Previously an inline script in index.html tried to do this by reading a
  // 'me_cache' localStorage key that nothing ever wrote, so the topbar always
  // showed the placeholder initial and «Level 1». Driven from currentUser now.
  const tbLevel = $('tb-level-num');
  if (tbLevel) tbLevel.innerText = (currentUser.level || 1).toLocaleString('fa-IR');
  const tbImg = $('tb-avatar-img');
  const tbInit = $('tb-avatar-init');
  const hasAvatar = currentUser.avatar && currentUser.avatar !== '/cdn/default-avatar.png';
  if (tbImg && hasAvatar) {
    if (tbImg.getAttribute('src') !== currentUser.avatar) tbImg.src = cachedImgSrc(currentUser.avatar);
    tbImg.style.display = 'block';
    if (tbInit) tbInit.style.display = 'none';
  } else {
    if (tbImg) tbImg.style.display = 'none';
    if (tbInit) {
      tbInit.innerText = getInitial(currentUser.username);
      tbInit.style.display = '';
    }
  }

  const setUname = $('settings-uname');
  if (setUname) setUname.innerText = currentUser.username;
  const setBadge = $('settings-badge');
  if (setBadge) setBadge.innerHTML = nameMarksHtml(currentUser, badgeSvg(currentUser.badge));   // آیتم ۶ (دستهٔ سیزدهم) + آیتم ۲ (چهاردهم): گیفت جلوی نام؛ اگر پرسنل، فقط گیفت
  const badgePreference = $('prefer-name-verification');
  if (badgePreference) {
    badgePreference.setAttribute('aria-pressed',String(!!currentUser.preferVerification));
    badgePreference.querySelector('.toggle')?.classList.toggle('on',!!currentUser.preferVerification);
  }
  const setInit = $('settings-avatar-initial');
  if (setInit) setInit.innerText = getInitial(currentUser.username);
  const setImg = $('settings-avatar-img');
  if (setImg && currentUser.avatar && currentUser.avatar !== '/cdn/default-avatar.png') {
    setImg.src = cachedImgSrc(currentUser.avatar);
    setImg.style.display = 'block';
    if (setInit) setInit.style.display = 'none';
  }
  const setRoleLine = $('settings-role-line');
  if (setRoleLine) setRoleLine.innerText = `${roleLabel(currentUser.role)} | ${leagueNameFromLevel(currentUser.level || 1)}`;

  // Original stat-3 cards (plays / wins / losses)
  const setEl = (id, val) => {
    const e = $(id);
    if (e) e.innerText = val;
  };
  setEl('set-plays', (currentUser.plays || 0).toLocaleString('fa-IR'));
  setEl('set-wins', (currentUser.wins || 0).toLocaleString('fa-IR'));
  setEl('set-losses', (currentUser.losses || 0).toLocaleString('fa-IR'));

  // Info card values
  setEl('set-level-val', (currentUser.level || 1).toLocaleString('fa-IR'));
  setEl('set-league-val', leagueNameFromLevel(currentUser.level || 1));
  setEl('set-plays-val', (currentUser.plays || 0).toLocaleString('fa-IR'));
  setEl('set-guesses-val', (currentUser.guesses || 0).toLocaleString('fa-IR'));
  setEl('set-room-val', provinceLabel(currentUser.province));
  setEl('set-coins-val', (currentUser.coins || 0).toLocaleString('fa-IR'));

  // XP progress bar (level progress within current 10-level band)
  const xpFill = $('gamer-xp-fill');
  if (xpFill) {
    const lvl = currentUser.level || 1;
    const pct = Math.max(8, Math.min(100, lvl % 10 / 10 * 100 || 50));
    xpFill.style.width = pct + '%';
  }

  // Item 1: the rest of the redesigned settings hero — handle, tags, bio, gems, medals.
  updateSettingsHero();

  // Settings dialog "current" labels
  setEl('sdr-username-current', currentUser.username);
  setEl('sdr-bio-current', currentUser.bio || 'بدون بیوگرافی');
  setEl('sdr-province-current', provinceLabel(currentUser.province));
  setEl('sdr-phone-current', currentUser.phone || '-');
  // Last-seen privacy toggle state
  const lsToggle = $('toggle-lastseen');
  if (lsToggle) lsToggle.classList.toggle('on', !!currentUser.lastSeenHidden);
  const lsSub = $('sdr-lastseen-sub');
  if (lsSub) lsSub.innerText = currentUser.lastSeenHidden ? 'مخفی است (برای نمایش دوباره خاموش کنید)' : 'فعال‌سازی: ۱٬۲۵۰ سکه';

  // Chatroom row in the conversations list (its label depends on the user's province)
  renderRoomCard();
  if (isStaff()) {
    const ss = $('staff-section');
    if (ss) ss.style.display = 'block';
    const sc = $('staff-code-display');
    if (sc) sc.innerText = currentUser.staffCode || '-';
    const js = $('judge-section');
    if (js) js.style.display = 'block';
  } else {
    const ss = $('staff-section');
    if (ss) ss.style.display = 'none';
  }
}

/* ===== Item 1: the redesigned settings page =====
   The hero, stat row and segmented control are the same components the profile sheet uses, so
   this fills them from `currentUser` instead of a fetched profile. Everything here is
   defensive about missing elements: the same updateUserUI() runs before login, when none of
   these nodes have been painted yet. */
function updateSettingsHero() {
  if (!currentUser) return;
  const handle = $('st-handle');
  if (handle) handle.textContent = '@' + currentUser.username;
  const bio = $('st-bio');
  if (bio) {
    bio.textContent = currentUser.bio || 'بدون بیوگرافی';
    bio.classList.toggle('empty', !currentUser.bio);
  }
  // Same frame, halo and cover rules as the profile sheet — one look in both places.
  applyLeagueRing($('st-avatar-frame'), currentUser.league);
  applyHalo($('st-avatar-frame'), currentUser.halo);
  paintGiftRim($('st-avatar-frame'), currentUser.giftBadge);
  applyCover($('st-cover'), currentUser.cover, currentUser.coverUrl, (currentUser.giftBadge && currentUser.giftBadge.bg) || null); // item 36
  const vip = $('st-vip');
  if (vip) vip.style.display = currentUser.isPremium ? '' : 'none';
  const gems = $('st-gems');
  if (gems) gems.innerText = Number(currentUser.gems || 0).toLocaleString('fa-IR');
  const pts = $('st-points');
  if (pts) pts.innerText = Number(currentUser.points || 0).toLocaleString('fa-IR');
  const fr = $('st-friends');
  if (fr) fr.innerText = friendCount().toLocaleString('fa-IR');
  const wr = $('st-winrate');
  if (wr) {
    const plays = Number(currentUser.plays || 0);
    wr.innerText = (plays ? Math.round(Number(currentUser.wins || 0) / plays * 100) : 0)
      .toLocaleString('fa-IR') + '٪';
  }
  const tagsEl = $('st-tags');
  if (tagsEl) {
    const code = currentUser.staffCode || '';
    let tags = '';
    if (currentUser.league) tags += `<span class="profile-tag league">${leagueLabel(currentUser.league)} 🏆</span>`;
    if (currentUser.isVerified) tags += `<span class="profile-tag verified">رسمی ${badgeSvg('verified')}</span>`;
    // Item 28: your own profile is where the remaining premium days matter most.
    if (currentUser.isPremium) {
      const left = premiumDaysLeft(currentUser.premiumExpires);
      tags += `<span class="profile-tag premium">پرمیوم ⭐${left ? ' · ' + left.toLocaleString('fa-IR') + ' روز' : ''}</span>`;
    }
    if (currentUser.role === 'creator') tags += `<span class="profile-tag admin">توسعه دهنده بلک بورد ${code ? '• ' + code : ''} 👑</span>`;
    else if (currentUser.role === 'moderator') tags += `<span class="profile-tag admin">ناظر ${code} 🛡</span>`;
    else if (currentUser.role === 'senior') tags += `<span class="profile-tag admin senior">پشتیبان ارشد ${code} 🎖</span>`;
    else if (currentUser.role === 'support') tags += `<span class="profile-tag admin">پشتیبان ${code} 🎧</span>`;
    /* دستهٔ بیست‌ودوم: تگِ هویتِ سفارشی کنار بقیهٔ تگ‌ها (کارتِ رنگی، نه متنِ محض). */
    tags += customTagHtml(currentUser);
    tagsEl.innerHTML = tags;
  }
  renderMyAchievements();
}
window.updateSettingsHero = updateSettingsHero;

/* Medals are read straight off the account's own counters rather than stored server-side, so
   they can never drift out of step with the stats shown right underneath them. Locked ones
   stay visible and greyed: seeing the next target is the point. */
function renderMyAchievements() {
  const box = $('st-medals');
  if (!box || !currentUser) return;
  const wins = Number(currentUser.wins || 0), plays = Number(currentUser.plays || 0);
  const guesses = Number(currentUser.guesses || 0), lvl = Number(currentUser.level || 1);
  const rows = [
    ['🥇', 'اولین برد', wins >= 1],
    ['🔥', '۱۰ برد', wins >= 10],
    ['👑', '۱۰۰ برد', wins >= 100],
    ['🎨', '۵۰ نقاشی', plays >= 50],
    ['🧠', '۱۰۰ حدس درست', guesses >= 100],
    ['⬆️', 'سطح ۱۰', lvl >= 10],
    ['🏆', 'سطح ۳۰', lvl >= 30]
  ];
  if (currentUser.isPremium) rows.push(['⭐', 'پرمیوم', true]);
  if (currentUser.isVerified) rows.push(['✔️', 'حساب رسمی', true]);
  box.innerHTML = rows.map(([em, txt, got]) =>
    `<span class="st-medal${got ? '' : ' off'}"><span class="em">${em}</span>${escapeHtml(txt)}</span>`).join('');
}
window.renderMyAchievements = renderMyAchievements;

/* The three settings panes. Driven off a list like the profile subtabs are, so a bad tab name
   falls back to the first pane instead of hiding all three and leaving a blank page. */
const SETTINGS_TABS = ['ach', 'gifts', 'prefs'];
function switchSettingsTab(tab) {
  if (SETTINGS_TABS.indexOf(tab) === -1) tab = 'ach';
  document.querySelectorAll('[data-set-tab]').forEach(b =>
    b.classList.toggle('active', b.getAttribute('data-set-tab') === tab));
  SETTINGS_TABS.forEach(t => {
    const pane = $('set-tab-' + t);
    if (pane) pane.style.display = t === tab ? 'block' : 'none';
  });
  if (tab === 'gifts') loadMyGifts();
  if (tab === 'prefs') loadInviteCard(); // item 21: minted on first look, not at boot
}
window.switchSettingsTab = switchSettingsTab;

/* ===== Item 21: the invite card =====
   Loaded once per session, on the first look at the settings pane that shows it. Deliberately not at
   boot: /api/invite/me is what mints the code, and minting one for every account that never opens
   this pane is exactly the waste the server side avoids by creating on demand.
   A failure leaves the card saying so rather than empty, because an empty card looks like "you have
   no invites" - which is a different and much more discouraging statement. */
let _inviteData = null, _inviteLoading = false;
async function loadInviteCard(force) {
  const box = $('invite-body');
  if (!box || !authToken) return;
  if (_inviteData && !force) return renderInviteCard();
  if (_inviteLoading) return;
  _inviteLoading = true;
  try {
    const r = await fetch('/api/invite/me', { headers: { Authorization: 'Bearer ' + authToken } });
    const d = await r.json();
    if (!d.success) throw new Error(d.error || 'x');
    _inviteData = d;
    renderInviteCard();
  } catch (_e) {
    box.innerHTML = '<div class="invite-loading">بارگذاری نشد — ' +
      '<a href="javascript:void(0)" onclick="loadInviteCard(true)" style="color:#a78bfa;font-weight:800;">تلاش مجدد</a></div>';
  } finally { _inviteLoading = false; }
}
window.loadInviteCard = loadInviteCard;

// The shareable form of a code. Built here rather than server-side because the page knows which
// hostname it was actually opened on and the server does not.
function inviteLink(code) { return location.origin + '/invite/' + code; }

function renderInviteCard() {
  const box = $('invite-body');
  if (!box || !_inviteData) return;
  const d = _inviteData;
  const rw = d.reward || { gems: 50, inviterGems: 25 };
  const link = inviteLink(d.code);
  /* Item 12: both halves of the reward are automatic now, so the card states what each side gets
     and stops there. The list of who signed up with your code, and the line telling you to take it
     to support, went with the manual payout - a list whose only job was to be read aloud to a staff
     member is not much of a feature once nobody has to read it aloud. */
  let h = '<div class="invite-code-box">' +
    '<div class="invite-code-label">کد دعوت شما</div>' +
    '<div class="invite-code-value" dir="ltr" onclick="copyInvite(\'code\')">' + escapeHtml(d.code || '—') + '</div>' +
    '<div class="invite-actions">' +
      '<button class="btn-mini glass" onclick="copyInvite(\'link\')">📋 کپی لینک</button>' +
      '<button class="btn-mini glass" onclick="shareInvite()">↗ اشتراک‌گذاری</button>' +
    '</div>' +
    '<div class="invite-link" dir="ltr">' + escapeHtml(link) + '</div>' +
  '</div>' +
  '<div class="invite-reward">🎁 هر کسی با کد شما ثبت‌نام کند، ' +
    Number(rw.gems).toLocaleString('fa-IR') + ' بلک جم هدیه می‌گیرد و ' +
    Number(rw.inviterGems || 0).toLocaleString('fa-IR') + ' بلک جم هم به صورت خودکار به حساب شما اضافه می‌شود.</div>';
  box.innerHTML = h;
}

window.copyInvite = what => {
  if (!_inviteData) return;
  const txt = what === 'code' ? _inviteData.code : inviteLink(_inviteData.code);
  copyTextToClipboard(txt); // toasts on its own
};
/* The native share sheet when the WebView offers one, a copy when it does not - the point is that a
   code has to leave this phone somehow, and on Android that is a share intent nine times out of ten. */
window.shareInvite = () => {
  if (!_inviteData) return;
  const link = inviteLink(_inviteData.code);
  const text = 'با کد دعوت من در بلک بورد ثبت‌نام کن و هدیه بگیر:\n' + link;
  try {
    if (navigator.share) { navigator.share({ title: 'بلک بورد', text }).catch(() => {}); return; }
  } catch (_e) {}
  copyTextToClipboard(text);
};

let _myGifts = [];
/* Your own gifts, for the settings page grid and the ring of them around the avatar. Kept in
   its own array so the index a card passes to openMyGift() can never collide with the profile
   dialog's list while both are populated. */
let _myGiftsLoaded = false, _myGiftsAuth = '', _myGiftsTotal = 0;
function paintMyGifts(gifts) {
  const box = $('st-gifts'), strip = $('st-gifts-strip'), cnt = $('st-gifts-count');
  const empty = $('st-gifts-empty'), badge = $('st-gifts-badge'), orbit = $('st-orbit');
  if (!box || !strip) return;
  if (badge) {
    badge.style.display = gifts.length ? '' : 'none';
    badge.textContent = gifts.length.toLocaleString('fa-IR');
  }
  if (orbit) {
    stopGiftsIn(orbit);   // آیتم ۴ (دستهٔ سیزدهم): لاتی‌های اوربیتِ قبلی را پیش از بازنویسی متوقف کن تا نشت نکنند
    /* آیتم ۴ (دستهٔ نوزدهم): «مخفی و نمایش دادن گیفت های پروفایل رو اضافه کن». مکانیزمِ
       پنهان/نمایش از قبل در openGiftPinActions بود، ولی چون اوربیت گیفتِ hidden را فیلتر
       می‌کرد، ردیفِ «نمایش در پروفایل» هرگز دست‌یافتنی نبود. قفسهٔ «خودم» همیشه مالک است،
       پس گیفتِ پنهان را هم نشان می‌دهیم اما کم‌رنگ با کلاسِ gift-hidden (+ برچسبِ «مخفی»
       از راهِ CSS) تا کاربر با نگه‌داشتن، نمایش‌اش را برگرداند. */
    orbit.innerHTML = gifts.slice(0, 6).map((g, i) => {
      const idx = gifts.indexOf(g);
      return `<button type="button" class="pfo p${i} rar-${g.rarity}${g.pinned ? ' pinned' : ''}${g.hidden ? ' gift-hidden' : ''}" data-gidx="${idx}" onclick="openMyGift(${idx})" title="${escapeAttr(g.title)}">${giftThumbHtml(g, 'gt')}</button>`;
    }).join('');
    animateGiftOrbit(orbit, gifts);
    initGiftOrbitLongPress(orbit, 'my');   // آیتم ۵ (دستهٔ سیزدهم): نگه‌داشتن روی گیفتِ اوربیت → سنجاق (قفسهٔ خودم همیشه مالک است)
  }
  if (!gifts.length) {
    box.style.display = 'none';
    strip.innerHTML = '';
    if (empty) empty.style.display = '';
    return;
  }
  if (empty) empty.style.display = 'none';
  box.style.display = '';
  if (cnt) cnt.textContent = faNum(gifts.length) + ' هدیه · ' + faNum(_myGiftsTotal || 0) + ' بلک کوین';
  /* آیتم ۳ (دستهٔ چهارم): قفسهٔ برگهٔ تنظیمات هم همان کارتِ قفسهٔ پروفایل شد. پیش‌تر
     این یکی فقط اموجی داشت و آن یکی png، پس یک گیفت در دو جا دو‌جور دیده می‌شد و
     «پس زمینه های گیفت ها هم مثل عکس باشه» فقط به نیمی از قفسه‌ها می‌رسید. */
  strip.innerHTML = gifts.map((g, idx) => giftCardHtml(g, idx, 'my', true)).join('');
  /* دستهٔ بیست‌ودوم: «روی گیفت‌های داخلِ پروفایل هم نگه‌داشتیم باتوم‌شیتش بیاد» — همان
     لانگ‌پرسِ اوربیت حالا روی کارت‌های قفسهٔ خودم هم بسته می‌شود تا همان پنج ردیفِ
     سنجاق/اعمال/کپی/فروش/مخفی از روی قفسه هم در دسترس باشد. delegation روی ظرف است،
     پس innerHTMLِ مجدد بایند را از بین نمی‌برد. */
  initGiftOrbitLongPress(strip, 'my');
}
async function loadMyGifts() {
  const box = $('st-gifts'), strip = $('st-gifts-strip');
  if (!box || !strip || !currentUser || !authToken) return;
  const token = authToken, name = currentUser.username;
  try {
    const r = await fetch('/api/gifts/user/' + encodeURIComponent(name), {
      headers: { Authorization: 'Bearer ' + token }
    });
    const d = await r.json();
    if (token !== authToken || !currentUser || currentUser.username !== name) return;
    const gifts = (d.success && d.gifts) || [];
    _myGifts = gifts;
    _myGiftsLoaded = true;
    _myGiftsAuth = token;
    _myGiftsTotal = d.total || 0;
    if (d.resaleRate) _giftResaleRate = d.resaleRate;
    paintMyGifts(gifts);
  } catch (_e) {}
}
window.loadMyGifts = loadMyGifts;
window.openMyGift = idx => {
  const g = _myGifts[idx];
  if (g) openGiftView(g, true);
};

/* Overflow menu for your own page. Same action sheet component the profile sheet uses. */
window.openMyProfileMore = () => {
  if (!currentUser) return;
  const rows = [
    ['ویرایش پروفایل', 'edit', () => openSettingsDialog()],
    ['ظاهر و قاب', 'paint', () => goto('shop')],
    ['کپی نام کاربری', 'check', () => copyTextToClipboard('@' + currentUser.username)],
    ['نشست‌های فعال', 'shield', () => openSessionsDialog()]
  ];
  /* آیتم ۱۳: کاربر پرمیوم کاورِ پروفایلش را خودش آپلود می‌کند. برای بقیه اصلاً نشان
     داده نمی‌شود تا گزینه‌ای که کار نمی‌کند در فهرست نباشد؛ سرور هم دوباره بررسی می‌کند. */
  if (currentUser.isPremium) {
    rows.splice(2, 0, ['آپلود کاور پروفایل', 'image', () => { const i = $('cover-upload'); if (i) i.click(); }]);
    if (safeCoverUrl(currentUser.coverUrl)) rows.splice(3, 0, ['حذف کاور اختصاصی', 'trash', () => clearMyCover()]);
  }
  showActionSheet(rows, currentUser.username);
};

/* آیتم ۱۳: خواندن فایل و فرستادنش به /api/profile/cover. تصویر همان‌جا در پروفایل و
   در کارتِ پیام‌ها اعمال می‌شود، چون سرور کاربرِ تازه را برمی‌گرداند. */
async function uploadMyCover(input) {
  if (!input || !input.files || !input.files[0]) return;
  const file = input.files[0];
  input.value = '';
  /* آیتم ۴: سقفِ ۵ مگابایت روی فایلِ خام بود، درحالی‌که همین عکس روی کلاینت کوچک
     میشود - یک عکسِ معمولیِ موبایل بی‌جهت رد میشد. هم‌اندازهٔ مسیرِ ارسالِ عکس. */
  if (file.size > 12 * 1024 * 1024) return toast('حجم تصویر بیش از ۱۲ مگابایت است', 'error');
  const reader = new FileReader();
  reader.onerror = () => toast('خطا در خواندن فایل', 'error');
  reader.onload = async () => {
    try {
      const safe = await safeJpegDataUrl(reader.result, 1600, 0.86);
      const r = await fetch('/api/profile/cover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
        body: JSON.stringify({ data: safe })
      });
      const d = await r.json();
      if (!d.success) return toast(d.error || 'آپلود کاور ناموفق بود', 'error');
      if (d.user) currentUser = Object.assign(currentUser || {}, d.user);
      applyCover($('st-cover'), currentUser.cover, currentUser.coverUrl, (currentUser.giftBadge && currentUser.giftBadge.bg) || null);
      applyCover($('dp-cover'), currentUser.cover, currentUser.coverUrl, (currentUser.giftBadge && currentUser.giftBadge.bg) || null);
      toast('کاور پروفایل ثبت شد', 'success');
    } catch (_) { toast('خطای شبکه', 'error'); }
  };
  reader.readAsDataURL(file);
}
window.uploadMyCover = uploadMyCover;

async function clearMyCover() {
  const ok = await customConfirm({
    title: 'حذف کاور اختصاصی',
    message: 'کاور آپلودی شما برداشته می‌شود و کاور خریداری‌شده‌تان برمی‌گردد.',
    icon: 'trash', iconClass: 'red', confirmText: 'حذف کن', confirmClass: 'red'
  });
  if (!ok) return;
  try {
    const r = await fetch('/api/profile/cover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ clear: true })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'حذف کاور ناموفق بود', 'error');
    if (d.user) currentUser = Object.assign(currentUser || {}, d.user);
    applyCover($('st-cover'), currentUser.cover, currentUser.coverUrl, (currentUser.giftBadge && currentUser.giftBadge.bg) || null);
    applyCover($('dp-cover'), currentUser.cover, currentUser.coverUrl, (currentUser.giftBadge && currentUser.giftBadge.bg) || null);
    toast('کاور اختصاصی حذف شد', 'success');
  } catch (_) { toast('خطای شبکه', 'error'); }
}
window.clearMyCover = clearMyCover;

// ====== Settings dialog functions ======
window.openSettingsDialog = () => {
  var _$2;
  // Populate dynamic fields
  if (currentUser) {
    const genderLabels = { 0: 'نامشخص', 1: '👦 پسر', 2: '👧 دختر' };
    const gEl = $('sdr-gender-current');
    if (gEl) gEl.innerText = genderLabels[currentUser.gender || 0] || 'نامشخص';
    const fcEl = $('sdr-friends-count');
    if (fcEl) {
      const cap = currentUser.friendLimit || currentUser.friend_limit || 50;
      const cnt = friendCount();
      fcEl.innerText = `${cnt.toLocaleString('fa-IR')} / ${cap.toLocaleString('fa-IR')}`;
    }
  }
  return (_$2 = $('settings-dialog')) === null || _$2 === void 0 ? void 0 : _$2.classList.add('active');
};
window.closeSettingsDialog = () => {
  var _$3;
  return (_$3 = $('settings-dialog')) === null || _$3 === void 0 ? void 0 : _$3.classList.remove('active');
};

// Toggle "hide last seen" — enabling costs 1,250 coins (server enforces), disabling is free.
window.toggleLastSeenHidden = async () => {
  var _currentUser;
  const enabling = !((_currentUser = currentUser) !== null && _currentUser !== void 0 && _currentUser.lastSeenHidden);
  if (enabling) {
    const ok = await customConfirm({
      title: 'مخفی کردن آخرین بازدید',
      message: 'با فعال‌سازی، آخرین بازدید شما برای دیگران مخفی می‌شود. هزینه: ۱٬۲۵۰ سکه.',
      icon: 'shop',
      iconClass: 'green',
      confirmText: 'فعال‌سازی',
      confirmClass: 'green'
    });
    if (!ok) return;
  }
  try {
    const r = await fetch('/api/last-seen/hide', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify({
        enable: enabling
      })
    });
    const d = await r.json();
    if (d.success) {
      currentUser = {
        ...currentUser,
        ...d.user
      };
      updateUserUI();
      toast(d.hidden ? '✅ آخرین بازدید مخفی شد' : '✅ آخرین بازدید دوباره نمایش داده می‌شود');
    } else {
      toast(d.error || 'خطا', 'error');
    }
  } catch (_unused13) {
    toast('خطا', 'error');
  }
};

// Bio
window.openEditBioDialog = () => {
  var _currentUser2, _$4;
  const nb = $('new-bio');
  if (nb) nb.value = ((_currentUser2 = currentUser) === null || _currentUser2 === void 0 ? void 0 : _currentUser2.bio) || '';
  (_$4 = $('bio-dialog')) === null || _$4 === void 0 || _$4.classList.add('active');
};
window.closeBioDialog = () => {
  var _$5;
  return (_$5 = $('bio-dialog')) === null || _$5 === void 0 ? void 0 : _$5.classList.remove('active');
};
window.submitChangeBio = async () => {
  var _$6;
  const v = ((_$6 = $('new-bio')) === null || _$6 === void 0 || (_$6 = _$6.value) === null || _$6 === void 0 ? void 0 : _$6.trim()) || '';
  try {
    const r = await fetch('/api/profile-update', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify({
        bio: v
      })
    });
    const d = await r.json();
    if (d.success) {
      currentUser.bio = v;
      updateUserUI();
      toast('بیوگرافی به‌روز شد', 'success');
      closeBioDialog();
    } else toast(d.error || 'خطا', 'error');
  } catch (_unused14) {
    toast('خطا', 'error');
  }
};

// Password
window.openChangePasswordDialog = () => {
  var _$7;
  const op = $('pw-phone'),
    np = $('new-password');
  if (op) op.value = '';
  if (np) np.value = '';
  (_$7 = $('password-dialog')) === null || _$7 === void 0 || _$7.classList.add('active');
};
window.closePasswordDialog = () => {
  var _$8;
  return (_$8 = $('password-dialog')) === null || _$8 === void 0 ? void 0 : _$8.classList.remove('active');
};
window.submitChangePassword = async () => {
  var _$9, _$0;
  const phone = phoneDigits(((_$9 = $('pw-phone')) === null || _$9 === void 0 ? void 0 : _$9.value) || '');
  const newPw = ((_$0 = $('new-password')) === null || _$0 === void 0 ? void 0 : _$0.value) || '';
  if (!/^09[0-9]{9}$/.test(phone)) return toast('شماره موبایل نامعتبر است', 'error');
  if (newPw.length < 6) return toast('رمز جدید حداقل ۶ کاراکتر', 'error');
  try {
    const r = await fetch('/api/change-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify({
        phone,
        newPassword: newPw
      })
    });
    const d = await r.json();
    if (d.success) {
      toast('رمز عبور تغییر کرد', 'success');
      closePasswordDialog();
    } else toast(d.error || 'خطا', 'error');
  } catch (_unused15) {
    toast('خطا', 'error');
  }
};

// Province
window.openProvinceDialog = () => {
  var _$1;
  const sel = $('province-select');
  if (sel) {
    var _currentUser3;
    // value=id, text=label — must match the DB (province column stores the id)
    sel.innerHTML = PROVINCES.map(p => `<option value="${p.id}">${p.name}</option>`).join('');
    sel.value = ((_currentUser3 = currentUser) === null || _currentUser3 === void 0 ? void 0 : _currentUser3.province) || 'tehran';
  }
  (_$1 = $('province-dialog')) === null || _$1 === void 0 || _$1.classList.add('active');
};
window.closeProvinceDialog = () => {
  var _$10;
  return (_$10 = $('province-dialog')) === null || _$10 === void 0 ? void 0 : _$10.classList.remove('active');
};
window.submitChangeProvince = async () => {
  var _$11;
  const provId = (_$11 = $('province-select')) === null || _$11 === void 0 ? void 0 : _$11.value;
  if (!provId) return;
  try {
    const r = await fetch('/api/profile-update', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify({
        province: provId,
        city: provinceLabel(provId)
      })
    });
    const d = await r.json();
    if (d.success) {
      currentUser = {
        ...currentUser,
        ...d.user
      };
      updateUserUI();
      toast('استان تغییر کرد', 'success');
      closeProvinceDialog();
    } else toast(d.error || 'خطا', 'error');
  } catch (_unused16) {
    toast('خطا', 'error');
  }
};

