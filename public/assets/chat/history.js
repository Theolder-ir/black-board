const chatHistoryMemory = new Map();
const groupAttention = new Map();
let attentionAccount = '';
let roomHistoryWindow = { name: '', isPm: false, next: null, pending: null, timer: null, painting: false };

function resetChatAttention(account) {
  if (attentionAccount === account) return;
  attentionAccount = account;
  groupAttention.clear();
  paintGroupUnread();
}

function totalGroupUnread() {
  let count = 0;
  for (const entry of groupAttention.values()) count += entry.count;
  return count;
}

function paintGroupUnread() {
  for (const card of document.querySelectorAll('[data-room-unread]')) {
    const count = groupAttention.get(card.dataset.roomUnread)?.count || 0;
    let badge = card.querySelector('.bb-group-unread');
    if (!count) { badge?.remove(); continue; }
    if (!badge) {
      badge = document.createElement('span'); badge.className = 'chat-unread-badge bb-group-unread';
      card.querySelector('.room-card-side')?.append(badge);
    }
    badge.textContent = faDigits(count > 99 ? '99+' : count);
  }
  const total = totalGroupUnread(), tab = document.getElementById('rooms-sub-badge');
  if (tab) { tab.hidden = !total; tab.textContent = faDigits(total > 99 ? '99+' : total); }
  updateChatNavBadge();
}

function newerThan(time, id, read) {
  return time > read.time || time === read.time && id > read.id;
}

function groupReceipt(room, attention, repaint = true) {
  if (!attention) return;
  const old = groupAttention.get(room);
  if (old && newerThan(old.time, old.id, attention)) return;
  groupAttention.set(room,attention);
  const s = roomHistoryWindow;
  if (!s.isPm && s.name === room) {
    if (s.marked && !newerThan(s.marked.time,s.marked.id,attention)) s.marked = null;
    _chatUnreadCount = attention.count;
    if (!chatNearBottom() || s.seekUnread) showScrollBtn();
  }
  if (repaint) paintGroupUnread();
}

function noteGroupMessage(msg, own) {
  const room = msg.roomId;
  if (!room || room === 'staff_private' || own || (room.startsWith('p_') && room !== 'p_' + (currentUser?.province || 'tehran')) || findRoom(room)?.banned) return;
  const entry = groupAttention.get(room) || { time:0,id:'',count:0 };
  if (!newerThan(Number(msg.time || msg.created_at),msg.id,entry)) return;
  groupAttention.set(room,{ ...entry,count:entry.count + 1 });
  if (!roomHistoryWindow.isPm && roomHistoryWindow.name === room) _chatUnreadCount = entry.count + 1;
  paintGroupUnread();
}

function findUnreadAnchor(messages, state) {
  const read = state.firstRead;
  if (!read?.count) { state.seekUnread = false; return false; }
  if (messages.length && state.next && newerThan(Number(messages[0].time || messages[0].created_at),messages[0].id,read)) {
    state.seekUnread = true;
    loadOlderRoomMessages();
    return true;
  }
  state.seekUnread = false;
  const first = messages.find(m => !isOwnChatMessage(m) && newerThan(Number(m.time || m.created_at),m.id,read));
  if (!first) return false;
  state.unreadAnchor = first.id;
  state.anchor = { id:first.id,offset:46 };
  return false;
}

function chatNearBottom() {
  const pane = document.getElementById('messages-container');
  return !!pane && pane.scrollHeight - pane.clientHeight - pane.scrollTop <= 48;
}

function queueChatRead() {
  const s = roomHistoryWindow, pane = document.getElementById('messages-container');
  if (!s.name || s.isPm || !s.hydrated || s.seekUnread || s.jump || s.searching || document.hidden || !pane?.clientHeight) return;
  if (s.readTimer) return;
  s.readTimer = setTimeout(() => {
    s.readTimer = null;
    if (s === roomHistoryWindow) flushChatRead(s);
  }, 600);
}

function flushChatRead(s = roomHistoryWindow) {
  if (!s.name || s.isPm || !s.hydrated || s.seekUnread || s.jump || s.searching || document.hidden || socket?.readyState !== WebSocket.OPEN) return;
  const pane = document.getElementById('messages-container'), list = document.getElementById('messages-list');
  if (!pane?.clientHeight || !list?.children.length) return;
  const y = pane.getBoundingClientRect().bottom - 3;
  const children = list.children;
  const below = firstChatRowAt(children,y);
  const row = below ? below.previousElementSibling : children[children.length - 1];
  if (!row?.id.startsWith('msg-')) return;
  const time = Number(row.dataset.sentAt), id = row.id.slice(4);
  const prior = s.marked || groupAttention.get(s.name) || { time:0,id:'' };
  if (!newerThan(time,id,prior)) return;
  // وقتی نشانهٔ نخوانده بالاتر از صفحه است، تنها پیمایش رو به جلو نباید آن را ناپدید کند.
  s.marked = { time,id };
  send('room-read',{ roomId:s.name,messageId:id });
}

function jumpWithinChat(id) {
  if (!/^[a-z0-9_-]+$/i.test(id || '')) return;
  const s = roomHistoryWindow;
  s.seekUnread = false;
  s.jump = id;
  resolveChatJump(s);
}

function resolveChatJump(s) {
  if (!s.jump || s !== roomHistoryWindow) return;
  const row = document.getElementById('msg-' + s.jump);
  if (row && !s.painting) {
    const id = s.jump; s.jump = null; s.pinBottom = false;
    scrollToMessage(id); return;
  }
  if (s.pending || s.painting || !s.hydrated) return;
  if (s.next) { loadOlderRoomMessages(); return; }
  s.jump = null;
  toast('این پیام دیگر در دسترس نیست','error');
}

function displayHistoryLimit(isPm) {
  return (isPm ? 200 : 1500) * (currentUser?.isPremium ? 5 : 3);
}

function saveChatPosition() {
  const s = roomHistoryWindow, scroll = document.getElementById('messages-container');
  const list = document.getElementById('messages-list');
  if (!s.name || !scroll || !list) return;
  const key = chatPositionKey(s.name, s.isPm);
  if (scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 55) { chatHistoryMemory.delete(key); return; }
  const box = scroll.getBoundingClientRect();
  const anchor = firstChatRowAt(list.children, box.top);
  if (!anchor?.id.startsWith('msg-')) return;
  chatHistoryMemory.delete(key);
  chatHistoryMemory.set(key, { id: anchor.id.slice(4), offset: anchor.getBoundingClientRect().top - box.top,
    next: s.next, limit: s.limit, time: Date.now() });
  if (chatHistoryMemory.size > 30) chatHistoryMemory.delete(chatHistoryMemory.keys().next().value);
}

function firstChatRowAt(children, top) {
  let low = 0, high = children.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (children[mid].getBoundingClientRect().bottom <= top) low = mid + 1; else high = mid;
  }
  return children[low];
}

function chatPositionKey(name, isPm) { return `${currentUser?.id || ''}:${isPm ? 'pm' : 'room'}:${name}`; }

function setRoomHistoryWindow(name = '', isPm = false) {
  hideChatDate();
  clearTimeout(roomHistoryWindow.timer);
  clearTimeout(roomHistoryWindow.readTimer);
  const memo = chatHistoryMemory.get(chatPositionKey(name, isPm));
  const limit = displayHistoryLimit(isPm);
  const anchor = memo && memo.limit === limit && Date.now() - memo.time < 6 * 3600_000 ? memo : null;
  roomHistoryWindow = { name, isPm, limit, next: anchor?.next || null, anchor,
    pending:null,timer:null,painting:false,pinBottom:false,hydrated:false,seekUnread:false,cancelPaint:false,resumePaint:null };
  renderRoomHistoryButton();
  return anchor;
}

function renderRoomHistoryButton() {
  const spinner = document.getElementById('chat-older');
  if (spinner) spinner.hidden = !roomHistoryWindow.pending;
}

window.loadOlderRoomMessages = () => {
  const s = roomHistoryWindow;
  /* اگر صفحه‌گیریِ درون‌حافظه‌ای قبلاً با پرش به آخرین پیام متوقف شده بود، از همان‌جا ادامه بده */
  if (s.resumePaint) {
    const rp = s.resumePaint; s.resumePaint = null;
    if (rp.gen === _renderGen) {
      s.cancelPaint = false; s.painting = true;
      requestAnimationFrame(rp.fn);
    }
    return;
  }
  if (!s.name || !s.next || s.pending || s.painting || !socket || socket.readyState !== WebSocket.OPEN) return;
  s.pending = s.next;
  send(s.isPm ? 'get-pm-history' : 'get-room-history', {
    [s.isPm ? 'withUsername' : 'roomId']: s.name, page: true, before: s.pending, ...(s.seekUnread ? { unread:true } : {})
  });
  renderRoomHistoryButton();
  s.timer = setTimeout(() => {
    if (roomHistoryWindow !== s) return;
    s.pending = null;
    s.seekUnread = false;
    if (s.jump) { s.jump = null; toast('دریافت پیام طول کشید؛ دوباره تلاش کنید','error'); }
    renderRoomHistoryButton();
  }, 8000);
};

function readRoomHistoryPage(data, isPm = false) {
  const s = roomHistoryWindow;
  if (!data.page) return false;
  if (s.isPm !== isPm || s.name !== (isPm ? data.withUsername : data.roomId)) return true;
  if (data.before && s.pending?.token !== data.before.token) return true;
  clearTimeout(s.timer);
  s.next = data.next || null;
  s.limit = data.limit || s.limit;
  s.pending = null;
  renderRoomHistoryButton();
  if (!data.before) { s.hydrated = true; return false; }
  const cache = isPm ? pmMessages : allMessages;
  const all = cache[s.name] || [];
  const ids = new Set(all.map(msg => msg.id));
  const older = (data.messages || []).filter(msg => !ids.has(msg.id));
  const messages = trimMsgList([...older, ...all], s.limit);
  cache[s.name] = messages;
  const list = document.getElementById('messages-list');
  const scroll = document.getElementById('messages-container');
  if (!list || !scroll) return true;
  if (s.seekUnread) {
    if (!findUnreadAnchor(messages,s)) renderMessages(messages,isPm);
    return true;
  }
  if (!older.length) { resolveChatJump(s); return true; }
  const index = new Map(messages.map(msg => [msg.id, msg]));
  const height = scroll.scrollHeight;
  _msgTarget = document.createDocumentFragment();
  try {
    for (const msg of older) if (index.has(msg.id)) addMessageToDOM(msg, isPm, index);
    list.prepend(_msgTarget);
  } finally { _msgTarget = null; }
  if (!isPm) updatePinned();
  scroll.scrollTop += scroll.scrollHeight - height;
  resolveChatJump(s);
  return true;
}

const chatDateFormat = new Intl.DateTimeFormat('fa-IR-u-ca-persian', { timeZone:'Asia/Tehran', day:'numeric', month:'long', year:'numeric' });
let chatDateFrame = 0, chatDateTimer;
function hideChatDate() {
  cancelAnimationFrame(chatDateFrame); chatDateFrame = 0; clearTimeout(chatDateTimer);
  const chip = document.getElementById('chat-date-float');
  if (chip) chip.hidden = true;
}

document.getElementById('messages-container')?.addEventListener('scroll', e => {
  const state = roomHistoryWindow;
  if (state.name && !state.searching && !state.seekUnread) {
    state.pinBottom = chatNearBottom();
    if (state.pinBottom) hideSctollBtn(); else showScrollBtn();
    if (e.target.scrollTop < 72 && !state.jump) window.loadOlderRoomMessages();
    queueChatRead();
  }
  if (chatDateFrame) return;
  const pane = e.target;
  chatDateFrame = requestAnimationFrame(() => {
    chatDateFrame = 0;
    const chip = document.getElementById('chat-date-float'), list = document.getElementById('messages-list');
    if (!chip || !list || !pane.clientHeight || !pane.closest('.chatroom-screen.active')) return;
    const top = pane.getBoundingClientRect().top;
    const row = firstChatRowAt(list.children, top + 1);
    const timestamp = Number(row?.dataset.sentAt);
    if (!timestamp) { chip.hidden = true; return; }
    const date = chatDateFormat.format(timestamp);
    if (chip.textContent !== date) chip.textContent = date;
    chip.style.top = (top - pane.closest('.chatroom-screen').getBoundingClientRect().top + 7) + 'px';
    chip.hidden = false;
    clearTimeout(chatDateTimer); chatDateTimer = setTimeout(hideChatDate, 1200);
  });
}, { passive: true });

if (typeof ResizeObserver === 'function') {
  const list = document.getElementById('messages-list');
  if (list) new ResizeObserver(() => {
    const s = roomHistoryWindow, pane = document.getElementById('messages-container');
    if (s.name && s.pinBottom && !s.searching && !s.seekUnread && !s.jump) pane.scrollTop = pane.scrollHeight;
  }).observe(list);
}
