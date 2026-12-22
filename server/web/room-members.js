'use strict';

function roomMembership(q) {
  let schema;
  const managed = id => /^r_webc_[a-f0-9]{16}$/.test(id);
  function ready() {
    return schema ||= q(`CREATE TABLE IF NOT EXISTS webk_channel_members (
      room_id VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      user_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      joined_at BIGINT NOT NULL,
      PRIMARY KEY(room_id,user_id), KEY webk_channels_by_member (user_id,room_id)
    ) ENGINE=InnoDB`).catch(error => { schema = undefined; throw error; });
  }

  return {
    managed,
    async roomIds(userId) {
      await ready();
      return new Set((await q('SELECT room_id FROM webk_channel_members WHERE user_id=?',[userId])).map(row => row.room_id));
    },
    async set(roomId, userId, joined) {
      if (!managed(roomId)) return;
      await ready();
      if (joined) await q('INSERT IGNORE INTO webk_channel_members (room_id,user_id,joined_at) VALUES (?,?,?)',[roomId,userId,Date.now()]);
      else await q('DELETE FROM webk_channel_members WHERE room_id=? AND user_id=?',[roomId,userId]);
    },
    async count(roomId) {
      await ready();
      const [row] = await q('SELECT COUNT(*) AS total FROM webk_channel_members WHERE room_id=?',[roomId]);
      return Number(row.total);
    },
    async drop(roomId) {
      if (!managed(roomId)) return;
      await ready();
      await q('DELETE FROM webk_channel_members WHERE room_id=?',[roomId]);
    }
  };
}

module.exports = {roomMembership};
