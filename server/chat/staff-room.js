'use strict';

const { randomUUID } = require('node:crypto');
const ROOM = 'staff_private';
const BOT = 'ربات رسمی بلک بورد';
const labels = { ban: 'مسدود کردن', perma_ban: 'مسدودسازی دائمی', unban: 'رفع مسدودی', mute: 'سکوت',
  unmute: 'رفع سکوت', kick: 'اخراج', report: 'رسیدگی به گزارش', warning: 'اخطار', warn: 'اخطار',
  avatar: 'تغییر عکس', coins: 'تغییر سکه', premium: 'تغییر اشتراک', prem_off: 'لغو اشتراک',
  room_mute: 'سکوت در چت‌روم', room_unmute: 'رفع سکوت در چت‌روم', room_kick: 'اخراج از چت‌روم', room_unkick: 'بازگرداندن به چت‌روم',
  call_kick: 'اخراج از تماس', call_mute: 'قطع میکروفن تماس', call_unmute: 'رفع سکوت در تماس',
  verify: 'تأیید تیک آبی', unverify: 'برداشتن تیک آبی', bio: 'ویرایش بیو', delete_msg: 'حذف پیام', pin: 'سنجاق پیام', unpin: 'برداشتن سنجاق' };
const roles = ['سرناظر چت‌روم', 'پشتیبان', 'ناظر', 'سازنده', 'پشتیبان ارشد'];
const clock = new Intl.DateTimeFormat('fa-IR-u-ca-persian', { timeZone:'Asia/Tehran', dateStyle:'long', timeStyle:'short' });
const voiceTypes = { webm:'audio/webm', ogg:'audio/ogg', m4a:'audio/mp4' };
const insert = 'INSERT INTO staff_room_messages (id,author,staff_code,content,created_at) VALUES (?,?,?,?,?)';

function staffRoom({ app, auth, q, pool, isStaff, getUser, send, rate, polls, normalizePoll, cleanText }) {
  const watchers = new Set(), epochs = new WeakMap();
  let schema;
  const ready = () => schema || (schema = (async () => {
    await q(`CREATE TABLE IF NOT EXISTS staff_room_messages (
    id CHAR(32) PRIMARY KEY, author VARCHAR(64) NOT NULL, staff_code VARCHAR(64) NOT NULL,
    content TEXT NOT NULL, created_at BIGINT NOT NULL, INDEX staff_room_date(created_at, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await q(`CREATE TABLE IF NOT EXISTS staff_room_audio (
      id CHAR(32) PRIMARY KEY, ext VARCHAR(4) NOT NULL, bytes MEDIUMBLOB NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=ascii`);
  })().catch(error => { schema = null; throw error; }));
  const allowed = async user => !!user?.id && !!isStaff(await getUser(user.id));

  async function publish(item, type = 'staff-room-item') {
    const payload = { type, payload: item };
    await Promise.all([...watchers].map(async ws => {
      if (ws.readyState !== 1 || !(await allowed(ws.user).catch(() => false))) watchers.delete(ws);
      else if (watchers.has(ws)) send(ws, payload);
    }));
  }

  function audit(actor, kind, at, id, target, detail, amount) {
    const by = `@${actor.username || 'پرسنل'}`, code = actor.staff_code || '—';
    const when = Number(at) || 0, role = roles[actor.role] || 'پرسنل';
    const title = Object.hasOwn(labels, kind) ? labels[kind] : 'اقدام مدیریتی: ' + String(kind || '').slice(0, 16);
    const who = target?.username ? `\nکاربر: @${target.username}` : '';
    const duration = /^(?:ban|mute|room_mute|room_kick)$/.test(kind) && Number(amount) > 0 ? `\nمدت: ${Number(amount).toLocaleString('fa-IR')} ساعت` : '';
    return { id: 'audit-' + id, author: BOT, bot:true, time:when,
      content: `${title}${who}\nتوسط ${role} ${by} · شناسهٔ پرسنل: ${code}\nزمان: ${clock.format(when)}${duration}${detail ? '\nدلیل / جزئیات: ' + detail : ''}` };
  }

  function itemFor(user, content, id = randomUUID().replaceAll('-', '')) {
    return { id, author:user.username, staff_code:user.staff_code || '', time:Date.now(), content };
  }
  async function persist(item, extra) {
    await ready();
    const args = [item.id,item.author,item.staff_code,item.content,item.time];
    if (!extra) return q(insert, args);
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.execute(insert, args);
      await extra(conn);
      await conn.commit();
    } catch (error) { await conn.rollback().catch(() => {}); throw error; }
    finally { conn.release(); }
  }

  async function saveText(user, content) {
    if (!await allowed(user)) return null;
    const item = itemFor(user,content.slice(0,1000));
    await persist(item);
    publish(item).catch(() => {});
    return item;
  }
  function sendText(user, content) {
    return isStaff(user) && content && rate('staff-chat:' + user.id,8,30_000) ? saveText(user,content) : null;
  }

  app.get('/api/staff-room', auth, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!isStaff(req.user)) return res.status(403).json({ success: false });
    try {
      await ready();
      const [messages, actions] = await Promise.all([
        q(`SELECT m.id,m.author,m.staff_code,m.content,m.created_at AS time,a.ext,p.message_id AS poll_id
           FROM (SELECT * FROM staff_room_messages ORDER BY created_at DESC,id DESC LIMIT 150) m
           LEFT JOIN staff_room_audio a ON a.id=m.id LEFT JOIN channel_polls p ON p.message_id=m.id AND p.room_id='staff_private'`),
        q(`SELECT logs.id,logs.kind,logs.created_at,logs.detail,logs.amount,actor.username,actor.staff_code,actor.role,target.username AS target_username
           FROM (SELECT id,staff_id,target_id,kind,detail,amount,created_at FROM staff_actions ORDER BY id DESC LIMIT 150) logs
           LEFT JOIN users actor ON actor.id=logs.staff_id LEFT JOIN users target ON target.id=logs.target_id`)
      ]);
      const byPoll = await polls?.(messages.filter(m => m.poll_id).map(m => m.id), req.user.id);
      if (!(await allowed(req.user))) return res.status(403).json({ success: false });
      for (const m of messages) {
        if (m.ext) { m.kind = 'voice'; m.url = `/api/staff-room/audio/${m.id}`; }
        else if (byPoll?.has(m.id)) { m.kind = 'poll'; m.poll = byPoll.get(m.id); }
        delete m.ext; delete m.poll_id;
      }
      const list = messages.concat(actions.map(a => audit(a, a.kind, a.created_at, a.id, { username:a.target_username }, a.detail, a.amount)))
        .sort((a, b) => Number(a.time) - Number(b.time)).slice(-150);
      res.json({ success: true, items: list });
    } catch (_) { res.status(500).json({ success: false }); }
  });

  app.post('/api/staff-room', auth, async (req, res) => {
    if (!isStaff(req.user)) return res.status(403).json({ success: false });
    if (!rate('staff-chat:' + req.user.id,8,30_000)) return res.status(429).json({ success:false });
    const content = typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, 1000) : '';
    if (!content) return res.status(400).json({ success: false });
    try {
      const item = await saveText(req.user,content);
      if (!item) return res.status(403).json({ success:false });
      res.json({ success: true, item });
    } catch (_) { res.status(500).json({ success: false }); }
  });

  app.get('/api/staff-room/audio/:id', auth, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!isStaff(req.user) || !/^[a-f0-9]{32}$/.test(req.params.id)) return res.sendStatus(404);
    try {
      await ready();
      const [row] = await q('SELECT ext,bytes FROM staff_room_audio WHERE id=?', [req.params.id]);
      if (!row || !voiceTypes[row.ext] || !(await allowed(req.user))) return res.sendStatus(404);
      const range = req.range(row.bytes.length);
      res.set('Accept-Ranges','bytes').type(voiceTypes[row.ext]);
      if (range === -1) return res.set('Content-Range', `bytes */${row.bytes.length}`).sendStatus(416);
      if (range?.length === 1 && range.type === 'bytes') {
        const [{ start, end }] = range;
        return res.status(206).set('Content-Range', `bytes ${start}-${end}/${row.bytes.length}`).send(row.bytes.subarray(start, end + 1));
      }
      res.send(row.bytes);
    } catch (_) { if (!res.headersSent) res.sendStatus(404); }
  });

  app.post('/api/staff-room/poll', auth, async (req, res) => {
    if (!isStaff(req.user) || !(await allowed(req.user).catch(() => false))) return res.status(403).json({ success:false });
    if (!rate('staff-poll:' + req.user.id, 10, 60_000)) return res.status(429).json({ success:false });
    const question = cleanText(req.body?.question, 'x').replace(/\n+/g,' ').slice(0,300).trim();
    const options = normalizePoll(req.body?.options), multi = req.body?.multi === true;
    if (!question || options.length < 2) return res.status(400).json({ success:false, error:'سؤال و حداقل دو گزینه لازم است' });
    try {
      const item = itemFor(req.user, question);
      await persist(item, conn => conn.execute(`INSERT INTO channel_polls (message_id,room_id,question,options,multi,created_by,created_at)
        VALUES (?,?,?,?,?,?,?)`, [item.id, ROOM, question, JSON.stringify(options), Number(multi), req.user.id, item.time]));
      item.kind = 'poll';
      item.poll = { question, options:options.map(text => ({ text, votes:0 })), total:0, multi, closed:false };
      res.json({ success:true, item }); publish(item).catch(() => {});
    } catch (_) { res.status(500).json({ success:false }); }
  });

  async function watch(ws, on) {
    const epoch = {};
    epochs.set(ws, epoch);
    watchers.delete(ws);
    if (on && ws.readyState === 1 && await allowed(ws.user) && ws.readyState === 1 && epochs.get(ws) === epoch) watchers.add(ws);
  }
  return { watch, sendText, pollUpdate: item => publish(item, 'staff-room-poll'), drop: ws => { epochs.delete(ws); watchers.delete(ws); },
    async voice(user, id, ext, bytes) {
      if (!isStaff(user) || !voiceTypes[ext] || !(await allowed(user))) return false;
      const item = { ...itemFor(user, '', id), kind:'voice', url:`/api/staff-room/audio/${id}` };
      try { await persist(item, conn => conn.execute('INSERT INTO staff_room_audio (id,ext,bytes) VALUES (?,?,?)', [id,ext,bytes])); }
      catch (e) { if (e.code === 'ER_DUP_ENTRY') return { id }; throw e; }
      publish(item).catch(() => {}); return item;
    },
    async announce(actor, kind, at, id, targetId, detail, amount) {
      if (!id || !watchers.size) return;
      const target = targetId ? await getUser(targetId).catch(() => null) : null;
      return publish(audit(actor, kind, at, id, target, detail, amount));
    } };
}

module.exports = { staffRoom, ROOM };
