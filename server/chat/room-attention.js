'use strict';

function roomAttention(query) {
  let schema;
  const ready = () => schema || (schema = query(`CREATE TABLE IF NOT EXISTS room_read_positions (
    user_id VARCHAR(64) NOT NULL, room_id VARCHAR(32) NOT NULL,
    seen_at BIGINT NOT NULL, seen_id VARCHAR(64) NOT NULL,
    PRIMARY KEY (user_id, room_id)
  ) ENGINE=InnoDB`).catch(error => { schema = null; throw error; }));

  async function summaries(userId, rooms) {
    if (!rooms.length) return {};
    await ready();
    const slots = rooms.map(() => '?').join(',');
    const rows = await query(`SELECT r.id, COALESCE(p.seen_at,0) AS time,
      COALESCE(p.seen_id,'') AS messageId, COUNT(m.id) AS unread
      FROM chat_rooms r LEFT JOIN room_read_positions p ON p.room_id=r.id AND p.user_id=?
      LEFT JOIN chat_messages m ON m.room_id=r.id AND m.deleted=0 AND NOT (m.user_id <=> ?)
        AND (p.room_id IS NULL OR m.created_at>p.seen_at OR (m.created_at=p.seen_at AND m.id>p.seen_id))
      WHERE r.id IN (${slots}) GROUP BY r.id,p.seen_at,p.seen_id`, [userId,userId,...rooms]);
    return Object.fromEntries(rows.map(r => [r.id, { time:Number(r.time), id:r.messageId, count:Number(r.unread) }]));
  }

  async function mark(userId, roomId, messageId) {
    await ready();
    // خودِ سرور زمان را می‌خواند تا درخواست تکراری یا دیررس موقعیت خواندن را عقب نبرد.
    const [message] = await query(`SELECT m.id,m.created_at FROM chat_messages m JOIN chat_rooms r ON r.id=m.room_id
      WHERE m.room_id=? AND m.id=? AND m.deleted=0 LIMIT 1`, [roomId,messageId]);
    if (!message) return false;
    await query(`INSERT INTO room_read_positions(user_id,room_id,seen_at,seen_id) VALUES (?,?,?,?)
      ON DUPLICATE KEY UPDATE
      seen_id=IF(VALUES(seen_at)>seen_at OR (VALUES(seen_at)=seen_at AND VALUES(seen_id)>seen_id),VALUES(seen_id),seen_id),
      seen_at=GREATEST(seen_at,VALUES(seen_at))`, [userId,roomId,message.created_at,message.id]);
    return true;
  }
  return { ready, summaries, mark };
}

module.exports = { roomAttention };
