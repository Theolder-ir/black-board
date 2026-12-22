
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
    }
  };
  const k = kindColors[a.kind] || kindColors.info;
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
  if (isMandatory) {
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
  const closeBtn = (cfg.hideClose || isMandatory)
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
    // Also save to localStorage as backup
    try {
      localStorage.setItem('bb_' + n, v);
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
    return localStorage.getItem('bb_' + n);
  } catch (_unused5) {
    return null;
  }
}
function delCookie(n) {
  document.cookie = `${n}=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/`;
  try {
    localStorage.removeItem('bb_' + n);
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
  }
}
function applySettings(s) {
  if (!s) return;
  // Store all settings globally so they survive page navigation inside the SPA
  const keys = ['showAdBox','showTournamentBox','showLadderTourney','showOnlineTourney','showShopCoins','showShopPremium','otpEnabled','maintenance','songEnabled','songUrl','songAutoplay'];
  for (const k of keys) if (k in s) window['_setting_' + k] = s[k];
  applySettingValue('showAdBox', s.showAdBox);
  applySettingValue('showTournamentBox', s.showTournamentBox);
  applySettingValue('showLadderTourney', s.showLadderTourney);
  applySettingValue('showOnlineTourney', s.showOnlineTourney);
  applySettingValue('showShopCoins', s.showShopCoins);
  applySettingValue('showShopPremium', s.showShopPremium);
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
window.BBStaffRoom?.setup({ send, token: () => authToken, notify: toast, render: renderStaffHistory });
window.BBFriendStories?.setup({ token: () => authToken, notify: toast, profile: () => currentUser, openProfile:showUserProfile,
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
  token: () => authToken, notify: toast, quota: noteMediaQuota, quotaOk: mediaQuotaOk,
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
      break;
    case 'game-player-left':
      toast(`${data.payload.username || 'یک بازیکن'} از بازی خارج شد`);
      break;
    case 'game-start':
      onGameStart(data.payload);
      break;
    case 'game-new-round':
      onNewRound(data.payload);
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
          toast('✅ حدس درست بود!', 'success');
          buzz(90);
        } else if (p.lockedOut) {
          // Lock all options + show "guess again" button
          document.querySelectorAll('.word-option-btn').forEach(b => {
            b.classList.add('disabled');
            if (b.dataset.word === encodeURIComponent(p.attempted || '')) b.classList.add('wrong');
          });
          const ub = $('btn-guess-unlock');
          if (ub) ub.style.display = 'flex';
          toast('❌ اشتباه بود! برای حدس دوباره ۳ بلک جم پرداخت کن', 'error');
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
      toast(`✅ ${p.username} درست حدس زد!`);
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
      toast(`کلمه: ${data.payload.word}`);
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
async function loadMyGifts() {
  const box = $('st-gifts'), strip = $('st-gifts-strip'), cnt = $('st-gifts-count');
  const empty = $('st-gifts-empty'), badge = $('st-gifts-badge'), orbit = $('st-orbit');
  if (!box || !strip || !currentUser || !authToken) return;
  try {
    const r = await fetch('/api/gifts/user/' + encodeURIComponent(currentUser.username), {
      headers: { Authorization: 'Bearer ' + authToken }
    });
    const d = await r.json();
    const gifts = (d.success && d.gifts) || [];
    _myGifts = gifts;
    if (d.resaleRate) _giftResaleRate = d.resaleRate;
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
    if (cnt) cnt.textContent = faNum(gifts.length) + ' هدیه · ' + faNum(d.total || 0) + ' بلک کوین';
    /* آیتم ۳ (دستهٔ چهارم): قفسهٔ برگهٔ تنظیمات هم همان کارتِ قفسهٔ پروفایل شد. پیش‌تر
       این یکی فقط اموجی داشت و آن یکی png، پس یک گیفت در دو جا دو‌جور دیده می‌شد و
       «پس زمینه های گیفت ها هم مثل عکس باشه» فقط به نیمی از قفسه‌ها می‌رسید. */
    strip.innerHTML = gifts.map((g, idx) => giftCardHtml(g, idx, 'my', true)).join('');
    /* دستهٔ بیست‌ودوم: «روی گیفت‌های داخلِ پروفایل هم نگه‌داشتیم باتوم‌شیتش بیاید» — همان
       لانگ‌پرسِ اوربیت حالا روی کارت‌های قفسهٔ خودم هم بسته می‌شود تا همان پنج ردیفِ
       سنجاق/اعمال/کپی/فروش/مخفی از روی قفسه هم در دسترس باشد. delegation روی ظرف است،
       پس innerHTMLِ مجدد بایند را از بین نمی‌برد. */
    initGiftOrbitLongPress(strip, 'my');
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

// ============ NAV ============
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
    loadMyketProducts().then(() => {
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
    });
  }
  if (page === 'leaderboard') { renderRankings(); refreshRankings(); }
  /* Item 1: the settings hero shows a ring of your own gifts around the avatar, so the list is
     fetched on entry rather than waiting for the هدیه‌ها tab to be opened. */
  if (page === 'settings') {
    updateSettingsHero();
    loadMyGifts();
    renderBgPackGrid();
  }
  if (page === 'chats') {
    refreshVisibleChatLists();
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
  const excludeUsernames = ['Moros'];
  const priorityOrder = ['Mamad', 'Farzin', 'Hesam', 'MPR', 'Hani', 'Parsa'];
  const eligible = staffList.filter(u =>
    u.role !== 'creator' &&
    !excludeUsernames.includes(u.username) &&
    !!(u.staff_code || u.staffCode)
  );
  const sortFn = (a, b) => {
    const ia = priorityOrder.indexOf(a.username);
    const ib = priorityOrder.indexOf(b.username);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    const ca = a.staff_code || a.staffCode || 'Z';
    const cb = b.staff_code || b.staffCode || 'Z';
    return ca.localeCompare(cb);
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
  syncPrivateView();
  if (!document.hidden && chatState.inChatroom && chatState.type === 'room' && currentRoom?.id) {
    send('get-room-members',{roomId:currentRoom.id,countOnly:true});
  }
},20000);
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
function maybeAutoplayChatroomSong() {
  if (!chatState.inChatroom || chatState.type !== 'room' || currentRoom?.id !== 'public' ||
    window._setting_songAutoplay !== true || !musicOn() || _crSongManualPause) return;
  const url = roomSongUrl();
  if (!url || (_crSongAudio && !_crSongAudio.paused && !_crSongAudio.ended)) return;
  const audio = roomPlayer(currentRoom,url);
  Promise.resolve(audio.play()).catch(error => {
    if (error?.name !== 'NotAllowedError' || _crSongUnlock || _crSongAudio !== audio) return;
    const controller = _crSongUnlock = new AbortController();
    const retry = () => {
      controller.abort(); _crSongUnlock = null;
      if (_crSongAudio === audio && chatState.inChatroom && currentRoom?.id === 'public' && musicOn() && !_crSongManualPause) {
        Promise.resolve(audio.play()).catch(() => {});
      }
    };
    for (const event of ['pointerdown','keydown']) document.addEventListener(event,retry,{ signal:controller.signal });
  });
}
function renderChatroomSong() {
  if (_crSongRoom === 'public' && window._setting_songEnabled === false) stopChatroomSong();
  maybeAutoplayChatroomSong();
  updateRoomMusicControl();
}
function toggleChatroomSong() {
  const url = roomSongUrl();
  if (!currentRoom || !url) return;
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
  scoring: { emoji: '👥', name: 'نبرد گروهی', desc: 'گروهی — ۴ نفره' }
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
function markPmRead(username) {
  if (!username) return;
  const f = friends.find(x => x.username === username);
  if (f && f.unread) { f.unread = 0; updatePrivateChatsList(); }
  updateChatNavBadge();
  if (!authToken) return;
  fetch('/api/pm-read/' + encodeURIComponent(username), {
    method: 'POST', headers: { Authorization: 'Bearer ' + authToken }
  }).catch(() => {});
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

// ============ RELIABLE MEDIA PIPELINE (item 7) ============
// The old path uploaded with fetch (no progress, no timeout, no cancel) and then called
// send(), which silently drops the payload when the socket is not OPEN. The file landed on
// the server but the message never appeared — the "half-uploaded" voice/image. Two fixes:
// an XHR upload with progress + abort + timeout, and an outbox that survives a reconnect.
const _outbox = [];
function sendReliable(type, payload) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    try { socket.send(JSON.stringify({ type, payload })); return true; } catch (_) {}
  }
  _outbox.push({ type, payload, at: Date.now() });
  toast('اتصال قطع است؛ پیام پس از وصل شدن ارسال می‌شود');
  return false;
}
// Called right after auth_success, because the server needs ws.user before it will accept
// a message; flushing on socket.onopen would be too early.
function flushOutbox() {
  if (!_outbox.length) return;
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  const stale = Date.now() - 10 * 60 * 1000; // a 10-minute-old media message is not worth resurrecting
  let sent = 0;
  while (_outbox.length) {
    const item = _outbox.shift();
    if (item.at < stale) continue;
    try { socket.send(JSON.stringify({ type: item.type, payload: item.payload })); sent++; }
    catch (_e) { _outbox.unshift(item); break; }
  }
  if (sent) toast('‏' + sent + ' پیام در انتظار ارسال شد', 'success');
}

/* ===== Item 25: today's photo/voice allowance =====
   Photos and voices used to be premium-only, so a free account had none at all. Now every account
   gets five of each per day and premium removes the ceiling. What is left is read from the server
   and then kept up to date for free out of each upload response, so the user is told before picking
   a file rather than after uploading it over a phone connection. */
let _mediaQuota = null, _mediaQuotaAt = 0;
async function refreshMediaQuota(force) {
  if (!force && _mediaQuota && Date.now() - _mediaQuotaAt < 120000) return _mediaQuota;
  try {
    const r = await fetch('/api/media-quota', { headers: { Authorization: 'Bearer ' + authToken } });
    const d = await r.json();
    if (d && d.success && d.quota) { _mediaQuota = d.quota; _mediaQuotaAt = Date.now(); }
  } catch (_eMq) {}
  return _mediaQuota;
}
window.refreshMediaQuota = refreshMediaQuota;

// Fresh numbers arrive with every successful upload, which is why the pre-flight above almost
// never has to ask. The last two get a quiet heads-up so «تمام شد» is never the first news of it.
function noteMediaQuota(qz) {
  if (!qz || !qz.kind) return;
  if (!_mediaQuota) _mediaQuota = {};
  _mediaQuota[qz.kind] = { used: qz.used, limit: qz.limit, remaining: qz.remaining, unlimited: false };
  _mediaQuotaAt = Date.now();
  const what = qz.kind === 'voice' ? 'ویس' : 'عکس';
  if (qz.remaining > 0 && qz.remaining <= 2) {
    toast('امروز ' + Number(qz.remaining).toLocaleString('fa-IR') + ' ' + what + ' دیگر می‌توانید بفرستید');
  } else if (qz.remaining === 0) {
    toast('سهمیه ' + what + ' امروز تمام شد');
  }
}

/* False when today's allowance is already spent, having said so. An unknown quota counts as
   available: the upload endpoint enforces the real limit, so a failed status request must never be
   what stops somebody from sending. */
async function mediaQuotaOk(kind) {
  if (currentUser && (currentUser.isPremium || isStaff())) return true;
  const qz = await refreshMediaQuota();
  const slot = qz && qz[kind];
  if (!slot || slot.unlimited || slot.remaining > 0) return true;
  const what = kind === 'voice' ? 'ویس' : 'عکس';
  toast('سهمیه امروز شما (' + Number(slot.limit).toLocaleString('fa-IR') + ' ' + what +
    ') تمام شد — با پرمیوم بدون محدودیت بفرستید', 'error');
  return false;
}

async function uploadImage(input) {
  /* The picker used to compress and send in one step, so a mis-tap was already public.
     Now it only validates and hands the raw data URL to the preview/crop dialog. */
  const file = input.files && input.files[0];
  input.value = '';
  if (!file) return;
  const target = window.BBChatMedia?.target();
  if (!target || window.BBChatMedia.busy()) return;
  if (file.size > 12 * 1024 * 1024) return toast('حجم تصویر بیش از ۱۲ مگابایت است', 'error');
  if (String(file.type || '').indexOf('image/') !== 0) return toast('فقط فایل تصویری', 'error');
  // Item 25: five photos a day without premium, unlimited with it.
  if (!(await mediaQuotaOk('image'))) return;
  const blobUrl = URL.createObjectURL(file);
  try { await openImgSend(blobUrl, file, target); }
  finally { URL.revokeObjectURL(blobUrl); }
}
window.uploadImage = uploadImage;
async function uploadAvatar(input) {
  // WebView fix: ensure file was actually selected
  if (!input.files || !input.files[0]) return;
  const file = input.files[0];
  if (file.size > 5 * 1024 * 1024) {
    toast('حجم فایل نباید بیشتر از ۵ مگابایت باشد', 'error');
    input.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    openAvatarCrop(reader.result);
  };
  reader.onerror = () => toast('خطا در خواندن فایل', 'error');
  reader.readAsDataURL(file);
  input.value = '';
}
window.uploadAvatar = uploadAvatar;

// ============ AVATAR CROP ============
let _acImg = null, _acScale = 1, _acMinScale = 1, _acOffX = 0, _acOffY = 0, _acDragging = false, _acLastX = 0, _acLastY = 0;
const AC_SIZE = 260; // stage size in CSS px (canvas is also 260x260)
function openAvatarCrop(dataUrl) {
  // Item 24: same guard as the chat picker - a tall photo used to crop from a half-drawn source.
  loadSafeImage(dataUrl).then(img => {
    _acImg = img;
    _acMinScale = Math.max(AC_SIZE / img.width, AC_SIZE / img.height);
    _acScale = _acMinScale;
    _acOffX = 0; _acOffY = 0;
    const zoomEl = $('ac-zoom');
    if (zoomEl) zoomEl.value = 100;
    drawAvatarCrop();
    const ov = $('avatar-crop-overlay');
    if (ov) ov.style.display = 'flex';
  }, () => toast('فایل تصویری نامعتبر است', 'error'));
}
function drawAvatarCrop() {
  const cv = $('ac-canvas');
  if (!cv || !_acImg) return;
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, AC_SIZE, AC_SIZE);
  const w = _acImg.width * _acScale, h = _acImg.height * _acScale;
  const cx = AC_SIZE / 2 + _acOffX, cy = AC_SIZE / 2 + _acOffY;
  ctx.drawImage(_acImg, cx - w / 2, cy - h / 2, w, h);
}
function _acClampOffsets() {
  const w = _acImg.width * _acScale, h = _acImg.height * _acScale;
  const maxOffX = Math.max(0, (w - AC_SIZE) / 2);
  const maxOffY = Math.max(0, (h - AC_SIZE) / 2);
  _acOffX = Math.min(maxOffX, Math.max(-maxOffX, _acOffX));
  _acOffY = Math.min(maxOffY, Math.max(-maxOffY, _acOffY));
}
(function initAvatarCropEvents() {
  document.addEventListener('DOMContentLoaded', () => {
    const stage = $('ac-stage');
    const zoomEl = $('ac-zoom');
    if (!stage || !zoomEl) return;
    const start = (x, y) => { _acDragging = true; _acLastX = x; _acLastY = y; stage.style.cursor = 'grabbing'; };
    const move = (x, y) => {
      if (!_acDragging) return;
      _acOffX += (x - _acLastX); _acOffY += (y - _acLastY);
      _acLastX = x; _acLastY = y;
      _acClampOffsets();
      drawAvatarCrop();
    };
    const end = () => { _acDragging = false; stage.style.cursor = 'grab'; };
    stage.addEventListener('mousedown', e => start(e.clientX, e.clientY));
    window.addEventListener('mousemove', e => move(e.clientX, e.clientY));
    window.addEventListener('mouseup', end);
    stage.addEventListener('touchstart', e => { const t = e.touches[0]; start(t.clientX, t.clientY); }, { passive: true });
    stage.addEventListener('touchmove', e => { const t = e.touches[0]; move(t.clientX, t.clientY); }, { passive: true });
    stage.addEventListener('touchend', end);
    zoomEl.addEventListener('input', () => {
      if (!_acImg) return;
      _acScale = _acMinScale * (Number(zoomEl.value) / 100);
      _acClampOffsets();
      drawAvatarCrop();
    });
  });
})();
window.openTermsPage = () => {
  const p = $('terms-page');
  if (p) p.style.display = 'flex';
};
window.closeTermsPage = () => {
  const p = $('terms-page');
  if (p) p.style.display = 'none';
};
window.cancelAvatarCrop = () => {
  const ov = $('avatar-crop-overlay');
  if (ov) ov.style.display = 'none';
  _acImg = null;
};
window.confirmAvatarCrop = async () => {
  if (!_acImg) return;
  // Render the final square crop at a fixed output resolution (512x512)
  const OUT = 512;
  const out = document.createElement('canvas');
  out.width = OUT; out.height = OUT;
  const octx = out.getContext('2d');
  const scaleRatio = OUT / AC_SIZE;
  const w = _acImg.width * _acScale * scaleRatio, h = _acImg.height * _acScale * scaleRatio;
  const cx = OUT / 2 + _acOffX * scaleRatio, cy = OUT / 2 + _acOffY * scaleRatio;
  drawBanded(octx, _acImg, cx - w / 2, cy - h / 2, w, h);
  const dataUrl = out.toDataURL('image/jpeg', 0.85);
  $('avatar-crop-overlay').style.display = 'none';
  await _uploadCroppedAvatar(dataUrl);
  _acImg = null;
};
/* آیتم ۵: پیامهایِ همان نشست با عکسِ لحظهٔ رندرِ خودشان روی صفحه‌اند، پس یک آواتارِ تازه
   تا ورودِ دوباره به اتاق دیده نمیشد و حبابهایِ خودِ کاربر همان پروفایلِ قبلی (حروفِ
   صورتیِ پیشفرض) را نگه میداشتند. اینجا هم ردیفهایِ کش‌شده درست میشوند و هم حبابهایِ
   روی صفحه - تا یک رندرِ دوباره عکسِ کهنه را برنگرداند. */
function repaintOwnBubbles() {
  if (!currentUser) return;
  const av = currentUser.avatar || '';
  const live = av && av !== '/cdn/default-avatar.png';
  const Q = String.fromCharCode(39);
  const inner = live
    ? '<img src="' + escapeHtml(av) + '" alt="" loading="lazy" onerror="this.style.display=' + Q + 'none' + Q + '">'
    : '<span class="name-initial">' + escapeHtml(getInitial(currentUser.username)) + '</span>';
  document.querySelectorAll('.message-wrap[data-own="1"] .message-avatar').forEach(el => {
    if (!el || el.querySelector('.ch-verified')) return; // پستِ کانال صاحب ندارد
    el.innerHTML = inner;
  });
  const mine = m => m && (m.user_id === currentUser.id || m.from_user_id === currentUser.id ||
    m.userId === currentUser.id || m.username === currentUser.username ||
    m.from === currentUser.username || m.from_username === currentUser.username);
  const fix = arr => { if (Array.isArray(arr)) arr.forEach(m => { if (mine(m)) m.avatar = av; }); };
  try {
    Object.keys(allMessages || {}).forEach(k => fix(allMessages[k]));
    Object.keys(pmMessages || {}).forEach(k => fix(pmMessages[k]));
  } catch (_eRp) {}
}
window.repaintOwnBubbles = repaintOwnBubbles;
async function _uploadCroppedAvatar(dataUrl) {
  try {
    const r = await fetch('/api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ data: dataUrl, type: 'avatar' })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'خطا', 'error');
    currentUser.avatar = d.url;
    $('settings-avatar-img').src = cachedImgSrc(d.url);
    $('settings-avatar-img').style.display = 'block';
    $('settings-avatar-initial').style.display = 'none';
    repaintOwnBubbles(); // آیتم ۵
    toast('✅ آواتار به‌روز شد');
  } catch (e) {
    toast('خطا در آپلود', 'error');
  }
}
window.deleteMessage = async (id, roomId) => {
  const ok = await customConfirm({
    title: 'حذف پیام',
    message: 'این پیام برای همیشه حذف می‌شود؟',
    icon: 'trash',
    iconClass: 'red',
    confirmText: 'حذف',
    confirmClass: 'red'
  });
  if (!ok) return;
  const isPm = chatState.type === 'pm';
  send('delete-message', {
    messageId: id,
    roomId,
    isPm
  });
};

// Open image in fullscreen profile-like dialog
window.openImagePreview = (url, from) => {
  const existing = document.getElementById('img-preview-dialog');
  if (existing) existing.remove();
  const div = document.createElement('div');
  div.id = 'img-preview-dialog';
  div.className = 'dialog-overlay active img-preview-overlay';
  div.innerHTML = `
    <div class="img-preview-wrap">
      <button class="img-preview-close" onclick="document.getElementById('img-preview-dialog').remove();">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><use href="#i-x"/></svg>
      </button>
      <div class="img-preview-header">
        <div class="img-preview-from">${escapeHtml(from || '')}</div>
      </div>
      <img class="img-preview-image" src="${escapeHtml(url)}" alt="">
      <div class="img-preview-actions">
        <a href="${escapeHtml(url)}" target="_blank" class="img-preview-btn">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M14 3v2h3.6L8.5 14.1l1.4 1.4L19 6.4V10h2V3z"/></svg>
          باز کردن در تب جدید
        </a>
      </div>
    </div>`;
  div.onclick = e => {
    if (e.target === div) div.remove();
  };
  document.body.appendChild(div);
};
window.pinMessage = (id, roomId) => send('pin-message', {
  messageId: id,
  roomId
});

// ============ DIALOGS ============
function openEditDialog(msgId) {
  let msg;
  if (chatState.type === 'room' && currentRoom) msg = (allMessages[currentRoom.id] || []).find(m => m.id === msgId);else msg = (pmMessages[chatState.partner] || []).find(m => m.id === msgId);
  const input = $('edit-text'), banner = $('inline-edit-banner');
  if (!msg || !input || !banner) return;
  cancelReply();
  _editingMsgId = msgId;
  input.value = msg.content || msg.text || '';
  input.maxLength = msgMaxFor(chatState.type === 'room' && currentRoom ? currentRoom.id : '');
  $('chat-input').hidden = true;
  input.hidden = banner.hidden = false;
  autoGrowComposer();
  input.focus(); input.setSelectionRange(input.value.length, input.value.length);
  closeMsgActions();
}
window.openEditDialog = openEditDialog;
window.closeEditDialog = () => {
  _editingMsgId = null;
  const input = $('edit-text'), banner = $('inline-edit-banner');
  if (!input || !banner) return;
  $('chat-input').hidden = false;
  input.hidden = banner.hidden = true;
  input.value = '';
  autoGrowComposer();
};
window.submitEdit = () => {
  const t = $('edit-text').value.trim();
  if (!t || !_editingMsgId) {
    closeEditDialog();
    return;
  }
  if (!socket || socket.readyState !== WebSocket.OPEN) return toast('اتصال برقرار نیست', 'error');
  const isPm = chatState.type === 'pm';
  send('edit-message', {
    messageId: _editingMsgId,
    newText: t,
    isPm
  });
  closeEditDialog();
};
$('edit-text')?.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeEditDialog();
  else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && gamePref('entersend')) { e.preventDefault(); submitEdit(); }
});
function openReportDialog(type, target, targetUsername, content) {
  _reportContext = {
    type,
    target,
    targetUsername: targetUsername || target,
    targetContent: content || '',
    reason: null
  };
  $('report-details').value = '';
  $('report-details').style.display = 'none';
  document.querySelectorAll('#report-reasons .report-reason-btn').forEach(b => b.classList.remove('selected'));
  $('report-dialog').classList.add('active');
  closeMsgActions();
}
window.openReportDialog = openReportDialog;
/* Item 20: a message may now contain quotes and real line breaks, and the report button used to pass
   the whole text through an inline onclick attribute — one apostrophe in a message was enough to break
   the handler, and a line break would be a syntax error outright. The button passes the id now and the
   text is looked up here instead. */
function reportMessage(msgId) {
  const list = chatState.type === 'pm'
    ? (pmMessages[chatState.partner] || [])
    : (currentRoom ? (allMessages[currentRoom.id] || []) : []);
  const m = list.find(x => x.id === msgId);
  if (!m) return;
  openReportDialog('message', msgId, m.username || m.from || m.from_username || '',
    m.content || m.text || '');
}
window.reportMessage = reportMessage;
window.closeReportDialog = () => $('report-dialog').classList.remove('active');
document.querySelectorAll('#report-reasons .report-reason-btn').forEach(b => {
  b.onclick = () => {
    document.querySelectorAll('#report-reasons .report-reason-btn').forEach(x => x.classList.remove('selected'));
    b.classList.add('selected');
    if (_reportContext) _reportContext.reason = b.dataset.reason;
    /* Item 10: only «سایر» needs a written explanation — the other three reasons are already
       specific enough to act on, and an empty optional box just slowed reporting down. */
    const det = $('report-details');
    if (det) {
      const isOther = b.dataset.reason === 'other';
      det.style.display = isOther ? '' : 'none';
      if (!isOther) det.value = '';
    }
  };
});
window.submitReport = async () => {
  if (!_reportContext || !_reportContext.reason) {
    toast('یک دلیل انتخاب کنید', 'error');
    return;
  }
  const detailsTxt = $('report-details').value.trim();
  if (_reportContext.reason === 'other' && detailsTxt.length < 3) {
    toast('توضیح تخلف را بنویسید', 'error');
    return;
  }
  try {
    await fetch('/api/report', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify({
        type: _reportContext.type,
        targetUsername: _reportContext.targetUsername,
        targetMessageId: _reportContext.type === 'message' ? _reportContext.target : null,
        targetContent: _reportContext.targetContent,
        reason: _reportContext.reason,
        details: detailsTxt
      })
    });
    toast('✅ گزارش ارسال شد');
  } catch (_unused27) {
    toast('خطا', 'error');
  }
  closeReportDialog();
};
function openBanDialog(username) {
  _banTargetUser = username;
  _banSelectedHours = 24;
  $('ban-target').innerText = username;
  $('ban-reason').value = '';
  document.querySelectorAll('#ban-durations .report-reason-btn').forEach(b => b.classList.remove('selected'));
  document.querySelector('#ban-durations [data-hours="24"]').classList.add('selected');

  /* Item 42: the long spans and «دائمی» belong to senior support and creators. This used to be
     revealed for role 'support' alone - the lowest staff rank - which is the opposite of the rule. */
  const senior = currentUser && (currentUser.role === 'senior' || currentUser.role === 'creator');
  document.querySelectorAll('#ban-durations .ban-dur-senior').forEach(b => { b.style.display = senior ? '' : 'none'; });
  const permaBtn = $('perma-ban-btn');
  if (permaBtn) permaBtn.style.display = senior ? 'block' : 'none';
  $('ban-dialog').classList.add('active');
}
window.openBanDialog = openBanDialog;
window.closeBanDialog = () => $('ban-dialog').classList.remove('active');
document.querySelectorAll('#ban-durations .report-reason-btn').forEach(b => {
  b.onclick = () => {
    document.querySelectorAll('#ban-durations .report-reason-btn').forEach(x => x.classList.remove('selected'));
    b.classList.add('selected');
    _banSelectedHours = parseInt(b.dataset.hours);
  };
});
window.submitBan = () => {
  if (!_banTargetUser) return;
  send('ban-user', {
    username: _banTargetUser,
    hours: _banSelectedHours || null,
    reason: $('ban-reason').value.trim() || 'تخلف'
  });
  closeBanDialog();
};
window.adminPermaBan = async () => {
  if (!_banTargetUser) return;
  const ok = await customConfirm({
    title: 'مسدود دائمی',
    message: `${_banTargetUser} برای همیشه مسدود شود؟`,
    icon: 'ban',
    iconClass: 'red',
    confirmText: 'مسدود دائم',
    confirmClass: 'red'
  });
  if (!ok) return;
  send('admin-perma-ban', {
    username: _banTargetUser,
    reason: $('ban-reason').value.trim() || 'تخلف دائم'
  });
  closeBanDialog();
};

// ===== Staff: chat mute dialog =====
let _muteTarget = null,
  _muteHours = 1;
window.openMuteDialog = username => {
  var _document$querySelect3;
  _muteTarget = username;
  _muteHours = 1;
  $('mute-target').innerText = username;
  $('mute-reason').value = '';
  document.querySelectorAll('#mute-durations .report-reason-btn').forEach(b => b.classList.remove('selected'));
  (_document$querySelect3 = document.querySelector('#mute-durations [data-hours="1"]')) === null || _document$querySelect3 === void 0 || _document$querySelect3.classList.add('selected');
  $('mute-dialog').classList.add('active');
};
window.closeMuteDialog = () => $('mute-dialog').classList.remove('active');
document.querySelectorAll('#mute-durations .report-reason-btn').forEach(b => {
  b.onclick = () => {
    document.querySelectorAll('#mute-durations .report-reason-btn').forEach(x => x.classList.remove('selected'));
    b.classList.add('selected');
    _muteHours = parseInt(b.dataset.hours);
  };
});
window.submitMute = () => {
  if (!_muteTarget) return;
  const permanent = _muteHours === 0;
  send('staff-mute', {
    username: _muteTarget,
    hours: permanent ? null : _muteHours,
    permanent,
    reason: $('mute-reason').value.trim() || 'تخلف در چت'
  });
  closeMuteDialog();
  closeProfileDialog();
};
window.unmuteUser = username => {
  send('staff-unmute', {
    username
  });
};

// ===== Staff: warning box dialog =====
let _warnTarget = null,
  _warnColor = 'red';
window.openWarningDialog = username => {
  var _document$querySelect4;
  _warnTarget = username;
  _warnColor = 'red';
  $('warning-target').innerText = username;
  $('warning-text').value = '';
  document.querySelectorAll('#warning-colors .report-reason-btn').forEach(b => b.classList.remove('selected'));
  (_document$querySelect4 = document.querySelector('#warning-colors [data-color="red"]')) === null || _document$querySelect4 === void 0 || _document$querySelect4.classList.add('selected');
  $('warning-dialog').classList.add('active');
};
window.closeWarningDialog = () => $('warning-dialog').classList.remove('active');
document.querySelectorAll('#warning-colors .report-reason-btn').forEach(b => {
  b.onclick = () => {
    document.querySelectorAll('#warning-colors .report-reason-btn').forEach(x => x.classList.remove('selected'));
    b.classList.add('selected');
    _warnColor = b.dataset.color;
  };
});
window.submitWarning = () => {
  if (!_warnTarget) return;
  const text = $('warning-text').value.trim();
  if (!text) {
    toast('متن هشدار الزامی است', 'error');
    return;
  }
  send('set-warning', {
    username: _warnTarget,
    color: _warnColor,
    text
  });
  closeWarningDialog();
  closeProfileDialog();
};
window.clearWarning = async username => {
  const ok = await customConfirm({
    title: 'حذف هشدار',
    message: `کادر هشدار «${username}» حذف شود؟`,
    icon: 'check',
    iconClass: 'green',
    confirmText: 'حذف',
    confirmClass: 'red'
  });
  if (!ok) return;
  send('clear-warning', {
    username
  });
  closeProfileDialog();
};

// ===== Staff: reset account dialog =====
let _resetTarget = null;
window.openResetDialog = username => {
  _resetTarget = username;
  $('reset-target').innerText = username;
  ['reset-coins', 'reset-items', 'reset-messages', 'reset-chalks'].forEach(id => {
    const e = $(id);
    if (e) e.checked = true;
  });
  $('reset-dialog').classList.add('active');
};
window.closeResetDialog = () => $('reset-dialog').classList.remove('active');
window.submitReset = async () => {
  var _$13, _$14, _$15, _$16;
  if (!_resetTarget) return;
  const what = {
    coins: (_$13 = $('reset-coins')) === null || _$13 === void 0 ? void 0 : _$13.checked,
    items: (_$14 = $('reset-items')) === null || _$14 === void 0 ? void 0 : _$14.checked,
    messages: (_$15 = $('reset-messages')) === null || _$15 === void 0 ? void 0 : _$15.checked,
    chalks: (_$16 = $('reset-chalks')) === null || _$16 === void 0 ? void 0 : _$16.checked
  };
  if (!what.coins && !what.items && !what.messages && !what.chalks) {
    toast('حداقل یک مورد را انتخاب کنید', 'error');
    return;
  }
  const ok = await customConfirm({
    title: 'بازنشانی اکانت',
    message: `موارد انتخابی اکانت «${_resetTarget}» بازنشانی شود؟ این عمل برگشت‌ناپذیر است.`,
    icon: 'ban',
    iconClass: 'red',
    confirmText: 'ریست',
    confirmClass: 'red'
  });
  if (!ok) return;
  send('staff-reset', {
    username: _resetTarget,
    what
  });
  closeResetDialog();
  closeProfileDialog();
};
window.adminDeleteAvatar = async () => {
  if (!_banTargetUser) return;
  const ok = await customConfirm({
    title: 'حذف عکس پروفایل',
    message: `عکس پروفایل ${_banTargetUser} حذف شود؟`,
    icon: 'image',
    iconClass: 'red',
    confirmText: 'حذف',
    confirmClass: 'red'
  });
  if (!ok) return;
  send('admin-delete-avatar', {
    username: _banTargetUser
  });
  closeBanDialog();
};

// BlackPost
function openBlackPostDialog() {
  $('bp-title').value = '';
  $('bp-text').value = '';
  $('bp-counter').innerText = '0';
  $('blackpost-dialog').classList.add('active');
}
window.openBlackPostDialog = openBlackPostDialog;
window.closeBlackPostDialog = () => $('blackpost-dialog').classList.remove('active');
$('bp-text').oninput = () => $('bp-counter').innerText = $('bp-text').value.length;
window.submitBlackPost = async () => {
  const title = $('bp-title').value.trim();
  const content = $('bp-text').value.trim();
  if (!title || !content) {
    toast('عنوان و متن لازم', 'error');
    return;
  }
  try {
    const r = await fetch('/api/blackpost', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify({
        title,
        content
      })
    });
    const d = await r.json();
    if (d.success) {
      toast('✅ بلک‌پست منتشر شد');
      closeBlackPostDialog();
      if (_viewingProfileOf === currentUser.username) showUserProfile(currentUser.username);
    } else toast(d.error || 'خطا', 'error');
  } catch (_unused28) {
    toast('خطا', 'error');
  }
};

// Edit profile
/* ===== Item 23: Jalali birth date =====
   The field used to be <input type="date">, i.e. a Gregorian picker. Somebody who knows they were
   born on ۱۲ مرداد ۱۳۷۰ had to convert that date themselves, and most people guessed. It is three
   Jalali selects now, and the Gregorian date the database already stores is derived from them - so
   users.birth_date, the server's computeAge() and everything that reads `age` are untouched.
   The conversion is the standard jalCal algorithm rather than Intl: an old Android WebView cannot be
   relied on for the Persian calendar, and Intl cannot convert back the other way at all. */
const JMONTHS = ['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور','مهر','آبان','آذر','دی','بهمن','اسفند'];
function faDigits(n) {
  return String(n).replace(/[0-9]/g, c => _FA_D[+c]);
}
function jdiv(a, b) { return ~~(a / b); }
function jmod(a, b) { return a - ~~(a / b) * b; }

// Leap pattern of a Jalali year plus the day of March that its Farvardin 1 lands on.
function jalCal(jy) {
  const breaks = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];
  if (jy < breaks[0] || jy >= breaks[breaks.length - 1]) return null;
  const gy = jy + 621;
  let leapJ = -14, jp = breaks[0], jm = 0, jump = 0, n = 0;
  for (let i = 1; i < breaks.length; i++) {
    jm = breaks[i];
    jump = jm - jp;
    if (jy < jm) break;
    leapJ += jdiv(jump, 33) * 8 + jdiv(jmod(jump, 33), 4);
    jp = jm;
  }
  n = jy - jp;
  leapJ += jdiv(n, 33) * 8 + jdiv(jmod(n, 33) + 3, 4);
  if (jmod(jump, 33) === 4 && jump - n === 4) leapJ++;
  const leapG = jdiv(gy, 4) - jdiv((jdiv(gy, 100) + 1) * 3, 4) - 150;
  const march = 20 + leapJ - leapG;
  if (jump - n < 6) n = n - jump + jdiv(jump + 4, 33) * 33;
  let leap = jmod(jmod(n + 1, 33) - 1, 4);
  if (leap === -1) leap = 4;
  return { leap: leap, gy: gy, march: march };
}
// Gregorian date to Julian day number, and back.
function jg2d(gy, gm, gd) {
  const d = jdiv((gy + jdiv(gm - 8, 6) + 100100) * 1461, 4)
    + jdiv(153 * jmod(gm + 9, 12) + 2, 5) + gd - 34840408;
  return d - jdiv(jdiv(gy + 100100 + jdiv(gm - 8, 6), 100) * 3, 4) + 752;
}
function jd2g(jdn) {
  let j = 4 * jdn + 139361631;
  j += jdiv(jdiv(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = jdiv(jmod(j, 1461), 4) * 5 + 308;
  const gd = jdiv(jmod(i, 153), 5) + 1;
  const gm = jmod(jdiv(i, 153), 12) + 1;
  const gy = jdiv(j, 1461) - 100100 + jdiv(8 - gm, 6);
  return { gy: gy, gm: gm, gd: gd };
}
function jalaaliMonthLength(jy, jm) {
  if (jm <= 6) return 31;
  if (jm <= 11) return 30;
  const r = jalCal(jy);
  return (r && r.leap === 0) ? 30 : 29;
}
function jalaaliToGregorian(jy, jm, jd) {
  const r = jalCal(jy);
  if (!r) return null;
  return jd2g(jg2d(r.gy, 3, r.march) + (jm - 1) * 31 - jdiv(jm, 7) * (jm - 7) + jd - 1);
}
function gregorianToJalaali(gy, gm, gd) {
  const jdn = jg2d(gy, gm, gd);
  let jy = jd2g(jdn).gy - 621;
  const r = jalCal(jy);
  if (!r) return null;
  let k = jdn - jg2d(r.gy, 3, r.march);
  if (k >= 0) {
    if (k <= 185) return { jy: jy, jm: 1 + jdiv(k, 31), jd: jmod(k, 31) + 1 };
    k -= 186;
  } else {
    jy--;
    k += 179;
    if (r.leap === 1) k++;
  }
  return { jy: jy, jm: 7 + jdiv(k, 30), jd: jmod(k, 30) + 1 };
}

/* Rebuilt every time the dialog opens: the year list is relative to today, and the day list to the
   chosen month, so an impossible date like ۳۱ اسفند cannot be picked in the first place. */
function buildJDatePicker(gregorianDate) {
  const ys = $('ep-birth-y'), ms = $('ep-birth-m');
  if (!ys || !ms) return;
  const now = new Date();
  const nowJ = gregorianToJalaali(now.getFullYear(), now.getMonth() + 1, now.getDate());
  const thisJy = nowJ ? nowJ.jy : 1404;
  const mt = /^([0-9]{4})-([0-9]{2})-([0-9]{2})/.exec(String(gregorianDate || ''));
  const sel = mt ? gregorianToJalaali(+mt[1], +mt[2], +mt[3]) : null;
  // Five to a hundred years old: younger than five is nobody, older than a hundred is a mis-tap.
  let yo = '<option value="">سال</option>';
  for (let y = thisJy - 5; y >= thisJy - 100; y--) {
    yo += '<option value="' + y + '"' + (sel && sel.jy === y ? ' selected' : '') + '>' + faDigits(y) + '</option>';
  }
  ys.innerHTML = yo;
  let mo = '<option value="">ماه</option>';
  for (let i = 0; i < 12; i++) {
    mo += '<option value="' + (i + 1) + '"' + (sel && sel.jm === i + 1 ? ' selected' : '') + '>' + JMONTHS[i] + '</option>';
  }
  ms.innerHTML = mo;
  fillJDays(sel ? sel.jd : 0);
  updateJDateOut();
}
function fillJDays(keep) {
  const ds = $('ep-birth-d');
  if (!ds) return;
  const ys = $('ep-birth-y'), ms = $('ep-birth-m');
  const jy = parseInt(ys && ys.value) || 0, jm = parseInt(ms && ms.value) || 0;
  const len = (jy && jm) ? jalaaliMonthLength(jy, jm) : 31;
  let o = '<option value="">روز</option>';
  for (let d = 1; d <= len; d++) {
    o += '<option value="' + d + '"' + (keep === d ? ' selected' : '') + '>' + faDigits(d) + '</option>';
  }
  ds.innerHTML = o;
}
/* The hidden #ep-birth carries the Gregorian date, which is the only part the request sends. Two
   spinners out of three deliberately clear it instead of storing half a date. */
function readJDate() {
  const jy = parseInt(($('ep-birth-y') || {}).value) || 0;
  const jm = parseInt(($('ep-birth-m') || {}).value) || 0;
  const jd = parseInt(($('ep-birth-d') || {}).value) || 0;
  if (!jy || !jm || !jd) return null;
  const g = jalaaliToGregorian(jy, jm, jd);
  if (!g) return null;
  const two = v => (v < 10 ? '0' : '') + v;
  const now = new Date();
  let age = now.getFullYear() - g.gy;
  const md = (now.getMonth() + 1) - g.gm;
  if (md < 0 || (md === 0 && now.getDate() < g.gd)) age--;
  return { iso: g.gy + '-' + two(g.gm) + '-' + two(g.gd), age: (age >= 0 && age <= 120) ? age : null };
}
function updateJDateOut() {
  const g = readJDate(), out = $('ep-birth'), ageEl = $('ep-age');
  if (out) out.value = g ? g.iso : '';
  if (ageEl) ageEl.textContent = (g && g.age != null) ? '(' + faDigits(g.age) + ' سال)' : '';
}
// اسفند has 29 days in an ordinary year, so a ۳۰ left over from another month must not survive.
function onJDateChange() {
  fillJDays(parseInt(($('ep-birth-d') || {}).value) || 0);
  updateJDateOut();
}
window.onJDateChange = onJDateChange;

function openEditProfile() {
  $('ep-bio').value = currentUser.bio || '';
  // Populate the province <select> (value=id, text=label) — was previously empty,
  // which caused province changes to never save.
  const sel = $('ep-province');
  if (sel) {
    sel.innerHTML = PROVINCES.map(p => `<option value="${p.id}">${p.name}</option>`).join('');
    sel.value = currentUser.province || 'tehran';
    // Keep city in sync with chosen province by default
    sel.onchange = () => {
      const cityInput = $('ep-city');
      if (cityInput) cityInput.value = provinceLabel(sel.value);
    };
  }
  $('ep-city').value = currentUser.city || provinceLabel(currentUser.province || 'tehran');
  // Gender + birth date
  const gsel = $('ep-gender');
  if (gsel) gsel.value = String(currentUser.gender || 0);
  // Item 23: the three Jalali spinners, filled from the stored Gregorian date (or left empty).
  buildJDatePicker(currentUser.birthDate ? String(currentUser.birthDate).slice(0, 10) : '');
  $('editprofile-dialog').classList.add('active');
}
window.openEditProfile = openEditProfile;
window.closeEditProfileDialog = () => $('editprofile-dialog').classList.remove('active');
window.submitEditProfile = async () => {
  var _$17, _$18, _$19, _$20;
  const provId = ((_$17 = $('ep-province')) === null || _$17 === void 0 ? void 0 : _$17.value) || currentUser.province || 'tehran';
  const cityVal = (((_$18 = $('ep-city')) === null || _$18 === void 0 ? void 0 : _$18.value) || '').trim() || provinceLabel(provId);
  const genderVal = parseInt(((_$19 = $('ep-gender')) === null || _$19 === void 0 ? void 0 : _$19.value) || '0') || 0;
  const birthVal = (((_$20 = $('ep-birth')) === null || _$20 === void 0 ? void 0 : _$20.value) || '').trim(); // YYYY-MM-DD or ''
  /* Item 23: two spinners out of three is a half-answered question rather than a date. Saying so
     beats saving everything else and quietly dropping the birthday. */
  const jPicked = ['ep-birth-y', 'ep-birth-m', 'ep-birth-d'].filter(id => { const el = $(id); return el && el.value; }).length;
  if (jPicked && jPicked < 3) return toast('تاریخ تولد را کامل انتخاب کنید', 'error');
  const body = {
    bio: $('ep-bio').value,
    province: provId,
    city: cityVal,
    gender: genderVal
  };
  if (birthVal) body.birthDate = birthVal;
  try {
    const r = await fetch('/api/profile-update', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify(body)
    });
    const d = await r.json();
    if (d.success) {
      currentUser = {
        ...currentUser,
        ...d.user
      };
      updateUserUI();
      toast('✅ ذخیره شد');
      closeEditProfileDialog();
    } else {
      toast(d.error || 'خطا', 'error');
    }
  } catch (_unused29) {
    toast('خطا', 'error');
  }
};

// Change username
function openChangeUsername() {
  $('username-hint').innerText = currentUser.usernameChanged ? '⚠️ هزینه: ۱۵ سکه' : '✨ دفعه اول رایگان است';
  $('new-username').value = '';
  $('username-dialog').classList.add('active');
}
window.openChangeUsername = openChangeUsername;
window.closeUsernameDialog = () => $('username-dialog').classList.remove('active');
window.submitChangeUsername = async () => {
  const v = $('new-username').value.trim();
  if (!v || v.length < 5 || v.length > 20) {
    toast('نام کاربری باید ۵ تا ۲۰ کاراکتر باشد', 'error');
    return;
  }
  if (!/^[a-zA-Z0-9_]+$/.test(v)) {
    toast('فقط حروف انگلیسی، عدد و _', 'error');
    return;
  }
  try {
    const r = await fetch('/api/change-username', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify({
        newUsername: v
      })
    });
    const d = await r.json();
    if (d.success) {
      currentUser = d.user;
      updateUserUI();
      toast('✅ نام کاربری تغییر کرد');
      closeUsernameDialog();
    } else toast(d.error || 'خطا', 'error');
  } catch (_unused30) {
    toast('خطا', 'error');
  }
};

// ============ PROFILE DIALOG ============
async function showUserProfile(username) {
  if (!username) return;
  try {
    const r = await fetch('/api/user/' + encodeURIComponent(username));
    const d = await r.json();
    if (!d.success) {
      toast('کاربر یافت نشد', 'error');
      return;
    }
    window._lastViewedUser = d.user;
    window._lastViewedUserPosts = d.posts || [];
    _viewingProfileOf = username;
    renderProfileDialog(d.user, d.posts || []);
    // Check friend status for accurate button rendering
    if (username !== currentUser.username) {
      send('check-friend-status', {
        username
      });
    }
  } catch (_unused31) {
    toast('خطا', 'error');
  }
}
window.showUserProfile = showUserProfile;
window.showMyProfile = () => showUserProfile(currentUser.username);
window.showChatPartnerProfile = () => {
  if (chatState.type === 'pm' && chatState.partner) showUserProfile(chatState.partner);
};

// Format a "last seen" timestamp into a friendly Persian relative string.
function formatLastSeen(ts) {
  if (!ts) return 'نامشخص';
  const diff = Date.now() - Number(ts);
  if (diff < 60000) return 'لحظاتی پیش';
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins.toLocaleString('fa-IR')} دقیقه پیش`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs.toLocaleString('fa-IR')} ساعت پیش`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days.toLocaleString('fa-IR')} روز پیش`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months.toLocaleString('fa-IR')} ماه پیش`;
  return `${Math.floor(months / 12).toLocaleString('fa-IR')} سال پیش`;
}

// Block / unblock a user
window.blockUser = async username => {
  const ok = await customConfirm({
    title: 'بلاک کردن کاربر',
    message: `«${username}» بلاک شود؟ پیام‌ها و دوستی متقابل قطع می‌شود.`,
    icon: 'x',
    iconClass: 'red',
    confirmText: 'بلاک',
    confirmClass: 'red'
  });
  if (!ok) return;
  send('block-user', {
    username
  });
};
window.unblockUser = async username => {
  send('unblock-user', {
    username
  });
};

let roomInfoView;
function conversationStoryContext() {
  if (!chatState.inChatroom) return null;
  if (chatState.type === 'pm') return chatState.partner && chatState.partner !== currentUser?.username ? { peer:chatState.partner } : null;
  return currentRoom?.id ? { room:currentRoom.id, avatar:findRoom(currentRoom.id)?.avatar || '/cdn/logo-icon.png' } : null;
}
function refreshStoryAvatar() {
  const context = conversationStoryContext();
  if ($('ch-stories-btn')) $('ch-stories-btn').hidden = !context;
  const avatar = $('ch-avatar');
  if (avatar) {
    if (context?.peer) avatar.dataset.storyUser = context.peer;
    else delete avatar.dataset.storyUser;
  }
  window.BBFriendStories?.trackConversation(context,avatar);
}
window.onChatAvatarClick = () => {
  const avatar = $('ch-avatar');
  if (window.BBFriendStories?.openAvatarStory() || window.BBFriendStories?.openProfileStory(avatar?.dataset.storyUser,avatar)) return;
  onChatHeaderClick();
};
window.onChatHeaderClick = () => {
  if (chatState.type === 'pm' && chatState.partner) {
    showUserProfile(chatState.partner);
  } else if (chatState.inChatroom && currentRoom?.id) {
    openRoomInfoDialog(currentRoom);
  }
};

window.openConversationStories = () => {
  const context = conversationStoryContext();
  if (!context) return;
  if (context.room) return openRoomInfoDialog(currentRoom,'stories');
  const dialog = $('chat-stories-dialog');
  $('chat-stories-title').textContent = 'استوری‌های گفت‌وگو با ' + context.peer;
  dialog.classList.add('active'); dialog.querySelector('button')?.focus();
  window.BBFriendStories?.refreshRail($('chat-context-story-rail'),context,$('chat-context-story-status'));
};
window.closeConversationStories = () => {
  $('chat-stories-dialog')?.classList.remove('active');
  window.BBFriendStories?.hideRail($('chat-context-story-rail'));
};

function openRoomInfoDialog(room, tab = 'members') {
  if (roomInfoView?.room.id === room.id) { showRoomEditor(false); return selectRoomInfoTab(tab); }
  closeRoomInfoDialog(false);
  const token = authToken, cancel = new AbortController();
  const view = roomInfoView = { room, cancel, opener:document.activeElement, endpoint:'/api/room-profile/' + encodeURIComponent(room.id) };
  view.current = () => roomInfoView === view && token === authToken && currentRoom?.id === room.id;
  view.request = async (suffix = '', options = {}) => {
    const r = await fetch(view.endpoint + suffix,{ ...options, signal:options.signal || cancel.signal,
      headers:{ Authorization:'Bearer ' + token, ...options.headers },cache:'no-store' });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data?.success) throw Error(data?.error || 'اطلاعات گروه در دسترس نیست');
    return data;
  };
  $('ri-room-name').textContent = room.name || 'گروه';
  $('ri-room-avatar').innerHTML = roomAvatarHtml(findRoom(room.id) || room);
  $('ri-about').hidden = true; $('ri-about').textContent = '';
  $('ri-profile-actions').replaceChildren(); $('ri-edit').hidden = true;
  $('ri-play-song').hidden = !roomSongUrl(room);
  $('ri-online-count').textContent = '…'; $('ri-private-note').hidden = true;
  $('ri-admins').replaceChildren(); $('ri-members').replaceChildren();
  for (const section of $('ri-members-pane').querySelectorAll('.ri-section')) section.hidden = true;
  $('roominfo-dialog').classList.add('active');
  $('roominfo-dialog').querySelector('[role="dialog"]').setAttribute('aria-modal',String(!matchMedia('(min-width:880px)').matches));
  $('chatroom-screen').classList.add('room-info-open');
  $('ch-info-button').setAttribute('aria-expanded','true');
  showRoomEditor(false); selectRoomInfoTab(tab); $('ri-back').focus();
  loadRoomProfile(view);
  send('get-room-members',{ roomId:room.id });
}
window.closeRoomInfoDialog = (restore = true) => {
  if (!roomInfoView) return;
  const view = roomInfoView; roomInfoView = null;
  view.cancel.abort(); view.shared?.abort();
  view.moreMembers?.remove();
  $('ri-shared-pane').querySelectorAll('audio').forEach(a => a.pause());
  window.BBFriendStories?.hideRail($('ri-story-rail'));
  $('roominfo-dialog').classList.remove('active'); $('chatroom-screen').classList.remove('room-info-open');
  $('ch-info-button').setAttribute('aria-expanded','false');
  if (restore) (view.opener?.getClientRects().length ? view.opener : $('ch-info-button'))?.focus({ preventScroll:true });
};
window.backRoomInfo = () => { if (roomInfoView?.editing) showRoomEditor(false); else closeRoomInfoDialog(); };
window.showRoomEditor = (editing = true) => {
  if (!roomInfoView || (editing && $('ri-edit').hidden)) return;
  roomInfoView.editing = editing;
  $('ri-panel-title').textContent = editing ? 'تنظیمات گروه' : 'اطلاعات گروه';
  $('ri-overview').hidden = editing;
  $('ri-profile-actions').hidden = !editing;
  if (editing) $('ri-profile-actions').querySelector('input,button')?.focus();
};
window.copyRoomLink = async () => {
  if (!roomInfoView?.current()) return;
  const link = new URL('/Game',location.origin);
  link.searchParams.set('group',roomInfoView.room.id);
  try { await navigator.clipboard.writeText(link.href); toast('لینک گروه کپی شد'); }
  catch (_) { toast('کپی لینک ممکن نشد','error'); }
};

function selectRoomInfoTab(tab) {
  const view = roomInfoView;
  if (!view || !['members','stories','media','voice','links'].includes(tab)) return;
  view.tab = tab;
  for (const b of $('ri-tabs').querySelectorAll('[data-ri-tab]')) {
    const selected = b.dataset.riTab === tab;
    b.setAttribute('aria-selected',String(selected)); b.tabIndex = selected ? 0 : -1;
  }
  $('ri-members-pane').hidden = tab !== 'members'; $('ri-stories-pane').hidden = tab !== 'stories';
  const shared = $('ri-shared-pane'); shared.hidden = tab === 'members' || tab === 'stories';
  view.shared?.abort(); shared.querySelectorAll('audio').forEach(a => a.pause()); shared.replaceChildren();
  if (tab === 'stories') window.BBFriendStories?.refreshRail($('ri-story-rail'),conversationStoryContext(),$('ri-story-status'));
  else window.BBFriendStories?.hideRail($('ri-story-rail'));
  if (!shared.hidden) loadRoomShared(view,tab,shared);
}
async function loadRoomShared(view, tab, panel) {
  const cancel = view.shared = new AbortController();
  panel.setAttribute('aria-labelledby','ri-tab-'+tab);
  panel.textContent = 'در حال دریافت…';
  try {
    const items = view.room.id === 'staff_private'
      ? (allMessages.staff_private || []).slice().reverse().filter(m => !m.bot && (tab === 'voice' ? m.kind === 'voice' : tab === 'links' && /https?:\/\//.test(m.content || '')))
      : (await view.request('/shared?tab=' + tab,{ signal:cancel.signal })).items;
    if (!view.current() || cancel.signal.aborted) return;
    const list = document.createElement('div'); list.className = 'ri-shared ri-shared-' + tab;
    for (const item of items || []) {
      const row = document.createElement(tab === 'media' ? 'button' : 'div');
      row.className = 'ri-media-item';
      if (tab === 'media') {
        const pic = document.createElement('img'); pic.src = item.url; pic.loading = 'lazy'; pic.alt = 'تصویر گروه';
        row.type = 'button'; row.append(pic); row.onclick = () => openImagePreview(item.url,view.room.name);
      } else if (tab === 'voice') {
        const audio = document.createElement('audio'); audio.src = item.url; audio.controls = true; audio.preload = 'none'; row.append(audio);
        audio.onplay = () => list.querySelectorAll('audio').forEach(a => { if (a !== audio) a.pause(); });
      } else row.innerHTML = linkifyText(escapeHtml(item.content || ''));
      list.append(row);
    }
    if (list.childElementCount) panel.replaceChildren(list); else panel.textContent = 'هنوز موردی برای نمایش نیست.';
  } catch (err) { if (view.current() && !cancel.signal.aborted) panel.textContent = err.message; }
}

$('ri-tabs').addEventListener('click', e => { const button = e.target.closest('[data-ri-tab]'); if (button) selectRoomInfoTab(button.dataset.riTab); });
$('ri-tabs').addEventListener('keydown', e => {
  if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
  const buttons = [...$('ri-tabs').querySelectorAll('[data-ri-tab]')];
  const i = buttons.indexOf(e.target); if (i < 0) return;
  e.preventDefault();
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length-1 : (i + (e.key === 'ArrowLeft' ? 1 : -1) + buttons.length) % buttons.length;
  selectRoomInfoTab(buttons[next].dataset.riTab); buttons[next].focus();
});
$('roominfo-dialog').addEventListener('click',e => { if (e.target === $('roominfo-dialog')) closeRoomInfoDialog(); });
$('chat-stories-dialog').addEventListener('click',e => { if (e.target === $('chat-stories-dialog')) closeConversationStories(); });
document.addEventListener('keydown',e => {
  if (e.key !== 'Escape' || e.defaultPrevented || !chatState.inChatroom || $('friend-story-viewer') || document.querySelector('.bb-story-editor')) return;
  const dialog = topmostDialog();
  if (dialog?.id === 'chat-stories-dialog') closeConversationStories();
  else if (dialog?.id === 'roominfo-dialog') backRoomInfo();
  else if (!dialog && !$('ch-tools-menu').hidden) { toggleChatTools(false); $('ch-tools-toggle').focus(); }
  else if (!dialog && !$('chat-search-bar').hidden) { toggleChatSearch(false); $('ch-search-toggle').focus(); }
  else return;
  e.preventDefault();
});

function paintRoomProfile(room) {
  $('ri-room-name').textContent = room.name;
  $('ri-room-avatar').innerHTML = roomAvatarHtml(room);
  $('ri-about').textContent = room.about || ''; $('ri-about').hidden = !room.about;
}
async function loadRoomProfile(view) {
  const { room, current:stillOpen, request } = view;
  try {
    const data = await request();
    if (!stillOpen()) return;
    paintRoomProfile(data.room);
    $('ri-online-count').textContent = faDigits(data.online ?? 0);
    if (data.staffView) loadRecentRoomMembers(view);
    currentRoom.song = room.song = data.song;
    $('ri-play-song').hidden = !roomSongUrl(currentRoom);
    updateRoomMusicControl();
    $('ri-edit').hidden = !(data.canEdit || data.canMusic);
    const host = $('ri-profile-actions'); host.replaceChildren();
    if (data.canEdit) {
      const edit = document.createElement('section'); edit.className = 'ri-editor';
      edit.innerHTML = '<h3>اطلاعات گروه</h3><form><label>نام گروه<input name="name" maxlength="60" required></label><label>معرفی گروه<textarea name="about" rows="3" maxlength="500"></textarea></label><label>عکس گروه<input name="avatar" type="file" accept="image/*"></label><button type="submit" class="dialog-btn purple">ذخیرهٔ تغییرات</button></form>';
      const form = edit.querySelector('form'), input = form.elements.namedItem('name'), image = form.elements.namedItem('avatar');
      const about = form.elements.namedItem('about'); about.value = data.room.about || '';
      input.value = data.room.name;
      form.onsubmit = async e => {
        e.preventDefault(); const save = form.querySelector('button');
        if (save.disabled || !input.value.trim()) return;
        save.disabled = true;
        try {
          const file = image.files[0];
          const body = {name:input.value,about:about.value};
          if (file) {
            if (file.size > 5*1024*1024) throw Error('سقف حجم عکس ۵ مگابایت است');
            body.avatarParts = await window.BBUploadParts.stage(file,'room-photo',authToken,null,() => !stillOpen());
            body.avatarLength = file.size;
          }
          if (!stillOpen()) return;
          const fresh = await request('',{ method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body) });
          if (stillOpen()) {
            Object.assign(room,fresh);
            paintRoomProfile(fresh); input.value = fresh.name; about.value = fresh.about;
            $('ch-title').textContent = fresh.name;
            $('ch-avatar').innerHTML = roomAvatarHtml(room);
            image.value = ''; showRoomEditor(false); $('ri-edit').focus();
          }
          loadRooms(true); toast('اطلاعات اتاق ذخیره شد');
        } catch (err) { toast(err.message,'error'); } finally { save.disabled = false; }
      };
      host.append(edit);
    }
    if (data.canMusic) {
      const change = document.createElement('section'); change.className = 'ri-editor';
      change.innerHTML = '<h3>آهنگ گروه</h3><form><label>فایل صوتی (تا ۳۰ مگابایت)<input name="audio" type="file" accept="audio/*" required></label><button type="submit" class="dialog-btn purple">آپلود آهنگ</button></form>';
      const form = change.querySelector('form');
      form.onsubmit = async e => {
        e.preventDefault(); const button = form.querySelector('button'), file = form.elements.namedItem('audio').files[0];
        if (button.disabled || !file) return;
        if (file.size > 30*1024*1024) return toast('سقف حجم آهنگ ۳۰ مگابایت است','error');
        button.disabled = true; button.textContent = 'در حال آپلود…';
        try {
          const payload = new FormData(); payload.append('file',file);
          const result = await request('/song',{ method:'POST',body:payload });
          if (room.id === 'public') { window._setting_songUrl = result.url; window._setting_songEnabled = true; renderChatroomSong(); }
          if (stillOpen()) { currentRoom.song = room.song = result.url; $('ri-play-song').hidden = false; form.reset(); updateRoomMusicControl(); }
          toast('آهنگ اتاق ذخیره شد');
        } catch (err) { toast(err.message,'error'); }
        finally { button.disabled = false; button.textContent = 'آپلود آهنگ'; }
      };
      host.append(change);
    }
  } catch (err) { if (stillOpen()) toast(err.message,'error'); }
}
async function loadRecentRoomMembers(view, before = '') {
  if (view.loadingMembers) return;
  view.loadingMembers = true;
  const admins = $('ri-admins'), members = $('ri-members');
  admins.previousElementSibling.textContent = 'پرسنل فعال در ۷ روز اخیر';
  members.previousElementSibling.textContent = 'اعضای فعال در ۷ روز اخیر';
  view.moreMembers?.remove();
  if (!before) { admins.replaceChildren(); members.textContent = 'در حال دریافت…'; }
  $('ri-private-note').hidden = true;
  for (const section of $('ri-members-pane').querySelectorAll('.ri-section')) section.hidden = false;
  const more = (label, cursor) => {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'dialog-btn glass'; button.textContent = label;
    button.onclick = () => loadRecentRoomMembers(view,cursor);
    members.after(button); view.moreMembers = button;
  };
  try {
    const data = await view.request('/members' + (before ? '?before=' + encodeURIComponent(before) : ''));
    if (!view.current()) return;
    $('ri-online-count').textContent = faDigits(data.total);
    if (!before) members.replaceChildren();
    for (const member of data.members) {
      const row = document.createElement('button');
      row.type = 'button'; row.className = 'ri-member';
      row.innerHTML = `<span class="ri-avatar">${member.avatar ? `<img src="${escapeAttr(member.avatar)}" alt="">` : escapeHtml(getInitial(member.username))}${member.online ? '<span class="online-dot ri-online"></span>' : ''}</span>
        <span class="ri-name">${nameMarksHtml(member,badgeSvg(member.badge))}<bdi>${escapeHtml(member.username)}</bdi><small>${member.online ? 'آنلاین' : escapeHtml(formatLastSeen(member.lastSeen))}</small></span>`;
      row.onclick = () => { closeRoomInfoDialog(false); showUserProfile(member.username); };
      (member.isStaff ? admins : members).append(row);
    }
    if (!before && !data.members.length) members.textContent = 'در هفتهٔ گذشته عضوی آنلاین نبوده است';
    if (data.next) more('نمایش ادامهٔ اعضا',data.next);
  } catch (error) {
    if (view.current()) { if (!before) members.textContent = error.message; more('تلاش دوباره',before); }
  } finally { view.loadingMembers = false; }
}
function renderRoomMembers(data) {
  // Also update header online count if it's the current room
  if (currentRoom && data.roomId === currentRoom.id) {
    const el = document.getElementById('ch-online-count');
    if (el) el.innerText = (data.total || 0).toLocaleString('fa-IR');
  }
  if (!roomInfoView?.current() || roomInfoView.room.id !== data.roomId) return;
  $('ri-online-count').textContent = (data.total || 0).toLocaleString('fa-IR');
  $('ri-private-note').hidden = !!data.staffView;
}
/* Items 1/2/8/28: the hero layout. Every field the old two-column header carried is still
   written here — the difference is where it lands, not what is shown. */
function renderProfileDialog(user, posts) {
  const isMe = user.username === currentUser.username;
  window._dpUser = user;
  // Apply SET graphic class to dialog-sheet for Theolder/Moros (matched set) + Nategh
  const sheet = $('dp-sheet');
  if (sheet) {
    sheet.classList.remove('set-theolder-profile', 'set-nategh-profile');
    if (user.username === 'Theolder' || user.username === 'Moros') {
      sheet.classList.add('set-theolder-profile');
    } else if (user.username === 'Nategh') {
      sheet.classList.add('set-nategh-profile');
    }
    sheet.scrollTop = 0;
  }
  const badge = user.customBadge
    ? `<img class="custom-badge" src="${escapeAttr(user.customBadge)}" alt="" onerror="this.style.display='none'">`
    : badgeSvg(user.badge);
  $('dp-name').innerHTML = `${nameMarksHtml(user, badge + ' ')}${escapeHtml(user.username)}`;
  const handleEl = $('dp-handle');
  if (handleEl) handleEl.textContent = '@' + user.username;
  $('dp-initial').innerText = getInitial(user.username);
  const avUname = $('dp-avatar-username');
  if (avUname) avUname.innerText = user.username || '';
  if (user.avatar && user.avatar !== '/cdn/default-avatar.png') {
    $('dp-avatar-img').src = cachedImgSrc(user.avatar);
    $('dp-avatar-img').style.display = 'block';
    $('dp-initial').style.display = 'none';
  } else {
    $('dp-avatar-img').removeAttribute('src');
    $('dp-avatar-img').style.display = 'none';
    $('dp-initial').style.display = 'block';
  }
  // Same frame rule as the chatroom, so a user's tier reads the same in both places.
  applyLeagueRing($('dp-avatar-frame'), user.league);
  // Purchased look: the halo rides outside the league ring, the cover backs the whole hero.
  applyHalo($('dp-avatar-frame'), user.halo);
  paintGiftRim($('dp-avatar-frame'), user.giftBadge);
  applyCover($('dp-cover'), user.cover, user.coverUrl, (user.giftBadge && user.giftBadge.bg) || null); // item 36
  const vip = $('dp-vip');
  if (vip) vip.style.display = user.isPremium ? '' : 'none';
  // Gifts on this profile — loaded separately so the dialog paints immediately.
  loadProfileGifts(user.username);
  /* A banned account is stamped over its own avatar so the state is unmissable, and the
     league frame is overridden to red so the row reads as banned even at a glance. */
  const bannedBox = $('dp-banned');
  const frame = $('dp-avatar-frame');
  if (frame) frame.dataset.storyUser = user.username;
  window.BBFriendStories?.paintProfiles(frame?.parentElement || document);
  window.BBFriendStories?.primeProfiles();
  if (bannedBox) {
    if (user.isBanned) {
      const untilTxt = user.banUntil && user.banUntil > Date.now()
        ? 'تا ' + new Date(user.banUntil).toLocaleDateString('fa-IR')
        : 'دائمی';
      bannedBox.innerHTML = '<span class="banned-ribbon">کاربر مسدود</span>' +
        '<span class="banned-until">' + escapeHtml(untilTxt) + '</span>';
      bannedBox.style.display = 'flex';
      if (frame) frame.classList.add('is-banned');
    } else {
      bannedBox.style.display = 'none';
      if (frame) frame.classList.remove('is-banned');
    }
  }

  // staff_code is stored in Persian for set users (Theolder=محمد, Moros=رکسانا, Nategh=ناطق)
  const displayCode = user.staffCode || '';
  let tags = '';
  if (user.league) tags += `<span class="profile-tag league">${leagueLabel(user.league)} 🏆</span>`;
  if (user.isVerified) tags += `<span class="profile-tag verified">رسمی ${badgeSvg('verified')}</span>`;
  // Item 28: a premium account says how much of it is left, not just that it has it.
  if (user.isPremium) {
    const left = premiumDaysLeft(user.premiumExpires);
    tags += `<span class="profile-tag premium">پرمیوم ⭐${left ? ' · ' + left.toLocaleString('fa-IR') + ' روز' : ''}</span>`;
  }
  if (user.role === 'creator') tags += `<span class="profile-tag admin">توسعه دهنده بلک بورد ${displayCode ? '• ' + displayCode : ''} 👑</span>`;
  else if (user.role === 'moderator') tags += `<span class="profile-tag admin">ناظر ${displayCode} 🛡</span>`;
  else if (user.role === 'senior') tags += `<span class="profile-tag admin senior">پشتیبان ارشد ${displayCode} 🎖</span>`;
  else if (user.role === 'support') tags += `<span class="profile-tag admin">پشتیبان ${displayCode} 🎧</span>`;
  /* دستهٔ بیست‌ودوم: تگِ هویتِ سفارشی کنار بقیهٔ تگ‌ها در پروفایلِ طرف مقابل هم. */
  tags += customTagHtml(user);
  $('dp-tags').innerHTML = tags;
  $('dp-role').innerHTML = user.role !== 'user'
    ? `${roleLabel(user.role)} ${displayCode ? '• کد ' + displayCode : ''}`
    : `${leagueNameFromLevel(user.level)} • سطح ${user.level || 1}`;
  $('dp-status').innerHTML = user.online ? `<span style="color:#10b981;">●</span> آنلاین` : 'آفلاین';
  // Meta line: gender, age, province, last seen
  const metaParts = [];
  if (user.gender === 1) metaParts.push('👦 پسر'); else if (user.gender === 2) metaParts.push('👧 دختر');
  if (user.age != null) metaParts.push(`🎂 ${user.age} سال`);
  if (user.province) metaParts.push(`📍 ${provinceLabel(user.province)}`);
  if (!user.online) {
    if (user.lastSeenHidden && user.lastSeen == null) metaParts.push('👁 آخرین بازدید مخفی');
    else if (user.lastSeen) metaParts.push(`🕒 ${formatLastSeen(user.lastSeen)}`);
  }
  const metaEl = $('dp-meta');
  if (metaEl) metaEl.innerHTML = metaParts.map(p => `<span class="pm-chip">${p}</span>`).join('');
  // Staff warning box (green/red)
  const warnEl = $('dp-warning');
  if (warnEl) {
    if (user.warning && user.warning.text) {
      const col = user.warning.color === 'green' ? 'green' : 'red';
      warnEl.className = 'dp-warning-box ' + col;
      warnEl.style.display = 'block';
      warnEl.innerHTML = `<div class="dpw-text">${escapeHtml(user.warning.text)}</div>
        <div class="dpw-by">${col === 'red' ? '🔴' : '🟢'} ${user.warning.byCode ? 'کد ناظر: ' + escapeHtml(user.warning.byCode) : escapeHtml(user.warning.byUsername || '')}</div>`;
    } else {
      warnEl.style.display = 'none';
      warnEl.innerHTML = '';
    }
  }
  // Stat row
  $('dp-level-num').innerText = (user.level || 1).toLocaleString('fa-IR');
  const leagueImg = leagueIconUrl(user.level || 1);
  const leagueName = leagueNameFromLevel(user.level || 1);
  $('dp-league-icon').innerHTML = `<img src="${leagueImg}" alt="${leagueName}" onerror="this.outerHTML='<div class=&quot;league-icon-fallback&quot;>🏆</div>'">`;
  $('dp-league-name').innerText = leagueName;
  $('dp-rate').innerText = (user.winRate || (user.plays ? Math.round(user.wins / user.plays * 100) : 0)) + '٪';
  const friendsCountEl = $('dp-friends-count');
  if (friendsCountEl) friendsCountEl.innerText = Number(user.friendsCount || 0).toLocaleString('fa-IR');
  const coinsEl = $('dp-coins');
  const gemsEl = $('dp-gems');
  if (coinsEl) coinsEl.innerText = Number(user.coins || 0).toLocaleString('fa-IR');
  if (gemsEl) gemsEl.innerText = Number(user.gems || 0).toLocaleString('fa-IR');
  /* آیتم ۲ (دستهٔ هجدهم): «کادر های بلک کوین و بلک جم رو به طور کل از پروفایل حذف کن».
     markupِ این دو کارت در public/index.htmlِ تولید است (نه لزوماً نسخهٔ محلی)، پس حذفِ امن و
     سراسری را همینجا با display:none و null-guard انجام می‌دهیم تا هم محلی هم تولید پوشش داده
     شوند و markup اختراع نکنیم. .pf-crown-row وسط‌چین است، پس آواتار بی این دو کنارش وسط
     می‌ماند. میان‌بُرِ کلیکِ فروشگاه هم دیگر لازم نیست چون کارتی برای کلیک نمانده. */
  const wCoin = $('dp-wallet-coin'), wGem = $('dp-wallet-gem');
  [wCoin, wGem].forEach(w => { if (w) w.style.display = 'none'; });
  $('dp-bio').innerText = user.bio || 'بدون بیوگرافی';
  // Render BlackPost wall using renderWall (includes delete button)
  renderWall(posts, isMe);
  const isFriend = friendEntry(user.username);
  const pendingSentId = sentRequests[user.username];
  const fStatus = friendStatusCache[user.username];
  const uEsc = escapeHtml(user.username);
  /* Own profile gets the edit / overflow pair from the reference design in the top bar; the
     row of coloured buttons below is for what you do *to* someone else. */
  const topEl = $('dp-top-actions');
  if (topEl) {
    topEl.innerHTML = isMe
      ? `<button class="pf-top-btn wide" onclick="closeProfileDialog(); goto('settings'); openSettingsDialog();">${svgIcon('edit', 15)} ویرایش پروفایل</button>
         <button class="pf-top-btn" onclick="openProfileMore()" aria-label="بیشتر">⋯</button>`
      : `<button class="pf-top-btn" onclick="openProfileMore()" aria-label="بیشتر">⋯</button>`;
  }
  let actions = '';
  if (isMe) {
    actions = `
      <button class="dialog-btn green" onclick="location.href='/giftpay'">${svgIcon('gift', 16)} فروشگاه گیفت</button>
      <button class="dialog-btn glass" onclick="location.href='/giftbot'">${svgIcon('shop', 16)} ربات خرید گیفت</button>`;
  } else if (isFriend) {
    actions = `
      <button class="dialog-btn green" onclick="closeProfileDialog(); enterPM('${uEsc}');">${svgIcon('chat', 16)} پیام</button>
      <button class="dialog-btn red" onclick="unfriend('${uEsc}')">${svgIcon('x', 16)} لغو دوستی</button>`;
  } else if (pendingSentId || fStatus && fStatus.status === 'sent') {
    const rid = pendingSentId || fStatus.requestId;
    actions = `
      <div class="dialog-btn glass" style="opacity:0.85; cursor:default;">${svgIcon('clock', 16)} در انتظار قبول</div>
      <button class="dialog-btn red" onclick="cancelFriendRequest('${rid}','${uEsc}')">${svgIcon('x', 16)} لغو درخواست</button>`;
  } else if (fStatus && fStatus.status === 'received') {
    actions = `
      <button class="dialog-btn green" onclick="acceptFriendFromProfile('${fStatus.requestId}')">${svgIcon('check', 16)} قبول</button>
      <button class="dialog-btn red" onclick="rejectFriendFromProfile('${fStatus.requestId}')">${svgIcon('x', 16)} رد</button>`;
  } else {
    actions = `
      <button class="dialog-btn green" onclick="openFriendReqDialog('${uEsc}')">${svgIcon('plus', 16)} افزودن</button>
      <button class="dialog-btn glass" onclick="closeProfileDialog(); enterPM('${uEsc}');">${svgIcon('chat', 16)} پیام</button>`;
  }
  $('dp-actions').innerHTML = actions;
  /* Item 38: the moderator toolbar no longer lives on a user's profile — those controls are
     in the management panel, where the audit trail and the rank checks already are. */
  const ctaEl = $('dp-cta');
  if (ctaEl) {
    ctaEl.innerHTML = isMe
      ? `<button class="dialog-btn purple" onclick="openGiftSend('')">${svgIcon('gift', 17)} ارسال هدیه به یک دوست</button>`
      : `<button class="dialog-btn purple" onclick="openGiftSend('${uEsc}')">${svgIcon('gift', 17)} ارسال هدیه به ${uEsc}</button>`;
  }
  switchProfileTab('gifts');
  $('profile-dialog').classList.add('active');
  /* Item 23: a birthday is the one thing about a profile that changes with the
     calendar rather than with the account, so it is checked on every open - for
     whoever opens it, the owner included. The anchor is read after the dialog has
     been activated, because a hidden sheet has no rectangle to rain out of. */
  startBirthdayConfetti(user);
  /* آیتم ۵ (دستهٔ پانزدهم): مدالِ گیفتِ زوم‌شونده + متنِ «تولدت مبارک» کنارِ کانفتیِ موجود. */
  startBirthdayGift(user);
}
/* Whole days of premium still to run, or 0 when the account has none. */
function premiumDaysLeft(expires) {
  const ms = Number(expires || 0) - Date.now();
  return ms > 0 ? Math.max(1, Math.ceil(ms / 86400000)) : 0;
}
window.premiumDaysLeft = premiumDaysLeft;
/* Overflow menu: report / block, and the things that would otherwise crowd the action row. */
window.openProfileMore = () => {
  const u = window._dpUser;
  if (!u) return;
  const isMe = u.username === currentUser.username;
  const rows = [];
  if (isMe) {
    rows.push(['ویرایش پروفایل', 'edit', () => { closeProfileDialog(); goto('settings'); openSettingsDialog(); }]);
    rows.push(['تنظیمات', 'settings', () => { closeProfileDialog(); goto('settings'); }]);
    rows.push(['کپی نام کاربری', 'check', () => copyTextToClipboard('@' + u.username)]);
  } else {
    rows.push(['گزارش کاربر', 'flag', () => openReportDialog('user', u.username, u.username, '')]);
    rows.push([u.blockedByMe ? 'رفع بلاک' : 'بلاک کردن', u.blockedByMe ? 'check' : 'ban',
      () => u.blockedByMe ? unblockUser(u.username) : blockUser(u.username)]);
    rows.push(['کپی نام کاربری', 'check', () => copyTextToClipboard('@' + u.username)]);
  }
  showActionSheet(rows);
};

/* A Telegram-style row menu. Built on demand and removed on close, so nothing sits in the
   DOM between uses; `on-top` puts it above whichever dialog opened it. */
function showActionSheet(rows, title) {
  const old = document.getElementById('as-overlay');
  if (old) old.remove();
  const ov = document.createElement('div');
  ov.id = 'as-overlay';
  ov.className = 'dialog-overlay on-top active';
  ov.innerHTML = `<div class="dialog-sheet as-sheet">
      ${title ? `<div class="as-title">${escapeHtml(title)}</div>` : ''}
      <div class="as-rows"></div>
      <button type="button" class="as-row cancel" id="as-cancel">انصراف</button>
    </div>`;
  const close = () => ov.remove();
  const box = ov.querySelector('.as-rows');
  rows.forEach(r => {
    const [label, icon, fn, danger] = r;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'as-row' + (danger ? ' danger' : '');
    b.innerHTML = (icon ? svgIcon(icon, 17) : '') + '<span>' + escapeHtml(label) + '</span>';
    b.onclick = () => { close(); try { fn(); } catch (_e) {} };
    box.appendChild(b);
  });
  ov.querySelector('#as-cancel').onclick = close;
  ov.onclick = e => { if (e.target === ov) close(); };
  document.body.appendChild(ov);
}
window.showActionSheet = showActionSheet;
/* ---------------------------------------------------------------------------
   Item 13: long-press a conversation row -> pin / delete / block / clear.

   Two routes reach the same sheet, because an old Android WebView is not
   reliable about either one on its own: `contextmenu`, which most builds
   already fire on a long press, and a 450ms touch timer for the ones that do
   not. Whichever fires first wins; a flag then swallows the follow-up tap in
   the capture phase, so opening the sheet never also opens the conversation.
--------------------------------------------------------------------------- */
let _lpTimer = null, _lpFired = false, _lpStart = null;

function _lpSwallowNextClick() {
  _lpFired = true;
  /* The click may never arrive (contextmenu with no tap after it), so the flag
     clears itself instead of eating the next real tap half a minute later. */
  setTimeout(() => { _lpFired = false; }, 800);
}

function openChatActions(username) {
  const f = friends.find(x => x.username === username) || { username: username };
  const blocked = !!f.blockedByMe;
  const rows = [
    [f.pinned ? 'برداشتن سنجاق' : 'سنجاق کردن', 'pin', () => toggleChatPin(username, !f.pinned)],
    ['حذف گفتگو', 'trash', () => deleteChatConversation(username), true],
    [blocked ? 'رفع بلاک' : 'بلاک کردن', blocked ? 'check' : 'ban',
      () => blocked ? unblockUser(username) : blockUser(username), !blocked],
    ['پاک کردن تاریخچه', 'x', () => clearChatHistoryFromList(username), true]
  ];
  showActionSheet(rows, username);
}
window.openChatActions = openChatActions;

function initChatRowLongPress(div) {
  if (!div || div._lpBound) return;
  div._lpBound = true;
  const rowOf = t => {
    let n = t;
    while (n && n !== div) {
      if (n.classList && n.classList.contains('chat-list-row') && n.dataset && n.dataset.user) return n;
      n = n.parentNode;
    }
    return null;
  };
  const cancel = () => { if (_lpTimer) { clearTimeout(_lpTimer); _lpTimer = null; } };
  div.addEventListener('touchstart', e => {
    cancel();
    const row = rowOf(e.target);
    if (!row) return;
    const t0 = (e.touches && e.touches[0]) || {};
    _lpStart = { x: t0.clientX || 0, y: t0.clientY || 0 };
    _lpTimer = setTimeout(() => {
      _lpTimer = null;
      if (navigator.vibrate) { try { navigator.vibrate(18); } catch (_) {} }
      _lpSwallowNextClick();
      openChatActions(row.dataset.user);
    }, 450);
  }, { passive: true });
  /* A drag through the list must not open the sheet on the row the finger
     happens to end up over. */
  div.addEventListener('touchmove', e => {
    if (!_lpTimer || !_lpStart) return;
    const t = (e.touches && e.touches[0]) || {};
    if (Math.abs((t.clientX || 0) - _lpStart.x) > 10 || Math.abs((t.clientY || 0) - _lpStart.y) > 10) cancel();
  }, { passive: true });
  div.addEventListener('touchend', cancel);
  div.addEventListener('touchcancel', cancel);
  div.addEventListener('contextmenu', e => {
    const row = rowOf(e.target);
    if (!row) return;
    e.preventDefault();
    cancel();
    if (navigator.vibrate) { try { navigator.vibrate(18); } catch (_) {} }
    _lpSwallowNextClick();
    openChatActions(row.dataset.user);
  });
  /* Capture phase, so this runs before the row's own onclick attribute. */
  div.addEventListener('click', e => {
    if (!_lpFired) return;
    e.preventDefault();
    e.stopPropagation();
    _lpFired = false;
  }, true);
}

/* آیتم ۵ (دستهٔ سیزدهم): «اگر توی پروفایل روی گیفتی نگه داشتی هم بشه سنجاق کرد».
   نگه‌داشتن روی گیفتِ دورِ آواتار → اکشن‌شیتِ سنجاق/برداشتنِ سنجاق. همان دو مسیرِ
   initChatRowLongPress (تایمرِ ۴۵۰ms لمس + contextmenu) بازاستفاده شد، چون WebViewِ
   قدیمی روی هیچ‌کدام به‌تنهایی قابل‌اتکا نیست. delegation روی خودِ ظرفِ اوربیت است تا
   بازنویسیِ innerHTML در هر بار لود، بایند را از بین نبرد؛ پرچمِ مشترکِ _lpFired کلیکِ
   باز‌کردنِ گیفت را می‌بلعد. فقط برای مالک بایند می‌شود (سرور هم مالکیت را می‌سنجد). */
function _orbitBtnOf(div, t) {
  let n = t;
  while (n && n !== div) {
    if (n.classList && (n.classList.contains('pfo') || n.classList.contains('dp-gift')) && n.dataset && n.dataset.gidx != null) return n;
    n = n.parentNode;
  }
  return null;
}
/* آیتم ۴ (دستهٔ چهاردهم): «وقتی روی گیفتِ خودت در پروفایل نگه می‌داری، باتوم‌شیت بیاید:
   سنجاق/اعمال/کپیِ لینک/فروش/مخفی». نگه‌داشتن پیش‌تر فقط «سنجاق» می‌داد؛ حالا همان اکشن‌شیت
   پنج ردیف دارد. چون این مسیر فقط برای مالک بایند می‌شود (قفسهٔ «my» همیشه مالک، و اوربیتِ
   پروفایل تنها با isMine)، همان توابعِ نمای گیفت بازاستفاده می‌شوند: آن‌ها گیفت را از _gvGift
   می‌خوانند، پس پیش از هر کدام _gvGift=g ست می‌شود. کپیِ لینک به‌جای خواندن از #gv-link-input
   (که در این شیت وجود ندارد) مستقیم از g.code لینک می‌سازد. اعمال/فروش فقط برای گیفتِ
   فروخته‌نشده، و اعمال افزون بر آن نیازمندِ پرمیوم است (سرور هم دوباره می‌سنجد). */
function openGiftPinActions(idx, src) {
  const list = src === 'my' ? _myGifts : _profileGifts;
  const g = list && list[idx];
  if (!g || !g.id) return;
  _giftActionSheet(g, idx, src);
}
/* همان اکشن‌شیتِ «قابلیت‌های نگه‌داشتن» روی خودِ آبجکتِ گیفت — برای بازکردنِ همان منو از
   دکمهٔ ⋮ در openGiftView (که idx ندارد ولی همان g را دارد). pin با idx/src نیاز دارد؛
   بقیهٔ کنش‌ها فقط _gvGift=g می‌خواهند. */
function _giftActionSheet(g, idx, src) {
  const rows = [];
  /* دستهٔ سی‌اُم: اگر گیفتِ ربات است (ویترین)، منوی مالکانه نمی‌آید — فقط «خرید با سکه».
     ربات را با g.giftbot می‌شناسیم که از giftRow می‌آید (ownerIsBot). */
  if (g.giftbot) {
    rows.push(['خرید · ' + faNum(g.price || 0) + ' سکه', 'coin', () => { _gvGift = g; buyBotGift(); }]);
    if (g.code) rows.push(['کپی لینک هدیه', 'check', () => copyTextToClipboard(location.origin + '/gift/' + g.code)]);
    showActionSheet(rows, g.title || 'هدیه');
    return;
  }
  /* سنجاق به index/srcِ اوربیت بستگی دارد پس فقط از مسیرِ نگه‌داشتن (long-press) می‌آید و
     از دکمهٔ ⋮ در نمایِ گیفت نیست (آن دیالوگِ خودِ گیفت است نه قفسه). */
  if (idx !== undefined && src !== undefined) {
    rows.push([g.pinned ? 'برداشتن سنجاق' : 'سنجاق کردن', 'pin', () => toggleGiftPin(idx, src)]);
  }
  if (currentUser && currentUser.isPremium && !g.sold) {
    /* حالتِ اعمال‌شده را مثلِ openGiftView از دادهٔ سرور (currentUser.giftBadge) می‌سنجیم،
       با تطبیقِ giftId یا png (برای پوششِ نگاشتِ اورجینال→مدل). */
    const _cgb = currentUser.giftBadge;
    const equipped = !!(_cgb && ((g.giftId && _cgb.key === g.giftId) || (g.png && _cgb.png === g.png)));
    rows.push(equipped
      ? ['برداشتن از پروفایل', 'gift', () => { _gvGift = g; unequipGift(); }]
      : ['اعمال روی پروفایل', 'gift', () => { _gvGift = g; equipGift(); }]);
  }
  if (g.code) rows.push(['کپی لینک هدیه', 'check', () => copyTextToClipboard(location.origin + '/gift/' + g.code)]);
  if (!g.sold) rows.push(['فروش · ' + faNum(g.resale || 0), 'coin', () => { _gvGift = g; sellGift(); }]);
  /* دستهٔ جدید: انتقالِ هدیه به کاربر دیگر — فقط برای گیفتِ فروخته‌نشدهٔ مالک. هزینهٔ
     ۱۵ سکه را سرور در تراکنش کسر می‌کند؛ اینجا فقط آی‌دیِ گیرنده را از کاربر می‌گیریم. */
  if (!g.sold) rows.push(['انتقال به کاربر (۱۵ سکه)', 'send', () => openGiftTransfer(g)]);
  /* دستهٔ جدید: «ارتقا — مدلش برای همیشه عوض شود». باتوم‌شیتِ دومِ انتخابِ ارتقا که از منوی
     سه‌نقطه هم در دسترس است؛ فقط برای گیفتِ فروخته‌نشدهٔ مالک. */
  if (!g.sold) rows.push(['ارتقا ⭐', 'star', () => openGiftUpgrade(g)]);
  rows.push(g.hidden
    ? ['نمایش در پروفایل', 'check', () => { _gvGift = g; toggleGiftHidden(); }]
    : ['پنهان کردن', 'x', () => { _gvGift = g; toggleGiftHidden(); }]);
  showActionSheet(rows, g.title || 'هدیه');
}
function initGiftOrbitLongPress(orbit, src) {
  if (!orbit || orbit._lpBound) return;
  orbit._lpBound = true;
  const cancel = () => { if (_lpTimer) { clearTimeout(_lpTimer); _lpTimer = null; } };
  const fire = btn => {
    if (navigator.vibrate) { try { navigator.vibrate(18); } catch (_) {} }
    _lpSwallowNextClick();
    openGiftPinActions(+btn.dataset.gidx, src);
  };
  orbit.addEventListener('touchstart', e => {
    cancel();
    const btn = _orbitBtnOf(orbit, e.target);
    if (!btn) return;
    const t0 = (e.touches && e.touches[0]) || {};
    _lpStart = { x: t0.clientX || 0, y: t0.clientY || 0 };
    _lpTimer = setTimeout(() => { _lpTimer = null; fire(btn); }, 450);
  }, { passive: true });
  orbit.addEventListener('touchmove', e => {
    if (!_lpTimer || !_lpStart) return;
    const t = (e.touches && e.touches[0]) || {};
    if (Math.abs((t.clientX || 0) - _lpStart.x) > 10 || Math.abs((t.clientY || 0) - _lpStart.y) > 10) cancel();
  }, { passive: true });
  orbit.addEventListener('touchend', cancel);
  orbit.addEventListener('touchcancel', cancel);
  orbit.addEventListener('contextmenu', e => {
    const btn = _orbitBtnOf(orbit, e.target);
    if (!btn) return;
    e.preventDefault();
    cancel();
    fire(btn);
  });
  /* Capture phase، پیش از onclickِ خودِ دکمه (openMyGift/openProfileGift). */
  orbit.addEventListener('click', e => {
    if (!_lpFired) return;
    e.preventDefault();
    e.stopPropagation();
    _lpFired = false;
  }, true);
}

/* دستهٔ جدید: انتقالِ هدیه به کاربر دیگر با کسرِ ۱۵ سکه. کاربر خواست: «نگه‌داشتن روی
   گیفت → گزینهٔ انتقال به کاربر → آی‌دی کاربر → ۱۵ سکه». آی‌دی را با modPrompt می‌گیریم
   (قاعدهٔ پروژه: هرگز window.prompt)، POST می‌کنیم، و قفسه را دوباره لود می‌کنیم. */
async function openGiftTransfer(g) {
  if (!g || !g.id || g.sold) return;
  const res = await modPrompt({
    title: 'انتقال هدیه',
    note: 'کسرِ ' + faNum(15) + ' سکه — به کدام کاربر می‌فرستید؟',
    fields: [
      { key: 'username', label: 'نام کاربریِ گیرنده', type: 'text', ph: 'username یا @username' },
      { key: 'msg', label: 'پیام (اختیاری)', type: 'textarea', max: 140, ph: 'براش چی بنویسی…' }
    ],
    confirmText: 'انتقال',
    confirmClass: 'blue'
  });
  if (!res) return;
  const uname = String(res.username || '').trim().replace(/^@/, '');
  if (!uname) { toast('نام کاربری گیرنده لازم است', 'error'); return; }
  const ok = await customConfirm({
    title: 'انتقال هدیه',
    message: escapeHtml(g.title || 'هدیه') + ' به @' + escapeHtml(uname) + ' منتقل شود؟\n' + faNum(15) + ' سکه از حساب شما کم می‌شود.',
    confirmText: 'انتقال', icon: 'gift', confirmClass: 'red'
  });
  if (!ok) return;
  try {
    const r = await fetch('/api/gifts/' + encodeURIComponent(g.id) + '/transfer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ username: uname, message: String(res.msg || '').slice(0, 140) })
    });
    const d = await r.json();
    if (!d || !d.success) return toast((d && d.error) || 'انتقال ناموفق بود', 'error');
    if (currentUser && typeof d.coins === 'number') { currentUser.coins = d.coins; updateUserUI(); }
    toast('✅ هدیه به @' + escapeHtml(uname) + ' منتقل شد', 'success');
    loadMyGifts().catch(() => {});
    if (_viewingProfileOf) loadProfileGifts(_viewingProfileOf).catch(() => {});
  } catch (_e) { toast('خطای شبکه', 'error'); }
}
window.openGiftTransfer = openGiftTransfer;

/* دستهٔ جدید: ارتقای دائمیِ مدلِ گیفت (باتوم‌شیتِ انتخاب مثلِ تصویرِ مرجعِ تلگرام). وقتی کاربر
   روی گیفتِ خودش نگه می‌دارد یا سه‌نقطهٔ گیفتِ خودش را می‌زند، «ارتقا» یک باتوم‌شیتِ تازه
   باز می‌کند که دو کارت دارد — ارتقا شانسی (۴۹۹، وزن‌دار تصادفی) و انتخاب مدلِ مورد نظر
   (۹۹۹، لیستی). سرور مدلِ نسخه را برای همیشه عوض می‌کند؛ اینجا فقط UI و تأیید است. */
async function openGiftUpgrade(g) {
  if (!g || !g.id || g.sold) return;
  const coins = currentUser ? Number(currentUser.coins) || 0 : 0;
  /* آیتم ۵ (دستهٔ بیست‌ویکم): «وقتی هم روی دکمه ارتقا میزنی باتوم شیت گیفت پنهان بشه».
     اگر شیتِ جزئیاتِ گیفت باز است، پیش از باز شدنِ شیتِ ارتقا بسته می‌شود تا دو شیت روی
     هم انباشته نشوند و فقط شیتِ ارتقا دیده شود. */
  try { const _gd = $('gift-view-dialog'); if (_gd && _gd.classList.contains('active')) closeGiftView(); } catch (_e0) {}
  const mode = await _giftUpgradeSheet(g);
  if (!mode) return;
  if (mode === 'random') {
    const ok = await customConfirm({
      title: 'ارتقا شانسی',
      message: 'مدلِ «' + escapeHtml(g.title || 'هدیه') + '» به‌صورتِ تصادفیِ وزن‌دار عوض شود؟\n' + faNum(499) + ' سکه از حساب شما کم می‌شود.',
      confirmText: 'ارتقا', icon: 'gift', confirmClass: 'green'
    });
    if (!ok) return;
    return _doGiftUpgrade(g, { mode: 'random' });
  }
  // pick: ابتدا مدل‌های همان گیفت را بگیر، بعد کاربر یکی را انتخاب کند.
  const folder = g.giftName || g.gift || g.title || '';
  let list = [];
  try {
    const r = await fetch('/nft/models/' + encodeURIComponent(folder), { headers: authToken ? { Authorization: 'Bearer ' + authToken } : {} });
    const d = await r.json();
    if (d && d.success) list = d.models || [];
  } catch (_e) {}
  if (!list.length) { toast('مدلی برای این هدیه موجود نیست', 'error'); return; }
  const pick = await modPrompt({
    title: 'انتخاب مدل',
    note: 'مدلِ دلخواهٔ «' + escapeHtml(g.title || 'هدیه') + '» را انتخاب کن',
    fields: [{ key: 'model', label: 'مدل', type: 'select', options: list.map(m => [String(m.name), String(m.name) + (m.rar ? ' (' + faNum(m.rar) + '٪)' : '')]) }],
    confirmText: 'انتخاب', confirmClass: 'blue'
  });
  if (!pick || !pick.model) return;
  const ok2 = await customConfirm({
    title: 'انتخاب مدل',
    message: 'مدلِ «' + escapeHtml(g.title || 'هدیه') + '» به «' + escapeHtml(pick.model) + '» تغییر کند؟\n' + faNum(999) + ' سکه از حساب شما کم می‌شود.',
    confirmText: 'انتقال', icon: 'gift', confirmClass: 'green'
  });
  if (!ok2) return;
  return _doGiftUpgrade(g, { mode: 'pick', model: pick.model });
}
function _giftUpgradeSheet(g) {
  return new Promise(resolve => {
    const prev = document.getElementById('gupgrade-sheet');
    if (prev) prev.remove();
    const div = document.createElement('div');
    div.id = 'gupgrade-sheet';
    div.className = 'dialog-overlay center active';
    div.innerHTML =
      '<div class="dialog-sheet gupgrade-sheet">' +
        '<div class="gupgrade-title">ارتقای «' + escapeHtml(g.title || 'هدیه') + '»</div>' +
        '<div class="gupgrade-sub">مدلِ این هدیه برای همیشه عوض می‌شود — دائمِ آن نسخه</div>' +
        '<div class="gupgrade-cards">' +
          '<button type="button" class="gupgrade-card gr" id="gu-random">' +
            '<div class="gupgrade-ic">🎲</div>' +
            '<div class="gupgrade-t">ارتقا شانسی</div>' +
            '<div class="gupgrade-d">یک مدل تصادفیِ وزن‌دار از همین گیفت می‌گیری</div>' +
            '<div class="gupgrade-p">' + faNum(499) + ' <img src="/cdn/coin.png" class="coin-ic-sm" onerror="this.outerHTML=\'🪙\'"></div>' +
          '</button>' +
          '<button type="button" class="gupgrade-card gp" id="gu-pick">' +
            '<div class="gupgrade-ic">🎯</div>' +
            '<div class="gupgrade-t">انتخاب مدلِ مورد نظر</div>' +
            '<div class="gupgrade-d">مدلی را خودت از فهرستِ مدل‌های این گیفت انتخاب می‌کنی</div>' +
            '<div class="gupgrade-p">' + faNum(999) + ' <img src="/cdn/coin.png" class="coin-ic-sm" onerror="this.outerHTML=\'🪙\'"></div>' +
          '</button>' +
        '</div>' +
        '<button type="button" class="gupgrade-close" id="gu-close">انصراف</button>' +
      '</div>';
    document.body.appendChild(div);
    const done = v => { div.remove(); resolve(v); };
    div.querySelector('#gu-random').onclick = () => done('random');
    div.querySelector('#gu-pick').onclick = () => done('pick');
    div.querySelector('#gu-close').onclick = () => done(null);
    div.onclick = e => { if (e.target === div) done(null); };
  });
}
async function _doGiftUpgrade(g, body) {
  try {
    const r = await fetch('/api/gifts/' + encodeURIComponent(g.id) + '/upgrade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify(body)
    });
    const d = await r.json();
    if (!d || !d.success) return toast((d && d.error) || 'ارتقا ناموفق بود', 'error');
    if (currentUser && typeof d.coins === 'number') { currentUser.coins = d.coins; updateUserUI(); }
    // بازنویسیِ مدل در نمایِ باز تا بلافاصله دیده شود
    g.model = d.model; if (g.collect && g.collect.mdl) g.collect.mdl.name = d.model;
    toast('✅ مدلِ گیفت به «' + escapeHtml(d.model) + '» ارتقا یافت', 'success');
    if (_gvGift === g) closeGiftView();
    loadMyGifts().catch(() => {});
    if (_viewingProfileOf) loadProfileGifts(_viewingProfileOf).catch(() => {});
  } catch (_e) { toast('خطای شبکه', 'error'); }
}
window.openGiftUpgrade = openGiftUpgrade;

/* The cap is the server's, but the number it hands back is what gets named
   here - premium accounts are told 20, everyone else 3, and neither figure is
   something the client decided on its own. */
async function toggleChatPin(username, pin) {
  try {
    const r = await fetch('/api/pm-pin/' + encodeURIComponent(username), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ pin: !!pin })
    });
    const d = await r.json();
    if (typeof d.limit === 'number' && d.limit > 0) _pinLimit = d.limit;
    if (!d.success) {
      const n = (Number(_pinLimit) || 3).toLocaleString('fa-IR');
      toast(d.error === 'limit'
        ? 'حداکثر ' + n + ' گفتگو را می‌توانید سنجاق کنید'
        : 'سنجاق انجام نشد', 'error');
      return;
    }
    const f = friends.find(x => x.username === username);
    if (f) { f.pinned = !!d.pinned; f.pinnedAt = Number(d.pinnedAt) || 0; }
    toast(d.pinned ? 'گفتگو سنجاق شد' : 'سنجاق برداشته شد', 'success');
    updatePrivateChatsList();
  } catch (_) { toast('خطا در ارتباط با سرور', 'error'); }
}

/* Deleting is not clearing: the messages stay on the server (the partner keeps
   their copy, staff can still read a report) and the row only leaves this
   viewer's list until something newer than the cutoff arrives. */
async function deleteChatConversation(username) {
  const ok = await customConfirm({
    title: 'حذف گفتگو',
    message: 'گفتگو با «' + username + '» از فهرست شما برداشته شود؟ پیام‌ها برای طرف مقابل پاک نمی‌شوند و با رسیدن پیامِ جدید دوباره دیده می‌شود.',
    icon: 'trash',
    iconClass: 'red',
    confirmText: 'حذف',
    confirmClass: 'red'
  });
  if (!ok) return;
  try {
    const r = await fetch('/api/pm-conversation/' + encodeURIComponent(username), {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ' + authToken }
    });
    const d = await r.json();
    if (!d.success) { toast('حذف انجام نشد', 'error'); return; }
    _hiddenChats[username] = Number(d.hiddenUntil) || Date.now();
    const f = friends.find(x => x.username === username);
    /* The server drops the pin too, so a deleted conversation frees its slot. */
    if (f) { f.pinned = false; f.pinnedAt = 0; f.unread = 0; }
    if (typeof pmMessages !== 'undefined' && pmMessages[username]) pmMessages[username] = [];
    if (chatState.inChatroom && chatState.type === 'pm' && chatState.partner === username) renderMessages([], true);
    updatePrivateChatsList();
    updateChatNavBadge();
    toast('گفتگو حذف شد', 'success');
  } catch (_) { toast('خطا در ارتباط با سرور', 'error'); }
}

/* The same clear-history the in-chat menu performs, reachable from the list. */
async function clearChatHistoryFromList(username) {
  const ok = await customConfirm({
    title: 'پاک کردن تاریخچه',
    message: 'همه پیام‌های گفتگو با «' + username + '» پاک شود؟ این عمل قابل بازگشت نیست.',
    icon: 'x',
    iconClass: 'red',
    confirmText: 'پاک کردن',
    confirmClass: 'red'
  });
  if (!ok) return;
  try {
    await fetch('/api/pm-history/' + encodeURIComponent(username) + '/clear', {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ' + authToken }
    });
  } catch (_) {}
  if (typeof pmMessages !== 'undefined' && pmMessages[username]) pmMessages[username] = [];
  const f = friends.find(x => x.username === username);
  if (f) { f.lastMessage = null; f.unread = 0; }
  if (chatState.inChatroom && chatState.type === 'pm' && chatState.partner === username) renderMessages([], true);
  updatePrivateChatsList();
  updateChatNavBadge();
  toast('تاریخچه پاک شد', 'success');
}
window.toggleChatPin = toggleChatPin;
window.deleteChatConversation = deleteChatConversation;
window.clearChatHistoryFromList = clearChatHistoryFromList;

function renderWall(posts, isMe) {
  const list = $('dp-wall-list');
  if (!list) return;
  const addBtn = $('add-blackpost-btn');
  if (addBtn) addBtn.style.display = isMe ? 'flex' : 'none';
  if (!posts || !posts.length) {
    list.innerHTML = '<div style="text-align:center; padding:30px; color:var(--text-dim); font-size:13px;">📭 هنوز پستی نیست</div>';
    return;
  }
  list.innerHTML = posts.map(p => {
    /* آیتم ۳۸: پیش از این هر پرسنلی دکمه‌ی حذف را روی دیوارِ پروفایلِ هر کس می‌دید - یکی از
       همان دسترسی‌های نازر که قرار بود از پروفایل برداشته شود، و بدتر از آن: مسیری که صدا
       می‌زد نه رده را می‌سنجید و نه دفتری می‌نوشت، پس یک پشتیبانِ ساده می‌توانست پستِ یک
       سازنده را پاک کند. حالا فقط صاحبِ پست؛ حذفِ مدیریتی در برگه‌ی پرونده‌ی پنل مدیریت
       است، که مسیرِ /api/mod/blackpost را می‌زند: سنجشِ رده، اطلاع به کاربر و ثبتِ اقدام. */
    const canDelete = isMe;
    const deleteBtn = canDelete
      ? `<button class="wp-delete-btn" onclick="event.stopPropagation();deleteBlackPost('${p.id}')" title="حذف">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
            <path d="M9 3h6l1 1h4v2H4V4h4zm-2 4h10l-1 13H8zm2 2v9h1V9zm3 0v9h1V9z"/>
          </svg>
        </button>`
      : '';
    return `<div class="wall-post" data-post-id="${p.id}">
      ${deleteBtn}
      <div class="wp-header">
        <div class="wp-icon">📝</div>
        <div class="wp-title-wrap">
          <div class="wp-title">${escapeHtml(p.title || '')}</div>
          <div class="wp-time-badge">🕐 ${timeAgo(p.created_at)}</div>
        </div>
      </div>
      <div class="wp-body">
        <div class="wp-text">${linkifyText(escapeHtml(p.content || ''))}</div>
      </div>
      <div class="wp-footer">
        <button class="wp-like${p.liked ? ' liked' : ''}" data-post-id="${p.id}" onclick="toggleBlackPostLike('${p.id}')">
          <svg class="wp-heart" viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
            <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
          </svg>
          <span class="wp-like-n">${Number(p.likes || 0) > 0 ? Number(p.likes).toLocaleString('fa-IR') : ''}</span>
        </button>
      </div>
    </div>`;
  }).join('');
}
/* آیتم ۱۰: لایک/آنلایکِ بلکپست. وضعیت و شمار از سرور برمیگردد، نه از حدسِ محلی؛ اگر
   درخواست شکست بخورد دکمه سرِ همان جای اولش مینشیند. یک نشانه‌ی مشغول هم دارد تا
   چند ضربه‌ی پشتِ سرِ هم دو بار کلید را وارونه نکند. */
window.toggleBlackPostLike = async postId => {
  const btn = document.querySelector('.wp-like[data-post-id="' + postId + '"]');
  if (!btn || btn.dataset.busy === '1') return;
  btn.dataset.busy = '1';
  const wasLiked = btn.classList.contains('liked');
  btn.classList.toggle('liked', !wasLiked);
  if (!wasLiked) { btn.classList.remove('pop'); void btn.offsetWidth; btn.classList.add('pop'); }
  try {
    const r = await fetch('/api/blackpost/like', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ postId })
    });
    const d = await r.json();
    if (!d.success) throw new Error(d.error || 'like failed');
    btn.classList.toggle('liked', !!d.liked);
    const n = btn.querySelector('.wp-like-n');
    if (n) n.innerText = Number(d.likes) > 0 ? Number(d.likes).toLocaleString('fa-IR') : '';
  } catch (_eLk3) {
    btn.classList.toggle('liked', wasLiked);
  } finally {
    delete btn.dataset.busy;
  }
};
window.deleteBlackPost = async postId => {
  const ok = await customConfirm({
    title: 'حذف بلک‌پست',
    message: 'این بلک‌پست برای همیشه حذف می‌شود؟',
    icon: 'trash',
    iconClass: 'red',
    confirmText: 'حذف',
    confirmClass: 'red'
  });
  if (!ok) return;
  try {
    const r = await fetch('/api/blackpost/delete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify({
        postId
      })
    });
    const d = await r.json();
    if (d.success) {
      var _document$querySelect5;
      (_document$querySelect5 = document.querySelector(`.wall-post[data-post-id="${postId}"]`)) === null || _document$querySelect5 === void 0 || _document$querySelect5.remove();
      toast('پست حذف شد', 'success');
    } else {
      toast(d.error || 'خطا', 'error');
    }
  } catch (_unused32) {
    toast('خطا در ارتباط', 'error');
  }
};
let _profileFriendsRequest = 0;
async function loadProfileFriends(username, loading = true) {
  const grid = $('dp-friends-grid');
  if (!grid || !username) return;
  const request = ++_profileFriendsRequest;
  if (loading) grid.textContent = 'در حال بارگذاری…';
  try {
    const r = await fetch('/api/friends?username=' + encodeURIComponent(username), {
      headers: { Authorization: 'Bearer ' + authToken }
    });
    const d = await r.json();
    if (!r.ok || !d.success) throw new Error('Friends unavailable');
    if (request === _profileFriendsRequest && _viewingProfileOf === username) {
      renderFriendsInProfile(d.list);
      const count = $('dp-friends-count');
      if (count && username === currentUser?.username) count.textContent = friendCount().toLocaleString('fa-IR');
    }
  } catch (_) {
    if (request === _profileFriendsRequest && _viewingProfileOf === username && loading) {
      grid.innerHTML = '<button type="button" class="friend-remove-btn" onclick="loadProfileFriends(_viewingProfileOf)">خطا در بارگذاری؛ دوباره تلاش کن</button>';
    }
  }
}

function renderFriendsInProfile(list) {
  const div = $('dp-friends-grid');
  if (!div) return;
  if (!list || !list.length) {
    div.innerHTML = '<div style="text-align:center; padding:40px; color:var(--text-dim); font-size:13px;">هنوز دوستی ندارد</div>';
    return;
  }
  div.innerHTML = list.map(f => {
    const since = f.friendSince ? friendDuration(f.friendSince) : '';
    const avatarHtml = f.avatar && f.avatar !== '/cdn/default-avatar.png'
      ? `<img src="${escapeAttr(f.avatar)}" alt="" loading="lazy">`
      : `<span>${escapeHtml(getInitial(f.username))}</span>`;
    const onlineDot = f.online ? '<div class="friend-online-dot"></div>' : '';
    const clockSvg = '<svg class="fl-clock" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 1 0 0 20A10 10 0 0 0 12 2zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16zm.5-13H11v6l5.2 3.1.8-1.3-4.5-2.7z"/></svg>';
    const metaText = since
      ? `${clockSvg} از ${since} پیش`
      : `🏅 ${leagueNameFromLevel(f.level || 1)}`;
    return `
      <div class="friend-list-row friend-managed-row" data-friend="${escapeAttr(f.username)}">
        <button type="button" class="friend-open-btn" onclick="showUserProfile(this.parentNode.dataset.friend)">
        <div class="friend-list-avatar friend-list-avatar-lg">
          ${avatarHtml}${onlineDot}
        </div>
        <div class="friend-list-info">
          <div class="friend-list-name">${badgeSvg(f.badge)} ${escapeHtml(f.username)}</div>
          <div class="friend-list-meta">${metaText}</div>
        </div>
        </button>
      </div>`;
  }).join('');
}
const PROFILE_TABS = ['gifts', 'games', 'friends', 'info'];
function switchProfileTab(tab) {
  if (PROFILE_TABS.indexOf(tab) === -1) tab = 'gifts';
  document.querySelectorAll('.profile-subtab').forEach(t => t.classList.remove('active'));
  const btn = document.querySelector(`[data-prof-tab="${tab}"]`);
  if (btn) btn.classList.add('active');
  PROFILE_TABS.forEach(t => {
    const pane = $('dp-tab-' + t);
    if (pane) pane.style.display = t === tab ? 'block' : 'none';
  });
  /* Panes differ a lot in height. Without this the sheet keeps its old scroll offset and the
     new pane opens somewhere in the middle of itself, or the browser clamps the offset and
     the whole sheet appears to jump. */
  const sheet = $('dp-sheet'), seg = document.querySelector('.pf-seg');
  if (sheet && seg && sheet.scrollTop > seg.offsetTop - 8) {
    sheet.scrollTop = Math.max(0, seg.offsetTop - 8);
  }
  // Lazy-load games when tab is opened
  if (tab === 'games' && window._lastViewedUser) {
    loadGameHistory(window._lastViewedUser.username);
  }
  if (tab === 'friends') loadProfileFriends(_viewingProfileOf);
}
window.switchProfileTab = switchProfileTab;
window.closeProfileDialog = () => {
  _viewingProfileOf = null;
  stopBirthdayConfetti(); // item 23: leaving the profile ends the rain at once
  stopBirthdayGift(); // آیتم ۲ (دستهٔ شانزدهم): با بستنِ پروفایل، لاتیِ گیفتِ تولد هم destroy و overlay حذف شود
  $('profile-dialog').classList.remove('active');
};
/* ---------------------------------------------------------------------------
   Item 23: birthday confetti.

   When the account whose profile is open has a birthday today, coloured paper
   and balloon/cake emoji rain down out of their profile picture for ten seconds
   and then stop. Two details shape the implementation:

   - Nothing here runs a per-frame JavaScript loop. Every piece is one element
     carrying a CSS keyframe animation, which is the only kind of motion an old
     WebView animates off the main thread, so a screenful of falling paper does
     not stall the sheet it is falling over.
   - Pieces leave the DOM when they land and the live count is capped, so
     opening profile after profile on a birthday cannot pile up nodes.
--------------------------------------------------------------------------- */
const BDAY_EMOJI = ['🎈', '🎂', '🎉', '🎊', '🥳', '🎁', '🎈', '🎂', '🎊'];
const BDAY_PAPER = ['#ff4d6d', '#ffd166', '#7c4dff', '#06d6a0', '#4cc9f0', '#ff9f1c'];
const BDAY_MS = 10000;     // how long the rain lasts - ten seconds was the ask
const BDAY_MAX_LIVE = 48;  // ceiling on pieces in the DOM at any one moment
let _bdayBox = null, _bdayTimer = null, _bdayStop = null;

/* True when a YYYY-MM-DD (or ISO datetime) birth date falls on today. Only the
   month and day are compared - a birthday is an anniversary, so the year is
   exactly the part that must be ignored. The string is sliced rather than parsed
   with new Date(): a date-only string parses as UTC midnight and reads as the
   day before anywhere west of Greenwich. */
function isBirthdayToday(bd) {
  const s = String(bd || '').slice(0, 10);
  if (!/^\d\d\d\d-\d\d-\d\d$/.test(s)) return false;
  const n = new Date();
  const two = x => (x < 10 ? '0' : '') + x;
  return s.slice(5) === two(n.getMonth() + 1) + '-' + two(n.getDate());
}

function stopBirthdayConfetti() {
  if (_bdayTimer) { clearInterval(_bdayTimer); _bdayTimer = null; }
  if (_bdayStop) { clearTimeout(_bdayStop); _bdayStop = null; }
  const box = _bdayBox;
  _bdayBox = null;
  /* Sweeping is delayed rather than immediate so the pieces already in the air
     finish their fall: stopping reads as "the rain ended", not "the screen was
     wiped". They remove themselves on the way down. */
  if (box) setTimeout(() => { if (box.parentNode) box.parentNode.removeChild(box); }, 4200);
}

function startBirthdayConfetti(user) {
  stopBirthdayConfetti();
  if (!user || !isBirthdayToday(user.birthDate)) return;
  const anchor = $('dp-avatar-frame') || $('dp-sheet');
  if (!anchor || !anchor.getBoundingClientRect) return;
  const r = anchor.getBoundingClientRect();
  if (!r || !(r.width > 0)) return;

  const box = document.createElement('div');
  box.id = 'bday-confetti';
  box._live = 0;
  document.body.appendChild(box);
  _bdayBox = box;

  /* The rain starts along the bottom edge of the profile picture and spreads
     over its width, which is what makes it read as pouring out of the avatar
     rather than out of the sky. */
  const x0 = Math.max(0, r.left);
  const x1 = Math.min(window.innerWidth || r.right, r.right);
  const span = Math.max(1, x1 - x0);
  const y0 = Math.max(0, r.bottom - 6);

  const drop = () => {
    /* A newer rain may have taken the box over mid-flight; the old interval then
       has nothing left to add to. */
    if (_bdayBox !== box) return;
    if (box._live >= BDAY_MAX_LIVE) return;
    const asEmoji = Math.random() < 0.55;
    const el = document.createElement(asEmoji ? 'span' : 'i');
    el.className = asEmoji ? 'bday-piece bday-emoji' : 'bday-piece bday-paper';
    if (asEmoji) el.textContent = BDAY_EMOJI[(Math.random() * BDAY_EMOJI.length) | 0];
    else el.style.background = BDAY_PAPER[(Math.random() * BDAY_PAPER.length) | 0];
    el.style.left = (x0 + Math.random() * span).toFixed(1) + 'px';
    el.style.top = y0.toFixed(1) + 'px';
    /* Six keyframe variants carry the drift and the spin, so no piece needs a
       custom property or an inline transform of its own. */
    el.style.animationName = 'bday-fall-' + (1 + ((Math.random() * 6) | 0));
    el.style.animationDuration = (2.1 + Math.random() * 1.7).toFixed(2) + 's';
    box._live++;
    let gone = false;
    const end = () => {
      if (gone) return;
      gone = true;
      box._live--;
      if (el.parentNode) el.parentNode.removeChild(el);
    };
    el.addEventListener('animationend', end);
    el.addEventListener('webkitAnimationEnd', end);
    /* Belt and braces for a WebView that fires neither event: the piece is
       dropped from the count and the DOM regardless. */
    setTimeout(end, 6500);
    box.appendChild(el);
  };

  drop(); drop();
  _bdayTimer = setInterval(drop, 130);
  _bdayStop = setTimeout(stopBirthdayConfetti, BDAY_MS);
}
window.startBirthdayConfetti = startBirthdayConfetti;
window.stopBirthdayConfetti = stopBirthdayConfetti;
window.isBirthdayToday = isBirthdayToday;

/* آیتم ۵ (دستهٔ پانزدهم) + آیتم ۲ (دستهٔ شانزدهم): «وقتی کسی روز تولدش بود گیفت ... از کوچیک به بزرگ
   زوم شود ... متن تولدت مبارک هم زوم بشه ... اون تیکه هایی اموجی که از پروفایل میریزه هم بمونه»، و
   «https://dl.black-board.ir/gifts/originals/5170144170496491616/Original.tgs ادرس گیفته اینه» — یعنی
   مدال باید همین گیفتِ واقعی (اورجینالِ 5170144170496491616، مدلِ Original) را متحرک نشان دهد نه اموجیِ
   جای‌گزین. کانفتیِ موجود دست‌نخورده می‌ماند. لاتی را از پروکسیِ هم‌ریشهٔ /nft/anim می‌گیریم نه مستقیم از
   dl، چون fetchِ .tgs از زیردامنهٔ dl در WebView CORS-blocked است (همان دلیلِ وجودِ آن پروکسی)؛ سرور
   خودش .tgs را می‌گیرد و JSONِ بازشده می‌دهد. لایهٔ fallback: اول PNGِ همان گیفت، اگر آن هم نبود اموجیِ 🎁.
   رندرِ اختصاصی و بی‌سقف است (نه playGiftAnim) تا سقفِ _LOTTIE_MAX که برای گیفت‌های دورِ اوربیت است این
   انیمیشنِ یک‌بارهٔ تولد را گرسنه نگذارد. */
const BDAY_GIFT_ANIM = '/nft/anim/5170144170496491616/Original.json';
const BDAY_GIFT_PNG = 'https://dl.black-board.ir/gifts/originals/5170144170496491616/Original.png';
let _bdayGiftTimer = null;
let _bdayGiftAnim = null;
function stopBirthdayGift() {
  if (_bdayGiftTimer) { clearTimeout(_bdayGiftTimer); _bdayGiftTimer = null; }
  if (_bdayGiftAnim) { try { _bdayGiftAnim.destroy(); } catch (_e) {} _bdayGiftAnim = null; }
  const el = document.getElementById('bday-gift');
  if (el && el.parentNode) el.parentNode.removeChild(el);
}
function startBirthdayGift(user) {
  stopBirthdayGift();
  if (!user || !isBirthdayToday(user.birthDate)) return;
  const box = document.createElement('div');
  box.id = 'bday-gift';
  // زوم روی خودِ عناصر (badge/text) با keyframe انجام می‌شود؛ اینجا فقط ظرفِ تمام‌صفحه‌ی بی‌کلیک است.
  // لایه‌ها: اموجی (زیرین، همیشه) < PNG (اگر لود شد) < لاتیِ متحرک (اگر گرفتیم)؛ بالایی روی پایینی می‌نشیند.
  box.innerHTML = '<div class="bgift-badge"><span class="bgift-emoji">🎁</span>'
    + '<img class="bgift-png" alt=""></div><div class="bgift-text">تولدت مبارک</div>';
  document.body.appendChild(box);
  const badge = box.querySelector('.bgift-badge');
  const emoji = box.querySelector('.bgift-emoji');
  const png = box.querySelector('.bgift-png');
  /* PNG را بدونِ src و مخفی شروع می‌کنیم و فقط با onload نشانش می‌دهیم تا روی WebViewِ قدیمی آیکونِ
     تصویرِ شکسته فلش نزند؛ اگر فایل نبود onerror مخفی نگهش می‌دارد و اموجی می‌ماند. */
  if (png) {
    png.style.display = 'none';
    png.onload = () => { png.style.display = ''; if (emoji) emoji.style.display = 'none'; };
    png.onerror = () => { png.style.display = 'none'; };
    png.src = BDAY_GIFT_PNG;
  }
  /* لاتیِ متحرکِ گیفتِ واقعی، بی‌سقف. اگر رسید، هم اموجی هم PNG پنهان می‌شوند تا فقط گیفتِ متحرک دیده شود. */
  (async () => {
    try {
      const lot = await loadLottie();
      const data = await fetchLottieJson(BDAY_GIFT_ANIM);
      if (!lot || !data) return;
      if (document.getElementById('bday-gift') !== box || !badge || !badge.isConnected) return;
      const holder = document.createElement('div');
      holder.className = 'bgift-anim';
      badge.appendChild(holder);
      _bdayGiftAnim = lot.loadAnimation({ container: holder, renderer: 'svg', loop: true,
        autoplay: true, animationData: data, rendererSettings: { progressiveLoad: true } });
      if (_bdayGiftAnim.setSubframe) _bdayGiftAnim.setSubframe(false);
      if (emoji) emoji.style.display = 'none';
      if (png) png.style.display = 'none';
    } catch (_e) {}
  })();
  /* کمی کوتاه‌تر از BDAY_MS تا زوم پیش از پایانِ کانفتی محو شود؛ سپس stopBirthdayGift هم لاتی را destroy
     می‌کند هم overlay را حذف. گاردِ id===box: اگر تا آن لحظه پروفایلِ دیگری بازِ تازه‌ای ساخته باشد،
     این تایمرِ کهنه به overlayِ نو دست نمی‌زند. */
  _bdayGiftTimer = setTimeout(() => {
    if (box.parentNode) box.classList.add('hide');
    setTimeout(() => { if (document.getElementById('bday-gift') === box) stopBirthdayGift(); }, 600);
  }, 4200);
}
window.startBirthdayGift = startBirthdayGift;
window.stopBirthdayGift = stopBirthdayGift;

// Load and render game history
async function loadGameHistory(username) {
  const list = $('dp-games-list');
  if (!list) return;
  list.innerHTML = '<div style="text-align:center; color:var(--text-dim); padding:30px;">در حال بارگذاری...</div>';
  try {
    const r = await fetch(`/api/user/${encodeURIComponent(username)}/games`);
    const d = await r.json();
    if (!d.success || !d.games || !d.games.length) {
      list.innerHTML = '<div style="text-align:center; color:var(--text-dim); padding:30px;">هیچ بازی ثبت نشده</div>';
      return;
    }
    list.innerHTML = d.games.slice(0, 30).map(g => {
      const when = timeAgo(g.played_at);
      const modeLabel = {
        scoring: 'امتیازی',
        elimination: 'حذفی',
        competitive: 'رقابتی',
        friendly: 'دوستانه',
        chess: 'شطرنج',
        pool: 'بیلیارد',
        ludo: 'منچ',
        billiards: 'بیلیارد'
      }[g.mode] || g.mode;
      const lgAfter = leagueNameFromLevel(g.level_after || 1);
      const wonIcon = g.won ? '🏆' : '';
      return `<div class="dp-game-row-mini" onclick="showGamePlayersDialog('${g.id}')">
        <div class="dpgm-mode">${modeLabel}</div>
        <div class="dpgm-league">${lgAfter}</div>
        <div class="dpgm-score"><span>${g.score || 0}</span><svg viewBox="0 0 24 24" width="10" height="10" fill="#fbbf24"><path d="M12 2l3 7h7l-5.5 4.5 2 7L12 16l-6.5 4.5 2-7L2 9h7z"/></svg></div>
        <div class="dpgm-when">${wonIcon} ${when}</div>
      </div>`;
    }).join('');
  } catch (_unused33) {
    list.innerHTML = '<div style="text-align:center; color:#ef4444; padding:30px;">خطا در بارگذاری</div>';
  }
}

// Show dialog with all players from a specific game
window.showGamePlayersDialog = async gameId => {
  try {
    const r = await fetch(`/api/game/${gameId}/players`, {
      headers: {
        Authorization: 'Bearer ' + authToken
      }
    });
    const d = await r.json();
    if (!d.success || !d.players) return toast('اطلاعات بازی موجود نیست', 'error');
    const html = `
      <div class="dialog-overlay center active" id="game-players-popup" onclick="if(event.target===this)this.remove()">
        <div class="dialog-sheet" style="max-width:380px;">
          <button class="dialog-close-btn" onclick="document.getElementById('game-players-popup').remove()">
            <svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-x"/></svg>
          </button>
          <div class="dialog-header">
            <div class="dialog-header-icon">
              <svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-user"/></svg>
            </div>
            <div class="dialog-header-title">بازیکنان این بازی</div>
            <div class="dialog-header-sub">${d.players.length} نفر شرکت داشتند</div>
          </div>
          <div class="game-players-popup-list">
            ${d.players.map((p, i) => {
      const av = p.avatar && p.avatar !== '/cdn/default-avatar.png' ? `<img src="${escapeHtml(p.avatar)}">` : `<span>${getInitial(p.username)}</span>`;
      return `<div class="gpp-row" onclick="document.getElementById('game-players-popup').remove(); showUserProfile('${escapeHtml(p.username)}')">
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
  } catch (_unused34) {
    toast('خطا', 'error');
  }
};
function openFriendReqDialog(username) {
  _frTarget = username;
  $('fr-target').innerText = username;
  $('fr-message').value = '';
  $('friend-req-dialog').classList.add('active');
}
window.openFriendReqDialog = openFriendReqDialog;
window.closeFriendReqDialog = () => $('friend-req-dialog').classList.remove('active');
function sendFriendRequest(isPremium) {
  if (!_frTarget) return;
  if (isPremium && currentUser.coins < 10) {
    toast('سکه کافی نیست', 'error');
    return;
  }
  send('friend-request', {
    toUsername: _frTarget,
    isPremium,
    message: $('fr-message').value.trim()
  });
  closeFriendReqDialog();
  closeProfileDialog();
}
window.sendFriendRequest = sendFriendRequest;
function applyFriendRemoval({ id, username } = {}) {
  if (!username) return;
  /* پیام‌های قبلی حذف نمی‌شوند؛ ردیفِ دارای پیش‌نمایش فقط از «دوست» به «مخاطب پیوی» می‌رود. */
  const match = f => f.username === username || (id && f.id === id);
  for (const f of friends.filter(match)) {
    delete friendStatusCache[f.username];
    delete sentRequests[f.username];
  }
  friends = friends.flatMap(f => !match(f) ? [f] : (f.lastMessage || f.unread || f.pinned)
    ? [{ ...f, isPmContact: true, friendSince: null }] : []);
  delete friendStatusCache[username];
  delete sentRequests[username];
  updatePrivateChatsList();
  updateSettingsHero();
  if (_viewingProfileOf === username) updateProfileDialogActions(username);
  if (_viewingProfileOf === currentUser?.username && $('dp-tab-friends')?.style.display === 'block') {
    const grid = $('dp-friends-grid');
    grid?.querySelectorAll('[data-friend]').forEach(row => { if (row.dataset.friend === username) row.remove(); });
    loadProfileFriends(_viewingProfileOf, false);
  }
}

const _removingFriends = new Set();
window.unfriend = async (u, btn) => {
  if (!u || _removingFriends.has(u)) return;
  _removingFriends.add(u);
  if (btn) btn.disabled = true;
  try {
    const ok = await customConfirm({
      title: 'حذف از دوستان',
      message: `${u} از فهرست دوستان حذف شود؟ گفتگوهای قبلی پاک نمی‌شوند.`,
      icon: 'x',
      iconClass: 'red',
      confirmText: 'حذف از دوستان',
      confirmClass: 'red'
    });
    if (!ok) return;
    const r = await fetch('/api/friends/remove', {
      method: 'POST', headers: { Authorization: 'Bearer ' + authToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: u })
    });
    const d = await r.json();
    if (!r.ok || !d.success) return toast(d.error || 'حذف انجام نشد', 'error');
    applyFriendRemoval(d);
    toast('از فهرست دوستان حذف شد', 'success');
  } catch (_) {
    toast('ارتباط برقرار نشد؛ دوباره تلاش کن', 'error');
  } finally {
    _removingFriends.delete(u);
    if (btn) btn.disabled = false;
  }
};
window.cancelFriendRequest = async (requestId, toUsername) => {
  const ok = await customConfirm({
    title: 'لغو درخواست دوستی',
    message: 'درخواست دوستی شما لغو شود؟',
    icon: 'x',
    iconClass: 'red',
    confirmText: 'لغو',
    confirmClass: 'red'
  });
  if (!ok) return;
  send('friend-cancel', {
    requestId,
    toUsername
  });
  closeProfileDialog();
};
window.acceptFriendFromProfile = rid => {
  send('friend-accept', {
    requestId: rid
  });
  closeProfileDialog();
};
window.rejectFriendFromProfile = rid => {
  send('friend-reject', {
    requestId: rid
  });
  closeProfileDialog();
};
function updateProfileDialogActions(username) {
  // Re-render the dp-actions if profile dialog is open
  if (!$('profile-dialog').classList.contains('active')) return;
  if (window._lastViewedUser) {
    if (username && username !== window._lastViewedUser.username) return;
    renderProfileDialog(window._lastViewedUser, window._lastViewedUserPosts || []);
  }
}
window.updateProfileDialogActions = updateProfileDialogActions;

// Zoom avatar
window.openChatSenderAvatar = button => {
  const { storyUser } = button.dataset;
  if (!window.BBFriendStories?.openProfileStory(storyUser,button)) showUserProfile(storyUser);
};
window.openProfileAvatar = frame => {
  if (!window.BBFriendStories?.openProfileStory(frame.dataset.storyUser,frame)) zoomAvatar();
};
function zoomAvatar() {
  const frame = $('dp-avatar-frame');
  if (frame) window.openAvatarImage?.($('dp-avatar-img')?.getAttribute('src'),frame.dataset.storyUser,frame);
}
window.zoomAvatar = zoomAvatar;
// Global guards while a protected avatar is open: block context menu & drag.
document.addEventListener('contextmenu', e => {
  var _$21;
  if ((_$21 = $('avatar-zoom')) !== null && _$21 !== void 0 && _$21.classList.contains('active')) {
    e.preventDefault();
    return false;
  }
});
document.addEventListener('dragstart', e => {
  var _$22;
  if ((_$22 = $('avatar-zoom')) !== null && _$22 !== void 0 && _$22.classList.contains('active')) {
    e.preventDefault();
    return false;
  }
});

// Dialog backdrop close
['profile-dialog', 'report-dialog', 'ban-dialog', 'blackpost-dialog', 'editprofile-dialog', 'username-dialog', 'friend-req-dialog'].forEach(id => {
  $(id).onclick = e => {
    if (e.target.id === id) $(id).classList.remove('active');
  };
});

// ============ LEADERBOARD ============
const rankViewKeys = { active: ['plays','بازی'], league: ['level','سطح'], season: ['wins','برد'], rich: ['coins','سکه'] };
const rankRows = new Map(), rankRequests = new Map();
let _rankingRevision = 0, _rankingPeriod = 'active', _rankAuth;
function applyRankings(weekly, monthly) {
  if (!Array.isArray(weekly) || !Array.isArray(monthly)) return;
  _rankingRevision++;
  leaderboard = monthly;
  if (currentPage === 'leaderboard') refreshRankings();
}

function switchLbTab(period) {
  if (!Object.prototype.hasOwnProperty.call(rankViewKeys, period)) return;
  _rankingPeriod = period;
  document.querySelectorAll('[data-lb-tab]').forEach(tab => {
    const active = tab.dataset.lbTab === _rankingPeriod;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-pressed', String(active));
  });
  renderRankings();
  refreshRankings();
}
window.switchLbTab = switchLbTab;

function renderRankings() {
  const podium = $('lb-podium'), list = $('lb-list');
  if (!podium || !list) return;
  const users = _rankAuth === authToken ? rankRows.get(_rankingPeriod) : null;
  if (!users) {
    podium.innerHTML = podium._rankingHtml = '';
    list.innerHTML = list._rankingHtml = '<p class="lb-empty">در حال بارگذاری…</p>';
    return;
  }
  const [valueKey,label] = rankViewKeys[_rankingPeriod];
  const avatar = u => u.avatar && u.avatar !== '/cdn/default-avatar.png'
    ? `<img src="${escapeAttr(u.avatar)}" alt="" loading="lazy" decoding="async" onerror="this.hidden=true"><span>${escapeHtml(getInitial(u.username))}</span>`
    : escapeHtml(getInitial(u.username));
  const open = u => `data-user="${escapeAttr(u.username)}" onclick="showUserProfile(this.dataset.user)"`;
  const update = (host, html) => {
    if (host._rankingHtml === html) return;
    const focus = host.contains(document.activeElement) && document.activeElement.dataset.user;
    host.innerHTML = host._rankingHtml = html;
    if (focus) Array.from(host.children).find(b => b.dataset.user === focus)?.focus({ preventScroll: true });
  };
  update(podium, [[1,'silver'],[0,'gold'],[2,'bronze']].filter(([i]) => users[i]).map(([i, medal]) => {
    const u = users[i];
    return `<button type="button" class="lb-spot ${medal}" ${open(u)}>
      <span class="avatar ${haloClass(u.halo)}" data-rank="${i + 1}">${avatar(u)}</span>
        <span class="name">${escapeHtml(u.username)}</span><span class="lb-podium-rank">رتبهٔ ${faNum(i + 1)}</span><span class="score">${faNum(u[valueKey])}</span></button>`;
  }).join(''));
  update(list, users.length ? users.slice(3).map((u,i) => `<button type="button" class="lb-row" ${open(u)}>
      <span class="rank">${faNum(i + 4)}</span><span class="avatar-sm ${haloClass(u.halo)}">${avatar(u)}</span>
      <span class="lb-name">${badgeSvg(u.badge)} ${escapeHtml(u.username)}</span>
      <span class="lb-stat"><span class="pts">${faNum(u[valueKey])} ${_rankingPeriod === 'rich' ? '<img src="/cdn/coin.png" class="lb-coin-ic" alt="">' : '🏆'}</span><span class="sub">${label}</span></span></button>`).join('')
    : '<p class="lb-empty">هنوز بازی ثبت نشده است</p>');
}

function refreshRankings() {
  if (!authToken || currentPage !== 'leaderboard') return;
  if (_rankAuth !== authToken) { _rankAuth = authToken; rankRows.clear(); rankRequests.clear(); }
  const revision = _rankingRevision, period = _rankingPeriod, token = authToken;
  if (rankRequests.has(period)) return;
  const task = fetch('/api/leaderboard?view=' + period, { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' })
    .then(r => r.json()).then(d => {
      if (!d.success || !Array.isArray(d.rows)) throw new Error('Rankings unavailable');
      if (token !== authToken || revision !== _rankingRevision) return;
      rankRows.set(period, d.rows);
      if (period === _rankingPeriod && currentPage === 'leaderboard') renderRankings();
    }).catch(() => {
      if (rankRows.has(period) || period !== _rankingPeriod || token !== authToken || currentPage !== 'leaderboard') return;
      const row = $('lb-list');
      if (row) row.innerHTML = '<button type="button" class="lb-retry" onclick="refreshRankings()">جدول در دسترس نیست؛ دوباره تلاش کن</button>';
    }).finally(() => {
      if (rankRequests.get(period) !== task) return;
      rankRequests.delete(period);
      if (token === authToken && revision !== _rankingRevision && period === _rankingPeriod) refreshRankings();
    });
  rankRequests.set(period, task);
}

// حتی اگر بازی تازه‌ای تمام نشود یا اتصال زنده قطع باشد، نتایجِ خارج از بازه از جدول بروند.
setInterval(() => { if (!document.hidden) refreshRankings(); }, 30_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshRankings(); });

// ============ GIFTS (item 11) ============
// A gift is bought and handed over in one step, so there is no second inventory to explain.
// Every copy carries a serial and its own link, which is what makes the shelf on a profile
// feel like a collection instead of a list of icons.
let _giftCatalog = [], _giftResaleRate = 0.7;
let _giftCats = [];            // دسته‌بندی‌های کاتالوگ، از سرور
let _giftCatFilter = '';       // دسته‌ی انتخاب‌شده در فروشگاه؛ خالی یعنی همه
let _giftShopMode = 'shop';    // 'shop' = فروشگاه رسمی، 'market' = بازار کاربران
let _nftMarket = [];           // آگهی‌های باز بازار
let _gsPick = null;            // gift id selected in the send dialog
let _profileGifts = [];        // gifts of the profile currently open, for the tap handler
let _gvGift = null;            // gift shown in the detail dialog
/* آیتم ۳ (دستهٔ سیزدهم): «تمام گیفت هارو به فروشگاه اضافه کن جستجو هم بزار اسم گیفتی رو سرچ
   کردم بیاره که بتونم به کاربری هدیه بدمش». حالتِ جستجو برای دیالوگِ ارسالِ هدیه و فروشگاه. */
let _gsSearch = '', _giftShopSearch = '';
/* نرمال‌سازیِ فارسی برای جستجوی نام: ی/ک عربی→فارسی، حذفِ نیم‌فاصله و نویسه‌های صفرعرض، و
   حروفِ کوچک. تابعِ محلیِ `norm` داخلِ sendGameCustomMsg export نشده، پس اینجا هلپرِ مستقل. */
function giftNorm(s) {
  return String(s == null ? '' : s)
    .replace(/ي/g, 'ی').replace(/ك/g, 'ک')
    .replace(/[​-‏‪-‮]/g, '')
    .trim().toLowerCase();
}
/* آیتم ۳ (دستهٔ چهارم): تایمرِ پاک‌کنندهٔ کلاس closing روی sheet گیفت. ماژول-level است
   چون closeGiftView و openGiftView هر دو باید به آن برسند. */
let _gvClosing = null;
const GIFT_RARITY = {
  common: 'معمولی', rare: 'کمیاب', epic: 'حماسی', legendary: 'افسانه‌ای'
};

/* آیتم ۳: فایل tgs همان JSON لاتی فشرده است. سرور آن را باز می‌کند و به‌صورت JSON می‌دهد، پس
   کلاینت فقط به lottie-web نیاز دارد — و آن هم تنبل بارگذاری می‌شود: تا کاربر وارد بخش گیفت
   نشود هیچ بایتی برای انیمیشن دانلود نمی‌شود. نسخه‌ی light عمداً انتخاب شده (بدون expressions)
   چون روی وب‌ویوی قدیمی سبک‌تر است. */
const LOTTIE_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/lottie-web/5.12.2/lottie_light.min.js';
let _lottiePromise = null;
function loadLottie() {
  if (window.lottie) return Promise.resolve(window.lottie);
  if (_lottiePromise) return _lottiePromise;
  _lottiePromise = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = LOTTIE_SRC;
    s.async = true;
    s.onload = () => res(window.lottie);
    s.onerror = () => { _lottiePromise = null; rej(new Error('lottie')); };
    document.head.appendChild(s);
  });
  return _lottiePromise;
}
// حداکثر هشت انیمیشن در حافظه می‌ماند؛ روی گوشی‌های کم‌رم بیشتر از این گران است.
const _giftAnimData = {};
/* آیتم ۴ (دستهٔ سیزدهم): «از وقتی این نسخه 2.15.0 رو زدی بازی خیلی هنگ میکنه … توی چت روم و
   نمایش پروفایل فکر کنم بخاطر لود شدن گیفت ها هست … سایت خیلی رووان و بهینه اجرا شود در تمامی نقاط».
   ریشه: از ۲.۱۵.۰ که پروکسیِ هم‌ریشهٔ /nft/anim باعث شد لاتی واقعاً پخش شود، تا ۶ نمونهٔ
   renderer:'svg' هم‌زمان روی هر پروفایل ساخته می‌شد؛ svg روی WebViewِ قدیمی بسیار سنگین است
   (rAF مداومِ صدها گرهِ SVG) و باز/بستهٔ پیاپیِ پروفایل‌ها نمونه‌ها را انباشته می‌کرد. سه ترمز:
   (۱) سقفِ هم‌زمانیِ سراسری _LOTTIE_MAX؛ به سقف که رسیدیم دیگر لاتی نمی‌سازیم و png/اموجی می‌ماند.
   (۲) IntersectionObserverِ مشترک: فقط گیفتی که روی صفحه است پخش می‌شود؛ خارج از دید destroy و
       ظرفیت آزاد می‌شود. (۳) سقفِ اوربیت پیش‌تر به ۳ کاهش یافته بود. */
/* آیتم ۷ (دستهٔ نوزدهم): «وقتی دکمهٔ گیفت‌های متحرک فعال بود تمام گیفت‌ها از پوشهٔ مد نظر با
   فرمت TGS نمایش داده شوند». سقفِ هم‌زمانی و سقفِ اوربیت از ۳ به ۶ برگردانده شد تا هر شش گیفتِ
   دورِ پروفایل هم‌زمان متحرک شوند. IntersectionObserver و همین سقفِ ۶ ترمزِ ایمنی می‌مانند
   (گیفتِ خارج از دید destroy می‌شود). چون این قابلیت opt-in و پیش‌فرض-خاموش است (تاگلِ گیفتِ
   متحرک، دستهٔ پانزدهم)، هزینه‌اش را فقط کاربری می‌پذیرد که خودش روشنش کرده. */
/* آیتم ۱ و ۲ (دستهٔ بیست‌ویکم): «بعضی گیفت‌ها/استیکرها به‌جای انیمیشن اموجی می‌آورند».
   ریشهٔ اصلیِ اموجیِ جاافتاده این بود که _LOTTIE_MAX=6 یک سقفِ *ساکت* بود: هر time که تعدادِ
   نمونه‌های زنده به ۶ می‌رسید playGiftAnim همان اولِ تابع return می‌کرد — بدونِ صف، بدونِ تلاشِ
   مجدد، و نتیجه‌اش یک png/اموجیِ ابدی بود که هرگز دوباره برای انیمیشن نامزد نمی‌شد. استیکرها و
   گیفت‌ها یک سقف و یک کشِ ۸تایی را سهیم بودند پس با هم قحطی می‌گرفتند. سه اصلاح:
   (۱) کشِ دادهٔ انیمیشن بزرگ‌تر و مجزا برای استیکر شد تا با گیفت‌ها رقابت نکنند.
   (۲) به‌جای «به سقف رسیدیم → رها کن»، نامزدها در یک صفِ کوچک می‌نشینند و با آزادشدنِ اسلات
       دوباره امتحان می‌شوند — دیگر هیچ گیفت/استیکری برای همیشه اموجی نمی‌ماند.
   (۳) سقفِ هم‌زمانی برای گیفت‌ها و استیکرها جدا شد تا یک اوربیتِ شش‌تایی، استیکرهای چت را
       گرسنه نگذارد. */
const _LOTTIE_MAX = 6;      // گیفت‌ها (اوربیت/شیت)
const _LOTTIE_STK_MAX = 4;  // استیکرهای TGS (حباب/پیکر) — جدا تا از گیفت‌ها قحطی نگیرند
let _lottieLive = 0;        // گیفت‌های زنده
let _lottieStkLive = 0;     // استیکرهای زنده
const _animBoxes = new Set();
/* صفِ انتظار: باکس‌هایی که به سقف خوردند اینجا می‌نشینند؛ هر بار که اسلاتی آزاد شود از سرِ صف
   دوباره playGiftAnim صدا می‌زنیم. دیگر هیچ نامزدی بی‌صدا رها نمی‌شود. */
const _animQueue = [];
let _animQueueBusy = false;
function _animIsSticker(box) { return !!(box && box.classList && box.classList.contains('sticker-anim')); }
function _animCap(box) { return _animIsSticker(box) ? _LOTTIE_STK_MAX : _LOTTIE_MAX; }
function _animLive(box) { return _animIsSticker(box) ? _lottieStkLive : _lottieLive; }
function _animLiveSet(box, delta) { if (_animIsSticker(box)) _lottieStkLive = Math.max(0, _lottieStkLive + delta); else _lottieLive = Math.max(0, _lottieLive + delta); }
function _animQueuePush(box) {
  if (!box || _animQueue.indexOf(box) >= 0) return;
  box._animQueued = true;
  _animQueue.push(box);
  if (_animQueue.length > 24) _animQueue.shift();  // صف را کوچک نگه می‌داریم؛ قدیمی‌ترین رها می‌شود
}
function _animQueuePump() {
  if (_animQueueBusy) return;
  _animQueueBusy = true;
  try {
    while (_animQueue.length) {
      const box = _animQueue.shift();
      if (!box) continue;
      box._animQueued = false;
      if (!box.isConnected || !box._animUrl || box._anim) continue;
      if (_animLive(box) >= _animCap(box)) { _animQueuePush(box); break; }  // هنوز جا نیست؛ برگردان و بایست
      playGiftAnim(box, box._animUrl, box._animTgs);
      break;  // هر بار یکی را راه می‌اندازیم تا از یک‌جا چند lottie رندر نشود
    }
  } catch (_e) {}
  _animQueueBusy = false;
}
let _giftIO = null;
function _giftObserver() {
  if (_giftIO) return _giftIO;
  if (typeof IntersectionObserver !== 'function') return null;   // WebViewِ خیلی قدیمی؛ آن‌وقت بی‌observer پخش می‌کنیم
  _giftIO = new IntersectionObserver((ents) => {
    for (let i = 0; i < ents.length; i++) {
      const box = ents[i].target;
      if (ents[i].isIntersecting) { if (box._animUrl) playGiftAnim(box, box._animUrl, box._animTgs); }
      else {
        /* آیتم ۱ (دستهٔ بیست‌ویکم): «گیفت بعد از بیرون‌رفتن از دید دیگر برنمی‌گردد». ریشه این بود
           که stopGiftAnim خودش unobserve می‌کند و جعبه برای همیشه از رصد خارج می‌شد؛ با برگشتن به
           دید دیگر playGiftAnim صدا نمی‌خورد و همان png/اموجی ابدی می‌ماند. حالا بعد از توقف دوباره
           observe می‌کنیم تا با برگشتن به دید انیمیشن برگردد. */
        stopGiftAnim(box);
        try { _giftIO.observe(box); } catch (_e) {}
      }
    }
  }, { rootMargin: '40px' });
  return _giftIO;
}
/* به‌جای پخشِ فوری، گیفت را نزدِ observer ثبت می‌کند تا فقط وقتی روی صفحه است لاتی بسازد. اگر
   observer نبود (WebViewِ خیلی قدیمی) مستقیم پخش می‌کند تا رفتار قبلی حفظ شود. */
function observeGiftAnim(box, url, tgsFallback) {
  if (!box || !url) return;
  box._animUrl = url; box._animTgs = tgsFallback || '';
  const io = _giftObserver();
  if (io) { try { io.observe(box); return; } catch (_e) {} }
  playGiftAnim(box, url, tgsFallback);
}
/* pako فقط وقتی لازم می‌شود که فایلِ لاتی خامِ tgs (یعنی gzip) باشد، نه json ازپیش‌بازشده.
   فایل‌های گیفتِ تلگرام tgs=gzip‑JSON‑اند؛ اگر روی dl.black-board.ir فقط .tgs آپلود شده باشد
   مسیرِ .json وجود ندارد و ۴۰۴ می‌دهد — پس همین‌جا در مرورگر بازش می‌کنیم. گزینه‌ی دیگر این
   بود که سرور همه را از پیش باز کند، ولی سرور فقط فایل‌های محلیِ public/nft را می‌بیند نه CDN
   را، پس برای گیفت‌های میزبانی‌شده روی dl کاری از دستش برنمی‌آید. CSP اجازه‌ی cdnjs را می‌دهد. */
const PAKO_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/pako/2.1.0/pako.min.js';
let _pakoPromise = null;
function loadPako() {
  if (window.pako) return Promise.resolve(window.pako);
  if (_pakoPromise) return _pakoPromise;
  _pakoPromise = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = PAKO_SRC; s.async = true;
    s.onload = () => res(window.pako);
    s.onerror = () => { _pakoPromise = null; rej(new Error('pako')); };
    document.head.appendChild(s);
  });
  return _pakoPromise;
}
/* یک URL را می‌گیرد و JSONِ لاتی برمی‌گرداند. اگر دو بایتِ اول 1f 8b باشد یعنی gzip است و با
   pako باز می‌شود؛ وگرنه مستقیم JSON است. پس هم .json (ازپیش‌بازشده) و هم .tgs (خام) کار می‌کند. */
async function fetchLottieJson(url) {
  /* آیتم ۴ (دستهٔ بیست‌ویکم): «هنگ و کندی». اگر dl یا پروکسی کند باشد، fetch می‌توانست بدونِ
     timeout معلق بماند و مصرف‌کنندهٔ آن (گیفت/استیکر) برای همیشه اموجی می‌ماند. AbortController
     ۱۵ ثانیه‌ای آن را آزاد می‌کند تا playGiftAnim بتواند صفش را ادامه دهد. */
  let _ctl = null;
  try { if (typeof AbortController === 'function') _ctl = new AbortController(); } catch (_e) {}
  const _to = _ctl ? setTimeout(() => { try { _ctl.abort(); } catch (_e) {} }, 15000) : null;
  let r;
  try {
    r = await fetch(url, _ctl ? { signal: _ctl.signal } : undefined);
  } finally { if (_to) clearTimeout(_to); }
  if (!r.ok) throw new Error('http ' + r.status);
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    const pako = await loadPako();
    return JSON.parse(pako.inflate(buf, { to: 'string' }));
  }
  return JSON.parse(new TextDecoder('utf-8').decode(buf));
}
/* آیتم ۷ (دستهٔ چهاردهم): «در نمایشِ گیفتِ متحرک فقط همان گیفت دیده شود، گیفتِ تکراری یا PNGِ
   آن پشتش نباشد». آرتِ ثابتِ متناظر با یک انیمیشن را برمی‌گرداند تا وقتی لاتی واقعاً لود شد
   پنهان و هنگامِ توقف بازگردانده شود. سه بافت: (۱) بندانگشتی که png/اموجی فرزندِ خودِ .gt اند؛
   (۲) نمای جزئیات (gv-anim) و (۳) پیش‌نمایشِ ارسال (gs-anim) که png/اموجی هم‌نیای box (فرزندِ
   والد) اند. والدِ هر سه فقط یک گیفت را نگه می‌دارد، پس جست‌وجوی والد آرتِ گیفتِ دیگری را لمس
   نمی‌کند. */
function _giftStaticArt(box) {
  const out = [];
  if (!box) return out;
  const img = box.querySelector && box.querySelector('img'); if (img) out.push(img);
  const em = box.querySelector && box.querySelector('.gt-em'); if (em) out.push(em);
  const p = box.parentNode;
  if (p && p.querySelectorAll) {
    const sib = p.querySelectorAll('.gv-png, .gv2-emoji, .gs-art-png, .gs-art-em');
    for (let i = 0; i < sib.length; i++) out.push(sib[i]);
  }
  return out;
}
function stopGiftAnim(box) {
  if (!box) return;
  // آرتِ ثابتی که هنگامِ لودِ لاتی پنهان شده بود دقیقاً به displayِ قبلی‌اش برمی‌گردد (نه صرفاً
  // خالی) تا مثلاً gv-png که از اول display:none بود دوباره none بماند، نه یک تصویرِ بی‌src.
  if (box._giftArtHidden) {
    for (let i = 0; i < box._giftArtHidden.length; i++) {
      const o = box._giftArtHidden[i];
      try { o[0].style.display = o[1]; } catch (_e) {}
    }
    box._giftArtHidden = null;
  }
  if (box._anim) { try { box._anim.destroy(); } catch (_e) {} box._anim = null; _animLiveSet(box, -1); _animQueuePump(); }
  // فقط holderِ لاتی برداشته می‌شود، نه کلِ box — تا png/اموجیِ زیرش به‌عنوان fallback بماند
  // (هنگام رسیدن به سقفِ هم‌زمانی یا خارج‌شدن از دید، همان png ثابت دیده شود، نه یک جعبهٔ خالی).
  if (box._animHolder) { try { box._animHolder.remove(); } catch (_e) {} box._animHolder = null; }
  if (_giftIO) { try { _giftIO.unobserve(box); } catch (_e) {} }
  /* استیکرهای TGS هم از observerِ اختصاصیِ _stkIO بیرون می‌آیند تا حبابِ حذف‌شده رصدِ اضافی جمع
     نکند. هندلرِ _stkIO در مسیرِ «خارج از دید» خودش بلافاصله دوباره observe می‌کند، پس این unobserve
     فقط روی مسیرِ واقعیِ حذف (stopGiftsIn / renderMessages) اثرِ «رهاکردن» دارد. */
  if (typeof _stkIO !== 'undefined' && _stkIO) { try { _stkIO.unobserve(box); } catch (_e) {} }
  _animBoxes.delete(box);
  box.removeAttribute('data-anim');
}
/* همهٔ لاتی‌های زیرِ یک ریشه را متوقف می‌کند؛ پیش از بازنویسیِ innerHTMLِ اوربیت صدا می‌شود تا
   نمونه‌های جداشده از DOM همچنان rAF نزنند و _lottieLive نشت نکند (لاتیِ detach‌شده خودش نمی‌ایستد). */
function stopGiftsIn(root) {
  if (!root || !root.querySelectorAll) return;
  const bs = root.querySelectorAll('.gt, .gv-anim, .sticker-anim');
  for (let i = 0; i < bs.length; i++) stopGiftAnim(bs[i]);
}
/* url معمولاً anim (json) است؛ tgsFallback اگر داده شود، وقتی json نبود امتحان می‌شود.
   کلید کش همان url است، پس اگر یک‌بار از راهِ tgs هم آمده باشد دفعهٔ بعد دوباره fetch نمی‌شود. */
/* کشِ دادهٔ انیمیشن: گیفت‌ها و استیکرها جدا نگه داشته می‌شوند تا یک قفسهٔ شلوغ، استیکرهای
   چت را بیرون نیندازد. اندازه‌ها بزرگ‌تر از ۸ شد تا هنگامِ ورود به چتِ پُر استیکر/گیفت،
   دادهٔ تازه‌گرفته‌شده بلافاصله حذف نشود و دوباره fetch نشود (همین تکرارِ fetch یکی از
   دلایلِ کندی بود). */
const _stkAnimData = {};
function _animCacheGet(sticker, url) {
  const c = sticker ? _stkAnimData : _giftAnimData;
  return c[url];
}
function _animCacheSet(sticker, url, data) {
  const c = sticker ? _stkAnimData : _giftAnimData;
  const cap = sticker ? 20 : 16;
  const keys = Object.keys(c);
  if (keys.length >= cap) delete c[keys[0]];
  c[url] = data;
}
/* آیتمِ استیکر (دستهٔ بیست‌ودوم): وقتی لاتیِ یک استیکرِ tgs بالاخره نیامد، به‌جای اموجیِ ابدی
   یک <img> با پسوندِ تصویریِ همان نام می‌گذاریم تا حداقل یک تصویرِ ثابت مثلِ استیکرِ webp
   دیده شود. مسیرهایی را به‌ترتیب امتحان می‌کنیم و اگر هیچ‌کدام نبود اموجیِ قبلی می‌ماند —
   یعنی رفتارِ قبلی، فقط با یک fallbackِ بهتر. */
function _stickerStaticFallback(box, tgsUrl) {
  if (!box) return;
  const base = String(tgsUrl || '').replace(/\.tgs(\?.*)?$/i, '');
  if (!base) return;
  const tryExt = ['webp', 'png', 'gif', 'jpg'];
  const img = document.createElement('img');
  img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
  img.style.cssText = 'width:100%;height:100%;object-fit:contain;display:block';
  let i = 0;
  const next = () => { if (i < tryExt.length) { img.src = base + '.' + tryExt[i++]; } };
  img.onerror = () => { if (i < tryExt.length) next(); else { try { img.remove(); } catch (_e) {} } };
  img.onload = () => { try { const em = box.querySelector('.gt-em'); if (em) em.style.display = 'none'; } catch (_e) {} };
  try { box.appendChild(img); } catch (_e) {}
  next();
}
async function playGiftAnim(box, url, tgsFallback) {
  if (!box || !url) return;
  const _sticker = _animIsSticker(box);
  if (box.getAttribute('data-anim') === url && box._anim) return;
  /* به‌جای رهاسازیِ بی‌صدا روی سقف، در صف می‌نشانیم تا با آزادشدنِ اسلات دوباره نامزد شود.
     این همان چیزی است که قبلاً باعث «همیشه اموجی» می‌شد. */
  if (_animLive(box) >= _animCap(box)) { _animQueuePush(box); return; }
  try {
    const lot = await loadLottie();
    let data = _animCacheGet(_sticker, url);
    if (!data) {
      try { data = await fetchLottieJson(url); }
      catch (e) {
        // json نبود (روی CDN فقط .tgs آپلود شده)؛ خودِ فایلِ tgs را باز می‌کنیم.
        if (tgsFallback && tgsFallback !== url) {
          try { data = await fetchLottieJson(tgsFallback); } catch (_e3) { data = null; }
        }
      }
      /* شکستِ fetch (شبکه/۴۰۴/timeout) نباید دائمی باشد — کمی صبر و دوباره در صف، چون
         ممکن است همان لحظه ده‌ها درخواست به پروکسی رفته باشد و یکی رد شده باشد.
         آیتمِ استیکر (دستهٔ بیست‌ودوم): «TGS مثل WEBP کار کند». اگر بعد از چند تلاش هنوز
         نیامد، برای استیکر به‌جای اموجیِ ابدی یک پیش‌نمایشِ ثابت (همان نام با پسوندِ تصویری)
         می‌گذاریم تا مثلِ استیکرِ webp یک تصویر دیده شود نه فقط 😊. */
      if (!data) {
        box._animRetries = (box._animRetries || 0) + 1;
        if (box._animRetries > 3 && _sticker) { _stickerStaticFallback(box, url); return; }
        _animQueuePush(box); setTimeout(_animQueuePump, 1500); return;
      }
      _animCacheSet(_sticker, url, data);
    }
    // ممکن است در این فاصله کاربر دیالوگ را بسته یا گیفت دیگری را انتخاب کرده باشد.
    if (!box.isConnected) return;
    if (_animLive(box) >= _animCap(box)) { _animQueuePush(box); return; }  // سقف در فاصلهٔ await پر شده
    if (box.getAttribute('data-anim') === url && box._anim) return;
    stopGiftAnim(box);
    // لاتی داخلِ یک holderِ مطلق روی png ساخته می‌شود تا خودِ png دست‌نخورده زیرش بماند.
    const holder = document.createElement('span');
    holder.className = 'gt-anim';
    try { const cs = getComputedStyle(box); if (!cs || cs.position === 'static') box.style.position = 'relative'; } catch (_e) { box.style.position = 'relative'; }
    box.appendChild(holder);
    box._animHolder = holder;
    box.setAttribute('data-anim', url);
    box._anim = lot.loadAnimation({
      container: holder, renderer: 'svg', loop: true, autoplay: true, animationData: data,
      rendererSettings: { progressiveLoad: true }
    });
    try { if (box._anim && box._anim.setSubframe) box._anim.setSubframe(false); } catch (_e) {}
    /* آیتم ۷ (دستهٔ چهاردهم): فقط «بعدِ لودِ موفقِ» لاتی آرتِ ثابت (png/اموجی) پنهان می‌شود تا
       «فقط خودِ گیفتِ متحرک» دیده شود و png/اموجی از لای انیمیشنِ شفاف پیدا نباشد. چون این در
       کال‌بکِ DOMLoaded است، اگر انیمیشن نیاید (سقفِ هم‌زمانی، خارجِ دید، یا خطا) هرگز اجرا
       نمی‌شود و همان png/اموجی به‌عنوان fallback می‌ماند. thisAnim را می‌سنجیم تا اگر بین‌راه
       متوقف/جایگزین شد آرتِ نمونهٔ تازه را دستکاری نکنیم. */
    const thisAnim = box._anim;
    try {
      box._anim.addEventListener('DOMLoaded', function () {
        if (box._anim !== thisAnim) return;
        const arts = _giftStaticArt(box);
        box._giftArtHidden = arts.map(function (el) { const prev = el.style.display; el.style.display = 'none'; return [el, prev]; });
      });
    } catch (_e) {}
    _animLiveSet(box, +1);
    _animBoxes.add(box);
    // یک نمونهٔ تازه ساخته شد؛ اگر صفی جمع شده، صبر می‌کنیم تا rAF بعدی تا فریم قفل نشود.
    if (_animQueue.length) setTimeout(_animQueuePump, 0);
  } catch (_e) { /* انیمیشن نیامد؛ png و اموجی زیرش سر جای خود هستند */ }
}

async function loadGiftCatalog() {
  if (!authToken) return;
  try {
    const r = await fetch('/api/gifts/catalog', { headers: { Authorization: 'Bearer ' + authToken } });
    const d = await r.json();
    if (d.success && Array.isArray(d.gifts)) {
      _giftCatalog = d.gifts;
      if (Array.isArray(d.categories)) _giftCats = d.categories;
      if (d.resaleRate) _giftResaleRate = d.resaleRate;
      return true;
    }
  } catch (_e) {}
}

/* پیش‌نمایش یک گیفت به‌صورت png با برگشت به اموجی. سه جا از همین استفاده می‌کنند (فروشگاه،
   دیالوگ انتخاب، قفسه‌ی پروفایل) تا اگر فایلی در public/nft نبود، همه‌جا یک‌شکل رفتار کند. */
function giftThumbHtml(g, cls) {
  /* آیتم ۷ (دستهٔ چهاردهم): «اموجیِ 🎁 پشتِ گیفت‌ها را حذف کن». پیش‌تر اموجی همیشه زیرِ png
     می‌نشست و چون آرتِ گیفت شفافیت دارد، از لای آن پیدا بود و مثلِ یک گیفتِ دومِ پشتی دیده
     می‌شد. حالا png اول می‌آید و اموجی بعدش؛ قانونِ سلکتورِ خواهریِ «.gt > img ~ .gt-em» در
     style.css اموجی را تا وقتی png هست پنهان می‌کند. اگر png نبود، یا لود نشد (onerror آن را
     remove می‌کند)، آن سلکتور دیگر match نمی‌شود و اموجی به‌عنوان fallback برمی‌گردد — پس هیچ
     کادری خالی نمی‌ماند و در حالتِ عادی هیچ 🎁ای پشتِ گیفت دیده نمی‌شود. */
  const em = `<span class="gt-em">${g.emoji || '🎁'}</span>`;
  if (!g.png) return `<span class="${cls || 'gt'}">${em}</span>`;
  return `<span class="${cls || 'gt'}"><img src="${escapeAttr(g.png)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">${em}</span>`;
}
/* دستهٔ نهم: «گیفت‌های دور پروفایل هم متحرک باشند اگر توی تنظیمات انیمیشن فعال بود». تنها
   نشانگرِ انیمیشنِ کاربر همان حالتِ کم‌مصرف (lite) است که وارونه است: روشن‌بودنش یعنی انیمیشن
   خاموش. آیتم ۴ (دستهٔ سیزدهم): برای روان‌ماندن روی WebViewِ قدیمی فقط ۳ گیفتِ اولِ اوربیت
   نامزدِ انیمیشن می‌شوند (بقیه png ثابت) و به‌جای پخشِ فوری، از راهِ observeGiftAnim نزدِ
   IntersectionObserver ثبت می‌شوند تا فقط وقتی روی صفحه‌اند پخش شوند. */
function animateGiftOrbit(orbitEl, gifts) {
  /* آیتم ۳ (دستهٔ پانزدهم): «متحرک بودن گیفت‌ها ... به صورت پیشفرض خاموش باشه ولی اگه کاربر فعال کرد».
     تا این batch اوربیت فقط با حالتِ کم‌مصرف (lite) گِیت می‌شد؛ حالا علاوه بر آن گزینهٔ اختصاصیِ giftanim
     (پیش‌فرض خاموش) هم باید روشن باشد، وگرنه گیفت‌ها png ثابت می‌مانند. */
  if (!orbitEl || (typeof gamePref === 'function' && (gamePref('lite') || !gamePref('giftanim')))) return;
  /* آیتم ۷ (دستهٔ نوزدهم): سقفِ اوربیت از ۳ به ۶ رفت تا هر شش جای دورِ پروفایل متحرک شوند.
     هر دکمه از راهِ data-gidx به گیفتِ واقعی در آرایهٔ کامل نگاشت می‌شود (نه یک آرایهٔ فیلترشدهٔ
     جدا) تا وقتی روی پروفایلِ خودم گیفتِ پنهانِ کم‌رنگ هم در اوربیت هست، ترتیبِ دکمه و گیفت
     به‌هم نریزد. گیفتِ پنهان (dimmed) عمداً متحرک نمی‌شود تا اسلاتِ هم‌زمانی صرفِ گیفت‌های
     دیده‌شونده شود. */
  const btns = orbitEl.querySelectorAll('.pfo');
  for (let i = 0; i < btns.length && i < 6; i++) {
    const gi = parseInt(btns[i].getAttribute('data-gidx'), 10);
    const g = gifts[gi];
    if (!g || g.hidden) continue;
    // مثل openGiftView: اگر مسیرِ .json نبود از خودِ .tgs (که pako بازش می‌کند) استفاده شود،
    // تا گیفت‌های دورِ پروفایل که فقط .tgs روی dl دارند هم متحرک شوند.
    const av = g.anim || g.tgs;
    if (!av) continue;
    const box = btns[i].querySelector('.gt');
    if (box) observeGiftAnim(box, av, g.tgs);
  }
}
function faNum(n) { return Number(n || 0).toLocaleString('fa-IR'); }

/* آیتم ۳ (دستهٔ چهارم): «چیدمان پروفایل رو هم طبق این دوتا عکسی که برات میفرستم بزن
   دقیقا همینجوری همچنین پس زمینه های گیفت ها هم مثل عکس باشه». در تصویر مرجع هر کارت
   پس‌زمینهٔ رنگیِ خودش را دارد با یک نقش‌مایهٔ تکرارشوندهٔ کمرنگ، روبانِ کجِ شماره در
   گوشهٔ راستِ بالا، و برای آگهیِ باز روبانِ سبزِ «برای فروش» به‌همراه قرصِ قیمت پایین.
   یک تابع برای هر دو قفسه (پروفایلِ خودم و پروفایلِ دیگران) تا دو زبانِ متفاوتِ قبلی -
   آن یکی فقط اموجی داشت و این یکی png - بالاخره یکسان شوند. src فقط برای سنجاق لازم
   است: همان آرایه‌ای که کارت از آن آمده باید پس از POST دوباره رندر شود. */
function giftCardHtml(g, idx, src, isOwner) {
  const rar = g.rarity || 'common';
  const sale = !!g.listingId;
  const openFn = src === 'my' ? 'openMyGift' : 'openProfileGift';
  /* نقش‌مایه از خودِ pngِ گیفت؛ تکرار و شفافیتِ کم در CSS می‌آید نه اینجا، چون یک کارت
     ممکن است در حالتِ روز و شب دیده شود. url() را با &quot; می‌بندیم و escapeAttr هر دو
     نقل‌قول را می‌شکند، پس نامِ فایل با ' یا " هر دو امن است. */
  /* آیتم کالکتیبل (دستهٔ ششم): اگر این نسخه پس‌زمینه/نمادِ تلگرامی دارد، نقش‌مایه از نمادِ
     واقعی ساخته می‌شود (نه png گیفت) و گرادیانِ رنگِ واقعی روی کارت می‌نشیند. وگرنه به png و
     رنگِ کمیابی برمی‌گردد. */
  const col = g.collect || null;
  const wmUrl = (col && col.sym && col.sym.url) ? col.sym.url : g.png;
  const wm = wmUrl
    ? `<span class="dp-gift-wm${col && col.sym ? ' sym' : ''}" style="background-image:url(&quot;${escapeAttr(wmUrl)}&quot;)"></span>`
    : '';
  const bgStyle = (col && col.bg)
    ? ` style="background:radial-gradient(circle at 50% 34%,${col.bg.c},${col.bg.e});--gr-a:${col.bg.c};--gr-b:${col.bg.e}"`
    : '';
  const rib = sale
    ? `<span class="dp-gift-rib sale">برای فروش</span>`
    : `<span class="dp-gift-rib">#${faNum(g.serial || 1)}</span>`;
  /* سنجاق فقط برای صاحب و فقط روی فروخته‌نشده - همان gate که /api/gifts/:id/pin دارد.
     یک <span> با stopPropagation است نه <button>، چون دکمهٔ تودرتو در HTML نامعتبر است
     و وبویو اندروید رویش غیرقابل پیش‌بینی رفتار می‌کند. */
  const pin = (isOwner && !g.sold)
    ? `<span class="dp-gift-pin${g.pinned ? ' on' : ''}" role="button" tabindex="0" onclick="event.stopPropagation();toggleGiftPin(${idx},'${src}')" onkeydown="if(event.key==='Enter'){event.stopPropagation();toggleGiftPin(${idx},'${src}')}" title="${g.pinned ? 'برداشتن سنجاق' : 'سنجاق کردن'}">${svgIcon('pin', 13)}</span>`
    : '';
  const price = sale ? `<span class="dp-gift-price">★ ${faNum(g.listPrice)}</span>` : '';
  return `<button type="button" class="dp-gift rar-${rar}${col && col.bg ? ' col' : ''}${g.hidden ? ' hid' : ''}${g.nft ? ' nft' : ''}${sale ? ' sale' : ''}${g.pinned ? ' pinned' : ''}" data-gidx="${idx}" onclick="${openFn}(${idx})" title="${escapeAttr(g.title)}"${bgStyle}>
        ${wm}${rib}${pin}
        <span class="dp-gift-art">${giftThumbHtml(g, 'gt')}</span>
        <span class="dp-gift-name">${escapeHtml(g.title || '')}</span>
        ${price}
      </button>`;
}
window.giftCardHtml = giftCardHtml;

/* سنجاق / برداشتنِ سنجاق. سقف سمت سرور است (GIFT_PIN_MAX) و پاسخِ ناموفق با toast به
   کاربر می‌رسد؛ «حتماً موفق شد» فرض نمی‌شود - همان باگی که آیتم ۱۰ در لایکِ بلکپست
   داشت. وضعیت از سرور برمی‌گردد، پس یک fetch دوباره لازم است نه جابه‌جاییِ محلیِ
   آرایه: ترتیبِ قفسه (pinned DESC) باید برای بینندهٔ دیگر هم همان باشد. */
window.toggleGiftPin = async (idx, src) => {
  const list = src === 'my' ? _myGifts : _profileGifts;
  const g = list && list[idx];
  if (!g || !g.id || !authToken) return;
  try {
    const r = await fetch('/api/gifts/' + encodeURIComponent(g.id) + '/pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ pinned: !g.pinned })
    });
    const d = await r.json();
    if (!d || !d.success) return toast((d && d.error) || 'تغییر ناموفق بود', 'error');
    g.pinned = !!d.pinned;
    toast(g.pinned ? 'هدیه سنجاق شد' : 'سنجاق برداشته شد');
    if (src === 'my') await loadMyGifts();
    else if (_viewingProfileOf) await loadProfileGifts(_viewingProfileOf);
  } catch (_e) { toast('خطای شبکه', 'error'); }
};
/* دو بخش فروشگاه گیفت: فروشگاه رسمی و بازار کاربران. یک تابع می‌سازدش تا در هر دو حالت
   دقیقاً یک‌شکل باشد و جابه‌جایی بین‌شان تکان نخورد. */
function nftModesHtml(mode) {
  return `<div class="nft-modes">
      <button type="button" class="nft-mode ${mode === 'market' ? '' : 'on'}" onclick="setGiftShopMode('shop')">فروشگاه</button>
      <button type="button" class="nft-mode ${mode === 'market' ? 'on' : ''}" onclick="setGiftShopMode('market')">بازار کاربران</button>
    </div>`;
}

/* آیتم ۳: فروشگاه گیفت NFT. کارت‌ها png هستند (سریع و کم‌حجم) و انیمیشن tgs در پیش‌نمایش
   دیالوگ انتخاب پخش می‌شود. بالای شبکه دو بخش هست: فروشگاه رسمی و بازار کاربران — چون خواسته
   «سیستم خرید و فروش گیفت» است و فروش کاربر به کاربر جای خودش را لازم دارد. */
let _giftShopLoad = null, _giftShopReady = false;
function renderGiftShop() {
  const grid = $('shop-grid');
  if (!grid || !isShopTabOpen('gift')) return;
  grid.classList.add('nft-shop-grid');
  if (_giftShopMode === 'market') return renderNftMarket();
  if (!_giftShopReady && !_giftCatalog.length) {
    grid.innerHTML = nftModesHtml('shop') + '<div class="shop-empty">در حال بارگذاری هدیه‌ها…</div>';
    if (!_giftShopLoad) _giftShopLoad = loadGiftCatalog().then(ok => {
      _giftShopLoad = null;
      _giftShopReady = !!ok;
      if (!isShopTabOpen('gift') || _giftShopMode !== 'shop') return;
      if (ok) renderGiftShop();
      else grid.innerHTML = nftModesHtml('shop') + '<button type="button" class="shop-empty" onclick="renderGiftShop()">گیفت‌ها در دسترس نیستند؛ دوباره تلاش کن</button>';
    });
    return;
  }
  /* آیتم ۸ (دستهٔ چهاردهم): «تبِ اورجینال را از فروشگاهِ گیفتِ بازی حذف کن».
     دستهٔ جدید: فیلتر برداشته شد — کاربر خواست همهٔ گیفت‌ها (models + originals) در فروشگاه دیده شوند. */
  const cats = (_giftCats.length ? _giftCats : []);
  const chips = cats.filter(c => _giftCatalog.some(g => g.category === c.key));
  const head = `
    <div class="nft-head">
      ${nftModesHtml('shop')}
      ${chips.length > 1 ? `<div class="nft-chips">
        <button type="button" class="nft-chip ${_giftCatFilter ? '' : 'on'}" onclick="setGiftCat('')">همه</button>
        ${chips.map(c => `<button type="button" class="nft-chip ${_giftCatFilter === c.key ? 'on' : ''}" onclick="setGiftCat('${c.key}')">${escapeHtml(c.title)}</button>`).join('')}
      </div>` : ''}
      <input id="gift-shop-search" type="search" class="gift-search" autocomplete="off" placeholder="جستجوی نام گیفت…" oninput="onGiftShopSearch(this.value)">
    </div>`;
  grid.classList.add('nft-shop-grid');
  grid.innerHTML = head + `<div class="nft-grid" id="nft-grid-box">${giftShopCards()}</div>`;
  const _sb = $('gift-shop-search'); if (_sb) _sb.value = _giftShopSearch;
}
/* آیتم ۳ (دستهٔ سیزدهم): کارت‌های فروشگاه جدا شد تا جستجو فقط همین بخش را بازآرایی کند و
   فوکوسِ ورودیِ سرچ با هر کلید نپرد. */
function giftShopCards() {
  /* دستهٔ جدید: فیلترِ اورجینال برداشته شد — همهٔ گیفت‌ها (models + originals) در فروشگاه دیده می‌شوند. */
  let list = (_giftCatFilter ? _giftCatalog.filter(g => g.category === _giftCatFilter) : _giftCatalog);
  if (_shopGiftRarity !== 'all') list = list.filter(g => g.rarity === _shopGiftRarity);
  const nq = giftNorm(_giftShopSearch);
  if (nq) list = list.filter(g => giftNorm(g.title).indexOf(nq) !== -1);
  const cards = list.map(g => `
    <div class="shop-item gift-item nft-card rar-${escapeAttr(g.rarity)}" data-rarity="${escapeAttr(g.rarity)}">
      <span class="nft-code">کد ${faNum(g.code)}</span>
      <button type="button" class="art gift-art nft-art" data-gift="${escapeAttr(g.id)}" onclick="openGiftSend('',this.dataset.gift)" aria-label="نمایش ${escapeAttr(g.title)}">${giftThumbHtml(g, 'gt')}</button>
      <div class="title">${escapeHtml(g.title)}</div>
      <div class="gift-rar">${GIFT_RARITY[g.rarity] || ''}</div>
      <button class="price-btn" data-gift="${escapeAttr(g.id)}" onclick="openGiftSend('',this.dataset.gift)">${faNum(g.priceCoins || g.price)} <img src="/cdn/coin.png" class="coin-ic-sm" alt="بلک کوین" onerror="this.outerHTML='🪙'"></button>
      ${g.priceRial > 0 ? `<div class="nft-rial">${faNum(g.priceRial)} ریال</div>` : ''}
    </div>`).join('');
  return cards || '<div class="shop-empty">گیفتی پیدا نشد</div>';
}
window.onGiftShopSearch = v => {
  _giftShopSearch = v || '';
  const box = document.getElementById('nft-grid-box');
  if (box) box.innerHTML = giftShopCards();
};
window.setGiftCat = k => { _giftCatFilter = k || ''; renderGiftShop(); };
window.setGiftShopMode = m => {
  _giftShopMode = m === 'market' ? 'market' : 'shop';
  renderGiftShop();
};

// ----- Send dialog -----
// Opened either from the shop (with a gift preselected) or from a profile shelf (with the
// recipient preselected). Whichever half is known is filled in, the other is left to choose.
window.openGiftSend = (username, giftId) => {
  if (!currentUser) return;
  /* آیتم (دستهٔ ششم): «خرید و فروش کار نمی‌کند» بیشتر از این می‌آمد که گیرنده خالی می‌ماند و
     confirmGiftSend با «نام کاربری گیرنده را وارد کنید» متوقف می‌شد. حالا از فروشگاه پیش‌فرضِ
     گیرنده «خودم» است (خریدِ گیفت برای خود، که سرور می‌پذیرد)، و از پروفایلِ کسِ دیگر همان کاربر.
     پس یک خریدِ ساده یک‌ضربه‌ای است و کاربر مجبور نیست نام کاربری‌ای حدس بزند. */
  const to = username || (_viewingProfileOf && _viewingProfileOf !== currentUser.username
    ? _viewingProfileOf : currentUser.username);
  const inp = $('gs-to');
  if (inp) inp.value = to;
  const msg = $('gs-msg');
  if (msg) msg.value = '';
  _gsPick = giftId || null;
  $('gift-send-dialog').classList.add('active');
  renderGiftPicker();
  if (!_giftCatalog.length) loadGiftCatalog().then(renderGiftPicker);
};
window.closeGiftSend = () => {
  $('gift-send-dialog').classList.remove('active');
  stopGiftAnim($('gs-anim'));   // انیمیشن پس‌زمینه پس از بستن دیالوگ نباید بچرخد
};

function renderGiftPicker() {
  const grid = $('gs-grid');
  if (!grid) return;
  if (!_giftCatalog.length) { grid.innerHTML = '<div class="shop-empty">در حال بارگذاری…</div>'; return; }
  /* آیتم ۳ (دستهٔ سیزدهم): ورودیِ جستجوی نام یک‌بار بالای گرید ساخته می‌شود (نه داخلِ gs-grid
     که هر بار بازنویسی می‌شود) تا با هر کلید فوکوس نپرد؛ فقط کاشی‌ها بازآرایی می‌شوند. */
  if (grid.parentNode && !$('gs-search')) {
    const sb = document.createElement('input');
    sb.id = 'gs-search'; sb.type = 'search'; sb.className = 'gift-search';
    sb.placeholder = 'جستجوی نام گیفت…'; sb.setAttribute('autocomplete', 'off');
    sb.value = _gsSearch;
    sb.oninput = function () { _gsSearch = this.value || ''; renderGiftPickerTiles(); };
    grid.parentNode.insertBefore(sb, grid);
  }
  renderGiftPickerTiles();
}
function renderGiftPickerTiles() {
  const grid = $('gs-grid');
  if (!grid) return;
  const nq = giftNorm(_gsSearch);
  const list = nq ? _giftCatalog.filter(g => giftNorm(g.title).indexOf(nq) !== -1) : _giftCatalog;
  grid.innerHTML = list.map(g => `
    <button type="button" class="gs-tile rar-${g.rarity} ${_gsPick === g.id ? 'on' : ''}" onclick="pickGift('${g.id}')">
      ${giftThumbHtml(g, 'gs-emoji')}
      <span class="gs-name">${escapeHtml(g.title)}</span>
      <span class="gs-price">${faNum(g.priceCoins || g.price)}</span>
    </button>`).join('') || '<div class="shop-empty">گیفتی پیدا نشد</div>';
  updateGiftTotal();
}
window.pickGift = id => { _gsPick = id; renderGiftPicker(); };

function updateGiftTotal() {
  const g = _giftCatalog.find(x => x.id === _gsPick);
  const sub = $('gs-sub'), tot = $('gs-total'), btn = $('gs-confirm');
  const prev = $('gs-preview'), rial = $('gs-rial');
  const coins = (currentUser && currentUser.coins) || 0;
  if (!g) {
    if (sub) sub.textContent = 'هدیه را انتخاب کنید';
    if (tot) tot.innerHTML = `موجودی شما: <b>${faNum(coins)}</b> بلک کوین`;
    if (btn) btn.disabled = true;
    if (prev) prev.style.display = 'none';
    if (rial) rial.style.display = 'none';
    stopGiftAnim($('gs-anim'));
    return;
  }
  if (sub) sub.textContent = g.title;
  /* آیتم ۳: png فوراً دیده می‌شود و انیمیشن tgs وقتی رسید روی آن می‌نشیند — یعنی کاربر هیچ‌وقت
     یک کادر خالی نمی‌بیند، حتی روی اینترنت کند. */
  if (prev) {
    prev.style.display = '';
    const em = $('gs-art-em'), png = $('gs-art-png');
    if (em) em.textContent = g.emoji || '🎁';
    if (png) {
      if (g.png) { png.src = g.png; png.style.display = ''; png.onerror = () => { png.style.display = 'none'; }; }
      else png.style.display = 'none';
    }
    const art = $('gs-art');
    if (art) art.setAttribute('data-rar', g.rarity || 'common');
    const nm = $('gs-art-name'), rr = $('gs-art-rar'), cd = $('gs-art-code');
    if (nm) nm.textContent = g.title || '';
    if (rr) { rr.textContent = GIFT_RARITY[g.rarity] || ''; rr.setAttribute('data-rar', g.rarity || 'common'); }
    if (cd) cd.textContent = g.categoryTitle ? g.categoryTitle + ' · کد ' + faNum(g.code) : '';
    if (g.anim) playGiftAnim($('gs-anim'), g.anim, g.tgs); else stopGiftAnim($('gs-anim'));
  }
  const price = g.priceCoins || g.price || 0;
  const short = coins < price;
  if (tot) tot.innerHTML = `قیمت: <b>${faNum(price)}</b> بلک کوین · موجودی شما: <b class="${short ? 'gs-short' : ''}">${faNum(coins)}</b>`;
  if (btn) btn.disabled = false;
  if (rial) {
    if (g.priceRial > 0) { rial.style.display = ''; rial.textContent = 'خرید با پرداخت ریالی · ' + faNum(g.priceRial) + ' ریال'; }
    else rial.style.display = 'none';
  }
}

/* آیتم ۸: پرداخت ریالی. سرور یک «قصد خرید» می‌سازد و نشانی درگاه را برمی‌گرداند؛ برگشت از
   درگاه روی همان قصد انجام می‌شود، پس اگر کاربر وسط کار پنجره را ببندد چیزی نصفه‌کاره
   نمی‌ماند و گیفت هم دوباره ساخته نمی‌شود. */
window.buyGiftWithRial = async () => {
  const g = _giftCatalog.find(x => x.id === _gsPick);
  if (!g) return toast('یک هدیه انتخاب کنید', 'error');
  const to = (($('gs-to') && $('gs-to').value) || '').trim().replace(/^@/, '');
  if (!to) return toast('نام کاربری گیرنده را وارد کنید', 'error');
  const msg = (($('gs-msg') && $('gs-msg').value) || '').trim();
  const ok = await customConfirm({
    title: 'پرداخت ریالی',
    message: `${g.title} برای «${to}» با پرداخت ${faNum(g.priceRial)} ریال از درگاه زرین‌پال خریداری شود؟`,
    confirmText: 'رفتن به درگاه', icon: 'coin', iconClass: 'gold', confirmClass: 'green'
  });
  if (!ok) return;
  const btn = $('gs-rial');
  if (btn) btn.disabled = true;
  try {
    const r = await fetch('/api/nft/pay/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ giftKey: g.id, toUsername: to, message: msg })
    });
    const d = await r.json();
    if (!d.success || !d.url) { if (btn) btn.disabled = false; return toast(d.error || 'اتصال به درگاه ناموفق بود', 'error'); }
    location.href = d.url;
  } catch (_e) { if (btn) btn.disabled = false; toast('خطای شبکه', 'error'); }
};

window.confirmGiftSend = async () => {
  const to = ($('gs-to').value || '').trim().replace(/^@/, '');
  if (!to) return toast('نام کاربری گیرنده را وارد کنید', 'error');
  if (!_gsPick) return toast('یک هدیه انتخاب کنید', 'error');
  const g = _giftCatalog.find(x => x.id === _gsPick);
  const _keepMsg = (($('gs-msg') && $('gs-msg').value) || '').trim();
  const _keepPick = _gsPick;
  closeGiftSend();
  const ok = await customConfirm({
    title: 'ارسال هدیه',
    message: `${g ? g.title : 'هدیه'} برای «${to}» ارسال شود؟ ${g ? faNum(g.priceCoins || g.price) + ' بلک کوین' : ''} از موجودی شما کم می‌شود.`,
    confirmText: 'ارسال',
    icon: 'gift', iconClass: 'gold', confirmClass: 'primary'
  });
  if (!ok) {
    // انصراف: دیالوگ با همان ورودی‌ها برمی‌گردد.
    openGiftSend(to, _keepPick);
    const back = $('gs-msg');
    if (back) back.value = _keepMsg;
    return;
  }
  const btn = $('gs-confirm');
  if (btn) btn.disabled = true;
  try {
    const r = await fetch('/api/gifts/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ toUsername: to, giftId: _keepPick, message: _keepMsg })
    });
    const d = await r.json();
    if (!d.success) { if (btn) btn.disabled = false; return toast(d.error || 'ارسال هدیه ناموفق بود', 'error'); }
    if (currentUser && typeof d.coins === 'number') { currentUser.coins = d.coins; updateUserUI(); }
    toast('🎁 هدیه ارسال شد');
    // If the recipient's profile happens to be the one open, the new gift should appear there.
    if (_viewingProfileOf && _viewingProfileOf.toLowerCase() === to.toLowerCase()) loadProfileGifts(_viewingProfileOf);
    if (d.gift) openGiftView(d.gift, false);
  } catch (_e) {
    if (btn) btn.disabled = false;
    toast('خطای شبکه', 'error');
  }
};

// ----- Gifts shelf on a profile -----
// The shelf is hidden rather than emptied when there is nothing to show, so a brand-new
// account does not display a bare frame. Only the owner sees the send button as a way to
// gift themselves; on someone else's profile it is the natural place to give one.
async function loadProfileGifts(username) {
  const box = $('dp-gifts'), strip = $('dp-gifts-strip'), cnt = $('dp-gifts-count');
  if (!box || !strip || !username || !authToken) return;
  try {
    const r = await fetch('/api/gifts/user/' + encodeURIComponent(username), {
      headers: { Authorization: 'Bearer ' + authToken }
    });
    const d = await r.json();
    // The dialog may have moved on to another profile while this request was in flight.
    if (_viewingProfileOf !== username) return;
    const gifts = (d.success && d.gifts) || [];
    _profileGifts = gifts;
    if (d.resaleRate) _giftResaleRate = d.resaleRate;
    const empty = $('dp-gifts-empty'), badge = $('dp-gifts-badge'), orbit = $('dp-orbit');
    if (badge) {
      badge.style.display = gifts.length ? '' : 'none';
      badge.textContent = gifts.length.toLocaleString('fa-IR');
    }
    if (!gifts.length) {
      box.style.display = 'none';
      strip.innerHTML = '';
      if (orbit) { stopGiftsIn(orbit); orbit.innerHTML = ''; }
      if (empty) empty.style.display = '';
      return;
    }
    if (empty) empty.style.display = 'none';
    box.style.display = '';
    if (cnt) cnt.textContent = faNum(gifts.length) + ' هدیه · ' + faNum(d.total || 0) + ' بلک کوین';
    /* آیتم ۹: قفسه به سبک تلگرام — کارت گرد با هاله‌ی کمیابی، شماره‌ی سریال و نام گیفت.
       پیش‌نمایش png است تا اسکرول قفسه روی گوشی سنگین نشود؛ انیمیشن tgs فقط در دیالوگ
       جزئیات پخش می‌شود، یعنی جایی که کاربر یک گیفت را انتخاب کرده و نگاهش به آن است. */
    const isMine = !!(currentUser && String(currentUser.username).toLowerCase() === String(username).toLowerCase());
    strip.innerHTML = gifts.map((g, idx) => giftCardHtml(g, idx, 'pf', isMine)).join('');
    /* چند گیفت هم دور آواتار می‌چرخند. شش جای ثابت داریم و پنهان‌شده‌ها عمداً نمی‌آیند. */
    if (orbit) {
      stopGiftsIn(orbit);   // آیتم ۴ (دستهٔ سیزدهم): توقفِ لاتی‌های اوربیتِ قبلی پیش از بازنویسی
      /* آیتم (دستهٔ جدید): «برای داشتن گیفت محدودیتی وجود نداشته باشه — هر چند تا گیفت که
         خریده در پروفایلش نمایش داده شود، بعضی‌هایی که پنهان شده هم برای همه نشان داده بشه».
         فیلترِ پنهان برای همه برداشته می‌شود تا هر گیفتِ خریداری‌شده — حتی آنهایی که کاربر
         روزی پنهان کرده — روی مدارِ پروفایل دیده شود. روی پروفایلِ خودم هنوز برچسبِ «مخفی»
         کم‌رنگ است تا صاحبش بداند کدام را پنهان کرده (اما آن هم برای همه دیده می‌شود). */
      const _orbGifts = gifts.slice(0, 6);
      orbit.innerHTML = _orbGifts.map((g, i) => {
        const idx = gifts.indexOf(g);
        return `<button type="button" class="pfo p${i} rar-${g.rarity}${g.pinned ? ' pinned' : ''}${g.hidden ? ' gift-hidden' : ''}" data-gidx="${idx}" onclick="openProfileGift(${idx})" title="${escapeAttr(g.title)}">${giftThumbHtml(g, 'gt')}</button>`;
      }).join('');
      animateGiftOrbit(orbit, _orbGifts);
      if (isMine) initGiftOrbitLongPress(orbit, 'pf');   // آیتم ۵ (دستهٔ سیزدهم): سنجاق فقط روی پروفایلِ خودِ کاربر (سرور هم مالکیت را می‌سنجد)
      if (isMine && strip) initGiftOrbitLongPress(strip, 'pf');   // دستهٔ بیست‌ودوم: باتوم‌شیت روی گیفت‌های داخل قفسهٔ پروفایلِ خودم هم
    }
  } catch (_e) {}
}
window.openProfileGift = idx => {
  const g = _profileGifts[idx];
  if (!g) return;
  openGiftView(g, !!(currentUser && g.owner && g.owner.toLowerCase() === String(currentUser.username).toLowerCase()));
};

// ----- Gift detail -----
// Same dialog for a gift tapped on a profile and for one opened from a shared link; the
// difference is only which actions the viewer gets.
window.openGiftView = (g, isOwner) => {
  if (!g) return;
  /* بازخوردِ کاربر (۲۰۲۶-۰۹-۲۴): «هنوز طرحِ قبلی است؛ profile-gift.html دقیقاً همینو». پس
     نمای گیفت کاملاً از روی profile-gift.html بازساخته شد: باتوم‌شیتِ تمام‌عرض با گرادیانِ
     بک‌دراپ (مرکز→لبه→پترن)، لایهٔ پترنِ کاشیِ ۶۴px، قهرمانِ ۲۰۰px با انیمیشنِ TGS، نام،
     زیرنویس، چیپ‌های ویژگی و دکمه‌ها. تابع خودش innerHTML را می‌سازد تا به markupِ نامعلومِ
     public/index.html وابسته نباشد و همان idهای gv-anim/gv-png/gv-emoji را نگه می‌دارد
     تا playGiftAnim/stopGiftAnim/closeGiftView دست‌نخورده کار کنند. */
  _gvGift = g;
  const rar = g.rarity || 'common';
  if (_gvClosing) { clearTimeout(_gvClosing); _gvClosing = null; }
  const dlg = $('gift-view-dialog');
  if (!dlg) return;
  dlg.classList.remove('closing');
  dlg.setAttribute('data-rar', rar);
  const col = g.collect || null;
  // گرادیانِ بک‌دراپ دقیقاً مثل تلگرام: مرکز→لبه→پترن. اگر کالکتیبل نبود، ته‌رنگِ کمیابی.
  const bg = (col && col.bg)
    ? 'linear-gradient(175deg,' + col.bg.c + ' 0%,' + col.bg.e + ' 55%,' + (col.bg.p || col.bg.e) + ' 100%)'
    : 'linear-gradient(175deg,var(--gr-soft),rgba(10,6,24,0.96))';
  const patUrl = (col && col.sym && col.sym.url) ? col.sym.url : (g.png || '');
  const rarFa = GIFT_RARITY[rar] || '';
  const toFaPct = v => faNum(v) + '٪';
  const hasArt = !!(g.png || g.anim || g.tgs);
  // آیکون‌های چیپ عیناً از profile-gift.html (بدونِ وابستگی به svgIcon).
  const IC = {
    user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M20 6L9 17l-5-5"/></svg>',
    star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 3l1.9 3.9 4.1.6-3 2.9.7 4.1-3.7-1.9-3.7 1.9.7-4.1-3-2.9 4.1-.6z"/></svg>',
    tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="3"/><path d="M8 7h8M8 11h3M8 15h3"/></svg>'
  };
  const chips = [];
  const chip = (icon, val, gold) => { if (val || val === 0) chips.push('<div class="gv2-attr">' + icon + '<span' + (gold ? ' class="gv2-gold"' : '') + '>' + val + '</span></div>'); };
  if (g.owner) chip(IC.user, '@' + escapeHtml(g.owner));
  /* آیتم N1 (دستهٔ هفدهم): «تگ کسی که گیفت هدیه داده رو تو مشخصات گیفت در کنار بقیه تگ ها نشون بده» — چیپِ اهداکننده کنارِ بقیه، فقط وقتی با مالک فرق دارد (خریدِ برای خود تکراری نشود). */
  if (g.from && g.from !== g.owner) chip(IC.user, 'از @' + escapeHtml(g.from));
  if (g.at) chip(IC.clock, escapeHtml(fmtGiftDate(g.at)));
  if (rarFa) chip(IC.check, rarFa, true);
  chip(IC.star, faNum(g.price || 0) + ' سکه', true);
  chip(IC.tag, '#' + faNum(g.serial || 1));
  if (col && col.mdl) chip('', escapeHtml(col.mdl.name) + ' · ' + toFaPct(col.mdl.rar));
  else if (g.model) chip('', escapeHtml(g.model));
  if (col && col.bg) chip('', escapeHtml(col.bg.name) + ' · ' + toFaPct(col.bg.rar));
  const sub = (col && col.mdl ? escapeHtml(col.mdl.name) : escapeHtml(g.model || '')) +
    (col && col.bg ? ' · ' + escapeHtml(col.bg.name) : '');
  /* خواستهٔ کاربر «دکمه‌های اضافی حذف بشه، فقط دکمهٔ نمایش و فروش باشه»: مثلِ profile-gift.html
     تنها دو دکمه می‌ماند — «فروش» (فقط برای مالکِ گیفتِ فروخته‌نشده) و «نمایش» (که گیفت را با
     لینکش در آدرسِ جدید باز می‌کند و بقیهٔ مشخصات آنجاست). پنهان‌کردن/بازار/بستن حذف شدند
     (بستن با کلیک روی پس‌زمینه انجام می‌شود، دقیقاً مثلِ باتوم‌شیتِ profile-gift.html). */
  let acts = '';
  /* دستهٔ سی‌اُم: اگر این گیفت متعلق به رباتِ فروشگاه است (g.giftbot)، دکمهٔ «خرید با سکه»
     می‌آید نه «فروش»/«اعمال» — چون کاربر مالک نیست، فقط می‌خرد. قیمت از خودِ ردیف می‌آید. */
  if (g.giftbot) {
    acts += '<button class="gv2-btn primary" id="gv2-buy-btn" onclick="buyBotGift()">خرید · ' + faNum(g.price || 0) + ' سکه</button>';
  } else if (isOwner && !g.sold) {
    acts += '<button class="gv2-btn secondary" onclick="sellGift()">فروش · ' + faNum(g.resale || 0) + '</button>';
    /* آیتم ۶ (دستهٔ سیزدهم): «اگه کاربر پرمیوم بود بتونه گیفت رو اعمال کنه مثل تلگرام یعنی بیاد
       جلوی یوزرنیمش». دکمه فقط برای مالکِ پرمیومِ گیفتِ فروخته‌نشده. حالتِ اعمال‌شده را از دادهٔ
       سرور (`currentUser.giftBadge`) می‌سنجیم نه حدسِ محلی: کلیدِ نشان با giftId، و در صورتِ
       نگاشتِ اورجینال→مدل، با png تطبیق داده می‌شود تا دوباره کلیک برداشتنِ همان گیفت باشد. */
    const _cgb = currentUser && currentUser.giftBadge;
    const equipped = !!(_cgb && ((g.giftId && _cgb.key === g.giftId) || (g.png && _cgb.png === g.png)));
    if (currentUser && currentUser.isPremium) {
      acts += equipped
        ? '<button class="gv2-btn secondary" onclick="unequipGift()">برداشتن از پروفایل</button>'
        : '<button class="gv2-btn primary" onclick="equipGift()">اعمال روی پروفایل</button>';
    }
  }
  if (g.code && !g.giftbot) acts += '<a class="gv2-btn primary" href="/gift/' + encodeURIComponent(g.code) + '" target="_blank" rel="noopener">نمایش</a>';
  // «بعلاوه کپی کردن لینک گیفت»: افوردنسِ کوچکِ کپی زیرِ دکمه‌ها، نه یک دکمهٔ بزرگِ اضافی.
  /* آیتم N2 (دستهٔ هفدهم): «کپی لینک رو متن شو حذف کن وقتی روی نمایش زد اونجا کپی لینک داشته باشه» — دکمهٔ متنیِ کپی از باتوم‌شیت برداشته شد؛ کپیِ لینک حالا در صفحهٔ /gift/:code (دکمهٔ «نمایش») است. */
  const copyHtml = '';
  const msgHtml = g.message ? '<div class="gv2-msg">«' + escapeHtml(g.message) + '»</div>' : '';
  dlg.innerHTML =
    '<div class="gv2-sheet" data-rar="' + rar + '" style="background:' + bg + '">' +
      '<div class="gv2-pattern"' + (patUrl ? ' style="background-image:url(&quot;' + escapeAttr(patUrl) + '&quot;)"' : '') + '></div>' +
      '<div class="gv2-grab"></div>' +
      /* دستهٔ جدید: دکمهٔ ⋮ (سه‌نقطه) بالا-راستِ شیت، عینِ تلگرام — همان اکشن‌شیتِ
         «قابلیت‌های نگه‌داشتن» را باز می‌کند. برای مالکِ فروخته‌نشده هر گیفتِ واقعیِ قفسه. */
      (isOwner && !g.sold ? '<button class="gv2-dotmenu" type="button" aria-label="گزینه‌های گیفت" onclick="event.stopPropagation();_gvGiftActions()"><svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg></button>' : '') +
        '<div class="gv2-big">' +
        '<span class="gv2-emoji" id="gv-emoji"' + (hasArt ? ' style="display:none"' : '') + '>' + (g.emoji || '🎁') + '</span>' +
        '<img class="gv-png" id="gv-png" alt="">' +
        '<div class="gv-anim" id="gv-anim"></div>' +
      '</div>' +
      '<div class="gv2-name">' + escapeHtml(g.title || 'هدیه') + '</div>' +
      (sub ? '<div class="gv2-sub">' + sub + '</div>' : '') +
      msgHtml +
      '<div class="gv2-attrs">' + chips.join('') + '</div>' +
      /* دستهٔ جدید: «روی هر گیفتی کلیک بشه بقیهٔ مدل‌های همان گیفت نشون بده برای خرید».
         ریلِ واریانت‌های همان گیفت از /nft/models/<giftName> می‌آید؛ هر مدل متحرک و
         کلیک‌کردنش قهرمانِ بزرگ را همان مدل می‌کند تا کاربر مدلِ خاصِ خودش را ببیند و بخرد. */
      '<div class="gv2-var-wrap" id="gv2-var-wrap" hidden><div class="gv2-var-lbl">مدل‌های این گیفت</div><div class="gv2-variants" id="gv2-variants"></div></div>' +
      '<div class="gv2-actions">' + acts + '</div>' +
      copyHtml +
      '<input id="gv-link-input" class="gv2-hidden" readonly value="' + escapeAttr(location.origin + '/gift/' + (g.code || '')) + '">' +
    '</div>';
  // کلیک روی پس‌زمینهٔ تیره (نه خودِ شیت) شیت را می‌بندد — رفتارِ استانداردِ باتوم‌شیت.
  dlg.onclick = (e) => { if (e.target === dlg) closeGiftView(); };
  const gpng = $('gv-png');
  if (gpng) {
    if (g.png) { gpng.src = g.png; gpng.style.display = ''; gpng.onerror = () => { gpng.style.display = 'none'; }; }
    else gpng.style.display = 'none';
  }
  /* درستِ خواستهٔ کاربر «وقتی کلیک میشه متحرک نیستن»: اگر مسیرِ ازپیش‌بازشدهٔ .json (anim)
     روی dl نبود و ۴۰۴ می‌داد، حالا از خودِ .tgs استفاده می‌شود که pako در مرورگر بازش می‌کند،
     پس هر گیفتی که فقط .tgs دارد هم متحرک می‌شود. */
  /* آیتم ۳ (دستهٔ پانزدهم): «متحرک بودن گیفت‌ها ... پیشفرض خاموش ... اگه کاربر فعال کرد ... وقتی
     کلیک میکنی به صورت متحرک نمایش داده بشن». اگر گزینهٔ giftanim خاموش باشد av را خالی می‌کنیم تا
     مسیرِ stopGiftAnim برود و فقط png ثابت دیده شود؛ فقط با روشن‌کردنِ گزینه گیفت متحرک می‌شود. */
  const av = (typeof gamePref === 'function' && !gamePref('giftanim')) ? '' : (g.anim || g.tgs);
  if (av) playGiftAnim($('gv-anim'), av, g.tgs); else stopGiftAnim($('gv-anim'));
  /* آیتم ۳ (دستهٔ بیست‌ویکم): «موقع که توی پروفایل یکی گیفت شو نمایش دادی بقیه ی مدل هارو نشون
     نده. این مدل ها فقط روی اکانت خود کاربر اگر خواست گیفتی را ارتقا بده نشون داده بشه». ریلِ
     «مدل‌های این گیفت» قبلاً برای همهٔ بیننده‌ها لود می‌شد و هر مدل یک لاتی می‌ساخت — هم نمایِ
     اشتباه روی پروفایلِ دیگران بود هم یکی از دلایلِ کندی. حالا فقط وقتی بیننده مالکِ همین گیفت
     است (و آن را برای ارتقا/خریدِ مدلِ دیگر می‌بیند) ریل لود می‌شود.
     دستهٔ سی‌اُم: برای گیفتِ ربات هم ریل را می‌آوریم — رباتِ فروشگاه «مدل‌های قابل خرید» را
     نشان می‌دهد تا کاربر هر مدل را انتخاب و همان نمونه را بخرد، نه فقط پیش‌نمایش. */
  if (isOwner || g.giftbot) _gvVarLoad(g); else _gvVarClear();
  /* انیمیشنِ باز/بستهٔ باتوم‌شیت دقیقاً مثلِ profile-gift.html: شیت با translateY(110%) پایینِ
     صفحه پنهان است؛ اول overlay نمایش داده می‌شود (active) و در فریمِ بعد کلاسِ gv-open
     افزوده می‌شود تا transitionِ بالاآمدن شروع شود. اگر همان فریم اضافه شود، مرورگر حالتِ
     اولیه (پایین) را رندر نکرده و به‌جای لغزش، پرش می‌بینیم — پس دو رَف عقب می‌اندازیم. */
  dlg.classList.remove('gv-open');
  dlg.classList.add('active');
  requestAnimationFrame(() => requestAnimationFrame(() => { const e = $('gift-view-dialog'); if (e) e.classList.add('gv-open'); }));
};
/* دستهٔ جدید: همان اکشن‌شیتِ «قابلیت‌های نگه‌داشتن» که از دکمهٔ ⋮ روی openGiftView هم باز
   می‌شود — نه فقط با نگه‌داشتن روی اوربیت. روی گیفتِ بازشدهٔ خودت کار می‌کند. */
window._gvGiftActions = () => { const g = _gvGift; if (g && g.id) _giftActionSheet(g, undefined, undefined); };
window.closeGiftView = () => {
  const el = $('gift-view-dialog');
  if (!el) return;
  // شیت را پایین می‌لغزانیم (حذفِ gv-open)؛ overlay تا پایانِ transition می‌ماند بعد مخفی می‌شود.
  el.classList.remove('gv-open');
  stopGiftAnim($('gv-anim'));   // ماندن انیمیشن پس از بستن، روی وبویو ضعیف کندی میآورد
  _gvVarClear();                // ریلِ واریانت هم تخلیه شود تا لاتي نشت نکند
  _gvGift = null;
  if (_gvClosing) clearTimeout(_gvClosing);
  _gvClosing = setTimeout(() => {
    _gvClosing = null;
    const e = $('gift-view-dialog');
    if (e) { e.classList.remove('active'); e.classList.remove('closing'); }
  }, 360);
};

// Persian date without relying on the server's ICU data.
function fmtGiftDate(ms) {
  try { return new Date(Number(ms)).toLocaleDateString('fa-IR', { year: 'numeric', month: 'long', day: 'numeric' }); }
  catch (_e) { return ''; }
}

window.copyGiftLink = () => {
  const link = $('gv-link-input');
  if (link && link.value) copyTextToClipboard(link.value);
};

/* دستهٔ جدید: ریلِ واریانت‌های (مدل‌های) همان گیفت در openGiftView. از /nft/models/<giftName>
   هر مدل را با name+rarity+anim می‌گیرد و با IntersectionObserver لاتی می‌کند (مثلِ giftpay؛
   فقط مدلِ دیده‌شده پخش می‌شود تا WebView سنگین نشود). کلیک روی مدل، قهرمانِ بزرگ را همان مدل
   می‌کند تا کاربر مدلِ خاص را دیده و برای خرید تصمیم بگیرد. یک observerِ اختصاصی دارد (نه
   _giftIO مشترک) تا با بستنِ شیت سالم از دید خارج شود و انیمیشن‌ها تخلیه شوند. */
let _gvVarIO = null, _gvVarAnims = [];
function _gvVarClear() {
  /* آیتم ۴ (دستهٔ بیست‌ویکم): هر واریانتِ نابودشده یک اسلاتِ _lottieLive را هم آزاد می‌کند —
     پیش از این فقط destroy می‌شد و شمارنده نشت می‌کرد تا ریلِ بعدی دیگر هیچ‌وقت پر نمی‌شد. */
  _gvVarAnims.forEach(a => { try { a.destroy(); } catch (_e) {} if (_lottieLive > 0) _lottieLive--; });
  _gvVarAnims = [];
  const rail = $('gv2-variants');
  if (rail) rail.innerHTML = '';
  const wrap = $('gv2-var-wrap');
  if (wrap) wrap.hidden = true;
}
function _gvVarLoad(g) {
  const wrap = $('gv2-var-wrap'), rail = $('gv2-variants');
  if (!rail || !g) { if (wrap) wrap.hidden = true; return; }
  _gvVarClear();
  rail.innerHTML = '<div class="gv2-var-empty" style="padding:10px">…</div>';
  wrap.hidden = false;
  /* دستهٔ سی‌اُم: دو حالت. (الف) گیفتِ ربات → ریلِ «مدل‌های قابل خرید» از ردیف‌های واقعیِ ربات
     (/api/gifts/bot/:giftKey) — هر کارت یک نمونهٔ واقعی است که کاربر می‌تواند همان را بخرد
     (id+model+price واقعی). (ب) گیفتِ خود کاربر → ریلِ مدل‌های همان گیفت از /nft/models/<folder>
     برای ارتقا/پیش‌نمایش، بدونِ قیمت. */
  if (g.giftbot) {
    fetch('/api/gifts/bot/' + encodeURIComponent(g.giftId || ''), { headers: authToken ? { Authorization: 'Bearer ' + authToken } : {} })
      .then(r => r.json()).then(d => {
        if (!d || !d.success || !Array.isArray(d.items) || !d.items.length) { wrap.hidden = true; return; }
        const lbl = wrap.querySelector('.gv2-var-lbl'); if (lbl) lbl.textContent = 'مدل‌های قابل خرید';
        rail.innerHTML = d.items.map((it, i) =>
          '<button type="button" class="gv2-var" data-i="' + i + '" data-model="' + escapeAttr(it.model) + '" data-anim="' + escapeAttr(it.anim) + '" data-name="' + escapeAttr(it.model) + '" data-png="' + escapeAttr(it.png) + '" data-price="' + escapeAttr(it.price) + '" title="' + escapeAttr(it.model + ' · ' + faNum(it.price) + ' سکه') + '">' +
            '<span class="v"></span><span class="n">' + escapeHtml(it.model) + '</span><span class="gv2-var-price">' + faNum(it.price) + '</span>' +
          '</button>').join('');
        /* دستهٔ سی‌ودوم: کلیک روی مدلِ ربات → همان مدل را برای خرید انتخاب می‌کند (giftKey+model،
           نه idِ ردیفِ ربات — دیگر ردیفِ ربات وجود ندارد). قهرمانِ بزرگ هم همان مدل می‌شود. */
        rail.querySelectorAll('.gv2-var').forEach(btn => {
          btn.onclick = () => {
            const model = btn.getAttribute('data-model'), price = btn.getAttribute('data-price');
            const anim = btn.getAttribute('data-anim'), png = btn.getAttribute('data-png');
            const gpng = $('gv-png'); if (gpng && png) { gpng.src = png; gpng.style.display = ''; }
            if (anim) playGiftAnim($('gv-anim'), anim, '');
            _gvGift = Object.assign({}, _gvGift, { model: model, price: Number(price) || 0 });
            const bb = $('gv2-buy-btn'); if (bb) bb.textContent = 'خرید · ' + faNum(Number(price) || 0) + ' سکه';
            rail.querySelectorAll('.gv2-var').forEach(x => x.classList.remove('sel'));
            btn.classList.add('sel');
          };
        });
        if ('IntersectionObserver' in window) {
          if (_gvVarIO) { try { _gvVarIO.disconnect(); } catch (_e) {} }
          _gvVarIO = new IntersectionObserver(es => {
            es.forEach(en => { if (en.isIntersecting) { _gvVarPlay(en.target.querySelector('.v') || en.target); _gvVarIO.unobserve(en.target); } });
          }, { root: rail, threshold: 0.3 });
          rail.querySelectorAll('.gv2-var').forEach(el => _gvVarIO.observe(el));
        } else { rail.querySelectorAll('.gv2-var .v').forEach(_gvVarPlay); }
      }).catch(() => { wrap.hidden = true; });
    return;
  }
  // گیفتِ خودِ کاربر — ریلِ مدل‌ها برای ارتقا/پیش‌نمایش (بدونِ قیمت، همان /nft/models).
  const folder = (g.giftName || g.gift || g.title) || '';
  if (!folder) { if (wrap) wrap.hidden = true; return; }
  fetch('/nft/models/' + encodeURIComponent(folder), { headers: authToken ? { Authorization: 'Bearer ' + authToken } : {} })
    .then(r => r.json()).then(d => {
      if (!d || !d.success || !Array.isArray(d.models) || !d.models.length) { wrap.hidden = true; return; }
      rail.innerHTML = d.models.map((m, i) =>
        '<button type="button" class="gv2-var" data-i="' + i + '" data-anim="' + escapeAttr(m.anim) + '" data-name="' + escapeAttr(m.name) + '" data-png="' + escapeAttr(m.png) + '" title="' + escapeAttr(m.name + (m.rar ? ' · ' + m.rar + '٪' : '')) + '">' +
          '<span class="v"></span><span class="n">' + escapeHtml(m.name) + '</span>' +
        '</button>').join('');
      // کلیک روی مدل → قهرمانِ بزرگ همان مدل را لود می‌کند (برای خرید همان گیفت انتخاب می‌ماند).
      rail.querySelectorAll('.gv2-var').forEach(btn => {
        btn.onclick = () => {
          const anim = btn.getAttribute('data-anim'), png = btn.getAttribute('data-png');
          const gpng = $('gv-png'); if (gpng && png) { gpng.src = png; gpng.style.display = ''; }
          if (anim) playGiftAnim($('gv-anim'), anim, '');
          rail.querySelectorAll('.gv2-var').forEach(x => x.classList.remove('sel'));
          btn.classList.add('sel');
        };
      });
      if ('IntersectionObserver' in window) {
        if (_gvVarIO) { try { _gvVarIO.disconnect(); } catch (_e) {} }
        _gvVarIO = new IntersectionObserver(es => {
          es.forEach(en => {
            if (en.isIntersecting) { _gvVarPlay(en.target.querySelector('.v') || en.target); _gvVarIO.unobserve(en.target); }
          });
        }, { root: rail, threshold: 0.3 });
        rail.querySelectorAll('.gv2-var').forEach(el => _gvVarIO.observe(el));
      } else {
        rail.querySelectorAll('.gv2-var .v').forEach(_gvVarPlay);
      }
    }).catch(() => { wrap.hidden = true; });
}
function _gvVarPlay(v) {
  /* آیتم ۴ (دستهٔ بیست‌ویکم): «هنگ و کندی». ریلِ واریانت می‌تواند تا ~۵۰ مدل داشته باشد و هر
     کدام یک renderer:'svg' می‌ساخت — روی WebView فاجعه. حالا به سقفِ مشترک می‌پیوندد و از کشِ
     گیفت می‌خواند تا هر مدل فقط یک‌بار fetch شود؛ بیش از آن، سلول png/اموجی می‌ماند. */
  if (!v || v._varTried) return;
  v._varTried = true;
  const url = v.closest && v.closest('.gv2-var') ? v.closest('.gv2-var').getAttribute('data-anim') : null;
  if (!url) { v.innerHTML = '<span style="font-size:30px;line-height:52px">🎁</span>'; return; }
  if (_lottieLive >= _LOTTIE_MAX) return;   // از همان سقفِ گیفت استفاده می‌کنیم (ریل استیکر نیست)
  const run = () => {
    if (!v.isConnected) return;
    if (_lottieLive >= _LOTTIE_MAX) return;
    const cached = _giftAnimData[url];
    const build = data => {
      if (!v.isConnected) return;
      const a = window.lottie.loadAnimation({ container: v, renderer: 'svg', loop: true, autoplay: true, animationData: data });
      _lottieLive++; _gvVarAnims.push(a);
    };
    if (cached) return build(cached);
    fetchLottieJson(url).then(data => {
      _animCacheSet(false, url, data);
      build(data);
    }).catch(() => { v.innerHTML = '<span style="font-size:30px;line-height:52px">🎁</span>'; });
  };
  if (!window.lottie) { loadLottie().then(run).catch(() => {}); return; }
  run();
}

window.sellGift = async () => {
  const g = _gvGift;
  if (!g) return;
  const ok = await customConfirm({
    title: 'فروش هدیه',
    message: `${g.emoji} ${g.title} فروخته شود؟ ${(g.resale || 0).toLocaleString('fa-IR')} سکه به شما برمی‌گردد و هدیه از پروفایل حذف می‌شود.`,
    confirmText: 'فروش',
    icon: 'coin', iconClass: 'gold', confirmClass: 'green'
  });
  if (!ok) return;
  try {
    const r = await fetch('/api/gifts/' + encodeURIComponent(g.id) + '/sell', {
      method: 'POST', headers: { Authorization: 'Bearer ' + authToken }
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'فروش ناموفق بود', 'error');
    if (currentUser && typeof d.coins === 'number') { currentUser.coins = d.coins; updateUserUI(); }
    closeGiftView();
    toast('✅ ' + (d.gained || 0).toLocaleString('fa-IR') + ' سکه به موجودی شما اضافه شد');
    if (_viewingProfileOf) loadProfileGifts(_viewingProfileOf);
  } catch (_e) { toast('خطای شبکه', 'error'); }
};

/* آیتم ۶ (دستهٔ سیزدهم): اعمال/برداشتنِ گیفتِ جلوی یوزرنیم مثل تلگرام. سرور دسترسیِ پرمیوم و
   مالکیت را می‌سنجد؛ کلاینت فقط id ردیفِ گیفت را می‌فرستد و پاسخِ giftBadge را روی currentUser
   می‌نشاند تا نشان بلافاصله همه‌جا (حباب/پروفایل/تنظیمات) رِندر شود. */
window.equipGift = async () => {
  const g = _gvGift;
  if (!g) return;
  try {
    const r = await fetch('/api/gifts/' + encodeURIComponent(g.id) + '/equip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ equip: true })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'اعمال ناموفق بود', 'error');
    if (currentUser) currentUser.giftBadge = d.giftBadge || null;
    try { updateUserUI(); } catch (_e) {}
    toast('✅ گیفت روی پروفایل شما اعمال شد');
    openGiftView(g, true);
  } catch (_e) { toast('خطای شبکه', 'error'); }
};

window.unequipGift = async () => {
  const g = _gvGift;
  try {
    const r = await fetch('/api/gifts/none/equip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ equip: false })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'برداشتن ناموفق بود', 'error');
    if (currentUser) currentUser.giftBadge = null;
    try { updateUserUI(); } catch (_e) {}
    toast('گیفت از پروفایل برداشته شد');
    if (g) openGiftView(g, true);
  } catch (_e) { toast('خطای شبکه', 'error'); }
};

window.toggleGiftHidden = async () => {
  const g = _gvGift;
  if (!g) return;
  try {
    const r = await fetch('/api/gifts/' + encodeURIComponent(g.id) + '/visibility', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ hidden: !g.hidden })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'تغییر ناموفق بود', 'error');
    g.hidden = !!d.hidden;
    toast(g.hidden ? 'هدیه از پروفایل پنهان شد' : 'هدیه در پروفایل نمایش داده می‌شود');
    openGiftView(g, true);
    if (_viewingProfileOf) loadProfileGifts(_viewingProfileOf);
  } catch (_e) { toast('خطای شبکه', 'error'); }
};

/* دستهٔ سی‌اُم: خرید با بلک کوین از رباتِ فروشگاه. کاربر روی «خرید با سکه» در openGiftView
   می‌زند؛ سرور همان ردیفِ نمایشیِ ربات را قفل، سکه را کسر و مالکیت را به خریدار منتقل می‌کند.
   در جواب همان ردیف به‌صورتِ user_giftsِ خریدار برمی‌گردد تا پروفایلش به‌روز شود. */
/* دستهٔ سی‌ودوم: خرید از ربات — به‌جای idِ ردیفِ ربات، giftKey+model را می‌فرستیم تا سرور
   نسخهٔ تازه‌ای با همان مدل برای خریدار mint کند (ویترینِ مجازی، بدونِ انتقالِ ردیفِ ربات). */
window.buyBotGift = async () => {
  const g = _gvGift;
  if (!g) return;
  const giftKey = g.giftId || g.giftKey || g.id || '';
  const model = g.model || 'Original';
  const price = Number(g.price) || 0;
  const ok = await customConfirm({
    title: 'خرید هدیه',
    message: `${g.emoji || '🎁'} ${g.title} (${model}) را از رباتِ فروشگاه بخرید؟ ${faNum(price)} بلک کوین از حساب شما کم می‌شود.`,
    confirmText: 'خرید',
    icon: 'coin', iconClass: 'gold', confirmClass: 'green'
  });
  if (!ok) return;
  const btn = $('gv2-buy-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'در حال خرید…'; }
  try {
    const r = await fetch('/api/giftbot/buy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ giftKey, model })
    });
    const d = await r.json();
    if (!d || !d.success) {
      if (btn) { btn.disabled = false; btn.textContent = 'خرید · ' + faNum(price) + ' سکه'; }
      return toast((d && d.error) || 'خرید ناموفق بود', 'error');
    }
    if (currentUser && typeof d.coins === 'number') { currentUser.coins = d.coins; updateUserUI(); }
    closeGiftView();
    toast('✅ «' + (g.title || 'هدیه') + '» به حساب شما منتقل شد', 'success');
    loadMyGifts().catch(() => {});
    if (_viewingProfileOf) loadProfileGifts(_viewingProfileOf).catch(() => {});
  } catch (_e) {
    if (btn) { btn.disabled = false; btn.textContent = 'خرید · ' + faNum(price) + ' سکه'; }
    toast('خطای شبکه', 'error');
  }
};

// A shared /gift/<code> link lands on a server-rendered card whose button comes back here
// as ?gift=<code>; resolving it inside the app is what turns a link into a real gift view.
window.openGiftByCode = async code => {
  if (!code) return;
  try {
    const r = await fetch('/api/gifts/code/' + encodeURIComponent(code));
    const d = await r.json();
    if (!d.success || !d.gift) return toast(d.error || 'هدیه یافت نشد', 'error');
    const mine = !!(currentUser && d.gift.owner && d.gift.owner.toLowerCase() === String(currentUser.username).toLowerCase());
    openGiftView(d.gift, mine);
  } catch (_e) {}
};
let _giftLinkChecked = false;
function checkGiftDeepLink() {
  if (_giftLinkChecked) return;
  _giftLinkChecked = true;
  let code = '', qs = null;
  try {
    qs = new URLSearchParams(location.search);
    code = qs.get('gift') || '';
    // Direct /gift/<code> is served as its own page, but a rewrite could still land here.
    if (!code) { const m = location.pathname.match(/^\/gift\/([A-Za-z0-9]+)/); if (m) code = m[1]; }
  } catch (_e) {}
  if (code) setTimeout(() => openGiftByCode(code), 400);
  if (!qs) return;
  // آیتم ۱: دکمه‌ی «رفتن به فروشگاه NFT» در صفحه‌ی عمومی به /Game?shop=nft می‌آید.
  if (qs.get('shop') === 'nft') setTimeout(() => openNftShop(), 500);
  /* آیتم ۸: برگشت از درگاه. سرور نتیجه را در ?nft= می‌گذارد چون پل پرداخت روی دامنه‌ی دیگری
     است و راه دیگری برای رساندن پیام به داخل برنامه ندارد. */
  const pay = qs.get('nft') || '';
  if (pay) {
    const c = qs.get('code') || '';
    setTimeout(() => {
      if (pay === 'ok') { toast('🎁 پرداخت انجام شد و گیفت ساخته شد'); if (c) openGiftByCode(c); }
      else if (pay === 'soldout') toast('این گیفت تمام شد؛ مبلغ به‌صورت بلک کوین به حساب شما برگشت', 'error');
      else if (pay === 'cancel') toast('پرداخت لغو شد', 'error');
      else toast('پرداخت ناموفق بود', 'error');
    }, 700);
  }
}
// رفتن به صفحه‌ی فروشگاه و باز کردن تب گیفت NFT.
function openNftShop() {
  _giftShopMode = 'shop';
  window._shopOpenTab = 'gift';
  try { goto('shop'); } catch (_e) {}
}

/* ============ آیتم ۶: بازار کاربر به کاربر ============
   فروشگاه رسمی گیفت نو می‌فروشد؛ بازار، گیفت‌های خودِ کاربران را با قیمتی که خودشان گذاشته‌اند.
   آمار پنل («چند نفر خریده‌اند و چند نفر گیفتشان را به دیگری فروخته‌اند») از همین‌جا می‌آید. */
let _nftMarketLoaded = false, _nftMarketLoad = null;
async function loadNftMarket() {
  if (!authToken) return;
  try {
    const r = await fetch('/api/nft/market', { headers: { Authorization: 'Bearer ' + authToken } });
    const d = await r.json();
    if (d.success && Array.isArray(d.listings)) { _nftMarket = d.listings; return true; }
  } catch (_e) {}
}
function renderNftMarket() {
  const grid = $('shop-grid');
  if (!grid || !isShopTabOpen('gift') || _giftShopMode !== 'market') return;
  grid.classList.add('nft-shop-grid');
  const head = `<div class="nft-head">${nftModesHtml('market')}
      <div class="nft-note">گیفت کاربران؛ قیمت را فروشنده گذاشته است
        <button type="button" class="nft-refresh" onclick="refreshNftMarket()" title="به‌روزرسانی">↻</button>
      </div>
    </div>`;
  if (!_nftMarketLoaded) {
    grid.innerHTML = head + '<div class="shop-empty">در حال بارگذاری بازار…</div>';
    if (!_nftMarketLoad) _nftMarketLoad = loadNftMarket().then(ok => {
      _nftMarketLoaded = !!ok;
      _nftMarketLoad = null;
      if (!isShopTabOpen('gift') || _giftShopMode !== 'market') return;
      if (ok) renderNftMarket();
      else grid.innerHTML = head + '<div class="shop-empty">بازار در دسترس نیست؛ از دکمهٔ به‌روزرسانی استفاده کن</div>';
    });
    return;
  }
  const cards = _nftMarket.filter(l => _shopGiftRarity === 'all' || l.rarity === _shopGiftRarity).map(l => `
    <div class="shop-item gift-item nft-card rar-${escapeAttr(l.rarity)}" data-rarity="${escapeAttr(l.rarity)}">
      <span class="nft-code">#${faNum(l.serial)}</span>
      <div class="art gift-art nft-art">${giftThumbHtml(l, 'gt')}</div>
      <div class="title">${escapeHtml(l.title)}</div>
      <div class="nft-seller">@${escapeHtml(l.seller)}</div>
      ${l.mine
        ? `<button class="price-btn ghost" onclick="unlistById('${l.id}')">حذف آگهی</button>`
        : `<button class="price-btn" onclick="buyMarketGift('${l.id}')">${faNum(l.price)} <img src="/cdn/coin.png" class="coin-ic-sm" onerror="this.outerHTML='🪙'"></button>`}
    </div>`).join('');
  grid.innerHTML = head + `<div class="nft-grid">${cards || '<div class="shop-empty">گیفتی برای نمایش نیست</div>'}</div>`;
}
window.refreshNftMarket = () => { _nftMarketLoaded = false; renderNftMarket(); };
window.buyMarketGift = async id => {
  const l = _nftMarket.find(x => x.id === id);
  if (!l) return;
  const ok = await customConfirm({
    title: 'خرید از بازار',
    message: `${l.title} شماره ${faNum(l.serial)} از @${l.seller} به قیمت ${faNum(l.price)} بلک کوین خریداری شود؟`,
    confirmText: 'خرید', icon: 'coin', iconClass: 'gold', confirmClass: 'green'
  });
  if (!ok) return;
  try {
    const r = await fetch('/api/nft/market/' + encodeURIComponent(id) + '/buy', {
      method: 'POST', headers: { Authorization: 'Bearer ' + authToken }
    });
    const d = await r.json();
    if (!d.success) { refreshNftMarket(); return toast(d.error || 'خرید ناموفق بود', 'error'); }
    if (currentUser && typeof d.coins === 'number') { currentUser.coins = d.coins; updateUserUI(); }
    toast('✅ گیفت خریداری شد');
    refreshNftMarket();
    if (l.code) openGiftByCode(l.code);
  } catch (_e) { toast('خطای شبکه', 'error'); }
};
window.unlistById = async id => {
  try {
    const r = await fetch('/api/nft/unlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ id })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'حذف آگهی ناموفق بود', 'error');
    toast('آگهی حذف شد');
    refreshNftMarket();
  } catch (_e) { toast('خطای شبکه', 'error'); }
};

/* قیمت‌گذاری ورودی لازم دارد و window.prompt در وب‌ویو یا بسته است یا زشت؛ پس همان قالب
   دیالوگ‌های خود بازی ساخته می‌شود. */
function giftPricePrompt(g) {
  return new Promise(resolve => {
    const old = document.getElementById('gp-dialog');
    if (old) old.remove();
    const div = document.createElement('div');
    div.id = 'gp-dialog';
    div.className = 'dialog-overlay center active';
    div.innerHTML = `
      <div class="dialog-sheet" style="max-width:360px;">
        <div class="dialog-header">
          <div class="dialog-header-title">فروش در بازار</div>
          <div class="dialog-header-sub" style="font-size:13px;margin-top:6px;">
            ${escapeHtml(g.title || 'گیفت')} شماره ${faNum(g.serial || 1)} — قیمت را به بلک کوین بنویسید
          </div>
        </div>
        <input class="glass-input" id="gp-price" type="number" inputmode="numeric" min="1" max="1000000" value="${g.price || 100}">
        <div class="gs-total">فروش به فروشگاه ${faNum(g.resale)} بلک کوین است؛ در بازار قیمت دست خودتان است.</div>
        <div class="profile-dlg-actions two" style="margin-top:12px;">
          <button class="dialog-btn glass" id="gp-cancel">انصراف</button>
          <button class="dialog-btn primary" id="gp-ok">گذاشتن در بازار</button>
        </div>
      </div>`;
    document.body.appendChild(div);
    const done = v => { div.remove(); resolve(v); };
    div.querySelector('#gp-cancel').onclick = () => done(null);
    div.querySelector('#gp-ok').onclick = () => {
      const n = parseInt(div.querySelector('#gp-price').value, 10) || 0;
      if (n < 1 || n > 1000000) return toast('قیمت بین ۱ تا ۱۰۰۰۰۰۰ بلک کوین باشد', 'error');
      done(n);
    };
    div.onclick = e => { if (e.target === div) done(null); };
  });
}
window.listGiftForSale = async () => {
  const g = _gvGift;
  if (!g) return;
  const price = await giftPricePrompt(g);
  if (!price) return;
  try {
    const r = await fetch('/api/nft/list', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ giftId: g.id, price })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'ثبت آگهی ناموفق بود', 'error');
    g.listingId = d.id; g.listPrice = d.price;
    toast('✅ گیفت با قیمت ' + faNum(d.price) + ' بلک کوین در بازار قرار گرفت');
    openGiftView(g, true);
    _nftMarketLoaded = false;
    if (_viewingProfileOf) loadProfileGifts(_viewingProfileOf);
  } catch (_e) { toast('خطای شبکه', 'error'); }
};
window.unlistGift = async () => {
  const g = _gvGift;
  if (!g || !g.listingId) return;
  try {
    const r = await fetch('/api/nft/unlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ id: g.listingId })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'حذف آگهی ناموفق بود', 'error');
    g.listingId = ''; g.listPrice = 0;
    toast('گیفت از بازار برداشته شد');
    openGiftView(g, true);
    _nftMarketLoaded = false;
    if (_viewingProfileOf) loadProfileGifts(_viewingProfileOf);
  } catch (_e) { toast('خطای شبکه', 'error'); }
};

// ===== In-app purchase (Myket) =====
let _myketLoaded = false;
async function loadMyketProducts() {
  try {
    const r = await fetch('/api/purchase/products', {
      headers: authToken ? { Authorization: 'Bearer ' + authToken } : {}
    });
    const d = await r.json();
    if (d.success && Array.isArray(d.products)) {
      SHOP_ITEMS_CLIENT.coin = d.products.filter(p => p.kind === 'consumable').map(p => ({
        id: p.plan, plan: p.plan, type: 'consumable',
        title: p.title || p.coins + ' سکه',
        coins: p.coins, price: p.price_text || '',
        art: '/cdn/coin-shop.png', myket: true
      }));
      SHOP_ITEMS_CLIENT.premium = d.products.filter(p => p.kind === 'subscription').map(p => ({
        id: p.plan, plan: p.plan, type: 'subscription',
        title: p.title || p.days + ' روزه',
        days: p.days, price: p.price_text || '',
        svg: 'star', myket: true
      }));
      _myketLoaded = true;
    }
  } catch (_) {}
  // Load real sticker packs from DB
  await loadStickerPacksForShop();
}

async function loadStickerPacksForShop() {
  if (!authToken) return;
  try {
    const r = await fetch('/api/sticker-packs', { headers: { Authorization: 'Bearer ' + authToken } });
    const d = await r.json();
    if (!d.success || !d.packs || !d.packs.length) return;
    // Replace comingSoon sticker items with real packs from DB
    SHOP_ITEMS_CLIENT.sticker = d.packs.map(pk => ({
      id: pk.id,
      title: pk.name,
      svg: 'sticker',
      color: '#f97316',
      cost: pk.price,
      preview: pk.stickers || [],
      free: pk.freeStickers || [],   // آیتم ۱۴: شیتِ پک روی اینها برچسب «رایگان» میزند
      isSticker: true,
      owned: pk.owned
    }));
    // If already on sticker tab, re-render
    const activeTab = document.querySelector('.shop-tab.active');
    if (activeTab && activeTab.dataset.shopTab === 'sticker' && currentPage === 'shop') {
      renderShop('sticker');
    }
  } catch (_) {}
}
/* ===== آیتم ۱۴: شیتِ نمایشِ کل پک استیکر =====
   «با کلیک روی استیکر، کل پک نشان داده شود.» روی کارتِ فروشگاه تنها یک نمونه جا میگرفت و
   هیچ راهی برای دیدنِ بقیه نبود - یعنی کاربر پیش از خرید نمیدانست چه میخرد. حالا نمونه و
   عنوانِ کارت کلیکپذیرند و همین شیت باز میشود: همهی استیکرها، قیمت یا «رایگان» یا «دارید»،
   و دکمهی خرید. ضربه روی هر استیکر همانجا بزرگش میکند تا جزئیاتش دیده شود.
   قالبش همان dialog-overlay/dialog-sheet بقیهی دیالوگهای بازی است تا یک زبانِ بصری بماند. */
let _spkOpenId = null;

async function openStickerPack(id) {
  _spkOpenId = id;
  let pack = (SHOP_ITEMS_CLIENT.sticker || []).find(s => s.id === id);
  if (!pack || !(pack.preview || []).length) {
    // either the packs have not been fetched yet, or the card came from a stale placeholder
    try {
      const r = await fetch('/api/sticker-packs', { headers: { Authorization: 'Bearer ' + authToken } });
      const d = await r.json();
      const pk = (d && d.success) ? (d.packs || []).find(p => p.id === id) : null;
      if (pk) {
        pack = { id: pk.id, title: pk.name, cost: pk.price, preview: pk.stickers || [], free: pk.freeStickers || [], isSticker: true, owned: pk.owned };
        if (!Array.isArray(SHOP_ITEMS_CLIENT.sticker)) SHOP_ITEMS_CLIENT.sticker = [];
        const at = SHOP_ITEMS_CLIENT.sticker.findIndex(s => s.id === id);
        if (at >= 0) SHOP_ITEMS_CLIENT.sticker[at] = pack; else SHOP_ITEMS_CLIENT.sticker.push(pack);
      }
    } catch (_) {}
  }
  // a second tap during the fetch must not let the first one paint over it
  if (_spkOpenId !== id) return;
  if (!pack) { _spkOpenId = null; toast('پک استیکر یافت نشد', 'error'); return; }
  renderStickerPackSheet(pack);
}

function spkOwnedNow(pack) {
  const isFree = (Number(pack.cost) || 0) === 0;
  const prem = !!(currentUser && (currentUser.isPremium || (currentUser.flags & 2)));
  const inv = !!(currentUser && Array.isArray(currentUser.inventory) && currentUser.inventory.indexOf(pack.id) >= 0);
  return { isFree, prem, owned: !!(pack.owned || isFree || prem || inv) };
}

function renderStickerPackSheet(pack) {
  const old = document.getElementById('spk-dialog');
  if (old) old.remove();
  const list = Array.isArray(pack.preview) ? pack.preview : [];
  const freeList = Array.isArray(pack.free) ? pack.free : [];
  const cost = Number(pack.cost) || 0;
  const st = spkOwnedNow(pack);
  const cells = list.length ? list.map(src => {
    const s = String(src);
    const isWebm = s.toLowerCase().endsWith('.webm');
    const isTgs = isTgsUrl(s);
    /* TGS داخلِ سلولِ شیت هم متحرک دیده می‌شود؛ ظرفِ .sticker-anim دادهٔ anim-src را می‌گیرد و بعد از
       append شدنِ شیت با playStickerAnim پر می‌شود. روی data-anim-src برای zoom هم تکیه می‌کنیم چون
       در این حالت <img>/<video>ای وجود ندارد که src از آن برداشته شود. */
    const inner = isWebm
      ? `<video src="${escapeAttr(s)}" autoplay loop muted playsinline onerror="this.outerHTML='😊'"></video>`
      : isTgs
        ? `<span class="spk-anim sticker-anim" data-anim-src="${escapeAttr(s)}"><span class="gt-em">😊</span></span>`
        : `<img src="${escapeAttr(s)}" loading="lazy" decoding="async" alt="" onerror="this.outerHTML='😊'">`;
    const ribbon = (!st.owned && freeList.indexOf(s) >= 0) ? '<span class="spk-free-ribbon">رایگان</span>' : '';
    return `<button class="spk-cell" type="button">${inner}${ribbon}</button>`;
  }).join('') : '<div class="spk-empty">این پک هنوز استیکری ندارد</div>';
  const meta = st.isFree
    ? '<b class="spk-free">رایگان</b>'
    : (st.owned ? '<b class="spk-have">دارید</b>' : cost.toLocaleString('fa-IR') + ' 💎');
  const foot = st.owned
    ? `<div class="shop-owned-badge spk-owned">${st.isFree ? '🆓 این پک رایگان است' : '✓ این پک را دارید'}</div>
       <div class="spk-hint">برای ارسال، در گفتگو روی 🙂 بزنید و پک «${escapeHtml(pack.title || '')}» را انتخاب کنید.</div>`
    : `<button class="price-btn gem spk-buy" type="button" onclick="buyItem('${escapeAttr(pack.id)}','sticker')">${cost.toLocaleString('fa-IR')} 💎 — خرید پک</button>
       ${freeList.length ? '<div class="spk-hint">استیکرهای نشاندار شده همین حالا رایگانند و بدون خرید قابل ارسال‌اند.</div>' : ''}`;
  const div = document.createElement('div');
  div.id = 'spk-dialog';
  div.className = 'dialog-overlay spk-overlay active';
  div.innerHTML = `
    <div class="dialog-sheet spk-sheet">
      <div class="dialog-close-btn" onclick="closeStickerPackSheet()" role="button" aria-label="بستن">✕</div>
      <div class="spk-head">
        <div class="spk-name">${escapeHtml(pack.title || 'پک استیکر')}</div>
        <div class="spk-meta">${list.length.toLocaleString('fa-IR')} استیکر • ${meta}</div>
      </div>
      <div class="spk-grid">${cells}</div>
      ${list.length ? '<div class="spk-tap-hint">👆 برای دیدن بزرگتر، روی هر استیکر بزنید</div>' : ''}
      <div class="spk-foot">${foot}</div>
    </div>`;
  document.body.appendChild(div);
  div.addEventListener('click', e => { if (e.target === div) closeStickerPackSheet(); });
  /* ضربه روی هر استیکر همان استیکر را بزرگ نشان میدهد. در جای خودش scale کردن جواب نمیدهد:
     بدنهی شیت overflow-y:auto دارد و سلولِ بزرگشده از دو طرف بریده میشود. پس یک لایهی
     جداگانه روی همهچیز ساخته میشود - همان کاری که #avatar-zoom برای آواتار میکند. */
  div.querySelectorAll('.spk-cell').forEach(c => {
    c.addEventListener('click', () => {
      const media = c.querySelector('img, video');
      /* برای سلولِ TGS هیچ img/video نیست؛ آدرس در data-anim-src روی ظرفِ .sticker-anim است. */
      const anim = c.querySelector('.sticker-anim[data-anim-src]');
      const src = anim ? anim.getAttribute('data-anim-src')
        : (media ? (media.currentSrc || media.src || media.dataset.src) : '');
      if (src) spkZoom(src);
    });
  });
  /* حالا که شیت در DOM است، TGSهای سلول‌ها را به لاتي ببند تا پیش‌نمایش متحرک شود. */
  try {
    div.querySelectorAll('.spk-anim.sticker-anim[data-anim-src]').forEach(function (b) {
      playStickerAnim(b, b.getAttribute('data-anim-src'));
    });
  } catch (_e) {}
}

function spkZoom(src) {
  const old = document.getElementById('spk-zoom');
  if (old) old.remove();
  const isWebm = String(src).toLowerCase().endsWith('.webm');
  const isTgs = isTgsUrl(src);
  const z = document.createElement('div');
  z.id = 'spk-zoom';
  z.className = 'spk-zoom-overlay active';
  /* TGS بزرگ‌شده هم متحرک است؛ ظرفِ لاتي می‌گیرد و بعد از append پرش می‌کنیم. */
  z.innerHTML = isWebm
    ? `<video src="${escapeAttr(src)}" autoplay loop muted playsinline></video>`
    : isTgs
      ? `<span class="spk-zoom-anim sticker-anim" data-anim-src="${escapeAttr(src)}"><span class="gt-em" style="font-size:80px">😊</span></span>`
      : `<img src="${escapeAttr(src)}" alt="">`;
  z.addEventListener('click', () => { z.classList.remove('active'); try { z.remove(); } catch (_) {} });
  document.body.appendChild(z);
  if (isTgs) { try { playStickerAnim(z.querySelector('.spk-zoom-anim'), src); } catch (_e) {} }
}

/* After a purchase (shop_purchased) or an admin grant (inventory_update) the sheet is usually
   still open and still showing a buy button - repaint it from the now-owned entry. */
function refreshStickerPackSheet(id) {
  if (_spkOpenId == null) return;
  if (id && _spkOpenId !== id) return;
  const pack = (SHOP_ITEMS_CLIENT.sticker || []).find(s => s.id === _spkOpenId);
  if (pack) renderStickerPackSheet(pack);
}

function closeStickerPackSheet() {
  _spkOpenId = null;
  const el = document.getElementById('spk-dialog');
  if (!el) return;
  el.classList.remove('active');
  el.classList.add('closing');
  setTimeout(() => { try { el.remove(); } catch (_) {} }, 200);
}
window.openStickerPack = openStickerPack;
window.refreshStickerPackSheet = refreshStickerPackSheet;
window.closeStickerPackSheet = closeStickerPackSheet;

// ===== Store detection =====
// The Android WebView injects a global variable to identify the store.
// AndroidPurchase.getStore() returns 'bazaar' or 'myket'.
// Falls back to 'myket' for backward compatibility.
function getInstallerStore() {
  // Priority 1: URL parameter (most reliable — set at loadUrl time, available immediately)
  // Bazaar project loadUrl: "https://black-board.ir?store=bazaar"
  // Myket project loadUrl:  "https://black-board.ir?store=myket" (or no param)
  try {
    const _sp = new URLSearchParams(window.location.search);
    const _sv = _sp.get('store');
    if (_sv === 'bazaar' || _sv === 'myket') {
      window._INSTALLER_STORE = _sv;
      return _sv;
    }
  } catch (_e1) { /* fall through */ }
  // Priority 2: set by evaluateJavascript in onPageFinished
  if (window._INSTALLER_STORE === 'bazaar' || window._INSTALLER_STORE === 'myket') {
    return window._INSTALLER_STORE;
  }
  // Priority 3: JavascriptInterface method
  try {
    if (window.AndroidPurchase && typeof window.AndroidPurchase.getStore === 'function') {
      const _s3 = window.AndroidPurchase.getStore();
      if (_s3 === 'bazaar' || _s3 === 'myket') return _s3;
    }
    if (window.AndroidBridge && typeof window.AndroidBridge.getStore === 'function') {
      const _s4 = window.AndroidBridge.getStore();
      if (_s4 === 'bazaar' || _s4 === 'myket') return _s4;
    }
  } catch (_e2) { /* fall through */ }
  return 'myket'; // default: backward compat with Myket project
}
function storeDisplayName() {
  return getInstallerStore() === 'bazaar' ? 'بازار' : 'مایکت';
}

// Is a native purchase bridge available? (injected by the Android WebView)
// Supports either bridge name: AndroidPurchase.buy(plan,type,token)
// or the legacy AndroidBridge.onPurchaseClicked(plan,type,token).
function hasMyketBridge() {
  const ap = window.AndroidPurchase,
    ab = window.AndroidBridge;
  return !!(ap && typeof ap.buy === 'function' || ab && typeof ab.onPurchaseClicked === 'function');
}
// Invoke whichever native bridge exists. Returns true if one was called.
function callNativePurchase(plan, type) {
  const tok = authToken || '';
  try {
    if (window.AndroidPurchase && typeof window.AndroidPurchase.buy === 'function') {
      window.AndroidPurchase.buy(plan, type, tok);
      return true;
    }
    if (window.AndroidBridge && typeof window.AndroidBridge.onPurchaseClicked === 'function') {
      window.AndroidBridge.onPurchaseClicked(plan, type, tok);
      return true;
    }
  } catch (e) {/* fall through */}
  return false;
}
/* ===== Item 34: buying a subscription for somebody else =====
   The store always bills this account - a payment cannot be made on another person's behalf - so a
   gift is an ordinary purchase with one extra fact attached: whose days these are. That fact has to
   be lodged with the server BEFORE the store dialog opens, because the payment leaves through the
   native bridge (or a ZarinPal redirect) and never returns through any code of ours that could carry
   it along. So this dialog validates the name, arms the intent, and only then starts paying.
   The name is judged server-side rather than here: only the server can say whether an account
   exists, is not this one and is not banned, and only its answer is worth putting on screen. */
let _giftPremiumArmed = '';   // the plan a gift is armed for right now, '' when none is
async function armPremiumGift(plan, username) {
  try {
    const r = await fetch('/api/purchase/gift-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ plan: plan || '', username: username || '' })
    });
    return await r.json();
  } catch (_e) { return { success: false, error: 'خطای شبکه' }; }
}
/* Disarms whatever is armed - called when the buyer backs out of the payment sheet and when the store
   reports a failure. An intent left lying around would otherwise attach itself to the next purchase
   of the same plan, which is a bewildering way to lose a subscription you meant to keep. */
async function clearPremiumGift() {
  if (!_giftPremiumArmed) return;
  _giftPremiumArmed = '';
  await armPremiumGift('', '');
}
window.clearPremiumGift = clearPremiumGift;

window.openPremiumGift = (plan, title, priceText) => {
  if (!authToken) { toast('ابتدا وارد حساب خود شوید', 'error'); return; }
  const old = document.getElementById('gp-dialog');
  if (old) old.remove();
  const div = document.createElement('div');
  div.id = 'gp-dialog';
  div.className = 'dialog-overlay center active';
  div.innerHTML = `
    <div class="dialog-sheet" style="max-width:380px;">
      <button class="dialog-close-btn" id="gp-close">
        <svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-x"/></svg>
      </button>
      <div class="dialog-header">
        <div class="dialog-header-icon purple">
          <svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-gift"/></svg>
        </div>
        <div class="dialog-header-title">هدیه اشتراک ویژه</div>
        <div class="dialog-header-sub" style="font-size:13px; margin-top:6px; line-height:1.7;">
          «${escapeHtml(title)}»${priceText ? ' — ' + escapeHtml(priceText) : ''}<br>
          نام کاربری کسی که اشتراک برای او خریداری می‌شود را وارد کنید. مبلغ از حساب شما پرداخت
          می‌شود و روزهای اشتراک برای او فعال می‌گردد.
        </div>
      </div>
      <label class="gs-label" for="gp-user">گیرنده</label>
      <input class="glass-input" id="gp-user" type="text" maxlength="32" dir="ltr"
             autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="username">
      <div class="gp-err" id="gp-err" hidden></div>
      <div class="profile-dlg-actions two" style="margin-top:14px;">
        <button class="dialog-btn glass" id="gp-cancel">انصراف</button>
        <button class="dialog-btn purple" id="gp-ok">ادامه و پرداخت</button>
      </div>
    </div>`;
  document.body.appendChild(div);
  const close = () => div.remove();
  const err = m => {
    const e = div.querySelector('#gp-err');
    e.textContent = m;
    e.hidden = !m;
  };
  div.querySelector('#gp-close').onclick = close;
  div.querySelector('#gp-cancel').onclick = close;
  div.onclick = e => { if (e.target === div) close(); };
  const okBtn = div.querySelector('#gp-ok');
  const go = async () => {
    const uname = (div.querySelector('#gp-user').value || '').trim().replace(/^@/, '');
    if (!uname) return err('نام کاربری گیرنده را وارد کنید');
    err('');
    okBtn.disabled = true;
    okBtn.textContent = 'بررسی…';
    const d = await armPremiumGift(plan, uname);
    okBtn.disabled = false;
    okBtn.textContent = 'ادامه و پرداخت';
    /* A rejected name keeps the dialog open with what was typed still in it: "no such user" is
       nearly always a typo, and throwing the sheet away would make the buyer start over. */
    if (!d.success) return err(d.error || 'امکان ثبت هدیه نبود');
    _giftPremiumArmed = plan;
    close();
    buyMyket(plan, 'subscription', title, priceText, (d.target && d.target.username) || uname);
  };
  okBtn.onclick = go;
  const input = div.querySelector('#gp-user');
  input.onkeydown = e => { if (e.key === 'Enter') go(); };
  setTimeout(() => { try { input.focus(); } catch (_e2) {} }, 80);
};

// Start a real-money purchase. Dialog text shows the correct store name (Myket or Bazaar)
// based on which app installed the WebView.
window.buyMyket = async (plan, type, title, priceText, giftTo) => {
  const storeName = storeDisplayName();
  /* Item 34: giftTo is a username the server has already accepted and armed, so all that is left
     here is to say so on the confirm sheet - and to disarm it again if the buyer backs out, which
     is the one exit path the store will never tell us about. */
  const giftLine = giftTo ? ' برای ' + giftTo : '';
  // Check if we're in native app
  const inApp = !!(window.AndroidPurchase || window.myket_iab || window.cafebazaar_iab);
  if (!inApp) {
    // Show ZarinPal web payment option
    const ok = await customConfirm({
      title: '💳 پرداخت آنلاین',
      message: `«${title}»${giftLine}${priceText ? ' به قیمت ' + priceText : ''}\n\nدرگاه زرین‌پال — پس از پرداخت موفق ${giftTo ? 'اشتراک برای ' + giftTo + ' فعال' : 'سکه به حساب اضافه'} می‌شود`,
      icon: 'shop',
      iconClass: 'green',
      confirmText: 'پرداخت با زرین‌پال',
      confirmClass: 'green'
    });
    if (!ok) { await clearPremiumGift(); return; }
    // Redirect to ZarinPal
    try {
      const r = await fetch('/api/pay/zarinpal/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
        body: JSON.stringify({ plan })
      });
      const d = await r.json();
      if (d.success && d.url) {
        window.location.href = d.url;
      } else {
        toast(d.error || 'درگاه زرین‌پال فعال نیست — با نسخه اپ خرید کنید', 'error');
      }
    } catch (e) {
      toast('خطا در اتصال به درگاه', 'error');
    }
    return;
  }
  const ok = await customConfirm({
    title: giftTo ? '🎁 خرید هدیه' : 'خرید درون‌برنامه‌ای',
    message: `«${title}»${giftLine}${priceText ? ' به قیمت ' + priceText : ''} از طریق ${storeName} خریداری شود؟`,
    icon: 'shop',
    iconClass: 'green',
    confirmText: 'پرداخت',
    confirmClass: 'green'
  });
  if (!ok) { await clearPremiumGift(); return; }
  if (!callNativePurchase(plan, type)) {
    await clearPremiumGift();
    toast(`پرداخت فقط در نسخه اپ ${storeDisplayName()} فعال است`, 'error');
  }
};
// The native app calls this after a purchase attempt finishes (used when the
// SPA itself is loaded in the WebView instead of myket-shop.html). The live
// purchase_done WS event already refreshes balances; this is a friendly toast.
window.onPurchaseResult = (success, message, coins) => {
  // Reload inventory so newly purchased chalk/packs unlock immediately in-game
  if (success) {
    fetch('/api/my-inventory', { headers: { 'Authorization': 'Bearer ' + (authToken || '') } })
      .then(r => r.json()).then(d => { if (d.success && currentUser) currentUser.inventory = d.items || []; }).catch(() => {});
  }
  if (success) {
    toast(message || 'خرید با موفقیت انجام شد ✅', 'success');
    if (currentUser && coins != null && !isNaN(Number(coins))) {
      currentUser.coins = Number(coins);
      updateUserUI();
    }
  } else {
    clearPremiumGift(); // item 34: a store failure must not leave the gift armed for the next buy
    toast(message || 'پرداخت انجام نشد', 'error');
  }
};
// Optional: the WebView/native side can call this directly after it has a token,
// to verify against the server without a separate native HTTP call.
window.verifyPurchaseToken = async (plan, type, token) => {
  try {
    const r = await fetch('/api/purchase/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify({
        plan,
        type,
        tokens: token,
        store: getInstallerStore()
      })
    });
    const d = await r.json();
    if (d.success) {
      toast(d.message || 'خرید با موفقیت ثبت شد', 'success');
    } else {
      toast(d.message || 'خطا در ثبت خرید', 'error');
    }
    return d;
  } catch (_unused36) {
    toast('خطای شبکه', 'error');
    return {
      success: false
    };
  }
};
const shopClaimIds = new Map(), shopClaimsPending = new Set();
window.buyItem = async (id, category) => {
  if (!currentUser || !authToken) return toast('برای دریافت آیتم وارد حساب شو', 'error');
  const token = authToken, key = `${currentUser.id}:${category}:${id}`;
  if (shopClaimsPending.size) return;
  shopClaimsPending.add(key);
  // Find item details from SHOP_ITEMS_CLIENT
  const allItems = SHOP_ITEMS_CLIENT && SHOP_ITEMS_CLIENT[category] ? SHOP_ITEMS_CLIENT[category] : [];
  const item = allItems.find(x => x.id === id);
  const priceTxt = item ? item.price || ((item.cost || 0).toLocaleString('fa-IR') + ' بلک جم 💎') : 'این آیتم';
  const titleTxt = item ? item.title : 'آیتم';
  const isCoinPack = item && item.coins;
  try {
    const ok = await customConfirm({
      title: isCoinPack ? 'خرید سکه' : 'تایید خرید',
      message: isCoinPack ? `بسته «${titleTxt}» به قیمت ${priceTxt} خریداری شود؟ (${item.coins.toLocaleString('fa-IR')} سکه به حساب شما اضافه می‌شود)` : `«${titleTxt}» را به قیمت ${priceTxt} خریداری می‌کنید؟`,
      icon: 'shop', iconClass: 'green', confirmText: 'خرید', confirmClass: 'green'
    });
    if (!ok || token !== authToken) return;
    let claimId = shopClaimIds.get(key);
    if (!claimId) {
      claimId = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,'0')).join('');
      shopClaimIds.set(key, claimId);
    }
    const response = await fetch('/api/shop/claim', { method: 'POST', headers: {
      Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'
    }, body: JSON.stringify({ itemId: id, category, claimId }) });
    const result = await response.json().catch(() => null);
    if (response.ok && result?.success) {
      shopClaimIds.delete(key);
      if (token === authToken) handleWS({ type: 'shop_purchased', payload: result });
    } else {
      if (result?.success === false && response.status < 500 && response.status !== 429) shopClaimIds.delete(key);
      if (token === authToken) toast(result?.error || 'نتیجهٔ دریافت آیتم مشخص نیست؛ دوباره تلاش کن', 'error');
    }
  } catch (_) { if (token === authToken) toast('ارتباط قطع شد؛ دوباره تلاش کن', 'error'); }
  finally { shopClaimsPending.delete(key); }
};

// ============ SETTINGS ============
function toggleDayMode() {
  document.body.classList.toggle('day-mode');
  $('toggle-day').classList.toggle('on');
  const day = document.body.classList.contains('day-mode');
  setCookie('bb_day', day ? '1' : '0', 365);
  applyThemeColor(day);
}
/* آیتم ۳۱: نوار وضعیتِ اندروید رنگش را از همین متا می‌گیرد. اگر عوض نشود، در حالت روز
   یک نوارِ سیاه بالای صفحه‌ی کاغذی می‌ماند - همان ناهمخوانی‌ای که آیتم ۳۱ از آن می‌گوید.
   مقدارها باید با --bg-deep دو حالت در style.css یکی باشند. */
function applyThemeColor(day) {
  const t = document.querySelector('meta[name="theme-color"]');
  if (t) t.setAttribute('content', day ? '#f7f3fe' : '#120826');
}
window.toggleDayMode = toggleDayMode;
/* کلاس را اسکریپتِ درون index.html پیش از رنگ‌شدنِ صفحه گذاشته است؛ اینجا فقط کلید
   تنظیمات و رنگِ نوار وضعیت با آن هم‌گام می‌شوند. */
if (getCookie('bb_day') === '1') {
  document.body.classList.add('day-mode');
  $('toggle-day').classList.add('on');
  applyThemeColor(true);
}

// ============ GAME SETTINGS (item 11) ============
// Device preferences, not account ones: they describe how this phone should behave, so they
// live in the same cookie+localStorage pair the day-mode switch uses and survive a reinstall
// no more and no less than it does.
const GAME_PREFS = {
  vibe:       { key: 'bb_vibe',  def: '1' },
  toasts:     { key: 'bb_toast', def: '1' },
  autoscroll: { key: 'bb_ascrl', def: '1' },
  lite:       { key: 'bb_lite',  def: '0' },
  /* آیتم ۳ (دستهٔ پانزدهم): «متحرک بودن گیفت ها که به صورت پیشفرض خاموش باشه ولی اگه کاربر فعال کرد
     گیفت هایی که توی پروفایل های کاربران وقتی کلیک میکنی به صورت متحرک نمایش داده بشن». پیش‌فرض خاموش (‘0’)
     تا روی WebViewِ قدیمی سبک بماند؛ فقط اگر کاربر روشن کند گیفتِ کلیک‌شده و اوربیت متحرک می‌شوند. */
  giftanim:   { key: 'bb_giftanim',  def: '0' },
  /* آیتم ۴ (دستهٔ پانزدهم): «یه گزینه دیگه هم اضافه کن که پیام ها با اینتر فرستاده بشن یا هم بجاش فاصله
     اینتر باشه». روشن = اینتر پیام را می‌فرستد (رفتارِ فعلی)، خاموش = اینتر خطِ تازه می‌سازد. پیش‌فرض روشن. */
  entersend:  { key: 'bb_entersend', def: '1' },
  /* قطعِ همهٔ اعلان‌های اپِ اندروید. روشن = هیچ نوتیفی نمی‌آید؛ خاموش = اعلان‌ها می‌آیند (داخلِ برنامه
     فقط پیوی، بیرونِ برنامه پیوی/چت‌روم/کانالِ رسمی). پیش‌فرض خاموش. فقط یک کوکی است که
     NotificationService اندروید می‌خواندش (CookieManager/پلِ JS)؛ در مرورگرِ وب اثرِ دیگری ندارد. */
  notifmute:  { key: 'bb_notifmute', def: '0' },
  /* آیتم (دستهٔ جدید): «سوییچی تو تنظیماتِ کاربر که اگه فعال بود آهنگ پخش بشه … وقتی دکمهٔ پنل
     فعال شد این سوییچ هم خودکار فعال شود». پیش‌فرض روشن تا وقتی سازنده پخشِ خودکار را روشن کرد،
     آهنگ برای همه بدونِ اقدامِ کاربر پخش شود؛ کاربر می‌تواند خاموشش کند تا برای خودش سکوت شود. */
  music:      { key: 'bb_music',   def: '1' }
};
function gamePref(name) {
  const p = GAME_PREFS[name];
  if (!p) return false;
  const v = getCookie(p.key);
  return (v == null || v === '' ? p.def : v) === '1';
}
window.gamePref = gamePref;
// One function paints every switch and the low-power body class, so the section is correct on
// first open without a per-row initializer.
function applyGamePrefs() {
  document.body.classList.toggle('lite-mode', gamePref('lite'));
  document.querySelectorAll('[data-gpref]').forEach(el => {
    el.classList.toggle('on', gamePref(el.dataset.gpref));
  });
}
window.applyGamePrefs = applyGamePrefs;
window.toggleGamePref = name => {
  const p = GAME_PREFS[name];
  if (!p) return;
  setCookie(p.key, gamePref(name) ? '0' : '1', 365);
  applyGamePrefs();
  /* آیتم (دستهٔ جدید): سوییچِ «پخش آهنگ چت‌روم» باید بی‌درنگ اثر بگذارد — خاموش‌کردن آهنگِ در حالِ
     پخش را می‌ایستد و روشن‌کردنش (اگر پخشِ خودکار فعال و نوار دیده‌شونده باشد) دوباره شروعش می‌کند. */
  if (name === 'music') {
    if (musicOn()) maybeAutoplayChatroomSong();
    else { _crSongUnlock?.abort(); _crSongUnlock = null; _crSongAudio?.pause(); }
  }
};
// Haptics for the few moments worth interrupting a thumb for. Guarded because a desktop
// browser and some WebViews have no vibrator at all.
function buzz(ms) {
  if (!gamePref('vibe')) return;
  try { if (navigator.vibrate) navigator.vibrate(ms || 30); } catch (_e) {}
}
window.buzz = buzz;
// Stale assets are the usual cause of "it looks broken after an update". This drops the
// service-worker caches and reloads; the login cookie is deliberately left alone so the
// button cannot log anyone out.
window.clearAppCache = async () => {
  const ok = await customConfirm({
    title: 'پاک‌سازی حافظه موقت',
    message: 'فایل‌های ذخیره‌شده برنامه پاک و صفحه دوباره بارگذاری می‌شود. از حساب خود خارج نمی‌شوید.',
    confirmText: 'پاک کن',
    icon: 'trash', iconClass: 'red', confirmClass: 'red'
  });
  if (!ok) return;
  try {
    if (window.caches && caches.keys) {
      const names = await caches.keys();
      await Promise.all(names.map(n => caches.delete(n)));
    }
  } catch (_e) {}
  try {
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(r => r.unregister()));
    }
  } catch (_e) {}
  toast('حافظه موقت پاک شد — بارگذاری مجدد…');
  setTimeout(() => location.reload(true), 700);
};
applyGamePrefs();

// ============ ACTIVE SESSIONS ============
window.openSessionsDialog = async () => {
  const dlg = $('sessions-dialog');
  if (!dlg) return;
  dlg.classList.add('active');
  $('sessions-list').innerHTML = '<div style="text-align:center; color:var(--text-dim); padding:20px;">در حال بارگذاری...</div>';
  $('sessions-count-text').innerText = 'در حال بارگذاری...';
  try {
    const r = await fetch('/api/sessions', {
      headers: {
        Authorization: 'Bearer ' + authToken
      }
    });
    const d = await r.json();
    if (!d.success) {
      $('sessions-list').innerHTML = '<div style="text-align:center; color:#ef4444; padding:20px;">خطا در بارگذاری</div>';
      return;
    }
    const sessions = d.sessions || [];
    $('sessions-count-text').innerText = `${sessions.length} نشست فعال • ${d.activeConnections || 0} اتصال`;
    if (!sessions.length) {
      $('sessions-list').innerHTML = '<div style="text-align:center; color:var(--text-dim); padding:20px;">هیچ نشست فعالی نیست</div>';
      return;
    }
    $('sessions-list').innerHTML = sessions.map(s => {
      const exp = new Date(s.expiresAt).toLocaleString('fa-IR');
      const isCurrent = s.isCurrent;
      return `<div class="session-row ${isCurrent ? 'current' : ''}">
        <div class="session-info">
          <div class="session-id">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><use href="#i-user"/></svg>
            نشست ${s.id}
            ${isCurrent ? '<span class="session-badge">این دستگاه</span>' : ''}
          </div>
          <div class="session-exp">انقضا: ${exp}</div>
        </div>
        ${!isCurrent ? `<button class="session-kick" onclick="kickSession('${s.tokenHash}')">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><use href="#i-x"/></svg>
          پایان
        </button>` : ''}
      </div>`;
    }).join('');
  } catch (e) {
    $('sessions-list').innerHTML = '<div style="text-align:center; color:#ef4444; padding:20px;">خطا در ارتباط</div>';
  }
};
window.closeSessionsDialog = () => {
  var _$23;
  return (_$23 = $('sessions-dialog')) === null || _$23 === void 0 ? void 0 : _$23.classList.remove('active');
};
window.kickSession = async tokenHash => {
  const ok = await customConfirm({
    title: 'پایان دادن به نشست',
    message: 'این نشست از سیستم خارج خواهد شد. ادامه دهید؟',
    icon: 'x',
    iconClass: 'red',
    confirmText: 'پایان',
    confirmClass: 'red'
  });
  if (!ok) return;
  try {
    await fetch('/api/sessions/kick', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify({
        tokenHash
      })
    });
    toast('نشست پایان یافت', 'success');
    openSessionsDialog(); // refresh
  } catch (_unused37) {
    toast('خطا', 'error');
  }
};
window.kickAllOtherSessions = async () => {
  const ok = await customConfirm({
    title: 'پایان دادن به همه',
    message: 'به همه نشست‌های دیگر شما پایان داده می‌شود (به‌جز این دستگاه). ادامه دهید؟',
    icon: 'x',
    iconClass: 'red',
    confirmText: 'پایان همه',
    confirmClass: 'red'
  });
  if (!ok) return;
  try {
    await fetch('/api/sessions/kick-all', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + authToken
      }
    });
    toast('همه نشست‌های دیگر پایان یافتند', 'success');
    openSessionsDialog();
  } catch (_unused38) {
    toast('خطا', 'error');
  }
};
async function logout() {
  if (authToken) {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + authToken
        }
      });
    } catch (_unused39) {}
  }
  if (socket) socket.close();
  delCookie('bb_token');
  currentUser = null;
  hideChatNoticeBanner();
  stopChatroomSong();
  window.BBFriendStories?.close();
  authToken = null;
  location.reload();
}
window.logout = logout;
$('logout-btn').onclick = async () => {
  const ok = await customConfirm({
    title: 'خروج از حساب',
    message: 'از حساب کاربری خود خارج می‌شوید؟',
    icon: 'x',
    iconClass: 'red',
    confirmText: 'خروج',
    confirmClass: 'red'
  });
  if (ok) logout();
};

// ============ ADMIN PANEL ============
function enterAdminPanel() {
  if (!isStaff()) return;
  $('admin-panel').classList.add('active');
  /* Item 21: every staff rank can act in here now, so this read-only suffix no longer
     names a state anyone reaches - it stays as a guard against a role the panel was
     never meant to open on. */
  const ro = modCanAct() ? '' : ' • فقط مشاهده';
  $('admin-role-line').innerText = roleLabel(currentUser.role) + ' • کد ' + (currentUser.staffCode || '—') + ro;
  switchAdminTab('reports');
}
window.enterAdminPanel = enterAdminPanel;
window.exitAdminPanel = () => $('admin-panel').classList.remove('active');
function switchAdminTab(tab) {
  var _document$querySelect8;
  document.querySelectorAll('.admin-tab').forEach(t => t.classList.remove('active'));
  (_document$querySelect8 = document.querySelector(`[data-admin-tab="${tab}"]`)) === null || _document$querySelect8 === void 0 || _document$querySelect8.classList.add('active');
  document.querySelectorAll('.admin-page').forEach(p => p.style.display = 'none');
  $('admin-tab-' + tab).style.display = 'block';
  if (tab === 'reports') loadAdminReports();
  if (tab === 'rooms') loadAdminRooms();
  if (tab === 'stats') loadAdminStats();
}
window.switchAdminTab = switchAdminTab;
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
