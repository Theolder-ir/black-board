'use strict';

const crypto = require('crypto');
const path = require('path');
const fs = require('node:fs/promises');
const {createReadStream} = require('node:fs');
const {pipeline} = require('node:stream');
const {createBrotliDecompress} = require('node:zlib');
const {LIMITS} = require('../chat/limits');

const MAX_PAGE = 100;
const KINDS = ['text', 'sticker', 'image', 'voice', 'poll', 'gameroom'];

function messageCursor(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff ? id : 0;
}

module.exports = function registerWebK(app, {
  express, root, authMiddleware, q, visibleRoom, getUserByUsername, friendsWithPreviews,
  chatHistoryLimit, canPostOfficial, needsPhoneVerify, isBanned, chatPrefsFor, maskChannelAuthor,
  attachPolls, handleMessage, handlePM, revokeWebKSession, readRoomDirectory, submitReport, rateOk, issueWebKSession,
  isCreator = () => false, canCreateRoom = isCreator, createWebKRoom, isBroadcastRoom = id => id === 'official', mayEditRoom = () => false,
  isStaff = () => false, webkBotDirectory = async () => [], webkOnlineDirectory = () => [],
  webkRoomPresence = () => 0, webkMembership, roomRosterPage, refreshChannelMembership,
  messageIdentity = () => ({}), markRoomRead, handleEditMessage, handleDeleteMessage, handleReact, allowedReactions = () => []
}) {
  const directory = path.join(root, 'new');
  require('./webk-qr')(app, {q, rateOk, authMiddleware, issueWebKSession, isBanned});
  app.get('/game/new', (req, res, next) => req.path.endsWith('/') ? next() : res.redirect(308, '/game/new/'));
  app.get('/game/new/cdn-asset', async (req, res) => {
    const asset = req.query.path;
    if (typeof asset !== 'string' || asset.length > 512 ||
        !/^\/(?:cdn|uploads|sticker|gifts\/(?:originals|models|patterns))\/(?:[a-z0-9_%(),.' -]+\/)*[a-z0-9_%(),.' -]+\.(?:png|jpe?g|webp|gif|webm|mp4|m4v|mov|ogg|m4a|mp3|tgs)$/i.test(asset)) {
      return res.sendStatus(404);
    }
    let upstream;
    try {
      if (decodeURIComponent(asset).split('/').some(part => part === '.' || part === '..') || /%2f|%5c|%25/i.test(asset)) return res.sendStatus(404);
      upstream = await fetch('https://dl.black-board.ir' + asset, {redirect:'error', signal:AbortSignal.timeout(10000)});
      if (!upstream.ok || !upstream.body) return res.sendStatus(upstream.status === 404 ? 404 : 502);
      const type = upstream.headers.get('content-type')?.split(';')[0];
      if (!/^(?:image\/(?:jpeg|png|webp|gif)|audio\/(?:webm|ogg|mp4|mpeg)|video\/(?:webm|mp4|quicktime)|application\/(?:x-tgsticker|gzip|octet-stream))$/.test(type)) return res.sendStatus(415);
      const chunks = [];
      let size = 0;
      for await (const chunk of upstream.body) {
        size += chunk.byteLength;
        if (size > 8 * 1024 * 1024) return res.sendStatus(413);
        chunks.push(chunk);
      }
      res.set('Content-Type', type).set('Cache-Control', 'public, max-age=3600').send(Buffer.concat(chunks, size));
    } catch (error) {
      if (!res.headersSent) res.sendStatus(502);
    }
  });
  function assetHeaders(res, file) {
      const name = path.basename(file);
      if (/\.(?:html|zip)$/.test(name) || /^(?:sw-[\w-]+\.js|version)$/.test(name)) res.setHeader('Cache-Control', 'no-cache');
      else if (/-[A-Za-z0-9_-]{8}\.(?:js|css|wasm|woff2?|png|webp)$/.test(name)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      if (!/\.(?:html|js)$/.test(file)) return;
      res.setHeader('Content-Security-Policy', [
        "default-src 'self'", "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
        "style-src 'self' 'unsafe-inline'", "worker-src 'self' blob:",
        "connect-src 'self' blob: https://dl.black-board.ir wss://black-board.ir",
        "img-src 'self' data: blob: https://dl.black-board.ir", "media-src 'self' blob: https://dl.black-board.ir",
        "font-src 'self' data:", "frame-src 'self' blob:", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'self'"
      ].join('; '));
  }
  app.get('/game/new/:asset', async (req,res,next) => {
    const asset = req.params.asset;
    if (!/^[\w.-]+-[\w-]{8}\.(?:js|css)$/.test(asset) || asset.startsWith('sw-')) return next();
    res.vary('Accept-Encoding');
    const file = path.join(directory,asset);
    const brotli = req.acceptsEncodings('br','identity') === 'br';
    if (!brotli) {
      try { await fs.access(file); return next(); }
      catch (_) {} // Assets shipped only as Brotli still work in older browsers.
    }
    try { await fs.access(file + '.br'); }
    catch (_) { return next(); }
    assetHeaders(res,file);
    res.type(path.extname(file));
    if (brotli) {
      res.setHeader('Content-Encoding','br');
      return res.sendFile(file + '.br',{cacheControl:false},error => { if (error) next(error); });
    }
    if (req.method === 'HEAD') return res.end();
    pipeline(createReadStream(file + '.br'),createBrotliDecompress(),res,error => {
      if (error && !res.destroyed) next(error);
    });
  });
  app.use('/game/new/', express.static(directory,{setHeaders:assetHeaders}));

  // Web K sorts by numeric message ID and uses it for paging. Allocate the IDs in
  // chronological order from the retained game history, then keep them across reloads.
  let schema;
  function ensureSchema() {
    return schema ||= q(`CREATE TABLE IF NOT EXISTS webk_message_ids (
      mid INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      scope ENUM('room','pm') NOT NULL,
      game_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      UNIQUE KEY webk_game_id (scope,game_id)
    ) ENGINE=InnoDB`).then(async () => {
      const [column] = await q("SHOW FULL COLUMNS FROM webk_message_ids LIKE 'game_id'");
      const collation = column?.Collation;
      if (!/^[a-z0-9]+_[a-z0-9_]+$/i.test(collation || '')) throw new Error('Unexpected Web K ID collation');
      const charset = collation.split('_', 1)[0];
      // روی هاست قدیمی ستون دفتر utf8mb3 است و شناسهٔ پیام utf8mb4. تبدیل سمتِ پیام،
      // کلید (scope,game_id) را قابل استفاده نگه می‌دارد و شناسه‌های قبلی را حفظ می‌کند.
      return column => `CONVERT(${column} USING ${charset}) COLLATE ${collation}`;
    }).catch(error => { schema = undefined; throw error; });
  }

  async function conversation(user, {room, peer}) {
    if (typeof room === 'string' && peer == null && room !== 'staff_private') {
      const data = await visibleRoom(user, room);
      if (!data) return null;
      return {scope:'room', room, table:'chat_messages', where:'m.room_id=?', args:[room],
        limit:chatHistoryLimit(user, false), canPost:!!data.is_open && !needsPhoneVerify(user) && (!isBroadcastRoom(room) || canPostOfficial(user))};
    }
    if (room != null || typeof peer !== 'string' || !peer.length || peer.length > 40) return null;
    const other = await getUserByUsername(peer);
    if (!other) return null;
    const cutoff = Number((await chatPrefsFor(user.id))[other.id]?.hiddenUntil) || 0;
    return {scope:'pm', peer:other.username, table:'private_messages',
      where:'((m.from_user_id=? AND m.to_user_id=?) OR (m.from_user_id=? AND m.to_user_id=?))',
      args:[user.id, other.id, other.id, user.id], cutoff, limit:chatHistoryLimit(user, true)};
  }

  function visibleHistory(c) {
    return c.scope === 'pm'
      ? {where:`${c.where} AND m.created_at>?`, args:[...c.args, c.cutoff]}
      : {where:c.where, args:c.args};
  }

  async function indexMessages(c, group) {
    const gameId = await ensureSchema();
    const retained = group ? LIMITS.roomHistory : LIMITS.privateHistory;
    // The active chat also checks through HTTP. Most checks find that its last
    // message is already indexed and need only one indexed lookup.
    const [latest] = await q(`SELECT w.mid FROM (
      SELECT m.id FROM ${c.table} m WHERE ${c.where} AND m.deleted=0
      ORDER BY m.created_at DESC,m.id DESC LIMIT 1
    ) r LEFT JOIN webk_message_ids w ON w.scope=? AND w.game_id=${gameId('r.id')}`, [...c.args, c.scope]);
    if (!latest || latest.mid) return;
    // Separate the history read from the insert so concurrent boot requests do not
    // lock the same chat rows and message-ID table in opposite orders.
    const missing = await q(`SELECT r.id FROM (
      SELECT m.id,m.created_at FROM ${c.table} m WHERE ${c.where} AND m.deleted=0
      ORDER BY m.created_at DESC,m.id DESC LIMIT ${retained}
    ) r LEFT JOIN webk_message_ids w ON w.scope=? AND w.game_id=${gameId('r.id')}
      WHERE w.mid IS NULL ORDER BY r.created_at,r.id`, [...c.args, c.scope]);
    for (let i = 0; i < missing.length; i += 1000) {
      const batch = missing.slice(i, i + 1000);
      const sql = `INSERT IGNORE INTO webk_message_ids (scope,game_id) VALUES ${batch.map(() => '(?,?)').join(',')}`;
      const args = batch.flatMap(row => [c.scope,row.id]);
      for (let attempt = 0;; attempt++) {
        try { await q(sql, args); break; }
        catch (error) {
          if (attempt >= 2 || !['ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT'].includes(error.code)) throw error;
        }
      }
    }
  }

  const indexing = new Map();
  const previewQueue = new Map();
  let previewWorker = false;
  function indexKey(c, group) {
    const scope = group ? c.room : [c.args[0],c.args[1]].sort().join(':');
    return c.scope + ':' + scope;
  }
  async function ensureIndexed(c, group) {
    const key = indexKey(c, group);
    if (!indexing.has(key)) indexing.set(key, indexMessages(c, group).finally(() => indexing.delete(key)));
    await indexing.get(key);
  }

  function queuePreviews(entries) {
    for (const entry of entries) {
      if (previewQueue.size === 48) break;
      const key = indexKey(entry, entry.scope === 'room');
      if (!indexing.has(key)) previewQueue.set(key, entry);
    }
    if (previewWorker || !previewQueue.size) return;
    previewWorker = true;
    setImmediate(async () => {
      try {
        for (const [key,entry] of previewQueue) {
          try { await ensureIndexed(entry, entry.scope === 'room'); }
          catch (error) { console.error('webk preview indexing:', error.code || error.message); }
          previewQueue.delete(key);
        }
      } finally { previewWorker = false; }
    });
  }

  async function latestMessages(rooms) {
    if (!rooms.length) return [];
    const ids = rooms.map(room => room.id);
    return q(`SELECT r.id AS roomId,m.id,m.kind,m.created_at AS time,m.content,m.url,m.edited,
      m.user_id AS authorId,COALESCE(u.username,m.username) AS author,COALESCE(u.avatar,m.avatar) AS avatar,
       COALESCE(u.role,m.role) AS role,COALESCE(u.flags,m.flags) AS flags,u.custom_badge,u.custom_tag,u.custom_tag_color,u.badge_gift,u.badge_gift_serial
      FROM chat_rooms r JOIN chat_messages m ON m.id=(SELECT recent.id FROM chat_messages recent
        WHERE recent.room_id=r.id AND recent.deleted=0 ORDER BY recent.created_at DESC,recent.id DESC LIMIT 1)
      LEFT JOIN users u ON u.id=m.user_id AND m.username <> 'ربات رسمی بلک بورد'
      WHERE r.id IN (${ids.map(() => '?').join(',')})`, ids);
  }

  async function previewIds(scope, ids) {
    if (!ids.length) return new Map();
    await ensureSchema();
    const unique = [...new Set(ids)];
    const rows = await q(`SELECT game_id,mid FROM webk_message_ids WHERE scope=? AND game_id IN (${unique.map(() => '?').join(',')})`, [scope,...unique]);
    return new Map(rows.map(row => [row.game_id, Number(row.mid)]));
  }

  async function roomDialogs(user) {
    const directory = await readRoomDirectory(user);
    const rooms = directory.filter(room => room.isOpen && (!room.banned || isStaff(user)) && room.kind !== 'staff');
    const subscribed = rooms.some(room => webkMembership?.managed(room.id)) ? await webkMembership.roomIds(user.id) : new Set();
    const roomRows = await latestMessages(rooms);
    const latestByRoom = new Map(roomRows.map(row => [row.roomId, row]));
    const entries = [];
    for (const room of rooms) {
      room.canPost = !needsPhoneVerify(user) && (!isBroadcastRoom(room.id) || canPostOfficial(user));
      room.canManage = !!mayEditRoom(user,room.id);
      room.canLeave = !!webkMembership?.managed(room.id) && !isCreator(user);
      room.joined = !room.canLeave || subscribed.has(room.id);
      const row = latestByRoom.get(room.id);
      if (!row) continue;
      entries.push({scope:'room', owner:room, room:room.id, table:'chat_messages', where:'m.room_id=?', args:[room.id],
        message:publicSender({id:row.id,roomId:room.id,authorId:row.authorId,author:row.author,avatar:row.avatar,
          content:row.content,url:row.url,edited:!!row.edited,time:Number(row.time),kind:KINDS[row.kind] || 'text',identity:messageIdentity(row)},room.id)});
    }
    const mapped = await attachPreviews('room', entries, rooms.map(room => room.attention?.id).filter(Boolean));
    for (const room of rooms) room.readMid = mapped.get(room.attention?.id) || 0;
    return rooms;
  }

  async function privateDialogs(user) {
    const [{friends, hidden}, bots] = await Promise.all([friendsWithPreviews(user, true, true),webkBotDirectory()]);
    const peers = friends.filter(peer => (peer.lastMessage || peer.pinned || peer.isBot) &&
      (!Object.hasOwn(hidden, peer.username) || peer.lastMessage?.created_at > hidden[peer.username]));
    for (const bot of bots) {
      const entry = peers.find(peer => peer.id === bot.id);
      if (entry) entry.isBot = true;
      else if (!Object.hasOwn(hidden, bot.username)) peers.push(bot);
    }
    peers.sort((a,b) => Number(!!b.pinned)-Number(!!a.pinned) ||
      (a.pinned && b.pinned ? (b.pinnedAt || 0)-(a.pinnedAt || 0) : 0) ||
      (b.lastMessage?.created_at || 0)-(a.lastMessage?.created_at || 0) || a.username.localeCompare(b.username));
    const entries = [];
    for (const peer of peers) {
      const preview = peer.lastMessage;
      if (!preview?.id) continue;
      entries.push({scope:'pm', owner:peer, table:'private_messages',
        where:'((m.from_user_id=? AND m.to_user_id=?) OR (m.from_user_id=? AND m.to_user_id=?))', args:[user.id,peer.id,peer.id,user.id],
        message:{id:preview.id,authorId:preview.from_user_id,author:preview.from_username,avatar:preview.avatar,
           content:preview.content,url:preview.url,kind:preview.kind,time:preview.created_at,edited:preview.edited,isRead:preview.isRead,identity:preview.identity}});
    }
    await attachPreviews('pm', entries);
    return {peers, friends:friends.filter(peer => peer.isFriend).map(({id, username, avatar}) => ({id, username, avatar}))};
  }

  async function attachPreviews(scope, entries, readIds = []) {
    // تب‌ها منتظر شماره‌گذاری تاریخچهٔ همهٔ گفتگوها نمی‌مانند.
    const mapped = await previewIds(scope, [...entries.map(entry => entry.message.id), ...readIds]);
    queuePreviews(entries.filter(entry => !mapped.has(entry.message.id)));
    for (const entry of entries) {
      const mid = mapped.get(entry.message.id);
      if (mid) entry.owner.preview = {...entry.message, mid};
      else {
        entry.owner.previewPending = true;
        // A real preview is still available before the retained history has numeric IDs.
        entry.owner.preview = {...entry.message,mid:0};
      }
    }
    return mapped;
  }

  function publicSender(message,room) {
    if (!room) return message;
    const masked = maskChannelAuthor({userId:message.authorId,username:message.author,avatar:message.avatar},room);
    // Staff-issued notices may store the actor's ID for auditing. That ID is not
    // the notice's public sender and must never be paired with the bot's name.
    if (room !== 'official' && isBroadcastRoom(room) && !masked.bot) {
      return {...message,authorId:null,author:'',avatar:'',identity:undefined};
    }
    if (!masked.bot && room !== 'official') return message;
    return {...message,authorId:null,author:masked.username,avatar:masked.avatar,bot:!!masked.bot,identity:undefined};
  }

  async function messages(c, user, {limit = 1, offset = 0, at, mid, newer = false} = {}) {
    const group = c.scope === 'room';
    // Existing pages and numeric lookups already have an ID anchor. A just-sent
    // message can arrive during a coalesced index pass, so retry the indexing once.
    const gameId = await ensureSchema();
    const visible = visibleHistory(c);
    const eligible = `${visible.where} AND m.deleted=0`;
    const direct = !at && !mid && !offset;
    const latest = `SELECT m.id FROM ${c.table} m WHERE ${eligible} ORDER BY m.created_at DESC,m.id DESC LIMIT ${direct ? limit : c.limit}`;
    const fromId = group ? 'm.user_id' : 'm.from_user_id';
    const author = group ? 'm.username' : 'm.from_username';
    const condition = at ? ' WHERE t.id=?' : mid ? ' WHERE w.mid=?' : offset ? ` WHERE w.mid${newer ? '>' : '<'}?` : '';
    const order = newer ? 'ASC' : 'DESC';
    // پیمایش باید از پنجرهٔ محدود همان گفتگو شروع شود؛ مرتب‌سازی روی کل دفتر شناسه‌ها اتاق شلوغ را از پاسخ می‌اندازد.
    const page = `SELECT t.id,w.mid FROM (${latest}) t STRAIGHT_JOIN webk_message_ids w ON w.scope=? AND w.game_id=${gameId('t.id')}
      ${condition} ORDER BY w.mid ${order} LIMIT ${limit}`;
    const read = () => q(`SELECT m.id,pg.mid,p.mid AS replyMid,${fromId} AS authorId,
      COALESCE(u.username,${author}) AS author, COALESCE(u.avatar,m.avatar) AS avatar,
       COALESCE(u.role,${group ? 'm.role' : '0'}) AS role,COALESCE(u.flags,m.flags) AS flags,u.custom_badge,u.custom_tag,u.custom_tag_color,u.badge_gift,u.badge_gift_serial,
      m.kind,m.content,m.url,m.created_at AS time,m.edited,${group ? '0' : 'm.is_read'} AS readFlag
       FROM (${page}) pg STRAIGHT_JOIN ${c.table} m ON m.id=pg.id
       LEFT JOIN webk_message_ids p ON p.scope='${c.scope}' AND p.game_id=${gameId('m.reply_to')}
      LEFT JOIN users u ON u.id=${fromId}${group ? " AND m.username <> 'ربات رسمی بلک بورد'" : ''}
       ORDER BY pg.mid ${order}`,
    [...visible.args, c.scope, ...(at || mid || offset ? [at || mid || offset] : [])]);
    // A latest page must not silently return an older snapshot when indexing failed.
    if (!at && !mid && (!offset || newer)) await ensureIndexed(c, group);
    let rows = await read();
    if (at && !rows.length) {
      await ensureIndexed(c, group);
      rows = await read();
      // A concurrent pass may have taken its snapshot before this message was committed.
      if (!rows.length) {
        await ensureIndexed(c, group);
        rows = await read();
      }
    }
    const out = rows.map(row => publicSender({
      id:row.id, mid:row.mid, replyMid:row.replyMid, roomId:c.room,
      authorId:row.authorId, author:row.author, avatar:row.avatar,
      kind:KINDS[row.kind] || 'text', content:row.content, url:row.url, time:Number(row.time),
       edited:!!row.edited, isRead:!!row.readFlag,identity:messageIdentity(row)
    },c.room));
    if (handleReact && out.length) {
      const byId = new Map(out.map(message=>[message.id,message]));
      const counts = await q(`SELECT msg_id,emoji,COUNT(*) AS n,MAX(user_id=?) AS mine FROM message_reactions
        WHERE msg_id IN (${out.map(()=>'?').join(',')}) GROUP BY msg_id,emoji`,[user.id,...byId.keys()]);
      for (const row of counts) {
        const message = byId.get(row.msg_id);
        if (!message || !allowedReactions().includes(row.emoji)) continue;
        (message.reactions ||= {})[row.emoji] = Number(row.n);
        if (Number(row.mine)) message.myReaction = row.emoji;
      }
    }
    if (out.some(message => message.kind === 'poll')) await attachPolls(out, user.id);
    return out;
  }

  const api = express.Router();
  api.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!/^Bearer [^\s]+$/.test(req.get('authorization') || '')) return res.sendStatus(401);
    Promise.resolve(authMiddleware(req, res, next)).catch(next);
  });
  api.use((req, res, next) => isBanned(req.user) ? res.sendStatus(403) : next());

  function route(action) {
    return async (req, res) => {
      try { await action(req, res); }
      catch (error) {
        console.error('webk:', req.method, req.path, error.code || error.message);
        res.status(503).json({success:false, error:'دریافت اطلاعات موقتاً ناموفق بود. دوباره تلاش کنید.'});
      }
    };
  }

  api.get('/private', route(async (req, res) => {
    const peers = await friendsWithPreviews(req.user);
    res.json({success:true, peers});
  }));

  api.get('/profile-friends',route(async (req,res) => {
    if (!rateOk('webk-profile-friends:'+req.user.id,30,60_000)) return res.sendStatus(429);
    const name = req.query.peer;
    if (typeof name !== 'string' || !name || name.length > 40) return res.sendStatus(400);
    const other = await getUserByUsername(name);
    if (!other || isBanned(other)) return res.sendStatus(404);
    if (other.id !== req.user.id) {
      const [friend] = await q('SELECT 1 FROM friends WHERE user_id=? AND friend_id=? LIMIT 1',[other.id,req.user.id]);
      const [blocked] = await q('SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?) LIMIT 1',
        [other.id,req.user.id,req.user.id,other.id]);
      if (!friend || blocked) return res.json({success:true,members:[]});
    }
    const rows = await q(`SELECT u.id,u.username,u.avatar,u.role,u.flags,u.custom_badge,u.custom_tag,u.custom_tag_color,u.badge_gift,u.badge_gift_serial
      FROM friends f JOIN users u ON u.id=f.friend_id WHERE f.user_id=?
        AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id=? AND b.blocked_id=u.id) OR (b.blocked_id=? AND b.blocker_id=u.id))
      ORDER BY f.created_at DESC,u.id LIMIT 3000`,[other.id,req.user.id,req.user.id]);
    res.json({success:true,members:rows.map(row=>({id:row.id,username:row.username,avatar:row.avatar,...messageIdentity(row)}))});
  }));

  api.post('/reaction',route(async (req,res) => {
    if (!rateOk('webk-reaction:'+req.user.id,30,60_000)) return res.sendStatus(429);
    const {mid,emoji} = req.body || {};
    const numeric = messageCursor(mid);
    const list = allowedReactions();
    if (!numeric || typeof emoji !== 'string' || emoji && !list.includes(emoji)) return res.sendStatus(400);
    const chat = await conversation(req.user,req.body);
    if (!chat) return res.sendStatus(404);
    const [message] = await messages(chat,req.user,{mid:numeric});
    if (!message) return res.sendStatus(404);
    const saved = await handleReact({readyState:1,send(){}},req.user,{messageId:message.id,emoji:list.indexOf(emoji)},true);
    if (!saved) return res.sendStatus(403);
    res.json({success:true,reactions:saved.counts,myReaction:saved.emoji});
  }));

  api.get('/dialogs', route(async (req, res) => {
    const {section} = req.query;
    if (section !== undefined && !['rooms','private'].includes(section)) return res.sendStatus(400);
    if (!rateOk('webk-dialogs:' + req.user.id + ':' + (section || 'all'), 45, 60_000)) return res.sendStatus(429);
    const [rooms, privateList] = await Promise.all([
      section === 'private' ? undefined : roomDialogs(req.user),
      section === 'rooms' ? undefined : privateDialogs(req.user)
    ]);
    res.json({success:true, rooms, ...privateList, canCreate:canCreateRoom(req.user)});
  }));

  api.get('/rooms/public/online',route(async (req,res)=>{
    if (!isStaff(req.user)) return res.sendStatus(403);
    if (!rateOk('webk-online:'+req.user.id,20,60_000)) return res.sendStatus(429);
    res.json({success:true,members:webkOnlineDirectory()});
  }));

  api.get('/rooms/:room/presence',route(async (req,res)=>{
    const {room} = req.params;
    if (room === 'staff_private' || !await visibleRoom(req.user, room)) return res.sendStatus(404);
    if (!rateOk('webk-presence:'+req.user.id,60,60_000)) return res.sendStatus(429);
    res.json({success:true,total:webkRoomPresence(room),members:[]});
  }));

  api.get('/rooms/:room/members',route(async (req,res) => {
    if (!isStaff(req.user)) return res.sendStatus(403);
    if (!rateOk('webk-roster:'+req.user.id,60,60_000)) return res.sendStatus(429);
    const {room} = req.params;
    if (room === 'staff_private' || !await visibleRoom(req.user,room)) return res.sendStatus(404);
    const limit = Math.min(100,Math.max(1,parseInt(req.query.limit) || 50));
    const offset = Math.min(100000,Math.max(0,parseInt(req.query.offset) || 0));
    const filter = req.query.filter;
    const search = typeof req.query.q === 'string' ? req.query.q.trim().slice(0,40) : '';
    const data = await roomRosterPage(req.user,room,{limit,offset,search,admins:filter === 'admins',removed:filter === 'removed'});
    res.set('Cache-Control','private, no-store').json({success:true,...data});
  }));

  api.post('/rooms/:room/membership',route(async (req,res) => {
    const {room} = req.params;
    const joined = req.body?.joined;
    if (typeof joined !== 'boolean') return res.sendStatus(400);
    if (!webkMembership?.managed(room) || !(await visibleRoom(req.user,room))?.is_open) return res.sendStatus(404);
    if (isBanned(req.user) || needsPhoneVerify(req.user) || !joined && isCreator(req.user)) return res.sendStatus(403);
    if (!rateOk('webk-channel-membership:'+req.user.id,20,60_000)) return res.sendStatus(429);
    await webkMembership.set(room,req.user.id,joined);
    refreshChannelMembership(req.user);
    res.json({success:true,joined,membersCount:await webkMembership.count(room)});
  }));

  api.post('/rooms', route(async (req,res) => {
    if (!canCreateRoom(req.user)) return res.sendStatus(403);
    if (!rateOk('webk-create:'+req.user.id,5,60_000)) return res.sendStatus(429);
    const {title,about,broadcast} = req.body || {};
    if (typeof title !== 'string' || !title.trim() || title.length > 60 || typeof broadcast !== 'boolean') return res.sendStatus(400);
    const room = await createWebKRoom(req.user,{title,about,broadcast});
    if (!room) return res.sendStatus(503);
    res.status(201).json({success:true,room});
  }));

  api.post('/report', route(async (req, res) => {
    const {type,reason,details} = req.body || {};
    if (!['user','avatar','message'].includes(type) || !['spam','insult','adult','harass','violence','other'].includes(reason)) return res.sendStatus(400);
    const body = {type,reason,details:typeof details === 'string' ? details.slice(0,300) : ''};
    const c = await conversation(req.user,req.body);
    if (!c) return res.sendStatus(404);
    if (type === 'message') {
      const mid = messageCursor(req.body.mid);
      if (!mid) return res.sendStatus(400);
      const [target] = await messages(c,req.user,{mid});
      if (!target || target.authorId === req.user.id) return res.sendStatus(404);
      body.targetMessageId = target.id;
    } else if (c.peer) {
      if (c.peer === req.user.username) return res.sendStatus(400);
      body.targetUsername = c.peer;
    } else {
      body.targetContent = `${type === 'avatar' ? 'Room avatar' : 'Room'}: ${c.room}`;
    }
    req.body = body;
    return submitReport(req,res);
  }));

  api.post('/logout', route(async (req, res) => {
    await revokeWebKSession(req.user.id, req._currentTokenHash);
    res.json({success:true});
  }));

  // ورودِ New توکنِ مستقل دارد؛ بخش‌های همان بازی باید با حسابِ انتخاب‌شده باز شوند.
  api.post('/game-session', route(async (req, res) => {
    res.cookie('bb_token', req.get('authorization').slice(7), {
      httpOnly:false, secure:!!req.secure, sameSite:'lax', path:'/', maxAge:30 * 86400_000
    });
    res.json({success:true});
  }));

  api.get('/history', route(async (req, res) => {
    const c = await conversation(req.user, req.query);
    if (!c) return res.sendStatus(404);
    const limit = Math.min(MAX_PAGE, Math.max(1, Math.floor(Number(req.query.limit)) || 1));
    const offset = messageCursor(req.query.offset);
    const mid = messageCursor(req.query.mid);
    const at = typeof req.query.id === 'string' && /^[a-f0-9]{32}$/i.test(req.query.id) ? req.query.id : undefined;
    const list = await messages(c, req.user, {limit:limit + 1, offset, mid, at, newer:req.query.newer === '1'});
    const page = list.slice(0,limit);
    if (at || mid || req.query.newer === '1' || req.query.sync === '1') {
      return res.json({success:true, messages:page, hasMore:list.length > limit, canPost:c.canPost});
    }
    const visible = visibleHistory(c);
    const gameId = await ensureSchema();
    const top = page.reduce((value,row) => Math.max(value,Number(row.mid)),0);
    const [position] = await q(`SELECT COUNT(*) AS total,COALESCE(SUM(w.mid>?),0) AS position FROM (
      SELECT m.id FROM ${c.table} m WHERE ${visible.where} AND m.deleted=0
      ORDER BY m.created_at DESC,m.id DESC LIMIT ${c.limit}
    ) t STRAIGHT_JOIN webk_message_ids w ON w.game_id=${gameId('t.id')} AND w.scope=?`, [top,...visible.args,c.scope]);
    res.json({success:true, messages:page, hasMore:list.length > limit, canPost:c.canPost,
      count:Number(position?.total) || page.length, offset:Number(position?.position) || 0});
  }));

  api.post('/read', route(async (req, res) => {
    const c = await conversation(req.user, req.body || {});
    const mid = messageCursor(req.body?.mid);
    if (!c?.room || !mid) return res.sendStatus(400);
    const [message] = await messages(c, req.user, {mid});
    if (!message) return res.sendStatus(404);
    const attention = await markRoomRead(req.user, c.room, message.id);
    res.json({success:true, attention});
  }));

  api.post('/edit', route(async (req, res) => {
    if (!rateOk('webk-edit:' + req.user.id, 30, 60_000)) return res.sendStatus(429);
    const {mid, text} = req.body || {};
    const c = await conversation(req.user, req.body || {});
    if (!c || !messageCursor(mid) || typeof text !== 'string' || !text.trim() || text.length > LIMITS.message) return res.sendStatus(400);
    const [target] = await messages(c, req.user, {mid});
    if (!target) return res.sendStatus(404);
    if (!await handleEditMessage(null, req.user, {messageId:target.id, newText:text, isPm:!c.room})) return res.sendStatus(403);
    const [message] = await messages(c, req.user, {mid});
    if (!message) return res.sendStatus(404);
    res.json({success:true, message});
  }));

  api.post('/delete', route(async (req, res) => {
    if (!rateOk('webk-delete:' + req.user.id, 12, 60_000)) return res.sendStatus(429);
    const {ids} = req.body || {};
    const c = await conversation(req.user, req.body || {});
    if (!c || !Array.isArray(ids) || !ids.length || ids.length > 100 || !ids.every(messageCursor)) return res.sendStatus(400);
    const removed = [];
    for (const mid of new Set(ids)) {
      const [target] = await messages(c, req.user, {mid});
      if (target && await handleDeleteMessage(null, req.user, {messageId:target.id, isPm:!c.room})) removed.push(mid);
    }
    if (!removed.length) return res.sendStatus(403);
    res.json({success:true, removed});
  }));

  api.post('/message', route(async (req, res) => {
    const input = req.body || {};
    const c = await conversation(req.user, input);
    if (!c) return res.sendStatus(404);
    if (c.canPost === false) return res.sendStatus(403);
    const sticker = typeof input.sticker === 'string' && /^(?:https:\/\/dl\.black-board\.ir)?\/stickers?\/[a-z0-9_%.\/-]+\.(?:webp|webm|gif|png|jpe?g|tgs)$/i.test(input.sticker) && !/(?:\.\.|%2e|%2f|%5c)/i.test(input.sticker) ? input.sticker : '';
    if (typeof input.text !== 'string' || (!sticker && !input.text.trim()) || input.text.length > 5000 ||
        (input.sticker && !sticker) ||
        typeof input.randomId !== 'string' || !/^-?\d{1,20}$/.test(input.randomId)) return res.sendStatus(400);
    // Reuse the game's sending path so rate limits, blocks and broadcasts apply.
    const id = crypto.createHash('sha256').update(JSON.stringify([
      'webk', req.user.id, c.room || c.peer, c.scope, input.randomId
    ])).digest('hex').slice(0, 32);
    const wasSent = await q(`SELECT 1 FROM ${c.table} WHERE id=?`, [id]);
    if (!wasSent.length) {
      let replyTo;
      if (Number.isInteger(input.replyMid) && input.replyMid > 0) {
        const gameId = await ensureSchema();
        const visible = visibleHistory(c);
        const [parent] = await q(`SELECT m.id FROM ${c.table} m JOIN webk_message_ids w ON w.game_id=${gameId('m.id')} AND w.scope=?
          WHERE ${visible.where} AND m.deleted=0 AND w.mid=?`, [c.scope, ...visible.args, input.replyMid]);
        if (!parent) return res.sendStatus(400);
        replyTo = parent.id;
      }
      let reason;
      const sink = {readyState:1, send(raw) {
        const packet = JSON.parse(raw);
        reason ||= packet.payload?.msg || packet.payload?.reason;
      }};
      const draft = {text:input.text, roomId:c.room, toUsername:c.peer, replyTo, ...(sticker ? {kind:'sticker',url:sticker} : {})};
      const sender = c.scope === 'room' ? handleMessage : handlePM;
      const sent = await sender(sink, req.user, draft, {id}).catch(error => {
        if (error.code === 'ER_DUP_ENTRY') return id;
        throw error;
      });
      if (!sent) return res.status(403).json({success:false, error:reason || 'The game refused this message.'});
    }
    const [message] = await messages(c, req.user, {at:id});
    if (!message) return res.sendStatus(409);
    res.json({success:true, message});
  }));

  app.use('/api/webk', api);
};
