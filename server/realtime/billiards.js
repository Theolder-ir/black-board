'use strict';

const { randomBytes } = require('node:crypto');
const physics = require('../../billiards/physics');
const FEE = 2, PRIZE = 4, TURN_MS = 45_000, REJOIN_MS = 25_000;

function billiardsPayments(pool, q) {
  let schema;
  const ready = () => schema || (schema = q(`CREATE TABLE IF NOT EXISTS billiards_matches (
    id CHAR(32) PRIMARY KEY, player1 CHAR(32) NOT NULL, player2 CHAR(32) NOT NULL,
    state TINYINT NOT NULL DEFAULT 0, winner CHAR(32), created_at BIGINT NOT NULL,
    INDEX billiards_pending(state,created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=ascii`).catch(err => { schema = null; throw err; }));
  async function transaction(run) {
    await ready();
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const result = await run(conn);
      if (result) await conn.commit(); else await conn.rollback();
      return result;
    } catch (err) { await conn.rollback().catch(() => {}); throw err; }
    finally { conn.release(); }
  }
  const ledger = (conn,id,delta,type,note) => conn.execute('INSERT INTO gem_transactions (user_id,amount,type,note,created_at) VALUES (?,?,?,?,?)',
    [id,delta,type,note,Date.now()]);
  async function start(id, players) {
    return transaction(async conn => {
      for (const user of [...players].sort()) {
        const [r] = await conn.execute('UPDATE users SET gems=gems-? WHERE id=? AND gems>=?', [FEE,user,FEE]);
        if (!r.affectedRows) return false;
        await ledger(conn,user,-FEE,'game_entry','ورودی بیلیارد');
      }
      await conn.execute('INSERT INTO billiards_matches (id,player1,player2,created_at) VALUES (?,?,?,?)', [id,...players,Date.now()]);
      return true;
    });
  }
  async function finish(id, winner) {
    return transaction(async conn => {
      const [[row]] = await conn.execute('SELECT * FROM billiards_matches WHERE id=? FOR UPDATE',[id]);
      if (!row || Number(row.state)) return true;
      if (winner && winner !== row.player1 && winner !== row.player2) throw Error('Invalid winner');
      const payouts = winner ? [[winner,PRIZE,'game_prize','جایزهٔ بیلیارد']] : [row.player1,row.player2].sort().map(p => [p,FEE,'game_refund','بازگشت ورودی بیلیارد']);
      for (const [user,amount,type,note] of payouts) {
        const [r] = await conn.execute('UPDATE users SET gems=gems+? WHERE id=?',[amount,user]);
        if (r.affectedRows) await ledger(conn,user,amount,type,note);
      }
      await conn.execute('UPDATE billiards_matches SET state=?,winner=? WHERE id=?',[winner ? 1 : 2,winner,id]);
      return true;
    });
  }
  return { start, finish, async recover() {
    await ready();
    for (const row of await q('SELECT id FROM billiards_matches WHERE state=0')) await finish(row.id,null);
  } };
}

function createBilliards({ send, eligible, onWait, onLeave, pay, onBalance, onResult, now = Date.now }) {
  const queue = new Map(), active = new Map(), reserving = new Set();
  let matching = false;
  const live = ws => ws?.readyState === 1;
  const push = (ws,op,p) => { if (live(ws)) send(ws,'billiards-' + op,p); };
  const later = (run,ms) => { const timer = setTimeout(run,ms); timer.unref?.(); return timer; };
  const wallet = id => Promise.resolve(onBalance(id)).catch(() => {});
  const broadcast = (game,op,p) => game.players.forEach(x => push(x.ws,op,p));
  const names = game => game.players.map(p => ({ name:p.name }));
  const tableState = game => ({ id:game.id, table:game.table, deadline:game.deadline, seq:game.seq, playingShot:!!game.replay });
  function sync(ws, game, seat) {
    push(ws,'start',{ ...tableState(game), seat, players:names(game), replay:game.replay });
  }

  function dequeue(ws) {
    if (queue.get(ws.user.id) === ws) { queue.delete(ws.user.id); onLeave(ws); }
  }

  async function finish(game, seat, reason) {
    if (game.finishing) return;
    game.finishing = true;
    clearTimeout(game.timer);
    for (const p of game.players) clearTimeout(p.lease);
    const winner = seat ? game.players[seat - 1].id : null;
    const settle = async () => {
      try { await pay.finish(game.id,winner); }
      catch (err) { console.error('billiards settlement:',err.code || err.message); later(settle,5000); return; }
      for (const p of game.players) { active.delete(p.id); wallet(p.id); }
      broadcast(game,'end',{ id:game.id, winner:seat, reason, prize:seat ? PRIZE : 0 });
      if (seat) Promise.resolve(onResult?.(game,seat)).catch(() => {});
    };
    await settle();
  }

  function turn(game) {
    clearTimeout(game.timer);
    game.deadline = now() + TURN_MS;
    game.timer = later(() => {
      if (game.players.every(p => !live(p.ws))) finish(game,null,'اتصال هر دو بازیکن قطع شد؛ ورودی برگشت.');
      else finish(game,3-game.table.turn,'زمان نوبت حریف به پایان رسید.');
    },TURN_MS);
  }

  async function pair() {
    if (matching) return;
    matching = true;
    try {
      while (queue.size >= 2) {
        const sockets = [...queue.values()].slice(0,2);
        sockets.forEach(dequeue);
        const players = sockets.map(ws => ({ id:ws.user.id, name:ws.user.username, ws, lease:null }));
        const id = randomBytes(16).toString('hex'), ids = players.map(p => p.id);
        ids.forEach(uid => reserving.add(uid));
        try {
          if (!sockets.every(ws => live(ws) && eligible(ws)) || !await pay.start(id, ids)) {
            sockets.forEach(ws => push(ws,'error',{ message:'هر بازیکن باید حداقل ۲ بلک جم داشته باشد و در بازی دیگری نباشد.' }));
            continue;
          }
        } catch (e) {
          console.error('billiards entry:', e.code || e.message);
          sockets.forEach(ws => push(ws,'error',{ message:'ورود به بازی ناموفق بود؛ دوباره تلاش کن.' }));
          later(() => pay.finish(id,null).then(() => ids.forEach(wallet)).catch(() => {}),2500);
          continue;
        } finally { ids.forEach(uid => reserving.delete(uid)); }
        const game = { id, players, table:physics.newTable(), seq:0 };
        players.forEach(p => { active.set(p.id,game); wallet(p.id); });
        if (!sockets.every(live)) { finish(game,null,'پیش از شروع، اتصال قطع شد؛ ورودی برگشت.'); continue; }
        turn(game);
        players.forEach((p,i) => sync(p.ws,game,i+1));
      }
    } finally { matching = false; }
  }

  async function handle(ws, type, data) {
    if (!ws.billiardsView || !ws.user || !live(ws)) return;
    const { id } = ws.user, game = active.get(id);
    if (type === 'billiards-join') {
      if (game || reserving.has(id)) return;
      if (queue.has(id) && queue.get(id) !== ws) return push(ws,'error',{message:'از دستگاه دیگری در صف هستی.'});
      if (!eligible(ws) || queue.size >= 100) return push(ws,'error',{message:'برای ورود، از بازی فعلی خارج شو.'});
      if (!queue.has(id)) {
        queue.set(id,ws);
        onWait(ws,data?.source,() => queue.get(id) === ws);
      }
      push(ws,'waiting',{}); await pair(); return;
    }
    if (type === 'billiards-exit' && !game) { dequeue(ws); return; }
    if (!game || game.finishing) return;
    const seat = game.players.findIndex(p => p.ws === ws) + 1;
    if (!seat) return;
    if (type === 'billiards-exit') { finish(game,3-seat,'یکی از بازیکنان بازی را ترک کرد.'); return; }
    if (type !== 'billiards-shoot' || game.replay || data?.seq !== game.seq || game.table.turn !== seat || now() > game.deadline) return;
    const shot = { angle:data.angle, power:data.power, cuePos:data.cuePos, spin:data.spin };
    const result = physics.simulate(game.table,shot);
    if (!result) { push(ws,'invalid',tableState(game)); return; }
    clearTimeout(game.timer);
    const duration = Math.round(result.frames * 1000/60);
    game.replay = { shot, frames:result.frames, start:now() };
    broadcast(game,'shot',{ ...game.replay, id:game.id, seq:game.seq });
    game.timer = later(() => {
      game.table = result.table; game.replay = null; game.seq++;
      if (result.winner) finish(game,result.winner,'نتیجهٔ توپ ۸');
      else { turn(game); broadcast(game,'table',{ ...tableState(game), foul:result.foul }); }
    },duration + 150);
  }

  return {
    handle, hasUser: id => active.has(id) || queue.has(id) || reserving.has(id),
    reconnect(ws) {
      const game = active.get(ws.user.id);
      if (!game || game.finishing) { push(ws,'idle',{}); return; }
      const seat = game.players.findIndex(p => p.id === ws.user.id);
      const player = game.players[seat];
      clearTimeout(player.lease); player.ws = ws;
      sync(ws,game,seat+1);
    },
    disconnect(ws) {
      if (!ws.user) return;
      dequeue(ws);
      const game = active.get(ws.user.id);
      if (!game || game.finishing) return;
      const seat = game.players.findIndex(p => p.ws === ws);
      if (seat < 0) return;
      game.players[seat].ws = null;
      game.players[seat].lease = later(() => {
        finish(game, live(game.players[1-seat].ws) ? 2-seat : null, 'اتصال بازیکن قطع شد.');
      },REJOIN_MS);
    }
  };
}

module.exports = { createBilliards, billiardsPayments };
