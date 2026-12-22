(() => {
  'use strict';
  let config, layer, editor, picker, seenToken, conversation, feed = [];
  let prefersSound = false, video, feedAt = 0;
  const profileGroups = new Map();
  const opened = new Set();
  const rails = new WeakMap();
  const fa = new Intl.NumberFormat('fa-IR', { useGrouping: false });
  const STORY_BYTES = 30 * 1024 * 1024;
  const button = (title, cb) => {
    const el = document.createElement('button'); el.type = 'button'; el.className = 'dialog-btn glass';
    el.textContent = title; el.onclick = cb; return el;
  };
  const icons = {
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    sound: '<path d="M11 5 6 9H3v6h3l5 4zM15 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12"/>',
    muted: '<path d="M11 5 6 9H3v6h3l5 4zm4 5 5 5m0-5-5 5"/>',
    send: '<path d="M20.5 4.5 9 16m11.5-11.5L16 20l-5-7-7-3z"/>',
    heart: '<path d="M20.8 8.8c0 4.7-8.8 10.1-8.8 10.1S3.2 13.5 3.2 8.8a4.5 4.5 0 0 1 8.8-1 4.5 4.5 0 0 1 8.8 1z"/>',
    eye: '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.6"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>',
    share: '<path d="m22 3-7 18-4-8-8-4 19-6ZM11 13 22 3"/>',
    more: '<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>'
  };
  const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name]}</svg>`;
  function actionButton(label, name, run) {
    const el = document.createElement('button'); el.type = 'button'; el.setAttribute('aria-label', label);
    el.title = label; el.innerHTML = icon(name); if (run) el.onclick = run;
    return el;
  }
  function avatar(name, source) {
    const circle = document.createElement('span'); circle.className = 'bb-story-avatar'; circle.setAttribute('aria-hidden','true');
    circle.textContent = Array.from(String(name || '?').trim())[0] || '?';
    if (source) {
      try {
        const url = new URL(source, location.origin);
        if (url.protocol === 'https:' || (url.protocol === 'http:' && url.origin === location.origin)) {
          const img = document.createElement('img'); img.alt = ''; img.decoding = 'async';
          img.onerror = () => img.remove(); img.src = url.href; circle.append(img);
        }
      } catch (_) {}
    }
    return circle;
  }
  function railCard(name, source, unseen, run, add = false) {
    const card = document.createElement('button'); card.type = 'button'; card.className = 'bb-story-card' + (unseen ? ' unseen' : '');
    card.setAttribute('aria-label', add ? 'افزودن استوری' : `استوری${unseen ? ' تازهٔ' : ''} ${name}`);
    const ring = document.createElement('span'); ring.className = 'bb-story-ring'; ring.append(avatar(name, source));
    if (add) { const plus = document.createElement('span'); plus.className = 'bb-story-plus'; plus.textContent = '+'; ring.append(plus); }
    const label = document.createElement('span'); label.className = 'bb-story-name'; label.textContent = name;
    card.append(ring, label); card.onclick = () => run(card, label);
    return card;
  }
  async function request(path = '', options = {}) {
    const r = await fetch('/api/friend-stories' + path, { ...options, cache: 'no-store',
      headers: { Authorization: 'Bearer ' + config.token(), ...(options.headers || {}) } });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data?.success) throw Object.assign(Error(data?.error || (r.status === 413 ? 'فایل بیشتر از ۳۰ مگابایت است' : 'استوری در دسترس نیست')), { status: r.status });
    return data;
  }
  const action = (id, op, data) => request(`/${id}/${op}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data || {}) });

  function trapTab(root, e) {
    if (e.key !== 'Tab') return;
    const list = [...root.querySelectorAll('button,input,textarea,select,a[href],video[controls]')].filter(el => !el.disabled && el.getClientRects().length);
    if (!list.length) return;
    if (e.shiftKey ? document.activeElement === list[0] : document.activeElement === list[list.length - 1]) {
      e.preventDefault(); (e.shiftKey ? list[list.length - 1] : list[0]).focus();
    }
  }
  function closeViewer(restore = true) {
    if (!layer) return;
    const dialog = layer; layer = null;
    dialog.cancel?.abort();
    dialog.dispose?.();
    dialog.media.pause?.(); dialog.media.removeAttribute('src'); dialog.media.load?.();
    if (dialog.objectURL) URL.revokeObjectURL(dialog.objectURL);
    dialog.root.remove();
    if (restore && dialog.trigger?.isConnected) dialog.trigger.focus();
  }
  function age(created) {
    const minutes = Math.floor((Date.now() - Number(created)) / 60_000);
    if (!Number.isFinite(minutes) || minutes < 1) return 'همین الان';
    if (minutes < 60) return `${fa.format(minutes)} دقیقه پیش`;
    return `${fa.format(Math.floor(minutes / 60))} ساعت پیش`;
  }
  const isUnseen = s => !s.mine && !s.seen && !opened.has(s.id);
  function updateRing(group) {
    const unseen = group.items.some(isUnseen);
    group.trigger?.classList.toggle('unseen', unseen);
    group.trigger?.setAttribute('aria-label', `استوری${unseen ? ' تازهٔ' : ''} ${group.name}، ${fa.format(group.items.length)} مورد`);
    if (conversation) paintAvatar(conversation);
  }
  const usable = s => s && (!s.expiresAt || s.expiresAt > Date.now());
  const initial = group => Math.max(0, group.items.findIndex(s => usable(s) && isUnseen(s)));
  const storyLink = id => new URL(`/Game?story=${id}`, location.origin).href;
  function chatQuery(context) {
    if (context?.room) return '?room=' + encodeURIComponent(context.room);
    if (context?.peer) return '?peer=' + encodeURIComponent(context.peer);
    return '';
  }
  async function openLink(id) {
    if (!config?.token() || !/^[a-f0-9]{32}$/.test(id)) return;
    const token = config.token();
    try {
      const { story } = await request(`/${id}`);
      if (token !== config.token()) return;
      const group = [...(conversation?.groups || []),...feed].find(g => g.items.some(s => s.id === id));
      if (group) {
        const index = group.items.findIndex(s => s.id === id);
        group.items[index] = story;
        open(group, index);
      } else open({ items: [story], name: story.username }, 0);
    } catch (e) { if (token === config.token()) config.notify(e.message, 'error'); }
  }

  function open(group, index, movement = 0) {
    const s = group.items[index], trigger = group.trigger;
    if (!usable(s) || !/^[a-f0-9]{32}$/.test(s.id)) return;
    const protectedStory = !!s.protected;
    closeViewer(false);
    const root = document.createElement('div'), sheet = document.createElement('section');
    root.id = 'friend-story-viewer';
    if (movement) root.dataset.direction = movement > 0 ? 'next' : 'previous';
    if (protectedStory) root.classList.add('protected-story');
    sheet.className = 'bb-story-sheet'; sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-modal', 'true');
    const titleName = s.username || s.chat?.name || 'استوری';
    sheet.setAttribute('aria-label', `استوری ${titleName}`);
    const stage = document.createElement('div'); stage.className = 'bb-story-stage';
    const progress = document.createElement('div'); progress.className = 'bb-story-progress'; progress.setAttribute('aria-hidden','true');
    let fill;
    group.items.forEach((_, pos) => {
      const bar = document.createElement('span'), ink = document.createElement('i');
      if (pos < index) ink.style.transform = 'scaleX(1)';
      if (pos === index) { fill = ink; ink.style.transform = 'scaleX(.08)'; }
      bar.append(ink); progress.append(bar);
    });
    const top = document.createElement('div'); top.className = 'bb-story-top';
    const profile = element('button','bb-story-profile'); profile.type = 'button';
    profile.setAttribute('aria-label',`پروفایل ${titleName}`);
    profile.onclick = () => { closeViewer(false); config.openProfile?.(s.username); };
    const who = document.createElement('span'); who.className = 'bb-story-who';
    const title = document.createElement('b'), time = document.createElement('small');
    title.textContent = titleName; title.dir = 'auto';
    time.textContent = (s.chat?.kind === 'pm' ? 'خصوصی · ' : '') + age(s.createdAt); time.dir = 'rtl';
    who.append(title,time); profile.append(avatar(titleName,s.avatar),who); top.append(profile);
    const exit = actionButton('بستن استوری','close',() => closeViewer());
    const media = s.video ? (video ||= document.createElement('video')) : document.createElement('img');
    media.className = 'bb-story-media';
    stage.classList.add('bb-media-wait');
    const dialog = { root,trigger,media,story: s,cancel: new AbortController(), objectURL:'', fallback: false };
    layer = dialog;
    let pausePointer = false, menu, raf, last, elapsed = 0, loaded = false, tap, tapTimer, swipe, panelOpener;
    const duration = 6500;
    const isPaused = () => pausePointer || !!dialog.back || document.hidden || !!controls.querySelector('input:focus');
    function movePerson(step, automatic = false) {
      const siblings = group.siblings || [];
      const current = siblings.indexOf(group);
      if (current !== -1) for (let pos = current + step; siblings[pos]; pos += step) {
        const next = siblings[pos], desired = initial(next);
        const target = next.items.findIndex((item, i) => i >= desired && usable(item));
        if (target >= 0) { open(next, target, step); return; }
      }
      if (automatic) closeViewer();
    }
    function advance(step, automatic = false) {
      for (let i = index + step; group.items[i]; i += step) {
        if (usable(group.items[i])) { open(group, i); return; }
      }
      if (automatic) movePerson(step, true);
      else if (step > 0 && loaded && !s.video) { elapsed = 0; last = null; }
    }
    function playState() {
      if (!s.video || layer !== dialog) return;
      if (isPaused()) media.pause();
      else media.play().catch(error => {
        if (layer !== dialog || isPaused() || error.name !== 'NotAllowedError' || media.muted) return;
        media.muted = true;
        media.play().catch(() => {});
      });
    }
    function tick(now) {
      if (layer !== dialog) return;
      if (!isPaused() && loaded) {
        if (last != null) elapsed += Math.min(now - last, 100);
        fill.style.transform = `scaleX(${Math.min(1, elapsed / duration)})`;
        if (elapsed >= duration) { advance(1, true); return; }
      }
      last = now; raf = requestAnimationFrame(tick);
    }
    const onVisibility = () => {
      last = null;
      if (protectedStory) stage.classList.toggle('story-backgrounded', document.hidden);
      playState();
    };
    dialog.dispose = () => {
      clearTimeout(tapTimer); cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVisibility);
      media.onerror = media.onload = null;
      if (s.video) {
        media.onloadeddata = media.onplaying = media.ontimeupdate = media.onended = media.onvolumechange = null;
        media.style.transform = '';
      }
    };
    const mediaPath = `/api/friend-stories/${s.id}/media`;
    function unavailable() {
      if (layer !== dialog || stage.querySelector('.bb-story-media-error')) return;
      stage.classList.remove('bb-media-wait');
      const notice = document.createElement('p'); notice.className = 'bb-story-media-error'; notice.textContent = 'رسانهٔ استوری در دسترس نیست'; stage.append(notice);
    }
    media.onerror = async () => {
      if (layer !== dialog || dialog.fallback) return unavailable();
      dialog.fallback = true;
      try {
        const r = await fetch(mediaPath, { signal: dialog.cancel.signal, cache:'no-store', headers:{ Authorization: 'Bearer ' + config.token() } });
        if (!r.ok) throw Error();
        const blob = await r.blob();
        if (layer !== dialog) return;
        dialog.objectURL = URL.createObjectURL(blob); media.src = dialog.objectURL;
      } catch (_) { unavailable(); }
    };
    function mediaReady() {
      if (layer !== dialog || loaded) return;
      loaded = true;
      stage.classList.remove('bb-media-wait');
      if (!s.mine) action(s.id, 'view').catch(() => {});
      opened.add(s.id);
      if (opened.size > 500) opened.delete(opened.values().next().value);
      updateRing(group);
      paintProfiles();
    }
    if (s.video) {
      media.playsInline = true; media.preload = 'auto'; media.autoplay = false; media.muted = !prefersSound;
      media.onloadeddata = media.onplaying = mediaReady;
      media.ontimeupdate = () => {
        if (Number.isFinite(media.duration) && media.duration > 0) fill.style.transform = `scaleX(${Math.min(1, media.currentTime / media.duration)})`;
      };
      media.onended = () => { if (layer === dialog) advance(1, true); };
      const updateSound = () => {
        sound.innerHTML = icon(media.muted ? 'muted' : 'sound');
        sound.title = media.muted ? 'وصل صدا' : 'قطع صدا';
        sound.setAttribute('aria-pressed', String(media.muted));
      };
      const sound = actionButton('قطع صدای استوری','muted',() => {
        prefersSound = media.muted; media.muted = !prefersSound;
        updateSound();
        if (media.paused && !isPaused()) playState();
      });
      sound.className = 'bb-story-sound';
      media.onvolumechange = updateSound; updateSound(); top.append(sound);
    } else {
      media.alt = 'استوریِ ' + (s.username || 'دوست');
      media.onload = mediaReady;
    }
    media.draggable = false;
    top.append(exit); stage.append(media,progress,top);
    const controls = document.createElement('div'); controls.className = 'bb-story-controls';
    let setLike = () => {};
    if (s.mine) {
      const remove = actionButton('حذف استوری','trash', () => showDelete());
      top.insertBefore(remove, exit);
      let confirmation;
      function dismissDelete() { confirmation?.remove(); confirmation = null; dialog.back = null; remove.focus(); playState(); }
      function showDelete() {
        if (confirmation) return;
        confirmation = document.createElement('div'); confirmation.className = 'bb-story-delete';
        const panel = document.createElement('div'); panel.className = 'bb-story-delete-panel';
        panel.setAttribute('role', 'alertdialog'); panel.setAttribute('aria-label', 'حذف استوری'); panel.setAttribute('aria-modal', 'true');
        const title = document.createElement('strong'); title.textContent = 'این استوری حذف شود؟';
        const help = document.createElement('p'); help.textContent = 'دوستان دیگر آن را نمی‌بینند. حذف، سهمیهٔ ۲۴ ساعته را برنمی‌گرداند.';
        const status = document.createElement('p'); status.setAttribute('role','status'); status.className = 'bb-story-inline-error';
        const cancel = button('انصراف', dismissDelete);
        const confirm = button('حذف استوری', async () => {
          confirm.disabled = cancel.disabled = true; status.textContent = '';
          try {
            await action(s.id, 'delete');
          if (layer === dialog) closeViewer();
          config.notify('استوری حذف شد'); group.refresh?.();
          } catch (e) { status.textContent = e.message; confirm.disabled = cancel.disabled = false; }
        }); confirm.classList.add('danger');
        dialog.back = () => { if (!confirm.disabled) dismissDelete(); }; playState();
        const actions = document.createElement('div'); actions.className = 'bb-story-editor-actions'; actions.append(confirm,cancel);
        panel.append(title,help,actions,status); confirmation.append(panel); root.append(confirmation); cancel.focus();
        confirmation.onkeydown = e => {
          if (e.key === 'Escape' && !confirm.disabled) { e.stopPropagation(); dismissDelete(); }
          trapTab(panel, e); e.stopPropagation();
        };
      }
      const viewersButton = button('بینندگان و پسندها', async () => {
        const panel = showPanel('بینندگان و پسندها',viewersButton);
        panel.classList.add('bb-story-audience');
        const list = element('div','bb-story-viewers','در حال دریافت…');
        panel.append(list);
        try {
          const { viewers } = await request(`/${s.id}/viewers`);
          if (!list.isConnected) return;
          list.replaceChildren();
          const total = viewers?.length || 0, likes = viewers?.filter(v => Number(v.liked)).length || 0;
          panel.insertBefore(element('p','bb-story-audience-count',`${fa.format(total)} بیننده · ${fa.format(likes)} پسند`),list);
          for (const viewer of viewers || []) {
            const liked = !!Number(viewer.liked), item = element('button','bb-story-viewer-row'); item.type = 'button';
            item.onclick = () => { closeViewer(false); config.openProfile?.(viewer.username); };
            const handle = element('span','bb-story-viewer-name',viewer.username);
            handle.append(element('small','','@' + viewer.username));
            const status = element('span',liked ? 'viewer-liked' : 'viewer-seen');
            status.title = liked ? 'پسندیده' : 'دیده'; status.innerHTML = icon(liked ? 'heart' : 'eye');
            item.setAttribute('aria-label',`${viewer.username}، ${status.title}`);
            item.append(avatar(viewer.username,viewer.avatar),handle,status); list.append(item);
          }
          if (!list.children.length) list.textContent = 'هنوز بیننده‌ای ثبت نشده';
        } catch (e) { if (list.isConnected) list.textContent = e.message; }
      }); viewersButton.className = 'bb-story-show-viewers'; viewersButton.setAttribute('aria-haspopup','dialog'); controls.classList.add('mine'); controls.append(viewersButton);
    } else {
      let liked = !!s.liked;
      function likeState() {
        like.classList.toggle('bb-story-liked', liked); like.setAttribute('aria-pressed', String(liked));
        const label = liked ? 'لغو پسند' : 'پسندیدن'; like.title = label; like.setAttribute('aria-label',label);
      }
      const like = actionButton('پسندیدن','heart', () => setLike(!liked));
      setLike = async value => {
        if (like.disabled || value === liked) return;
        like.disabled = true;
        try { await action(s.id, 'like', { liked: value }); liked = value; s.liked = liked; likeState(); }
        catch (e) { config.notify(e.message, 'error'); } finally { like.disabled = false; }
      }; likeState();
      const form = document.createElement('form'); form.className = 'bb-story-reply';
      const text = document.createElement('input'); text.placeholder = s.chat?.kind === 'room' ? 'پاسخ در گروه…' : 'پاسخ به صورت خصوصی…'; text.setAttribute('aria-label', text.placeholder); text.maxLength = 960;
      const submit = actionButton('ارسال پاسخ','send'); submit.type = 'submit';
      form.append(text, submit); form.onsubmit = async e => {
        e.preventDefault(); if (!text.value.trim() || submit.disabled) return; submit.disabled = true;
        try { await action(s.id, 'reply', { text: text.value }); text.value = ''; config.notify('پاسخ در گفتگو ارسال شد'); }
        catch (err) { config.notify(err.message, 'error'); } finally { submit.disabled = false; }
      };
      if (s.chat?.canReply !== false) controls.append(form);
      controls.append(like);
    }
    function closeMenu(restore = true) {
      menu?.remove(); menu = null; dialog.back = null;
      if (restore) panelOpener?.focus({ preventScroll: true });
      playState();
    }
    function showPanel(title, opener) {
      closeMenu(false); panelOpener = opener;
      menu = element('div', 'bb-story-menu');
      const panel = element('section', 'bb-story-menu-panel'); panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', title); panel.setAttribute('aria-modal', 'true');
      const head = element('header'); const back = actionButton('بستن', 'close', () => closeMenu());
      head.append(element('strong', '', title), back); panel.append(head); menu.append(panel); root.append(menu);
      menu.onclick = e => { if (e.target === menu) closeMenu(); };
      menu.onkeydown = e => { if (e.key === 'Escape') closeMenu(); else trapTab(panel, e); e.stopPropagation(); };
      dialog.back = closeMenu; back.focus(); playState(); return panel;
    }
    async function copyLink() {
      const link = storyLink(s.id);
      try { await navigator.clipboard.writeText(link); config.notify('لینک استوری کپی شد'); }
      catch (_) {
        const field = element('input','bb-story-copy-field'); field.readOnly = true; field.value = link;
        field.setAttribute('aria-label','لینک استوری'); menu?.firstElementChild.append(field); field.select();
        if (document.execCommand('copy')) { field.remove(); config.notify('لینک استوری کپی شد'); }
      }
    }
    async function shareTo(opener, filter = '') {
      const panel = showPanel('ارسال استوری', opener);
      const search = element('input','bb-story-share-search'); search.placeholder = 'جستجوی گفتگو…'; search.setAttribute('aria-label','جستجوی گفتگو');
      const list = element('div','bb-story-destinations'), hint = element('p','','فقط کسانی که به این استوری دسترسی دارند می‌توانند لینک را باز کنند.');
      const status = element('p','bb-story-share-status','در حال دریافت گفتگوها…'); status.setAttribute('role','status');
      panel.append(button('کپی لینک', copyLink), hint, search, list, status);
      try {
        const targets = s.chat ? (s.chat.canReply ? [s.chat.kind === 'room'
          ? { kind:'room',id:s.chat.roomId,label:s.chat.name,avatar:s.chat.avatar }
          : { kind:'pm',username:s.chat.peer,label:s.chat.name }] : []) : await config.targets?.() || [];
        if (!panel.isConnected) return;
        const rows = targets.filter(t => !filter || t.kind === filter);
        let busy = false;
        function paint() {
          const needle = search.value.trim().replace(/^@/, '').toLocaleLowerCase();
          const matches = rows.filter(t => `${t.label} ${t.username || ''}`.toLocaleLowerCase().includes(needle));
          list.replaceChildren(...matches.map(t => {
            const b = button(t.label, async () => {
              if (busy) return;
              busy = true; b.disabled = true; status.textContent = 'در حال ارسال…';
              try {
                await action(s.id, 'share', t.kind === 'room' ? { roomId: t.id } : { username: t.username });
                if (panel.isConnected) closeMenu(); config.notify('استوری ارسال شد');
              } catch (e) { status.textContent = e.message; } finally { busy = false; b.disabled = false; }
            });
            b.prepend(avatar(t.label, t.avatar)); return b;
          }));
          status.textContent = matches.length ? '' : 'گفتگویی پیدا نشد';
        }
        search.oninput = paint; paint();
      } catch (_) { status.textContent = 'گفتگوها باز نشدند'; }
    }
    function reportStory(opener) {
      const panel = showPanel('گزارش استوری', opener);
      const select = element('select'); select.setAttribute('aria-label','دلیل گزارش');
      for (const [value, label] of [['spam','هرزنامه'], ['adult','محتوای نامناسب'], ['harass','آزار'], ['violence','خشونت'], ['other','سایر']]) {
        const option = element('option','',label); option.value = value; select.append(option);
      }
      const details = element('textarea'); details.maxLength = 300; details.placeholder = 'توضیح (اختیاری)'; details.setAttribute('aria-label','توضیح گزارش');
      const send = button('ثبت گزارش', async () => {
        send.disabled = true;
        try { await action(s.id, 'report', { reason: select.value, details: details.value }); if (panel.isConnected) closeMenu(); config.notify('گزارش ثبت شد'); }
        catch (e) { config.notify(e.message, 'error'); } finally { send.disabled = false; }
      });
      panel.append(select, details, send);
    }
    const share = actionButton('اشتراک‌گذاری', 'share', () => shareTo(share));
    const more = actionButton('گزینه‌های استوری', 'more', () => {
      const panel = showPanel('گزینه‌های استوری', more);
      if (!s.chat) panel.append(button('ارسال به پیوی', () => shareTo(more, 'pm')), button('ارسال به چت‌روم', () => shareTo(more, 'room')));
      else if (s.chat.canReply) panel.append(button('ارسال در همین گفتگو', () => shareTo(more)));
      panel.append(button('کپی لینک', copyLink));
      if (!protectedStory) {
        const download = element('a','dialog-btn glass','دانلود استوری'); download.href = `/api/friend-stories/${s.id}/download`;
        download.download = ''; panel.append(download);
      } else panel.append(element('p','','این استوری محافظت شده و دانلود آن غیرفعال است.'));
      if (!s.mine) panel.append(button('گزارش استوری', () => reportStory(more)));
    });
    top.insertBefore(more,exit); controls.append(share);
    const gestures = element('div', 'bb-story-gestures'); gestures.setAttribute('aria-hidden','true'); stage.append(gestures);
    if (protectedStory) {
      const watermark = element('span','bb-story-watermark', config.profile?.()?.username ? '@' + config.profile().username : 'بلک بورد');
      stage.append(watermark); stage.oncontextmenu = e => e.preventDefault();
    }
    gestures.onpointerdown = e => {
      if (e.button !== 0 || swipe) return;
      swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now() };
      gestures.setPointerCapture?.(e.pointerId); pausePointer = true; playState();
    };
    gestures.onpointermove = e => {
      if (e.pointerId !== swipe?.id) return;
      const dx = e.clientX - swipe.x;
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(e.clientY - swipe.y)) {
        media.style.transform = `translateX(${dx * .35}px)`;
      }
    };
    function endPointer(e, canceled) {
      if (e.pointerId !== swipe?.id) return;
      const first = swipe; swipe = null; media.style.transform = '';
      pausePointer = false;
      if (!canceled && s.video && prefersSound && media.muted) media.muted = false;
      playState();
      if (canceled) return;
      const dx = e.clientX - first.x, dy = e.clientY - first.y;
      const box = gestures.getBoundingClientRect();
      if (Math.abs(dx) > Math.min(110, box.width * .22) && Math.abs(dx) > Math.abs(dy) * 1.25) {
        clearTimeout(tapTimer); tap = null; movePerson(dx < 0 ? 1 : -1); return;
      }
      if (Math.hypot(dx, dy) > 22 || performance.now() - first.at > 360) return;
      if (tap && Math.hypot(tap.x - e.clientX, tap.y - e.clientY) < 58) {
        clearTimeout(tapTimer); tap = null;
        if (!s.mine) {
          setLike(true);
          const heart = element('span','bb-story-pop-heart'); heart.innerHTML = icon('heart'); stage.append(heart);
          setTimeout(() => heart.remove(), 720);
        }
        return;
      }
      clearTimeout(tapTimer); tap = { x:e.clientX, y:e.clientY };
      tapTimer = setTimeout(() => { tap = null; if (layer === dialog) advance(e.clientX >= box.left + box.width / 2 ? 1 : -1); }, 250);
    }
    gestures.onpointerup = e => endPointer(e, false);
    gestures.onpointercancel = gestures.onlostpointercapture = e => endPointer(e, true);
    controls.onfocusin = playState; controls.onfocusout = () => requestAnimationFrame(playState);
    document.addEventListener('visibilitychange', onVisibility);
    sheet.append(stage, controls); root.append(sheet); document.body.append(root); exit.focus({ preventScroll: true });
    media.src = mediaPath;
    if (s.video) playState(); else raf = requestAnimationFrame(tick);
    root.onclick = e => { if (e.target === root) closeViewer(); };
    root.onkeydown = e => {
      if (e.key === 'Escape') { if (dialog.back) dialog.back(); else closeViewer(); }
      else if (!e.target.matches('input,textarea,select') && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault(); const dir = e.key === 'ArrowRight' ? 1 : -1;
        if (e.shiftKey) movePerson(dir); else advance(dir);
      }
      else trapTab(sheet,e);
    };
  }

  function closeEditor(restore = true) {
    if (!editor) return;
    const draft = editor; editor = null;
    draft.abort.abort();
    draft.media.pause?.(); draft.media.removeAttribute('src');
    URL.revokeObjectURL(draft.url); draft.root.remove();
    if (restore && draft.trigger.isConnected) draft.trigger.focus();
  }
  function element(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }
  function closePicker(restore = true) {
    if (!picker) return;
    const active = picker; picker = null;
    active.root.remove();
    if (restore && active.trigger.isConnected) active.trigger.focus();
  }
  function chooseMedia(input, canVideo, trigger) {
    if (!canVideo) { input.accept = 'image/*'; input.click(); return; }
    closePicker(false);
    const root = element('div','bb-story-editor'), panel = element('section','bb-story-editor-sheet');
    panel.setAttribute('role','dialog'); panel.setAttribute('aria-modal','true'); panel.setAttribute('aria-label','انتخاب رسانهٔ استوری');
    const accept = type => { input.accept = type; closePicker(); input.click(); };
    const actions = element('div','bb-story-editor-actions');
    actions.append(button('انتخاب عکس', () => accept('image/*')), button('انتخاب ویدیو', () => accept('video/*')), button('انصراف', () => closePicker()));
    panel.append(element('h2','','استوری تازه'),element('p','bb-story-editor-info','عکس یا ویدیو را از گالری انتخاب کن.'),actions);
    root.append(panel); document.body.append(root); picker = { root, trigger };
    root.onclick = e => { if (e.target === root) closePicker(); };
    root.onkeydown = e => { if (e.key === 'Escape') closePicker(); else trapTab(panel,e); };
    actions.firstElementChild.focus();
  }
  function compose(file, video, trigger, context, after) {
    closeEditor(false);
    const root = element('div', 'bb-story-editor'), sheet = element('section', 'bb-story-editor-sheet');
    sheet.setAttribute('role','dialog'); sheet.setAttribute('aria-modal','true'); sheet.setAttribute('aria-labelledby','bb-story-editor-title');
    const title = element('h2','',video ? 'پیش‌نمایش ویدیو' : 'آماده‌سازی عکس'); title.id = 'bb-story-editor-title';
    const audience = context?.room ? 'فقط افراد دارای دسترسی به همین گروه' : context?.peer ? 'فقط طرف این گفتگوی خصوصی' : 'فقط دوستانت';
    const info = element('p','bb-story-editor-info',audience + ' این استوری را می‌بینند. بعد از ۲۴ ساعت حذف می‌شود.');
    const protection = element('label','bb-story-protection','محافظت از استوری (واترمارک و غیرفعال کردن دانلود)');
    const protect = element('input'); protect.type = 'checkbox'; protection.prepend(protect);
    const stage = element('div','bb-story-preview'), media = element(video ? 'video' : 'img');
    if (video) { media.playsInline = true; media.controls = true; media.preload = 'metadata'; }
    else { media.alt = 'پیش‌نمایش عکس استوری'; media.draggable = false; }
    const url = URL.createObjectURL(file), token = config.token();
    const draft = { root, media, url, trigger, abort: new AbortController(), busy: false };
    editor = draft;
    const status = element('p','bb-story-editor-status','در حال باز کردن پیش‌نمایش…'); status.setAttribute('role','status');
    const feedback = (text, error = false) => { status.textContent = text; status.classList.toggle('error',error); };
    const actions = element('div','bb-story-editor-actions');
    const cancel = button('انصراف',() => closeEditor());
    const publish = button('انتشار استوری', upload); publish.classList.add('primary'); publish.disabled = true;
    actions.append(publish,cancel);
    const modes = element('div','bb-story-editor-modes'); modes.setAttribute('role','group'); modes.setAttribute('aria-label','کادر عکس');
    const full = button('عکس کامل', () => setCrop(false)), cropped = button('برش عمودی ۹:۱۶', () => setCrop(true));
    modes.append(full,cropped); modes.hidden = video;
    const adjust = element('div','bb-story-adjust'); adjust.hidden = true;
    function slider(name, min, max, value) {
      const label = element('label','',name), input = element('input'); input.type = 'range'; input.dir = 'ltr';
      Object.assign(input,{ min, max, value }); input.oninput = paint; label.append(input); adjust.append(label); return input;
    }
    const zoom = slider('بزرگ‌نمایی',100,300,100), x = slider('افقی',0,100,50), y = slider('عمودی',0,100,50);
    function rect() {
      const w = media.naturalWidth, h = media.naturalHeight;
      const cw = Math.min(w,h * 9 / 16) * 100 / Number(zoom.value), ch = cw * 16 / 9;
      return { w, h, cw, ch, left: Math.max(0,w - cw) * Number(x.value) / 100, top: Math.max(0,h - ch) * Number(y.value) / 100 };
    }
    let cropping = false, loaded = false, drag;
    function setCrop(value) {
      if (draft.busy || (value && !loaded)) return;
      cropping = value; stage.classList.toggle('cropping',value); adjust.hidden = !value;
      full.setAttribute('aria-pressed',String(!value)); cropped.setAttribute('aria-pressed',String(value)); paint();
    }
    function paint() {
      if (!cropping) { for (const prop of ['width','height','left','top']) media.style[prop] = ''; return; }
      const r = rect();
      media.style.width = r.w / r.cw * 100 + '%'; media.style.height = r.h / r.ch * 100 + '%';
      media.style.left = -r.left / r.cw * 100 + '%'; media.style.top = -r.top / r.ch * 100 + '%';
    }
    stage.onpointerdown = e => {
      if (!cropping || draft.busy || drag || e.button !== 0) return;
      drag = { id:e.pointerId, px:e.clientX, py:e.clientY, x:Number(x.value), y:Number(y.value), r:rect(), box:stage.getBoundingClientRect() };
      stage.setPointerCapture?.(e.pointerId);
    };
    stage.onpointermove = e => {
      if (!drag || e.pointerId !== drag.id || draft.busy) return;
      const { r, box } = drag;
      if (r.w - r.cw > 1) x.value = String(drag.x - (e.clientX - drag.px) / box.width * r.cw / (r.w - r.cw) * 100);
      if (r.h - r.ch > 1) y.value = String(drag.y - (e.clientY - drag.py) / box.height * r.ch / (r.h - r.ch) * 100);
      paint();
    };
    stage.onpointerup = stage.onpointercancel = stage.onlostpointercapture = e => { if (e.pointerId === drag?.id) drag = null; };
    function setLoaded() { loaded = true; publish.disabled = cropped.disabled = false; feedback(''); }
    cropped.disabled = true; setCrop(false);
    if (video) media.onloadedmetadata = setLoaded; else media.onload = setLoaded;
    media.onerror = () => {
      const galleryVideo = video && /\.(mp4|m4v|mov|webm)$/i.test(file.name);
      loaded = galleryVideo; publish.disabled = !galleryVideo;
      feedback(galleryVideo ? 'این دستگاه نمی‌تواند پیش‌نمایش ویدیو را پخش کند. برای پخش در بیشتر دستگاه‌ها MP4 با کدک H.264 را انتخاب کن.' : 'پیش‌نمایش باز نشد؛ فایل دیگری انتخاب کن.', true);
    };
    stage.append(media); media.src = url;
    sheet.append(title,info,modes,stage,adjust,protection,status,actions); root.append(sheet); document.body.append(root); cancel.focus();
    root.onkeydown = e => { if (e.key === 'Escape' && !draft.busy) closeEditor(); else trapTab(sheet,e); };
    root.onclick = e => { if (e.target === root && !draft.busy) closeEditor(); };
    async function upload() {
      if (!loaded || draft.busy || token !== config.token()) return;
      const allControls = [publish,cancel,full,cropped,zoom,x,y,protect];
      draft.busy = true; allControls.forEach(el => { el.disabled = true; }); feedback('در حال آماده‌سازی…');
      try {
        let payload = file;
        if (cropping) {
          const r = rect(), canvas = element('canvas'); canvas.width = 1080; canvas.height = 1920;
          const ctx = canvas.getContext('2d'); if (!ctx) throw Error('برش عکس ممکن نیست');
          ctx.fillStyle = '#111114'; ctx.fillRect(0,0,canvas.width,canvas.height);
          // برش را نواری می‌کشیم تا WebView قدیمی عکس بلند را نیمه‌رسم نکند.
          const scale = canvas.width / r.cw;
          for (let sy = 0; sy < r.ch; sy += 1024) {
            const dy = Math.round(sy * scale), end = Math.min(r.ch,sy + 1024), dh = Math.round(end * scale) - dy;
            if (dh) ctx.drawImage(media,r.left,r.top + sy,r.cw,end - sy,0,dy,canvas.width,dh);
          }
          payload = await new Promise(resolve => canvas.toBlob(resolve,'image/jpeg',.91));
          if (!payload) throw Error('برش عکس آماده نشد');
        }
        const canceled = () => editor !== draft || token !== config.token();
        if (canceled()) return;
        const signal = draft.abort.signal;
        const endpoint = context ? '/conversation' + chatQuery(context) : '';
        if (window.BBUploadParts) {
          const parts = await window.BBUploadParts.stage(payload,'story',token,p => feedback(p < 100 ? `در حال ارسال: ${fa.format(p)}٪` : 'در حال انتشار…'), canceled);
          if (canceled()) return;
          await request(endpoint, { method:'POST', signal, headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({ parts, length:payload.size, protected: protect.checked }) });
        } else {
          feedback('در حال ارسال…');
          await request(endpoint, { method:'POST', signal, headers:{ 'Content-Type':'application/octet-stream', 'X-Story-Protected': protect.checked ? '1' : '0' }, body:payload });
        }
        if (canceled()) return;
        closeEditor(); config.notify('استوری منتشر شد'); after(); config.onPublished?.();
      } catch (e) {
        if (editor === draft) { feedback(e.message || 'انتشار ناموفق بود؛ دوباره تلاش کن.',true); if (e.status === 409) after(); }
      } finally { draft.busy = false; allControls.forEach(el => { el.disabled = false; }); publish.disabled = !loaded; }
    }
  }

  function groupsFor(items, after) {
    const map = new Map();
    for (const item of items.filter(usable)) {
      const room = item.chat?.kind === 'room' ? item.chat : null;
      const owner = room ? 'room:' + room.roomId : item.ownerId || item.username;
      if (!map.has(owner)) map.set(owner,{ owner, items:[], name:room?.name || (item.mine ? 'استوری‌های من' : item.username), avatar:room?.avatar || item.avatar, refresh:after });
      map.get(owner).items.push(item);
    }
    const entries = [...map.values()];
    for (const group of entries) { group.items.sort((a,b) => a.createdAt-b.createdAt); group.siblings = entries; }
    return entries;
  }

  function hideRail(rail) {
    const previous = rails.get(rail);
    clearTimeout(previous?.timer); previous?.cancel.abort(); rails.delete(rail);
    if (rail) { rail.replaceChildren(); rail.hidden = true; }
  }

  function rebuildProfileGroups() {
    profileGroups.clear();
    for (const g of [...feed,...(conversation?.groups || [])]) for (const item of g.items) {
      if (!item.username || !usable(item)) continue;
      const key = item.username.toLowerCase();
      if (!profileGroups.has(key)) profileGroups.set(key,{ items:[],name:item.username,refresh:g.refresh });
      const group = profileGroups.get(key);
      if (!group.items.some(story => story.id === item.id)) group.items.push(item);
    }
    for (const group of profileGroups.values()) group.items.sort((a,b) => a.createdAt-b.createdAt);
    paintProfiles();
  }

  function profileGroup(username) { return profileGroups.get(String(username || '').toLowerCase()); }
  function paintProfiles(root = document) {
    for (const node of root.querySelectorAll('[data-story-user]')) {
      const items = profileGroup(node.dataset.storyUser)?.items.filter(usable) || [];
      node.classList.toggle('bb-profile-story',!!items.length);
      node.classList.toggle('bb-profile-story-new',items.some(isUnseen));
    }
  }

  function openProfileStory(username,trigger) {
    const group = profileGroup(username);
    if (!group?.items.some(usable)) return false;
    group.trigger = trigger; open(group,initial(group)); return true;
  }

  function primeProfiles() {
    if (!config?.token()) return;
    const rail = document.getElementById('friend-stories-rail');
    if (Date.now() - feedAt > 120_000 && !rails.get(rail)?.loading) refreshRail(rail);
  }

  async function refreshRail(rail, context, status) {
    if (!rail || !config) return;
    const token = config.token();
    const personal = !context;
    hideRail(rail);
    if (token !== seenToken) { seenToken = token; feed = []; feedAt = 0; opened.clear(); rebuildProfileGroups(); closeViewer(false); closeEditor(false); closePicker(false); }
    if (!token) return;
    const state = { cancel:new AbortController(), timer:null, loading:true };
    rails.set(rail,state);
    const active = () => rails.get(rail) === state && token === config.token();
    const reload = () => { if (active()) refreshRail(rail,context,status); };
    const after = () => { reload(); if (conversation?.key === chatQuery(context)) loadConversation(conversation); };
    if (status) status.textContent = 'در حال دریافت استوری‌ها…';
    try {
      const data = await request(chatQuery(context),{ signal:state.cancel.signal });
      if (!active()) return;
      if (context && data.conversation !== true) throw Error('استوری گفتگو در دسترس نیست');
      const cards = [];
      const at = Number(data.serverTime) || Date.now(), items = data.stories || [];
      const groups = groupsFor(items,after);
      const own = personal && groups.find(group => group.items[0]?.mine);
      let add;
      if (data.canPublish ?? data.canPost) {
        const input = document.createElement('input'); input.type = 'file'; input.hidden = true;
        const canVideo = data.canVideo ?? data.canPost;
        input.accept = 'image/*';
        const addStory = () => {
          if (data.canPost) chooseMedia(input, canVideo, add);
          else config.notify('سقف ۳ استوری در ۲۴ ساعت پر شده است', 'error');
        };
        const holder = element('div','bb-story-own');
        const avatar = context?.room ? context.avatar : config.profile?.()?.avatar;
        const card = railCard(personal ? 'استوری من' : 'استوری تازه',own?.avatar || avatar,false,
          own ? () => open(own,initial(own)) : addStory);
        if (own) { own.trigger = card; updateRing(own); }
        add = element('button','bb-story-plus','+');
        add.type = 'button';
        add.onclick = addStory;
        add.setAttribute('aria-label','افزودن استوری');
        holder.append(card,add);
        if (data.quota) {
          const quota = `${fa.format(data.quota.limit-data.quota.remaining)} از ${fa.format(data.quota.limit)}`;
          holder.append(element('small','bb-story-quota',quota)); add.setAttribute('aria-label',`افزودن استوری، ${quota}`);
        }
        input.onchange = () => {
          const file = input.files?.[0]; input.value = ''; if (!file || !active()) return;
          const video = /^video\//i.test(file.type) || /\.(mp4|m4v|mov|webm|3gp)$/i.test(file.name);
          if (video && !canVideo) return config.notify('انتشار ویدیو فقط برای پرمیوم است', 'error');
          if (file.size > (data.maxBytes || STORY_BYTES)) return config.notify('حداکثر حجم استوری ۳۰ مگابایت است', 'error');
          compose(file,video,add,context,after);
        };
        cards.push(input,holder);
      }
      if (layer?.story.expiresAt <= at) closeViewer();
      for (const group of groups) {
        if (group === own && add) continue;
        group.trigger = railCard(group.name,group.avatar,false,() => open(group,initial(group)));
        if (group.items.length > 1) group.trigger.querySelector('.bb-story-ring').append(element('span','bb-story-count',fa.format(group.items.length)));
        updateRing(group); cards.push(group.trigger);
      }
      if (personal) { feed = groups; feedAt = Date.now(); rebuildProfileGroups(); }
      rail.replaceChildren(...cards); rail.hidden = cards.length === 0;
      if (status) status.textContent = groups.length ? '' : 'هنوز استوری فعالی در این گفتگو نیست.';
      const next = [data.quota?.resetsAt, ...items.map(s => s.expiresAt)].filter(t => t > at);
      if (next.length) state.timer = setTimeout(reload,Math.max(500,Math.min(...next) - at + 150));
      return add;
    } catch (e) {
      if (!active()) return;
      if (status) status.textContent = e.message;
      if (personal) state.timer = setTimeout(reload,120_000);
    } finally { state.loading = false; }
  }

  function paintAvatar(state) {
    const items = state.groups.flatMap(g => g.items).filter(s => usable(s) && (s.chat?.kind === 'room' || !s.mine));
    state.avatar.classList.toggle('has-story',!!items.length);
    state.avatar.classList.toggle('story-new',items.some(isUnseen));
    state.avatar.setAttribute('aria-label',items.length ? 'مشاهده استوری' : 'اطلاعات گفتگو');
  }

  async function loadConversation(state) {
    if (conversation !== state) return;
    clearTimeout(state.timer); state.cancel?.abort();
    const cancel = state.cancel = new AbortController();
    try {
      const data = await request(state.key,{ signal:cancel.signal });
      if (conversation !== state || state.cancel !== cancel || state.token !== config.token()) return;
      if (data.conversation !== true) return;
      state.groups = groupsFor(data.stories || [],() => loadConversation(state));
      paintAvatar(state);
      rebuildProfileGroups();
    } catch (_) { /* می‌شود از دکمهٔ استوری دوباره تلاش کرد. */ }
    if (conversation === state && state.cancel === cancel && state.token === config.token()) {
      const tick = () => {
        state.timer = null;
        if (conversation !== state || state.token !== config.token()) return;
        if (document.hidden) { state.timer = setTimeout(tick, 60_000); return; }
        loadConversation(state);
      };
      state.timer = setTimeout(tick, 120_000);
    }
  }
  function trackConversation(context, avatarButton) {
    const old = conversation;
    if (old) {
      old.cancel?.abort(); clearTimeout(old.timer); old.groups = []; paintAvatar(old);
    }
    conversation = context && avatarButton && config?.token()
      ? { key:chatQuery(context), avatar:avatarButton, token:config.token(), groups:[] } : null;
    rebuildProfileGroups();
    if (conversation) loadConversation(conversation);
  }
  function openAvatarStory() {
    const group = conversation?.groups.find(g => g.items.some(s => usable(s) && (s.chat?.kind === 'room' || !s.mine)));
    if (!group || !conversation.avatar.classList.contains('has-story')) return false;
    const index = initial(group);
    if (!usable(group.items[index])) return false;
    group.trigger = conversation.avatar;
    open(group,index); return true;
  }
  window.BBFriendStories = {
    setup(c) { config = c; }, refresh:() => refreshRail(document.getElementById('friend-stories-rail')),
    refreshRail, hideRail, openLink, trackConversation, openAvatarStory, paintProfiles, openProfileStory, primeProfiles,
    back() {
      if (picker) { closePicker(); return true; }
      if (editor) { if (!editor.busy) closeEditor(); return true; }
      if (layer) { if (layer.back) layer.back(); else closeViewer(); return true; }
      return false;
    },
    close() { closeViewer(false); closeEditor(false); closePicker(false); trackConversation(null); }
  };
})();
