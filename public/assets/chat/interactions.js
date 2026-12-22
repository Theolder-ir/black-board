(() => {
  'use strict';
  const pane = document.getElementById('messages-container');
  let gesture, press, swallow, zoom = 1, offset = {x:0,y:0};
  const zoomRoot = document.getElementById('avatar-zoom');
  const zoomStage = document.getElementById('avatar-zoom-protect');
  const zoomImage = document.getElementById('zoomed-avatar');
  let zoomTrigger;
  const touches = new Map();
  let pinch;

  // حرکت افقی از کل سطر آغاز می‌شود؛ تا جهت مشخص نشود اسکرول عمودی آزاد است.
  pane?.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0 || e.target.closest('button,a,input,textarea,audio,video')) return;
    const row = e.target.closest('.message-wrap[id^="msg-"]');
    if (row && row.dataset.rid !== 'staff_private') gesture = { row, pointer: e.pointerId, x: e.clientX, y: e.clientY };
  }, { passive: true });
  pane?.addEventListener('pointermove', e => {
    if (!gesture || gesture.pointer !== e.pointerId) return;
    const dx = gesture.x - e.clientX, dy = Math.abs(e.clientY - gesture.y);
    if (!gesture.sliding) {
      if (dy > 13 && dy > Math.abs(dx) || dx < -14) { gesture = null; return; }
      if (dx < 10 || dx < dy * 1.35) return;
      gesture.sliding = true;
      gesture.row.setPointerCapture?.(e.pointerId);
    }
    gesture.row.classList.add('bb-swipe-moving');
    gesture.row.classList.toggle('bb-swipe-ready',dx >= 52);
    gesture.row.style.setProperty('--reply-offset', `${-Math.min(78,dx * .78)}px`);
  }, { passive: true });
  function release(e) {
    if (!gesture || gesture.pointer !== e.pointerId) return;
    const { row, x, sliding } = gesture;
    gesture = null;
    row.classList.remove('bb-swipe-moving','bb-swipe-ready'); row.style.removeProperty('--reply-offset');
    if (sliding) row.dataset.replySwipe = String(Date.now());
    if (sliding && e.type === 'pointerup' && x - e.clientX >= 52) {
      window.replyToMsg(row.id.slice(4));
    }
  }
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  pane?.addEventListener('click', e => {
    if (Date.now() - Number(e.target.closest('.message-wrap')?.dataset.replySwipe || 0) < 350) {
      e.preventDefault(); e.stopPropagation();
    }
  }, true);

  const holdTarget = '.message-avatar[data-story-user],#dp-avatar-frame,#ch-avatar[data-story-user],.rx-more,.rx-chip';
  document.addEventListener('pointerdown',e => {
    const target = e.target.closest(holdTarget);
    if (!target || e.button !== 0 || !e.isPrimary) return;
    const reaction = target.closest('.msg-reacts') && target.closest('.message-wrap');
    if (reaction?.dataset.channel) return;
    const username = target.dataset.storyUser;
    const image = target.querySelector('img[src]')?.src;
    if (!reaction && (!username || !image)) return;
    const timer = setTimeout(() => {
      swallow = { target,until:Date.now()+850 };
      if (reaction) window.openReactionUsers(reaction.id.slice(4));
      else window.openAvatarImage(image,username,target);
    }, 440);
    press = { id:e.pointerId,x:e.clientX,y:e.clientY,timer };
  },{passive:true});
  const cancelPress = () => { clearTimeout(press?.timer); press = null; };
  document.addEventListener('pointermove',e => {
    if (press && Math.hypot(e.clientX-press.x,e.clientY-press.y)>10) cancelPress();
  },{passive:true});
  window.addEventListener('pointerup',cancelPress);
  window.addEventListener('pointercancel',cancelPress);
  document.addEventListener('contextmenu',e => { if (e.target.closest(holdTarget)) e.preventDefault(); });
  document.addEventListener('click',e => {
    if (swallow?.until > Date.now() && swallow.target.contains(e.target)) { e.preventDefault(); e.stopImmediatePropagation(); }
    swallow = null;
  },true);

  function drawZoom() {
    const bound = Math.max(0,zoom - 1) / 2;
    offset.x = Math.max(-zoomStage.clientWidth*bound,Math.min(zoomStage.clientWidth*bound,offset.x));
    offset.y = Math.max(-zoomStage.clientHeight*bound,Math.min(zoomStage.clientHeight*bound,offset.y));
    zoomImage.style.transform = `translate(${offset.x}px,${offset.y}px) scale(${zoom})`;
    zoomStage.classList.toggle('zoomed',zoom > 1);
    const [minus,plus] = zoomRoot.querySelectorAll('.bb-avatar-controls button');
    minus.disabled = zoom <= 1; plus.disabled = zoom >= 4;
  }
  function setZoom(value) { zoom = Math.max(1,Math.min(4,value)); drawZoom(); }
  window.stepAvatarZoom = step => { if (zoomStage) setZoom(zoom + step*.5); };
  window.openAvatarImage = (source,username,trigger) => {
    if (!source || !zoomImage) return;
    let url;
    try { url = new URL(source,location.href); } catch (_) { return; }
    if (!['http:','https:','blob:'].includes(url.protocol) || url.href === location.href) return;
    zoomTrigger = trigger || document.activeElement;
    zoom = 1; offset = {x:0,y:0}; touches.clear(); pinch = null;
    zoomImage.style.backgroundImage = `url(${JSON.stringify(url.href)})`;
    const watermark = zoomRoot.querySelector('#avatar-zoom-watermark');
    if (watermark) watermark.textContent = Array(3).fill('Black-Board.ir/' + (username || '')).join('   ');
    zoomRoot.classList.add('active'); drawZoom(); zoomRoot.querySelector('.bb-avatar-controls button:last-child').focus();
  };
  window.closeAvatarZoom = () => {
    if (!zoomRoot?.classList.contains('active')) return false;
    zoomRoot.classList.remove('active'); zoomImage.style.backgroundImage = '';
    if (zoomTrigger?.isConnected) zoomTrigger.focus({ preventScroll:true });
    return true;
  };
  zoomStage?.addEventListener('wheel',e => { e.preventDefault(); setZoom(zoom - Math.sign(e.deltaY)*.25); },{passive:false});
  zoomStage?.addEventListener('dblclick',() => setZoom(zoom === 1 ? 2 : 1));
  const separation = () => {
    const [a,b] = touches.values(); return Math.hypot(a.x-b.x,a.y-b.y);
  };
  zoomStage?.addEventListener('pointerdown',e => {
    zoomStage.setPointerCapture?.(e.pointerId);
    touches.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if (touches.size === 2) pinch = { distance:separation(),zoom };
  });
  zoomStage?.addEventListener('pointermove',e => {
    const old = touches.get(e.pointerId);
    if (!old) return;
    touches.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if (touches.size === 2 && pinch?.distance) setZoom(pinch.zoom*separation()/pinch.distance);
    else if (touches.size === 1 && zoom > 1) { offset.x += e.clientX-old.x; offset.y += e.clientY-old.y; drawZoom(); }
  });
  for (const event of ['pointerup','pointercancel','lostpointercapture']) zoomStage?.addEventListener(event,e => { touches.delete(e.pointerId); pinch = null; });
  zoomRoot?.addEventListener('keydown',e => {
    if (e.key === 'Escape') { e.stopPropagation(); window.closeAvatarZoom(); }
    if (e.key === '+' || e.key === '-') window.stepAvatarZoom(e.key === '+' ? 1 : -1);
    if (e.key === 'Tab') {
      const controls = [...zoomRoot.querySelectorAll('button:not(:disabled)')];
      if (e.shiftKey ? document.activeElement === controls[0] : document.activeElement === controls.at(-1)) {
        e.preventDefault(); (e.shiftKey ? controls.at(-1) : controls[0]).focus();
      }
    }
  });

  const covers = new Map();
  const luminance = rgb => rgb.reduce((value,n,i) => {
    n /= 255;
    return value + [0.2126,.7152,.0722][i] * (n <= .04045 ? n/12.92 : ((n+.055)/1.055)**2.4);
  },0);
  function imageShade(url) {
    if (covers.has(url)) return covers.get(url);
    const shade = new Promise(resolve => {
      const image = new Image();
      image.crossOrigin = 'anonymous';
      image.onload = () => {
        try {
          const canvas = document.createElement('canvas'); canvas.width = canvas.height = 12;
          const ctx = canvas.getContext('2d'); ctx.drawImage(image,0,0,12,12);
          const pixels = ctx.getImageData(0,0,12,12).data;
          let total = 0;
          for (let i = 0; i < pixels.length; i += 4) total += luminance([pixels[i],pixels[i+1],pixels[i+2]])*pixels[i+3]/255;
          resolve(total/144 >= .29);
        } catch (_) { resolve(false); }
      };
      image.onerror = () => resolve(false); image.src = url;
    });
    if (covers.size >= 64) covers.delete(covers.keys().next().value);
    covers.set(url,shade); return shade;
  }
  window.paintChatCoverInk = (bubble,gift,url,preset) => {
    if (!bubble?.classList.contains('msg-cover')) return;
    const color = /^#[a-f0-9]{6}$/i.test(gift?.c || '') ? gift.c : '';
    if (color) bubble.classList.toggle('bb-light-cover',luminance(color.slice(1).match(/../g).map(n => parseInt(n,16))) >= .29);
    else if (url) imageShade(url).then(light => bubble.classList.toggle('bb-light-cover',light));
    else bubble.classList.toggle('bb-light-cover',preset === 'cover_gold');
  };

  window.openChatGames = () => {
    if (document.getElementById('tg-chat-games')) return;
    const layer = document.createElement('div');
    layer.id = 'tg-chat-games'; layer.className = 'g-dlg';
    layer.innerHTML = '<section class="g-card" role="dialog" aria-modal="true" aria-labelledby="bb-chat-games-title" style="--a:#c98fff;--b:#7a3ae0;--e:#3f1d93;--gl:rgba(140,70,230,.5);--t:#fff"><button type="button" class="g-x" aria-label="بستن">×</button><div class="g-dico"><div class="g-dsvg"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><use href="#i-game"/></svg></div></div><h3 class="g-dt" id="bb-chat-games-title">بازی‌های گپ</h3><div class="bb-dialog-game-list"></div></section>';
    const close = () => layer.remove();
    layer.onclick = e => { if (e.target === layer) close(); };
    layer.onkeydown = e => { if (e.key === 'Escape') close(); };
    layer.querySelector('.g-x').onclick = close;
    const source = chatState.type === 'pm' ? 'private' : 'chat';
    const choices = [
      ['نقاشی — دونفره یا گروهی', 'scoring', () => window.openGameRoomComposer()],
      ['منچ — ۲ یا ۴ نفره', 'ludo', () => window.openLudoPicker(source)],
      ['شطرنج — دونفره یا با ربات', 'chess', () => window.openChessPicker(source)],
      ['بیلیارد — آنلاین یا با ربات', 'billiards', () => window.openBilliardsPicker(source)]
    ];
    for (const [name, game, open] of choices) {
      const item = document.createElement('button');
      item.type = 'button'; item.className = 'g-more g-start'; item.innerHTML = sourceGameArt(game) + '<span></span>';
      item.lastElementChild.textContent = name;
      item.onclick = () => { close(); open(); };
      layer.querySelector('.bb-dialog-game-list').append(item);
    }
    document.body.append(layer);
    layer.querySelector('button')?.focus();
  };
})();
