(() => {
  'use strict';
  const params = new URLSearchParams(location.search), online = params.get('mode') === 'online';
  const byId = id => document.getElementById(id);
  const overlay = byId('bb-pool-entry'), status = byId('bb-pool-status'), start = byId('bb-pool-start'), clock = byId('bb-pool-clock');
  let socket, state, willConnect = false, reconnectTimer, replay, awaiting, authenticated, ended;
  const source = ['chat','offer','private'].includes(params.get('source')) ? params.get('source') : 'playboard';
  const send = (type,payload={}) => {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify({ type,payload })); return true;
  };

  function entrance(message, button = false) {
    status.textContent = message; start.hidden = !button; overlay.hidden = false;
  }

  function paint(snapshot) {
    const rotation = new Map(balls.map(b => [b.id,b.rotMatrix]));
    balls = snapshot.balls.map(b => ({ ...b,rotMatrix:rotation.get(b.id) || createBallOrientation(b.id) }));
    Object.assign(gameState,{ turn:snapshot.turn, p1Suit:snapshot.p1Suit, p2Suit:snapshot.p2Suit,
      ballInHand:snapshot.ballInHand, isBreakShot:snapshot.isBreakShot, isMoving:false,
      aimLocked:false, pullPower:0 });
    updateAimLockUI(); updatePowerSliderUI(0); updateHudUI();
  }
  function reveal(p) {
    replay = null; awaiting = false;
    if (!state || state.id !== p.id) {
      myPlayerName = p.players[p.seat-1].name;
      opponentPlayerName = p.players[2-p.seat].name;
      isMultiplayer = false;
      gameState.myPlayerNum = p.seat;
      resetMatchState();
    }
    state = p; overlay.hidden = true; paint(p.table);
    if (p.replay) playShot(p.replay);
  }
  function playShot(data) {
    const table = BBPoolPhysics.begin(state.table,data.shot);
    if (!table) return;
    replay = { table, at:performance.now(), frames:data.frames, shown:0 };
    const rotation = new Map(balls.map(b => [b.id,b.rotMatrix]));
    balls = table.balls;
    for (const b of balls) b.rotMatrix = rotation.get(b.id) || createBallOrientation(b.id);
    gameState.isMoving = true; gameState.ballInHand = false; gameState.aimLocked = false; gameState.pullPower = 0;
    updateAimLockUI(); updatePowerSliderUI(0); updateHudUI();
    playCueStrikeSound(data.shot.power,balls[0].x);
  }
  const effects = { pocket:(id,x) => id ? playPocketSound(x) : playFoulSound(), clack:playBallClackSound };
  function frame() {
    if (!replay) return;
    const { table } = replay;
    const desired = Math.min(replay.frames, Math.floor((performance.now()-replay.at)*60/1000));
    // RAF slower than 60Hz still catches up; the server decides when the turn ends.
    for (let n=0;n<5 && replay.shown<desired;n++,replay.shown++) {
      const points = balls.map(b=>[b.x,b.y]);
      BBPoolPhysics.step(table,effects);
      for (let i=0;i<balls.length;i++) {
        const b=balls[i], [x,y]=points[i];
        if (!b.pocketed && (x!==b.x || y!==b.y)) b.rotMatrix=rotateBallMatrix(b.rotMatrix,b.x-x,b.y-y,BALL_R);
      }
    }
  }

  function read(packet) {
    const p = packet.payload || {};
    if (packet.type === 'auth_success') {
      authenticated = true;
      // Give the server's immediate rejoin state precedence over a fresh queue entry.
      setTimeout(() => { if (!state && willConnect && authenticated) send('billiards-join',{ source }); },150);
    } else if (packet.type === 'auth_fail' || packet.type === 'need_verify') {
      willConnect = false; entrance(p.error || p.msg || 'برای بازی آنلاین وارد حساب بلک بورد شو.');
    } else if (packet.type === 'billiards-idle' && state) {
      state = null; replay = null; ended = true; willConnect = false;
      entrance('نشست قبلی پایان یافته؛ می‌توانی یک بازی تازه شروع کنی.',true);
    } else if (packet.type === 'billiards-waiting') entrance('منتظر بازیکن دوم… پس از ۱۰ ثانیه درخواست بازی نمایش داده می‌شود.');
    else if (packet.type === 'billiards-start') reveal(p);
    else if (packet.type === 'billiards-shot' && state?.id === p.id && state.seq === p.seq) playShot(p);
    else if ((packet.type === 'billiards-table' || packet.type === 'billiards-invalid') && state?.id === p.id) {
      replay = null; awaiting = false; Object.assign(state,p); paint(p.table);
      if (p.foul) showToast('خطا؛ توپ سفید در دست بازیکن بعدی است.');
      if (packet.type.endsWith('invalid')) showToast('ضربه یا محل توپ سفید معتبر نیست.');
    } else if (packet.type === 'billiards-end') {
      willConnect = false; state = null; replay = null; ended = true;
      gameState.isGameOver = true; gameState.isRunning = false; overlay.hidden = true;
      const won = p.winner === gameState.myPlayerNum;
      byId('go-title').textContent = !p.winner ? 'بازی لغو شد' : won ? 'پیروز شدی!' : 'حریف پیروز شد';
      byId('go-reason').textContent = p.reason + (won ? ' · جایزه: ۴ بلک جم' : '');
      byId('gameover-screen').classList.remove('hidden');
    } else if (packet.type === 'billiards-error') {
      willConnect = false; entrance(p.message || 'ارتباط با بازی برقرار نشد.',true);
    }
  }
  function connect() {
    if (socket && [WebSocket.OPEN,WebSocket.CONNECTING].includes(socket.readyState)) {
      if (authenticated) send('billiards-join',{source});
      return;
    }
    const cookieToken = document.cookie.match(/(?:^|;\s*)bb_token=([^;]+)/)?.[1];
    let lsToken = null;
    try { lsToken = localStorage.getItem('bb_token') || localStorage.getItem('bb_bb_token') || null; } catch (_) {}
    const token = cookieToken ? decodeURIComponent(cookieToken) : lsToken;
    if (!token) { entrance('برای بازی آنلاین به بلک بورد وارد شو.'); return; }
    const ws = socket = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}`);
    ws.onopen = () => send('auth',{ token, view:'billiards' });
    ws.onmessage = event => { if (socket === ws) { try { read(JSON.parse(event.data)); } catch (_) {} } };
    ws.onclose = () => {
      if (socket !== ws) return;
      authenticated = false;
      if (!willConnect) return;
      entrance('ارتباط قطع شد؛ در حال اتصال دوباره…');
      reconnectTimer = setTimeout(connect,1400);
    };
  }

  function fullscreen() {
    if (document.fullscreenElement) return;
    const method = document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;
    if (!method) return;
    try { Promise.resolve(method.call(document.documentElement)).then(() => screen.orientation?.lock?.('landscape')).catch(() => {}); } catch (_) {}
  }
  function leave() {
    willConnect = false; clearTimeout(reconnectTimer); send('billiards-exit');
    if (window.top === window) location.href = '/Game#playboard';
    else window.parent.postMessage('bb-game-exit',location.origin);
  }
  function boot() {
    const table = params.get('table'), cue = params.get('cue'), diff = params.get('difficulty');
    if (['classic','burgundy','tournament'].includes(table)) window.applyTable(table);
    if (['maple_gold','carbon_neon','crimson_dragon'].includes(cue)) window.applyCue(cue);
    if (['easy','medium','hard'].includes(diff)) setAiDifficulty(diff,true);
    if (online) setInterval(() => {
      clock.hidden = !state || overlay.hidden === false;
      if (!clock.hidden) clock.textContent = replay ? 'توپ‌ها در حرکت‌اند' : `${Math.max(0,Math.ceil((state.deadline-Date.now())/1000)).toLocaleString('fa-IR')} ثانیه`;
    },300);
    if (online && params.get('autostart') === '1') setTimeout(() => { if (!socket) start.click(); }, 120);
  }
  start.onclick = () => {
    fullscreen(); initAudio();
    if (online) { state = null; ended = false; willConnect = true; entrance('در حال ورود به صف بازی…'); connect(); }
    else { overlay.hidden = true; if (params.get('mode') === 'bot') startSoloMatchmaking(); }
  };
  byId('bb-pool-exit').onclick = leave;
  byId('bb-pool-fullscreen').onclick = fullscreen;
  entrance(online ? 'دوئل آنلاین • ورودی ۲ جم، جایزه ۴ جم' : 'برای فضای بیشتر گوشی را افقی کن.',true);
  if (online || params.get('mode') === 'bot') fullscreen();
  window.addEventListener('pagehide', () => { willConnect = false; clearTimeout(reconnectTimer); socket?.close(); });
  window.BBPool = { online, boot, leave, frame,
    canShoot:() => !!state && !ended && !awaiting && !replay && state.seat === gameState.turn && socket?.readyState === WebSocket.OPEN,
    shoot(shot) {
      if (!window.BBPool.canShoot()) return;
      if (send('billiards-shoot',{ ...shot, seq:state.seq })) {
        awaiting = true;
        setTimeout(() => { awaiting = false; },1800);
      }
    },
    restart() {
      gameState.isRunning = false;
      byId('gameover-screen').classList.add('hidden');
      entrance('دوئل آنلاین • ورودی ۲ جم، جایزه ۴ جم',true);
    }
  };
})();
