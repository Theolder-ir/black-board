'use strict';

const BASE_ROOM = 1500, BASE_PRIVATE = 200;
const LIMITS = Object.freeze({ message: 4096, roomHistory: BASE_ROOM * 5, privateHistory: BASE_PRIVATE * 5, roomPage: 100 });

function viewerHistory(isPrivate, premium) {
  return (isPrivate ? BASE_PRIVATE : BASE_ROOM) * (premium ? 5 : 3);
}

async function ensureContentCapacity(q) {
  for (const table of ['chat_messages', 'private_messages']) {
    const [column] = await q(`SHOW COLUMNS FROM ${table} LIKE 'content'`);
    const cap = /^(?:var)?char\((\d+)\)/i.exec(column?.Type || '');
    if (cap && Number(cap[1]) < LIMITS.message) {
      const nullable = column.Null === 'YES' ? 'NULL' : 'NOT NULL';
      const fallback = column.Default === '' ? " DEFAULT ''" : '';
      await q(`ALTER TABLE ${table} MODIFY COLUMN content VARCHAR(${LIMITS.message}) ${nullable}${fallback}`);
    }
  }
}

module.exports = { LIMITS, ensureContentCapacity, viewerHistory };
