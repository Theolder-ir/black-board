'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { mediaExtension, storageFull } = require('./media');
const DAY = 86_400_000, MAX = 30 * 1024 * 1024, DAILY_LIMIT = 3;
const types = { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', webm: 'video/webm', mp4: 'video/mp4', mov: 'video/quicktime' };
const pattern = /^[a-f0-9]{32}$/;
const FRIENDS = 'friend_stories', CONVERSATION = 'conversation_stories';

function format(bytes) {
  const image = mediaExtension(bytes, 'image');
  if (image) return image;
  if (!Buffer.isBuffer(bytes) || bytes.length < 32) return '';
  if (bytes.readUInt32BE(0) === 0x1a45dfa3 && bytes.subarray(0, 128).includes('webm') &&
    /V_(VP8|VP9|AV1)/.test(bytes.subarray(0, 16384).toString('latin1')) && bytes.includes(Buffer.from('1f43b675', 'hex'))) return 'webm';
  if (mediaExtension(bytes, 'voice') === 'm4a' && bytes.includes(Buffer.from('vide'))) {
    return bytes.toString('ascii', 8, 12) === 'qt  ' ? 'mov' : 'mp4';
  }
  return '';
}

function registerFriendStories({ app, raw, json, parts, q, pool, auth, canPublish, isPremium, isBlocked, resolveChat, rate, dir, publicRoot, sendReply, share, report,
  mayModerate = () => false, moderationTarget, logRemoval, now = Date.now }) {
  let boot, uploads = 0, timer, bootRetryAt = 0, bootFails = 0, bootWarnAt = 0;
  let fileStorage = true;
  const tables = resolveChat ? [FRIENDS, CONVERSATION] : [FRIENDS];
  /* اگر اسکیمای استوری ساخته نشود (دیتابیس قفل یا در دسترس نباشد) هر درخواست دوباره
     ۴ CREATE TABLE و چند ALTER می‌فرستاد و لاگ خطا را پر می‌کرد. حالا با backoff نمایی
     (۳۰ ثانیه تا ۵ دقیقه) و حداکثر یک لاگ در دقیقه دوباره تلاش می‌شود. */
  const ready = () => {
    if (boot) return boot;
    const at = now();
    if (bootRetryAt && at < bootRetryAt) return Promise.reject(Object.assign(new Error('Stories temporarily unavailable'), { code: 'ER_STORY_BACKOFF' }));
    boot = (async () => {
    try { await fs.mkdir(dir, { recursive: true, mode: 0o700 }); fileStorage = true; }
    catch (error) { if (!storageFull(error)) throw error; fileStorage = false; }
    if (publicRoot && fileStorage) {
      const parent = await fs.realpath(publicRoot), actual = await fs.realpath(dir);
      const relative = path.relative(parent, actual);
      if (!relative || !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) {
        throw Error('Story storage must be outside the public directory');
      }
    }
    await q(`CREATE TABLE IF NOT EXISTS friend_stories (
      id CHAR(32) PRIMARY KEY, owner_id CHAR(32) NOT NULL, ext VARCHAR(4) NOT NULL,
      created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, deleted TINYINT UNSIGNED NOT NULL DEFAULT 0,
      protected_capture TINYINT UNSIGNED NOT NULL DEFAULT 0,
      INDEX story_expiry(expires_at), INDEX story_owner_created(owner_id,created_at), INDEX story_cleanup(deleted,expires_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=ascii`);
    await q(`CREATE TABLE IF NOT EXISTS friend_story_views (
      story_id CHAR(32) NOT NULL, viewer_id CHAR(32) NOT NULL, viewed_at BIGINT NOT NULL,
      liked TINYINT NOT NULL DEFAULT 0, PRIMARY KEY(story_id,viewer_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=ascii`);
    await q(`CREATE TABLE IF NOT EXISTS story_blobs (
      story_id CHAR(32) PRIMARY KEY, bytes LONGBLOB NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=ascii`);
    // داستان خصوصی در بازگشت به نسخهٔ قدیمی هم وارد فهرست دوستان نمی‌شود.
    if (resolveChat) await q(`CREATE TABLE IF NOT EXISTS conversation_stories (
      id CHAR(32) PRIMARY KEY, owner_id CHAR(32) NOT NULL, ext VARCHAR(4) NOT NULL,
      created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, deleted TINYINT UNSIGNED NOT NULL DEFAULT 0,
      protected_capture TINYINT UNSIGNED NOT NULL DEFAULT 0, chat_scope VARCHAR(70) NOT NULL,
      INDEX story_owner_created(owner_id,created_at), INDEX story_expiry(expires_at),
      INDEX story_scope(chat_scope,deleted,expires_at), INDEX story_cleanup(deleted,expires_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=ascii`);
    // ردیف‌های قبلی سهمیه می‌گیرند و فایل‌ها سر جایشان می‌مانند. در اجرای دوبارهٔ مهاجرت چیزی بازنویسی نمی‌شود.
    const alter = async (sql, ignore) => { try { await q(sql); } catch (e) { if (e.code !== ignore) throw e; } };
    if (!(await q("SHOW COLUMNS FROM friend_stories LIKE 'deleted'")).length) {
      await alter('ALTER TABLE friend_stories ADD COLUMN deleted TINYINT UNSIGNED NOT NULL DEFAULT 0', 'ER_DUP_FIELDNAME');
    }
    if (!(await q("SHOW COLUMNS FROM friend_stories LIKE 'protected_capture'")).some(row => row.Field === 'protected_capture')) {
      await alter('ALTER TABLE friend_stories ADD COLUMN protected_capture TINYINT UNSIGNED NOT NULL DEFAULT 0', 'ER_DUP_FIELDNAME');
    }
    const keys = new Set((await q('SHOW INDEX FROM friend_stories')).map(row => row.Key_name));
    if (!keys.has('story_owner_created')) await alter('ALTER TABLE friend_stories ADD INDEX story_owner_created(owner_id,created_at)', 'ER_DUP_KEYNAME');
    if (!keys.has('story_cleanup')) await alter('ALTER TABLE friend_stories ADD INDEX story_cleanup(deleted,expires_at)', 'ER_DUP_KEYNAME');
    if (keys.has('owner_id')) await alter('ALTER TABLE friend_stories DROP INDEX owner_id', 'ER_CANT_DROP_FIELD_OR_KEY');
    })().then(() => { bootRetryAt = 0; bootFails = 0; return true; }).catch(e => {
      boot = null;
      const wait = Math.min(5 * 60_000, 30_000 * Math.pow(2, Math.min(bootFails, 4)));
      bootFails++;
      bootRetryAt = now() + wait;
      if (now() - bootWarnAt >= 60_000) {
        bootWarnAt = now();
        console.warn('friend-stories schema unavailable; retry in ' + Math.round(wait / 1000) + 's:', e.code || e.message);
      }
      throw e;
    });
    return boot;
  };
  const failure = (res, status, error = 'استوری در دسترس نیست') => res.status(status).json({ success: false, error });
  const hidden = res => res.set('Cache-Control', 'private, no-store');
  const file = row => path.join(dir, `${row.id}.${row.ext}`);
  const selectedChat = req => {
    const { room, peer } = req.query || {};
    return room === undefined && peer === undefined ? null : { room, peer };
  };
  const canOpen = async (id, user) => {
    if (!pattern.test(id || '')) return null;
    await ready();
    const fields = 's.id,s.owner_id,s.ext,s.created_at,s.expires_at,s.protected_capture,u.username,u.avatar,u.role AS owner_role';
    let [row] = await q(`SELECT ${fields} FROM friend_stories s JOIN users u ON u.id=s.owner_id
      WHERE s.id=? AND s.deleted=0 AND s.expires_at>? AND (s.owner_id=? OR EXISTS (SELECT 1 FROM friends f WHERE f.user_id=s.owner_id AND f.friend_id=?))`,
    [id,now(),user.id,user.id]);
    if (!row && resolveChat) [row] = await q(`SELECT ${fields},s.chat_scope FROM conversation_stories s JOIN users u ON u.id=s.owner_id
      WHERE s.id=? AND s.deleted=0 AND s.expires_at>?`,[id,now()]);
    if (!row || !Object.hasOwn(types,row.ext) || (row.owner_id !== user.id && await isBlocked(user.id,row.owner_id))) return null;
    if (row.chat_scope) {
      row.chat = await resolveChat?.(user, { key:row.chat_scope });
      if (!row.chat) return null;
    }
    return row;
  };
  const story = (r, viewer, view = r, scope = r.chat) => ({
    id: r.id, ownerId: r.owner_id, username: r.username, avatar: r.avatar,
    createdAt: Number(r.created_at), expiresAt: Number(r.expires_at), protected: Boolean(Number(r.protected_capture)),
     video: types[r.ext].startsWith('video/'), extension:r.ext, mine: r.owner_id === viewer.id, liked: Boolean(Number(view.liked)), seen: Boolean(view.viewed_at),
     ...(mayModerate(viewer,{id:r.owner_id,role:r.owner_role}) ? {canModerate:true} : {}),
    ...(r.chat_scope && scope ? { chat:{ kind:scope.kind, name:scope.name, avatar:scope.avatar, roomId:scope.roomId, peer:scope.peer, canReply:scope.canReply } } : {})
  });
  const quotaSQL = resolveChat ? `SELECT COUNT(*) AS used,MIN(created_at) AS oldest FROM (
    SELECT created_at FROM friend_stories WHERE owner_id=? AND created_at>?
    UNION ALL SELECT created_at FROM conversation_stories WHERE owner_id=? AND created_at>?) AS account_stories`
    : 'SELECT COUNT(*) AS used,MIN(created_at) AS oldest FROM friend_stories WHERE owner_id=? AND created_at>?';
  const quotaArgs = (id, at) => resolveChat ? [id,at-DAY,id,at-DAY] : [id,at-DAY];
  function quota(row) {
    const remaining = Math.max(0, DAILY_LIMIT - Number(row.used));
    return { limit: DAILY_LIMIT, remaining, resetsAt: remaining ? null : Number(row.oldest) + DAY };
  }
  async function purgeMedia(row, table) {
    if (!pattern.test(row.id) || !Object.hasOwn(types, row.ext)) return;
    await fs.unlink(file(row)).catch(e => { if (e.code !== 'ENOENT') throw e; });
    await q('DELETE FROM story_blobs WHERE story_id=?', [row.id]);
    await q('DELETE FROM friend_story_views WHERE story_id=?', [row.id]);
    // حذف دستی فایل را پاک می‌کند ولی رکورد سهمیه را تا پایان ۲۴ ساعت نگه می‌دارد.
    await q(`UPDATE ${table} SET deleted=2 WHERE id=? AND deleted=1`, [row.id]);
  }
  let sweeping = false;
  async function sweep() {
    if (sweeping) return;
    sweeping = true;
    try {
      await ready();
      const at = now();
      for (const table of tables) {
        const expired = await q(`SELECT id,ext FROM ${table} WHERE expires_at<=? ORDER BY expires_at LIMIT 500`,[at]);
        const pending = await q(`SELECT id,ext FROM ${table} WHERE deleted=1 AND expires_at>? LIMIT 500`,[at]);
        for (const row of expired) {
          try {
            await q(`UPDATE ${table} SET deleted=1 WHERE id=? AND deleted=0 AND expires_at<=?`,[row.id,at]);
            await purgeMedia(row,table);
            await q(`DELETE FROM ${table} WHERE id=? AND expires_at<=?`,[row.id,at]);
          } catch (_) {}
        }
        for (const row of pending) await purgeMedia(row,table).catch(() => {});
      }
    } finally { sweeping = false; }
  }

  app.get('/api/friend-stories', auth, async (req, res) => {
    hidden(res);
    try {
      const selector = selectedChat(req), chat = selector && await resolveChat?.(req.user,selector);
      if (selector && !chat) return failure(res,404,'این گفتگو در دسترس نیست');
      await ready();
      const id = req.user.id, at = now(), allowed = canPublish(req.user) && (!chat || chat.canPublish);
      function list(table, audience, binds) {
        return q(`SELECT s.id,s.owner_id,s.ext,s.created_at,s.expires_at,s.protected_capture${table === CONVERSATION ? ',s.chat_scope' : ''},u.username,u.avatar,u.role AS owner_role,v.viewed_at,COALESCE(v.liked,0) AS liked
        FROM ${table} s JOIN users u ON u.id=s.owner_id
        LEFT JOIN friend_story_views v ON v.story_id=s.id AND v.viewer_id=?
        WHERE s.deleted=0 AND s.expires_at>? AND (${audience})
        AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id=? AND b.blocked_id=s.owner_id) OR (b.blocked_id=? AND b.blocker_id=s.owner_id))
        ORDER BY (s.owner_id=?) DESC,s.created_at DESC,s.id DESC LIMIT 100`,[id,at,...binds,id,id,id]);
      }
      const friends = '(s.owner_id=? OR EXISTS (SELECT 1 FROM friends f WHERE f.user_id=s.owner_id AND f.friend_id=?))';
      const feeds = chat ? [list(CONVERSATION,'s.chat_scope=?',[chat.key])] : [list(FRIENDS,friends,[id,id])];
      if (chat?.kind === 'pm') feeds.push(list(FRIENDS,`s.owner_id=? AND ${friends}`,[chat.peerId,id,id]));
      const [rows,[used]] = await Promise.all([Promise.all(feeds).then(results => results.flat()),q(quotaSQL,quotaArgs(id,at))]);
      const usage = quota(used);
      res.json({ success: true, canPost: allowed && usage.remaining > 0, canPublish: allowed,
        canVideo: allowed && isPremium(req.user), quota: usage, maxBytes: MAX, serverTime: at, conversation:!!chat,
         stories: rows.filter(r => Object.hasOwn(types,r.ext)).map(r => story(r,req.user,r,chat)) });
    } catch (_) { failure(res, 503); }
  });

  const upload = [auth, (req, res, next) => {
    hidden(res);
    if (!canPublish(req.user)) return failure(res, 403, 'اجازهٔ انتشار استوری را نداری');
    if (uploads >= 2 || !rate('friend-story-upload:' + req.user.id, 10, 60_000)) return failure(res, 429, 'کمی صبر کن و دوباره تلاش کن');
    uploads++;
    let held = true;
    const release = () => { if (held) { uploads--; held = false; } };
    res.once('finish', release); res.once('close', release);
    next();
  }, ...(json ? [json({ limit: '4kb', inflate: false })] : []), raw({ type: 'application/octet-stream', limit: MAX, inflate: false }), async (req, res) => {
    const selector = selectedChat(req);
    if (!selector && req.route?.path === '/api/friend-stories/conversation') return failure(res,400,'گفتگو را انتخاب کن');
    let chat;
    try { if (selector) chat = await resolveChat?.(req.user,selector); }
    catch (_) { return failure(res,503); }
    if (selector && !chat?.canPublish) return failure(res,403,'اجازهٔ انتشار در این گفتگو را نداری');
    const table = chat ? CONVERSATION : FRIENDS;
    const staged = typeof req.body?.parts === 'string';
    const bytes = staged ? await parts?.take(req.user, 'story', req.body.parts, Number(req.body.length)).catch(() => null) : req.body;
    if (staged && !bytes) return failure(res, 400, 'فایل کامل نرسید؛ دوباره تلاش کن');
    if (Buffer.isBuffer(bytes) && bytes.length > MAX) return failure(res, 413, 'فایل بیشتر از ۳۰ مگابایت است');
    const ext = format(bytes);
    if (!ext) return failure(res, 415, 'فایل باید عکس یا ویدیوی کامل MP4، MOV یا WebM باشد');
    if (types[ext].startsWith('video/') && !isPremium(req.user)) return failure(res, 403, 'انتشار ویدیو فقط برای پرمیوم است');
    const id = randomBytes(16).toString('hex'), destination = file({ id, ext }), tmp = destination + '.part';
    let conn, renamed = false, commitAttempted = false;
    try {
      await ready();
      conn = await pool.getConnection();
      await conn.beginTransaction();
      // قفل حساب، شمارش و ثبت را بین درخواست‌های هم‌زمان از دستگاه‌های مختلف اتمیک می‌کند.
      const [[owner]] = await conn.execute('SELECT id FROM users WHERE id=? FOR UPDATE', [req.user.id]);
      if (!owner) { await conn.rollback(); return failure(res, 403, 'حساب در دسترس نیست'); }
      const [[used]] = await conn.execute(quotaSQL,quotaArgs(req.user.id,now()));
      const usage = quota(used);
      if (!usage.remaining) {
        await conn.rollback();
        return res.status(409).json({ success: false, error: 'سقف ۳ استوری در ۲۴ ساعت پر شده است', quota: usage });
      }
      if (fileStorage) {
        try {
          await fs.writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 });
          await fs.rename(tmp, destination);
          renamed = true;
        } catch (error) { if (!storageFull(error)) throw error; }
      }
      if (!renamed) await conn.execute('INSERT INTO story_blobs (story_id,bytes) VALUES (?,?)',[id,bytes]);
      const at = now();
      const protect = staged ? req.body.protected === true : req.get?.('X-Story-Protected') === '1';
      await conn.execute(`INSERT INTO ${table} (id,owner_id,ext,created_at,expires_at,protected_capture${chat ? ',chat_scope' : ''}) VALUES (?,?,?,?,?,?${chat ? ',?' : ''})`,
        [id,req.user.id,ext,at,at+DAY,Number(protect),...(chat ? [chat.key] : [])]);
      commitAttempted = true;
      await conn.commit();
      res.status(201).json({ success: true, id });
    } catch (error) {
      console.error('story storage:',error.code || error.name);
      if (conn) await conn.rollback().catch(() => {});
      if (renamed) {
        const absent = !commitAttempted || await q(`SELECT id FROM ${table} WHERE id=?`,[id]).then(rows => !rows.length, () => false);
        if (absent) await fs.unlink(destination).catch(() => {});
      }
      failure(res, 500, 'ذخیرهٔ استوری ناموفق بود');
    } finally { conn?.release(); await fs.unlink(tmp).catch(() => {}); }
  }];
  app.post('/api/friend-stories',...upload);
  if (resolveChat) app.post('/api/friend-stories/conversation',...upload);

  async function serveStoredStory(req,res,id) {
    const [record] = await q('SELECT bytes FROM story_blobs WHERE story_id=?',[id]);
    const bytes = record?.bytes;
    if (!Buffer.isBuffer(bytes)) return res.sendStatus(404);
    res.set('Accept-Ranges','bytes');
    const range = req.headers?.range;
    if (!range) return res.send(bytes);
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    const size = bytes.length;
    const start = match?.[1] ? Number(match[1]) : Math.max(0,size-Number(match?.[2] || 0));
    const end = !match?.[1] || !match[2] ? size-1 : Math.min(size-1,Number(match[2]));
    if (!match || start > end) return res.set('Content-Range',`bytes */${size}`).sendStatus(416);
    res.status(206).set('Content-Range',`bytes ${start}-${end}/${size}`).send(bytes.subarray(start,end+1));
  }

  async function serveMedia(req, res, download) {
    hidden(res);
    try {
      const row = await canOpen(req.params.id, req.user);
      if (!row) return res.sendStatus(404);
      if (download) {
        if (Number(row.protected_capture)) return res.sendStatus(403);
        res.set('Content-Disposition', `attachment; filename="blackboard-story.${row.ext}"`);
      }
      res.set('Content-Type', types[row.ext]).sendFile(file(row), { cacheControl: false, lastModified: false }, err => {
        if (!err || res.headersSent) return;
        if (err.code === 'ENOENT' || err.statusCode === 404) {
          void serveStoredStory(req,res,row.id).catch(() => { if (!res.headersSent) res.sendStatus(503); });
        } else res.sendStatus(err.statusCode || 503);
      });
    } catch (_) { if (!res.headersSent) res.sendStatus(503); }
  }
  app.get('/api/friend-stories/:id/media', auth, (req, res) => serveMedia(req, res, false));
  app.get('/api/friend-stories/:id/download', auth, (req, res) => serveMedia(req, res, true));
  app.get('/api/friend-stories/:id', auth, async (req, res) => {
    hidden(res);
    try {
      const row = await canOpen(req.params.id, req.user);
      if (!row) return failure(res, 404);
      const [view] = await q('SELECT viewed_at,liked FROM friend_story_views WHERE story_id=? AND viewer_id=?', [row.id, req.user.id]);
      res.json({ success: true, story: story(row, req.user, view || {}) });
    } catch (_) { failure(res, 503); }
  });

  app.post('/api/friend-stories/:id/:action', auth, async (req, res) => {
    hidden(res);
    if (!['view', 'like', 'reply', 'delete', 'share', 'report', 'moderate-delete'].includes(req.params.action)) return failure(res, 404);
    if (!rate('friend-story-action:' + req.user.id, 40, 60_000)) return failure(res, 429);
    try {
      if (req.params.action === 'delete') {
        if (!pattern.test(req.params.id || '')) return failure(res, 404);
        await ready();
        for (const table of tables) {
          const [row] = await q(`SELECT id,ext,deleted FROM ${table} WHERE id=? AND owner_id=? AND expires_at>?`,[req.params.id,req.user.id,now()]);
          if (!row) continue;
          if (Number(row.deleted) !== 2) {
            await q(`UPDATE ${table} SET deleted=1 WHERE id=? AND owner_id=? AND deleted=0`,[row.id,req.user.id]);
            await purgeMedia(row,table).catch(() => {});
          }
          return res.json({ success:true });
        }
        return failure(res,404);
      }
      const row = await canOpen(req.params.id, req.user);
      if (!row) return failure(res, 404);
      const action = req.params.action;
      const table = row.chat ? CONVERSATION : FRIENDS;
      if (action === 'moderate-delete') {
        if (!moderationTarget) return failure(res,403);
        const owner = await moderationTarget(req,res,row.owner_id);
        if (!owner) return;
        const removed = await q(`UPDATE ${table} SET deleted=1 WHERE id=? AND owner_id=? AND deleted=0`,[row.id,owner.id]);
        if (removed.affectedRows) {
          await logRemoval?.(req.user,owner,row.id);
          await purgeMedia(row,table).catch(() => {});
        }
        return res.json({success:true});
      }
      if (action === 'share') {
        const { roomId, username } = req.body || {};
        if ((roomId == null) === (username == null) || (roomId != null && (typeof roomId !== 'string' || !/^(public|official|staff_private|[rp]_[a-z0-9_]{2,24})$/.test(roomId))) ||
            (username != null && (typeof username !== 'string' || !username.trim() || username.length > 40))) return failure(res, 400, 'گفتگو نامعتبر است');
        if (row.chat) {
          const dest = await resolveChat(req.user,{ room:roomId,peer:username });
          if (dest?.key !== row.chat_scope || !dest.canReply) return failure(res,403,'استوری فقط در همان گفتگو قابل ارسال است');
        } else if (roomId === 'official' || roomId === 'staff_private') return failure(res,403,'این گفتگو در دسترس نیست');
        if (!canPublish(req.user) || !await share(req.user, row, { roomId, username })) return failure(res, 403, 'ارسال به این گفتگو ممکن نیست');
        return res.json({ success: true });
      }
      if (row.owner_id === req.user.id) return action === 'view' ? res.json({ success: true }) : failure(res, 403);
      if (action === 'report') {
        if (!rate('rep:' + req.user.id, 5)) return failure(res, 429, 'کمی صبر کن و دوباره تلاش کن');
        const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
        const details = typeof req.body?.details === 'string' ? req.body.details.trim().slice(0, 300) : '';
        if (!await report(req.user, row, reason, details)) return failure(res, 400, 'دلیل گزارش نامعتبر است');
      } else if (action === 'reply') {
        const text = typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, 960) : '';
        if (!text) return failure(res, 400, 'پاسخ خالی است');
        if (row.chat?.canReply === false || !await sendReply(req.user,row,`پاسخ به استوری:\n${text}`)) return failure(res,403,'پاسخ در گفتگو ثبت نشد');
      } else if (action === 'like') {
        await q(`INSERT INTO friend_story_views (story_id,viewer_id,viewed_at,liked)
          SELECT id,?,?,? FROM ${table} WHERE id=? AND deleted=0 AND expires_at>? LOCK IN SHARE MODE
          ON DUPLICATE KEY UPDATE liked=VALUES(liked)`,
          [req.user.id, now(), req.body?.liked === true ? 1 : 0, row.id, now()]);
      } else {
        await q(`INSERT IGNORE INTO friend_story_views (story_id,viewer_id,viewed_at)
          SELECT id,?,? FROM ${table} WHERE id=? AND deleted=0 AND expires_at>? LOCK IN SHARE MODE`,[req.user.id,now(),row.id,now()]);
      }
      res.json({ success: true });
    } catch (_) { failure(res, 500); }
  });

  app.get('/api/friend-stories/:id/viewers', auth, async (req, res) => {
    hidden(res);
    try {
      const row = await canOpen(req.params.id, req.user);
      if (!row || row.owner_id !== req.user.id) return failure(res, 404);
      const rows = await q(`SELECT u.username,u.avatar,v.liked,v.viewed_at FROM friend_story_views v
        JOIN users u ON u.id=v.viewer_id WHERE v.story_id=? ORDER BY v.liked DESC,v.viewed_at DESC LIMIT 1000`, [row.id]);
      res.json({ success: true, viewers: rows });
    } catch (_) { failure(res, 500); }
  });

  return { sweep, start() { if (!timer) { sweep().catch(() => {}); timer = setInterval(() => sweep().catch(() => {}), 60_000); timer.unref?.(); } } };
}

module.exports = { registerFriendStories, format, MAX };
