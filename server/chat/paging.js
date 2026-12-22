'use strict';

const { createHmac, timingSafeEqual } = require('node:crypto');
const { LIMITS } = require('./limits');

function historyPaging(secret) {
  const sign = (user, scope, c) => createHmac('sha256', secret)
    .update(JSON.stringify([user, scope, c.time, c.id, c.seen])).digest('hex');
  function read(user, scope, paged, before, limit, pageSize = LIMITS.roomPage) {
    if (!paged) return { limit, args: [], sql: '' };
    if (before) {
      if (!Number.isSafeInteger(before.time) || before.time < 0 || typeof before.id !== 'string' || !/^[a-f0-9]{8,64}$/i.test(before.id) ||
          !Number.isSafeInteger(before.seen) || before.seen < 1 || before.seen >= limit ||
          typeof before.token !== 'string' || !/^[a-f0-9]{64}$/.test(before.token) ||
          !timingSafeEqual(Buffer.from(before.token, 'hex'), Buffer.from(sign(user, scope, before), 'hex'))) return null;
    }
    const seen = before?.seen || 0, size = Math.min(pageSize, limit - seen);
    return {
      limit: size + (limit - seen > size ? 1 : 0), args: before ? [before.time, before.time, before.id] : [],
      sql: before ? ' AND (m.created_at<? OR (m.created_at=? AND m.id<?))' : '',
      consume(rows) {
        if (rows.length <= size) return null;
        rows.pop();
        const last = rows[rows.length - 1];
        const c = { id: last.id, time: Number(last.created_at), seen: seen + rows.length };
        return { ...c, token: sign(user, scope, c) };
      }
    };
  }
  return { read };
}

module.exports = { historyPaging };
