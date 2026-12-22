const SAFE_LONG = 4096;
const SAFE_AREA = 2400000;
const BAND_ROWS = 1024;
function safeTargetSize(iw, ih) {
  let k = 1;
  const long = Math.max(iw, ih);
  if (long > SAFE_LONG) k = SAFE_LONG / long;
  const area = iw * k * ih * k;
  if (area > SAFE_AREA) k *= Math.sqrt(SAFE_AREA / area);
  if (k >= 1) return null;
  return [Math.max(1, Math.round(iw * k)), Math.max(1, Math.round(ih * k))];
}

function drawBanded(ctx, img, dx, dy, dw, dh, srcW, srcH) {
  const iw = srcW || img.naturalWidth || img.width;
  const ih = srcH || img.naturalHeight || img.height;
  if (!iw || !ih || !(dw > 0) || !(dh > 0)) return;
  if (ih <= BAND_ROWS) { ctx.drawImage(img, 0, 0, iw, ih, dx, dy, dw, dh); return; }
  const k = dh / ih;
  for (let sy = 0; sy < ih; sy += BAND_ROWS) {
    let bh = Math.min(BAND_ROWS, ih - sy);
    const last = sy + bh >= ih;

    if (!last) bh += 1;
    const bdy = dy + sy * k;
    const bdh = last ? (dy + dh) - bdy : bh * k;
    if (bdh > 0) ctx.drawImage(img, 0, sy, iw, bh, dx, bdy, dw, bdh);
  }
}
function drawImageInBands(src, ctx, sw, sh, dw, dh) {
  drawBanded(ctx, src, 0, 0, dw, dh, sw, sh);
}
function shrinkOversizedImage(img) {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  if (!iw || !ih) return Promise.resolve(img);
  const target = safeTargetSize(iw, ih);
  if (!target) return Promise.resolve(img);

  let url;
  try {
    const cv = document.createElement('canvas');
    cv.width = target[0]; cv.height = target[1];
    const ctx = cv.getContext('2d');
    if (!ctx) return Promise.resolve(img);
    drawImageInBands(img, ctx, iw, ih, target[0], target[1]);
    url = cv.toDataURL('image/jpeg', 0.92);
  } catch (_eShrink) {
    return Promise.resolve(img);
  }
  return new Promise(resolve => {
    const out = new Image();
    out.onload = () => resolve(out);

    out.onerror = () => resolve(img);
    out.src = url;
  });
}
function loadSafeImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => shrinkOversizedImage(img).then(resolve, () => resolve(img));
    img.onerror = () => reject(new Error('invalid image'));
    img.src = dataUrl;
  });
}

function safeJpegDataUrl(dataUrl, maxLong, quality) {
  const head = String(dataUrl).slice(0, 48).toLowerCase();
  const alreadyJpeg = head.indexOf('image/jpeg') !== -1 || head.indexOf('image/jpg') !== -1;
  return loadSafeImage(dataUrl).then(img => {
    const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    if (!iw || !ih) return dataUrl;

    if (alreadyJpeg && Math.max(iw, ih) <= maxLong && iw * ih <= SAFE_AREA) return dataUrl;
    const k = Math.min(1, maxLong / Math.max(iw, ih));
    const w = Math.max(1, Math.round(iw * k)), h = Math.max(1, Math.round(ih * k));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    if (!ctx) return dataUrl;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    drawImageInBands(img, ctx, iw, ih, w, h);
    try { return cv.toDataURL('image/jpeg', quality); }
    catch (_eJpeg) { return dataUrl; }
  }, () => dataUrl);
}
window.safeJpegDataUrl = safeJpegDataUrl;
let _isImg = null, _isRot = 0, _isFit = null, _isCrop = null, _isAspect = 0, _isDrag = null;
const IS_MIN = 44; // smallest crop frame in stage px, sized for a fingertip
let _isSource = null, _isTarget = null, _isPreparing = false;
function openImgSend(dataUrl, file, target) {
  return loadSafeImage(dataUrl).then(img => {
    _isImg = img; _isRot = 0; _isAspect = 0; _isCrop = null; _isDrag = null;
    _isSource = file; _isTarget = target;
    const ov = $('img-send-dialog');
    if (!ov) return;
    const cap = $('is-caption');
    if (cap) cap.value = '';
    document.querySelectorAll('#is-aspects .is-asp').forEach(b => b.classList.toggle('on', b.dataset.asp === '0'));
    ov.classList.add('active');
    requestAnimationFrame(() => isLayout(true));
  }, () => toast('فایل تصویری نامعتبر است', 'error'));
}
function isLayout(reset) {
  const stage = $('is-stage'), cv = $('is-canvas');
  if (!stage || !cv || !_isImg) return;
  const sw = stage.clientWidth, sh = stage.clientHeight;
  if (!sw || !sh) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(sw * dpr); cv.height = Math.round(sh * dpr);
  cv.style.width = sw + 'px'; cv.style.height = sh + 'px';
  const rotated = _isRot % 180 !== 0;
  const iw = rotated ? _isImg.height : _isImg.width;
  const ih = rotated ? _isImg.width : _isImg.height;
  const k = Math.min(sw / iw, sh / ih);
  const dw = iw * k, dh = ih * k;
  _isFit = { dx: (sw - dw) / 2, dy: (sh - dh) / 2, dw, dh, k, iw, ih };
  if (reset || !_isCrop) _isCrop = { x: _isFit.dx, y: _isFit.dy, w: dw, h: dh };
  isClampCrop();
  isDraw();
}
function isClampCrop() {
  if (!_isFit || !_isCrop) return;
  _isCrop.w = Math.min(_isFit.dw, Math.max(IS_MIN, _isCrop.w));
  _isCrop.h = Math.min(_isFit.dh, Math.max(IS_MIN, _isCrop.h));
  if (_isAspect) {
    let w = _isCrop.w, h = w / _isAspect;
    if (h > _isFit.dh) { h = _isFit.dh; w = h * _isAspect; }
    if (w > _isFit.dw) { w = _isFit.dw; h = w / _isAspect; }
    _isCrop.w = w; _isCrop.h = h;
  }
  _isCrop.x = Math.max(_isFit.dx, Math.min(_isCrop.x, _isFit.dx + _isFit.dw - _isCrop.w));
  _isCrop.y = Math.max(_isFit.dy, Math.min(_isCrop.y, _isFit.dy + _isFit.dh - _isCrop.h));
}
function isDraw() {
  const cv = $('is-canvas');
  if (!cv || !_isImg || !_isFit) return;
  const sw = parseFloat(cv.style.width), sh = parseFloat(cv.style.height);
  const dpr = cv.width / sw;
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, sw, sh);
  ctx.save();
  ctx.translate(_isFit.dx + _isFit.dw / 2, _isFit.dy + _isFit.dh / 2);
  ctx.rotate(_isRot * Math.PI / 180);
  drawBanded(ctx, _isImg, -_isImg.width * _isFit.k / 2, -_isImg.height * _isFit.k / 2,
    _isImg.width * _isFit.k, _isImg.height * _isFit.k);
  ctx.restore();
  const f = $('is-frame');
  if (f) {
    f.style.left = _isCrop.x + 'px'; f.style.top = _isCrop.y + 'px';
    f.style.width = _isCrop.w + 'px'; f.style.height = _isCrop.h + 'px';
  }
}
function isDown(x, y) {
  if (!_isCrop || !_isFit) return;
  const st = $('is-stage').getBoundingClientRect();
  const px = x - st.left, py = y - st.top, c = _isCrop, H = 28;
  const near = (ax, ay) => Math.abs(px - ax) < H && Math.abs(py - ay) < H;
  let mode = null;
  if (near(c.x, c.y)) mode = 'nw';
  else if (near(c.x + c.w, c.y)) mode = 'ne';
  else if (near(c.x, c.y + c.h)) mode = 'sw';
  else if (near(c.x + c.w, c.y + c.h)) mode = 'se';
  else if (px >= c.x && px <= c.x + c.w && py >= c.y && py <= c.y + c.h) mode = 'move';
  if (!mode) return;

  _isDrag = { mode, px, py, left: st.left, top: st.top, start: { x: c.x, y: c.y, w: c.w, h: c.h } };
}
function isMove(x, y) {
  if (!_isDrag || !_isFit) return;
  const px = x - _isDrag.left, py = y - _isDrag.top;
  const dx = px - _isDrag.px, dy = py - _isDrag.py, s = _isDrag.start, m = _isDrag.mode;
  if (m === 'move') { _isCrop.x = s.x + dx; _isCrop.y = s.y + dy; }
  else {
    let x1 = s.x, y1 = s.y, x2 = s.x + s.w, y2 = s.y + s.h;
    if (m === 'nw') { x1 += dx; y1 += dy; }
    else if (m === 'ne') { x2 += dx; y1 += dy; }
    else if (m === 'sw') { x1 += dx; y2 += dy; }
    else { x2 += dx; y2 += dy; }
    let w = Math.max(IS_MIN, x2 - x1), h = Math.max(IS_MIN, y2 - y1);
    if (_isAspect) h = w / _isAspect;
    _isCrop.x = (m === 'ne' || m === 'se') ? s.x : (s.x + s.w) - w;
    _isCrop.y = (m === 'sw' || m === 'se') ? s.y : (s.y + s.h) - h;
    _isCrop.w = w; _isCrop.h = h;
  }
  isClampCrop();
  isDraw();
}
function isUp() { _isDrag = null; }
(function initImgSendEvents() {
  const bind = () => {
    const stage = $('is-stage');
    if (!stage || stage._isBound) return;
    stage._isBound = true;
    stage.addEventListener('mousedown', e => { e.preventDefault(); isDown(e.clientX, e.clientY); });
    window.addEventListener('mousemove', e => { if (_isDrag) isMove(e.clientX, e.clientY); });
    window.addEventListener('mouseup', isUp);
    stage.addEventListener('touchstart', e => { const t = e.touches[0]; isDown(t.clientX, t.clientY); }, { passive: true });
    stage.addEventListener('touchmove', e => {
      if (!_isDrag) return;
      e.preventDefault();
      const t = e.touches[0]; isMove(t.clientX, t.clientY);
    }, { passive: false });
    stage.addEventListener('touchend', isUp);
    stage.addEventListener('touchcancel', isUp);
    window.addEventListener('resize', () => { if (_isImg) isLayout(false); });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();
window.isSetAspect = el => {
  const v = parseFloat(el.dataset.asp) || 0;
  _isAspect = v;
  document.querySelectorAll('#is-aspects .is-asp').forEach(b => b.classList.toggle('on', b === el));
  if (v && _isFit) {
    let w = _isFit.dw, h = w / v;
    if (h > _isFit.dh) { h = _isFit.dh; w = h * v; }
    _isCrop = { x: _isFit.dx + (_isFit.dw - w) / 2, y: _isFit.dy + (_isFit.dh - h) / 2, w, h };
  }
  isClampCrop(); isDraw();
};
window.isRotate = () => { if (!_isImg) return; _isRot = (_isRot + 90) % 360; isLayout(true); };
window.isResetCrop = () => { if (_isImg) isLayout(true); };
window.closeImgSend = () => {
  const ov = $('img-send-dialog');
  if (ov) ov.classList.remove('active');
  _isImg = null; _isCrop = null; _isDrag = null; _isFit = null;
  _isSource = null; _isTarget = null;
};
window.confirmImgSend = async () => {
  if (!_isImg || !_isFit || !_isCrop || !_isTarget || _isPreparing) return;
  if (window.BBChatMedia?.busy()) return toast('صبر کن تا ارسال قبلی تمام شود', 'error');
  const target = _isTarget, caption = $('is-caption')?.value || '', file = _isSource;
  const full = !_isRot && Math.abs(_isCrop.w - _isFit.dw) < 0.75 && Math.abs(_isCrop.h - _isFit.dh) < 0.75;
  if (full && file && file.size <= window.BBChatMedia.maxBytes &&
      (/^image\/(jpeg|png|webp|gif)$/i.test(file.type) || /\.(jpe?g|png|webp|gif)$/i.test(file.name))) {
    closeImgSend(); window.BBChatMedia.send('image', file, { target, caption }); return;
  }

  const MAX = 1280, SHORT_MIN = 600, MAX_PIX = 2200000, U = 1 / _isFit.k;
  const cropW = _isCrop.w * U, cropH = _isCrop.h * U;
  let r = Math.min(1, MAX / Math.max(cropW, cropH));
  if (Math.min(cropW, cropH) * r < SHORT_MIN) {
    r = Math.min(1, SHORT_MIN / Math.min(cropW, cropH));
    const pix = cropW * r * cropH * r;
    if (pix > MAX_PIX) r *= Math.sqrt(MAX_PIX / pix);
  }
  let outW = cropW * r, outH = cropH * r;
  outW = Math.max(1, Math.round(outW)); outH = Math.max(1, Math.round(outH));
  const out = document.createElement('canvas');
  out.width = outW; out.height = outH;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, outW, outH);
  const sx = outW / cropW;
  ctx.scale(sx, outH / cropH);
  ctx.translate(-(_isCrop.x - _isFit.dx) * U, -(_isCrop.y - _isFit.dy) * U);
  ctx.translate(_isFit.iw / 2, _isFit.ih / 2);
  ctx.rotate(_isRot * Math.PI / 180);
  drawBanded(ctx, _isImg, -_isImg.width / 2, -_isImg.height / 2, _isImg.width, _isImg.height);
  _isPreparing = true;
  try {
    const blob = await new Promise(resolve => out.toBlob(resolve, 'image/jpeg', 0.85));
    if (!blob) throw Error();
    if (_isTarget !== target) return;
    closeImgSend(); window.BBChatMedia.send('image', blob, { target, caption });
  } catch (_) { toast('برش تصویر ناموفق بود', 'error'); }
  finally { _isPreparing = false; }
};

function compressImageFile(file, maxDim = 1280, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const reader = new FileReader();
    reader.onload = () => {
      img.onload = () => {
        let { width: w, height: h } = img;
        if (w > maxDim || h > maxDim) {
          if (w >= h) { h = Math.round(h * maxDim / w); w = maxDim; }
          else { w = Math.round(w * maxDim / h); h = maxDim; }
        }
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        drawBanded(cv.getContext('2d'), img, 0, 0, w, h);
        resolve(cv.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => reject(new Error('invalid image'));
      img.src = reader.result;
    };
    reader.onerror = () => reject(new Error('read error'));
    reader.readAsDataURL(file);
  });
}
