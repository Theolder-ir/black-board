'use strict';

const { createHash } = require('node:crypto');
const DAY = 86_400_000;
const DRAWING = ['competitive', 'scoring', 'friendly', 'elimination'];
const MODES = [...DRAWING, 'chess', 'ludo', 'billiards'];
const VIEW_ORDER = Object.freeze({
  active: 'ranked.plays DESC, ranked.last_played DESC, ranked.trophies DESC',
  league: 'u.level DESC, ranked.trophies DESC, ranked.last_played DESC',
  season: 'ranked.wins DESC, ranked.trophies DESC, ranked.score DESC',
  rich: 'u.coins DESC, ranked.trophies DESC, ranked.last_played DESC'
});

function resultTrophies(mode, score, won) {
  if (!Number.isFinite(score) || score < 0) throw new Error('Invalid ranked score');
  /* امتیاز بازی‌های غیرنقاشی هم مثل دوئل نقاشی قابل‌توجه شد تا در تب یلدا با هم رقابت کنند. */
  if (mode === 'chess') return won ? 250 : score === 0.5 ? 100 : 50;
  if (mode === 'ludo') return won ? 250 : 50;
  if (mode === 'billiards') return won ? 250 : 50;
  if (DRAWING.includes(mode)) return score * (won ? 5 : 2);
  throw new Error('Unknown ranked game mode');
}

function createLeaderboard(pool, q, { now = Date.now, limit = 25, decorate = u => u } = {}) {
  const rowLimit = Math.max(1, Math.min(200, Number(limit) | 0));
  let schema, cache, pending;
  const viewCache = new Map(), viewPending = new Map();

  function init() {
    if (schema) return schema;
    schema = (async () => {
      await q(`CREATE TABLE IF NOT EXISTS leaderboard_results (
        id CHAR(32) NOT NULL PRIMARY KEY,
        user_id CHAR(32) NOT NULL,
        score DECIMAL(12,1) UNSIGNED NOT NULL,
        trophies INT UNSIGNED NOT NULL,
        won TINYINT UNSIGNED NOT NULL,
        played_at BIGINT NOT NULL,
        guess_ms INT UNSIGNED NOT NULL DEFAULT 0,
        guess_count SMALLINT UNSIGNED NOT NULL DEFAULT 0,
        INDEX lb_period (played_at, user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=ascii`);
      // پروفایل قدیمی فقط ۳۰ بازی آخر هر بازیکن را نگه می‌داشت. فقط همان شواهدِ موجود را
      // وارد می‌کنیم، نه شمارنده‌های قابل‌ویرایش users. شناسهٔ مشترک از ورود دوباره جلوگیری می‌کند.
      // در بعضی نصب‌ها ستون score تاریخچه صحیح است؛ نیم‌امتیاز شطرنج در آن به ۱ گرد می‌شود.
      await q(`INSERT INTO leaderboard_results (id,user_id,score,trophies,won,played_at)
        SELECT id,user_id,
          CASE WHEN mode='chess' AND won=0 AND score IN (0.5,1) THEN 0.5 ELSE score END,
          CASE WHEN mode='chess' THEN CASE WHEN won=1 THEN 30 WHEN score IN (0.5,1) THEN 10 ELSE 6 END
               WHEN mode='ludo' THEN CASE WHEN won=1 THEN 20 ELSE 5 END
               ELSE score * CASE WHEN won=1 THEN 5 ELSE 2 END END,
          won,played_at FROM game_history
        WHERE played_at>=? AND played_at<=? AND won IN (0,1)
          AND ((mode IN (?,?,?,?) AND score>=0 AND score=FLOOR(score))
            OR (mode='chess' AND ((won=1 AND score=1) OR (won=0 AND score IN (0,0.5,1))))
            OR (mode='ludo' AND score=won))
        ON DUPLICATE KEY UPDATE id=leaderboard_results.id`, [now() - 30 * DAY, now(), ...DRAWING]).catch(err => {
        // نصب تازه ممکن است هنوز تاریخچهٔ قدیمی نداشته باشد؛ ثبت بازی‌های تازه نباید متوقف شود.
        if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
      });
    })().catch(err => { schema = null; throw err; });
    return schema;
  }

  function invalidate() {
    cache = null;
    pending = null;
    viewCache.clear();
    viewPending.clear();
    yaldaCache.clear();
  }

  async function record({ matchId, userId, mode, score, won, draw = false, xp = 0, coins = 0, playedAt = now(), guessMs = 0, guessCount = 0 }) {
    if (!MODES.includes(mode) || !matchId || !userId) throw new Error('Invalid ranked result');
    const trophies = resultTrophies(mode, score, won);
    const id = createHash('sha256').update(JSON.stringify([mode, matchId, userId])).digest('hex').slice(0, 32);
    await init();
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      // همان نتیجه دوبار نباید به حساب بازیکن کاپ بدهد، حتی اگر پایان نشست دوباره صدا زده شود.
      try {
        const gms = Math.max(0, Math.min(3600000, Math.round(Number(guessMs) || 0)));
        const gct = Math.max(0, Math.min(255, Math.round(Number(guessCount) || 0)));
        await conn.execute('INSERT INTO leaderboard_results (id,user_id,score,trophies,won,played_at,guess_ms,guess_count) VALUES (?,?,?,?,?,?,?,?)',
          [id, userId, score, trophies, Number(won), playedAt, gms, gct]);
      } catch (e) {
        if (e.code !== 'ER_DUP_ENTRY') throw e;
        await conn.rollback();
        return null;
      }
      const [updated] = await conn.execute(`UPDATE users SET plays=plays+1, wins=wins+?, losses=losses+?,
        points=points+?, xp=xp+?, coins=coins+? WHERE id=?`, [Number(won), Number(!won && !draw), trophies, xp, coins, userId]);
      if (!updated.affectedRows) { await conn.rollback(); return null; }
      await conn.commit();
      invalidate();
      return id;
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
  }

  async function readPeriod(since, until) {
    const rows = await q(`SELECT u.id,u.username,u.avatar,u.role,u.flags,u.staff_code,u.halo_id,u.league,u.level,
        u.custom_tag,u.custom_tag_color, ranked.score,ranked.trophies,ranked.wins,ranked.plays
      FROM (SELECT r.user_id, SUM(r.score) AS score, SUM(r.trophies) AS trophies,
                   SUM(r.won) AS wins, COUNT(*) AS plays, MAX(r.played_at) AS last_played
            FROM leaderboard_results r WHERE r.played_at>=? AND r.played_at<=?
            GROUP BY r.user_id) ranked JOIN users u ON u.id=ranked.user_id
      ORDER BY ranked.trophies DESC, ranked.score DESC, ranked.plays DESC, ranked.last_played DESC, u.id ASC LIMIT ${rowLimit}`, [since, until]);
    return rows.map(u => ({ ...decorate(u), score: Number(u.score), trophies: Number(u.trophies),
      points: Number(u.trophies), wins: Number(u.wins), plays: Number(u.plays) }));
  }

  function get() {
    const at = now();
    if (cache && at - cache.at < 30_000) return Promise.resolve(cache.data);
    if (pending) return pending;
    const task = init().then(() => Promise.all([readPeriod(at - 7 * DAY, at), readPeriod(at - 30 * DAY, at)]))
      .then(([weekly, monthly]) => {
        if (pending !== task) return get();
        const data = { weekly, monthly };
        cache = { at, data };
        return data;
      }).finally(() => { if (pending === task) pending = null; });
    pending = task;
    return task;
  }

  function getView(view) {
    if (typeof view !== 'string' || !Object.prototype.hasOwnProperty.call(VIEW_ORDER, view)) return Promise.resolve(null);
    const at = now(), recent = viewCache.get(view);
    if (recent && at - recent.at < 30_000) return Promise.resolve(recent.rows);
    if (viewPending.has(view)) return viewPending.get(view);
    const resultJoin = view === 'active' || view === 'season' ? 'INNER JOIN' : 'LEFT JOIN';
    const coins = view === 'rich' ? 'u.coins' : '0 AS coins';
    const task = init().then(() => q(`SELECT u.id,u.username,u.avatar,u.role,u.flags,u.staff_code,u.halo_id,u.league,u.level,
        u.custom_tag,u.custom_tag_color, ${coins}, ranked.score,ranked.trophies,ranked.wins,ranked.plays
      FROM users u ${resultJoin} (SELECT user_id,SUM(score) AS score,SUM(trophies) AS trophies,
        SUM(won) AS wins,COUNT(*) AS plays,MAX(played_at) AS last_played
        FROM leaderboard_results WHERE played_at>=? AND played_at<=? GROUP BY user_id) ranked ON ranked.user_id=u.id
      ORDER BY ${VIEW_ORDER[view]},u.id ASC LIMIT ${rowLimit}`, [view === 'season' ? at - 30 * DAY : 0, at]))
      .then(data => {
        if (viewPending.get(view) !== task) return getView(view);
        const rows = data.map(u => ({ ...decorate(u), level: Number(u.level) || 0, coins: Number(u.coins) || 0,
          score: Number(u.score) || 0, trophies: Number(u.trophies) || 0, points: Number(u.trophies) || 0,
          wins: Number(u.wins) || 0, plays: Number(u.plays) || 0 }));
        viewCache.set(view, { rows, at });
        return rows;
      }).finally(() => { if (viewPending.get(view) === task) viewPending.delete(view); });
    viewPending.set(view, task);
    return task;
  }

  const yaldaCache = new Map();
  /* جدول تورنمنت یلدایی: امتیاز (کاپ) بیشتر، سپس برد بیشتر، سپس میانگین حدس سریع‌تر،
     سپس کسی که زودتر امتیازش را گرفته است. ردیف‌ها از همان leaderboard_results خوانده
     می‌شوند تا نتیجهٔ بازی‌های یلدایی فقط تا پایان مهلت در این تب دیده شود. */
  async function getYalda(since, until, fresh = false) {
    const key = since + '-' + until;
    const at = now();
    const recent = yaldaCache.get(key);
    if (!fresh && recent && at - recent.at < 10_000) return recent.data;
    const data = await init().then(() => q(`SELECT u.id,u.username,u.avatar,u.role,u.flags,u.staff_code,u.halo_id,u.league,u.level,
        u.custom_tag,u.custom_tag_color, ranked.score,ranked.trophies,ranked.wins,ranked.plays,
        ranked.guess_ms,ranked.guess_count,ranked.first_played,ranked.last_played
      FROM (SELECT r.user_id, SUM(r.score) AS score, SUM(r.trophies) AS trophies,
                   SUM(r.won) AS wins, COUNT(*) AS plays, SUM(r.guess_ms) AS guess_ms, SUM(r.guess_count) AS guess_count,
                   MIN(r.played_at) AS first_played, MAX(r.played_at) AS last_played
            FROM leaderboard_results r WHERE r.played_at>=? AND r.played_at<=?
            GROUP BY r.user_id) ranked JOIN users u ON u.id=ranked.user_id
      ORDER BY ranked.wins DESC, ranked.trophies DESC,
        CASE WHEN ranked.guess_count>0 THEN ranked.guess_ms/ranked.guess_count ELSE 1e12 END ASC,
        ranked.first_played ASC, u.id ASC LIMIT ${rowLimit}`, [since, until]));
    const rows = data.map((u, i) => ({ ...decorate(u), rank: i + 1, score: Number(u.score) || 0,
      trophies: Number(u.trophies) || 0, points: Number(u.trophies) || 0, wins: Number(u.wins) || 0,
      plays: Number(u.plays) || 0, guessMs: Number(u.guess_ms) || 0, guessCount: Number(u.guess_count) || 0,
      avgGuessMs: Number(u.guess_count) > 0 ? Math.round(Number(u.guess_ms) / Number(u.guess_count)) : null,
      firstPlayedAt: Number(u.first_played) || 0, lastPlayedAt: Number(u.last_played) || 0 }));
    yaldaCache.set(key, { at: now(), data: rows });
    return rows;
  }

  function invalidateYalda() { yaldaCache.clear(); }

  return { init, record, get, getView, getYalda, invalidateYalda };
}

module.exports = { createLeaderboard, resultTrophies };
