'use strict';

const PART = 256 * 1024;
const TTL = 10 * 60_000;
const LIMIT = { chat: 5 * 1024 * 1024, story: 30 * 1024 * 1024, 'room-photo': 5 * 1024 * 1024 };
const validID = /^[a-f0-9]{32}$/;

function registerUploadParts(app, { auth, json, canStage, now = Date.now }) {
  const uploads = new Map();
  const token = (userId, scope, id) => `${userId}:${scope}:${id}`;
  const fail = (res, status, message) => res.status(status).json({ success: false, error: message });
  const remove = (key, entry) => {
    if (uploads.get(key) === entry) uploads.delete(key);
  };
  const sweep = setInterval(() => {
    for (const [key, entry] of uploads) if (!entry.busy && entry.until <= now()) remove(key, entry);
  }, 60_000);
  sweep.unref?.();

  app.post('/api/upload-parts', auth, json({ limit: '360kb', inflate: false }), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { id, scope, total, offset, bytes } = req.body || {};
    if (!canStage(req.user, scope)) return fail(res, 403, 'اجازهٔ ارسال فایل را نداری');
    if (!Object.hasOwn(LIMIT, scope) || typeof id !== 'string' || !validID.test(id) || !Number.isSafeInteger(total) || total < 1 || total > LIMIT[scope] ||
        !Number.isSafeInteger(offset) || offset < 0 || offset >= total || typeof bytes !== 'string' || bytes.length > Math.ceil(PART / 3) * 4) {
      return fail(res, 400, 'بخش فایل نامعتبر است');
    }
    const buf = Buffer.from(bytes, 'base64');
    const expected = Math.min(PART, total - offset);
    if (buf.length !== expected || offset % PART !== 0 || buf.toString('base64') !== bytes) return fail(res, 400, 'بخش فایل کامل نرسید');
    const key = token(req.user.id, scope, id);
    let entry = uploads.get(key);
    if (!entry) {
      if (offset !== 0) return fail(res, 409, 'ارسال منقضی شده؛ دوباره تلاش کن');
      const previous = [...uploads].find(([,e]) => e.userId === req.user.id);
      if (previous?.[1].busy || !previous && uploads.size >= 4) return fail(res, 429, 'ارسال دیگری در جریان است؛ کمی صبر کن');
      if (previous) remove(...previous);
      // چهار انتقالِ سقف‌دار در حافظه جا می‌شوند، حتی وقتی دیسک برای فایل موقت ظرفیت ندارد.
      entry = { total, offset: 0, chunks: [], userId: req.user.id, until: now() + TTL, busy: false };
      uploads.set(key, entry);
    }
    if (entry.total !== total || entry.offset !== offset || entry.busy) return fail(res, 409, 'ترتیب بخش‌های فایل درست نیست');
    entry.busy = true;
    try {
      entry.chunks.push(buf);
      entry.offset += buf.length; entry.until = now() + TTL;
      res.json({ success: true, next: entry.offset });
    } catch (_) {
      remove(key, entry);
      if (!res.headersSent) fail(res, 500, 'ذخیرهٔ بخش فایل ناموفق بود');
    } finally { entry.busy = false; }
  });

  async function take(user, scope, id, size) {
    if (typeof id !== 'string' || !validID.test(id)) return null;
    const key = token(user.id, scope, id), entry = uploads.get(key);
    if (!entry || entry.busy || entry.until <= now() || entry.offset !== size || entry.total !== size) return null;
    entry.busy = true;
    try {
      const buf = Buffer.concat(entry.chunks, size);
      return buf.length === size ? buf : null;
    }
    finally { remove(key, entry); }
  }

  return { take };
}

module.exports = { registerUploadParts, PART };
