'use strict';

const { createHash } = require('node:crypto');
const JPEG_END = Buffer.from([0xff, 0xd9]);

function storageFull(error) {
  // This host's libuv has no EDQUOT name and uses the literal Linux errno instead.
  return ['ENOSPC','EDQUOT'].includes(error?.code) || error?.errno === -122 ||
    /^Unknown system error -122$/i.test(error?.code || '');
}

function mediaExtension(buf, kind) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return '';
  if (kind === 'image') {
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf.subarray(Math.max(2, buf.length - 32768)).lastIndexOf(JPEG_END) !== -1) return 'jpg';
    if (buf.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
        buf.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex'))) return 'png';
    if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP' &&
        buf.readUInt32LE(4) + 8 === buf.length && /^VP8[ LX]/.test(buf.toString('ascii', 12, 16))) return 'webp';
    if (/^GIF8[79]a$/.test(buf.toString('ascii', 0, 6)) && buf.at(-1) === 0x3b) return 'gif';
    return '';
  }
  if (kind !== 'voice') return '';
    if (buf.readUInt32BE(0) === 0x1a45dfa3 && buf.subarray(0, 100).includes('webm') &&
      /A_(?:OPUS|VORBIS)/.test(buf.subarray(0, 8192).toString('latin1')) && buf.indexOf(Buffer.from('1f43b675', 'hex')) > 0) return 'webm';
  if (buf.toString('ascii', 0, 4) === 'OggS' && buf.subarray(0, 256).includes('OpusHead')) {
    let at = 0, eos = false;
    while (at + 27 <= buf.length && buf.toString('ascii', at, at + 4) === 'OggS') {
      const n = buf[at + 26];
      if (at + 27 + n > buf.length) return '';
      eos = !!(buf[at + 5] & 4);
      let bytes = 0;
      for (let i = 0; i < n; i++) bytes += buf[at + 27 + i];
      at += 27 + n + bytes;
    }
    return eos && at === buf.length ? 'ogg' : '';
  }
  if (buf.toString('ascii', 4, 8) === 'ftyp') {
    let at = 0, index = false, media = false;
    while (at + 8 <= buf.length) {
      let size = buf.readUInt32BE(at), header = 8;
      if (size === 0) size = buf.length - at;
      else if (size === 1 && at + 16 <= buf.length) { size = Number(buf.readBigUInt64BE(at + 8)); header = 16; }
      if (!Number.isSafeInteger(size) || size < header || size > buf.length - at) return '';
      const box = buf.toString('ascii', at + 4, at + 8);
      index ||= box === 'moov';
      media ||= box === 'mdat' && size > header;
      at += size;
    }
    if (index && media && at === buf.length) return 'm4a';
  }
  return '';
}

function registerChatMedia(app, deps) {
  const { auth, raw, json, parts, q, rate, cap, store, remove, consume, refund, slotMessage, sendRoom, sendPrivate, staffVoice, canSendRoom } = deps;
  const pending = new Set();
  const reply = (res, status, error, extra = {}) => res.status(status).json({ success: false, error, ...extra });
  app.post('/api/chat-media', auth, (req, res, next) => {
    if (!rate('chat-media:' + req.user.id, 10, 60_000)) return reply(res, 429, 'کمی صبر کن و دوباره تلاش کن');
    next();
  }, ...(json ? [json({ limit: Math.ceil(cap * 4 / 3) + 8192, inflate: false })] : []), raw({ type: 'application/octet-stream', limit: cap, inflate: false }), async (req, res) => {
    const user = req.user, { kind, room, to, key, replyTo } = req.query;
    if (!['image', 'voice'].includes(kind) || (!!room === !!to) ||
        (room && (typeof room !== 'string' || !/^[a-z0-9_]{2,32}$/.test(room))) ||
        (to && (typeof to !== 'string' || to.length > 40)) ||
        typeof key !== 'string' || !/^[a-f0-9]{32}$/.test(key) ||
        (replyTo && (typeof replyTo !== 'string' || !/^[a-f0-9]{16,64}$/i.test(replyTo)))) {
      return reply(res, 400, 'گیرنده یا اطلاعات پیام نامعتبر است');
    }
    const fallback = !Buffer.isBuffer(req.body) && req.body && (typeof req.body.bytes === 'string' || typeof req.body.parts === 'string') ? req.body : null;
    if (typeof fallback?.bytes === 'string' && fallback.bytes.length > Math.ceil(cap / 3) * 4) return reply(res, 413, 'حجم فایل بیش از ۵ مگابایت است');
    const hash = fallback ? fallback.sha256 : req.get('X-Media-SHA256') || '';
    const length = Number(fallback ? fallback.length : req.get('X-Media-Length'));
    let body = req.body;
    if (fallback?.parts) body = await parts?.take(user, 'chat', fallback.parts, length).catch(() => null);
    else if (fallback) body = Buffer.from(fallback.bytes, 'base64');
    if (!Buffer.isBuffer(body) || body.length > cap || body.length !== length || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) ||
        createHash('sha256').update(body).digest('hex') !== hash) return reply(res, 400, 'فایل کامل نرسید؛ دوباره تلاش کن', { code: 'INTEGRITY' });
    const ext = mediaExtension(body, kind);
    if (!ext) return reply(res, 415, 'فایل ناقص است یا فرمت آن پشتیبانی نمی‌شود');
    let caption;
    try { caption = kind === 'image' ? String(fallback ? fallback.caption || '' : decodeURIComponent(req.get('X-Media-Caption') || '')).trim().slice(0, 500) : ''; }
    catch (_) { return reply(res, 400, 'توضیح تصویر نامعتبر است'); }
    const id = createHash('sha256').update(`${user.id}:chat-media:${key}`).digest('hex').slice(0, 32);
    if (pending.has(id)) return reply(res, 409, 'ارسال قبلی در حال تکمیل است؛ دوباره تلاش کن');
    pending.add(id);
    let url, slot, committed = false, issue;
    try {
      if (room === 'staff_private') {
        const item = kind === 'voice' && await staffVoice?.(user, id, ext, body);
        if (!item) return reply(res, 403, 'ارسال به این گفتگو ممکن نیست');
        return res.json({ success:true, id, staffItem:item });
      }
      if (room && canSendRoom && !await canSendRoom(user,room)) return reply(res,403,'ارسال به این گفتگو ممکن نیست');
      const [prior] = room
        ? await q('SELECT id FROM chat_messages WHERE id=? AND user_id=?', [id, user.id])
        : await q('SELECT id FROM private_messages WHERE id=? AND from_user_id=?', [id, user.id]);
      if (prior) return res.json({ success: true, id });
      slot = await consume(user, kind);
      if (!slot.ok) return reply(res, 429, slotMessage(kind, slot.limit), { quotaExceeded: true });
      url = await store(body, id + '.' + ext, 'uploads');
      const size = kind === 'image' && photoSize(body, ext);
      if (size) url += `${url.includes('?') ? '&' : '?'}w=${size[0]}&h=${size[1]}`;
      const adapter = { readyState: 1, send(rawMessage) {
        const message = JSON.parse(rawMessage);
        if (typeof message.payload?.msg === 'string') issue = message.payload.msg;
      } };
      const receipt = { id, message: null };
      const payload = { roomId: room, toUsername: to, kind, text: caption, url, replyTo };
      committed = !!(room ? await sendRoom(adapter, user, payload, receipt) : await sendPrivate(adapter, user, payload, receipt));
      if (!committed) return reply(res, 403, issue || 'ارسال به این گفتگو ممکن نیست');
      res.json({ success: true, id, message: receipt.message, quota: slot.unlimited ? null : { kind, used: slot.used, limit: slot.limit, remaining: slot.remaining } });
    } catch (err) {
      console.error('chat media:', err.code || err.name);
      if (!res.headersSent) reply(res, 500, 'ارسال کامل نشد؛ دوباره تلاش کن');
    } finally {
      if (!committed) {
        if (url) await Promise.resolve(remove(url)).catch(() => {});
        if (slot?.ok && !slot.unlimited) await Promise.resolve(refund(user, kind)).catch(() => {});
      }
      pending.delete(id);
    }
  });
}

function photoSize(bytes, ext) {
  let width, height;
  if (ext === 'png' && bytes.length >= 24 && bytes.toString('ascii',12,16) === 'IHDR') {
    width = bytes.readUInt32BE(16); height = bytes.readUInt32BE(20);
  } else if (ext === 'jpg') {
    let at = 2;
    while (at + 8 < bytes.length && bytes[at] === 0xff) {
      const marker = bytes[at+1];
      if (marker === 0xff) { at++; continue; }
      const length = bytes.readUInt16BE(at+2);
      if (length < 2 || at+2+length > bytes.length || marker === 0xda) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4,0xc8,0xcc].includes(marker) && length >= 7) {
        height = bytes.readUInt16BE(at+5); width = bytes.readUInt16BE(at+7); break;
      }
      at += length+2;
    }
  } else if (ext === 'webp' && bytes.length >= 30 && bytes.toString('ascii',12,16) === 'VP8X') {
    width = bytes.readUIntLE(24,3)+1; height = bytes.readUIntLE(27,3)+1;
  }
  return width > 0 && width <= 16384 && height > 0 && height <= 16384 ? [width,height] : undefined;
}

module.exports = { mediaExtension, registerChatMedia, storageFull };
