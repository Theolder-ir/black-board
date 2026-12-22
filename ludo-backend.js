'use strict';
/* ============================================================================
   موتورِ منچِ آنلاینِ بلک‌بورد — ۲ و ۴ نفره (۳ نفره فعلاً غیرفعال است)،
   ورودی هر بازیکن ۲ بلک‌جم و جایزهٔ نفر اول = تعداد نفرات × ۲ جم، واریزِ واقعی
   روی همان دیتابیس و همان WebSocketِ اصلیِ سایت.

   قراردادِ پیام‌ها (سرور authoritative است، کلاینت فقط رندر می‌کند):
     ↑ ludo-join {playerCount}
     ↑ ludo-leave
     ↑ ludo-roll
     ↑ ludo-move {tokenIdx}
     ↓ ludo-queue {playerCount, waiting, needed}
     ↓ ludo-state {…snapshot کامل…}
     ↓ ludo-end {winnerSeat, winner, prize}
     ↓ game-entry-fail {msg, gems}

   تفاوتِ عمدی با نمونهٔ اولیه‌ای که در فایلِ ZIPِ صفحه بود: آن نسخه به کلاینت
   اعتماد می‌کرد (تاس و حرکت را کلاینت تعیین می‌کرد). این‌جا تاس، اعتبارسنجیِ
   حرکت، زدنِ مهره، جایزهٔ نوبتِ اضافه و برنده‌شدن همه سمتِ سرور محاسبه می‌شود.
   ============================================================================ */

const LUDO_ENTRY_FEE = 2;
const LUDO_TURN_MS = 30000;
const LUDO_TICK_MS = 1000;
const SAFE_TRACK = new Set([0, 8, 13, 21, 26, 34, 39, 47]);
const SEAT_OFFSET = { 0: 0, 1: 13, 2: 26, 3: 39 };

function seatsFor(count) {
  if (count === 2) return [0, 2];
  if (count === 4) return [0, 1, 2, 3];
  return [0, 1, 2]; // ۴ نفره پیش‌فرض؛ ۳ نفره پذیرفته نمی‌شود
}

module.exports = function createLudo(options = {}) {
  const send = options.send || ((ws, type, payload) => {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type, payload }));
  });
  const now = options.now || Date.now;
  const onFinish = options.onFinish || (() => {});
  const onMatchFinish = options.onMatchFinish || (() => {});
  const levelForUser = options.levelForUser || (() => 1);
  const canJoin = options.canJoin || (() => true);

  const queues = { 2: [], 4: [] };
  const matches = new Map();
  const memberships = new Map(); // userId -> matchId

  const open = ws => ws && ws.readyState === 1 && ws.user;

  function queueStatus(count) {
    const list = queues[count] || [];
    list.forEach((p, i) => send(p.ws, 'ludo-queue', {
      playerCount: count, waiting: list.length, position: i + 1,
      needed: Math.max(0, count - list.length)
    }));
  }

  function removeFromQueues(id) {
    for (const count of Object.keys(queues)) {
      const list = queues[count];
      const next = list.filter(p => String(p.id) !== String(id));
      if (next.length !== list.length) { queues[count] = next; queueStatus(Number(count)); }
    }
  }

  function snapshot(match) {
    return {
      matchId: match.id,
      playerCount: match.playerCount,
      activeSeats: match.activeSeats,
      players: match.activeSeats.map(seat => {
        const p = match.players[seat];
        return { seat, username: p.username, avatar: p.avatar || '', level: p.level || 1, connected: open(p.ws) };
      }),
      tokens: match.tokens,
      turnSeat: match.turnSeat,
      diceValue: match.diceValue,
      diceRolled: match.diceRolled,
      movable: match.diceRolled ? movableTokens(match, match.turnSeat, match.diceValue) : [],
      status: match.status,
      winnerSeat: match.winnerSeat == null ? null : match.winnerSeat,
      lastHit: match.lastHit || null
    };
  }

  function publish(match) {
    for (const seat of match.activeSeats) {
      const p = match.players[seat];
      if (open(p.ws)) send(p.ws, 'ludo-state', snapshot(match));
    }
  }

  function movableTokens(match, seat, dice) {
    const arr = match.tokens[seat] || [];
    const out = [];
    arr.forEach((step, i) => {
      if (step === 56) return;
      if (step === -1) { if (dice === 6) out.push(i); }
      else if (step + dice <= 56) out.push(i);
    });
    return out;
  }

  function trackIndexOf(seat, step) {
    return (SEAT_OFFSET[seat] + step) % 52;
  }

  function nextSeat(match, fromSeat) {
    const idx = match.activeSeats.indexOf(fromSeat);
    return match.activeSeats[(idx + 1) % match.activeSeats.length];
  }

  function resetTurnClock(match) {
    match.deadline = now() + LUDO_TURN_MS;
  }

  function startMatch(count, list) {
    const activeSeats = seatsFor(count);
    const id = 'ludo_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    const tokens = {};
    for (const s of activeSeats) tokens[s] = [-1, -1, -1, -1];
    const match = {
      id, playerCount: count, activeSeats, tokens,
      players: {},           // seat -> { ws, id, username, avatar, level, misses }
      turnSeat: activeSeats[0], diceValue: null, diceRolled: false,
      status: 'playing', winnerSeat: null, lastHit: null,
      createdAt: now(), deadline: now() + LUDO_TURN_MS, lastActionAt: now()
    };
    list.forEach((p, i) => {
      const seat = activeSeats[i];
      match.players[seat] = { ws: p.ws, id: p.id, username: p.username, avatar: p.avatar, level: p.level, misses: 0 };
      memberships.set(String(p.id), id);
      p.ws.ludoMatchId = id;
      p.ws.ludoSeat = seat;
    });
    matches.set(id, match);
    for (const seat of activeSeats) send(match.players[seat].ws, 'ludo-start', {
      matchId: id, mySeat: seat, playerCount: count, prize: count * LUDO_ENTRY_FEE,
      players: snapshot(match).players
    });
    publish(match);
    return match;
  }

  async function join(ws, payload = {}) {
    if (!open(ws)) return;
    let count = Number(payload.playerCount);
    // ۳ نفره فعلاً غیرفعال است؛ هر مقدارِ ناشناخته به ۴ برمی‌گردد.
    if (count !== 2 && count !== 4) count = 4;

    removeFromQueues(ws.user.id);

    const existingId = memberships.get(String(ws.user.id));
    if (existingId && matches.has(existingId)) {
      const m = matches.get(existingId);
      const seat = m.activeSeats.find(s => String(m.players[s].id) === String(ws.user.id));
      if (seat != null && m.status === 'playing') {
        m.players[seat].ws = ws; ws.ludoMatchId = m.id; ws.ludoSeat = seat;
        send(ws, 'ludo-start', { matchId: m.id, mySeat: seat, playerCount: m.playerCount, prize: m.playerCount * LUDO_ENTRY_FEE, players: snapshot(m).players });
        publish(m);
        return;
      }
    }
    if (!canJoin(ws)) return send(ws, 'system', { msg: 'شما در بازی فعالِ دیگری هستید' });

    // بررسی موجودی روی دادهٔ تازه (سوکت ممکن است کشِ کهنه داشته باشد).
    const gems = Number(ws.user.gems || 0);
    if (gems < LUDO_ENTRY_FEE) {
      return send(ws, 'game-entry-fail', {
        msg: `بلک جم کافی نیست! ورود ${LUDO_ENTRY_FEE} 💎 لازم دارد — شما ${gems} 💎 دارید`,
        entryFee: LUDO_ENTRY_FEE, gems
      });
    }

    const list = queues[count].filter(p => open(p.ws) && String(p.id) !== String(ws.user.id));
    list.push({
      ws, id: ws.user.id, username: ws.user.username,
      avatar: ws.user.avatar || '', level: levelForUser(ws.user) || 1
    });
    queues[count] = list;
    if (list.length === 1) options.onWait?.(ws, count, payload.source,
      () => queues[count].length === 1 && queues[count][0].ws === ws);

    if (list.length < count) { queueStatus(count); return; }

    const picked = queues[count].splice(0, count);
    queueStatus(count);
    // اول ورودیِ همه از دیتابیس کسر و تأیید شود، بعد میز ساخته شود. اگر کسی
    // ورودی نداشت به صف برگردد — میز بدونِ «بازیکنِ بی‌جم» تشکیل نشود.
    const paid = [];
    for (const p of picked) {
      let ok = true;
      try { ok = options.deductEntry ? await options.deductEntry(p.id, LUDO_ENTRY_FEE) : true; } catch (_) { ok = false; }
      if (ok) paid.push(p);
      else {
        // بازپس‌گذاری به صف (به‌جای رد کامل): اگر فقط یک نفر در صف بود و نتوانست
        // ورودی بدهد، کل صف لغو و آن نفر آزاد شود، بقیه در صف بمانند.
        send(p.ws, 'system', { msg: 'جم کافی نیست — از صف خارج شدید' });
        if (count > 1) {
          queues[count] = queues[count].filter(x => x !== p);
        }
      }
    }
    if (paid.length < count) {
      if (paid.length > 0) queueStatus(count);
      return;
    }
    const match = startMatch(count, paid);
    for (const p of paid) { if (options.onEntryPaid) await options.onEntryPaid(p.id, LUDO_ENTRY_FEE); }
  }

  function leave(ws) {
    if (!ws || !ws.user) return;
    removeFromQueues(ws.user.id);
    const id = ws.ludoMatchId || memberships.get(String(ws.user.id));
    const match = id && matches.get(id);
    if (match && match.status === 'playing') {
      const seat = match.activeSeats.find(s => match.players[s] && String(match.players[s].id) === String(ws.user.id));
      if (seat != null) forfeit(match, seat, 'بازیکن از بازی خارج شد');
    }
    ws.ludoMatchId = null;
    send(ws, 'ludo-left', {});
  }

  function forfeit(match, seat, reason) {
    if (match.status !== 'playing') return;
    match.players[seat].left = true;
    const remaining = match.activeSeats.filter(s => !match.players[s].left);
    if (remaining.length <= 1) {
      finish(match, remaining[0] == null ? null : remaining[0], reason);
      return;
    }
    if (match.turnSeat === seat) { match.turnSeat = nextSeat(match, seat); match.diceRolled = false; match.diceValue = null; }
    match.status = 'playing';
    publish(match);
  }

  async function finish(match, winnerSeat, reason) {
    if (match.status === 'finished') return;
    match.status = 'finished';
    match.winnerSeat = winnerSeat;
    match.endedAt = now();
    publish(match);
    const prize = match.playerCount * LUDO_ENTRY_FEE;
    for (const seat of match.activeSeats) {
      const p = match.players[seat];
      if (!p) continue;
      const won = seat === winnerSeat;
      send(p.ws, 'ludo-end', {
        winnerSeat, winner: won ? p.username : (match.players[winnerSeat] || {}).username || '',
        prize: won ? prize : 0, reason
      });
      try { await onFinish({ match, seat, won, reason, prize }); } catch (_) {}
      memberships.delete(String(p.id));
      if (p.ws && p.ws.ludoMatchId === match.id) { p.ws.ludoMatchId = null; p.ws.ludoSeat = null; }
    }
    onMatchFinish();
    // نشست تا ۶۰ ثانیه برای دیدنِ نتیجه می‌ماند و بعد پاک می‌شود.
    setTimeout(() => matches.delete(match.id), 60000).unref?.();
  }

  function roll(ws) {
    const match = ws && ws.ludoMatchId && matches.get(ws.ludoMatchId);
    if (!match || match.status !== 'playing') return;
    const seat = ws.ludoSeat;
    if (seat == null || match.turnSeat !== seat) return;
    if (match.diceRolled) return;
    if (now() > match.deadline) { timeOut(match); return; }

    match.diceValue = 1 + Math.floor(Math.random() * 6);
    match.diceRolled = true;
    match.lastActionAt = now();
    match.lastHit = null;

    const movable = movableTokens(match, seat, match.diceValue);
    if (!movable.length) {
      match.diceRolled = false;
      const keepTurn = match.diceValue === 6;
      if (!keepTurn) match.turnSeat = nextSeat(match, seat);
      match.diceValue = null;
      resetTurnClock(match);
    } else {
      resetTurnClock(match);
    }
    publish(match);
  }

  function move(ws, payload = {}) {
    const match = ws && ws.ludoMatchId && matches.get(ws.ludoMatchId);
    if (!match || match.status !== 'playing') return;
    const seat = ws.ludoSeat;
    if (seat == null || match.turnSeat !== seat || !match.diceRolled) return;
    if (now() > match.deadline) { timeOut(match); return; }

    const tokenIdx = Number(payload.tokenIdx);
    if (!Number.isInteger(tokenIdx) || tokenIdx < 0 || tokenIdx > 3) return;
    const movable = movableTokens(match, seat, match.diceValue);
    if (!movable.includes(tokenIdx)) return;

    const cur = match.tokens[seat][tokenIdx];
    const next = cur === -1 ? 0 : cur + match.diceValue;
    match.tokens[seat][tokenIdx] = next;
    match.lastActionAt = now();

    // زدنِ مهرهٔ حریف روی خانهٔ غیرامن
    let hit = null;
    if (next >= 0 && next <= 50) {
      const myTrack = trackIndexOf(seat, next);
      if (!SAFE_TRACK.has(myTrack)) {
        for (const other of match.activeSeats) {
          if (other === seat || !match.tokens[other]) continue;
          match.tokens[other].forEach((step, i) => {
            if (step >= 0 && step <= 50 && trackIndexOf(other, step) === myTrack) {
              match.tokens[other][i] = -1;
              hit = { seat: other, tokenIdx: i };
            }
          });
        }
      }
    }
    match.lastHit = hit;

    // برد: هر چهار مهره به ۵۶
    if (match.tokens[seat].every(v => v === 56)) {
      match.diceRolled = false; match.diceValue = null;
      finish(match, seat, 'هر ۴ مهره به خانهٔ هدف رسید');
      return;
    }

    const bonus = match.diceValue === 6 || !!hit;
    match.diceRolled = false;
    match.diceValue = null;
    if (!bonus) match.turnSeat = nextSeat(match, seat);
    match.players[seat].misses = 0;
    resetTurnClock(match);
    publish(match);
  }

  function timeOut(match) {
    if (match.status !== 'playing') return;
    const seat = match.turnSeat;
    const p = match.players[seat];
    if (!p) return;
    p.misses = (p.misses || 0) + 1;
    match.diceRolled = false; match.diceValue = null;
    if (p.misses >= 3) { forfeit(match, seat, 'سه نوبت بدون حرکت'); return; }
    match.turnSeat = nextSeat(match, seat);
    resetTurnClock(match);
    publish(match);
  }

  function tick() {
    const t = now();
    for (const count of Object.keys(queues)) {
      const list = queues[count];
      const next = list.filter(p => open(p.ws));
      if (next.length !== list.length) { queues[count] = next; queueStatus(Number(count)); }
    }
    for (const match of matches.values()) {
      if (match.status !== 'playing') continue;
      if (t > match.deadline) timeOut(match);
      else if (t - match.lastActionAt > 15 * 60000) finish(match, null, 'بی‌فعالیتی');
    }
  }

  function chat(ws, payload = {}) {
    const match = ws && ws.ludoMatchId && matches.get(ws.ludoMatchId);
    if (!match || match.status !== 'playing') return;
    const seat = ws.ludoSeat;
    const text = String(payload && payload.text || '').slice(0, 60);
    if (!text) return;
    for (const s of match.activeSeats) {
      const p = match.players[s];
      if (!p || !open(p.ws)) continue;
      send(p.ws, 'ludo-chat', { seat, from: p.username, text });
    }
  }

  function handle(ws, type, payload) {
    if (type === 'ludo-join') { join(ws, payload); return true; }
    if (type === 'ludo-roll') { roll(ws); return true; }
    if (type === 'ludo-move') { move(ws, payload); return true; }
    if (type === 'ludo-chat') { chat(ws, payload); return true; }
    if (type === 'ludo-leave') { leave(ws); return true; }
    return false;
  }

  function reconnect(ws) {
    if (!ws || !ws.user) return false;
    const id = memberships.get(String(ws.user.id));
    const match = id && matches.get(id);
    if (!match || match.status !== 'playing') return false;
    const seat = match.activeSeats.find(s => match.players[s] && String(match.players[s].id) === String(ws.user.id));
    if (seat == null) return false;
    match.players[seat].ws = ws;
    ws.ludoMatchId = match.id; ws.ludoSeat = seat;
    send(ws, 'ludo-start', { matchId: match.id, mySeat: seat, playerCount: match.playerCount, prize: match.playerCount * LUDO_ENTRY_FEE, players: snapshot(match).players });
    publish(match);
    return true;
  }

  function disconnect(ws) {
    if (!ws || !ws.user) return;
    for (const count of Object.keys(queues)) {
      const list = queues[count];
      const next = list.filter(p => p.ws !== ws);
      if (next.length !== list.length) { queues[count] = next; queueStatus(Number(count)); }
    }
  }

  function hasUser(id) {
    if (memberships.has(String(id))) return true;
    for (const count of Object.keys(queues)) {
      if (queues[count].some(p => String(p.id) === String(id))) return true;
    }
    return false;
  }

  const timer = setInterval(tick, LUDO_TICK_MS);
  if (timer.unref) timer.unref();

  return {
    handle, reconnect, disconnect, hasUser,
    close() { clearInterval(timer); matches.clear(); memberships.clear(); queues[2].length = 0; queues[4].length = 0; },
    matches, queues
  };
};

module.exports.LUDO_ENTRY_FEE = LUDO_ENTRY_FEE;
