// ============ RELIABLE MEDIA PIPELINE (item 7) ============
// The old path uploaded with fetch (no progress, no timeout, no cancel) and then called
// send(), which silently drops the payload when the socket is not OPEN. The file landed on
// the server but the message never appeared — the "half-uploaded" voice/image. Two fixes:
// an XHR upload with progress + abort + timeout, and an outbox that survives a reconnect.
const _outbox = [];
function sendReliable(type, payload) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    try { socket.send(JSON.stringify({ type, payload })); return true; } catch (_) {}
  }
  _outbox.push({ type, payload, at: Date.now() });
  toast('اتصال قطع است؛ پیام پس از وصل شدن ارسال می‌شود');
  return false;
}
// Called right after auth_success, because the server needs ws.user before it will accept
// a message; flushing on socket.onopen would be too early.
function flushOutbox() {
  if (!_outbox.length) return;
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  const stale = Date.now() - 10 * 60 * 1000; // a 10-minute-old media message is not worth resurrecting
  let sent = 0;
  while (_outbox.length) {
    const item = _outbox.shift();
    if (item.at < stale) continue;
    try { socket.send(JSON.stringify({ type: item.type, payload: item.payload })); sent++; }
    catch (_e) { _outbox.unshift(item); break; }
  }
  if (sent) toast('‏' + sent + ' پیام در انتظار ارسال شد', 'success');
}

/* ===== Item 25: today's photo/voice allowance =====
   Photos and voices used to be premium-only, so a free account had none at all. Now every account
   gets five of each per day and premium removes the ceiling. What is left is read from the server
   and then kept up to date for free out of each upload response, so the user is told before picking
   a file rather than after uploading it over a phone connection. */
let _mediaQuota = null, _mediaQuotaAt = 0;
async function refreshMediaQuota(force) {
  if (!force && _mediaQuota && Date.now() - _mediaQuotaAt < 120000) return _mediaQuota;
  try {
    const r = await fetch('/api/media-quota', { headers: { Authorization: 'Bearer ' + authToken } });
    const d = await r.json();
    if (d && d.success && d.quota) { _mediaQuota = d.quota; _mediaQuotaAt = Date.now(); }
  } catch (_eMq) {}
  return _mediaQuota;
}
window.refreshMediaQuota = refreshMediaQuota;

// Fresh numbers arrive with every successful upload, which is why the pre-flight above almost
// never has to ask. The last two get a quiet heads-up so «تمام شد» is never the first news of it.
function noteMediaQuota(qz) {
  if (!qz || !qz.kind) return;
  if (!_mediaQuota) _mediaQuota = {};
  _mediaQuota[qz.kind] = { used: qz.used, limit: qz.limit, remaining: qz.remaining, unlimited: false };
  _mediaQuotaAt = Date.now();
  const what = qz.kind === 'voice' ? 'ویس' : 'عکس';
  if (qz.remaining > 0 && qz.remaining <= 2) {
    toast('امروز ' + Number(qz.remaining).toLocaleString('fa-IR') + ' ' + what + ' دیگر می‌توانید بفرستید');
  } else if (qz.remaining === 0) {
    toast('سهمیه ' + what + ' امروز تمام شد');
  }
}

/* False when today's allowance is already spent, having said so. An unknown quota counts as
   available: the upload endpoint enforces the real limit, so a failed status request must never be
   what stops somebody from sending. */
async function mediaQuotaOk(kind) {
  if (currentUser && (currentUser.isPremium || isStaff())) return true;
  const qz = await refreshMediaQuota();
  const slot = qz && qz[kind];
  if (!slot || slot.unlimited || slot.remaining > 0) return true;
  const what = kind === 'voice' ? 'ویس' : 'عکس';
  toast('سهمیه امروز شما (' + Number(slot.limit).toLocaleString('fa-IR') + ' ' + what +
    ') تمام شد — با پرمیوم بدون محدودیت بفرستید', 'error');
  return false;
}

async function uploadImage(input) {
  /* The picker used to compress and send in one step, so a mis-tap was already public.
     Now it only validates and hands the raw data URL to the preview/crop dialog. */
  const file = input.files && input.files[0];
  input.value = '';
  if (!file) return;
  const target = window.BBChatMedia?.target();
  if (!target || window.BBChatMedia.busy()) return;
  if (file.size > 12 * 1024 * 1024) return toast('حجم تصویر بیش از ۱۲ مگابایت است', 'error');
  if (String(file.type || '').indexOf('image/') !== 0) return toast('فقط فایل تصویری', 'error');
  // Item 25: five photos a day without premium, unlimited with it.
  if (!(await mediaQuotaOk('image'))) return;
  const blobUrl = URL.createObjectURL(file);
  try { await openImgSend(blobUrl, file, target); }
  finally { URL.revokeObjectURL(blobUrl); }
}
window.uploadImage = uploadImage;
async function uploadAvatar(input) {
  // WebView fix: ensure file was actually selected
  if (!input.files || !input.files[0]) return;
  const file = input.files[0];
  if (file.size > 5 * 1024 * 1024) {
    toast('حجم فایل نباید بیشتر از ۵ مگابایت باشد', 'error');
    input.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    openAvatarCrop(reader.result);
  };
  reader.onerror = () => toast('خطا در خواندن فایل', 'error');
  reader.readAsDataURL(file);
  input.value = '';
}
window.uploadAvatar = uploadAvatar;

// ============ AVATAR CROP ============
let _acImg = null, _acScale = 1, _acMinScale = 1, _acOffX = 0, _acOffY = 0, _acDragging = false, _acLastX = 0, _acLastY = 0;
const AC_SIZE = 260; // stage size in CSS px (canvas is also 260x260)
function openAvatarCrop(dataUrl) {
  // Item 24: same guard as the chat picker - a tall photo used to crop from a half-drawn source.
  loadSafeImage(dataUrl).then(img => {
    _acImg = img;
    _acMinScale = Math.max(AC_SIZE / img.width, AC_SIZE / img.height);
    _acScale = _acMinScale;
    _acOffX = 0; _acOffY = 0;
    const zoomEl = $('ac-zoom');
    if (zoomEl) zoomEl.value = 100;
    drawAvatarCrop();
    const ov = $('avatar-crop-overlay');
    if (ov) ov.style.display = 'flex';
  }, () => toast('فایل تصویری نامعتبر است', 'error'));
}
function drawAvatarCrop() {
  const cv = $('ac-canvas');
  if (!cv || !_acImg) return;
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, AC_SIZE, AC_SIZE);
  const w = _acImg.width * _acScale, h = _acImg.height * _acScale;
  const cx = AC_SIZE / 2 + _acOffX, cy = AC_SIZE / 2 + _acOffY;
  ctx.drawImage(_acImg, cx - w / 2, cy - h / 2, w, h);
}
function _acClampOffsets() {
  const w = _acImg.width * _acScale, h = _acImg.height * _acScale;
  const maxOffX = Math.max(0, (w - AC_SIZE) / 2);
  const maxOffY = Math.max(0, (h - AC_SIZE) / 2);
  _acOffX = Math.min(maxOffX, Math.max(-maxOffX, _acOffX));
  _acOffY = Math.min(maxOffY, Math.max(-maxOffY, _acOffY));
}
(function initAvatarCropEvents() {
  document.addEventListener('DOMContentLoaded', () => {
    const stage = $('ac-stage');
    const zoomEl = $('ac-zoom');
    if (!stage || !zoomEl) return;
    const start = (x, y) => { _acDragging = true; _acLastX = x; _acLastY = y; stage.style.cursor = 'grabbing'; };
    const move = (x, y) => {
      if (!_acDragging) return;
      _acOffX += (x - _acLastX); _acOffY += (y - _acLastY);
      _acLastX = x; _acLastY = y;
      _acClampOffsets();
      drawAvatarCrop();
    };
    const end = () => { _acDragging = false; stage.style.cursor = 'grab'; };
    stage.addEventListener('mousedown', e => start(e.clientX, e.clientY));
    window.addEventListener('mousemove', e => move(e.clientX, e.clientY));
    window.addEventListener('mouseup', end);
    stage.addEventListener('touchstart', e => { const t = e.touches[0]; start(t.clientX, t.clientY); }, { passive: true });
    stage.addEventListener('touchmove', e => { const t = e.touches[0]; move(t.clientX, t.clientY); }, { passive: true });
    stage.addEventListener('touchend', end);
    zoomEl.addEventListener('input', () => {
      if (!_acImg) return;
      _acScale = _acMinScale * (Number(zoomEl.value) / 100);
      _acClampOffsets();
      drawAvatarCrop();
    });
  });
})();
window.openTermsPage = () => {
  const p = $('terms-page');
  if (p) p.style.display = 'flex';
};
window.closeTermsPage = () => {
  const p = $('terms-page');
  if (p) p.style.display = 'none';
};
window.cancelAvatarCrop = () => {
  const ov = $('avatar-crop-overlay');
  if (ov) ov.style.display = 'none';
  _acImg = null;
};
window.confirmAvatarCrop = async () => {
  if (!_acImg) return;
  // Render the final square crop at a fixed output resolution (512x512)
  const OUT = 512;
  const out = document.createElement('canvas');
  out.width = OUT; out.height = OUT;
  const octx = out.getContext('2d');
  const scaleRatio = OUT / AC_SIZE;
  const w = _acImg.width * _acScale * scaleRatio, h = _acImg.height * _acScale * scaleRatio;
  const cx = OUT / 2 + _acOffX * scaleRatio, cy = OUT / 2 + _acOffY * scaleRatio;
  drawBanded(octx, _acImg, cx - w / 2, cy - h / 2, w, h);
  const dataUrl = out.toDataURL('image/jpeg', 0.85);
  $('avatar-crop-overlay').style.display = 'none';
  await _uploadCroppedAvatar(dataUrl);
  _acImg = null;
};
/* آیتم ۵: پیامهایِ همان نشست با عکسِ لحظهٔ رندرِ خودشان روی صفحه‌اند، پس یک آواتارِ تازه
   تا ورودِ دوباره به اتاق دیده نمیشد و حبابهایِ خودِ کاربر همان پروفایلِ قبلی (حروفِ
   صورتیِ پیشفرض) را نگه میداشتند. اینجا هم ردیفهایِ کش‌شده درست میشوند و هم حبابهایِ
   روی صفحه - تا یک رندرِ دوباره عکسِ کهنه را برنگرداند. */
function repaintOwnBubbles() {
  if (!currentUser) return;
  const av = currentUser.avatar || '';
  const live = av && av !== '/cdn/default-avatar.png';
  const Q = String.fromCharCode(39);
  const inner = live
    ? '<img src="' + escapeHtml(av) + '" alt="" loading="lazy" onerror="this.style.display=' + Q + 'none' + Q + '">'
    : '<span class="name-initial">' + escapeHtml(getInitial(currentUser.username)) + '</span>';
  document.querySelectorAll('.message-wrap[data-own="1"] .message-avatar').forEach(el => {
    if (!el || el.querySelector('.ch-verified')) return; // پستِ کانال صاحب ندارد
    el.innerHTML = inner;
  });
  const mine = m => m && (m.user_id === currentUser.id || m.from_user_id === currentUser.id ||
    m.userId === currentUser.id || m.username === currentUser.username ||
    m.from === currentUser.username || m.from_username === currentUser.username);
  const fix = arr => { if (Array.isArray(arr)) arr.forEach(m => { if (mine(m)) m.avatar = av; }); };
  try {
    Object.keys(allMessages || {}).forEach(k => fix(allMessages[k]));
    Object.keys(pmMessages || {}).forEach(k => fix(pmMessages[k]));
  } catch (_eRp) {}
}
window.repaintOwnBubbles = repaintOwnBubbles;
async function _uploadCroppedAvatar(dataUrl) {
  try {
    const r = await fetch('/api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ data: dataUrl, type: 'avatar' })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'خطا', 'error');
    currentUser.avatar = d.url;
    $('settings-avatar-img').src = cachedImgSrc(d.url);
    $('settings-avatar-img').style.display = 'block';
    $('settings-avatar-initial').style.display = 'none';
    repaintOwnBubbles(); // آیتم ۵
    toast('✅ آواتار به‌روز شد');
  } catch (e) {
    toast('خطا در آپلود', 'error');
  }
}
window.deleteMessage = async (id, roomId) => {
  const ok = await customConfirm({
    title: 'حذف پیام',
    message: 'این پیام برای همیشه حذف می‌شود؟',
    icon: 'trash',
    iconClass: 'red',
    confirmText: 'حذف',
    confirmClass: 'red'
  });
  if (!ok) return;
  const isPm = chatState.type === 'pm';
  send('delete-message', {
    messageId: id,
    roomId,
    isPm
  });
};

// Open image in fullscreen profile-like dialog
window.openImagePreview = (url, from) => {
  const existing = document.getElementById('img-preview-dialog');
  if (existing) existing.remove();
  const div = document.createElement('div');
  div.id = 'img-preview-dialog';
  div.className = 'dialog-overlay active img-preview-overlay';
  div.innerHTML = `
    <div class="img-preview-wrap">
      <button class="img-preview-close" onclick="document.getElementById('img-preview-dialog').remove();">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><use href="#i-x"/></svg>
      </button>
      <div class="img-preview-header">
        <div class="img-preview-from">${escapeHtml(from || '')}</div>
      </div>
      <img class="img-preview-image" src="${escapeHtml(url)}" alt="">
      <div class="img-preview-actions">
        <a href="${escapeHtml(url)}" target="_blank" class="img-preview-btn">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M14 3v2h3.6L8.5 14.1l1.4 1.4L19 6.4V10h2V3z"/></svg>
          باز کردن در تب جدید
        </a>
      </div>
    </div>`;
  div.onclick = e => {
    if (e.target === div) div.remove();
  };
  document.body.appendChild(div);
};
window.pinMessage = (id, roomId) => send('pin-message', {
  messageId: id,
  roomId
});

// ============ DIALOGS ============
function openEditDialog(msgId) {
  let msg;
  if (chatState.type === 'room' && currentRoom) msg = (allMessages[currentRoom.id] || []).find(m => m.id === msgId);else msg = (pmMessages[chatState.partner] || []).find(m => m.id === msgId);
  const input = $('edit-text'), banner = $('inline-edit-banner');
  if (!msg || !input || !banner) return;
  cancelReply();
  _editingMsgId = msgId;
  input.value = msg.content || msg.text || '';
  input.maxLength = msgMaxFor(chatState.type === 'room' && currentRoom ? currentRoom.id : '');
  $('chat-input').hidden = true;
  input.hidden = banner.hidden = false;
  autoGrowComposer();
  input.focus(); input.setSelectionRange(input.value.length, input.value.length);
  closeMsgActions();
}
window.openEditDialog = openEditDialog;
window.closeEditDialog = () => {
  _editingMsgId = null;
  const input = $('edit-text'), banner = $('inline-edit-banner');
  if (!input || !banner) return;
  $('chat-input').hidden = false;
  input.hidden = banner.hidden = true;
  input.value = '';
  autoGrowComposer();
};
window.submitEdit = () => {
  const t = $('edit-text').value.trim();
  if (!t || !_editingMsgId) {
    closeEditDialog();
    return;
  }
  if (!socket || socket.readyState !== WebSocket.OPEN) return toast('اتصال برقرار نیست', 'error');
  const isPm = chatState.type === 'pm';
  send('edit-message', {
    messageId: _editingMsgId,
    newText: t,
    isPm
  });
  closeEditDialog();
};
$('edit-text')?.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeEditDialog();
  else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && gamePref('entersend')) { e.preventDefault(); submitEdit(); }
});
function openReportDialog(type, target, targetUsername, content) {
  _reportContext = {
    type,
    target,
    targetUsername: targetUsername || target,
    targetContent: content || '',
    reason: null
  };
  $('report-details').value = '';
  $('report-details').style.display = 'none';
  document.querySelectorAll('#report-reasons .report-reason-btn').forEach(b => b.classList.remove('selected'));
  $('report-dialog').classList.add('active');
  closeMsgActions();
}
window.openReportDialog = openReportDialog;
/* Item 20: a message may now contain quotes and real line breaks, and the report button used to pass
   the whole text through an inline onclick attribute — one apostrophe in a message was enough to break
   the handler, and a line break would be a syntax error outright. The button passes the id now and the
   text is looked up here instead. */
function reportMessage(msgId) {
  const list = chatState.type === 'pm'
    ? (pmMessages[chatState.partner] || [])
    : (currentRoom ? (allMessages[currentRoom.id] || []) : []);
  const m = list.find(x => x.id === msgId);
  if (!m) return;
  openReportDialog('message', msgId, m.username || m.from || m.from_username || '',
    m.content || m.text || '');
}
window.reportMessage = reportMessage;
window.closeReportDialog = () => $('report-dialog').classList.remove('active');
document.querySelectorAll('#report-reasons .report-reason-btn').forEach(b => {
  b.onclick = () => {
    document.querySelectorAll('#report-reasons .report-reason-btn').forEach(x => x.classList.remove('selected'));
    b.classList.add('selected');
    if (_reportContext) _reportContext.reason = b.dataset.reason;
    /* Item 10: only «سایر» needs a written explanation — the other three reasons are already
       specific enough to act on, and an empty optional box just slowed reporting down. */
    const det = $('report-details');
    if (det) {
      const isOther = b.dataset.reason === 'other';
      det.style.display = isOther ? '' : 'none';
      if (!isOther) det.value = '';
    }
  };
});
window.submitReport = async () => {
  if (!_reportContext || !_reportContext.reason) {
    toast('یک دلیل انتخاب کنید', 'error');
    return;
  }
  const detailsTxt = $('report-details').value.trim();
  if (_reportContext.reason === 'other' && detailsTxt.length < 3) {
    toast('توضیح تخلف را بنویسید', 'error');
    return;
  }
  try {
    await fetch('/api/report', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify({
        type: _reportContext.type,
        targetUsername: _reportContext.targetUsername,
        targetMessageId: _reportContext.type === 'message' ? _reportContext.target : null,
        targetContent: _reportContext.targetContent,
        reason: _reportContext.reason,
        details: detailsTxt
      })
    });
    toast('✅ گزارش ارسال شد');
  } catch (_unused27) {
    toast('خطا', 'error');
  }
  closeReportDialog();
};
function openBanDialog(username) {
  _banTargetUser = username;
  _banSelectedHours = 24;
  $('ban-target').innerText = username;
  $('ban-reason').value = '';
  document.querySelectorAll('#ban-durations .report-reason-btn').forEach(b => b.classList.remove('selected'));
  document.querySelector('#ban-durations [data-hours="24"]').classList.add('selected');

  /* Item 42: the long spans and «دائمی» belong to senior support and creators. This used to be
     revealed for role 'support' alone - the lowest staff rank - which is the opposite of the rule. */
  const senior = currentUser && (currentUser.role === 'senior' || currentUser.role === 'creator');
  document.querySelectorAll('#ban-durations .ban-dur-senior').forEach(b => { b.style.display = senior ? '' : 'none'; });
  const permaBtn = $('perma-ban-btn');
  if (permaBtn) permaBtn.style.display = senior ? 'block' : 'none';
  $('ban-dialog').classList.add('active');
}
window.openBanDialog = openBanDialog;
window.closeBanDialog = () => $('ban-dialog').classList.remove('active');
document.querySelectorAll('#ban-durations .report-reason-btn').forEach(b => {
  b.onclick = () => {
    document.querySelectorAll('#ban-durations .report-reason-btn').forEach(x => x.classList.remove('selected'));
    b.classList.add('selected');
    _banSelectedHours = parseInt(b.dataset.hours);
  };
});
window.submitBan = () => {
  if (!_banTargetUser) return;
  send('ban-user', {
    username: _banTargetUser,
    hours: _banSelectedHours || null,
    reason: $('ban-reason').value.trim() || 'تخلف'
  });
  closeBanDialog();
};
window.adminPermaBan = async () => {
  if (!_banTargetUser) return;
  const ok = await customConfirm({
    title: 'مسدود دائمی',
    message: `${_banTargetUser} برای همیشه مسدود شود؟`,
    icon: 'ban',
    iconClass: 'red',
    confirmText: 'مسدود دائم',
    confirmClass: 'red'
  });
  if (!ok) return;
  send('admin-perma-ban', {
    username: _banTargetUser,
    reason: $('ban-reason').value.trim() || 'تخلف دائم'
  });
  closeBanDialog();
};

// ===== Staff: chat mute dialog =====
let _muteTarget = null,
  _muteHours = 1;
window.openMuteDialog = username => {
  var _document$querySelect3;
  _muteTarget = username;
  _muteHours = 1;
  $('mute-target').innerText = username;
  $('mute-reason').value = '';
  document.querySelectorAll('#mute-durations .report-reason-btn').forEach(b => b.classList.remove('selected'));
  (_document$querySelect3 = document.querySelector('#mute-durations [data-hours="1"]')) === null || _document$querySelect3 === void 0 || _document$querySelect3.classList.add('selected');
  $('mute-dialog').classList.add('active');
};
window.closeMuteDialog = () => $('mute-dialog').classList.remove('active');
document.querySelectorAll('#mute-durations .report-reason-btn').forEach(b => {
  b.onclick = () => {
    document.querySelectorAll('#mute-durations .report-reason-btn').forEach(x => x.classList.remove('selected'));
    b.classList.add('selected');
    _muteHours = parseInt(b.dataset.hours);
  };
});
window.submitMute = () => {
  if (!_muteTarget) return;
  const permanent = _muteHours === 0;
  send('staff-mute', {
    username: _muteTarget,
    hours: permanent ? null : _muteHours,
    permanent,
    reason: $('mute-reason').value.trim() || 'تخلف در چت'
  });
  closeMuteDialog();
  closeProfileDialog();
};
window.unmuteUser = username => {
  send('staff-unmute', {
    username
  });
};

// ===== Staff: warning box dialog =====
let _warnTarget = null,
  _warnColor = 'red';
window.openWarningDialog = username => {
  var _document$querySelect4;
  _warnTarget = username;
  _warnColor = 'red';
  $('warning-target').innerText = username;
  $('warning-text').value = '';
  document.querySelectorAll('#warning-colors .report-reason-btn').forEach(b => b.classList.remove('selected'));
  (_document$querySelect4 = document.querySelector('#warning-colors [data-color="red"]')) === null || _document$querySelect4 === void 0 || _document$querySelect4.classList.add('selected');
  $('warning-dialog').classList.add('active');
};
window.closeWarningDialog = () => $('warning-dialog').classList.remove('active');
document.querySelectorAll('#warning-colors .report-reason-btn').forEach(b => {
  b.onclick = () => {
    document.querySelectorAll('#warning-colors .report-reason-btn').forEach(x => x.classList.remove('selected'));
    b.classList.add('selected');
    _warnColor = b.dataset.color;
  };
});
window.submitWarning = () => {
  if (!_warnTarget) return;
  const text = $('warning-text').value.trim();
  if (!text) {
    toast('متن هشدار الزامی است', 'error');
    return;
  }
  send('set-warning', {
    username: _warnTarget,
    color: _warnColor,
    text
  });
  closeWarningDialog();
  closeProfileDialog();
};
window.clearWarning = async username => {
  const ok = await customConfirm({
    title: 'حذف هشدار',
    message: `کادر هشدار «${username}» حذف شود؟`,
    icon: 'check',
    iconClass: 'green',
    confirmText: 'حذف',
    confirmClass: 'red'
  });
  if (!ok) return;
  send('clear-warning', {
    username
  });
  closeProfileDialog();
};

// ===== Staff: reset account dialog =====
let _resetTarget = null;
window.openResetDialog = username => {
  _resetTarget = username;
  $('reset-target').innerText = username;
  ['reset-coins', 'reset-items', 'reset-messages', 'reset-chalks'].forEach(id => {
    const e = $(id);
    if (e) e.checked = true;
  });
  $('reset-dialog').classList.add('active');
};
window.closeResetDialog = () => $('reset-dialog').classList.remove('active');
window.submitReset = async () => {
  var _$13, _$14, _$15, _$16;
  if (!_resetTarget) return;
  const what = {
    coins: (_$13 = $('reset-coins')) === null || _$13 === void 0 ? void 0 : _$13.checked,
    items: (_$14 = $('reset-items')) === null || _$14 === void 0 ? void 0 : _$14.checked,
    messages: (_$15 = $('reset-messages')) === null || _$15 === void 0 ? void 0 : _$15.checked,
    chalks: (_$16 = $('reset-chalks')) === null || _$16 === void 0 ? void 0 : _$16.checked
  };
  if (!what.coins && !what.items && !what.messages && !what.chalks) {
    toast('حداقل یک مورد را انتخاب کنید', 'error');
    return;
  }
  const ok = await customConfirm({
    title: 'بازنشانی اکانت',
    message: `موارد انتخابی اکانت «${_resetTarget}» بازنشانی شود؟ این عمل برگشت‌ناپذیر است.`,
    icon: 'ban',
    iconClass: 'red',
    confirmText: 'ریست',
    confirmClass: 'red'
  });
  if (!ok) return;
  send('staff-reset', {
    username: _resetTarget,
    what
  });
  closeResetDialog();
  closeProfileDialog();
};
window.adminDeleteAvatar = async () => {
  if (!_banTargetUser) return;
  const ok = await customConfirm({
    title: 'حذف عکس پروفایل',
    message: `عکس پروفایل ${_banTargetUser} حذف شود؟`,
    icon: 'image',
    iconClass: 'red',
    confirmText: 'حذف',
    confirmClass: 'red'
  });
  if (!ok) return;
  send('admin-delete-avatar', {
    username: _banTargetUser
  });
  closeBanDialog();
};

// BlackPost
function openBlackPostDialog() {
  $('bp-title').value = '';
  $('bp-text').value = '';
  $('bp-counter').innerText = '0';
  $('blackpost-dialog').classList.add('active');
}
window.openBlackPostDialog = openBlackPostDialog;
window.closeBlackPostDialog = () => $('blackpost-dialog').classList.remove('active');
$('bp-text').oninput = () => $('bp-counter').innerText = $('bp-text').value.length;
window.submitBlackPost = async () => {
  const title = $('bp-title').value.trim();
  const content = $('bp-text').value.trim();
  if (!title || !content) {
    toast('عنوان و متن لازم', 'error');
    return;
  }
  try {
    const r = await fetch('/api/blackpost', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify({
        title,
        content
      })
    });
    const d = await r.json();
    if (d.success) {
      toast('✅ بلک‌پست منتشر شد');
      closeBlackPostDialog();
      if (_viewingProfileOf === currentUser.username) showUserProfile(currentUser.username);
    } else toast(d.error || 'خطا', 'error');
  } catch (_unused28) {
    toast('خطا', 'error');
  }
};

// Edit profile
/* ===== Item 23: Jalali birth date =====
   The field used to be <input type="date">, i.e. a Gregorian picker. Somebody who knows they were
   born on ۱۲ مرداد ۱۳۷۰ had to convert that date themselves, and most people guessed. It is three
   Jalali selects now, and the Gregorian date the database already stores is derived from them - so
   users.birth_date, the server's computeAge() and everything that reads `age` are untouched.
   The conversion is the standard jalCal algorithm rather than Intl: an old Android WebView cannot be
   relied on for the Persian calendar, and Intl cannot convert back the other way at all. */
const JMONTHS = ['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور','مهر','آبان','آذر','دی','بهمن','اسفند'];
function faDigits(n) {
  return String(n).replace(/[0-9]/g, c => _FA_D[+c]);
}
function jdiv(a, b) { return ~~(a / b); }
function jmod(a, b) { return a - ~~(a / b) * b; }

// Leap pattern of a Jalali year plus the day of March that its Farvardin 1 lands on.
function jalCal(jy) {
  const breaks = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];
  if (jy < breaks[0] || jy >= breaks[breaks.length - 1]) return null;
  const gy = jy + 621;
  let leapJ = -14, jp = breaks[0], jm = 0, jump = 0, n = 0;
  for (let i = 1; i < breaks.length; i++) {
    jm = breaks[i];
    jump = jm - jp;
    if (jy < jm) break;
    leapJ += jdiv(jump, 33) * 8 + jdiv(jmod(jump, 33), 4);
    jp = jm;
  }
  n = jy - jp;
  leapJ += jdiv(n, 33) * 8 + jdiv(jmod(n, 33) + 3, 4);
  if (jmod(jump, 33) === 4 && jump - n === 4) leapJ++;
  const leapG = jdiv(gy, 4) - jdiv((jdiv(gy, 100) + 1) * 3, 4) - 150;
  const march = 20 + leapJ - leapG;
  if (jump - n < 6) n = n - jump + jdiv(jump + 4, 33) * 33;
  let leap = jmod(jmod(n + 1, 33) - 1, 4);
  if (leap === -1) leap = 4;
  return { leap: leap, gy: gy, march: march };
}
// Gregorian date to Julian day number, and back.
function jg2d(gy, gm, gd) {
  const d = jdiv((gy + jdiv(gm - 8, 6) + 100100) * 1461, 4)
    + jdiv(153 * jmod(gm + 9, 12) + 2, 5) + gd - 34840408;
  return d - jdiv(jdiv(gy + 100100 + jdiv(gm - 8, 6), 100) * 3, 4) + 752;
}
function jd2g(jdn) {
  let j = 4 * jdn + 139361631;
  j += jdiv(jdiv(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = jdiv(jmod(j, 1461), 4) * 5 + 308;
  const gd = jdiv(jmod(i, 153), 5) + 1;
  const gm = jmod(jdiv(i, 153), 12) + 1;
  const gy = jdiv(j, 1461) - 100100 + jdiv(8 - gm, 6);
  return { gy: gy, gm: gm, gd: gd };
}
function jalaaliMonthLength(jy, jm) {
  if (jm <= 6) return 31;
  if (jm <= 11) return 30;
  const r = jalCal(jy);
  return (r && r.leap === 0) ? 30 : 29;
}
function jalaaliToGregorian(jy, jm, jd) {
  const r = jalCal(jy);
  if (!r) return null;
  return jd2g(jg2d(r.gy, 3, r.march) + (jm - 1) * 31 - jdiv(jm, 7) * (jm - 7) + jd - 1);
}
function gregorianToJalaali(gy, gm, gd) {
  const jdn = jg2d(gy, gm, gd);
  let jy = jd2g(jdn).gy - 621;
  const r = jalCal(jy);
  if (!r) return null;
  let k = jdn - jg2d(r.gy, 3, r.march);
  if (k >= 0) {
    if (k <= 185) return { jy: jy, jm: 1 + jdiv(k, 31), jd: jmod(k, 31) + 1 };
    k -= 186;
  } else {
    jy--;
    k += 179;
    if (r.leap === 1) k++;
  }
  return { jy: jy, jm: 7 + jdiv(k, 30), jd: jmod(k, 30) + 1 };
}

/* Rebuilt every time the dialog opens: the year list is relative to today, and the day list to the
   chosen month, so an impossible date like ۳۱ اسفند cannot be picked in the first place. */
function buildJDatePicker(gregorianDate) {
  const ys = $('ep-birth-y'), ms = $('ep-birth-m');
  if (!ys || !ms) return;
  const now = new Date();
  const nowJ = gregorianToJalaali(now.getFullYear(), now.getMonth() + 1, now.getDate());
  const thisJy = nowJ ? nowJ.jy : 1404;
  const mt = /^([0-9]{4})-([0-9]{2})-([0-9]{2})/.exec(String(gregorianDate || ''));
  const sel = mt ? gregorianToJalaali(+mt[1], +mt[2], +mt[3]) : null;
  // Five to a hundred years old: younger than five is nobody, older than a hundred is a mis-tap.
  let yo = '<option value="">سال</option>';
  for (let y = thisJy - 5; y >= thisJy - 100; y--) {
    yo += '<option value="' + y + '"' + (sel && sel.jy === y ? ' selected' : '') + '>' + faDigits(y) + '</option>';
  }
  ys.innerHTML = yo;
  let mo = '<option value="">ماه</option>';
  for (let i = 0; i < 12; i++) {
    mo += '<option value="' + (i + 1) + '"' + (sel && sel.jm === i + 1 ? ' selected' : '') + '>' + JMONTHS[i] + '</option>';
  }
  ms.innerHTML = mo;
  fillJDays(sel ? sel.jd : 0);
  updateJDateOut();
}
function fillJDays(keep) {
  const ds = $('ep-birth-d');
  if (!ds) return;
  const ys = $('ep-birth-y'), ms = $('ep-birth-m');
  const jy = parseInt(ys && ys.value) || 0, jm = parseInt(ms && ms.value) || 0;
  const len = (jy && jm) ? jalaaliMonthLength(jy, jm) : 31;
  let o = '<option value="">روز</option>';
  for (let d = 1; d <= len; d++) {
    o += '<option value="' + d + '"' + (keep === d ? ' selected' : '') + '>' + faDigits(d) + '</option>';
  }
  ds.innerHTML = o;
}
/* The hidden #ep-birth carries the Gregorian date, which is the only part the request sends. Two
   spinners out of three deliberately clear it instead of storing half a date. */
function readJDate() {
  const jy = parseInt(($('ep-birth-y') || {}).value) || 0;
  const jm = parseInt(($('ep-birth-m') || {}).value) || 0;
  const jd = parseInt(($('ep-birth-d') || {}).value) || 0;
  if (!jy || !jm || !jd) return null;
  const g = jalaaliToGregorian(jy, jm, jd);
  if (!g) return null;
  const two = v => (v < 10 ? '0' : '') + v;
  const now = new Date();
  let age = now.getFullYear() - g.gy;
  const md = (now.getMonth() + 1) - g.gm;
  if (md < 0 || (md === 0 && now.getDate() < g.gd)) age--;
  return { iso: g.gy + '-' + two(g.gm) + '-' + two(g.gd), age: (age >= 0 && age <= 120) ? age : null };
}
function updateJDateOut() {
  const g = readJDate(), out = $('ep-birth'), ageEl = $('ep-age');
  if (out) out.value = g ? g.iso : '';
  if (ageEl) ageEl.textContent = (g && g.age != null) ? '(' + faDigits(g.age) + ' سال)' : '';
}
// اسفند has 29 days in an ordinary year, so a ۳۰ left over from another month must not survive.
function onJDateChange() {
  fillJDays(parseInt(($('ep-birth-d') || {}).value) || 0);
  updateJDateOut();
}
window.onJDateChange = onJDateChange;

function openEditProfile() {
  $('ep-bio').value = currentUser.bio || '';
  // Populate the province <select> (value=id, text=label) — was previously empty,
  // which caused province changes to never save.
  const sel = $('ep-province');
  if (sel) {
    sel.innerHTML = PROVINCES.map(p => `<option value="${p.id}">${p.name}</option>`).join('');
    sel.value = currentUser.province || 'tehran';
    // Keep city in sync with chosen province by default
    sel.onchange = () => {
      const cityInput = $('ep-city');
      if (cityInput) cityInput.value = provinceLabel(sel.value);
    };
  }
  $('ep-city').value = currentUser.city || provinceLabel(currentUser.province || 'tehran');
  // Gender + birth date
  const gsel = $('ep-gender');
  if (gsel) gsel.value = String(currentUser.gender || 0);
  // Item 23: the three Jalali spinners, filled from the stored Gregorian date (or left empty).
  buildJDatePicker(currentUser.birthDate ? String(currentUser.birthDate).slice(0, 10) : '');
  $('editprofile-dialog').classList.add('active');
}
window.openEditProfile = openEditProfile;
window.closeEditProfileDialog = () => $('editprofile-dialog').classList.remove('active');
window.submitEditProfile = async () => {
  var _$17, _$18, _$19, _$20;
  const provId = ((_$17 = $('ep-province')) === null || _$17 === void 0 ? void 0 : _$17.value) || currentUser.province || 'tehran';
  const cityVal = (((_$18 = $('ep-city')) === null || _$18 === void 0 ? void 0 : _$18.value) || '').trim() || provinceLabel(provId);
  const genderVal = parseInt(((_$19 = $('ep-gender')) === null || _$19 === void 0 ? void 0 : _$19.value) || '0') || 0;
  const birthVal = (((_$20 = $('ep-birth')) === null || _$20 === void 0 ? void 0 : _$20.value) || '').trim(); // YYYY-MM-DD or ''
  /* Item 23: two spinners out of three is a half-answered question rather than a date. Saying so
     beats saving everything else and quietly dropping the birthday. */
  const jPicked = ['ep-birth-y', 'ep-birth-m', 'ep-birth-d'].filter(id => { const el = $(id); return el && el.value; }).length;
  if (jPicked && jPicked < 3) return toast('تاریخ تولد را کامل انتخاب کنید', 'error');
  const body = {
    bio: $('ep-bio').value,
    province: provId,
    city: cityVal,
    gender: genderVal
  };
  if (birthVal) body.birthDate = birthVal;
  try {
    const r = await fetch('/api/profile-update', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify(body)
    });
    const d = await r.json();
    if (d.success) {
      currentUser = {
        ...currentUser,
        ...d.user
      };
      updateUserUI();
      toast('✅ ذخیره شد');
      closeEditProfileDialog();
    } else {
      toast(d.error || 'خطا', 'error');
    }
  } catch (_unused29) {
    toast('خطا', 'error');
  }
};

// Change username
function openChangeUsername() {
  $('username-hint').innerText = currentUser.usernameChanged ? '⚠️ هزینه: ۱۵ سکه' : '✨ دفعه اول رایگان است';
  $('new-username').value = '';
  $('username-dialog').classList.add('active');
}
window.openChangeUsername = openChangeUsername;
window.closeUsernameDialog = () => $('username-dialog').classList.remove('active');
window.submitChangeUsername = async () => {
  const v = $('new-username').value.trim();
  if (!v || v.length < 5 || v.length > 20) {
    toast('نام کاربری باید ۵ تا ۲۰ کاراکتر باشد', 'error');
    return;
  }
  if (!/^[a-zA-Z0-9_]+$/.test(v)) {
    toast('فقط حروف انگلیسی، عدد و _', 'error');
    return;
  }
  try {
    const r = await fetch('/api/change-username', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify({
        newUsername: v
      })
    });
    const d = await r.json();
    if (d.success) {
      currentUser = d.user;
      updateUserUI();
      toast('✅ نام کاربری تغییر کرد');
      closeUsernameDialog();
    } else toast(d.error || 'خطا', 'error');
  } catch (_unused30) {
    toast('خطا', 'error');
  }
};

// ============ PROFILE DIALOG ============
async function showUserProfile(username) {
  if (!username) return;
  try {
    const r = await fetch('/api/user/' + encodeURIComponent(username));
    const d = await r.json();
    if (!d.success) {
      toast('کاربر یافت نشد', 'error');
      return;
    }
    window._lastViewedUser = d.user;
    window._lastViewedUserPosts = d.posts || [];
    _viewingProfileOf = username;
    renderProfileDialog(d.user, d.posts || []);
    // Check friend status for accurate button rendering
    if (username !== currentUser.username) {
      send('check-friend-status', {
        username
      });
    }
  } catch (_unused31) {
    toast('خطا', 'error');
  }
}
window.showUserProfile = showUserProfile;
window.showMyProfile = () => showUserProfile(currentUser.username);
window.showChatPartnerProfile = () => {
  if (chatState.type === 'pm' && chatState.partner) showUserProfile(chatState.partner);
};

// Format a "last seen" timestamp into a friendly Persian relative string.
function formatLastSeen(ts) {
  if (!ts) return 'نامشخص';
  const diff = Date.now() - Number(ts);
  if (diff < 60000) return 'لحظاتی پیش';
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins.toLocaleString('fa-IR')} دقیقه پیش`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs.toLocaleString('fa-IR')} ساعت پیش`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days.toLocaleString('fa-IR')} روز پیش`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months.toLocaleString('fa-IR')} ماه پیش`;
  return `${Math.floor(months / 12).toLocaleString('fa-IR')} سال پیش`;
}

// Block / unblock a user
window.blockUser = async username => {
  const ok = await customConfirm({
    title: 'بلاک کردن کاربر',
    message: `«${username}» بلاک شود؟ پیام‌ها و دوستی متقابل قطع می‌شود.`,
    icon: 'x',
    iconClass: 'red',
    confirmText: 'بلاک',
    confirmClass: 'red'
  });
  if (!ok) return;
  send('block-user', {
    username
  });
};
window.unblockUser = async username => {
  send('unblock-user', {
    username
  });
};

let roomInfoView;
function conversationStoryContext() {
  if (!chatState.inChatroom) return null;
  if (chatState.type === 'pm') return chatState.partner && chatState.partner !== currentUser?.username ? { peer:chatState.partner } : null;
  return currentRoom?.id ? { room:currentRoom.id, avatar:findRoom(currentRoom.id)?.avatar || '/cdn/logo-icon.png' } : null;
}
function refreshStoryAvatar() {
  const context = conversationStoryContext();
  if ($('ch-stories-btn')) $('ch-stories-btn').hidden = !context;
  const avatar = $('ch-avatar');
  if (avatar) {
    if (context?.peer) avatar.dataset.storyUser = context.peer;
    else delete avatar.dataset.storyUser;
  }
  window.BBFriendStories?.trackConversation(context,avatar);
}
window.onChatAvatarClick = () => {
  const avatar = $('ch-avatar');
  if (window.BBFriendStories?.openAvatarStory() || window.BBFriendStories?.openProfileStory(avatar?.dataset.storyUser,avatar)) return;
  onChatHeaderClick();
};
window.onChatHeaderClick = () => {
  if (chatState.type === 'pm' && chatState.partner) {
    showUserProfile(chatState.partner);
  } else if (chatState.inChatroom && currentRoom?.id) {
    openRoomInfoDialog(currentRoom);
  }
};

window.openConversationStories = () => {
  const context = conversationStoryContext();
  if (!context) return;
  if (context.room) return openRoomInfoDialog(currentRoom,'stories');
  const dialog = $('chat-stories-dialog');
  $('chat-stories-title').textContent = 'استوری‌های گفت‌وگو با ' + context.peer;
  dialog.classList.add('active'); dialog.querySelector('button')?.focus();
  window.BBFriendStories?.refreshRail($('chat-context-story-rail'),context,$('chat-context-story-status'));
};
window.closeConversationStories = () => {
  $('chat-stories-dialog')?.classList.remove('active');
  window.BBFriendStories?.hideRail($('chat-context-story-rail'));
};

function openRoomInfoDialog(room, tab = 'members') {
  if (roomInfoView?.room.id === room.id) { showRoomEditor(false); return selectRoomInfoTab(tab); }
  closeRoomInfoDialog(false);
  const token = authToken, cancel = new AbortController();
  const view = roomInfoView = { room, cancel, opener:document.activeElement, endpoint:'/api/room-profile/' + encodeURIComponent(room.id) };
  view.current = () => roomInfoView === view && token === authToken && currentRoom?.id === room.id;
  view.request = async (suffix = '', options = {}) => {
    const r = await fetch(view.endpoint + suffix,{ ...options, signal:options.signal || cancel.signal,
      headers:{ Authorization:'Bearer ' + token, ...options.headers },cache:'no-store' });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data?.success) throw Error(data?.error || 'اطلاعات گروه در دسترس نیست');
    return data;
  };
  $('ri-room-name').textContent = room.name || 'گروه';
  $('ri-room-avatar').innerHTML = roomAvatarHtml(findRoom(room.id) || room);
  $('ri-about').hidden = true; $('ri-about').textContent = '';
  $('ri-profile-actions').replaceChildren(); $('ri-edit').hidden = true;
  $('ri-play-song').hidden = !roomSongUrl(room);
  $('ri-online-count').textContent = '…'; $('ri-private-note').hidden = true;
  $('ri-admins').replaceChildren(); $('ri-members').replaceChildren();
  for (const section of $('ri-members-pane').querySelectorAll('.ri-section')) section.hidden = true;
  $('roominfo-dialog').classList.add('active');
  $('roominfo-dialog').querySelector('[role="dialog"]').setAttribute('aria-modal',String(!matchMedia('(min-width:880px)').matches));
  $('chatroom-screen').classList.add('room-info-open');
  $('ch-info-button').setAttribute('aria-expanded','true');
  showRoomEditor(false); selectRoomInfoTab(tab); $('ri-back').focus();
  loadRoomProfile(view);
  send('get-room-members',{ roomId:room.id });
}
window.closeRoomInfoDialog = (restore = true) => {
  if (!roomInfoView) return;
  const view = roomInfoView; roomInfoView = null;
  view.cancel.abort(); view.shared?.abort();
  view.moreMembers?.remove();
  $('ri-shared-pane').querySelectorAll('audio').forEach(a => a.pause());
  window.BBFriendStories?.hideRail($('ri-story-rail'));
  $('roominfo-dialog').classList.remove('active'); $('chatroom-screen').classList.remove('room-info-open');
  $('ch-info-button').setAttribute('aria-expanded','false');
  if (restore) (view.opener?.getClientRects().length ? view.opener : $('ch-info-button'))?.focus({ preventScroll:true });
};
window.backRoomInfo = () => { if (roomInfoView?.editing) showRoomEditor(false); else closeRoomInfoDialog(); };
window.showRoomEditor = (editing = true) => {
  if (!roomInfoView || (editing && $('ri-edit').hidden)) return;
  roomInfoView.editing = editing;
  $('ri-panel-title').textContent = editing ? 'تنظیمات گروه' : 'اطلاعات گروه';
  $('ri-overview').hidden = editing;
  $('ri-profile-actions').hidden = !editing;
  if (editing) $('ri-profile-actions').querySelector('input,button')?.focus();
};
window.copyRoomLink = async () => {
  if (!roomInfoView?.current()) return;
  const link = new URL('/Game',location.origin);
  link.searchParams.set('group',roomInfoView.room.id);
  try { await navigator.clipboard.writeText(link.href); toast('لینک گروه کپی شد'); }
  catch (_) { toast('کپی لینک ممکن نشد','error'); }
};

function selectRoomInfoTab(tab) {
  const view = roomInfoView;
  if (!view || !['members','stories','media','voice','links'].includes(tab)) return;
  view.tab = tab;
  for (const b of $('ri-tabs').querySelectorAll('[data-ri-tab]')) {
    const selected = b.dataset.riTab === tab;
    b.setAttribute('aria-selected',String(selected)); b.tabIndex = selected ? 0 : -1;
  }
  $('ri-members-pane').hidden = tab !== 'members'; $('ri-stories-pane').hidden = tab !== 'stories';
  const shared = $('ri-shared-pane'); shared.hidden = tab === 'members' || tab === 'stories';
  view.shared?.abort(); shared.querySelectorAll('audio').forEach(a => a.pause()); shared.replaceChildren();
  if (tab === 'stories') window.BBFriendStories?.refreshRail($('ri-story-rail'),conversationStoryContext(),$('ri-story-status'));
  else window.BBFriendStories?.hideRail($('ri-story-rail'));
  if (!shared.hidden) loadRoomShared(view,tab,shared);
}
async function loadRoomShared(view, tab, panel) {
  const cancel = view.shared = new AbortController();
  panel.setAttribute('aria-labelledby','ri-tab-'+tab);
  panel.textContent = 'در حال دریافت…';
  try {
    const items = view.room.id === 'staff_private'
      ? (allMessages.staff_private || []).slice().reverse().filter(m => !m.bot && (tab === 'voice' ? m.kind === 'voice' : tab === 'links' && /https?:\/\//.test(m.content || '')))
      : (await view.request('/shared?tab=' + tab,{ signal:cancel.signal })).items;
    if (!view.current() || cancel.signal.aborted) return;
    const list = document.createElement('div'); list.className = 'ri-shared ri-shared-' + tab;
    for (const item of items || []) {
      const row = document.createElement(tab === 'media' ? 'button' : 'div');
      row.className = 'ri-media-item';
      if (tab === 'media') {
        const pic = document.createElement('img'); pic.src = item.url; pic.loading = 'lazy'; pic.alt = 'تصویر گروه';
        row.type = 'button'; row.append(pic); row.onclick = () => openImagePreview(item.url,view.room.name);
      } else if (tab === 'voice') {
        const audio = document.createElement('audio'); audio.src = item.url; audio.controls = true; audio.preload = 'none'; row.append(audio);
        audio.onplay = () => list.querySelectorAll('audio').forEach(a => { if (a !== audio) a.pause(); });
      } else row.innerHTML = linkifyText(escapeHtml(item.content || ''));
      list.append(row);
    }
    if (list.childElementCount) panel.replaceChildren(list); else panel.textContent = 'هنوز موردی برای نمایش نیست.';
  } catch (err) { if (view.current() && !cancel.signal.aborted) panel.textContent = err.message; }
}

$('ri-tabs').addEventListener('click', e => { const button = e.target.closest('[data-ri-tab]'); if (button) selectRoomInfoTab(button.dataset.riTab); });
$('ri-tabs').addEventListener('keydown', e => {
  if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
  const buttons = [...$('ri-tabs').querySelectorAll('[data-ri-tab]')];
  const i = buttons.indexOf(e.target); if (i < 0) return;
  e.preventDefault();
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length-1 : (i + (e.key === 'ArrowLeft' ? 1 : -1) + buttons.length) % buttons.length;
  selectRoomInfoTab(buttons[next].dataset.riTab); buttons[next].focus();
});
$('roominfo-dialog').addEventListener('click',e => { if (e.target === $('roominfo-dialog')) closeRoomInfoDialog(); });
$('chat-stories-dialog').addEventListener('click',e => { if (e.target === $('chat-stories-dialog')) closeConversationStories(); });
document.addEventListener('keydown',e => {
  if (e.key !== 'Escape' || e.defaultPrevented || !chatState.inChatroom || $('friend-story-viewer') || document.querySelector('.bb-story-editor')) return;
  const dialog = topmostDialog();
  if (dialog?.id === 'chat-stories-dialog') closeConversationStories();
  else if (dialog?.id === 'roominfo-dialog') backRoomInfo();
  else if (!dialog && !$('ch-tools-menu').hidden) { toggleChatTools(false); $('ch-tools-toggle').focus(); }
  else if (!dialog && !$('chat-search-bar').hidden) { toggleChatSearch(false); $('ch-search-toggle').focus(); }
  else return;
  e.preventDefault();
});

function paintRoomProfile(room) {
  $('ri-room-name').textContent = room.name;
  $('ri-room-avatar').innerHTML = roomAvatarHtml(room);
  $('ri-about').textContent = room.about || ''; $('ri-about').hidden = !room.about;
}
async function loadRoomProfile(view) {
  const { room, current:stillOpen, request } = view;
  try {
    const data = await request();
    if (!stillOpen()) return;
    paintRoomProfile(data.room);
    $('ri-online-count').textContent = faDigits(data.online ?? 0);
    if (data.staffView) loadRecentRoomMembers(view);
    currentRoom.song = room.song = data.song;
    $('ri-play-song').hidden = !roomSongUrl(currentRoom);
    updateRoomMusicControl();
    $('ri-edit').hidden = !(data.canEdit || data.canMusic);
    const host = $('ri-profile-actions'); host.replaceChildren();
    if (data.canEdit) {
      const edit = document.createElement('section'); edit.className = 'ri-editor';
      edit.innerHTML = '<h3>اطلاعات گروه</h3><form><label>نام گروه<input name="name" maxlength="60" required></label><label>معرفی گروه<textarea name="about" rows="3" maxlength="500"></textarea></label><label>عکس گروه<input name="avatar" type="file" accept="image/*"></label><button type="submit" class="dialog-btn purple">ذخیرهٔ تغییرات</button></form>';
      const form = edit.querySelector('form'), input = form.elements.namedItem('name'), image = form.elements.namedItem('avatar');
      const about = form.elements.namedItem('about'); about.value = data.room.about || '';
      input.value = data.room.name;
      form.onsubmit = async e => {
        e.preventDefault(); const save = form.querySelector('button');
        if (save.disabled || !input.value.trim()) return;
        save.disabled = true;
        try {
          const file = image.files[0];
          const body = {name:input.value,about:about.value};
          if (file) {
            if (file.size > 5*1024*1024) throw Error('سقف حجم عکس ۵ مگابایت است');
            body.avatarParts = await window.BBUploadParts.stage(file,'room-photo',authToken,null,() => !stillOpen());
            body.avatarLength = file.size;
          }
          if (!stillOpen()) return;
          const fresh = await request('',{ method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body) });
          if (stillOpen()) {
            Object.assign(room,fresh);
            paintRoomProfile(fresh); input.value = fresh.name; about.value = fresh.about;
            $('ch-title').textContent = fresh.name;
            $('ch-avatar').innerHTML = roomAvatarHtml(room);
            image.value = ''; showRoomEditor(false); $('ri-edit').focus();
          }
          loadRooms(true); toast('اطلاعات اتاق ذخیره شد');
        } catch (err) { toast(err.message,'error'); } finally { save.disabled = false; }
      };
      host.append(edit);
    }
    if (data.canMusic) {
      const change = document.createElement('section'); change.className = 'ri-editor';
      change.innerHTML = '<h3>آهنگ گروه</h3><form><label>فایل صوتی (تا ۳۰ مگابایت)<input name="audio" type="file" accept="audio/*" required></label><button type="submit" class="dialog-btn purple">آپلود آهنگ</button></form>';
      const form = change.querySelector('form');
      form.onsubmit = async e => {
        e.preventDefault(); const button = form.querySelector('button'), file = form.elements.namedItem('audio').files[0];
        if (button.disabled || !file) return;
        if (file.size > 30*1024*1024) return toast('سقف حجم آهنگ ۳۰ مگابایت است','error');
        button.disabled = true; button.textContent = 'در حال آپلود…';
        try {
          const payload = new FormData(); payload.append('file',file);
          const result = await request('/song',{ method:'POST',body:payload });
          if (room.id === 'public') { window._setting_songUrl = result.url; window._setting_songEnabled = true; renderChatroomSong(); }
          if (stillOpen()) { currentRoom.song = room.song = result.url; $('ri-play-song').hidden = false; form.reset(); updateRoomMusicControl(); }
          toast('آهنگ اتاق ذخیره شد');
        } catch (err) { toast(err.message,'error'); }
        finally { button.disabled = false; button.textContent = 'آپلود آهنگ'; }
      };
      host.append(change);
    }
  } catch (err) { if (stillOpen()) toast(err.message,'error'); }
}
async function loadRecentRoomMembers(view, before = '') {
  if (view.loadingMembers) return;
  view.loadingMembers = true;
  const admins = $('ri-admins'), members = $('ri-members');
  admins.previousElementSibling.textContent = 'پرسنل فعال در ۷ روز اخیر';
  members.previousElementSibling.textContent = 'اعضای فعال در ۷ روز اخیر';
  view.moreMembers?.remove();
  if (!before) { admins.replaceChildren(); members.textContent = 'در حال دریافت…'; }
  $('ri-private-note').hidden = true;
  for (const section of $('ri-members-pane').querySelectorAll('.ri-section')) section.hidden = false;
  const more = (label, cursor) => {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'dialog-btn glass'; button.textContent = label;
    button.onclick = () => loadRecentRoomMembers(view,cursor);
    members.after(button); view.moreMembers = button;
  };
  try {
    const data = await view.request('/members' + (before ? '?before=' + encodeURIComponent(before) : ''));
    if (!view.current()) return;
    $('ri-online-count').textContent = faDigits(data.total);
    if (!before) members.replaceChildren();
    for (const member of data.members) {
      const row = document.createElement('button');
      row.type = 'button'; row.className = 'ri-member';
      row.innerHTML = `<span class="ri-avatar">${member.avatar ? `<img src="${escapeAttr(member.avatar)}" alt="">` : escapeHtml(getInitial(member.username))}${member.online ? '<span class="online-dot ri-online"></span>' : ''}</span>
        <span class="ri-name">${nameMarksHtml(member,badgeSvg(member.badge))}<bdi>${escapeHtml(member.username)}</bdi><small>${member.online ? 'آنلاین' : escapeHtml(formatLastSeen(member.lastSeen))}</small></span>`;
      row.onclick = () => { closeRoomInfoDialog(false); showUserProfile(member.username); };
      (member.isStaff ? admins : members).append(row);
    }
    if (!before && !data.members.length) members.textContent = 'در هفتهٔ گذشته عضوی آنلاین نبوده است';
    if (data.next) more('نمایش ادامهٔ اعضا',data.next);
  } catch (error) {
    if (view.current()) { if (!before) members.textContent = error.message; more('تلاش دوباره',before); }
  } finally { view.loadingMembers = false; }
}
function renderRoomMembers(data) {
  // Also update header online count if it's the current room
  if (currentRoom && data.roomId === currentRoom.id) {
    const el = document.getElementById('ch-online-count');
    if (el) el.innerText = (data.total || 0).toLocaleString('fa-IR');
  }
  if (!roomInfoView?.current() || roomInfoView.room.id !== data.roomId) return;
  $('ri-online-count').textContent = (data.total || 0).toLocaleString('fa-IR');
  $('ri-private-note').hidden = !!data.staffView;
}
/* Items 1/2/8/28: the hero layout. Every field the old two-column header carried is still
   written here — the difference is where it lands, not what is shown. */
function renderProfileDialog(user, posts) {
  const isMe = user.username === currentUser.username;
  window._dpUser = user;
  // Apply SET graphic class to dialog-sheet for Theolder/Moros (matched set) + Nategh
  const sheet = $('dp-sheet');
  if (sheet) {
    sheet.classList.remove('set-theolder-profile', 'set-nategh-profile');
    if (user.username === 'Theolder' || user.username === 'Moros') {
      sheet.classList.add('set-theolder-profile');
    } else if (user.username === 'Nategh') {
      sheet.classList.add('set-nategh-profile');
    }
    sheet.scrollTop = 0;
  }
  const badge = user.customBadge
    ? `<img class="custom-badge" src="${escapeAttr(user.customBadge)}" alt="" onerror="this.style.display='none'">`
    : badgeSvg(user.badge);
  $('dp-name').innerHTML = `${nameMarksHtml(user, badge + ' ')}${escapeHtml(user.username)}`;
  const handleEl = $('dp-handle');
  if (handleEl) handleEl.textContent = '@' + user.username;
  $('dp-initial').innerText = getInitial(user.username);
  const avUname = $('dp-avatar-username');
  if (avUname) avUname.innerText = user.username || '';
  if (user.avatar && user.avatar !== '/cdn/default-avatar.png') {
    $('dp-avatar-img').src = cachedImgSrc(user.avatar);
    $('dp-avatar-img').style.display = 'block';
    $('dp-initial').style.display = 'none';
  } else {
    $('dp-avatar-img').removeAttribute('src');
    $('dp-avatar-img').style.display = 'none';
    $('dp-initial').style.display = 'block';
  }
  // Same frame rule as the chatroom, so a user's tier reads the same in both places.
  applyLeagueRing($('dp-avatar-frame'), user.league);
  // Purchased look: the halo rides outside the league ring, the cover backs the whole hero.
  applyHalo($('dp-avatar-frame'), user.halo);
  paintGiftRim($('dp-avatar-frame'), user.giftBadge);
  applyCover($('dp-cover'), user.cover, user.coverUrl, (user.giftBadge && user.giftBadge.bg) || null); // item 36
  const vip = $('dp-vip');
  if (vip) vip.style.display = user.isPremium ? '' : 'none';
  // Gifts on this profile — loaded separately so the dialog paints immediately.
  loadProfileGifts(user.username);
  /* A banned account is stamped over its own avatar so the state is unmissable, and the
     league frame is overridden to red so the row reads as banned even at a glance. */
  const bannedBox = $('dp-banned');
  const frame = $('dp-avatar-frame');
  if (frame) frame.dataset.storyUser = user.username;
  window.BBFriendStories?.paintProfiles(frame?.parentElement || document);
  window.BBFriendStories?.primeProfiles();
  if (bannedBox) {
    if (user.isBanned) {
      const untilTxt = user.banUntil && user.banUntil > Date.now()
        ? 'تا ' + new Date(user.banUntil).toLocaleDateString('fa-IR')
        : 'دائمی';
      bannedBox.innerHTML = '<span class="banned-ribbon">کاربر مسدود</span>' +
        '<span class="banned-until">' + escapeHtml(untilTxt) + '</span>';
      bannedBox.style.display = 'flex';
      if (frame) frame.classList.add('is-banned');
    } else {
      bannedBox.style.display = 'none';
      if (frame) frame.classList.remove('is-banned');
    }
  }

  // staff_code is stored in Persian for set users (Theolder=محمد, Moros=رکسانا, Nategh=ناطق)
  const displayCode = user.staffCode || '';
  let tags = '';
  if (user.league) tags += `<span class="profile-tag league">${leagueLabel(user.league)} 🏆</span>`;
  if (user.isVerified) tags += `<span class="profile-tag verified">رسمی ${badgeSvg('verified')}</span>`;
  // Item 28: a premium account says how much of it is left, not just that it has it.
  if (user.isPremium) {
    const left = premiumDaysLeft(user.premiumExpires);
    tags += `<span class="profile-tag premium">پرمیوم ⭐${left ? ' · ' + left.toLocaleString('fa-IR') + ' روز' : ''}</span>`;
  }
  if (user.role === 'creator') tags += `<span class="profile-tag admin">توسعه دهنده بلک بورد ${displayCode ? '• ' + displayCode : ''} 👑</span>`;
  else if (user.role === 'moderator') tags += `<span class="profile-tag admin">ناظر ${displayCode} 🛡</span>`;
  else if (user.role === 'senior') tags += `<span class="profile-tag admin senior">پشتیبان ارشد ${displayCode} 🎖</span>`;
  else if (user.role === 'support') tags += `<span class="profile-tag admin">پشتیبان ${displayCode} 🎧</span>`;
  /* دستهٔ بیست‌ودوم: تگِ هویتِ سفارشی کنار بقیهٔ تگ‌ها در پروفایلِ طرف مقابل هم. */
  tags += customTagHtml(user);
  $('dp-tags').innerHTML = tags;
  $('dp-role').innerHTML = user.role !== 'user'
    ? `${roleLabel(user.role)} ${displayCode ? '• کد ' + displayCode : ''}`
    : `${leagueNameFromLevel(user.level)} • سطح ${user.level || 1}`;
  $('dp-status').innerHTML = user.online ? `<span style="color:#10b981;">●</span> آنلاین` : 'آفلاین';
  // Meta line: gender, age, province, last seen
  const metaParts = [];
  if (user.gender === 1) metaParts.push('👦 پسر'); else if (user.gender === 2) metaParts.push('👧 دختر');
  if (user.age != null) metaParts.push(`🎂 ${user.age} سال`);
  if (user.province) metaParts.push(`📍 ${provinceLabel(user.province)}`);
  if (!user.online) {
    if (user.lastSeenHidden && user.lastSeen == null) metaParts.push('👁 آخرین بازدید مخفی');
    else if (user.lastSeen) metaParts.push(`🕒 ${formatLastSeen(user.lastSeen)}`);
  }
  const metaEl = $('dp-meta');
  if (metaEl) metaEl.innerHTML = metaParts.map(p => `<span class="pm-chip">${p}</span>`).join('');
  // Staff warning box (green/red)
  const warnEl = $('dp-warning');
  if (warnEl) {
    if (user.warning && user.warning.text) {
      const col = user.warning.color === 'green' ? 'green' : 'red';
      warnEl.className = 'dp-warning-box ' + col;
      warnEl.style.display = 'block';
      warnEl.innerHTML = `<div class="dpw-text">${escapeHtml(user.warning.text)}</div>
        <div class="dpw-by">${col === 'red' ? '🔴' : '🟢'} ${user.warning.byCode ? 'کد ناظر: ' + escapeHtml(user.warning.byCode) : escapeHtml(user.warning.byUsername || '')}</div>`;
    } else {
      warnEl.style.display = 'none';
      warnEl.innerHTML = '';
    }
  }
  // Stat row
  $('dp-level-num').innerText = (user.level || 1).toLocaleString('fa-IR');
  const leagueImg = leagueIconUrl(user.level || 1);
  const leagueName = leagueNameFromLevel(user.level || 1);
  $('dp-league-icon').innerHTML = `<img src="${leagueImg}" alt="${leagueName}" onerror="this.outerHTML='<div class=&quot;league-icon-fallback&quot;>🏆</div>'">`;
  $('dp-league-name').innerText = leagueName;
  $('dp-rate').innerText = (user.winRate || (user.plays ? Math.round(user.wins / user.plays * 100) : 0)) + '٪';
  const friendsCountEl = $('dp-friends-count');
  if (friendsCountEl) friendsCountEl.innerText = Number(user.friendsCount || 0).toLocaleString('fa-IR');
  const coinsEl = $('dp-coins');
  const gemsEl = $('dp-gems');
  if (coinsEl) coinsEl.innerText = Number(user.coins || 0).toLocaleString('fa-IR');
  if (gemsEl) gemsEl.innerText = Number(user.gems || 0).toLocaleString('fa-IR');
  /* آیتم ۲ (دستهٔ هجدهم): «کادر های بلک کوین و بلک جم رو به طور کل از پروفایل حذف کن».
     markupِ این دو کارت در public/index.htmlِ تولید است (نه لزوماً نسخهٔ محلی)، پس حذفِ امن و
     سراسری را همینجا با display:none و null-guard انجام می‌دهیم تا هم محلی هم تولید پوشش داده
     شوند و markup اختراع نکنیم. .pf-crown-row وسط‌چین است، پس آواتار بی این دو کنارش وسط
     می‌ماند. میان‌بُرِ کلیکِ فروشگاه هم دیگر لازم نیست چون کارتی برای کلیک نمانده. */
  const wCoin = $('dp-wallet-coin'), wGem = $('dp-wallet-gem');
  [wCoin, wGem].forEach(w => { if (w) w.style.display = 'none'; });
  $('dp-bio').innerText = user.bio || 'بدون بیوگرافی';
  // Render BlackPost wall using renderWall (includes delete button)
  renderWall(posts, isMe);
  const isFriend = friendEntry(user.username);
  const pendingSentId = sentRequests[user.username];
  const fStatus = friendStatusCache[user.username];
  const uEsc = escapeHtml(user.username);
  /* Own profile gets the edit / overflow pair from the reference design in the top bar; the
     row of coloured buttons below is for what you do *to* someone else. */
  const topEl = $('dp-top-actions');
  if (topEl) {
    topEl.innerHTML = isMe
      ? `<button class="pf-top-btn wide" onclick="closeProfileDialog(); goto('settings'); openSettingsDialog();">${svgIcon('edit', 15)} ویرایش پروفایل</button>
         <button class="pf-top-btn" onclick="openProfileMore()" aria-label="بیشتر">⋯</button>`
      : `<button class="pf-top-btn" onclick="openProfileMore()" aria-label="بیشتر">⋯</button>`;
  }
  let actions = '';
  if (isMe) {
    actions = `
      <button class="dialog-btn green" onclick="location.href='/giftpay'">${svgIcon('gift', 16)} فروشگاه گیفت</button>
      <button class="dialog-btn glass" onclick="location.href='/giftbot'">${svgIcon('shop', 16)} ربات خرید گیفت</button>`;
  } else if (isFriend) {
    actions = `
      <button class="dialog-btn green" onclick="closeProfileDialog(); enterPM('${uEsc}');">${svgIcon('chat', 16)} پیام</button>
      <button class="dialog-btn red" onclick="unfriend('${uEsc}')">${svgIcon('x', 16)} لغو دوستی</button>`;
  } else if (pendingSentId || fStatus && fStatus.status === 'sent') {
    const rid = pendingSentId || fStatus.requestId;
    actions = `
      <div class="dialog-btn glass" style="opacity:0.85; cursor:default;">${svgIcon('clock', 16)} در انتظار قبول</div>
      <button class="dialog-btn red" onclick="cancelFriendRequest('${rid}','${uEsc}')">${svgIcon('x', 16)} لغو درخواست</button>`;
  } else if (fStatus && fStatus.status === 'received') {
    actions = `
      <button class="dialog-btn green" onclick="acceptFriendFromProfile('${fStatus.requestId}')">${svgIcon('check', 16)} قبول</button>
      <button class="dialog-btn red" onclick="rejectFriendFromProfile('${fStatus.requestId}')">${svgIcon('x', 16)} رد</button>`;
  } else {
    actions = `
      <button class="dialog-btn green" onclick="openFriendReqDialog('${uEsc}')">${svgIcon('plus', 16)} افزودن</button>
      <button class="dialog-btn glass" onclick="closeProfileDialog(); enterPM('${uEsc}');">${svgIcon('chat', 16)} پیام</button>`;
  }
  $('dp-actions').innerHTML = actions;
  /* Item 38: the moderator toolbar no longer lives on a user's profile — those controls are
     in the management panel, where the audit trail and the rank checks already are. */
  const ctaEl = $('dp-cta');
  if (ctaEl) {
    ctaEl.innerHTML = isMe
      ? `<button class="dialog-btn purple" onclick="openGiftSend('')">${svgIcon('gift', 17)} ارسال هدیه به یک دوست</button>`
      : `<button class="dialog-btn purple" onclick="openGiftSend('${uEsc}')">${svgIcon('gift', 17)} ارسال هدیه به ${uEsc}</button>`;
  }
  switchProfileTab('gifts');
  $('profile-dialog').classList.add('active');
  /* Item 23: a birthday is the one thing about a profile that changes with the
     calendar rather than with the account, so it is checked on every open - for
     whoever opens it, the owner included. The anchor is read after the dialog has
     been activated, because a hidden sheet has no rectangle to rain out of. */
  startBirthdayConfetti(user);
  /* آیتم ۵ (دستهٔ پانزدهم): مدالِ گیفتِ زوم‌شونده + متنِ «تولدت مبارک» کنارِ کانفتیِ موجود. */
  startBirthdayGift(user);
}
/* Whole days of premium still to run, or 0 when the account has none. */
function premiumDaysLeft(expires) {
  const ms = Number(expires || 0) - Date.now();
  return ms > 0 ? Math.max(1, Math.ceil(ms / 86400000)) : 0;
}
window.premiumDaysLeft = premiumDaysLeft;
/* Overflow menu: report / block, and the things that would otherwise crowd the action row. */
window.openProfileMore = () => {
  const u = window._dpUser;
  if (!u) return;
  const isMe = u.username === currentUser.username;
  const rows = [];
  if (isMe) {
    rows.push(['ویرایش پروفایل', 'edit', () => { closeProfileDialog(); goto('settings'); openSettingsDialog(); }]);
    rows.push(['تنظیمات', 'settings', () => { closeProfileDialog(); goto('settings'); }]);
    rows.push(['کپی نام کاربری', 'check', () => copyTextToClipboard('@' + u.username)]);
  } else {
    rows.push(['گزارش کاربر', 'flag', () => openReportDialog('user', u.username, u.username, '')]);
    rows.push([u.blockedByMe ? 'رفع بلاک' : 'بلاک کردن', u.blockedByMe ? 'check' : 'ban',
      () => u.blockedByMe ? unblockUser(u.username) : blockUser(u.username)]);
    rows.push(['کپی نام کاربری', 'check', () => copyTextToClipboard('@' + u.username)]);
  }
  showActionSheet(rows);
};

/* A Telegram-style row menu. Built on demand and removed on close, so nothing sits in the
   DOM between uses; `on-top` puts it above whichever dialog opened it. */
function showActionSheet(rows, title) {
  const old = document.getElementById('as-overlay');
  if (old) old.remove();
  const ov = document.createElement('div');
  ov.id = 'as-overlay';
  ov.className = 'dialog-overlay on-top active';
  ov.innerHTML = `<div class="dialog-sheet as-sheet">
      ${title ? `<div class="as-title">${escapeHtml(title)}</div>` : ''}
      <div class="as-rows"></div>
      <button type="button" class="as-row cancel" id="as-cancel">انصراف</button>
    </div>`;
  const close = () => ov.remove();
  const box = ov.querySelector('.as-rows');
  rows.forEach(r => {
    const [label, icon, fn, danger] = r;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'as-row' + (danger ? ' danger' : '');
    b.innerHTML = (icon ? svgIcon(icon, 17) : '') + '<span>' + escapeHtml(label) + '</span>';
    b.onclick = () => { close(); try { fn(); } catch (_e) {} };
    box.appendChild(b);
  });
  ov.querySelector('#as-cancel').onclick = close;
  ov.onclick = e => { if (e.target === ov) close(); };
  document.body.appendChild(ov);
}
window.showActionSheet = showActionSheet;
/* ---------------------------------------------------------------------------
   Item 13: long-press a conversation row -> pin / delete / block / clear.

   Two routes reach the same sheet, because an old Android WebView is not
   reliable about either one on its own: `contextmenu`, which most builds
   already fire on a long press, and a 450ms touch timer for the ones that do
   not. Whichever fires first wins; a flag then swallows the follow-up tap in
   the capture phase, so opening the sheet never also opens the conversation.
--------------------------------------------------------------------------- */
let _lpTimer = null, _lpFired = false, _lpStart = null;

function _lpSwallowNextClick() {
  _lpFired = true;
  /* The click may never arrive (contextmenu with no tap after it), so the flag
     clears itself instead of eating the next real tap half a minute later. */
  setTimeout(() => { _lpFired = false; }, 800);
}

function openChatActions(username) {
  const f = friends.find(x => x.username === username) || { username: username };
  const blocked = !!f.blockedByMe;
  const rows = [
    [f.pinned ? 'برداشتن سنجاق' : 'سنجاق کردن', 'pin', () => toggleChatPin(username, !f.pinned)],
    ['حذف گفتگو', 'trash', () => deleteChatConversation(username), true],
    [blocked ? 'رفع بلاک' : 'بلاک کردن', blocked ? 'check' : 'ban',
      () => blocked ? unblockUser(username) : blockUser(username), !blocked],
    ['پاک کردن تاریخچه', 'x', () => clearChatHistoryFromList(username), true]
  ];
  showActionSheet(rows, username);
}
window.openChatActions = openChatActions;

function initChatRowLongPress(div) {
  if (!div || div._lpBound) return;
  div._lpBound = true;
  const rowOf = t => {
    let n = t;
    while (n && n !== div) {
      if (n.classList && n.classList.contains('chat-list-row') && n.dataset && n.dataset.user) return n;
      n = n.parentNode;
    }
    return null;
  };
  const cancel = () => { if (_lpTimer) { clearTimeout(_lpTimer); _lpTimer = null; } };
  div.addEventListener('touchstart', e => {
    cancel();
    const row = rowOf(e.target);
    if (!row) return;
    const t0 = (e.touches && e.touches[0]) || {};
    _lpStart = { x: t0.clientX || 0, y: t0.clientY || 0 };
    _lpTimer = setTimeout(() => {
      _lpTimer = null;
      if (navigator.vibrate) { try { navigator.vibrate(18); } catch (_) {} }
      _lpSwallowNextClick();
      openChatActions(row.dataset.user);
    }, 450);
  }, { passive: true });
  /* A drag through the list must not open the sheet on the row the finger
     happens to end up over. */
  div.addEventListener('touchmove', e => {
    if (!_lpTimer || !_lpStart) return;
    const t = (e.touches && e.touches[0]) || {};
    if (Math.abs((t.clientX || 0) - _lpStart.x) > 10 || Math.abs((t.clientY || 0) - _lpStart.y) > 10) cancel();
  }, { passive: true });
  div.addEventListener('touchend', cancel);
  div.addEventListener('touchcancel', cancel);
  div.addEventListener('contextmenu', e => {
    const row = rowOf(e.target);
    if (!row) return;
    e.preventDefault();
    cancel();
    if (navigator.vibrate) { try { navigator.vibrate(18); } catch (_) {} }
    _lpSwallowNextClick();
    openChatActions(row.dataset.user);
  });
  /* Capture phase, so this runs before the row's own onclick attribute. */
  div.addEventListener('click', e => {
    if (!_lpFired) return;
    e.preventDefault();
    e.stopPropagation();
    _lpFired = false;
  }, true);
}

/* آیتم ۵ (دستهٔ سیزدهم): «اگر توی پروفایل روی گیفتی نگه داشتی هم بشه سنجاق کرد».
   نگه‌داشتن روی گیفتِ دورِ آواتار → اکشن‌شیتِ سنجاق/برداشتنِ سنجاق. همان دو مسیرِ
   initChatRowLongPress (تایمرِ ۴۵۰ms لمس + contextmenu) بازاستفاده شد، چون WebViewِ
   قدیمی روی هیچ‌کدام به‌تنهایی قابل‌اتکا نیست. delegation روی خودِ ظرفِ اوربیت است تا
   بازنویسیِ innerHTML در هر بار لود، بایند را از بین نبرد؛ پرچمِ مشترکِ _lpFired کلیکِ
   باز‌کردنِ گیفت را می‌بلعد. فقط برای مالک بایند می‌شود (سرور هم مالکیت را می‌سنجد). */
function _orbitBtnOf(div, t) {
  let n = t;
  while (n && n !== div) {
    if (n.classList && (n.classList.contains('pfo') || n.classList.contains('dp-gift')) && n.dataset && n.dataset.gidx != null) return n;
    n = n.parentNode;
  }
  return null;
}
/* آیتم ۴ (دستهٔ چهاردهم): «وقتی روی گیفتِ خودت در پروفایل نگه می‌داری، باتوم‌شیت بیاید:
   سنجاق/اعمال/کپیِ لینک/فروش/مخفی». نگه‌داشتن پیش‌تر فقط «سنجاق» می‌داد؛ حالا همان اکشن‌شیت
   پنج ردیف دارد. چون این مسیر فقط برای مالک بایند می‌شود (قفسهٔ «my» همیشه مالک، و اوربیتِ
   پروفایل تنها با isMine)، همان توابعِ نمای گیفت بازاستفاده می‌شوند: آن‌ها گیفت را از _gvGift
   می‌خوانند، پس پیش از هر کدام _gvGift=g ست می‌شود. کپیِ لینک به‌جای خواندن از #gv-link-input
   (که در این شیت وجود ندارد) مستقیم از g.code لینک می‌سازد. اعمال/فروش فقط برای گیفتِ
   فروخته‌نشده، و اعمال افزون بر آن نیازمندِ پرمیوم است (سرور هم دوباره می‌سنجد). */
function openGiftPinActions(idx, src) {
  const list = src === 'my' ? _myGifts : _profileGifts;
  const g = list && list[idx];
  if (!g || !g.id) return;
  _giftActionSheet(g, idx, src);
}
/* همان اکشن‌شیتِ «قابلیت‌های نگه‌داشتن» روی خودِ آبجکتِ گیفت — برای بازکردنِ همان منو از
   دکمهٔ ⋮ در openGiftView (که idx ندارد ولی همان g را دارد). pin با idx/src نیاز دارد؛
   بقیهٔ کنش‌ها فقط _gvGift=g می‌خواهند. */
function _giftActionSheet(g, idx, src) {
  const rows = [];
  /* دستهٔ سی‌اُم: اگر گیفتِ ربات است (ویترین)، منوی مالکانه نمی‌آید — فقط «خرید با سکه».
     ربات را با g.giftbot می‌شناسیم که از giftRow می‌آید (ownerIsBot). */
  if (g.giftbot) {
    rows.push(['خرید · ' + faNum(g.price || 0) + ' سکه', 'coin', () => { _gvGift = g; buyBotGift(); }]);
    if (g.code) rows.push(['کپی لینک هدیه', 'check', () => copyTextToClipboard(location.origin + '/gift/' + g.code)]);
    showActionSheet(rows, g.title || 'هدیه');
    return;
  }
  /* سنجاق به index/srcِ اوربیت بستگی دارد پس فقط از مسیرِ نگه‌داشتن (long-press) می‌آید و
     از دکمهٔ ⋮ در نمایِ گیفت نیست (آن دیالوگِ خودِ گیفت است نه قفسه). */
  if (idx !== undefined && src !== undefined) {
    rows.push([g.pinned ? 'برداشتن سنجاق' : 'سنجاق کردن', 'pin', () => toggleGiftPin(idx, src)]);
  }
  if (currentUser && currentUser.isPremium && !g.sold) {
    /* حالتِ اعمال‌شده را مثلِ openGiftView از دادهٔ سرور (currentUser.giftBadge) می‌سنجیم،
       با تطبیقِ giftId یا png (برای پوششِ نگاشتِ اورجینال→مدل). */
    const _cgb = currentUser.giftBadge;
    const equipped = !!(_cgb && ((g.giftId && _cgb.key === g.giftId) || (g.png && _cgb.png === g.png)));
    rows.push(equipped
      ? ['برداشتن از پروفایل', 'gift', () => { _gvGift = g; unequipGift(); }]
      : ['اعمال روی پروفایل', 'gift', () => { _gvGift = g; equipGift(); }]);
  }
  if (g.code) rows.push(['کپی لینک هدیه', 'check', () => copyTextToClipboard(location.origin + '/gift/' + g.code)]);
  if (!g.sold) rows.push([g.upgraded === true ? ('فروش · ' + faNum(g.resale || 0)) : 'فروش (ابتدا ارتقا دهید)', 'coin', () => { _gvGift = g; sellGift(); }]);
  /* دستهٔ جدید: انتقالِ هدیه به کاربر دیگر — فقط برای گیفتِ فروخته‌نشدهٔ مالک. هزینهٔ
     ۱۵ سکه را سرور در تراکنش کسر می‌کند؛ اینجا فقط آی‌دیِ گیرنده را از کاربر می‌گیریم. */
  if (!g.sold) rows.push([g.upgraded === true ? 'انتقال به کاربر (۱۵ سکه)' : 'انتقال (ابتدا ارتقا دهید)', 'send', () => openGiftTransfer(g)]);
  /* دستهٔ جدید: «ارتقا — مدلش برای همیشه عوض شود». باتوم‌شیتِ دومِ انتخابِ ارتقا که از منوی
     سه‌نقطه هم در دسترس است؛ فقط برای گیفتِ فروخته‌نشدهٔ مالک. */
  if (!g.sold) rows.push(['ارتقا ⭐', 'star', () => openGiftUpgrade(g)]);
  rows.push(g.hidden
    ? ['نمایش در پروفایل', 'check', () => { _gvGift = g; toggleGiftHidden(); }]
    : ['پنهان کردن', 'x', () => { _gvGift = g; toggleGiftHidden(); }]);
  showActionSheet(rows, g.title || 'هدیه');
}
function initGiftOrbitLongPress(orbit, src) {
  if (!orbit || orbit._lpBound) return;
  orbit._lpBound = true;
  const cancel = () => { if (_lpTimer) { clearTimeout(_lpTimer); _lpTimer = null; } };
  const fire = btn => {
    if (navigator.vibrate) { try { navigator.vibrate(18); } catch (_) {} }
    _lpSwallowNextClick();
    openGiftPinActions(+btn.dataset.gidx, src);
  };
  orbit.addEventListener('touchstart', e => {
    cancel();
    const btn = _orbitBtnOf(orbit, e.target);
    if (!btn) return;
    const t0 = (e.touches && e.touches[0]) || {};
    _lpStart = { x: t0.clientX || 0, y: t0.clientY || 0 };
    _lpTimer = setTimeout(() => { _lpTimer = null; fire(btn); }, 450);
  }, { passive: true });
  orbit.addEventListener('touchmove', e => {
    if (!_lpTimer || !_lpStart) return;
    const t = (e.touches && e.touches[0]) || {};
    if (Math.abs((t.clientX || 0) - _lpStart.x) > 10 || Math.abs((t.clientY || 0) - _lpStart.y) > 10) cancel();
  }, { passive: true });
  orbit.addEventListener('touchend', cancel);
  orbit.addEventListener('touchcancel', cancel);
  orbit.addEventListener('contextmenu', e => {
    const btn = _orbitBtnOf(orbit, e.target);
    if (!btn) return;
    e.preventDefault();
    cancel();
    fire(btn);
  });
  /* Capture phase، پیش از onclickِ خودِ دکمه (openMyGift/openProfileGift). */
  orbit.addEventListener('click', e => {
    if (!_lpFired) return;
    e.preventDefault();
    e.stopPropagation();
    _lpFired = false;
  }, true);
}

/* دستهٔ جدید: انتقالِ هدیه به کاربر دیگر با کسرِ ۱۵ سکه. کاربر خواست: «نگه‌داشتن روی
   گیفت → گزینهٔ انتقال به کاربر → آی‌دی کاربر → ۱۵ سکه». آی‌دی را با modPrompt می‌گیریم
   (قاعدهٔ پروژه: هرگز window.prompt)، POST می‌کنیم، و قفسه را دوباره لود می‌کنیم. */
async function openGiftTransfer(g) {
  if (!g || !g.id || g.sold) return;
  if (g.upgraded !== true) { toast('برای انتقال، ابتدا گیفت را ارتقا دهید', 'error'); return; }
  const res = await modPrompt({
    title: 'انتقال هدیه',
    note: 'کسرِ ' + faNum(15) + ' سکه — به کدام کاربر می‌فرستید؟',
    fields: [
      { key: 'username', label: 'نام کاربریِ گیرنده', type: 'text', ph: 'username یا @username' },
      { key: 'msg', label: 'پیام (اختیاری)', type: 'textarea', max: 140, ph: 'براش چی بنویسی…' }
    ],
    confirmText: 'انتقال',
    confirmClass: 'blue'
  });
  if (!res) return;
  const uname = String(res.username || '').trim().replace(/^@/, '');
  if (!uname) { toast('نام کاربری گیرنده لازم است', 'error'); return; }
  const ok = await customConfirm({
    title: 'انتقال هدیه',
    message: escapeHtml(g.title || 'هدیه') + ' به @' + escapeHtml(uname) + ' منتقل شود؟\n' + faNum(15) + ' سکه از حساب شما کم می‌شود.',
    confirmText: 'انتقال', icon: 'gift', confirmClass: 'red'
  });
  if (!ok) return;
  try {
    const r = await fetch('/api/gifts/' + encodeURIComponent(g.id) + '/transfer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ username: uname, message: String(res.msg || '').slice(0, 140) })
    });
    const d = await r.json();
    if (!d || !d.success) return toast((d && d.error) || 'انتقال ناموفق بود', 'error');
    if (currentUser && typeof d.coins === 'number') { currentUser.coins = d.coins; updateUserUI(); }
    toast('✅ هدیه به @' + escapeHtml(uname) + ' منتقل شد', 'success');
    loadMyGifts().catch(() => {});
    if (_viewingProfileOf) loadProfileGifts(_viewingProfileOf).catch(() => {});
  } catch (_e) { toast('خطای شبکه', 'error'); }
}
window.openGiftTransfer = openGiftTransfer;

/* دستهٔ جدید: ارتقای دائمیِ مدلِ گیفت (باتوم‌شیتِ انتخاب مثلِ تصویرِ مرجعِ تلگرام). وقتی کاربر
   روی گیفتِ خودش نگه می‌دارد یا سه‌نقطهٔ گیفتِ خودش را می‌زند، «ارتقا» یک باتوم‌شیتِ تازه
   باز می‌کند که دو کارت دارد — ارتقا شانسی (۴۹۹، وزن‌دار تصادفی) و انتخاب مدلِ مورد نظر
   (۹۹۹، لیستی). سرور مدلِ نسخه را برای همیشه عوض می‌کند؛ اینجا فقط UI و تأیید است. */
async function openGiftUpgrade(g) {
  if (!g || !g.id || g.sold) return;
  const coins = currentUser ? Number(currentUser.coins) || 0 : 0;
  /* آیتم ۵ (دستهٔ بیست‌ویکم): «وقتی هم روی دکمه ارتقا میزنی باتوم شیت گیفت پنهان بشه».
     اگر شیتِ جزئیاتِ گیفت باز است، پیش از باز شدنِ شیتِ ارتقا بسته می‌شود تا دو شیت روی
     هم انباشته نشوند و فقط شیتِ ارتقا دیده شود. */
  try { const _gd = $('gift-view-dialog'); if (_gd && _gd.classList.contains('active')) closeGiftView(); } catch (_e0) {}
  const mode = await _giftUpgradeSheet(g);
  if (!mode) return;
  if (mode === 'random') {
    const ok = await customConfirm({
      title: 'ارتقا شانسی',
      message: 'مدلِ «' + escapeHtml(g.title || 'هدیه') + '» به‌صورتِ تصادفیِ وزن‌دار عوض شود؟\n' + faNum(499) + ' سکه از حساب شما کم می‌شود.',
      confirmText: 'ارتقا', icon: 'gift', confirmClass: 'green'
    });
    if (!ok) return;
    return _doGiftUpgrade(g, { mode: 'random' });
  }
  // pick: ابتدا مدل‌های همان گیفت را بگیر، بعد کاربر یکی را انتخاب کند.
  const folder = g.giftName || g.gift || g.title || '';
  let list = [];
  try {
    const r = await fetch('/nft/models/' + encodeURIComponent(folder), { headers: authToken ? { Authorization: 'Bearer ' + authToken } : {} });
    const d = await r.json();
    if (d && d.success) list = d.models || [];
  } catch (_e) {}
  if (!list.length) { toast('مدلی برای این هدیه موجود نیست', 'error'); return; }
  const pick = await modPrompt({
    title: 'انتخاب مدل',
    note: 'مدلِ دلخواهٔ «' + escapeHtml(g.title || 'هدیه') + '» را انتخاب کن',
    fields: [{ key: 'model', label: 'مدل', type: 'select', options: list.map(m => [String(m.name), String(m.name) + (m.rar ? ' (' + faNum(m.rar) + '٪)' : '')]) }],
    confirmText: 'انتخاب', confirmClass: 'blue'
  });
  if (!pick || !pick.model) return;
  const ok2 = await customConfirm({
    title: 'انتخاب مدل',
    message: 'مدلِ «' + escapeHtml(g.title || 'هدیه') + '» به «' + escapeHtml(pick.model) + '» تغییر کند؟\n' + faNum(999) + ' سکه از حساب شما کم می‌شود.',
    confirmText: 'انتقال', icon: 'gift', confirmClass: 'green'
  });
  if (!ok2) return;
  return _doGiftUpgrade(g, { mode: 'pick', model: pick.model });
}
function _giftUpgradeSheet(g) {
  return new Promise(resolve => {
    const prev = document.getElementById('gupgrade-sheet');
    if (prev) prev.remove();
    const div = document.createElement('div');
    div.id = 'gupgrade-sheet';
    div.className = 'dialog-overlay center active';
    div.innerHTML =
      '<div class="dialog-sheet gupgrade-sheet">' +
        '<div class="gupgrade-title">ارتقای «' + escapeHtml(g.title || 'هدیه') + '»</div>' +
        '<div class="gupgrade-sub">مدلِ این هدیه برای همیشه عوض می‌شود — دائمِ آن نسخه</div>' +
        '<div class="gupgrade-cards">' +
          '<button type="button" class="gupgrade-card gr" id="gu-random">' +
            '<div class="gupgrade-ic">🎲</div>' +
            '<div class="gupgrade-t">ارتقا شانسی</div>' +
            '<div class="gupgrade-d">یک مدل تصادفیِ وزن‌دار از همین گیفت می‌گیری</div>' +
            '<div class="gupgrade-p">' + faNum(499) + ' <img src="/cdn/coin.png" class="coin-ic-sm" onerror="this.outerHTML=\'🪙\'"></div>' +
          '</button>' +
          '<button type="button" class="gupgrade-card gp" id="gu-pick">' +
            '<div class="gupgrade-ic">🎯</div>' +
            '<div class="gupgrade-t">انتخاب مدلِ مورد نظر</div>' +
            '<div class="gupgrade-d">مدلی را خودت از فهرستِ مدل‌های این گیفت انتخاب می‌کنی</div>' +
            '<div class="gupgrade-p">' + faNum(999) + ' <img src="/cdn/coin.png" class="coin-ic-sm" onerror="this.outerHTML=\'🪙\'"></div>' +
          '</button>' +
        '</div>' +
        '<button type="button" class="gupgrade-close" id="gu-close">انصراف</button>' +
      '</div>';
    document.body.appendChild(div);
    const done = v => { div.remove(); resolve(v); };
    div.querySelector('#gu-random').onclick = () => done('random');
    div.querySelector('#gu-pick').onclick = () => done('pick');
    div.querySelector('#gu-close').onclick = () => done(null);
    div.onclick = e => { if (e.target === div) done(null); };
  });
}
async function _doGiftUpgrade(g, body) {
  try {
    const r = await fetch('/api/gifts/' + encodeURIComponent(g.id) + '/upgrade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify(body)
    });
    const d = await r.json();
    if (!d || !d.success) return toast((d && d.error) || 'ارتقا ناموفق بود', 'error');
    if (currentUser && typeof d.coins === 'number') { currentUser.coins = d.coins; updateUserUI(); }
    // بازنویسیِ مدل در نمایِ باز تا بلافاصله دیده شود
    const _wasUpgraded = g.upgraded === true;
    g.model = d.model; g.upgraded = true;
    if (g.collect && g.collect.mdl) g.collect.mdl.name = d.model;
    toast('✅ مدلِ گیفت به «' + escapeHtml(d.model) + '» ارتقا یافت' + (_wasUpgraded ? '' : ' — اکنون قابل فروش و انتقال است'), 'success');
    if (_gvGift === g) closeGiftView();
    loadMyGifts().catch(() => {});
    if (_viewingProfileOf) loadProfileGifts(_viewingProfileOf).catch(() => {});
  } catch (_e) { toast('خطای شبکه', 'error'); }
}
window.openGiftUpgrade = openGiftUpgrade;

/* The cap is the server's, but the number it hands back is what gets named
   here - premium accounts are told 20, everyone else 3, and neither figure is
   something the client decided on its own. */
async function toggleChatPin(username, pin) {
  try {
    const r = await fetch('/api/pm-pin/' + encodeURIComponent(username), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ pin: !!pin })
    });
    const d = await r.json();
    if (typeof d.limit === 'number' && d.limit > 0) _pinLimit = d.limit;
    if (!d.success) {
      const n = (Number(_pinLimit) || 3).toLocaleString('fa-IR');
      toast(d.error === 'limit'
        ? 'حداکثر ' + n + ' گفتگو را می‌توانید سنجاق کنید'
        : 'سنجاق انجام نشد', 'error');
      return;
    }
    const f = friends.find(x => x.username === username);
    if (f) { f.pinned = !!d.pinned; f.pinnedAt = Number(d.pinnedAt) || 0; }
    toast(d.pinned ? 'گفتگو سنجاق شد' : 'سنجاق برداشته شد', 'success');
    updatePrivateChatsList();
  } catch (_) { toast('خطا در ارتباط با سرور', 'error'); }
}

/* Deleting is not clearing: the messages stay on the server (the partner keeps
   their copy, staff can still read a report) and the row only leaves this
   viewer's list until something newer than the cutoff arrives. */
async function deleteChatConversation(username) {
  const ok = await customConfirm({
    title: 'حذف گفتگو',
    message: 'گفتگو با «' + username + '» از فهرست شما برداشته شود؟ پیام‌ها برای طرف مقابل پاک نمی‌شوند و با رسیدن پیامِ جدید دوباره دیده می‌شود.',
    icon: 'trash',
    iconClass: 'red',
    confirmText: 'حذف',
    confirmClass: 'red'
  });
  if (!ok) return;
  try {
    const r = await fetch('/api/pm-conversation/' + encodeURIComponent(username), {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ' + authToken }
    });
    const d = await r.json();
    if (!d.success) { toast('حذف انجام نشد', 'error'); return; }
    _hiddenChats[username] = Number(d.hiddenUntil) || Date.now();
    const f = friends.find(x => x.username === username);
    /* The server drops the pin too, so a deleted conversation frees its slot. */
    if (f) { f.pinned = false; f.pinnedAt = 0; f.unread = 0; }
    if (typeof pmMessages !== 'undefined' && pmMessages[username]) pmMessages[username] = [];
    if (chatState.inChatroom && chatState.type === 'pm' && chatState.partner === username) renderMessages([], true);
    updatePrivateChatsList();
    updateChatNavBadge();
    toast('گفتگو حذف شد', 'success');
  } catch (_) { toast('خطا در ارتباط با سرور', 'error'); }
}

/* The same clear-history the in-chat menu performs, reachable from the list. */
async function clearChatHistoryFromList(username) {
  const ok = await customConfirm({
    title: 'پاک کردن تاریخچه',
    message: 'همه پیام‌های گفتگو با «' + username + '» پاک شود؟ این عمل قابل بازگشت نیست.',
    icon: 'x',
    iconClass: 'red',
    confirmText: 'پاک کردن',
    confirmClass: 'red'
  });
  if (!ok) return;
  try {
    await fetch('/api/pm-history/' + encodeURIComponent(username) + '/clear', {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ' + authToken }
    });
  } catch (_) {}
  if (typeof pmMessages !== 'undefined' && pmMessages[username]) pmMessages[username] = [];
  const f = friends.find(x => x.username === username);
  if (f) { f.lastMessage = null; f.unread = 0; }
  if (chatState.inChatroom && chatState.type === 'pm' && chatState.partner === username) renderMessages([], true);
  updatePrivateChatsList();
  updateChatNavBadge();
  toast('تاریخچه پاک شد', 'success');
}
window.toggleChatPin = toggleChatPin;
window.deleteChatConversation = deleteChatConversation;
window.clearChatHistoryFromList = clearChatHistoryFromList;

function renderWall(posts, isMe) {
  const list = $('dp-wall-list');
  if (!list) return;
  const addBtn = $('add-blackpost-btn');
  if (addBtn) addBtn.style.display = isMe ? 'flex' : 'none';
  if (!posts || !posts.length) {
    list.innerHTML = '<div style="text-align:center; padding:30px; color:var(--text-dim); font-size:13px;">📭 هنوز پستی نیست</div>';
    return;
  }
  list.innerHTML = posts.map(p => {
    /* آیتم ۳۸: پیش از این هر پرسنلی دکمه‌ی حذف را روی دیوارِ پروفایلِ هر کس می‌دید - یکی از
       همان دسترسی‌های نازر که قرار بود از پروفایل برداشته شود، و بدتر از آن: مسیری که صدا
       می‌زد نه رده را می‌سنجید و نه دفتری می‌نوشت، پس یک پشتیبانِ ساده می‌توانست پستِ یک
       سازنده را پاک کند. حالا فقط صاحبِ پست؛ حذفِ مدیریتی در برگه‌ی پرونده‌ی پنل مدیریت
       است، که مسیرِ /api/mod/blackpost را می‌زند: سنجشِ رده، اطلاع به کاربر و ثبتِ اقدام. */
    const canDelete = isMe;
    const deleteBtn = canDelete
      ? `<button class="wp-delete-btn" onclick="event.stopPropagation();deleteBlackPost('${p.id}')" title="حذف">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
            <path d="M9 3h6l1 1h4v2H4V4h4zm-2 4h10l-1 13H8zm2 2v9h1V9zm3 0v9h1V9z"/>
          </svg>
        </button>`
      : '';
    return `<div class="wall-post" data-post-id="${p.id}">
      ${deleteBtn}
      <div class="wp-header">
        <div class="wp-icon">📝</div>
        <div class="wp-title-wrap">
          <div class="wp-title">${escapeHtml(p.title || '')}</div>
          <div class="wp-time-badge">🕐 ${timeAgo(p.created_at)}</div>
        </div>
      </div>
      <div class="wp-body">
        <div class="wp-text">${linkifyText(escapeHtml(p.content || ''))}</div>
      </div>
      <div class="wp-footer">
        <button class="wp-like${p.liked ? ' liked' : ''}" data-post-id="${p.id}" onclick="toggleBlackPostLike('${p.id}')">
          <svg class="wp-heart" viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
            <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
          </svg>
          <span class="wp-like-n">${Number(p.likes || 0) > 0 ? Number(p.likes).toLocaleString('fa-IR') : ''}</span>
        </button>
      </div>
    </div>`;
  }).join('');
}
/* آیتم ۱۰: لایک/آنلایکِ بلکپست. وضعیت و شمار از سرور برمیگردد، نه از حدسِ محلی؛ اگر
   درخواست شکست بخورد دکمه سرِ همان جای اولش مینشیند. یک نشانه‌ی مشغول هم دارد تا
   چند ضربه‌ی پشتِ سرِ هم دو بار کلید را وارونه نکند. */
window.toggleBlackPostLike = async postId => {
  const btn = document.querySelector('.wp-like[data-post-id="' + postId + '"]');
  if (!btn || btn.dataset.busy === '1') return;
  btn.dataset.busy = '1';
  const wasLiked = btn.classList.contains('liked');
  btn.classList.toggle('liked', !wasLiked);
  if (!wasLiked) { btn.classList.remove('pop'); void btn.offsetWidth; btn.classList.add('pop'); }
  try {
    const r = await fetch('/api/blackpost/like', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ postId })
    });
    const d = await r.json();
    if (!d.success) throw new Error(d.error || 'like failed');
    btn.classList.toggle('liked', !!d.liked);
    const n = btn.querySelector('.wp-like-n');
    if (n) n.innerText = Number(d.likes) > 0 ? Number(d.likes).toLocaleString('fa-IR') : '';
  } catch (_eLk3) {
    btn.classList.toggle('liked', wasLiked);
  } finally {
    delete btn.dataset.busy;
  }
};
window.deleteBlackPost = async postId => {
  const ok = await customConfirm({
    title: 'حذف بلک‌پست',
    message: 'این بلک‌پست برای همیشه حذف می‌شود؟',
    icon: 'trash',
    iconClass: 'red',
    confirmText: 'حذف',
    confirmClass: 'red'
  });
  if (!ok) return;
  try {
    const r = await fetch('/api/blackpost/delete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify({
        postId
      })
    });
    const d = await r.json();
    if (d.success) {
      var _document$querySelect5;
      (_document$querySelect5 = document.querySelector(`.wall-post[data-post-id="${postId}"]`)) === null || _document$querySelect5 === void 0 || _document$querySelect5.remove();
      toast('پست حذف شد', 'success');
    } else {
      toast(d.error || 'خطا', 'error');
    }
  } catch (_unused32) {
    toast('خطا در ارتباط', 'error');
  }
};
let _profileFriendsRequest = 0;
async function loadProfileFriends(username, loading = true) {
  const grid = $('dp-friends-grid');
  if (!grid || !username) return;
  const request = ++_profileFriendsRequest;
  if (loading) grid.textContent = 'در حال بارگذاری…';
  try {
    const r = await fetch('/api/friends?username=' + encodeURIComponent(username), {
      headers: { Authorization: 'Bearer ' + authToken }
    });
    const d = await r.json();
    if (!r.ok || !d.success) throw new Error('Friends unavailable');
    if (request === _profileFriendsRequest && _viewingProfileOf === username) {
      renderFriendsInProfile(d.list);
      const count = $('dp-friends-count');
      if (count && username === currentUser?.username) count.textContent = friendCount().toLocaleString('fa-IR');
    }
  } catch (_) {
    if (request === _profileFriendsRequest && _viewingProfileOf === username && loading) {
      grid.innerHTML = '<button type="button" class="friend-remove-btn" onclick="loadProfileFriends(_viewingProfileOf)">خطا در بارگذاری؛ دوباره تلاش کن</button>';
    }
  }
}

function renderFriendsInProfile(list) {
  const div = $('dp-friends-grid');
  if (!div) return;
  if (!list || !list.length) {
    div.innerHTML = '<div style="text-align:center; padding:40px; color:var(--text-dim); font-size:13px;">هنوز دوستی ندارد</div>';
    return;
  }
  div.innerHTML = list.map(f => {
    const since = f.friendSince ? friendDuration(f.friendSince) : '';
    const avatarHtml = f.avatar && f.avatar !== '/cdn/default-avatar.png'
      ? `<img src="${escapeAttr(f.avatar)}" alt="" loading="lazy">`
      : `<span>${escapeHtml(getInitial(f.username))}</span>`;
    const onlineDot = f.online ? '<div class="friend-online-dot"></div>' : '';
    const clockSvg = '<svg class="fl-clock" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 1 0 0 20A10 10 0 0 0 12 2zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16zm.5-13H11v6l5.2 3.1.8-1.3-4.5-2.7z"/></svg>';
    const metaText = since
      ? `${clockSvg} از ${since} پیش`
      : `🏅 ${leagueNameFromLevel(f.level || 1)}`;
    return `
      <div class="friend-list-row friend-managed-row" data-friend="${escapeAttr(f.username)}">
        <button type="button" class="friend-open-btn" onclick="showUserProfile(this.parentNode.dataset.friend)">
        <div class="friend-list-avatar friend-list-avatar-lg">
          ${avatarHtml}${onlineDot}
        </div>
        <div class="friend-list-info">
          <div class="friend-list-name">${badgeSvg(f.badge)} ${escapeHtml(f.username)}</div>
          <div class="friend-list-meta">${metaText}</div>
        </div>
        </button>
      </div>`;
  }).join('');
}
const PROFILE_TABS = ['gifts', 'games', 'friends', 'info'];
function switchProfileTab(tab) {
  if (PROFILE_TABS.indexOf(tab) === -1) tab = 'gifts';
  document.querySelectorAll('.profile-subtab').forEach(t => t.classList.remove('active'));
  const btn = document.querySelector(`[data-prof-tab="${tab}"]`);
  if (btn) btn.classList.add('active');
  PROFILE_TABS.forEach(t => {
    const pane = $('dp-tab-' + t);
    if (pane) pane.style.display = t === tab ? 'block' : 'none';
  });
  /* Panes differ a lot in height. Without this the sheet keeps its old scroll offset and the
     new pane opens somewhere in the middle of itself, or the browser clamps the offset and
     the whole sheet appears to jump. */
  const sheet = $('dp-sheet'), seg = document.querySelector('.pf-seg');
  if (sheet && seg && sheet.scrollTop > seg.offsetTop - 8) {
    sheet.scrollTop = Math.max(0, seg.offsetTop - 8);
  }
  // Lazy-load games when tab is opened
  if (tab === 'games' && window._lastViewedUser) {
    loadGameHistory(window._lastViewedUser.username);
  }
  if (tab === 'friends') loadProfileFriends(_viewingProfileOf);
}
window.switchProfileTab = switchProfileTab;
window.closeProfileDialog = () => {
  _viewingProfileOf = null;
  stopBirthdayConfetti(); // item 23: leaving the profile ends the rain at once
  stopBirthdayGift(); // آیتم ۲ (دستهٔ شانزدهم): با بستنِ پروفایل، لاتیِ گیفتِ تولد هم destroy و overlay حذف شود
  $('profile-dialog').classList.remove('active');
};
/* ---------------------------------------------------------------------------
   Item 23: birthday confetti.

   When the account whose profile is open has a birthday today, coloured paper
   and balloon/cake emoji rain down out of their profile picture for ten seconds
   and then stop. Two details shape the implementation:

   - Nothing here runs a per-frame JavaScript loop. Every piece is one element
     carrying a CSS keyframe animation, which is the only kind of motion an old
     WebView animates off the main thread, so a screenful of falling paper does
     not stall the sheet it is falling over.
   - Pieces leave the DOM when they land and the live count is capped, so
     opening profile after profile on a birthday cannot pile up nodes.
--------------------------------------------------------------------------- */
const BDAY_EMOJI = ['🎈', '🎂', '🎉', '🎊', '🥳', '🎁', '🎈', '🎂', '🎊'];
const BDAY_PAPER = ['#ff4d6d', '#ffd166', '#7c4dff', '#06d6a0', '#4cc9f0', '#ff9f1c'];
const BDAY_MS = 10000;     // how long the rain lasts - ten seconds was the ask
const BDAY_MAX_LIVE = 48;  // ceiling on pieces in the DOM at any one moment
let _bdayBox = null, _bdayTimer = null, _bdayStop = null;

/* True when a YYYY-MM-DD (or ISO datetime) birth date falls on today. Only the
   month and day are compared - a birthday is an anniversary, so the year is
   exactly the part that must be ignored. The string is sliced rather than parsed
   with new Date(): a date-only string parses as UTC midnight and reads as the
   day before anywhere west of Greenwich. */
function isBirthdayToday(bd) {
  const s = String(bd || '').slice(0, 10);
  if (!/^\d\d\d\d-\d\d-\d\d$/.test(s)) return false;
  const n = new Date();
  const two = x => (x < 10 ? '0' : '') + x;
  return s.slice(5) === two(n.getMonth() + 1) + '-' + two(n.getDate());
}

function stopBirthdayConfetti() {
  if (_bdayTimer) { clearInterval(_bdayTimer); _bdayTimer = null; }
  if (_bdayStop) { clearTimeout(_bdayStop); _bdayStop = null; }
  const box = _bdayBox;
  _bdayBox = null;
  /* Sweeping is delayed rather than immediate so the pieces already in the air
     finish their fall: stopping reads as "the rain ended", not "the screen was
     wiped". They remove themselves on the way down. */
  if (box) setTimeout(() => { if (box.parentNode) box.parentNode.removeChild(box); }, 4200);
}

function startBirthdayConfetti(user) {
  stopBirthdayConfetti();
  if (!user || !isBirthdayToday(user.birthDate)) return;
  const anchor = $('dp-avatar-frame') || $('dp-sheet');
  if (!anchor || !anchor.getBoundingClientRect) return;
  const r = anchor.getBoundingClientRect();
  if (!r || !(r.width > 0)) return;

  const box = document.createElement('div');
  box.id = 'bday-confetti';
  box._live = 0;
  document.body.appendChild(box);
  _bdayBox = box;

  /* The rain starts along the bottom edge of the profile picture and spreads
     over its width, which is what makes it read as pouring out of the avatar
     rather than out of the sky. */
  const x0 = Math.max(0, r.left);
  const x1 = Math.min(window.innerWidth || r.right, r.right);
  const span = Math.max(1, x1 - x0);
  const y0 = Math.max(0, r.bottom - 6);

  const drop = () => {
    /* A newer rain may have taken the box over mid-flight; the old interval then
       has nothing left to add to. */
    if (_bdayBox !== box) return;
    if (box._live >= BDAY_MAX_LIVE) return;
    const asEmoji = Math.random() < 0.55;
    const el = document.createElement(asEmoji ? 'span' : 'i');
    el.className = asEmoji ? 'bday-piece bday-emoji' : 'bday-piece bday-paper';
    if (asEmoji) el.textContent = BDAY_EMOJI[(Math.random() * BDAY_EMOJI.length) | 0];
    else el.style.background = BDAY_PAPER[(Math.random() * BDAY_PAPER.length) | 0];
    el.style.left = (x0 + Math.random() * span).toFixed(1) + 'px';
    el.style.top = y0.toFixed(1) + 'px';
    /* Six keyframe variants carry the drift and the spin, so no piece needs a
       custom property or an inline transform of its own. */
    el.style.animationName = 'bday-fall-' + (1 + ((Math.random() * 6) | 0));
    el.style.animationDuration = (2.1 + Math.random() * 1.7).toFixed(2) + 's';
    box._live++;
    let gone = false;
    const end = () => {
      if (gone) return;
      gone = true;
      box._live--;
      if (el.parentNode) el.parentNode.removeChild(el);
    };
    el.addEventListener('animationend', end);
    el.addEventListener('webkitAnimationEnd', end);
    /* Belt and braces for a WebView that fires neither event: the piece is
       dropped from the count and the DOM regardless. */
    setTimeout(end, 6500);
    box.appendChild(el);
  };

  drop(); drop();
  _bdayTimer = setInterval(drop, 130);
  _bdayStop = setTimeout(stopBirthdayConfetti, BDAY_MS);
}
window.startBirthdayConfetti = startBirthdayConfetti;
window.stopBirthdayConfetti = stopBirthdayConfetti;
window.isBirthdayToday = isBirthdayToday;

/* آیتم ۵ (دستهٔ پانزدهم) + آیتم ۲ (دستهٔ شانزدهم): «وقتی کسی روز تولدش بود گیفت ... از کوچیک به بزرگ
   زوم شود ... متن تولدت مبارک هم زوم بشه ... اون تیکه هایی اموجی که از پروفایل میریزه هم بمونه»، و
   «https://dl.black-board.ir/gifts/originals/5170144170496491616/Original.tgs ادرس گیفته اینه» — یعنی
   مدال باید همین گیفتِ واقعی (اورجینالِ 5170144170496491616، مدلِ Original) را متحرک نشان دهد نه اموجیِ
   جای‌گزین. کانفتیِ موجود دست‌نخورده می‌ماند. لاتی را از پروکسیِ هم‌ریشهٔ /nft/anim می‌گیریم نه مستقیم از
   dl، چون fetchِ .tgs از زیردامنهٔ dl در WebView CORS-blocked است (همان دلیلِ وجودِ آن پروکسی)؛ سرور
   خودش .tgs را می‌گیرد و JSONِ بازشده می‌دهد. لایهٔ fallback: اول PNGِ همان گیفت، اگر آن هم نبود اموجیِ 🎁.
   رندرِ اختصاصی و بی‌سقف است (نه playGiftAnim) تا سقفِ _LOTTIE_MAX که برای گیفت‌های دورِ اوربیت است این
   انیمیشنِ یک‌بارهٔ تولد را گرسنه نگذارد. */
const BDAY_GIFT_ANIM = '/nft/anim/5170144170496491616/Original.json';
const BDAY_GIFT_PNG = 'https://dl.black-board.ir/gifts/originals/5170144170496491616/Original.png';
let _bdayGiftTimer = null;
let _bdayGiftAnim = null;
function stopBirthdayGift() {
  if (_bdayGiftTimer) { clearTimeout(_bdayGiftTimer); _bdayGiftTimer = null; }
  if (_bdayGiftAnim) { try { _bdayGiftAnim.destroy(); } catch (_e) {} _bdayGiftAnim = null; }
  const el = document.getElementById('bday-gift');
  if (el && el.parentNode) el.parentNode.removeChild(el);
}
function startBirthdayGift(user) {
  stopBirthdayGift();
  if (!user || !isBirthdayToday(user.birthDate)) return;
  const box = document.createElement('div');
  box.id = 'bday-gift';
  // زوم روی خودِ عناصر (badge/text) با keyframe انجام می‌شود؛ اینجا فقط ظرفِ تمام‌صفحه‌ی بی‌کلیک است.
  // لایه‌ها: اموجی (زیرین، همیشه) < PNG (اگر لود شد) < لاتیِ متحرک (اگر گرفتیم)؛ بالایی روی پایینی می‌نشیند.
  box.innerHTML = '<div class="bgift-badge"><span class="bgift-emoji">🎁</span>'
    + '<img class="bgift-png" alt=""></div><div class="bgift-text">تولدت مبارک</div>';
  document.body.appendChild(box);
  const badge = box.querySelector('.bgift-badge');
  const emoji = box.querySelector('.bgift-emoji');
  const png = box.querySelector('.bgift-png');
  /* PNG را بدونِ src و مخفی شروع می‌کنیم و فقط با onload نشانش می‌دهیم تا روی WebViewِ قدیمی آیکونِ
     تصویرِ شکسته فلش نزند؛ اگر فایل نبود onerror مخفی نگهش می‌دارد و اموجی می‌ماند. */
  if (png) {
    png.style.display = 'none';
    png.onload = () => { png.style.display = ''; if (emoji) emoji.style.display = 'none'; };
    png.onerror = () => { png.style.display = 'none'; };
    png.src = BDAY_GIFT_PNG;
  }
  /* لاتیِ متحرکِ گیفتِ واقعی، بی‌سقف. اگر رسید، هم اموجی هم PNG پنهان می‌شوند تا فقط گیفتِ متحرک دیده شود. */
  (async () => {
    try {
      const lot = await loadLottie();
      const data = await fetchLottieJson(BDAY_GIFT_ANIM);
      if (!lot || !data) return;
      if (document.getElementById('bday-gift') !== box || !badge || !badge.isConnected) return;
      const holder = document.createElement('div');
      holder.className = 'bgift-anim';
      badge.appendChild(holder);
      _bdayGiftAnim = lot.loadAnimation({ container: holder, renderer: 'svg', loop: true,
        autoplay: true, animationData: data, rendererSettings: { progressiveLoad: true } });
      if (_bdayGiftAnim.setSubframe) _bdayGiftAnim.setSubframe(false);
      if (emoji) emoji.style.display = 'none';
      if (png) png.style.display = 'none';
    } catch (_e) {}
  })();
  /* کمی کوتاه‌تر از BDAY_MS تا زوم پیش از پایانِ کانفتی محو شود؛ سپس stopBirthdayGift هم لاتی را destroy
     می‌کند هم overlay را حذف. گاردِ id===box: اگر تا آن لحظه پروفایلِ دیگری بازِ تازه‌ای ساخته باشد،
     این تایمرِ کهنه به overlayِ نو دست نمی‌زند. */
  _bdayGiftTimer = setTimeout(() => {
    if (box.parentNode) box.classList.add('hide');
    setTimeout(() => { if (document.getElementById('bday-gift') === box) stopBirthdayGift(); }, 600);
  }, 4200);
}
window.startBirthdayGift = startBirthdayGift;
window.stopBirthdayGift = stopBirthdayGift;

// Load and render game history
async function loadGameHistory(username) {
  const list = $('dp-games-list');
  if (!list) return;
  list.innerHTML = '<div style="text-align:center; color:var(--text-dim); padding:30px;">در حال بارگذاری...</div>';
  try {
    const r = await fetch(`/api/user/${encodeURIComponent(username)}/games`);
    const d = await r.json();
    if (!d.success || !d.games || !d.games.length) {
      list.innerHTML = '<div style="text-align:center; color:var(--text-dim); padding:30px;">هیچ بازی ثبت نشده</div>';
      return;
    }
    list.innerHTML = d.games.slice(0, 30).map(g => {
      const when = timeAgo(g.played_at);
      const modeLabel = {
        scoring: 'امتیازی',
        elimination: 'حذفی',
        competitive: 'رقابتی',
        friendly: 'دوستانه',
        chess: 'شطرنج',
        pool: 'بیلیارد',
        ludo: 'منچ',
        billiards: 'بیلیارد'
      }[g.mode] || g.mode;
      const lgAfter = leagueNameFromLevel(g.level_after || 1);
      const wonIcon = g.won ? '🏆' : '';
      return `<div class="dp-game-row-mini" onclick="showGamePlayersDialog('${g.id}')">
        <div class="dpgm-mode">${modeLabel}</div>
        <div class="dpgm-league">${lgAfter}</div>
        <div class="dpgm-score"><span>${g.score || 0}</span><svg viewBox="0 0 24 24" width="10" height="10" fill="#fbbf24"><path d="M12 2l3 7h7l-5.5 4.5 2 7L12 16l-6.5 4.5 2-7L2 9h7z"/></svg></div>
        <div class="dpgm-when">${wonIcon} ${when}</div>
      </div>`;
    }).join('');
  } catch (_unused33) {
    list.innerHTML = '<div style="text-align:center; color:#ef4444; padding:30px;">خطا در بارگذاری</div>';
  }
}

// Show dialog with all players from a specific game
window.showGamePlayersDialog = async gameId => {
  try {
    const r = await fetch(`/api/game/${gameId}/players`, {
      headers: {
        Authorization: 'Bearer ' + authToken
      }
    });
    const d = await r.json();
    if (!d.success || !d.players) return toast('اطلاعات بازی موجود نیست', 'error');
    const html = `
      <div class="dialog-overlay center active" id="game-players-popup" onclick="if(event.target===this)this.remove()">
        <div class="dialog-sheet" style="max-width:380px;">
          <button class="dialog-close-btn" onclick="document.getElementById('game-players-popup').remove()">
            <svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-x"/></svg>
          </button>
          <div class="dialog-header">
            <div class="dialog-header-icon">
              <svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-user"/></svg>
            </div>
            <div class="dialog-header-title">بازیکنان این بازی</div>
            <div class="dialog-header-sub">${d.players.length} نفر شرکت داشتند</div>
          </div>
          <div class="game-players-popup-list">
            ${d.players.map((p, i) => {
      const av = p.avatar && p.avatar !== '/cdn/default-avatar.png' ? `<img src="${escapeHtml(p.avatar)}">` : `<span>${getInitial(p.username)}</span>`;
      return `<div class="gpp-row" onclick="document.getElementById('game-players-popup').remove(); showUserProfile('${escapeHtml(p.username)}')">
                <div class="gpp-rank">${i + 1}</div>
                <div class="gpp-avatar">${av}</div>
                <div class="gpp-name">${escapeHtml(p.username)}</div>
                <div class="gpp-score">${p.score || 0} <svg viewBox="0 0 24 24" width="10" height="10" fill="#fbbf24"><path d="M12 2l3 7h7l-5.5 4.5 2 7L12 16l-6.5 4.5 2-7L2 9h7z"/></svg></div>
              </div>`;
    }).join('')}
          </div>
        </div>
      </div>`;
    const wrap = document.createElement('div');
    wrap.innerHTML = html;
    document.body.appendChild(wrap.firstElementChild);
  } catch (_unused34) {
    toast('خطا', 'error');
  }
};
function openFriendReqDialog(username) {
  _frTarget = username;
  $('fr-target').innerText = username;
  $('fr-message').value = '';
  $('friend-req-dialog').classList.add('active');
}
window.openFriendReqDialog = openFriendReqDialog;
window.closeFriendReqDialog = () => $('friend-req-dialog').classList.remove('active');
function sendFriendRequest(isPremium) {
  if (!_frTarget) return;
  if (isPremium && currentUser.coins < 10) {
    toast('سکه کافی نیست', 'error');
    return;
  }
  send('friend-request', {
    toUsername: _frTarget,
    isPremium,
    message: $('fr-message').value.trim()
  });
  closeFriendReqDialog();
  closeProfileDialog();
}
window.sendFriendRequest = sendFriendRequest;
function applyFriendRemoval({ id, username } = {}) {
  if (!username) return;
  /* پیام‌های قبلی حذف نمی‌شوند؛ ردیفِ دارای پیش‌نمایش فقط از «دوست» به «مخاطب پیوی» می‌رود. */
  const match = f => f.username === username || (id && f.id === id);
  for (const f of friends.filter(match)) {
    delete friendStatusCache[f.username];
    delete sentRequests[f.username];
  }
  friends = friends.flatMap(f => !match(f) ? [f] : (f.lastMessage || f.unread || f.pinned)
    ? [{ ...f, isPmContact: true, friendSince: null }] : []);
  delete friendStatusCache[username];
  delete sentRequests[username];
  updatePrivateChatsList();
  updateSettingsHero();
  if (_viewingProfileOf === username) updateProfileDialogActions(username);
  if (_viewingProfileOf === currentUser?.username && $('dp-tab-friends')?.style.display === 'block') {
    const grid = $('dp-friends-grid');
    grid?.querySelectorAll('[data-friend]').forEach(row => { if (row.dataset.friend === username) row.remove(); });
    loadProfileFriends(_viewingProfileOf, false);
  }
}

const _removingFriends = new Set();
window.unfriend = async (u, btn) => {
  if (!u || _removingFriends.has(u)) return;
  _removingFriends.add(u);
  if (btn) btn.disabled = true;
  try {
    const ok = await customConfirm({
      title: 'حذف از دوستان',
      message: `${u} از فهرست دوستان حذف شود؟ گفتگوهای قبلی پاک نمی‌شوند.`,
      icon: 'x',
      iconClass: 'red',
      confirmText: 'حذف از دوستان',
      confirmClass: 'red'
    });
    if (!ok) return;
    const r = await fetch('/api/friends/remove', {
      method: 'POST', headers: { Authorization: 'Bearer ' + authToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: u })
    });
    const d = await r.json();
    if (!r.ok || !d.success) return toast(d.error || 'حذف انجام نشد', 'error');
    applyFriendRemoval(d);
    toast('از فهرست دوستان حذف شد', 'success');
  } catch (_) {
    toast('ارتباط برقرار نشد؛ دوباره تلاش کن', 'error');
  } finally {
    _removingFriends.delete(u);
    if (btn) btn.disabled = false;
  }
};
window.cancelFriendRequest = async (requestId, toUsername) => {
  const ok = await customConfirm({
    title: 'لغو درخواست دوستی',
    message: 'درخواست دوستی شما لغو شود؟',
    icon: 'x',
    iconClass: 'red',
    confirmText: 'لغو',
    confirmClass: 'red'
  });
  if (!ok) return;
  send('friend-cancel', {
    requestId,
    toUsername
  });
  closeProfileDialog();
};
window.acceptFriendFromProfile = rid => {
  send('friend-accept', {
    requestId: rid
  });
  closeProfileDialog();
};
window.rejectFriendFromProfile = rid => {
  send('friend-reject', {
    requestId: rid
  });
  closeProfileDialog();
};
function updateProfileDialogActions(username) {
  // Re-render the dp-actions if profile dialog is open
  if (!$('profile-dialog').classList.contains('active')) return;
  if (window._lastViewedUser) {
    if (username && username !== window._lastViewedUser.username) return;
    renderProfileDialog(window._lastViewedUser, window._lastViewedUserPosts || []);
  }
}
window.updateProfileDialogActions = updateProfileDialogActions;

// Zoom avatar
window.openChatSenderAvatar = button => {
  const { storyUser } = button.dataset;
  if (!window.BBFriendStories?.openProfileStory(storyUser,button)) showUserProfile(storyUser);
};
window.openProfileAvatar = frame => {
  if (!window.BBFriendStories?.openProfileStory(frame.dataset.storyUser,frame)) zoomAvatar();
};
function zoomAvatar() {
  const frame = $('dp-avatar-frame');
  if (frame) window.openAvatarImage?.($('dp-avatar-img')?.getAttribute('src'),frame.dataset.storyUser,frame);
}
window.zoomAvatar = zoomAvatar;
// Global guards while a protected avatar is open: block context menu & drag.
document.addEventListener('contextmenu', e => {
  var _$21;
  if ((_$21 = $('avatar-zoom')) !== null && _$21 !== void 0 && _$21.classList.contains('active')) {
    e.preventDefault();
    return false;
  }
});
document.addEventListener('dragstart', e => {
  var _$22;
  if ((_$22 = $('avatar-zoom')) !== null && _$22 !== void 0 && _$22.classList.contains('active')) {
    e.preventDefault();
    return false;
  }
});

// Dialog backdrop close
['profile-dialog', 'report-dialog', 'ban-dialog', 'blackpost-dialog', 'editprofile-dialog', 'username-dialog', 'friend-req-dialog'].forEach(id => {
  $(id).onclick = e => {
    if (e.target.id === id) $(id).classList.remove('active');
  };
});

// ============ LEADERBOARD ============
const rankViewKeys = { active: ['plays','بازی'], league: ['level','سطح'], season: ['wins','برد'], rich: ['coins','سکه'] };
const rankRows = new Map(), rankRequests = new Map();
let _rankingRevision = 0, _rankingPeriod = 'active', _rankAuth;
function applyRankings(weekly, monthly) {
  if (!Array.isArray(weekly) || !Array.isArray(monthly)) return;
  _rankingRevision++;
  leaderboard = monthly;
  if (currentPage === 'leaderboard') refreshRankings();
}

function switchLbTab(period) {
  if (!Object.prototype.hasOwnProperty.call(rankViewKeys, period)) return;
  _rankingPeriod = period;
  document.querySelectorAll('[data-lb-tab]').forEach(tab => {
    const active = tab.dataset.lbTab === _rankingPeriod;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-pressed', String(active));
  });
  renderRankings();
  refreshRankings();
}
window.switchLbTab = switchLbTab;

function renderRankings() {
  const podium = $('lb-podium'), list = $('lb-list');
  if (!podium || !list) return;
  const users = _rankAuth === authToken ? rankRows.get(_rankingPeriod) : null;
  if (!users) {
    podium.innerHTML = podium._rankingHtml = '';
    list.innerHTML = list._rankingHtml = '<p class="lb-empty">در حال بارگذاری…</p>';
    return;
  }
  const [valueKey,label] = rankViewKeys[_rankingPeriod];
  const avatar = u => u.avatar && u.avatar !== '/cdn/default-avatar.png'
    ? `<img src="${escapeAttr(u.avatar)}" alt="" loading="lazy" decoding="async" onerror="this.hidden=true"><span>${escapeHtml(getInitial(u.username))}</span>`
    : escapeHtml(getInitial(u.username));
  const open = u => `data-user="${escapeAttr(u.username)}" onclick="showUserProfile(this.dataset.user)"`;
  const update = (host, html) => {
    if (host._rankingHtml === html) return;
    const focus = host.contains(document.activeElement) && document.activeElement.dataset.user;
    host.innerHTML = host._rankingHtml = html;
    if (focus) Array.from(host.children).find(b => b.dataset.user === focus)?.focus({ preventScroll: true });
  };
  update(podium, [[1,'silver'],[0,'gold'],[2,'bronze']].filter(([i]) => users[i]).map(([i, medal]) => {
    const u = users[i];
    return `<button type="button" class="lb-spot ${medal}" ${open(u)}>
      <span class="avatar ${haloClass(u.halo)}" data-rank="${i + 1}">${avatar(u)}</span>
        <span class="name">${escapeHtml(u.username)}</span><span class="lb-podium-rank">رتبهٔ ${faNum(i + 1)}</span><span class="score">${faNum(u[valueKey])}</span></button>`;
  }).join(''));
  update(list, users.length ? users.slice(3).map((u,i) => `<button type="button" class="lb-row" ${open(u)}>
      <span class="rank">${faNum(i + 4)}</span><span class="avatar-sm ${haloClass(u.halo)}">${avatar(u)}</span>
      <span class="lb-name">${badgeSvg(u.badge)} ${escapeHtml(u.username)}</span>
      <span class="lb-stat"><span class="pts">${faNum(u[valueKey])} ${_rankingPeriod === 'rich' ? '<img src="/cdn/coin.png" class="lb-coin-ic" alt="">' : '🏆'}</span><span class="sub">${label}</span></span></button>`).join('')
    : '<p class="lb-empty">هنوز بازی ثبت نشده است</p>');
}

let _rankingsLastFetch = 0;
function refreshRankings() {
  if (!authToken || currentPage !== 'leaderboard') return;
  if (_rankAuth !== authToken) { _rankAuth = authToken; rankRows.clear(); rankRequests.clear(); }
  const revision = _rankingRevision, period = _rankingPeriod, token = authToken;
  if (rankRequests.has(period)) return;
  const now = Date.now();
  if (rankRows.has(period) && now - _rankingsLastFetch < 15_000) return;
  _rankingsLastFetch = now;
  const task = fetch('/api/leaderboard?view=' + period, { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' })
    .then(r => r.json()).then(d => {
      if (!d.success || !Array.isArray(d.rows)) throw new Error('Rankings unavailable');
      if (token !== authToken || revision !== _rankingRevision) return;
      rankRows.set(period, d.rows);
      if (period === _rankingPeriod && currentPage === 'leaderboard') renderRankings();
    }).catch(() => {
      if (rankRows.has(period) || period !== _rankingPeriod || token !== authToken || currentPage !== 'leaderboard') return;
      const row = $('lb-list');
      if (row) row.innerHTML = '<button type="button" class="lb-retry" onclick="refreshRankings()">جدول در دسترس نیست؛ دوباره تلاش کن</button>';
    }).finally(() => {
      if (rankRequests.get(period) !== task) return;
      rankRequests.delete(period);
      if (token === authToken && revision !== _rankingRevision && period === _rankingPeriod) refreshRankings();
    });
  rankRequests.set(period, task);
}

// حتی اگر بازی تازه‌ای تمام نشود یا اتصال زنده قطع باشد، نتایجِ خارج از بازه از جدول بروند.
setInterval(() => { if (!document.hidden) refreshRankings(); }, 60_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshRankings(); });

