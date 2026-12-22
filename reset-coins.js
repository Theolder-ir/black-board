#!/usr/bin/env node
// =============================================================================
// BlackBoard — بازنشانی سراسری اقتصاد  (نسخهٔ ۲ — دستهٔ هشتم)
// =============================================================================
// این اسکریپت وقتی یک‌بار اجرا شود این کارها را با هم انجام می‌دهد:
//
//   ۱) بلک کوینِ همهٔ کاربران صفر می‌شود و بلک جمِ همه بازنشانی و برابرِ ۵۰ جمِ
//      هدیه گذاشته می‌شود (هر کاربر دقیقاً ۵۰ جم می‌گیرد).
//   ۲) کاربرانی که واقعاً سکه خریده‌اند (ردیف در `purchases` با coins_granted>0)
//      علاوه بر آن ۵۰ جم، معادلِ فقط سکهٔ خریداری‌شده‌شان (SUM(coins_granted)) هم
//      به جم تبدیل و واریز می‌شود تا پولِ پرداختی‌شان از بین نرود.
//   ۳) آیتم‌های فروشگاهیِ (user_inventory) کاربرانی که هیچ تراکنشی ندارند پاک
//      می‌شود. هر کس هر نوع خریدی داشته (سکه یا اشتراکِ پرمیوم) از این بند مصون
//      است، و گیفت‌ها (user_gifts) هیچ‌وقت دست نمی‌خورند.
//   ۴) یک اعلانِ سراسریِ پوزش در جدولِ announcements ثبت می‌شود تا همهٔ کاربران
//      دفعهٔ بعد که وارد بازی شوند آن را به‌صورت دیالوگ ببینند.
//
// نرخ تبدیل از تنظیمات خود بازی خوانده می‌شود (app_settings.economyConfig →
// coinToGemRate، پیش‌فرض ۱۰۰:۱۰ یعنی هر ۱۰ سکه = ۱ جم) — همان نرخی که
// /api/gems/convert استفاده می‌کند. با --rate=N قابلِ بازنویسی است.
//
// اجرا در ترمینال (کنار server.js):
//   node reset-coins.js               → گزارش کامل می‌گیرد و برای تأیید YES می‌پرسد
//   node reset-coins.js --dry-run     → فقط گزارش، بدون هیچ تغییری در دیتابیس
//   node reset-coins.js --yes         → بدون پرسش (برای cron یا اسکریپت)
//   node reset-coins.js --no-backup   → بدون ساختنِ فایلِ پشتیبان
//   node reset-coins.js --rate=12     → نرخ تبدیل دلخواه (هر ۱۲ سکه = ۱ جم)
//   node reset-coins.js --force       → اجرای دوباره حتی اگر قبلاً اجرا شده
//
// نکته‌های مهم:
//   • اجرای دوباره بلافاصله رد می‌شود (ردیفِ نشانگرِ `economy_reset_v2` در
//     app_settings) چون واریزِ دوبارهٔ جم درست نیست. اگر واقعاً لازم است --force.
//   • پیش از هر نوشتنی، وضعیتِ کاربرانِ متأثر و سطرهای user_inventory که پاک
//     می‌شوند در coin-reset-backup-<زمان>.json ذخیره می‌شود؛ تنها راهِ بازگرداندنِ
//     آیتم‌ها همان است، پس آن فایل را نگه دارید.
//   • --only-paid و --include-staff-items از نسخهٔ قبل باقی‌اند ولی دیگر بی‌اثرند:
//     تبدیل همیشه «فقط سکهٔ خریداری‌شده» است و ریستِ آیتم مبنایش «تراکنش دارد یا
//     نه» است، نه نقشِ کاربر.
//
// بعد از اجرا سرور را ریاستارت کنید تا نشست‌های باز موجودیِ تازه را بخوانند.
'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// ---- بارگذاری .env دقیقاً با همان منطق server.js (روی cPanel که dotenv نصب نیست هم کار کند)
(function loadEnv() {
  try {
    require('dotenv').config({ path: path.join(__dirname, '.env') });
    if (!process.env.DB_PASS) { try { require('dotenv').config(); } catch (e) {} }
  } catch (e) { /* dotenv نصب نیست — از تجزیه‌گر داخلی استفاده می‌کنیم */ }
  if (!process.env.DB_PASS) {
    for (const p of [path.join(__dirname, '.env'), path.join(process.cwd(), '.env')]) {
      try {
        if (!fs.existsSync(p)) continue;
        for (let line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
          line = line.trim();
          if (!line || line.startsWith('#')) continue;
          const eq = line.indexOf('=');
          if (eq === -1) continue;
          const key = line.slice(0, eq).trim();
          let val = line.slice(eq + 1).trim();
          if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
          }
          if (key && !(key in process.env)) process.env[key] = val;
        }
        if (process.env.DB_PASS) break;
      } catch (e) { /* فایل بعدی */ }
    }
  }
})();

if (!process.env.DB_USER || !process.env.DB_PASS || !process.env.DB_NAME) {
  console.error('\n❌ متغیرهای دیتابیس تنظیم نشده‌اند (DB_USER / DB_PASS / DB_NAME).');
  console.error('   فایل .env را کنار همین اسکریپت قرار دهید و دوباره اجرا کنید.\n');
  process.exit(1);
}

const args = process.argv.slice(2);
const has = f => args.includes(f);
const AUTO_YES = has('--yes') || has('-y');
const DRY_RUN = has('--dry-run') || has('-n');
const NO_BACKUP = has('--no-backup');
const FORCE = has('--force');
const RATE_ARG = (() => {
  for (const a of args) {
    const m = a.match(/^--rate[= ]?(\d+(?:\.\d+)?)$/);
    if (m) return Number(m[1]);
  }
  const i = args.indexOf('--rate');
  if (i >= 0 && args[i + 1]) return Number(args[i + 1]);
  return 0;
})();

// نشانگرِ «یک‌بار اجرا شده» — جلوی واریزِ دوبارهٔ جم را می‌گیرد. کلیدِ تازه چون
// معنای بازنشانی نسبت به آیتم ۱۸ عوض شده (صفرِ جم + ۵۰ جمِ هدیه + تبدیلِ فقط‌خریداری).
const MARKER_KEY = 'economy_reset_v2';
const RATE_FALLBACK = 10;   // ECONOMY_CONFIG.coinToGemRate = { coins: 100, gems: 10 }
const BASE_GEMS = 50;       // هر کاربر این مقدار جمِ هدیه می‌گیرد (خریدار: علاوه بر تبدیل).
// متنِ دقیقِ پوزش که کاربر خواست برای همه برود (بدونِ تغییر).
const APOLOGY_TITLE = 'بازنشانی اقتصاد بازی';
const APOLOGY_TEXT = 'با عرض پوزش و احترام تمامی سکه های کاربرانی که از راه غیرقانونی سکه دریافت کرده اند حذف شد';

// ROLE.support در server.js برابر ۱ است؛ شماره‌ی نقش‌های پرسنل ۱ تا ۴ هستند.
const STAFF_ROLE_MIN = 1;
const CHUNK = 400;          // اندازه‌ی دسته برای DELETE ... IN (?)

const fa = n => Number(n || 0).toLocaleString('fa-IR');

function ask(question) {
  return new Promise(resolve => {
    const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, answer => { rl.close(); resolve(String(answer || '').trim()); });
  });
}
const chunk = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };

(async function main() {
  let mysql;
  try {
    mysql = require('mysql2/promise');
  } catch (e) {
    console.error('\n❌ بسته‌ی mysql2 پیدا نشد. این اسکریپت را در همان پوشه‌ای اجرا کنید که node_modules سرور در آن است.\n');
    process.exit(1);
  }

  const pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER,
    password: process.env.DB_PASS,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 2,
    charset: 'utf8mb4',
    connectTimeout: 10000
  });

  let exitCode = 0;
  // همه‌ی نوشتن‌ها روی یک کانکشن و داخل یک تراکنش انجام می‌شود.
  const conn = await pool.getConnection().catch(err => {
    console.error('\n❌ اتصال به دیتابیس ناموفق: ' + (err && err.message ? err.message : err) + '\n');
    process.exit(1);
  });
  const q = async (sql, params = []) => (await conn.query(sql, params))[0];

  try {
    // ============ ۰) نرخ تبدیل و نشانگرِ اجرا ============
    let rate = RATE_FALLBACK, rateSrc = 'پیش‌فرض اسکریپت (۱۰ سکه = ۱ جم)';
    if (RATE_ARG > 0) {
      rate = RATE_ARG;
      rateSrc = 'پرچم --rate';
    } else {
      try {
        const rows = await q("SELECT sval FROM app_settings WHERE skey='economyConfig' LIMIT 1");
        const sval = rows && rows[0] && rows[0].sval;
        if (sval) {
          const cfg = JSON.parse(sval);
          const rc = Number(cfg && cfg.coinToGemRate && cfg.coinToGemRate.coins);
          const rg = Number(cfg && cfg.coinToGemRate && cfg.coinToGemRate.gems);
          if (rc > 0 && rg > 0 && Number.isFinite(rc / rg)) {
            rate = rc / rg;
            rateSrc = 'app_settings.economyConfig → coinToGemRate (' + rc + ':' + rg + ')';
          }
        }
      } catch (e) { /* تنظیمات خوانده نشد — همان پیش‌فرض می‌ماند */ }
    }
    if (!(rate > 0) || !Number.isFinite(rate)) {
      console.error('\n❌ نرخ تبدیل نامعتبر است: ' + rate + '\n');
      process.exit(1);
    }

    const marker = await q('SELECT sval, updated_at FROM app_settings WHERE skey=? LIMIT 1', [MARKER_KEY]).catch(() => []);
    if (marker && marker.length && !FORCE) {
      let when = '';
      try { when = new Date(Number(JSON.parse(marker[0].sval).at)).toLocaleString('fa-IR'); } catch (e) { when = 'نامعلوم'; }
      console.error('\n⛔ این بازنشانی قبلاً یک‌بار اجرا شده است (' + when + ').');
      console.error('   اجرای دوباره الماس‌ها را دوبار واریز می‌کند. اگر مطمئنید --force بزنید.\n');
      process.exit(1);
    }

    // ============ ۱) خریداران و دارندگانِ تراکنش ============
    // خریدارِ سکه: هر کس در purchases یک ردیفِ coins_granted>0 دارد. مبلغِ تبدیل =
    // مجموعِ همان coins_granted («فقط سکهٔ خریداری‌شده»)، نه موجودیِ فعلی.
    const buyers = await q(`
      SELECT user_id,
             COUNT(*)                       AS tx,
             COALESCE(SUM(coins_granted),0) AS paid
        FROM purchases
       WHERE coins_granted > 0
         AND user_id IS NOT NULL
         AND (purchaseState IS NULL OR purchaseState IN ('success','verified','paid','completed'))
       GROUP BY user_id`);
    const paidByUser = new Map();
    for (const b of buyers) paidByUser.set(String(b.user_id), { tx: Number(b.tx || 0), paid: Number(b.paid || 0) });

    // هر کاربری که هر نوع تراکنشی دارد (سکه یا اشتراکِ پرمیوم) از ریستِ آیتم مصون است.
    const purchasers = await q('SELECT DISTINCT user_id FROM purchases WHERE user_id IS NOT NULL').catch(() => []);
    const hasPurchase = new Set(purchasers.map(r => String(r.user_id)));

    // ============ ۲) همه‌ی کاربران و اینونتوری ============
    const users = await q('SELECT id, username, COALESCE(coins,0) AS coins, COALESCE(gems,0) AS gems, COALESCE(role,0) AS role FROM users');
    if (!users.length) { console.log('\n✅ کاربری وجود ندارد.\n'); return; }

    const invCount = await q('SELECT COUNT(*) AS c FROM user_inventory').catch(() => [{ c: 0 }]);
    const hasInventory = Number(invCount[0].c || 0) > 0;
    const invPerUser = new Map();
    if (hasInventory) {
      const invRows = await q('SELECT user_id, COUNT(*) AS c FROM user_inventory GROUP BY user_id');
      for (const r of invRows) invPerUser.set(String(r.user_id), Number(r.c || 0));
    }

    // ============ ۳) نقشهٔ کار به‌ازای هر کاربر ============
    // برای هر کاربر تصمیم می‌گیریم: چه‌قدر جم می‌گیرد (۵۰ پایه + تبدیلِ فقط‌خریداری)،
    // و آیا آیتم‌هایش پاک می‌شود (آیتم دارد ولی هیچ تراکنشی ندارد).
    const plan = [];
    let totalGemsGranted = 0, totalConverted = 0, wipeUsers = 0, wipeRows = 0, buyerCount = 0;
    for (const u of users) {
      const uid = String(u.id);
      const pb = paidByUser.get(uid);
      const paidCoins = pb ? pb.paid : 0;
      // تبدیل فقط برای کسی که واقعاً سکه خریده. کفِ ۱ جم تا خریدِ ریزِ زیرِ نرخ گم نشود.
      let gemsFromPaid = 0;
      if (paidCoins > 0) {
        gemsFromPaid = Math.max(1, Math.floor(paidCoins / rate));
        buyerCount++;
        totalConverted += gemsFromPaid;
      }
      const gemsAfter = BASE_GEMS + gemsFromPaid;
      totalGemsGranted += gemsAfter;

      const nInv = invPerUser.get(uid) || 0;
      // پاک‌سازیِ آیتم فقط برای کسی که آیتم دارد و هیچ تراکنشی ندارد (خریدارِ سکه یا پرمیوم مصون).
      const wipe = nInv > 0 && !hasPurchase.has(uid);
      if (wipe) { wipeUsers++; wipeRows += nInv; }

      plan.push({
        id: u.id, username: u.username,
        coinsBefore: Number(u.coins || 0), gemsBefore: Number(u.gems || 0),
        paidCoins, gemsFromPaid, gemsAfter, nInv, wipe
      });
    }

    // ============ ۴) گزارش ============
    console.log('\n========== بازنشانی اقتصاد (نسخهٔ ۲) ==========');
    console.log('نرخ تبدیل: ' + rate + ' سکه = ۱ جم  (' + rateSrc + ')');
    console.log('کاربرانِ کل: ' + fa(users.length));
    console.log('  • همه صفر می‌شوند (سکه و جم) و ' + fa(BASE_GEMS) + ' جمِ هدیه می‌گیرند.');
    console.log('  • خریدارانِ سکه: ' + fa(buyerCount) + ' نفر، مجموعِ تبدیل = ' + fa(totalConverted) + ' جم (فقط سکهٔ خریداری‌شده).');
    console.log('  • مجموعِ جمِ واریزی (هدیه + تبدیل): ' + fa(totalGemsGranted) + ' جم.');
    if (hasInventory) {
      console.log('  • پاک‌سازیِ آیتم: ' + fa(wipeUsers) + ' کاربرِ بی‌تراکنش، ' + fa(wipeRows) + ' ردیفِ user_inventory (خریداران و پرمیوم‌ها مصون).');
    } else {
      console.log('  • جدولِ user_inventory خالی/ناموجود است — چیزی پاک نمی‌شود.');
    }
    console.log('  • اعلانِ سراسریِ پوزش ثبت می‌شود و گیفت‌ها (user_gifts) دست نمی‌خورند.');
    console.log('===============================================\n');

    // چند نمونهٔ خریدار برای اطمینان (حداکثر ۱۰).
    const sampleBuyers = plan.filter(p => p.gemsFromPaid > 0).slice(0, 10);
    if (sampleBuyers.length) {
      console.log('نمونهٔ خریداران (حداکثر ۱۰):');
      for (const p of sampleBuyers) {
        console.log('  - ' + p.username + ': سکهٔ خریداری‌شده ' + fa(p.paidCoins) +
          ' → ' + fa(p.gemsFromPaid) + ' جم  (مجموعِ دریافتی ' + fa(p.gemsAfter) + ' جم)');
      }
      console.log('');
    }

    if (DRY_RUN) {
      console.log('🔍 حالت --dry-run: هیچ تغییری در دیتابیس انجام نشد.\n');
      return;
    }

    // ============ ۵) پشتیبان ============
    // پیش از هر نوشتنی، وضعیتِ متأثرها + سطرهای user_inventory که پاک می‌شوند را ذخیره
    // می‌کنیم؛ تنها راهِ بازگرداندنِ آیتم‌ها همین است (گیت نداریم).
    if (!NO_BACKUP) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = path.join(__dirname, 'coin-reset-backup-' + stamp + '.json');
      const wipeIds = plan.filter(p => p.wipe).map(p => p.id);
      let invRowsBackup = [];
      if (hasInventory && wipeIds.length) {
        for (const part of chunk(wipeIds, CHUNK)) {
          const ph = part.map(() => '?').join(',');
          const rows = await q('SELECT * FROM user_inventory WHERE user_id IN (' + ph + ')', part).catch(() => []);
          invRowsBackup = invRowsBackup.concat(rows);
        }
      }
      const backup = {
        at: new Date().toISOString(), rate, marker: MARKER_KEY, baseGems: BASE_GEMS,
        users: plan.map(p => ({ id: p.id, username: p.username, coins: p.coinsBefore, gems: p.gemsBefore })),
        inventoryDeleted: invRowsBackup
      };
      try {
        fs.writeFileSync(backupPath, JSON.stringify(backup, null, 2));
        console.log('💾 پشتیبان ذخیره شد: ' + backupPath + '  (این فایل را نگه دارید)\n');
      } catch (e) {
        console.error('\n❌ نوشتنِ فایلِ پشتیبان ناموفق بود: ' + (e && e.message ? e.message : e));
        console.error('   برای رد شدن از پشتیبان --no-backup بزنید (خطرناک).\n');
        process.exit(1);
      }
    }

    // ============ ۶) تأیید ============
    if (!AUTO_YES) {
      const ans = await ask('برای اجرای واقعی «YES» را تایپ کنید (هر چیزِ دیگر لغو): ');
      if (ans !== 'YES') { console.log('\nلغو شد. هیچ تغییری انجام نشد.\n'); return; }
    }

    // ============ ۷) اجرا (همه در یک تراکنش) ============
    // اگر هر گامی شکست بخورد rollback می‌شود تا نیمه‌کاره نماند (نه بعضی صفر بعضی نه).
    await conn.beginTransaction();
    let announceId = '';
    try {
      const now = Date.now();

      // (الف) همه صفر + ۵۰ جمِ هدیه — یک UPDATEِ سراسری. سکه هم صفر می‌شود.
      await q('UPDATE users SET coins=0, gems=?', [BASE_GEMS]);

      // (ب) خریداران: معادلِ سکهٔ خریداری‌شده را روی همان ۵۰ اضافه کن + سطرِ gem_transactions
      //     تا سابقهٔ تبدیل بماند (همان typeِ دستیِ /api/gems/convert نیست، پس reset_convert).
      for (const p of plan) {
        if (p.gemsFromPaid > 0) {
          await q('UPDATE users SET gems = gems + ? WHERE id = ?', [p.gemsFromPaid, p.id]);
          await q('INSERT INTO gem_transactions (user_id, amount, type, note, created_at) VALUES (?,?,?,?,?)',
            [String(p.id), p.gemsFromPaid, 'reset_convert', 'تبدیلِ سکهٔ خریداری‌شده (' + p.paidCoins + ') در بازنشانی', now]);
        }
      }

      // (ج) پاک‌سازیِ آیتمِ کاربرانِ بی‌تراکنش — دسته‌ایِ IN (?) با اندازهٔ CHUNK.
      if (hasInventory) {
        const wipeIds = plan.filter(p => p.wipe).map(p => p.id);
        for (const part of chunk(wipeIds, CHUNK)) {
          if (!part.length) continue;
          const ph = part.map(() => '?').join(',');
          await q('DELETE FROM user_inventory WHERE user_id IN (' + ph + ')', part);
        }
      }

      // (د) اعلانِ سراسریِ پوزش — یک ردیفِ فعالِ announcements، غیراجباری تا کاربر بتواند ببندد.
      announceId = crypto.randomBytes(16).toString('hex');
      const cfg = JSON.stringify({ clickable: false, link: '', hideClose: false, mandatory: false, buttons: [] });
      try {
        await q('INSERT INTO announcements (id,kind,title,body,created_by,active,created_at,config) VALUES (?,?,?,?,?,1,?,?)',
          [announceId, 'info', APOLOGY_TITLE, APOLOGY_TEXT, 'system', now, cfg]);
      } catch (e) {
        // دیتابیسِ قدیمی ممکن است ستونِ config را نداشته باشد — بدونِ آن هم ثبت شود.
        if (!/config|Unknown column/i.test(String(e && e.message))) throw e;
        await q('INSERT INTO announcements (id,kind,title,body,created_by,active,created_at) VALUES (?,?,?,?,?,1,?)',
          [announceId, 'info', APOLOGY_TITLE, APOLOGY_TEXT, 'system', now]);
      }

      // (ه) اعلانِ شخصیِ تبدیل برای هر خریدار (اختیاری — اگر جدولِ notifications نبود بی‌خیال).
      for (const p of plan) {
        if (p.gemsFromPaid > 0) {
          const nid = crypto.randomBytes(16).toString('hex');
          const msg = 'سکه‌های خریداری‌شدهٔ شما به ' + p.gemsFromPaid + ' بلک جم تبدیل شد.';
          try {
            await q('INSERT INTO notifications (id,user_id,type,title,message,created_at) VALUES (?,?,?,?,?,?)',
              [nid, String(p.id), 'gem', 'تبدیل سکه به جم', msg, now]);
          } catch (e) { /* جدولِ notifications در این DB نبود — مهم نیست */ }
        }
      }

      // (و) نشانگرِ «یک‌بار اجرا شد» تا اجرای دوباره بدونِ --force رد شود.
      const markerVal = JSON.stringify({ at: now, rate, baseGems: BASE_GEMS, users: users.length, converted: totalConverted });
      await q('INSERT INTO app_settings (skey, sval, updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE sval=VALUES(sval), updated_at=VALUES(updated_at)',
        [MARKER_KEY, markerVal, now]);

      await conn.commit();
    } catch (e) {
      await conn.rollback().catch(() => {});
      throw e;
    }

    // ============ ۸) گزارشِ پایان ============
    console.log('✅ بازنشانی با موفقیت انجام شد.');
    console.log('  • ' + fa(users.length) + ' کاربر صفر شدند و هرکدام ' + fa(BASE_GEMS) + ' جمِ هدیه گرفتند.');
    console.log('  • ' + fa(buyerCount) + ' خریدار مجموعاً ' + fa(totalConverted) + ' جمِ تبدیلی گرفتند.');
    if (hasInventory) console.log('  • ' + fa(wipeRows) + ' ردیفِ آیتم از ' + fa(wipeUsers) + ' کاربرِ بی‌تراکنش پاک شد.');
    console.log('  • اعلانِ پوزش ثبت شد (id=' + announceId + ').');
    console.log('\n⚠️  حالا سرور را restart کنید تا نشست‌های باز موجودیِ تازه را بخوانند.\n');

  } catch (err) {
    exitCode = 1;
    console.error('\n❌ خطا در اجرا: ' + (err && err.message ? err.message : err) + '\n');
    if (err && err.stack) console.error(err.stack);
  } finally {
    try { conn.release(); } catch (e) {}
    try { await pool.end(); } catch (e) {}
    process.exit(exitCode);
  }
})();
