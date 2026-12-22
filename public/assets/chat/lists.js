const chatListLoads = new Map();
let chatListsAccount = '', publicRoomPreview = null, chatPrivateListDirty = true, chatListMembershipReady = false;

function connectChatLists(account) {
  chatListLoads.clear();
  if (account === chatListsAccount) return;
  chatListsAccount = account;
  friends = [];
  friendRequests = [];
  staffList = [];
  staffDir = null;
  ROOMS = [];
  publicRoomPreview = null;
  chatPrivateListDirty = true;
  chatListMembershipReady = false;
  for (const name of Object.keys(_hiddenChats)) delete _hiddenChats[name];
  _pinLimit = 3;
  for (const id of ['private-chats-list', 'staff-list', 'staff-dir-list', 'friend-requests-list', 'custom-rooms-wrap', 'province-rooms-wrap']) $(id)?.replaceChildren();
  updateRequestsBadge();
}

function invalidateChatList(section) { chatListLoads.delete(section); }

function chatListReady(section) { return chatListLoads.get(section)?.loaded === true; }

/* رفت‌وبرگشت بین تب‌ها یک درخواست مشترک دارد؛ پاسخِ یک نشستِ قبلی نباید فهرست حساب تازه را عوض کند. */
function queueChatList(section, read, maxAge = 120_000) {
  const token = authToken;
  if (!token || !currentUser) return Promise.resolve(false);
  let entry = chatListLoads.get(section);
  if (!entry || entry.token !== token) {
    entry = { token, loaded: false, at: 0, pending: null };
    chatListLoads.set(section, entry);
  }
  if (entry.pending) return entry.pending;
  if (entry.loaded && Date.now() - entry.at < maxAge) return Promise.resolve(true);
  const stillCurrent = () => authToken === token && currentUser && chatListLoads.get(section) === entry;
  entry.pending = Promise.resolve().then(() => read(token)).then(apply => {
    if (!stillCurrent() || !apply) return false;
    entry.loaded = true;
    try { apply(); }
    catch (error) { entry.loaded = false; throw error; }
    entry.at = Date.now();
    return true;
  }).catch(() => false).finally(() => { entry.pending = null; });
  return entry.pending;
}

async function readChatList(path, token) {
  const response = await fetch(path, { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' });
  const data = await response.json();
  if (!response.ok || !data.success) throw new Error('Chat list unavailable');
  return data;
}

function chatListTime(message) {
  const value = message?.created_at || message?.time;
  return Number(value) || Date.parse(value) || 0;
}

function chatFolderVisible() {
  return currentPage === 'chats' && !chatState.inChatroom && $('chat-tab-chats')?.style.display !== 'none';
}

function privateChatListVisible() { return chatFolderVisible() && _chatSub !== 'rooms'; }

function refreshVisibleChatLists() {
  if ($('chat-requests-dialog')?.open) loadFriendRequests();
  if (!chatFolderVisible() || document.hidden) return;
  if (_chatSub !== 'pv') loadRooms();
  if (_chatSub !== 'rooms') {
    const list = $('private-chats-list');
    if (chatListReady('private') && chatPrivateListDirty) updatePrivateChatsList();
    if (list && !list.firstElementChild) list.innerHTML = '<div class="channel-empty">در حال بارگذاری…</div>';
    loadPmPreviews().then(ok => {
      if (!ok && privateChatListVisible() && !chatListReady('private') && list && !list.querySelector('.chat-list-row')) {
        list.innerHTML = '<button type="button" class="fr-bulk-btn" onclick="refreshVisibleChatLists()">دریافت پیوی‌ها ناموفق بود؛ دوباره تلاش کن</button>';
      }
    });
    loadStaffDirectory();
  }
  queueChatList('stories', async () => {
    await window.BBFriendStories?.refresh();
    return () => {};
  }, 180_000);
}

let _lastVisibleChatListRefresh = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  const now = Date.now();
  if (now - _lastVisibleChatListRefresh < 30_000) return;
  _lastVisibleChatListRefresh = now;
  refreshVisibleChatLists();
});

function loadRooms(force = false) {
  if (force) invalidateChatList('rooms');
  return queueChatList('rooms', async token => {
    const data = await readChatList('/api/rooms?preview=1', token);
    if (!Array.isArray(data.rooms)) return null;
    return () => {
      publicRoomPreview = data.publicPreview || null;
      applyRoomDirectory(data.rooms);
      updatePublicLastMsg();
    };
  }, 180_000);
}

function loadPmPreviews() {
  return queueChatList('private', async token => {
    const before = new Map(friends.map(f => [f.username, { message: f.lastMessage, unread: f.unread, member: !f.isPmContact }]));
    const hiddenBefore = { ..._hiddenChats };
    const data = await readChatList('/api/chat-list/private', token);
    if (!Array.isArray(data.friends)) return null;
    return () => {
      const live = new Map(friends.map(f => [f.username, f]));
      const result = [];
      for (const row of data.friends) {
        const local = live.get(row.username), previous = before.get(row.username);
        live.delete(row.username);
        if (!local && previous) continue;
        if (local && local.lastMessage !== previous?.message && chatListTime(local.lastMessage) >= chatListTime(row.lastMessage)) row.lastMessage = local.lastMessage;
        if (local && local.unread !== previous?.unread) row.unread = local.unread;
        if (local && previous && (!local.isPmContact) !== previous.member) row.isPmContact = local.isPmContact;
        if (chatState.inChatroom && chatState.type === 'pm' && chatState.partner === row.username) row.unread = 0;
        result.push(row);
      }
      for (const local of live.values()) {
        const previous = before.get(local.username);
        if (!previous || local.lastMessage !== previous.message || (!local.isPmContact) !== previous.member) result.push(local);
      }
      for (const name of new Set([...Object.keys(hiddenBefore), ...Object.keys(data.hidden || {})])) {
        if (hiddenBefore[name] !== _hiddenChats[name]) continue;
        if (Object.hasOwn(data.hidden || {}, name)) _hiddenChats[name] = data.hidden[name];
        else delete _hiddenChats[name];
      }
      friends = result;
      chatListMembershipReady = true;
      _pinLimit = Number(data.pinLimit) || _pinLimit;
      updatePrivateChatsList();
      updateChatNavBadge();
      updateChatFriendCount();
    };
  }, 120_000);
}

function updateChatFriendCount() {
  const count = $('st-friends');
  if (count) count.textContent = faNum(friendCount());
}

function loadFriendRequests() {
  return queueChatList('requests', async token => {
    const before = new Set(friendRequests.map(r => r.id));
    const data = await readChatList('/api/chat-list/requests', token);
    if (!Array.isArray(data.requests)) return null;
    return () => {
      const live = new Map(friendRequests.map(r => [r.id, r]));
      friendRequests = data.requests.filter(r => !before.has(r.id) || live.has(r.id));
      const ids = new Set(friendRequests.map(r => r.id));
      for (const req of live.values()) if (!before.has(req.id) && !ids.has(req.id)) friendRequests.push(req);
      updateRequestsBadge();
      renderFriendRequests();
    };
  }, 60_000);
}

function loadStaffDirectory(force = false) {
  if (force) invalidateChatList('staff');
  return queueChatList('staff', async token => {
    const data = await readChatList('/api/staff-directory', token);
    return () => {
      staffDir = data;
      staffList = (data.staff || []).filter(u => u.role === 'support' || u.role === 'moderator')
        .map(u => ({ ...u, staff_code: u.code }));
      renderStaffDir();
      if (privateChatListVisible()) renderStaffOnList();
    };
  }, 600_000);
}

function applyChatListSummary(summary) {
  if (!chatListReady('private') && Array.isArray(summary.members) && Array.isArray(summary.unread)) {
    const byName = new Map(friends.map(f => [f.username, { ...f, isPmContact: true }]));
    for (const user of summary.members || []) byName.set(user.username, { ...byName.get(user.username), ...user, isPmContact: false });
    const unread = new Map((summary.unread || []).map(item => [item.partner, Number(item.c) || 0]));
    for (const name of unread.keys()) if (!byName.has(name)) byName.set(name, { username: name, isPmContact: true });
    for (const f of byName.values()) {
      if (chatState.inChatroom && chatState.type === 'pm' && chatState.partner === f.username) f.unread = 0;
      else if (chatListTime(f.lastMessage) <= summary.at) f.unread = unread.get(f.username) || 0;
      else f.unread = Math.max(Number(f.unread) || 0, unread.get(f.username) || 0);
    }
    friends = [...byName.values()];
    chatListMembershipReady = true;
    updateChatFriendCount();
  }
  if (!chatListReady('requests') && Array.isArray(summary.requests)) {
    const detail = new Map(friendRequests.map(r => [r.id, r]));
    friendRequests = (summary.requests || []).map(r => ({ ...detail.get(r.id), ...r }));
    updateRequestsBadge();
  }
  if (!chatListReady('rooms') && summary.rooms) {
    const rooms = summary.rooms || {};
    for (const id of groupAttention.keys()) if (!Object.hasOwn(rooms,id)) groupAttention.delete(id);
    for (const [id, attention] of Object.entries(rooms)) groupReceipt(id, attention, false);
  }
  paintGroupUnread();
}
