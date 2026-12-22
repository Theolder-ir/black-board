(() => {
  const dock = document.getElementById('bbn-dock');
  if (!dock) return;
  const shell = dock.parentElement;
  const rings = shell.querySelector('.bbn-rings');
  const track = dock.querySelector('.bbn-track');
  const skin = track.querySelector('.bbn-skin');
  const canvas = shell.querySelector('.bbn-fx');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

  const accents = {
    shop: ['#fbbf24', 523.25],
    leaderboard: ['#f97316', 587.33],
    playboard: ['#f43f5e', 659.25],
    chats: ['#22d3ee', 783.99],
    settings: ['#34d399', 880.0]
  };

  const artwork = {
    chats: gold => `
      <rect x="56" y="34" width="42" height="32" rx="9" fill="#e2e8f0" stroke="#475569" stroke-width="2.5"/>
      <circle cx="71" cy="50" r="3" fill="#1e293b"/>
      <circle cx="82" cy="50" r="3" fill="#1e293b"/>
      <rect x="20" y="22" width="56" height="40" rx="11" fill="#00d2ff" stroke="#0369a1" stroke-width="3"/>
      <polygon points="34,61 28,74 46,61" fill="#00d2ff" stroke="#0369a1" stroke-width="2.5"/>
      <circle cx="36" cy="42" r="4" fill="#082f49"/>
      <circle cx="48" cy="42" r="4" fill="#082f49"/>
      <circle cx="60" cy="42" r="4" fill="#082f49"/>
      <polygon points="80,14 90,17 83,31 77,29" fill="${gold}"/>
      <polygon points="94,23 102,29 90,37 86,33" fill="${gold}"/>`,
    shop: gold => `
      <rect x="33" y="36" width="54" height="38" rx="4" fill="#f59e0b" stroke="#78350f" stroke-width="2.5"/>
      <rect x="48" y="45" width="24" height="22" rx="4" fill="#0284c7" stroke="#1e3a8a" stroke-width="2.5"/>
      <path d="M22,38 L32,18 L88,18 L98,38 Z" fill="#ef4444" stroke="#7f1d1d" stroke-width="2.5"/>
      <path d="M44,18 L55,18 L52,38 L39,38 Z" fill="#f8fafc"/>
      <path d="M66,18 L77,18 L81,38 L68,38 Z" fill="#f8fafc"/>
      <circle cx="36" cy="63" r="11" fill="${gold}" stroke="#78350f" stroke-width="2"/>
      <rect x="74" y="50" width="24" height="19" rx="3" fill="#dc2626" stroke="#78350f" stroke-width="2"/>
      <path d="M74,58 L98,58" stroke="#fbbf24" stroke-width="3"/>`,
    settings: gold => `
      <circle cx="60" cy="45" r="27" fill="#cbd5e1" stroke="#475569" stroke-width="3" stroke-dasharray="10 6"/>
      <circle cx="60" cy="45" r="21" fill="#e2e8f0" stroke="#64748b" stroke-width="2.5"/>
      <circle cx="60" cy="45" r="15" fill="#4c1d95" stroke="${gold}" stroke-width="3.5"/>
      <path d="M52,53 L64,41 A6,6 0 1,0 58,35 L46,47 Z" fill="#f8fafc" stroke="#334155" stroke-width="1.5"/>`,
    playboard: gold => `
      <path d="M26,64 C18,46 22,28 34,20" fill="none" stroke="${gold}" stroke-width="5" stroke-linecap="round"/>
      <path d="M94,64 C102,46 98,28 86,20" fill="none" stroke="${gold}" stroke-width="5" stroke-linecap="round"/>
      <g transform="translate(60,42) rotate(42)">
        <rect x="-4" y="-30" width="8" height="44" rx="2" fill="#e2e8f0" stroke="#475569" stroke-width="2"/>
        <rect x="-11" y="12" width="22" height="5" rx="2" fill="${gold}"/>
      </g>
      <g transform="translate(60,42) rotate(-42)">
        <rect x="-4" y="-30" width="8" height="44" rx="2" fill="#f8fafc" stroke="#475569" stroke-width="2"/>
        <rect x="-11" y="12" width="22" height="5" rx="2" fill="${gold}"/>
      </g>
      <polygon points="60,54 64,62 72,63 66,68 68,76 60,72 52,76 54,68 48,63 56,62" fill="${gold}"/>`,
    leaderboard: gold => `
      <rect x="25" y="52" width="22" height="22" rx="3" fill="#94a3b8" stroke="#334155" stroke-width="2"/>
      <text x="36" y="68" text-anchor="middle" font-size="14" font-weight="900" fill="#1e293b">2</text>
      <rect x="73" y="55" width="22" height="19" rx="3" fill="#d97706" stroke="#78350f" stroke-width="2"/>
      <text x="84" y="70" text-anchor="middle" font-size="13" font-weight="900" fill="#451a03">3</text>
      <rect x="46" y="46" width="28" height="28" rx="4" fill="${gold}" stroke="#78350f" stroke-width="2"/>
      <text x="60" y="67" text-anchor="middle" font-size="17" font-weight="900" fill="#fff">1</text>
      <path d="M44,14 L76,14 L71,36 C68,42 52,42 49,36 Z" fill="${gold}" stroke="#78350f" stroke-width="2"/>`
  };

  function badgeSvg(page, label) {
    const id = `bbn-${page}`;
    return `<svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="${id}-face" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#9333ea"/><stop offset="55%" stop-color="#4c1d95"/><stop offset="100%" stop-color="#2e1065"/>
        </linearGradient>
        <linearGradient id="${id}-rim" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#e879f9"/><stop offset="50%" stop-color="#a855f7"/><stop offset="100%" stop-color="#581c87"/>
        </linearGradient>
        <linearGradient id="${id}-gold" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#fef08a"/><stop offset="50%" stop-color="#f59e0b"/><stop offset="100%" stop-color="#b45309"/>
        </linearGradient>
        <linearGradient id="${id}-label" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#6d28d9"/><stop offset="100%" stop-color="#1e1b4b"/>
        </linearGradient>
      </defs>
      <polygon points="32,8 88,8 112,32 112,86 88,110 32,110 8,86 8,32" fill="url(#${id}-face)" stroke="url(#${id}-rim)" stroke-width="5" stroke-linejoin="round"/>
      <polygon points="35,14 85,14 105,35 105,80 85,100 35,100 15,80 15,35" fill="none" stroke="#c084fc" stroke-opacity=".35" stroke-width="2"/>
      ${artwork[page](`url(#${id}-gold)`)}
      <g transform="translate(0, 2)">
        <polygon points="18,74 102,74 112,85 112,101 100,112 20,112 8,101 8,85" fill="url(#${id}-gold)" stroke="#451a03" stroke-width="2.5" stroke-linejoin="round"/>
        <polygon points="22,78 98,78 106,86 106,99 97,107 23,107 14,99 14,86" fill="url(#${id}-label)" stroke="#a855f7" stroke-width="1.5"/>
        <text class="bbn-label" x="60" y="99" text-anchor="middle" font-size="22" fill="#fff" stroke="#090414" stroke-width="4" paint-order="stroke">${label}</text>
      </g>
    </svg>`;
  }

  function colorLayer(host, style, content) {
    const layer = document.createElement('div');
    layer.className = 'bbn-th';
    layer.style.cssText = style;
    layer.innerHTML = content;
    host.append(layer);
    return layer;
  }

  const tabs = [...dock.querySelectorAll('.bbn-slot')].map((slot, index) => {
    const { page } = slot.dataset;
    const [color, note] = accents[page];
    const rgb = color.slice(1).match(/../g).map(hex => parseInt(hex, 16));
    const tint = alpha => `rgba(${rgb.join(',')},${alpha})`;
    const dark = `rgb(${rgb.map(channel => Math.floor(channel * .4)).join(',')})`;
    const style = `--tab-color:${color};--tab-dark:${dark};--tab-shadow:${tint(.45)};--tab-light:${tint(.7)};--tab-tint:${tint(.38)}`;
    slot.style.setProperty('--tab-icon-glow', tint(.5));
    slot.style.setProperty('--tab-press', tint(.55));
    const icon = slot.querySelector('.bbn-icon-in');
    const image = icon.querySelector('img');
    const showFallback = () => {
      image?.remove();
      icon.insertAdjacentHTML('afterbegin', badgeSvg(page, slot.getAttribute('aria-label')));
    };
    if (!image || (image.complete && !image.naturalWidth)) showFallback();
    else image.addEventListener('error', showFallback, { once: true });
    const layers = [colorLayer(rings, style, '<i class="bbn-rg"></i>'),
      colorLayer(skin, style, '<i class="bbn-sk"></i>'),
      colorLayer(track, style, '<i class="bbn-gw"></i><i class="bbn-gm"></i>')];
    return { page, slot, index, color, note, layers };
  });

  let currentTab;
  function select(page) {
    const next = tabs.find(tab => tab.page === page);
    if (!next || next === currentTab) return;
    currentTab = next;
    track.style.setProperty('--bbn-i', next.index);
    for (const tab of tabs) {
      const selected = tab === next;
      tab.slot.classList.toggle('active', selected);
      tab.slot.setAttribute('aria-selected', String(selected));
      tab.slot.tabIndex = selected ? 0 : -1;
      for (const layer of tab.layers) layer.classList.toggle('on', selected);
    }
  }

  let audio, bus, noise, clickAudio;
  try {
    clickAudio = new Audio('/assets/game/nav-click.mp3');
    clickAudio.preload = 'auto';
    clickAudio.volume = .65;
    clickAudio.load?.();
  } catch (_) { clickAudio = null; }
  function playClick(note) {
    if (clickAudio) {
      try {
        clickAudio.currentTime = 0;
        const played = clickAudio.play();
        if (played && typeof played.catch === 'function') {
          played.catch(() => playChime(note).catch(() => {}));
        }
        return;
      } catch (_) {}
    }
    playChime(note).catch(() => {});
  }
  async function playChime(note) {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    if (!audio) {
      audio = new Audio({ latencyHint: 'interactive' });
      const compressor = audio.createDynamicsCompressor();
      bus = audio.createGain();
      bus.gain.value = .55;
      bus.connect(compressor);
      compressor.connect(audio.destination);
      noise = audio.createBuffer(1, audio.sampleRate * .3, audio.sampleRate);
      const samples = noise.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    }
    if (audio.state === 'suspended') await audio.resume();
    if (audio.state !== 'running') return;
    const time = audio.currentTime + .004;
    for (const [pitch, amplitude, duration] of [[1, .42, .85], [2.76, .16, .4], [5.4, .06, .18]]) {
      const bell = audio.createOscillator(), volume = audio.createGain();
      bell.frequency.value = note * pitch;
      volume.gain.setValueAtTime(0, time);
      volume.gain.linearRampToValueAtTime(amplitude, time + .005);
      volume.gain.exponentialRampToValueAtTime(.0001, time + duration);
      bell.connect(volume);
      volume.connect(bus);
      bell.start(time);
      bell.stop(time + duration + .02);
    }
    const air = audio.createBufferSource(), filter = audio.createBiquadFilter(), airVolume = audio.createGain();
    air.buffer = noise;
    filter.type = 'bandpass';
    filter.Q.value = 1.4;
    filter.frequency.setValueAtTime(note, time);
    filter.frequency.exponentialRampToValueAtTime(note * 6, time + .16);
    airVolume.gain.setValueAtTime(.0001, time);
    airVolume.gain.exponentialRampToValueAtTime(.16, time + .05);
    airVolume.gain.exponentialRampToValueAtTime(.0001, time + .2);
    air.connect(filter);
    filter.connect(airVolume);
    airVolume.connect(bus);
    air.start(time);
    air.stop(time + .22);

    const bass = audio.createOscillator(), bassVolume = audio.createGain();
    bass.frequency.setValueAtTime(150, time);
    bass.frequency.exponentialRampToValueAtTime(55, time + .12);
    bassVolume.gain.setValueAtTime(.3, time);
    bassVolume.gain.exponentialRampToValueAtTime(.0001, time + .14);
    bass.connect(bassVolume);
    bassVolume.connect(bus);
    bass.start(time);
    bass.stop(time + .16);
  }

  const sprites = new Map();
  const sparks = [];
  let context, pixelRatio, frame = 0, lastTime = 0;
  function sparkSprite(color) {
    if (sprites.has(color)) return sprites.get(color);
    const sprite = document.createElement('canvas');
    sprite.width = sprite.height = 32;
    const ctx = sprite.getContext('2d');
    const glow = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
    glow.addColorStop(0, '#fff');
    glow.addColorStop(.25, color);
    glow.addColorStop(1, 'transparent');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 32, 32);
    sprites.set(color, sprite);
    return sprite;
  }

  function drawSparks(time) {
    const delta = Math.min((time - lastTime) / 1000, .033);
    lastTime = time;
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, canvas.width / pixelRatio, canvas.height / pixelRatio);
    context.globalCompositeOperation = 'lighter';
    let visible = 0;
    for (const spark of sparks) {
      spark.life -= delta * 1.7;
      if (spark.life <= 0) continue;
      spark.vy += 460 * delta;
      spark.x += spark.vx * delta;
      spark.y += spark.vy * delta;
      context.globalAlpha = spark.life;
      const size = spark.size * (.5 + spark.life * .5);
      context.drawImage(spark.sprite, spark.x - size / 2, spark.y - size / 2, size, size);
      sparks[visible++] = spark;
    }
    sparks.length = visible;
    frame = visible ? requestAnimationFrame(drawSparks) : 0;
    if (!visible) canvas.hidden = true;
  }

  function burst(tab) {
    context = context || canvas.getContext('2d');
    if (!context) return;
    const width = dock.offsetWidth + 160, height = dock.offsetHeight + 240;
    pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(width * pixelRatio) || canvas.height !== Math.round(height * pixelRatio)) {
      canvas.width = Math.round(width * pixelRatio);
      canvas.height = Math.round(height * pixelRatio);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
    const { slot } = tab;
    const x = slot.offsetLeft + slot.offsetWidth / 2 + 80;
    const y = slot.offsetTop + slot.offsetHeight / 2 + 232;
    for (let i = 0; i < 22; i++) {
      const angle = Math.random() * 2 * Math.PI;
      const speed = 70 + Math.random() * 170;
      sparks.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 110, life: 1,
        size: 10 + Math.random() * 14, sprite: sparkSprite(Math.random() > .4 ? tab.color : '#fde047') });
    }
    canvas.hidden = false;
    if (!frame) {
      lastTime = performance.now();
      frame = requestAnimationFrame(drawSparks);
    }
  }

  function ripple(slot, point) {
    const rect = slot.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height) * 1.4;
    const x = point.clicked ? point.x - rect.left : rect.width / 2;
    const y = point.clicked ? point.y - rect.top : rect.height / 2;
    const el = document.createElement('span');
    el.className = 'bbn-ripple';
    el.style.cssText = `width:${size}px;height:${size}px;left:${x - size / 2}px;top:${y - size / 2}px`;
    slot.querySelector('.bbn-ripple')?.remove();
    el.addEventListener('animationend', () => el.remove(), { once: true });
    el.addEventListener('animationcancel', () => el.remove(), { once: true });
    slot.append(el);
  }

  function afterPaint(fn) {
    requestAnimationFrame(() => requestAnimationFrame(fn));
  }

  function activate(tab, event) {
    const effects = !reduceMotion.matches && !document.body.classList.contains('lite-mode');
    const point = {
      x: Number(event.clientX) || 0,
      y: Number(event.clientY) || 0,
      clicked: event.type === 'click' && !!event.detail
    };
    if (tab !== currentTab) {
      const distance = Math.abs(tab.index - currentTab.index);
      window.goto(tab.page);
      if (event.isTrusted) {
        playClick(tab.note);
        window.buzz?.(10);
      }
      if (effects) {
        /* جلوه‌های بومی و بومِ جرقه‌ها بعد از رنگ‌شدنِ صفحهٔ تازه اجرا می‌شوند؛ پیش‌تر burst()
           با خواندنِ offsetWidth همان لحظه، چیدمانِ کلِ صفحهٔ سنگین را داخلِ کلیک مجبور می‌کرد
           و لمسِ تب را صدها میلی‌ثانیه معطل نگه می‌داشت. */
        afterPaint(() => {
          skin.animate?.([
            { transform: 'scale(1,1)' },
            { transform: `scale(${1.06 + .05 * distance},${.96 - .03 * distance})`, offset: .3 },
            { transform: 'scale(.97,1.03)', offset: .65 },
            { transform: 'scale(1,1)' }
          ], { duration: 600, easing: 'ease-out' });
          burst(tab);
          ripple(tab.slot, point);
        });
      }
    } else if (effects) {
      requestAnimationFrame(() => ripple(tab.slot, point));
    }
  }

  dock.addEventListener('click', event => {
    const tab = tabs.find(item => item.slot === event.target.closest('.bbn-slot'));
    if (tab) activate(tab, event);
  });
  dock.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const index = tabs.findIndex(tab => tab.slot === event.target);
    if (index < 0) return;
    event.preventDefault();
    const direction = event.key === 'ArrowLeft' ? 1 : -1; // ترتیبِ دیداری راست به چپ است.
    const tab = tabs[(index + direction + tabs.length) % tabs.length];
    activate(tab, event);
    tab.slot.focus();
  });

  window.BBGameDock = { select };
  select(dock.querySelector('.bbn-slot.active').dataset.page);
})();
