'use strict';

const { createHash, randomBytes } = require('node:crypto');

const failure = (status, error) => ({ success: false, status, error });

function createShopPurchases(pool, catalog, now = Date.now) {
  const items = new Map(catalog.map(item => [item.id, item]));

  return async function purchase(userId, input) {
    const { itemId, category, claimId } = input || {};
    if (typeof itemId !== 'string' || !itemId || itemId.length > 64 || typeof category !== 'string' || category.length > 32 ||
        (claimId != null && (typeof claimId !== 'string' || !/^[0-9a-f]{32}$/i.test(claimId)))) {
      return failure(400, 'آیتم نامعتبر است');
    }
    const receiptId = claimId ? createHash('sha256').update(`${userId}:shop:${claimId}`).digest('hex').slice(0,32) : randomBytes(16).toString('hex');
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      let item;
      if (category === 'sticker' || category === 'sticker_pack') {
        const [[pack]] = await conn.execute('SELECT id, name, price FROM sticker_packs WHERE id=? AND active=1 LIMIT 1', [itemId]);
        if (pack) item = { id: pack.id, title: pack.name, category: 'sticker_pack', price: pack.price };
      } else if (category !== 'coin' && category !== 'premium') item = items.get(itemId);
      if (!item) { await conn.rollback(); return failure(404, 'آیتم فروشگاه پیدا نشد'); }
      const [[user]] = await conn.execute('SELECT gems FROM users WHERE id=? FOR UPDATE', [userId]);
      if (!user) { await conn.rollback(); return failure(404, 'حساب پیدا نشد'); }
      const [[receipt]] = await conn.execute('SELECT item_id FROM user_inventory WHERE id=? AND user_id=? LIMIT 1 FOR UPDATE', [receiptId, userId]);
      if (receipt) {
        await conn.rollback();
        return receipt.item_id === item.id ? { success: true, item, alreadyOwned: true } : failure(409, 'درخواست خرید تکراری است');
      }
      if (item.category !== 'friend_slot') {
        const [[owned]] = await conn.execute('SELECT id FROM user_inventory WHERE user_id=? AND item_id=? LIMIT 1 FOR UPDATE', [userId, item.id]);
        if (owned) { await conn.rollback(); return { success: true, item, alreadyOwned: true }; }
      }
      const price = Number(item.price);
      if (!Number.isSafeInteger(price) || price < 0) { await conn.rollback(); return failure(409, 'قیمت آیتم معتبر نیست'); }
      if (price > 0) {
        const [update] = await conn.execute('UPDATE users SET gems=gems-? WHERE id=? AND gems>=?', [price,userId,price]);
        if (!update.affectedRows) { await conn.rollback(); return failure(409, `بلک جم کافی نیست — نیاز به ${price.toLocaleString('fa-IR')} جم`); }
      }
      const time = now();
      await conn.execute('INSERT INTO user_inventory (id,user_id,item_id,category,purchased_at) VALUES (?,?,?,?,?)',
        [receiptId,userId,item.id,item.category,time]);
      if (item.category === 'friend_slot') await conn.execute('UPDATE users SET friend_limit=friend_limit+? WHERE id=?', [item.slots,userId]);
      if (price > 0) await conn.execute('INSERT INTO gem_transactions (user_id, amount, type, note, created_at) VALUES (?,?,?,?,?)',
        [userId,-price,'shop',`خرید از فروشگاه: ${item.id}`,time]);
      await conn.commit();
      return { success: true, item, alreadyOwned: false };
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally { conn.release(); }
  };
}

module.exports = { createShopPurchases };
