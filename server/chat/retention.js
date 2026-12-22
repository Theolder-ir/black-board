'use strict';

const { LIMITS } = require('./limits');
const SLACK = 25, BATCH = 2000;

function createRetention({ q, protect, drop }) {
  const busy = new Set();
  async function pass(table, where, params, cap) {
    const overflow = await q(`SELECT 1 FROM ${table} WHERE ${where} LIMIT 1 OFFSET ${cap + SLACK}`, params);
    if (!overflow.length) return;
    const old = await q(`SELECT id,url FROM ${table} WHERE ${where} ORDER BY created_at DESC,id DESC LIMIT ${BATCH} OFFSET ${cap}`, params);
    if (!old.length) return;
    const kept = await protect(old.map(m => m.id));
    const expired = old.filter(m => !kept.has(m.id));
    for (let i = 0; i < expired.length; i += 200) {
      const ids = expired.slice(i, i + 200).map(m => m.id);
      await q(`DELETE FROM ${table} WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
    }
    for (const m of expired) await drop(m.url);
  }
  function schedule(key, table, where, params, cap) {
    if (busy.has(key)) return;
    busy.add(key);
    setImmediate(() => pass(table, where, params, cap).catch(() => {}).finally(() => busy.delete(key)));
  }
  function pruneRoomMessages(room) {
    if (room) schedule(`room:${room}`, 'chat_messages', 'room_id=?', [room], LIMITS.roomHistory);
  }
  function prunePrivateMessages(a, b) {
    if (a && b) schedule(`pm:${[a,b].sort().join('|')}`, 'private_messages',
      '((from_user_id=? AND to_user_id=?) OR (from_user_id=? AND to_user_id=?))', [a,b,b,a], LIMITS.privateHistory);
  }
  return { pruneRoomMessages, prunePrivateMessages };
}

module.exports = { createRetention };
