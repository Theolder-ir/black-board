(() => {
  'use strict';

  const prefix = 'room-voice-';
  const errors = {
    UNAVAILABLE: 'تماس صوتی در دسترس نیست', DENIED: 'دسترسی به این تماس مجاز نیست',
    BUSY: 'از دستگاه دیگر یا تماس فعلی خارج شو', FULL: 'ظرفیت تماس پر است',
    NOT_ACTIVE: 'تماس پایان یافته است', KICKED: 'از این تماس حذف شدی', MUTED: 'میکروفن از سمت مدیریت بسته است',
    PREMIUM: 'تماس صوتی مخصوص کاربران پرمیوم است'
  };
  const micIcon = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2z"/></svg>';
  const peers = new Map();
  let send, token, notify, view = '', status = null, call = null, ice = null;
  let renderControls, closeControls;
  let stream = null, micRequest = 0, pending = 0, joinRevision = 0, dialog, opener, resumeCall;
  const el = id => document.getElementById(id);
  const fa = n => Number(n).toLocaleString('fa-IR');
  const wire = (op, data = {}) => send?.(prefix + op, data) === true;
  const action = (op, data = {}) => call && wire(op, { callId: call.callId, ...data });
  const supported = () => typeof window.RTCPeerConnection === 'function' && typeof window.MediaStream === 'function';
  const self = () => call?.members.find(m => m.peerId === call.me);
  const other = id => call?.members.find(m => m.peerId === id);

  function button(text, handler, className = '') {
    const btn = document.createElement('button');
    btn.type = 'button'; btn.textContent = text; btn.className = className;
    btn.onclick = handler;
    return btn;
  }

  function roundControl(label, path, click, type) {
    const btn = button('', click, `gv-voice-round ${type}`);
    btn.innerHTML = `<span class="gv-voice-disc"><svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg></span><span></span>`;
    btn.lastElementChild.textContent = label;
    return btn;
  }
  let quiet = false, relayAudio = false;

  function openPanel() {
    if (!call) return;
    if (!dialog) {
      dialog = document.createElement('div');
      dialog.className = 'gv-voice-overlay'; dialog.hidden = true;
      dialog.innerHTML = '<section class="gv-voice-sheet" role="dialog" aria-modal="true" aria-labelledby="gv-voice-title" dir="rtl">' +
        '<button type="button" class="gv-voice-close" aria-label="کوچک کردن تماس">⌄</button>' +
        '<h2 id="gv-voice-title">گفتگوی صوتی</h2>' +
        '<p class="gv-voice-note" aria-live="polite"></p><ul class="gv-voice-members"></ul>' +
        '<div class="gv-voice-actions"></div></section>';
      if (renderControls) dialog.querySelector('.gv-voice-sheet').dir = document.documentElement.dir || 'ltr';
      dialog.querySelector('.gv-voice-close').onclick = closePanel;
      dialog.onclick = e => { if (e.target === dialog) closePanel(); };
      dialog.onkeydown = e => {
        if (e.key === 'Escape') closePanel();
        if (e.key !== 'Tab') return;
        const buttons = [...dialog.querySelectorAll('button:not([disabled])')].filter(b => b.getClientRects().length);
        const first = buttons[0], last = buttons[buttons.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
        if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
      };
      document.body.appendChild(dialog);
    }
    opener = document.activeElement;
    dialog.hidden = false;
    render();
    dialog.querySelector('.gv-voice-close').focus();
  }

  function closePanel() {
    if (dialog && !dialog.hidden) {
      dialog.hidden = true;
      closeControls?.();
      if (opener?.isConnected) opener.focus();
      render();
    }
  }

  function render() {
    const pin = el('room-voice-pin'), start = el('room-voice-start'), float = el('room-voice-float');
    const belongs = !!(view && call?.room === view);
    if (pin) {
      pin.hidden = !view || (!status?.active && !belongs);
      const count = status?.count ?? call?.members.length ?? 0;
      pin.querySelector('small').textContent = `${fa(count)} نفر · ${belongs ? 'باز کردن تماس' : status?.canJoin === false ? 'ویژهٔ پرمیوم' : 'پیوستن و شنیدن'}`;
      pin.disabled = !!pending;
    }
    if (start) {
      start.hidden = !view || !status?.canStart;
      start.disabled = !!pending;
      start.setAttribute('aria-label', status?.active ? 'پایان تماس برای همه' : 'شروع تماس صوتی');
      start.title = start.getAttribute('aria-label');
    }
    if (float) {
      float.hidden = !call || (dialog && !dialog.hidden);
      float.classList.toggle('voice-in-chat', !!document.getElementById('chatroom-screen')?.classList.contains('active'));
      float.classList.toggle('voice-mic-on', !!self()?.speaking);
    }
    if (!dialog || dialog.hidden || !call) return;
    const mine = self();
    const blocked = relayAudio ? window.BBLiveAudio?.blocked() : [...peers.values()].some(p => p.autoplayBlocked);
    const connected = relayAudio || [...peers.values()].some(p => p.pc.connectionState === 'connected' || ['connected','completed'].includes(p.pc.iceConnectionState));
    const note = dialog.querySelector('.gv-voice-note');
    note.textContent = blocked ? 'برای فعال کردن صدا، دکمهٔ «شنیدن» را بزن' :
      `${fa(call.members.length)} نفر · ${mine?.muted ? 'میکروفن بسته است' : mine?.speaking ? 'میکروفن روشن است' : connected || call.members.length < 2 ? 'در حال شنیدن' : 'در حال اتصال صدا'}`;
    dialog.classList.toggle('speaking', !!mine?.speaking);
    const visible = dialog.querySelector('.gv-voice-members');
    const active = document.activeElement?.dataset.voiceFocus;
    visible.replaceChildren(...call.members.map(m => {
      const row = document.createElement('li');
      row.className = 'gv-voice-member' + (m.speaking && !m.muted ? ' speaking' : '');
      const avatar = document.createElement('span'); avatar.className = 'gv-voice-initial'; avatar.textContent = String(m.name || '?').slice(0, 1);
      const name = document.createElement('span'); name.textContent = m.name + (m.peerId === call.me ? ' (شما)' : '');
      const state = document.createElement('small'); state.textContent = m.speaking && !m.muted ? 'میکروفن روشن' : 'شنونده';
      row.append(avatar, name, state);
      if (m.peerId !== call.me && call.manage) {
        const mute = button(m.muted ? 'رفع سکوت' : 'سکوت', () => action('mute', { to: m.peerId, on: !m.muted }));
        const kick = button('حذف', () => action('kick', { to: m.peerId }));
        mute.dataset.voiceFocus = 'mute:' + m.peerId; kick.dataset.voiceFocus = 'kick:' + m.peerId;
        mute.setAttribute('aria-label', (m.muted ? 'رفع سکوت ' : 'سکوت ') + m.name); kick.setAttribute('aria-label', 'حذف ' + m.name);
        row.append(mute, kick);
      }
      return row;
    }));
    const controls = dialog.querySelector('.gv-voice-actions');
    const micDisabled = !!mine?.muted || !navigator.mediaDevices?.getUserMedia;
    const toggleSound = () => {
      quiet = !quiet;
      if (relayAudio) { if (quiet) window.BBLiveAudio?.silence(); else window.BBLiveAudio?.arm(); }
      for (const p of peers.values()) { p.audio.muted = quiet || !other(p.id)?.speaking || other(p.id)?.muted; if (!quiet) tryPlay(p); }
      render();
    };
    if (renderControls) {
      renderControls(controls,{micOn:!!stream,micDisabled,quiet,mic:toggleMic,sound:toggleSound,chat:closePanel,leave:leaveCall});
    } else {
    const mic = roundControl(stream ? 'بی‌صدا کردن' : 'صدا‌دار کردن',
      '<path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2z"/>' +
      (stream ? '' : '<path stroke="currentColor" stroke-width="2" d="M3 3l18 18"/>'), toggleMic, 'gv-voice-mic');
    mic.disabled = micDisabled;
    mic.dataset.voiceFocus = 'mic';
    mic.setAttribute('aria-pressed', String(!!mine?.speaking));
    const sound = roundControl(quiet ? 'وصل صدا' : 'صدای تماس', '<path d="M3 9v6h4l5 4V5L7 9H3zm11 0v6c1.2-.8 2-1.8 2-3s-.8-2.2-2-3zm3-3v2c2 1 3 2.4 3 4s-1 3-3 4v2c3-1.2 5-3.4 5-6s-2-4.8-5-6z"/>', toggleSound, 'gv-voice-speaker');
    const chat = roundControl('گپ', '<path d="M4 4h16v12H9l-5 4V4zm3 4v2h10V8H7zm0 4v2h7v-2H7z"/>', () => { closePanel(); render(); }, 'gv-voice-chat');
    const leave = roundControl('ترک کردن', '<path d="M12 8c5 0 9 1.8 9 4v4a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-2c-2-1-6-1-8 0v2a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-4c0-2.2 4-4 9-4z"/>', leaveCall, 'gv-voice-leave');
    leave.dataset.voiceFocus = 'leave';
    controls.replaceChildren(sound, mic, chat, leave);
    }
    if (blocked) controls.append(button('شنیدن', () => { if (relayAudio) window.BBLiveAudio?.arm(); else for (const p of peers.values()) tryPlay(p); }));
    if (call.manage) {
      const end = button('پایان برای همه', () => action('end'), 'gv-voice-end'); end.dataset.voiceFocus = 'end';
      controls.append(end);
    }
    if (active) [...dialog.querySelectorAll('[data-voice-focus]')].find(n => n.dataset.voiceFocus === active)?.focus({ preventScroll: true });
  }

  function syncMic() {
    const track = stream?.getAudioTracks()[0] || null;
    if (track) track.enabled = !!self()?.speaking && !self()?.muted;
    if (relayAudio) {
      if (track?.enabled) window.BBLiveAudio?.capture(stream, frame => action('audio', { frame }));
      else window.BBLiveAudio?.stopInput();
      return;
    }
    for (const p of peers.values()) {
      if (p.sender && p.sender.track !== track) p.sender.replaceTrack(track).catch(() => {});
    }
  }

  function stopMic(sendOff) {
    micRequest++;
    stream?.getTracks().forEach(t => t.stop());
    stream = null;
    syncMic();
    if (sendOff) action('mic', { on: false });
  }

  async function toggleMic() {
    if (!call || self()?.muted) return;
    if (stream) { stopMic(true); render(); return; }
    if (relayAudio) window.BBLiveAudio?.arm();
    const epoch = ++micRequest, id = call.callId;
    try {
      const media = await navigator.mediaDevices.getUserMedia({ video: false, audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (epoch !== micRequest || id !== call?.callId || self()?.muted) { media.getTracks().forEach(t => t.stop()); return; }
      stream = media;
      const track = media.getAudioTracks()[0];
      if (!track) { stopMic(false); return; }
      track.enabled = false;
      track.onended = () => { if (stream === media) { stopMic(true); render(); } };
      syncMic();
      if (!action('mic', { on: true })) { stopMic(false); notify?.('اتصال برقرار نیست', 'error'); }
      setTimeout(() => {
        if (stream === media && !self()?.speaking) { stopMic(true); render(); }
      }, 6000);
      render();
    } catch (_) { if (epoch === micRequest) notify?.('دسترسی به میکروفن برقرار نشد', 'error'); }
  }

  function tryPlay(p) {
    if (!p.audio.srcObject) return;
    p.audio.play().then(() => {
      if (p.autoplayBlocked) { p.autoplayBlocked = false; render(); }
    }).catch(() => {
      if (peers.get(p.id) === p && !p.autoplayBlocked) { p.autoplayBlocked = true; render(); }
    });
  }

  function closePeer(id) {
    const p = peers.get(id);
    if (!p) return;
    peers.delete(id);
    clearTimeout(p.retryTimer);
    p.pc.close(); p.audio.srcObject = null; p.audio.remove();
  }

  async function offer(p, restart) {
    if (peers.get(p.id) !== p || p.pc.signalingState !== 'stable') return;
    await p.pc.setLocalDescription(await p.pc.createOffer(restart ? { iceRestart: true } : undefined));
    if (peers.get(p.id) === p) action('sdp', { to: p.id, type: 'offer', sdp: p.pc.localDescription.sdp });
  }

  function recover(p) {
    const state = p.pc.iceConnectionState;
    if (state === 'connected' || state === 'completed') { clearTimeout(p.retryTimer); p.retryTimer = 0; p.retries = 0; return; }
    if (!p.initiator || p.retryTimer || p.retries >= 3 || !['disconnected','failed'].includes(state)) return;
    p.retryTimer = setTimeout(() => {
      p.retryTimer = 0;
      if (peers.get(p.id) !== p || ['connected','completed','closed'].includes(p.pc.iceConnectionState)) return;
      p.retries++;
      p.chain = p.chain.then(async () => {
        if (p.pc.signalingState === 'have-local-offer') await p.pc.setLocalDescription({ type: 'rollback' });
        await offer(p, true);
      }).catch(() => {}).finally(() => recover(p));
    }, state === 'failed' ? 900 : 3500);
  }

  function getPeer(id) {
    if (relayAudio) return null;
    if (peers.has(id)) return peers.get(id);
    if (!ice || !supported() || !other(id) || call.me === id) return null;
    const pc = new RTCPeerConnection(ice);
    const audio = document.createElement('audio');
    audio.autoplay = true; audio.playsInline = true; audio.muted = true; audio.hidden = true;
    document.body.appendChild(audio);
    const initiator = call.me < id;
    const sender = initiator ? pc.addTransceiver('audio', { direction: 'sendrecv' }).sender : null;
    const p = { id, pc, audio, sender, candidates: [], chain: Promise.resolve(), initiator, retries: 0 };
    peers.set(id, p);
    pc.ontrack = ev => {
      if (ev.track.kind !== 'audio') return;
      audio.srcObject = new MediaStream([ev.track]);
      const m = other(id);
      audio.muted = quiet || !m?.speaking || m?.muted;
      tryPlay(p);
    };
    pc.onicecandidate = ev => { if (ev.candidate) action('ice', { to: id, candidate: ev.candidate.toJSON() }); };
    pc.oniceconnectionstatechange = () => {
      recover(p);
      render();
    };
    syncMic();
    if (p.initiator) p.chain = offer(p, false).catch(() => {});
    return p;
  }

  function receive(type, data) {
    if (data.callId !== call?.callId) return;
    const p = getPeer(data.from);
    if (!p) return;
    p.chain = p.chain.then(async () => {
      if (peers.get(p.id) !== p) return;
      if (type === 'ice') {
        const fragment = data.candidate.usernameFragment;
        if (p.pc.remoteDescription && (!fragment || p.pc.remoteDescription.sdp.includes('a=ice-ufrag:' + fragment))) {
          await p.pc.addIceCandidate(data.candidate);
        } else if (p.candidates.length < 64) p.candidates.push(data.candidate);
        return;
      }
      if ((data.type === 'offer') === p.initiator) return;
      await p.pc.setRemoteDescription({ type: data.type, sdp: data.sdp });
      for (const candidate of p.candidates.splice(0)) await p.pc.addIceCandidate(candidate).catch(() => {});
      if (data.type === 'offer') {
        const audio = p.pc.getTransceivers().find(t => t.receiver.track.kind === 'audio');
        if (!audio) return;
        audio.direction = 'sendrecv'; p.sender = audio.sender; syncMic();
        await p.pc.setLocalDescription(await p.pc.createAnswer());
        if (peers.get(p.id) === p) action('sdp', { to: p.id, type: 'answer', sdp: p.pc.localDescription.sdp });
      }
    }).catch(() => {});
  }

  function clear() {
    clearTimeout(pending); pending = 0; joinRevision++;
    stopMic(false);
    for (const id of peers.keys()) closePeer(id);
    window.BBLiveAudio?.reset();
    quiet = false; call = null; ice = null; relayAudio = false;
    closePanel(); render();
  }

  function leaveCall() { action('leave'); clear(); }

  async function join(mode) {
    if (mode === 'start' && view && status?.active && status.canStart) {
      if (await window.customConfirm?.({ title: 'پایان تماس', message: 'تماس برای همه پایان یابد؟', confirmText: 'پایان تماس', danger: true })) {
        wire('end', { room: view, callId: status.callId });
      }
      return;
    }
    if (call?.room === view) { openPanel(); return; }
    if (call) { notify?.('ابتدا از تماس فعلی خارج شو', 'error'); return; }
    if (!view || pending) return;
    if (status?.canJoin === false) {
      if (mode === 'start' && status.canStart) wire('start', { room: view });
      else notify?.(errors.PREMIUM, 'error');
      return;
    }
    if (status?.transport === 'ws' || !supported()) {
      if (!window.BBLiveAudio?.arm()) { notify?.('این مرورگر تماس زنده را پشتیبانی نمی‌کند', 'error'); return; }
    }
    const room = view, tried = ++joinRevision;
    pending = setTimeout(() => {
      if (tried === joinRevision) { pending = 0; joinRevision++; render(); notify?.('تماس برقرار نشد؛ دوباره تلاش کن', 'error'); }
    }, 8000);
    render();
    try {
      const r = await fetch('/api/room-voice/ice', { headers: { Authorization: 'Bearer ' + token() }, cache: 'no-store' });
      const d = await r.json();
      if (tried !== joinRevision) return;
      if (!d.success || room !== view) throw Error();
       relayAudio = d.transport === 'ws';
       if (relayAudio ? !window.BBLiveAudio?.arm() : !supported()) throw Error();
       ice = relayAudio ? {} : { iceServers: d.iceServers, iceTransportPolicy: d.iceTransportPolicy };
      if (!wire(mode, { room, ...(mode === 'join' ? { callId:status?.callId } : {}) })) throw Error();
    } catch (_) {
      if (tried === joinRevision) { clear(); notify?.('اتصال تماس برقرار نشد', 'error'); }
    }
  }

  window.BBRoomVoice = {
    setup(options) { ({ send, token, notify, renderControls, closeControls } = options); },
    watch(room) {
      view = /^(?:public|official|staff_private|[rp]_[a-z0-9_]{2,24})$/.test(room || '') ? room : '';
      status = null;
      wire('watch', { room: view }); render();
    },
    reconnect() { if (view) wire('watch', { room: view }); },
    disconnect() { resumeCall = call?.room === view ? { room:view, id:call.callId } : resumeCall; status = null; clear(); },
    open: () => join('join'), start: () => join('start'), panel: openPanel, active: () => !!call,
    handle(packet) {
      if (typeof packet?.type !== 'string' || !packet.type.startsWith(prefix)) return false;
      const { payload: d } = packet;
      if (!d) return true;
      const type = packet.type.slice(prefix.length);
      if (type === 'audio') {
        const sender = other(d.from);
        if (relayAudio && !quiet && call?.callId === d.callId && sender?.speaking && !sender.muted) window.BBLiveAudio?.play(d.from, d.frame);
        return true;
      }
      if (type === 'status' && d.room === view) {
        status = d; render();
        if (resumeCall) {
          const resume = resumeCall; resumeCall = null;
          if (resume.room === view && resume.id === d.callId && d.canJoin) join('join');
        }
      }
      else if (type === 'started' && d.room === view) { notify?.('تماس ایجاد شد؛ کاربران پرمیوم می‌توانند بپیوندند'); }
      else if (type === 'roster') {
        if (!call && (!pending || !ice)) { wire('leave', { callId: d.callId }); return true; }
        if (call && call.callId !== d.callId) return true;
        const first = !call;
        clearTimeout(pending); pending = 0;
        if (relayAudio) for (const old of call?.members || []) {
          if (!d.members.some(m => m.peerId === old.peerId && m.speaking && !m.muted)) window.BBLiveAudio?.discard(old.peerId);
        }
        call = d;
        for (const id of peers.keys()) if (!other(id)) closePeer(id);
        for (const m of call.members) if (m.peerId !== call.me) {
          try {
            const p = getPeer(m.peerId);
            if (p) { p.audio.muted = quiet || !m.speaking || m.muted; if (!p.audio.muted && p.audio.paused) tryPlay(p); }
          } catch (_) {}
        }
        if (self()?.muted) stopMic(false); else syncMic();
        if (first) openPanel(); else render();
      } else if (type === 'sdp' || type === 'ice') receive(type, d);
      else if (type === 'left' && call?.callId === d.callId) {
        clear();
        if (d.reason === 'kicked' || d.reason === 'denied') notify?.('از تماس خارج شدی', 'error');
        else if (d.reason !== 'leave') notify?.('تماس صوتی پایان یافت');
      } else if (type === 'error') {
        if (pending && !call) clear();
        if (d.code === 'MUTED') stopMic(false);
        notify?.(errors[d.code] || 'عملیات تماس انجام نشد', 'error'); render();
      }
      return true;
    }
  };
  window.addEventListener('pagehide', leaveCall);
})();
