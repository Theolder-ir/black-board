(() => {
  'use strict';

  const maxBytes = 5 * 1024 * 1024;
  const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
  let deps, xhr, attempt, busy = false, aborted = false, recorder, requesting = false;
  let meterTimer;

  function readBlob(blob, dataUrl = false) {
    if (!dataUrl && typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(Error('فایل کامل خوانده نشد'));
      if (dataUrl) reader.readAsDataURL(blob); else reader.readAsArrayBuffer(blob);
    });
  }

  function bar(label, pct, failed = false) {
    const node = document.getElementById('chat-upload-bar');
    if (!node) return;
    node.classList.add('active');
    node.classList.toggle('failed', failed);
    node.querySelector('.cub-label').textContent = label;
    node.querySelector('.cub-fill').style.width = pct + '%';
    node.querySelector('.cub-pct').textContent = failed ? '' : pct + '٪';
    node.querySelector('.cub-retry').style.display = failed ? '' : 'none';
  }

  function hide() { document.getElementById('chat-upload-bar')?.classList.remove('active', 'failed'); }

  function abort() {
    aborted = true; attempt = null;
    xhr?.abort(); hide();
  }

  function post(item, hash, compatibilityBody = null) {
    return new Promise((resolve, reject) => {
      xhr = new XMLHttpRequest();
      const query = new URLSearchParams({ kind: item.kind, key: item.key });
      if (item.target.room) query.set('room', item.target.room);
      else query.set('to', item.target.to);
      if (item.target.replyTo) query.set('replyTo', item.target.replyTo);
      xhr.open('POST', '/api/chat-media?' + query);
      xhr.setRequestHeader('Content-Type', compatibilityBody ? 'application/json' : 'application/octet-stream');
      xhr.setRequestHeader('Authorization', 'Bearer ' + item.token);
      if (!compatibilityBody) {
        xhr.setRequestHeader('X-Media-Length', String(item.blob.size));
        xhr.setRequestHeader('X-Media-SHA256', hash);
        if (item.caption) xhr.setRequestHeader('X-Media-Caption', encodeURIComponent(item.caption));
      }
      xhr.timeout = 90000;
      xhr.upload.onprogress = e => { if (!aborted && e.lengthComputable) bar(e.loaded === e.total ? 'در حال ثبت پیام…' : 'در حال ارسال…', Math.round(e.loaded / e.total * 100)); };
      xhr.onload = () => {
        let data;
        try { data = JSON.parse(xhr.responseText); } catch (_) {}
        if (xhr.status >= 200 && xhr.status < 300 && data?.success && data.id) return resolve(data);
        const error = Error(data?.error || (xhr.status === 413 ? 'حجم فایل بیش از ۵ مگابایت است' : 'پاسخ معتبر از سرور نرسید'));
        error.useJson = data?.code === 'INTEGRITY' || (!data || typeof data.success !== 'boolean') && [400,403,405,406,411,413,415,422,431,502,503,504].includes(xhr.status);
        error.noRetry = !!data?.quotaExceeded || xhr.status === 413 || xhr.status === 415;
        reject(error);
      };
      xhr.onerror = () => reject(Object.assign(Error('ارتباط قطع شد؛ دوباره تلاش کن'), { useJson: true }));
      xhr.ontimeout = () => reject(Object.assign(Error('ارسال طول کشید؛ دوباره تلاش کن'), { useJson: true }));
      xhr.onabort = () => reject(Error('لغو شد'));
      xhr.send(compatibilityBody || item.blob);
    });
  }

  async function run(item) {
    if (!item || busy || !deps) return;
    if (item.token !== deps.token()) { attempt = null; hide(); return; }
    busy = true; aborted = false;
    bar('در حال آماده کردن فایل…', 0);
    try {
      if (!item.hash) item.hash = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', await readBlob(item.blob))));
      if (aborted || item.token !== deps.token()) return;
      let data;
      try { data = await post(item, item.hash); }
      catch (error) {
        if (!error.useJson || aborted || item.token !== deps.token()) throw error;
        const metadata = { length: item.blob.size, sha256: item.hash, caption: item.caption };
        const canceled = () => aborted || item.token !== deps.token();
        if (item.blob.size <= 512 * 1024 || !window.BBUploadParts) {
          const encoded = String(await readBlob(item.blob, true)).split(',')[1];
          if (!encoded || canceled()) return;
          try { data = await post(item, item.hash, JSON.stringify({ bytes: encoded, ...metadata })); }
          catch (e) { if (!e.useJson || !window.BBUploadParts || canceled()) throw e; }
        }
        if (!data) {
          const parts = await window.BBUploadParts.stage(item.blob, 'chat', item.token, p => { if (!canceled()) bar('در حال ارسال فایل…', p); }, canceled);
          if (canceled()) return;
          data = await post(item, item.hash, JSON.stringify({ parts, ...metadata }));
        }
      }
      attempt = null; hide();
      if (data.quota) deps.quota(data.quota);
      if (!aborted && deps.token() === item.token) deps.accept(data, item.target);
    } catch (error) {
      if (aborted) return;
      if (error.noRetry) { attempt = null; hide(); deps.notify(error.message, 'error'); }
      else bar(error.message || 'ارسال کامل نشد', 100, true);
    } finally { xhr = null; busy = false; }
  }

  async function send(kind, blob, { caption = '', target = deps?.target() } = {}) {
    if (!target || !deps.token()) return;
    if (busy) return deps.notify('صبر کن تا ارسال قبلی تمام شود', 'error');
    if (!(blob instanceof Blob) || !blob.size || blob.size > maxBytes) return deps.notify('حجم فایل باید کمتر از ۵ مگابایت باشد', 'error');
    if (!window.crypto?.subtle) return deps.notify('برای ارسال فایل به اتصال امن نیاز است', 'error');
    const key = hex(crypto.getRandomValues(new Uint8Array(16)));
    const cleanCaption = String(caption || '').trim().slice(0, 500).replace(/[\uD800-\uDBFF]$/, '');
    attempt = { kind, blob, caption: cleanCaption, key, token: deps.token(), target };
    deps.clearReply(target);
    await run(attempt);
  }

  function voiceButtons(state) {
    clearInterval(meterTimer);
    const meter = document.getElementById('voice-note-meter');
    if (meter) {
      meter.hidden = state === 'idle';
      meter.dataset.state = state;
      meter.querySelector('button').hidden = state !== 'recording';
      const label = meter.querySelector('.voice-note-label'), time = meter.querySelector('time');
      label.textContent = state === 'recording' ? 'در حال ضبط پیام صوتی' : 'در حال ارسال پیام صوتی';
      if (state === 'recording') {
        const start = Date.now(); time.textContent = '00:00';
        meterTimer = setInterval(() => {
          const s = Math.floor((Date.now() - start) / 1000);
          time.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
        }, 500);
      }
    }
    for (const id of ['voice-btn', 'voice-spinner-btn']) {
      const node = document.getElementById(id);
      if (!node) continue;
      if (node._initialVoice === undefined) node._initialVoice = node.innerHTML;
      node.classList.toggle('recording', state === 'recording');
      node.classList.toggle('sending', state === 'sending');
      node.innerHTML = state === 'recording' ? '■' : state === 'sending' ? '…' : node._initialVoice;
    }
  }

  async function toggleVoice() {
    if (recorder?.state === 'recording') { recorder.stop(); return; }
    if (busy || recorder || requesting || !deps) return;
    const target = deps.target();
    if (!target) return;
    requesting = true;
    let stream;
    try {
      if (!(await deps.quotaOk('voice'))) return;
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find(t => MediaRecorder.isTypeSupported?.(t));
      const rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 56_000 });
      const chunks = [];
      const start = Date.now();
      let bytes = 0, timer, invalid = false;
      const release = () => { clearTimeout(timer); stream.getTracks().forEach(t => t.stop()); };
      recorder = rec;
      rec.ondataavailable = ev => {
        if (ev.data.size) { bytes += ev.data.size; chunks.push(ev.data); }
        if (bytes > maxBytes - 96 * 1024 && rec.state === 'recording') rec.stop();
      };
      rec.onstop = async () => {
        release();
        const blob = new Blob(chunks, { type: rec.mimeType || mime });
        if (!invalid && blob.size && Date.now() - start >= 600) {
          voiceButtons('sending');
          await send('voice', blob, { target });
        } else if (!invalid) deps.notify('ضبط خیلی کوتاه بود', 'error');
        recorder = null; voiceButtons('idle');
      };
      rec.onerror = () => { invalid = true; release(); recorder = null; voiceButtons('idle'); deps.notify('خطا در ضبط صدا', 'error'); };
      rec.start(1000);
      timer = setTimeout(() => {
        if (rec.state === 'recording') { deps.notify('سقف پیام صوتی رسید؛ در حال ارسال'); rec.stop(); }
      }, 8 * 60_000);
      voiceButtons('recording');
    } catch (error) {
      stream?.getTracks().forEach(t => t.stop()); recorder = null;
      voiceButtons('idle'); deps.notify(error?.message && error.message.includes('پشتیبانی') ? error.message : 'میکروفن در دسترس نیست', 'error');
    } finally { requesting = false; }
  }

  window.BBChatMedia = { setup(options) { deps = options; }, send, busy: () => busy || !!recorder || requesting, maxBytes, target: () => deps?.target() };
  window.toggleVoice = toggleVoice;
  window.cancelMediaUpload = abort;
  window.hideUploadBar = hide;
  window.retryLastMedia = () => run(attempt);
  window.retryChatImage = button => {
    const image = button.parentElement.querySelector('img');
    try {
      const url = new URL(image.dataset.media, location.href);
      if (!['http:', 'https:'].includes(url.protocol)) return;
      url.searchParams.set('_retry', Date.now());
      image.loading = 'eager';
      image.src = url.href;
    } catch (_) {}
  };
})();

/* پیش‌نمایش کارت هدیه فقط از لینک هم‌دامنه و با ورود کارت به محدودهٔ دید بارگیری می‌شود. */
function chatGiftCode(content) {
  const input = String(content || '').trim();
  if (!/^(?:https?:\/\/[^\s/]+)?\/gift\/[a-z0-9]{5,24}\/?$/i.test(input)) return '';
  try {
    const url = new URL(input,location.origin);
    return url.origin === location.origin ? url.pathname.split('/')[2] : '';
  } catch (_) { return ''; }
}

const chatGiftData = new Map();
const chatGiftObserver = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting && entry.target.isConnected) continue;
    chatGiftObserver.unobserve(entry.target);
    if (entry.isIntersecting) showChatGiftArt(entry.target);
  }
},{rootMargin:'100px'}) : null;

function watchChatGift(card) {
  if (chatGiftObserver) chatGiftObserver.observe(card); else showChatGiftArt(card);
}

async function showChatGiftArt(card) {
  const code = card.dataset.chatGift;
  if (!chatGiftData.has(code)) {
    if (chatGiftData.size >= 64) chatGiftData.delete(chatGiftData.keys().next().value);
    chatGiftData.set(code,fetch('/api/gifts/code/' + encodeURIComponent(code)).then(r => r.json()).then(data => {
      if (!data.success || !data.gift) throw Error();
      return data.gift;
    }).catch(() => { chatGiftData.delete(code); return null; }));
  }
  const gift = await chatGiftData.get(code);
  if (!card.isConnected) return;
  const art = card.firstElementChild;
  if (!gift) { art.hidden = true; return; }
  card.lastElementChild.textContent = gift.title || 'هدیهٔ بلک بورد';
  card.onclick = event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault(); event.stopPropagation();
    openGiftView(gift,!!currentUser && gift.owner === currentUser.username);
  };
  const fallback = document.createElement('span'); fallback.textContent = gift.emoji || '✦'; fallback.className = 'gt-em';
  art.append(fallback);
  if (gift.png) {
    const img = document.createElement('img'); img.alt = ''; img.decoding = 'async';
    img.onload = () => { fallback.hidden = true; art.classList.remove('bb-media-wait'); };
    img.onerror = () => { img.remove(); art.classList.remove('bb-media-wait'); };
    img.src = gift.png; art.append(img);
  } else art.classList.remove('bb-media-wait');
  if (gamePref('giftanim') && !gamePref('lite') && (gift.anim || gift.tgs)) playGiftAnim(art,gift.anim || gift.tgs,gift.tgs);
}

/* پخش پیام صوتی: موج قابل جابه‌جایی، با یک پخش‌کنندهٔ فعال در هر زمان. */
const chatVoiceBars = Array.from({ length:32 }, (_,i) => `<i style="height:${23 + Math.round(Math.abs(Math.sin(i * 1.73) * Math.cos(i * .49)) * 77)}%"></i>`).join('');
function chatVoiceHtml(url) {
  return `<div class="bb-voice-player" dir="ltr"><audio preload="none" src="${url}"></audio>
    <button type="button" class="bb-voice-play" aria-label="پخش پیام صوتی"><svg viewBox="0 0 24 24" aria-hidden="true">
      <path class="bb-voice-play-icon" d="M8 5v14l12-7z"/><path class="bb-voice-pause-icon" d="M7 5h4v14H7zm6 0h4v14h-4z"/></svg></button>
    <div class="bb-voice-detail"><label class="bb-voice-wave"><span aria-hidden="true">${chatVoiceBars}</span>
      <span aria-hidden="true" class="bb-voice-played">${chatVoiceBars}</span><input type="range" min="0" max="1000" value="0" aria-label="موقعیت پخش پیام صوتی"></label>
      <time>0:00</time></div></div>`;
}

(() => {
  const list = document.getElementById('messages-list');
  if (!list) return;
  let active;
  const time = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2,'0')}`;
  function update(player, audio) {
    const running = !audio.paused && !audio.ended;
    const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
    const progress = duration ? Math.min(1, audio.currentTime / duration) : 0;
    player.classList.toggle('playing', running);
    player.querySelector('button').setAttribute('aria-label', running ? 'توقف پیام صوتی' : 'پخش پیام صوتی');
    player.querySelector('input').value = String(Math.round(progress * 1000));
    player.style.setProperty('--bb-played', (progress * 100) + '%');
    player.querySelector('time').textContent = time(audio.currentTime || duration);
  }
  list.addEventListener('click', e => {
    const player = e.target.closest('.bb-voice-player');
    if (!player) return;
    e.stopPropagation();
    if (!e.target.closest('button')) return;
    const audio = player.querySelector('audio');
    if (!audio.paused) { audio.pause(); return; }
    if (active !== audio) active?.pause();
    active = audio;
    player.classList.add('bb-voice-loading');
    audio.play().catch(() => {
      player.classList.remove('bb-voice-loading');
      if (active === audio && audio.error) window.toast?.('پخش پیام صوتی ممکن نیست', 'error');
    });
  }, true);
  list.addEventListener('input', e => {
    const player = e.target.closest('.bb-voice-player');
    const audio = player?.querySelector('audio');
    if (audio && Number.isFinite(audio.duration)) audio.currentTime = Number(e.target.value) / 1000 * audio.duration;
  });
  for (const type of ['timeupdate','loadedmetadata','durationchange','play','pause','ended']) {
    list.addEventListener(type, e => {
      const player = e.target.closest?.('.bb-voice-player');
      if (player && e.target.tagName === 'AUDIO') update(player, e.target);
    }, true);
  }
  for (const type of ['playing','waiting','stalled','pause','error','ended']) {
    list.addEventListener(type,e => {
      if (e.target.tagName !== 'AUDIO') return;
      e.target.closest('.bb-voice-player')?.classList.toggle('bb-voice-loading',!e.target.paused && (type === 'waiting' || type === 'stalled'));
    },true);
  }
  new MutationObserver(() => { if (active && !active.isConnected) { active.pause(); active = null; } }).observe(list,{ childList:true });
  window.pauseChatVoice = () => active?.pause();
})();
