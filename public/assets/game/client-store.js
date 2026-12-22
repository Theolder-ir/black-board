// ============ GIFTS (item 11) ============
// A gift is bought and handed over in one step, so there is no second inventory to explain.
// Every copy carries a serial and its own link, which is what makes the shelf on a profile
// feel like a collection instead of a list of icons.
let _giftCatalog = [], _giftResaleRate = 0.7;
/* دستهٔ بیست‌وسوم: «تمام گیفت‌های فروشگاه غیرفعال بشه غیرقابل خریداری تا اطلاع ثانوی».
   _giftShopEnabled از پاسخِ کاتالوگ و _setting_giftShopEnabled از /api/settings و settings_update
   می‌آید؛ پیش‌فرض false تا پیش از دریافتِ تنظیمات هم چیزی قابل خرید نباشد. */
let _giftShopEnabled = false;
function giftShopOpen() {
  if (typeof window._setting_giftShopEnabled === 'boolean') return window._setting_giftShopEnabled === true;
  return _giftShopEnabled === true;
}
function giftShopOffBanner() {
  return giftShopOpen() ? '' : '<div class="gift-shop-off">🛑 فروشگاه گیفت موقتاً غیرفعال شده است؛ خرید گیفت تا اطلاع ثانوی ممکن نیست.</div>';
}
let _giftCats = [];            // دسته‌بندی‌های کاتالوگ، از سرور
let _giftCatFilter = '';       // دسته‌ی انتخاب‌شده در فروشگاه؛ خالی یعنی همه
let _giftShopMode = 'shop';    // 'shop' = فروشگاه رسمی، 'market' = بازار کاربران
let _nftMarket = [];           // آگهی‌های باز بازار
let _gsPick = null;            // gift id selected in the send dialog
let _profileGifts = [];        // gifts of the profile currently open, for the tap handler
let _gvGift = null;            // gift shown in the detail dialog
/* آیتم ۳ (دستهٔ سیزدهم): «تمام گیفت هارو به فروشگاه اضافه کن جستجو هم بزار اسم گیفتی رو سرچ
   کردم بیاره که بتونم به کاربری هدیه بدمش». حالتِ جستجو برای دیالوگِ ارسالِ هدیه و فروشگاه. */
let _gsSearch = '', _giftShopSearch = '';
/* نرمال‌سازیِ فارسی برای جستجوی نام: ی/ک عربی→فارسی، حذفِ نیم‌فاصله و نویسه‌های صفرعرض، و
   حروفِ کوچک. تابعِ محلیِ `norm` داخلِ sendGameCustomMsg export نشده، پس اینجا هلپرِ مستقل. */
function giftNorm(s) {
  return String(s == null ? '' : s)
    .replace(/ي/g, 'ی').replace(/ك/g, 'ک')
    .replace(/[​-‏‪-‮]/g, '')
    .trim().toLowerCase();
}
/* آیتم ۳ (دستهٔ چهارم): تایمرِ پاک‌کنندهٔ کلاس closing روی sheet گیفت. ماژول-level است
   چون closeGiftView و openGiftView هر دو باید به آن برسند. */
let _gvClosing = null;
const GIFT_RARITY = {
  common: 'معمولی', rare: 'کمیاب', epic: 'حماسی', legendary: 'افسانه‌ای'
};

/* آیتم ۳: فایل tgs همان JSON لاتی فشرده است. سرور آن را باز می‌کند و به‌صورت JSON می‌دهد، پس
   کلاینت فقط به lottie-web نیاز دارد — و آن هم تنبل بارگذاری می‌شود: تا کاربر وارد بخش گیفت
   نشود هیچ بایتی برای انیمیشن دانلود نمی‌شود. نسخه‌ی light عمداً انتخاب شده (بدون expressions)
   چون روی وب‌ویوی قدیمی سبک‌تر است. */
const LOTTIE_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/lottie-web/5.12.2/lottie_light.min.js';
let _lottiePromise = null;
function loadLottie() {
  if (window.lottie) return Promise.resolve(window.lottie);
  if (_lottiePromise) return _lottiePromise;
  _lottiePromise = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = LOTTIE_SRC;
    s.async = true;
    s.onload = () => res(window.lottie);
    s.onerror = () => { _lottiePromise = null; rej(new Error('lottie')); };
    document.head.appendChild(s);
  });
  return _lottiePromise;
}
// حداکثر هشت انیمیشن در حافظه می‌ماند؛ روی گوشی‌های کم‌رم بیشتر از این گران است.
const _giftAnimData = {};
/* آیتم ۴ (دستهٔ سیزدهم): «از وقتی این نسخه 2.15.0 رو زدی بازی خیلی هنگ میکنه … توی چت روم و
   نمایش پروفایل فکر کنم بخاطر لود شدن گیفت ها هست … سایت خیلی رووان و بهینه اجرا شود در تمامی نقاط».
   ریشه: از ۲.۱۵.۰ که پروکسیِ هم‌ریشهٔ /nft/anim باعث شد لاتی واقعاً پخش شود، تا ۶ نمونهٔ
   renderer:'svg' هم‌زمان روی هر پروفایل ساخته می‌شد؛ svg روی WebViewِ قدیمی بسیار سنگین است
   (rAF مداومِ صدها گرهِ SVG) و باز/بستهٔ پیاپیِ پروفایل‌ها نمونه‌ها را انباشته می‌کرد. سه ترمز:
   (۱) سقفِ هم‌زمانیِ سراسری _LOTTIE_MAX؛ به سقف که رسیدیم دیگر لاتی نمی‌سازیم و png/اموجی می‌ماند.
   (۲) IntersectionObserverِ مشترک: فقط گیفتی که روی صفحه است پخش می‌شود؛ خارج از دید destroy و
       ظرفیت آزاد می‌شود. (۳) سقفِ اوربیت پیش‌تر به ۳ کاهش یافته بود. */
/* آیتم ۷ (دستهٔ نوزدهم): «وقتی دکمهٔ گیفت‌های متحرک فعال بود تمام گیفت‌ها از پوشهٔ مد نظر با
   فرمت TGS نمایش داده شوند». سقفِ هم‌زمانی و سقفِ اوربیت از ۳ به ۶ برگردانده شد تا هر شش گیفتِ
   دورِ پروفایل هم‌زمان متحرک شوند. IntersectionObserver و همین سقفِ ۶ ترمزِ ایمنی می‌مانند
   (گیفتِ خارج از دید destroy می‌شود). چون این قابلیت opt-in و پیش‌فرض-خاموش است (تاگلِ گیفتِ
   متحرک، دستهٔ پانزدهم)، هزینه‌اش را فقط کاربری می‌پذیرد که خودش روشنش کرده. */
/* آیتم ۱ و ۲ (دستهٔ بیست‌ویکم): «بعضی گیفت‌ها/استیکرها به‌جای انیمیشن اموجی می‌آورند».
   ریشهٔ اصلیِ اموجیِ جاافتاده این بود که _LOTTIE_MAX=6 یک سقفِ *ساکت* بود: هر time که تعدادِ
   نمونه‌های زنده به ۶ می‌رسید playGiftAnim همان اولِ تابع return می‌کرد — بدونِ صف، بدونِ تلاشِ
   مجدد، و نتیجه‌اش یک png/اموجیِ ابدی بود که هرگز دوباره برای انیمیشن نامزد نمی‌شد. استیکرها و
   گیفت‌ها یک سقف و یک کشِ ۸تایی را سهیم بودند پس با هم قحطی می‌گرفتند. سه اصلاح:
   (۱) کشِ دادهٔ انیمیشن بزرگ‌تر و مجزا برای استیکر شد تا با گیفت‌ها رقابت نکنند.
   (۲) به‌جای «به سقف رسیدیم → رها کن»، نامزدها در یک صفِ کوچک می‌نشینند و با آزادشدنِ اسلات
       دوباره امتحان می‌شوند — دیگر هیچ گیفت/استیکری برای همیشه اموجی نمی‌ماند.
   (۳) سقفِ هم‌زمانی برای گیفت‌ها و استیکرها جدا شد تا یک اوربیتِ شش‌تایی، استیکرهای چت را
       گرسنه نگذارد. */
const _LOTTIE_MAX = 6;      // گیفت‌ها (اوربیت/شیت)
const _LOTTIE_STK_MAX = 4;  // استیکرهای TGS (حباب/پیکر) — جدا تا از گیفت‌ها قحطی نگیرند
let _lottieLive = 0;        // گیفت‌های زنده
let _lottieStkLive = 0;     // استیکرهای زنده
const _animBoxes = new Set();
/* صفِ انتظار: باکس‌هایی که به سقف خوردند اینجا می‌نشینند؛ هر بار که اسلاتی آزاد شود از سرِ صف
   دوباره playGiftAnim صدا می‌زنیم. دیگر هیچ نامزدی بی‌صدا رها نمی‌شود. */
const _animQueue = [];
let _animQueueBusy = false;
function _animIsSticker(box) { return !!(box && box.classList && box.classList.contains('sticker-anim')); }
function _animCap(box) { return _animIsSticker(box) ? _LOTTIE_STK_MAX : _LOTTIE_MAX; }
function _animLive(box) { return _animIsSticker(box) ? _lottieStkLive : _lottieLive; }
function _animLiveSet(box, delta) { if (_animIsSticker(box)) _lottieStkLive = Math.max(0, _lottieStkLive + delta); else _lottieLive = Math.max(0, _lottieLive + delta); }
function _animQueuePush(box) {
  if (!box || _animQueue.indexOf(box) >= 0) return;
  box._animQueued = true;
  _animQueue.push(box);
  if (_animQueue.length > 24) _animQueue.shift();  // صف را کوچک نگه می‌داریم؛ قدیمی‌ترین رها می‌شود
}
function _animQueuePump() {
  if (_animQueueBusy) return;
  _animQueueBusy = true;
  try {
    while (_animQueue.length) {
      const box = _animQueue.shift();
      if (!box) continue;
      box._animQueued = false;
      if (!box.isConnected || !box._animUrl || box._anim) continue;
      if (_animLive(box) >= _animCap(box)) { _animQueuePush(box); break; }  // هنوز جا نیست؛ برگردان و بایست
      playGiftAnim(box, box._animUrl, box._animTgs);
      break;  // هر بار یکی را راه می‌اندازیم تا از یک‌جا چند lottie رندر نشود
    }
  } catch (_e) {}
  _animQueueBusy = false;
}
let _giftIO = null;
function _giftObserver() {
  if (_giftIO) return _giftIO;
  if (typeof IntersectionObserver !== 'function') return null;   // WebViewِ خیلی قدیمی؛ آن‌وقت بی‌observer پخش می‌کنیم
  _giftIO = new IntersectionObserver((ents) => {
    for (let i = 0; i < ents.length; i++) {
      const box = ents[i].target;
      if (ents[i].isIntersecting) { if (box._animUrl) playGiftAnim(box, box._animUrl, box._animTgs); }
      else {
        /* آیتم ۱ (دستهٔ بیست‌ویکم): «گیفت بعد از بیرون‌رفتن از دید دیگر برنمی‌گردد». ریشه این بود
           که stopGiftAnim خودش unobserve می‌کند و جعبه برای همیشه از رصد خارج می‌شد؛ با برگشتن به
           دید دیگر playGiftAnim صدا نمی‌خورد و همان png/اموجی ابدی می‌ماند. حالا بعد از توقف دوباره
           observe می‌کنیم تا با برگشتن به دید انیمیشن برگردد. */
        stopGiftAnim(box);
        try { _giftIO.observe(box); } catch (_e) {}
      }
    }
  }, { rootMargin: '40px' });
  return _giftIO;
}
/* به‌جای پخشِ فوری، گیفت را نزدِ observer ثبت می‌کند تا فقط وقتی روی صفحه است لاتی بسازد. اگر
   observer نبود (WebViewِ خیلی قدیمی) مستقیم پخش می‌کند تا رفتار قبلی حفظ شود. */
function observeGiftAnim(box, url, tgsFallback) {
  if (!box || !url) return;
  box._animUrl = url; box._animTgs = tgsFallback || '';
  const io = _giftObserver();
  if (io) { try { io.observe(box); return; } catch (_e) {} }
  playGiftAnim(box, url, tgsFallback);
}
/* pako فقط وقتی لازم می‌شود که فایلِ لاتی خامِ tgs (یعنی gzip) باشد، نه json ازپیش‌بازشده.
   فایل‌های گیفتِ تلگرام tgs=gzip‑JSON‑اند؛ اگر روی dl.black-board.ir فقط .tgs آپلود شده باشد
   مسیرِ .json وجود ندارد و ۴۰۴ می‌دهد — پس همین‌جا در مرورگر بازش می‌کنیم. گزینه‌ی دیگر این
   بود که سرور همه را از پیش باز کند، ولی سرور فقط فایل‌های محلیِ public/nft را می‌بیند نه CDN
   را، پس برای گیفت‌های میزبانی‌شده روی dl کاری از دستش برنمی‌آید. CSP اجازه‌ی cdnjs را می‌دهد. */
const PAKO_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/pako/2.1.0/pako.min.js';
let _pakoPromise = null;
function loadPako() {
  if (window.pako) return Promise.resolve(window.pako);
  if (_pakoPromise) return _pakoPromise;
  _pakoPromise = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = PAKO_SRC; s.async = true;
    s.onload = () => res(window.pako);
    s.onerror = () => { _pakoPromise = null; rej(new Error('pako')); };
    document.head.appendChild(s);
  });
  return _pakoPromise;
}
/* یک URL را می‌گیرد و JSONِ لاتی برمی‌گرداند. اگر دو بایتِ اول 1f 8b باشد یعنی gzip است و با
   pako باز می‌شود؛ وگرنه مستقیم JSON است. پس هم .json (ازپیش‌بازشده) و هم .tgs (خام) کار می‌کند. */
async function fetchLottieJson(url) {
  /* آیتم ۴ (دستهٔ بیست‌ویکم): «هنگ و کندی». اگر dl یا پروکسی کند باشد، fetch می‌توانست بدونِ
     timeout معلق بماند و مصرف‌کنندهٔ آن (گیفت/استیکر) برای همیشه اموجی می‌ماند. AbortController
     ۱۵ ثانیه‌ای آن را آزاد می‌کند تا playGiftAnim بتواند صفش را ادامه دهد. */
  let _ctl = null;
  try { if (typeof AbortController === 'function') _ctl = new AbortController(); } catch (_e) {}
  const _to = _ctl ? setTimeout(() => { try { _ctl.abort(); } catch (_e) {} }, 15000) : null;
  let r;
  try {
    r = await fetch(url, _ctl ? { signal: _ctl.signal } : undefined);
  } finally { if (_to) clearTimeout(_to); }
  if (!r.ok) throw new Error('http ' + r.status);
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    const pako = await loadPako();
    return JSON.parse(pako.inflate(buf, { to: 'string' }));
  }
  return JSON.parse(new TextDecoder('utf-8').decode(buf));
}
/* آیتم ۷ (دستهٔ چهاردهم): «در نمایشِ گیفتِ متحرک فقط همان گیفت دیده شود، گیفتِ تکراری یا PNGِ
   آن پشتش نباشد». آرتِ ثابتِ متناظر با یک انیمیشن را برمی‌گرداند تا وقتی لاتی واقعاً لود شد
   پنهان و هنگامِ توقف بازگردانده شود. سه بافت: (۱) بندانگشتی که png/اموجی فرزندِ خودِ .gt اند؛
   (۲) نمای جزئیات (gv-anim) و (۳) پیش‌نمایشِ ارسال (gs-anim) که png/اموجی هم‌نیای box (فرزندِ
   والد) اند. والدِ هر سه فقط یک گیفت را نگه می‌دارد، پس جست‌وجوی والد آرتِ گیفتِ دیگری را لمس
   نمی‌کند. */
function _giftStaticArt(box) {
  const out = [];
  if (!box) return out;
  const img = box.querySelector && box.querySelector('img'); if (img) out.push(img);
  const em = box.querySelector && box.querySelector('.gt-em'); if (em) out.push(em);
  const p = box.parentNode;
  if (p && p.querySelectorAll) {
    const sib = p.querySelectorAll('.gv-png, .gv2-emoji, .gs-art-png, .gs-art-em');
    for (let i = 0; i < sib.length; i++) out.push(sib[i]);
  }
  return out;
}
function stopGiftAnim(box) {
  if (!box) return;
  // آرتِ ثابتی که هنگامِ لودِ لاتی پنهان شده بود دقیقاً به displayِ قبلی‌اش برمی‌گردد (نه صرفاً
  // خالی) تا مثلاً gv-png که از اول display:none بود دوباره none بماند، نه یک تصویرِ بی‌src.
  if (box._giftArtHidden) {
    for (let i = 0; i < box._giftArtHidden.length; i++) {
      const o = box._giftArtHidden[i];
      try { o[0].style.display = o[1]; } catch (_e) {}
    }
    box._giftArtHidden = null;
  }
  if (box._anim) { try { box._anim.destroy(); } catch (_e) {} box._anim = null; _animLiveSet(box, -1); _animQueuePump(); }
  // فقط holderِ لاتی برداشته می‌شود، نه کلِ box — تا png/اموجیِ زیرش به‌عنوان fallback بماند
  // (هنگام رسیدن به سقفِ هم‌زمانی یا خارج‌شدن از دید، همان png ثابت دیده شود، نه یک جعبهٔ خالی).
  if (box._animHolder) { try { box._animHolder.remove(); } catch (_e) {} box._animHolder = null; }
  if (_giftIO) { try { _giftIO.unobserve(box); } catch (_e) {} }
  /* استیکرهای TGS هم از observerِ اختصاصیِ _stkIO بیرون می‌آیند تا حبابِ حذف‌شده رصدِ اضافی جمع
     نکند. هندلرِ _stkIO در مسیرِ «خارج از دید» خودش بلافاصله دوباره observe می‌کند، پس این unobserve
     فقط روی مسیرِ واقعیِ حذف (stopGiftsIn / renderMessages) اثرِ «رهاکردن» دارد. */
  if (typeof _stkIO !== 'undefined' && _stkIO) { try { _stkIO.unobserve(box); } catch (_e) {} }
  _animBoxes.delete(box);
  box.removeAttribute('data-anim');
}
/* همهٔ لاتی‌های زیرِ یک ریشه را متوقف می‌کند؛ پیش از بازنویسیِ innerHTMLِ اوربیت صدا می‌شود تا
   نمونه‌های جداشده از DOM همچنان rAF نزنند و _lottieLive نشت نکند (لاتیِ detach‌شده خودش نمی‌ایستد). */
function stopGiftsIn(root) {
  if (!root || !root.querySelectorAll) return;
  const bs = root.querySelectorAll('.gt, .gv-anim, .sticker-anim');
  for (let i = 0; i < bs.length; i++) stopGiftAnim(bs[i]);
}
/* url معمولاً anim (json) است؛ tgsFallback اگر داده شود، وقتی json نبود امتحان می‌شود.
   کلید کش همان url است، پس اگر یک‌بار از راهِ tgs هم آمده باشد دفعهٔ بعد دوباره fetch نمی‌شود. */
/* کشِ دادهٔ انیمیشن: گیفت‌ها و استیکرها جدا نگه داشته می‌شوند تا یک قفسهٔ شلوغ، استیکرهای
   چت را بیرون نیندازد. اندازه‌ها بزرگ‌تر از ۸ شد تا هنگامِ ورود به چتِ پُر استیکر/گیفت،
   دادهٔ تازه‌گرفته‌شده بلافاصله حذف نشود و دوباره fetch نشود (همین تکرارِ fetch یکی از
   دلایلِ کندی بود). */
const _stkAnimData = {};
function _animCacheGet(sticker, url) {
  const c = sticker ? _stkAnimData : _giftAnimData;
  return c[url];
}
function _animCacheSet(sticker, url, data) {
  const c = sticker ? _stkAnimData : _giftAnimData;
  const cap = sticker ? 20 : 16;
  const keys = Object.keys(c);
  if (keys.length >= cap) delete c[keys[0]];
  c[url] = data;
}
/* آیتمِ استیکر (دستهٔ بیست‌ودوم): وقتی لاتیِ یک استیکرِ tgs بالاخره نیامد، به‌جای اموجیِ ابدی
   یک <img> با پسوندِ تصویریِ همان نام می‌گذاریم تا حداقل یک تصویرِ ثابت مثلِ استیکرِ webp
   دیده شود. مسیرهایی را به‌ترتیب امتحان می‌کنیم و اگر هیچ‌کدام نبود اموجیِ قبلی می‌ماند —
   یعنی رفتارِ قبلی، فقط با یک fallbackِ بهتر. */
function _stickerStaticFallback(box, tgsUrl) {
  if (!box) return;
  const base = String(tgsUrl || '').replace(/\.tgs(\?.*)?$/i, '');
  if (!base) return;
  const tryExt = ['webp', 'png', 'gif', 'jpg'];
  const img = document.createElement('img');
  img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
  img.style.cssText = 'width:100%;height:100%;object-fit:contain;display:block';
  let i = 0;
  const next = () => { if (i < tryExt.length) { img.src = base + '.' + tryExt[i++]; } };
  img.onerror = () => { if (i < tryExt.length) next(); else { try { img.remove(); } catch (_e) {} } };
  img.onload = () => { try { const em = box.querySelector('.gt-em'); if (em) em.style.display = 'none'; } catch (_e) {} };
  try { box.appendChild(img); } catch (_e) {}
  next();
}
async function playGiftAnim(box, url, tgsFallback) {
  if (!box || !url) return;
  const _sticker = _animIsSticker(box);
  if (box.getAttribute('data-anim') === url && box._anim) return;
  /* به‌جای رهاسازیِ بی‌صدا روی سقف، در صف می‌نشانیم تا با آزادشدنِ اسلات دوباره نامزد شود.
     این همان چیزی است که قبلاً باعث «همیشه اموجی» می‌شد. */
  if (_animLive(box) >= _animCap(box)) { _animQueuePush(box); return; }
  try {
    const lot = await loadLottie();
    let data = _animCacheGet(_sticker, url);
    if (!data) {
      try { data = await fetchLottieJson(url); }
      catch (e) {
        // json نبود (روی CDN فقط .tgs آپلود شده)؛ خودِ فایلِ tgs را باز می‌کنیم.
        if (tgsFallback && tgsFallback !== url) {
          try { data = await fetchLottieJson(tgsFallback); } catch (_e3) { data = null; }
        }
      }
      /* شکستِ fetch (شبکه/۴۰۴/timeout) نباید دائمی باشد — کمی صبر و دوباره در صف، چون
         ممکن است همان لحظه ده‌ها درخواست به پروکسی رفته باشد و یکی رد شده باشد.
         آیتمِ استیکر (دستهٔ بیست‌ودوم): «TGS مثل WEBP کار کند». اگر بعد از چند تلاش هنوز
         نیامد، برای استیکر به‌جای اموجیِ ابدی یک پیش‌نمایشِ ثابت (همان نام با پسوندِ تصویری)
         می‌گذاریم تا مثلِ استیکرِ webp یک تصویر دیده شود نه فقط 😊. */
      if (!data) {
        box._animRetries = (box._animRetries || 0) + 1;
        if (box._animRetries > 3 && _sticker) { _stickerStaticFallback(box, url); return; }
        _animQueuePush(box); setTimeout(_animQueuePump, 1500); return;
      }
      _animCacheSet(_sticker, url, data);
    }
    // ممکن است در این فاصله کاربر دیالوگ را بسته یا گیفت دیگری را انتخاب کرده باشد.
    if (!box.isConnected) return;
    if (_animLive(box) >= _animCap(box)) { _animQueuePush(box); return; }  // سقف در فاصلهٔ await پر شده
    if (box.getAttribute('data-anim') === url && box._anim) return;
    stopGiftAnim(box);
    // لاتی داخلِ یک holderِ مطلق روی png ساخته می‌شود تا خودِ png دست‌نخورده زیرش بماند.
    const holder = document.createElement('span');
    holder.className = 'gt-anim';
    try { const cs = getComputedStyle(box); if (!cs || cs.position === 'static') box.style.position = 'relative'; } catch (_e) { box.style.position = 'relative'; }
    box.appendChild(holder);
    box._animHolder = holder;
    box.setAttribute('data-anim', url);
    box._anim = lot.loadAnimation({
      container: holder, renderer: 'svg', loop: true, autoplay: true, animationData: data,
      rendererSettings: { progressiveLoad: true }
    });
    try { if (box._anim && box._anim.setSubframe) box._anim.setSubframe(false); } catch (_e) {}
    /* آیتم ۷ (دستهٔ چهاردهم): فقط «بعدِ لودِ موفقِ» لاتی آرتِ ثابت (png/اموجی) پنهان می‌شود تا
       «فقط خودِ گیفتِ متحرک» دیده شود و png/اموجی از لای انیمیشنِ شفاف پیدا نباشد. چون این در
       کال‌بکِ DOMLoaded است، اگر انیمیشن نیاید (سقفِ هم‌زمانی، خارجِ دید، یا خطا) هرگز اجرا
       نمی‌شود و همان png/اموجی به‌عنوان fallback می‌ماند. thisAnim را می‌سنجیم تا اگر بین‌راه
       متوقف/جایگزین شد آرتِ نمونهٔ تازه را دستکاری نکنیم. */
    const thisAnim = box._anim;
    try {
      box._anim.addEventListener('DOMLoaded', function () {
        if (box._anim !== thisAnim) return;
        const arts = _giftStaticArt(box);
        box._giftArtHidden = arts.map(function (el) { const prev = el.style.display; el.style.display = 'none'; return [el, prev]; });
      });
    } catch (_e) {}
    _animLiveSet(box, +1);
    _animBoxes.add(box);
    // یک نمونهٔ تازه ساخته شد؛ اگر صفی جمع شده، صبر می‌کنیم تا rAF بعدی تا فریم قفل نشود.
    if (_animQueue.length) setTimeout(_animQueuePump, 0);
  } catch (_e) { /* انیمیشن نیامد؛ png و اموجی زیرش سر جای خود هستند */ }
}

async function loadGiftCatalog() {
  if (!authToken) return;
  try {
    const r = await fetch('/api/gifts/catalog', { headers: { Authorization: 'Bearer ' + authToken } });
    const d = await r.json();
    if (d.success && Array.isArray(d.gifts)) {
      _giftCatalog = d.gifts;
      if (Array.isArray(d.categories)) _giftCats = d.categories;
      if (d.resaleRate) _giftResaleRate = d.resaleRate;
      _giftShopEnabled = d.giftShopEnabled === true;
      /* اگر تنظیماتِ زنده هنوز نرسیده باشد، همین پاسخِ کاتالوگ وضعیت را مشخص می‌کند؛ اگر رسیده
         باشد اولویت با _setting_giftShopEnabled است تا تغییرِ زنده بلافاصله اثر کند. */
      if (typeof window._setting_giftShopEnabled !== 'boolean') window._setting_giftShopEnabled = _giftShopEnabled;
      return true;
    }
  } catch (_e) {}
}

/* پیش‌نمایش یک گیفت به‌صورت png با برگشت به اموجی. سه جا از همین استفاده می‌کنند (فروشگاه،
   دیالوگ انتخاب، قفسه‌ی پروفایل) تا اگر فایلی در public/nft نبود، همه‌جا یک‌شکل رفتار کند. */
function giftThumbHtml(g, cls) {
  /* آیتم ۷ (دستهٔ چهاردهم): «اموجیِ 🎁 پشتِ گیفت‌ها را حذف کن». پیش‌تر اموجی همیشه زیرِ png
     می‌نشست و چون آرتِ گیفت شفافیت دارد، از لای آن پیدا بود و مثلِ یک گیفتِ دومِ پشتی دیده
     می‌شد. حالا png اول می‌آید و اموجی بعدش؛ قانونِ سلکتورِ خواهریِ «.gt > img ~ .gt-em» در
     style.css اموجی را تا وقتی png هست پنهان می‌کند. اگر png نبود، یا لود نشد (onerror آن را
     remove می‌کند)، آن سلکتور دیگر match نمی‌شود و اموجی به‌عنوان fallback برمی‌گردد — پس هیچ
     کادری خالی نمی‌ماند و در حالتِ عادی هیچ 🎁ای پشتِ گیفت دیده نمی‌شود. */
  const em = `<span class="gt-em">${g.emoji || '🎁'}</span>`;
  if (!g.png) return `<span class="${cls || 'gt'}">${em}</span>`;
  return `<span class="${cls || 'gt'}"><img src="${escapeAttr(g.png)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">${em}</span>`;
}
/* دستهٔ نهم: «گیفت‌های دور پروفایل هم متحرک باشند اگر توی تنظیمات انیمیشن فعال بود». تنها
   نشانگرِ انیمیشنِ کاربر همان حالتِ کم‌مصرف (lite) است که وارونه است: روشن‌بودنش یعنی انیمیشن
   خاموش. آیتم ۴ (دستهٔ سیزدهم): برای روان‌ماندن روی WebViewِ قدیمی فقط ۳ گیفتِ اولِ اوربیت
   نامزدِ انیمیشن می‌شوند (بقیه png ثابت) و به‌جای پخشِ فوری، از راهِ observeGiftAnim نزدِ
   IntersectionObserver ثبت می‌شوند تا فقط وقتی روی صفحه‌اند پخش شوند. */
function animateGiftOrbit(orbitEl, gifts) {
  /* آیتم ۳ (دستهٔ پانزدهم): «متحرک بودن گیفت‌ها ... به صورت پیشفرض خاموش باشه ولی اگه کاربر فعال کرد».
     تا این batch اوربیت فقط با حالتِ کم‌مصرف (lite) گِیت می‌شد؛ حالا علاوه بر آن گزینهٔ اختصاصیِ giftanim
     (پیش‌فرض خاموش) هم باید روشن باشد، وگرنه گیفت‌ها png ثابت می‌مانند. */
  if (!orbitEl || (typeof gamePref === 'function' && (gamePref('lite') || !gamePref('giftanim')))) return;
  /* آیتم ۷ (دستهٔ نوزدهم): سقفِ اوربیت از ۳ به ۶ رفت تا هر شش جای دورِ پروفایل متحرک شوند.
     هر دکمه از راهِ data-gidx به گیفتِ واقعی در آرایهٔ کامل نگاشت می‌شود (نه یک آرایهٔ فیلترشدهٔ
     جدا) تا وقتی روی پروفایلِ خودم گیفتِ پنهانِ کم‌رنگ هم در اوربیت هست، ترتیبِ دکمه و گیفت
     به‌هم نریزد. گیفتِ پنهان (dimmed) عمداً متحرک نمی‌شود تا اسلاتِ هم‌زمانی صرفِ گیفت‌های
     دیده‌شونده شود. */
  const btns = orbitEl.querySelectorAll('.pfo');
  for (let i = 0; i < btns.length && i < 6; i++) {
    const gi = parseInt(btns[i].getAttribute('data-gidx'), 10);
    const g = gifts[gi];
    if (!g || g.hidden) continue;
    // مثل openGiftView: اگر مسیرِ .json نبود از خودِ .tgs (که pako بازش می‌کند) استفاده شود،
    // تا گیفت‌های دورِ پروفایل که فقط .tgs روی dl دارند هم متحرک شوند.
    const av = g.anim || g.tgs;
    if (!av) continue;
    const box = btns[i].querySelector('.gt');
    if (box) observeGiftAnim(box, av, g.tgs);
  }
}
function faNum(n) { return Number(n || 0).toLocaleString('fa-IR'); }

/* آیتم ۳ (دستهٔ چهارم): «چیدمان پروفایل رو هم طبق این دوتا عکسی که برات میفرستم بزن
   دقیقا همینجوری همچنین پس زمینه های گیفت ها هم مثل عکس باشه». در تصویر مرجع هر کارت
   پس‌زمینهٔ رنگیِ خودش را دارد با یک نقش‌مایهٔ تکرارشوندهٔ کمرنگ، روبانِ کجِ شماره در
   گوشهٔ راستِ بالا، و برای آگهیِ باز روبانِ سبزِ «برای فروش» به‌همراه قرصِ قیمت پایین.
   یک تابع برای هر دو قفسه (پروفایلِ خودم و پروفایلِ دیگران) تا دو زبانِ متفاوتِ قبلی -
   آن یکی فقط اموجی داشت و این یکی png - بالاخره یکسان شوند. src فقط برای سنجاق لازم
   است: همان آرایه‌ای که کارت از آن آمده باید پس از POST دوباره رندر شود. */
function giftCardHtml(g, idx, src, isOwner) {
  const rar = g.rarity || 'common';
  const sale = !!g.listingId;
  const openFn = src === 'my' ? 'openMyGift' : 'openProfileGift';
  /* نقش‌مایه از خودِ pngِ گیفت؛ تکرار و شفافیتِ کم در CSS می‌آید نه اینجا، چون یک کارت
     ممکن است در حالتِ روز و شب دیده شود. url() را با &quot; می‌بندیم و escapeAttr هر دو
     نقل‌قول را می‌شکند، پس نامِ فایل با ' یا " هر دو امن است. */
  /* آیتم کالکتیبل (دستهٔ ششم): اگر این نسخه پس‌زمینه/نمادِ تلگرامی دارد، نقش‌مایه از نمادِ
     واقعی ساخته می‌شود (نه png گیفت) و گرادیانِ رنگِ واقعی روی کارت می‌نشیند. وگرنه به png و
     رنگِ کمیابی برمی‌گردد. */
  const col = g.collect || null;
  const wmUrl = (col && col.sym && col.sym.url) ? col.sym.url : g.png;
  const wm = wmUrl
    ? `<span class="dp-gift-wm${col && col.sym ? ' sym' : ''}" style="background-image:url(&quot;${escapeAttr(wmUrl)}&quot;)"></span>`
    : '';
  const bgStyle = (col && col.bg)
    ? ` style="background:radial-gradient(circle at 50% 34%,${col.bg.c},${col.bg.e});--gr-a:${col.bg.c};--gr-b:${col.bg.e}"`
    : '';
  const rib = sale
    ? `<span class="dp-gift-rib sale">برای فروش</span>`
    : `<span class="dp-gift-rib">#${faNum(g.serial || 1)}</span>`;
  /* سنجاق فقط برای صاحب و فقط روی فروخته‌نشده - همان gate که /api/gifts/:id/pin دارد.
     یک <span> با stopPropagation است نه <button>، چون دکمهٔ تودرتو در HTML نامعتبر است
     و وبویو اندروید رویش غیرقابل پیش‌بینی رفتار می‌کند. */
  const pin = (isOwner && !g.sold)
    ? `<span class="dp-gift-pin${g.pinned ? ' on' : ''}" role="button" tabindex="0" onclick="event.stopPropagation();toggleGiftPin(${idx},'${src}')" onkeydown="if(event.key==='Enter'){event.stopPropagation();toggleGiftPin(${idx},'${src}')}" title="${g.pinned ? 'برداشتن سنجاق' : 'سنجاق کردن'}">${svgIcon('pin', 13)}</span>`
    : '';
  const price = sale ? `<span class="dp-gift-price">★ ${faNum(g.listPrice)}</span>` : '';
  return `<button type="button" class="dp-gift rar-${rar}${col && col.bg ? ' col' : ''}${g.hidden ? ' hid' : ''}${g.nft ? ' nft' : ''}${sale ? ' sale' : ''}${g.pinned ? ' pinned' : ''}" data-gidx="${idx}" onclick="${openFn}(${idx})" title="${escapeAttr(g.title)}"${bgStyle}>
        ${wm}${rib}${pin}
        <span class="dp-gift-art">${giftThumbHtml(g, 'gt')}</span>
        <span class="dp-gift-name">${escapeHtml(g.title || '')}</span>
        ${price}
      </button>`;
}
window.giftCardHtml = giftCardHtml;

/* سنجاق / برداشتنِ سنجاق. سقف سمت سرور است (GIFT_PIN_MAX) و پاسخِ ناموفق با toast به
   کاربر می‌رسد؛ «حتماً موفق شد» فرض نمی‌شود - همان باگی که آیتم ۱۰ در لایکِ بلکپست
   داشت. وضعیت از سرور برمی‌گردد، پس یک fetch دوباره لازم است نه جابه‌جاییِ محلیِ
   آرایه: ترتیبِ قفسه (pinned DESC) باید برای بینندهٔ دیگر هم همان باشد. */
window.toggleGiftPin = async (idx, src) => {
  const list = src === 'my' ? _myGifts : _profileGifts;
  const g = list && list[idx];
  if (!g || !g.id || !authToken) return;
  try {
    const r = await fetch('/api/gifts/' + encodeURIComponent(g.id) + '/pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ pinned: !g.pinned })
    });
    const d = await r.json();
    if (!d || !d.success) return toast((d && d.error) || 'تغییر ناموفق بود', 'error');
    g.pinned = !!d.pinned;
    toast(g.pinned ? 'هدیه سنجاق شد' : 'سنجاق برداشته شد');
    if (src === 'my') await loadMyGifts();
    else if (_viewingProfileOf) await loadProfileGifts(_viewingProfileOf);
  } catch (_e) { toast('خطای شبکه', 'error'); }
};
/* دو بخش فروشگاه گیفت: فروشگاه رسمی و بازار کاربران. یک تابع می‌سازدش تا در هر دو حالت
   دقیقاً یک‌شکل باشد و جابه‌جایی بین‌شان تکان نخورد. */
function nftModesHtml(mode) {
  return `<div class="nft-modes">
      <button type="button" class="nft-mode ${mode === 'market' ? '' : 'on'}" onclick="setGiftShopMode('shop')">فروشگاه</button>
      <button type="button" class="nft-mode ${mode === 'market' ? 'on' : ''}" onclick="setGiftShopMode('market')">بازار کاربران</button>
    </div>`;
}

/* آیتم ۳: فروشگاه گیفت NFT. کارت‌ها png هستند (سریع و کم‌حجم) و انیمیشن tgs در پیش‌نمایش
   دیالوگ انتخاب پخش می‌شود. بالای شبکه دو بخش هست: فروشگاه رسمی و بازار کاربران — چون خواسته
   «سیستم خرید و فروش گیفت» است و فروش کاربر به کاربر جای خودش را لازم دارد. */
let _giftShopLoad = null, _giftShopReady = false;
function renderGiftShop() {
  const grid = $('shop-grid');
  if (!grid || !isShopTabOpen('gift')) return;
  grid.classList.add('nft-shop-grid');
  if (_giftShopMode === 'market') return renderNftMarket();
  if (!_giftShopReady && !_giftCatalog.length) {
    grid.innerHTML = nftModesHtml('shop') + '<div class="shop-empty">در حال بارگذاری هدیه‌ها…</div>';
    if (!_giftShopLoad) _giftShopLoad = loadGiftCatalog().then(ok => {
      _giftShopLoad = null;
      _giftShopReady = !!ok;
      if (!isShopTabOpen('gift') || _giftShopMode !== 'shop') return;
      if (ok) renderGiftShop();
      else grid.innerHTML = nftModesHtml('shop') + '<button type="button" class="shop-empty" onclick="renderGiftShop()">گیفت‌ها در دسترس نیستند؛ دوباره تلاش کن</button>';
    });
    return;
  }
  /* آیتم ۸ (دستهٔ چهاردهم): «تبِ اورجینال را از فروشگاهِ گیفتِ بازی حذف کن».
     دستهٔ جدید: فیلتر برداشته شد — کاربر خواست همهٔ گیفت‌ها (models + originals) در فروشگاه دیده شوند. */
  const cats = (_giftCats.length ? _giftCats : []);
  const chips = cats.filter(c => _giftCatalog.some(g => g.category === c.key));
  const head = giftShopOffBanner() + `
    <div class="nft-head">
      ${nftModesHtml('shop')}
      ${chips.length > 1 ? `<div class="nft-chips">
        <button type="button" class="nft-chip ${_giftCatFilter ? '' : 'on'}" onclick="setGiftCat('')">همه</button>
        ${chips.map(c => `<button type="button" class="nft-chip ${_giftCatFilter === c.key ? 'on' : ''}" onclick="setGiftCat('${c.key}')">${escapeHtml(c.title)}</button>`).join('')}
      </div>` : ''}
      <input id="gift-shop-search" type="search" class="gift-search" autocomplete="off" placeholder="جستجوی نام گیفت…" oninput="onGiftShopSearch(this.value)">
    </div>`;
  grid.classList.add('nft-shop-grid');
  grid.innerHTML = head + `<div class="nft-grid" id="nft-grid-box">${giftShopCards()}</div>`;
  const _sb = $('gift-shop-search'); if (_sb) _sb.value = _giftShopSearch;
}
/* آیتم ۳ (دستهٔ سیزدهم): کارت‌های فروشگاه جدا شد تا جستجو فقط همین بخش را بازآرایی کند و
   فوکوسِ ورودیِ سرچ با هر کلید نپرد. */
function giftShopCards() {
  /* دستهٔ جدید: فیلترِ اورجینال برداشته شد — همهٔ گیفت‌ها (models + originals) در فروشگاه دیده می‌شوند. */
  let list = (_giftCatFilter ? _giftCatalog.filter(g => g.category === _giftCatFilter) : _giftCatalog);
  if (_shopGiftRarity !== 'all') list = list.filter(g => g.rarity === _shopGiftRarity);
  const nq = giftNorm(_giftShopSearch);
  if (nq) list = list.filter(g => giftNorm(g.title).indexOf(nq) !== -1);
  const _shopOff = !giftShopOpen();
  const cards = list.map(g => `
    <div class="shop-item gift-item nft-card rar-${escapeAttr(g.rarity)}${_shopOff ? ' shop-off' : ''}" data-rarity="${escapeAttr(g.rarity)}">
      <span class="nft-code">کد ${faNum(g.code)}</span>
      <button type="button" class="art gift-art nft-art" data-gift="${escapeAttr(g.id)}" onclick="openGiftSend('',this.dataset.gift)" aria-label="نمایش ${escapeAttr(g.title)}">${giftThumbHtml(g, 'gt')}</button>
      <div class="title">${escapeHtml(g.title)}</div>
      <div class="gift-rar">${GIFT_RARITY[g.rarity] || ''}</div>
      <button class="price-btn${_shopOff ? ' is-off' : ''}" data-gift="${escapeAttr(g.id)}"${_shopOff ? ' disabled' : ''} onclick="openGiftSend('',this.dataset.gift)">${_shopOff ? 'غیرفعال' : faNum(g.priceCoins || g.price) + ' <img src="/cdn/coin.png" class="coin-ic-sm" alt="بلک کوین" onerror="this.outerHTML=\'🪙\'">'}</button>
      ${g.priceRial > 0 ? `<div class="nft-rial">${faNum(g.priceRial)} ریال</div>` : ''}
    </div>`).join('');
  return cards || '<div class="shop-empty">گیفتی پیدا نشد</div>';
}
window.onGiftShopSearch = v => {
  _giftShopSearch = v || '';
  const box = document.getElementById('nft-grid-box');
  if (box) box.innerHTML = giftShopCards();
};
window.setGiftCat = k => { _giftCatFilter = k || ''; renderGiftShop(); };
window.setGiftShopMode = m => {
  _giftShopMode = m === 'market' ? 'market' : 'shop';
  renderGiftShop();
};

// ----- Send dialog -----
// Opened either from the shop (with a gift preselected) or from a profile shelf (with the
// recipient preselected). Whichever half is known is filled in, the other is left to choose.
window.openGiftSend = (username, giftId) => {
  if (!currentUser) return;
  if (!giftShopOpen()) return toast('فروشگاه گیفت موقتاً غیرفعال است؛ خرید تا اطلاع ثانوی ممکن نیست', 'error');
  /* آیتم (دستهٔ ششم): «خرید و فروش کار نمی‌کند» بیشتر از این می‌آمد که گیرنده خالی می‌ماند و
     confirmGiftSend با «نام کاربری گیرنده را وارد کنید» متوقف می‌شد. حالا از فروشگاه پیش‌فرضِ
     گیرنده «خودم» است (خریدِ گیفت برای خود، که سرور می‌پذیرد)، و از پروفایلِ کسِ دیگر همان کاربر.
     پس یک خریدِ ساده یک‌ضربه‌ای است و کاربر مجبور نیست نام کاربری‌ای حدس بزند. */
  const to = username || (_viewingProfileOf && _viewingProfileOf !== currentUser.username
    ? _viewingProfileOf : currentUser.username);
  const inp = $('gs-to');
  if (inp) inp.value = to;
  const msg = $('gs-msg');
  if (msg) msg.value = '';
  _gsPick = giftId || null;
  $('gift-send-dialog').classList.add('active');
  renderGiftPicker();
  if (!_giftCatalog.length) loadGiftCatalog().then(renderGiftPicker);
};
window.closeGiftSend = () => {
  $('gift-send-dialog').classList.remove('active');
  stopGiftAnim($('gs-anim'));   // انیمیشن پس‌زمینه پس از بستن دیالوگ نباید بچرخد
};

function renderGiftPicker() {
  const grid = $('gs-grid');
  if (!grid) return;
  if (!_giftCatalog.length) { grid.innerHTML = '<div class="shop-empty">در حال بارگذاری…</div>'; return; }
  /* آیتم ۳ (دستهٔ سیزدهم): ورودیِ جستجوی نام یک‌بار بالای گرید ساخته می‌شود (نه داخلِ gs-grid
     که هر بار بازنویسی می‌شود) تا با هر کلید فوکوس نپرد؛ فقط کاشی‌ها بازآرایی می‌شوند. */
  if (grid.parentNode && !$('gs-search')) {
    const sb = document.createElement('input');
    sb.id = 'gs-search'; sb.type = 'search'; sb.className = 'gift-search';
    sb.placeholder = 'جستجوی نام گیفت…'; sb.setAttribute('autocomplete', 'off');
    sb.value = _gsSearch;
    sb.oninput = function () { _gsSearch = this.value || ''; renderGiftPickerTiles(); };
    grid.parentNode.insertBefore(sb, grid);
  }
  renderGiftPickerTiles();
}
function renderGiftPickerTiles() {
  const grid = $('gs-grid');
  if (!grid) return;
  const nq = giftNorm(_gsSearch);
  const list = nq ? _giftCatalog.filter(g => giftNorm(g.title).indexOf(nq) !== -1) : _giftCatalog;
  grid.innerHTML = list.map(g => `
    <button type="button" class="gs-tile rar-${g.rarity} ${_gsPick === g.id ? 'on' : ''}" onclick="pickGift('${g.id}')">
      ${giftThumbHtml(g, 'gs-emoji')}
      <span class="gs-name">${escapeHtml(g.title)}</span>
      <span class="gs-price">${faNum(g.priceCoins || g.price)}</span>
    </button>`).join('') || '<div class="shop-empty">گیفتی پیدا نشد</div>';
  updateGiftTotal();
}
window.pickGift = id => { _gsPick = id; renderGiftPicker(); };

function updateGiftTotal() {
  const g = _giftCatalog.find(x => x.id === _gsPick);
  const sub = $('gs-sub'), tot = $('gs-total'), btn = $('gs-confirm');
  const prev = $('gs-preview'), rial = $('gs-rial');
  const coins = (currentUser && currentUser.coins) || 0;
  if (!g) {
    if (sub) sub.textContent = 'هدیه را انتخاب کنید';
    if (tot) tot.innerHTML = `موجودی شما: <b>${faNum(coins)}</b> بلک کوین`;
    if (btn) btn.disabled = true;
    if (prev) prev.style.display = 'none';
    if (rial) rial.style.display = 'none';
    stopGiftAnim($('gs-anim'));
    return;
  }
  if (sub) sub.textContent = g.title;
  /* آیتم ۳: png فوراً دیده می‌شود و انیمیشن tgs وقتی رسید روی آن می‌نشیند — یعنی کاربر هیچ‌وقت
     یک کادر خالی نمی‌بیند، حتی روی اینترنت کند. */
  if (prev) {
    prev.style.display = '';
    const em = $('gs-art-em'), png = $('gs-art-png');
    if (em) em.textContent = g.emoji || '🎁';
    if (png) {
      if (g.png) { png.src = g.png; png.style.display = ''; png.onerror = () => { png.style.display = 'none'; }; }
      else png.style.display = 'none';
    }
    const art = $('gs-art');
    if (art) art.setAttribute('data-rar', g.rarity || 'common');
    const nm = $('gs-art-name'), rr = $('gs-art-rar'), cd = $('gs-art-code');
    if (nm) nm.textContent = g.title || '';
    if (rr) { rr.textContent = GIFT_RARITY[g.rarity] || ''; rr.setAttribute('data-rar', g.rarity || 'common'); }
    if (cd) cd.textContent = g.categoryTitle ? g.categoryTitle + ' · کد ' + faNum(g.code) : '';
    if (g.anim) playGiftAnim($('gs-anim'), g.anim, g.tgs); else stopGiftAnim($('gs-anim'));
  }
  const price = g.priceCoins || g.price || 0;
  const short = coins < price;
  if (tot) tot.innerHTML = `قیمت: <b>${faNum(price)}</b> بلک کوین · موجودی شما: <b class="${short ? 'gs-short' : ''}">${faNum(coins)}</b>`;
  if (btn) btn.disabled = false;
  if (rial) {
    if (g.priceRial > 0) { rial.style.display = ''; rial.textContent = 'خرید با پرداخت ریالی · ' + faNum(g.priceRial) + ' ریال'; }
    else rial.style.display = 'none';
  }
}

/* آیتم ۸: پرداخت ریالی. سرور یک «قصد خرید» می‌سازد و نشانی درگاه را برمی‌گرداند؛ برگشت از
   درگاه روی همان قصد انجام می‌شود، پس اگر کاربر وسط کار پنجره را ببندد چیزی نصفه‌کاره
   نمی‌ماند و گیفت هم دوباره ساخته نمی‌شود. */
window.buyGiftWithRial = async () => {
  if (!giftShopOpen()) return toast('فروشگاه گیفت موقتاً غیرفعال است؛ خرید تا اطلاع ثانوی ممکن نیست', 'error');
  const g = _giftCatalog.find(x => x.id === _gsPick);
  if (!g) return toast('یک هدیه انتخاب کنید', 'error');
  const to = (($('gs-to') && $('gs-to').value) || '').trim().replace(/^@/, '');
  if (!to) return toast('نام کاربری گیرنده را وارد کنید', 'error');
  const msg = (($('gs-msg') && $('gs-msg').value) || '').trim();
  const ok = await customConfirm({
    title: 'پرداخت ریالی',
    message: `${g.title} برای «${to}» با پرداخت ${faNum(g.priceRial)} ریال از درگاه زرین‌پال خریداری شود؟`,
    confirmText: 'رفتن به درگاه', icon: 'coin', iconClass: 'gold', confirmClass: 'green'
  });
  if (!ok) return;
  const btn = $('gs-rial');
  if (btn) btn.disabled = true;
  try {
    const r = await fetch('/api/nft/pay/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ giftKey: g.id, toUsername: to, message: msg })
    });
    const d = await r.json();
    if (!d.success || !d.url) { if (btn) btn.disabled = false; return toast(d.error || 'اتصال به درگاه ناموفق بود', 'error'); }
    location.href = d.url;
  } catch (_e) { if (btn) btn.disabled = false; toast('خطای شبکه', 'error'); }
};

window.confirmGiftSend = async () => {
  if (!giftShopOpen()) return toast('فروشگاه گیفت موقتاً غیرفعال است؛ خرید تا اطلاع ثانوی ممکن نیست', 'error');
  const to = ($('gs-to').value || '').trim().replace(/^@/, '');
  if (!to) return toast('نام کاربری گیرنده را وارد کنید', 'error');
  if (!_gsPick) return toast('یک هدیه انتخاب کنید', 'error');
  const g = _giftCatalog.find(x => x.id === _gsPick);
  const _keepMsg = (($('gs-msg') && $('gs-msg').value) || '').trim();
  const _keepPick = _gsPick;
  closeGiftSend();
  const ok = await customConfirm({
    title: 'ارسال هدیه',
    message: `${g ? g.title : 'هدیه'} برای «${to}» ارسال شود؟ ${g ? faNum(g.priceCoins || g.price) + ' بلک کوین' : ''} از موجودی شما کم می‌شود.`,
    confirmText: 'ارسال',
    icon: 'gift', iconClass: 'gold', confirmClass: 'primary'
  });
  if (!ok) {
    // انصراف: دیالوگ با همان ورودی‌ها برمی‌گردد.
    openGiftSend(to, _keepPick);
    const back = $('gs-msg');
    if (back) back.value = _keepMsg;
    return;
  }
  const btn = $('gs-confirm');
  if (btn) btn.disabled = true;
  try {
    const r = await fetch('/api/gifts/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ toUsername: to, giftId: _keepPick, message: _keepMsg })
    });
    const d = await r.json();
    if (!d.success) { if (btn) btn.disabled = false; return toast(d.error || 'ارسال هدیه ناموفق بود', 'error'); }
    if (currentUser && typeof d.coins === 'number') { currentUser.coins = d.coins; updateUserUI(); }
    toast('🎁 هدیه ارسال شد');
    // If the recipient's profile happens to be the one open, the new gift should appear there.
    if (_viewingProfileOf && _viewingProfileOf.toLowerCase() === to.toLowerCase()) loadProfileGifts(_viewingProfileOf);
    if (d.gift) openGiftView(d.gift, false);
  } catch (_e) {
    if (btn) btn.disabled = false;
    toast('خطای شبکه', 'error');
  }
};

// ----- Gifts shelf on a profile -----
// The shelf is hidden rather than emptied when there is nothing to show, so a brand-new
// account does not display a bare frame. Only the owner sees the send button as a way to
// gift themselves; on someone else's profile it is the natural place to give one.
async function loadProfileGifts(username) {
  const box = $('dp-gifts'), strip = $('dp-gifts-strip'), cnt = $('dp-gifts-count');
  if (!box || !strip || !username || !authToken) return;
  try {
    const r = await fetch('/api/gifts/user/' + encodeURIComponent(username), {
      headers: { Authorization: 'Bearer ' + authToken }
    });
    const d = await r.json();
    // The dialog may have moved on to another profile while this request was in flight.
    if (_viewingProfileOf !== username) return;
    const gifts = (d.success && d.gifts) || [];
    _profileGifts = gifts;
    if (d.resaleRate) _giftResaleRate = d.resaleRate;
    const empty = $('dp-gifts-empty'), badge = $('dp-gifts-badge'), orbit = $('dp-orbit');
    if (badge) {
      badge.style.display = gifts.length ? '' : 'none';
      badge.textContent = gifts.length.toLocaleString('fa-IR');
    }
    if (!gifts.length) {
      box.style.display = 'none';
      strip.innerHTML = '';
      if (orbit) { stopGiftsIn(orbit); orbit.innerHTML = ''; }
      if (empty) empty.style.display = '';
      return;
    }
    if (empty) empty.style.display = 'none';
    box.style.display = '';
    if (cnt) cnt.textContent = faNum(gifts.length) + ' هدیه · ' + faNum(d.total || 0) + ' بلک کوین';
    /* آیتم ۹: قفسه به سبک تلگرام — کارت گرد با هاله‌ی کمیابی، شماره‌ی سریال و نام گیفت.
       پیش‌نمایش png است تا اسکرول قفسه روی گوشی سنگین نشود؛ انیمیشن tgs فقط در دیالوگ
       جزئیات پخش می‌شود، یعنی جایی که کاربر یک گیفت را انتخاب کرده و نگاهش به آن است. */
    const isMine = !!(currentUser && String(currentUser.username).toLowerCase() === String(username).toLowerCase());
    strip.innerHTML = gifts.map((g, idx) => giftCardHtml(g, idx, 'pf', isMine)).join('');
    /* چند گیفت هم دور آواتار می‌چرخند. شش جای ثابت داریم و پنهان‌شده‌ها عمداً نمی‌آیند. */
    if (orbit) {
      stopGiftsIn(orbit);   // آیتم ۴ (دستهٔ سیزدهم): توقفِ لاتی‌های اوربیتِ قبلی پیش از بازنویسی
      /* آیتم (دستهٔ جدید): «برای داشتن گیفت محدودیتی وجود نداشته باشه — هر چند تا گیفت که
         خریده در پروفایلش نمایش داده شود، بعضی‌هایی که پنهان شده هم برای همه نشان داده بشه».
         فیلترِ پنهان برای همه برداشته می‌شود تا هر گیفتِ خریداری‌شده — حتی آنهایی که کاربر
         روزی پنهان کرده — روی مدارِ پروفایل دیده شود. روی پروفایلِ خودم هنوز برچسبِ «مخفی»
         کم‌رنگ است تا صاحبش بداند کدام را پنهان کرده (اما آن هم برای همه دیده می‌شود). */
      const _orbGifts = gifts.slice(0, 6);
      orbit.innerHTML = _orbGifts.map((g, i) => {
        const idx = gifts.indexOf(g);
        return `<button type="button" class="pfo p${i} rar-${g.rarity}${g.pinned ? ' pinned' : ''}${g.hidden ? ' gift-hidden' : ''}" data-gidx="${idx}" onclick="openProfileGift(${idx})" title="${escapeAttr(g.title)}">${giftThumbHtml(g, 'gt')}</button>`;
      }).join('');
      animateGiftOrbit(orbit, _orbGifts);
      if (isMine) initGiftOrbitLongPress(orbit, 'pf');   // آیتم ۵ (دستهٔ سیزدهم): سنجاق فقط روی پروفایلِ خودِ کاربر (سرور هم مالکیت را می‌سنجد)
      if (isMine && strip) initGiftOrbitLongPress(strip, 'pf');   // دستهٔ بیست‌ودوم: باتوم‌شیت روی گیفت‌های داخل قفسهٔ پروفایلِ خودم هم
    }
  } catch (_e) {}
}
window.openProfileGift = idx => {
  const g = _profileGifts[idx];
  if (!g) return;
  openGiftView(g, !!(currentUser && g.owner && g.owner.toLowerCase() === String(currentUser.username).toLowerCase()));
};

// ----- Gift detail -----
// Same dialog for a gift tapped on a profile and for one opened from a shared link; the
// difference is only which actions the viewer gets.
window.openGiftView = (g, isOwner) => {
  if (!g) return;
  /* بازخوردِ کاربر (۲۰۲۶-۰۹-۲۴): «هنوز طرحِ قبلی است؛ profile-gift.html دقیقاً همینو». پس
     نمای گیفت کاملاً از روی profile-gift.html بازساخته شد: باتوم‌شیتِ تمام‌عرض با گرادیانِ
     بک‌دراپ (مرکز→لبه→پترن)، لایهٔ پترنِ کاشیِ ۶۴px، قهرمانِ ۲۰۰px با انیمیشنِ TGS، نام،
     زیرنویس، چیپ‌های ویژگی و دکمه‌ها. تابع خودش innerHTML را می‌سازد تا به markupِ نامعلومِ
     public/index.html وابسته نباشد و همان idهای gv-anim/gv-png/gv-emoji را نگه می‌دارد
     تا playGiftAnim/stopGiftAnim/closeGiftView دست‌نخورده کار کنند. */
  _gvGift = g;
  const rar = g.rarity || 'common';
  if (_gvClosing) { clearTimeout(_gvClosing); _gvClosing = null; }
  const dlg = $('gift-view-dialog');
  if (!dlg) return;
  dlg.classList.remove('closing');
  dlg.setAttribute('data-rar', rar);
  const col = g.collect || null;
  // گرادیانِ بک‌دراپ دقیقاً مثل تلگرام: مرکز→لبه→پترن. اگر کالکتیبل نبود، ته‌رنگِ کمیابی.
  const bg = (col && col.bg)
    ? 'linear-gradient(175deg,' + col.bg.c + ' 0%,' + col.bg.e + ' 55%,' + (col.bg.p || col.bg.e) + ' 100%)'
    : 'linear-gradient(175deg,var(--gr-soft),rgba(10,6,24,0.96))';
  const patUrl = (col && col.sym && col.sym.url) ? col.sym.url : (g.png || '');
  const rarFa = GIFT_RARITY[rar] || '';
  const toFaPct = v => faNum(v) + '٪';
  const hasArt = !!(g.png || g.anim || g.tgs);
  // آیکون‌های چیپ عیناً از profile-gift.html (بدونِ وابستگی به svgIcon).
  const IC = {
    user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M20 6L9 17l-5-5"/></svg>',
    star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 3l1.9 3.9 4.1.6-3 2.9.7 4.1-3.7-1.9-3.7 1.9.7-4.1-3-2.9 4.1-.6z"/></svg>',
    tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="3"/><path d="M8 7h8M8 11h3M8 15h3"/></svg>'
  };
  const chips = [];
  const chip = (icon, val, gold) => { if (val || val === 0) chips.push('<div class="gv2-attr">' + icon + '<span' + (gold ? ' class="gv2-gold"' : '') + '>' + val + '</span></div>'); };
  if (g.owner) chip(IC.user, '@' + escapeHtml(g.owner));
  /* آیتم N1 (دستهٔ هفدهم): «تگ کسی که گیفت هدیه داده رو تو مشخصات گیفت در کنار بقیه تگ ها نشون بده» — چیپِ اهداکننده کنارِ بقیه، فقط وقتی با مالک فرق دارد (خریدِ برای خود تکراری نشود). */
  if (g.from && g.from !== g.owner) chip(IC.user, 'از @' + escapeHtml(g.from));
  if (g.at) chip(IC.clock, escapeHtml(fmtGiftDate(g.at)));
  if (rarFa) chip(IC.check, rarFa, true);
  chip(IC.star, faNum(g.price || 0) + ' سکه', true);
  chip(IC.tag, '#' + faNum(g.serial || 1));
  if (col && col.mdl) chip('', escapeHtml(col.mdl.name) + ' · ' + toFaPct(col.mdl.rar));
  else if (g.model) chip('', escapeHtml(g.model));
  if (col && col.bg) chip('', escapeHtml(col.bg.name) + ' · ' + toFaPct(col.bg.rar));
  const sub = (col && col.mdl ? escapeHtml(col.mdl.name) : escapeHtml(g.model || '')) +
    (col && col.bg ? ' · ' + escapeHtml(col.bg.name) : '');
  /* خواستهٔ کاربر «دکمه‌های اضافی حذف بشه، فقط دکمهٔ نمایش و فروش باشه»: مثلِ profile-gift.html
     تنها دو دکمه می‌ماند — «فروش» (فقط برای مالکِ گیفتِ فروخته‌نشده) و «نمایش» (که گیفت را با
     لینکش در آدرسِ جدید باز می‌کند و بقیهٔ مشخصات آنجاست). پنهان‌کردن/بازار/بستن حذف شدند
     (بستن با کلیک روی پس‌زمینه انجام می‌شود، دقیقاً مثلِ باتوم‌شیتِ profile-gift.html). */
  let acts = '';
  /* دستهٔ سی‌اُم: اگر این گیفت متعلق به رباتِ فروشگاه است (g.giftbot)، دکمهٔ «خرید با سکه»
     می‌آید نه «فروش»/«اعمال» — چون کاربر مالک نیست، فقط می‌خرد. قیمت از خودِ ردیف می‌آید. */
  if (g.giftbot) {
    if (!giftShopOpen()) acts += '<button class="gv2-btn primary" disabled>فروشگاه غیرفعال است</button>';
    else acts += '<button class="gv2-btn primary" id="gv2-buy-btn" onclick="buyBotGift()">خرید · ' + faNum(g.price || 0) + ' سکه</button>';
  } else if (isOwner && !g.sold) {
    if (g.upgraded === true) {
      acts += '<button class="gv2-btn secondary" onclick="sellGift()">فروش · ' + faNum(g.resale || 0) + '</button>';
    } else {
      acts += '<button class="gv2-btn secondary" disabled title="برای فروش یا انتقال، ابتدا گیفت را ارتقا دهید">فروش · نیاز به ارتقا</button>';
    }
    /* آیتم ۶ (دستهٔ سیزدهم): «اگه کاربر پرمیوم بود بتونه گیفت رو اعمال کنه مثل تلگرام یعنی بیاد
       جلوی یوزرنیمش». دکمه فقط برای مالکِ پرمیومِ گیفتِ فروخته‌نشده. حالتِ اعمال‌شده را از دادهٔ
       سرور (`currentUser.giftBadge`) می‌سنجیم نه حدسِ محلی: کلیدِ نشان با giftId، و در صورتِ
       نگاشتِ اورجینال→مدل، با png تطبیق داده می‌شود تا دوباره کلیک برداشتنِ همان گیفت باشد. */
    const _cgb = currentUser && currentUser.giftBadge;
    const equipped = !!(_cgb && ((g.giftId && _cgb.key === g.giftId) || (g.png && _cgb.png === g.png)));
    if (currentUser && currentUser.isPremium) {
      acts += equipped
        ? '<button class="gv2-btn secondary" onclick="unequipGift()">برداشتن از پروفایل</button>'
        : '<button class="gv2-btn primary" onclick="equipGift()">اعمال روی پروفایل</button>';
    }
  }
  if (g.code && !g.giftbot) acts += '<a class="gv2-btn primary" href="/gift/' + encodeURIComponent(g.code) + '" target="_blank" rel="noopener">نمایش</a>';
  // «بعلاوه کپی کردن لینک گیفت»: افوردنسِ کوچکِ کپی زیرِ دکمه‌ها، نه یک دکمهٔ بزرگِ اضافی.
  /* آیتم N2 (دستهٔ هفدهم): «کپی لینک رو متن شو حذف کن وقتی روی نمایش زد اونجا کپی لینک داشته باشه» — دکمهٔ متنیِ کپی از باتوم‌شیت برداشته شد؛ کپیِ لینک حالا در صفحهٔ /gift/:code (دکمهٔ «نمایش») است. */
  const copyHtml = '';
  const msgHtml = g.message ? '<div class="gv2-msg">«' + escapeHtml(g.message) + '»</div>' : '';
  /* دستهٔ بیست‌وسوم: تا وقتی گیفت ارتقا نیافته، فروش/انتقال قفل است؛ راهنما کنار دکمه‌ها می‌آید. */
  const upHint = (isOwner && !g.sold && g.upgraded === false)
    ? '<div class="gv2-up-hint">برای فروش یا انتقال، ابتدا گیفت را از منوی ⋮ ارتقا دهید ⭐</div>' : '';
  dlg.innerHTML =
    '<div class="gv2-sheet" data-rar="' + rar + '" style="background:' + bg + '">' +
      '<div class="gv2-pattern"' + (patUrl ? ' style="background-image:url(&quot;' + escapeAttr(patUrl) + '&quot;)"' : '') + '></div>' +
      '<div class="gv2-grab"></div>' +
      /* دستهٔ جدید: دکمهٔ ⋮ (سه‌نقطه) بالا-راستِ شیت، عینِ تلگرام — همان اکشن‌شیتِ
         «قابلیت‌های نگه‌داشتن» را باز می‌کند. برای مالکِ فروخته‌نشده هر گیفتِ واقعیِ قفسه. */
      (isOwner && !g.sold ? '<button class="gv2-dotmenu" type="button" aria-label="گزینه‌های گیفت" onclick="event.stopPropagation();_gvGiftActions()"><svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg></button>' : '') +
        '<div class="gv2-big">' +
        '<span class="gv2-emoji" id="gv-emoji"' + (hasArt ? ' style="display:none"' : '') + '>' + (g.emoji || '🎁') + '</span>' +
        '<img class="gv-png" id="gv-png" alt="">' +
        '<div class="gv-anim" id="gv-anim"></div>' +
      '</div>' +
      '<div class="gv2-name">' + escapeHtml(g.title || 'هدیه') + '</div>' +
      (sub ? '<div class="gv2-sub">' + sub + '</div>' : '') +
      msgHtml +
      upHint +
      '<div class="gv2-attrs">' + chips.join('') + '</div>' +
      /* دستهٔ جدید: «روی هر گیفتی کلیک بشه بقیهٔ مدل‌های همان گیفت نشون بده برای خرید».
         ریلِ واریانت‌های همان گیفت از /nft/models/<giftName> می‌آید؛ هر مدل متحرک و
         کلیک‌کردنش قهرمانِ بزرگ را همان مدل می‌کند تا کاربر مدلِ خاصِ خودش را ببیند و بخرد. */
      '<div class="gv2-var-wrap" id="gv2-var-wrap" hidden><div class="gv2-var-lbl">مدل‌های این گیفت</div><div class="gv2-variants" id="gv2-variants"></div></div>' +
      '<div class="gv2-actions">' + acts + '</div>' +
      copyHtml +
      '<input id="gv-link-input" class="gv2-hidden" readonly value="' + escapeAttr(location.origin + '/gift/' + (g.code || '')) + '">' +
    '</div>';
  // کلیک روی پس‌زمینهٔ تیره (نه خودِ شیت) شیت را می‌بندد — رفتارِ استانداردِ باتوم‌شیت.
  dlg.onclick = (e) => { if (e.target === dlg) closeGiftView(); };
  const gpng = $('gv-png');
  if (gpng) {
    if (g.png) { gpng.src = g.png; gpng.style.display = ''; gpng.onerror = () => { gpng.style.display = 'none'; }; }
    else gpng.style.display = 'none';
  }
  /* درستِ خواستهٔ کاربر «وقتی کلیک میشه متحرک نیستن»: اگر مسیرِ ازپیش‌بازشدهٔ .json (anim)
     روی dl نبود و ۴۰۴ می‌داد، حالا از خودِ .tgs استفاده می‌شود که pako در مرورگر بازش می‌کند،
     پس هر گیفتی که فقط .tgs دارد هم متحرک می‌شود. */
  /* آیتم ۳ (دستهٔ پانزدهم): «متحرک بودن گیفت‌ها ... پیشفرض خاموش ... اگه کاربر فعال کرد ... وقتی
     کلیک میکنی به صورت متحرک نمایش داده بشن». اگر گزینهٔ giftanim خاموش باشد av را خالی می‌کنیم تا
     مسیرِ stopGiftAnim برود و فقط png ثابت دیده شود؛ فقط با روشن‌کردنِ گزینه گیفت متحرک می‌شود. */
  const av = (typeof gamePref === 'function' && !gamePref('giftanim')) ? '' : (g.anim || g.tgs);
  if (av) playGiftAnim($('gv-anim'), av, g.tgs); else stopGiftAnim($('gv-anim'));
  /* آیتم ۳ (دستهٔ بیست‌ویکم): «موقع که توی پروفایل یکی گیفت شو نمایش دادی بقیه ی مدل هارو نشون
     نده. این مدل ها فقط روی اکانت خود کاربر اگر خواست گیفتی را ارتقا بده نشون داده بشه». ریلِ
     «مدل‌های این گیفت» قبلاً برای همهٔ بیننده‌ها لود می‌شد و هر مدل یک لاتی می‌ساخت — هم نمایِ
     اشتباه روی پروفایلِ دیگران بود هم یکی از دلایلِ کندی. حالا فقط وقتی بیننده مالکِ همین گیفت
     است (و آن را برای ارتقا/خریدِ مدلِ دیگر می‌بیند) ریل لود می‌شود.
     دستهٔ سی‌اُم: برای گیفتِ ربات هم ریل را می‌آوریم — رباتِ فروشگاه «مدل‌های قابل خرید» را
     نشان می‌دهد تا کاربر هر مدل را انتخاب و همان نمونه را بخرد، نه فقط پیش‌نمایش. */
  if (isOwner || g.giftbot) _gvVarLoad(g); else _gvVarClear();
  /* انیمیشنِ باز/بستهٔ باتوم‌شیت دقیقاً مثلِ profile-gift.html: شیت با translateY(110%) پایینِ
     صفحه پنهان است؛ اول overlay نمایش داده می‌شود (active) و در فریمِ بعد کلاسِ gv-open
     افزوده می‌شود تا transitionِ بالاآمدن شروع شود. اگر همان فریم اضافه شود، مرورگر حالتِ
     اولیه (پایین) را رندر نکرده و به‌جای لغزش، پرش می‌بینیم — پس دو رَف عقب می‌اندازیم. */
  dlg.classList.remove('gv-open');
  dlg.classList.add('active');
  requestAnimationFrame(() => requestAnimationFrame(() => { const e = $('gift-view-dialog'); if (e) e.classList.add('gv-open'); }));
};
/* دستهٔ جدید: همان اکشن‌شیتِ «قابلیت‌های نگه‌داشتن» که از دکمهٔ ⋮ روی openGiftView هم باز
   می‌شود — نه فقط با نگه‌داشتن روی اوربیت. روی گیفتِ بازشدهٔ خودت کار می‌کند. */
window._gvGiftActions = () => { const g = _gvGift; if (g && g.id) _giftActionSheet(g, undefined, undefined); };
window.closeGiftView = () => {
  const el = $('gift-view-dialog');
  if (!el) return;
  // شیت را پایین می‌لغزانیم (حذفِ gv-open)؛ overlay تا پایانِ transition می‌ماند بعد مخفی می‌شود.
  el.classList.remove('gv-open');
  stopGiftAnim($('gv-anim'));   // ماندن انیمیشن پس از بستن، روی وبویو ضعیف کندی میآورد
  _gvVarClear();                // ریلِ واریانت هم تخلیه شود تا لاتي نشت نکند
  _gvGift = null;
  if (_gvClosing) clearTimeout(_gvClosing);
  _gvClosing = setTimeout(() => {
    _gvClosing = null;
    const e = $('gift-view-dialog');
    if (e) { e.classList.remove('active'); e.classList.remove('closing'); }
  }, 360);
};

// Persian date without relying on the server's ICU data.
function fmtGiftDate(ms) {
  try { return new Date(Number(ms)).toLocaleDateString('fa-IR', { year: 'numeric', month: 'long', day: 'numeric' }); }
  catch (_e) { return ''; }
}

window.copyGiftLink = () => {
  const link = $('gv-link-input');
  if (link && link.value) copyTextToClipboard(link.value);
};

/* دستهٔ جدید: ریلِ واریانت‌های (مدل‌های) همان گیفت در openGiftView. از /nft/models/<giftName>
   هر مدل را با name+rarity+anim می‌گیرد و با IntersectionObserver لاتی می‌کند (مثلِ giftpay؛
   فقط مدلِ دیده‌شده پخش می‌شود تا WebView سنگین نشود). کلیک روی مدل، قهرمانِ بزرگ را همان مدل
   می‌کند تا کاربر مدلِ خاص را دیده و برای خرید تصمیم بگیرد. یک observerِ اختصاصی دارد (نه
   _giftIO مشترک) تا با بستنِ شیت سالم از دید خارج شود و انیمیشن‌ها تخلیه شوند. */
let _gvVarIO = null, _gvVarAnims = [];
function _gvVarClear() {
  /* آیتم ۴ (دستهٔ بیست‌ویکم): هر واریانتِ نابودشده یک اسلاتِ _lottieLive را هم آزاد می‌کند —
     پیش از این فقط destroy می‌شد و شمارنده نشت می‌کرد تا ریلِ بعدی دیگر هیچ‌وقت پر نمی‌شد. */
  _gvVarAnims.forEach(a => { try { a.destroy(); } catch (_e) {} if (_lottieLive > 0) _lottieLive--; });
  _gvVarAnims = [];
  const rail = $('gv2-variants');
  if (rail) rail.innerHTML = '';
  const wrap = $('gv2-var-wrap');
  if (wrap) wrap.hidden = true;
}
function _gvVarLoad(g) {
  const wrap = $('gv2-var-wrap'), rail = $('gv2-variants');
  if (!rail || !g) { if (wrap) wrap.hidden = true; return; }
  _gvVarClear();
  rail.innerHTML = '<div class="gv2-var-empty" style="padding:10px">…</div>';
  wrap.hidden = false;
  /* دستهٔ سی‌اُم: دو حالت. (الف) گیفتِ ربات → ریلِ «مدل‌های قابل خرید» از ردیف‌های واقعیِ ربات
     (/api/gifts/bot/:giftKey) — هر کارت یک نمونهٔ واقعی است که کاربر می‌تواند همان را بخرد
     (id+model+price واقعی). (ب) گیفتِ خود کاربر → ریلِ مدل‌های همان گیفت از /nft/models/<folder>
     برای ارتقا/پیش‌نمایش، بدونِ قیمت. */
  if (g.giftbot) {
    fetch('/api/gifts/bot/' + encodeURIComponent(g.giftId || ''), { headers: authToken ? { Authorization: 'Bearer ' + authToken } : {} })
      .then(r => r.json()).then(d => {
        if (!d || !d.success || !Array.isArray(d.items) || !d.items.length) { wrap.hidden = true; return; }
        const lbl = wrap.querySelector('.gv2-var-lbl'); if (lbl) lbl.textContent = 'مدل‌های قابل خرید';
        rail.innerHTML = d.items.map((it, i) =>
          '<button type="button" class="gv2-var" data-i="' + i + '" data-model="' + escapeAttr(it.model) + '" data-anim="' + escapeAttr(it.anim) + '" data-name="' + escapeAttr(it.model) + '" data-png="' + escapeAttr(it.png) + '" data-price="' + escapeAttr(it.price) + '" title="' + escapeAttr(it.model + ' · ' + faNum(it.price) + ' سکه') + '">' +
            '<span class="v"></span><span class="n">' + escapeHtml(it.model) + '</span><span class="gv2-var-price">' + faNum(it.price) + '</span>' +
          '</button>').join('');
        /* دستهٔ سی‌ودوم: کلیک روی مدلِ ربات → همان مدل را برای خرید انتخاب می‌کند (giftKey+model،
           نه idِ ردیفِ ربات — دیگر ردیفِ ربات وجود ندارد). قهرمانِ بزرگ هم همان مدل می‌شود. */
        rail.querySelectorAll('.gv2-var').forEach(btn => {
          btn.onclick = () => {
            const model = btn.getAttribute('data-model'), price = btn.getAttribute('data-price');
            const anim = btn.getAttribute('data-anim'), png = btn.getAttribute('data-png');
            const gpng = $('gv-png'); if (gpng && png) { gpng.src = png; gpng.style.display = ''; }
            if (anim) playGiftAnim($('gv-anim'), anim, '');
            _gvGift = Object.assign({}, _gvGift, { model: model, price: Number(price) || 0 });
            const bb = $('gv2-buy-btn'); if (bb) bb.textContent = 'خرید · ' + faNum(Number(price) || 0) + ' سکه';
            rail.querySelectorAll('.gv2-var').forEach(x => x.classList.remove('sel'));
            btn.classList.add('sel');
          };
        });
        if ('IntersectionObserver' in window) {
          if (_gvVarIO) { try { _gvVarIO.disconnect(); } catch (_e) {} }
          _gvVarIO = new IntersectionObserver(es => {
            es.forEach(en => { if (en.isIntersecting) { _gvVarPlay(en.target.querySelector('.v') || en.target); _gvVarIO.unobserve(en.target); } });
          }, { root: rail, threshold: 0.3 });
          rail.querySelectorAll('.gv2-var').forEach(el => _gvVarIO.observe(el));
        } else { rail.querySelectorAll('.gv2-var .v').forEach(_gvVarPlay); }
      }).catch(() => { wrap.hidden = true; });
    return;
  }
  // گیفتِ خودِ کاربر — ریلِ مدل‌ها برای ارتقا/پیش‌نمایش (بدونِ قیمت، همان /nft/models).
  const folder = (g.giftName || g.gift || g.title) || '';
  if (!folder) { if (wrap) wrap.hidden = true; return; }
  fetch('/nft/models/' + encodeURIComponent(folder), { headers: authToken ? { Authorization: 'Bearer ' + authToken } : {} })
    .then(r => r.json()).then(d => {
      if (!d || !d.success || !Array.isArray(d.models) || !d.models.length) { wrap.hidden = true; return; }
      rail.innerHTML = d.models.map((m, i) =>
        '<button type="button" class="gv2-var" data-i="' + i + '" data-anim="' + escapeAttr(m.anim) + '" data-name="' + escapeAttr(m.name) + '" data-png="' + escapeAttr(m.png) + '" title="' + escapeAttr(m.name + (m.rar ? ' · ' + m.rar + '٪' : '')) + '">' +
          '<span class="v"></span><span class="n">' + escapeHtml(m.name) + '</span>' +
        '</button>').join('');
      // کلیک روی مدل → قهرمانِ بزرگ همان مدل را لود می‌کند (برای خرید همان گیفت انتخاب می‌ماند).
      rail.querySelectorAll('.gv2-var').forEach(btn => {
        btn.onclick = () => {
          const anim = btn.getAttribute('data-anim'), png = btn.getAttribute('data-png');
          const gpng = $('gv-png'); if (gpng && png) { gpng.src = png; gpng.style.display = ''; }
          if (anim) playGiftAnim($('gv-anim'), anim, '');
          rail.querySelectorAll('.gv2-var').forEach(x => x.classList.remove('sel'));
          btn.classList.add('sel');
        };
      });
      if ('IntersectionObserver' in window) {
        if (_gvVarIO) { try { _gvVarIO.disconnect(); } catch (_e) {} }
        _gvVarIO = new IntersectionObserver(es => {
          es.forEach(en => {
            if (en.isIntersecting) { _gvVarPlay(en.target.querySelector('.v') || en.target); _gvVarIO.unobserve(en.target); }
          });
        }, { root: rail, threshold: 0.3 });
        rail.querySelectorAll('.gv2-var').forEach(el => _gvVarIO.observe(el));
      } else {
        rail.querySelectorAll('.gv2-var .v').forEach(_gvVarPlay);
      }
    }).catch(() => { wrap.hidden = true; });
}
function _gvVarPlay(v) {
  /* آیتم ۴ (دستهٔ بیست‌ویکم): «هنگ و کندی». ریلِ واریانت می‌تواند تا ~۵۰ مدل داشته باشد و هر
     کدام یک renderer:'svg' می‌ساخت — روی WebView فاجعه. حالا به سقفِ مشترک می‌پیوندد و از کشِ
     گیفت می‌خواند تا هر مدل فقط یک‌بار fetch شود؛ بیش از آن، سلول png/اموجی می‌ماند. */
  if (!v || v._varTried) return;
  v._varTried = true;
  const url = v.closest && v.closest('.gv2-var') ? v.closest('.gv2-var').getAttribute('data-anim') : null;
  if (!url) { v.innerHTML = '<span style="font-size:30px;line-height:52px">🎁</span>'; return; }
  if (_lottieLive >= _LOTTIE_MAX) return;   // از همان سقفِ گیفت استفاده می‌کنیم (ریل استیکر نیست)
  const run = () => {
    if (!v.isConnected) return;
    if (_lottieLive >= _LOTTIE_MAX) return;
    const cached = _giftAnimData[url];
    const build = data => {
      if (!v.isConnected) return;
      const a = window.lottie.loadAnimation({ container: v, renderer: 'svg', loop: true, autoplay: true, animationData: data });
      _lottieLive++; _gvVarAnims.push(a);
    };
    if (cached) return build(cached);
    fetchLottieJson(url).then(data => {
      _animCacheSet(false, url, data);
      build(data);
    }).catch(() => { v.innerHTML = '<span style="font-size:30px;line-height:52px">🎁</span>'; });
  };
  if (!window.lottie) { loadLottie().then(run).catch(() => {}); return; }
  run();
}

window.sellGift = async () => {
  const g = _gvGift;
  if (!g) return;
  if (g.upgraded !== true) return toast('برای فروش، ابتدا گیفت را ارتقا دهید', 'error');
  const ok = await customConfirm({
    title: 'فروش هدیه',
    message: `${g.emoji} ${g.title} فروخته شود؟ ${(g.resale || 0).toLocaleString('fa-IR')} سکه به شما برمی‌گردد و هدیه از پروفایل حذف می‌شود.`,
    confirmText: 'فروش',
    icon: 'coin', iconClass: 'gold', confirmClass: 'green'
  });
  if (!ok) return;
  try {
    const r = await fetch('/api/gifts/' + encodeURIComponent(g.id) + '/sell', {
      method: 'POST', headers: { Authorization: 'Bearer ' + authToken }
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'فروش ناموفق بود', 'error');
    if (currentUser && typeof d.coins === 'number') { currentUser.coins = d.coins; updateUserUI(); }
    closeGiftView();
    toast('✅ ' + (d.gained || 0).toLocaleString('fa-IR') + ' سکه به موجودی شما اضافه شد');
    if (_viewingProfileOf) loadProfileGifts(_viewingProfileOf);
  } catch (_e) { toast('خطای شبکه', 'error'); }
};

/* آیتم ۶ (دستهٔ سیزدهم): اعمال/برداشتنِ گیفتِ جلوی یوزرنیم مثل تلگرام. سرور دسترسیِ پرمیوم و
   مالکیت را می‌سنجد؛ کلاینت فقط id ردیفِ گیفت را می‌فرستد و پاسخِ giftBadge را روی currentUser
   می‌نشاند تا نشان بلافاصله همه‌جا (حباب/پروفایل/تنظیمات) رِندر شود. */
window.equipGift = async () => {
  const g = _gvGift;
  if (!g) return;
  try {
    const r = await fetch('/api/gifts/' + encodeURIComponent(g.id) + '/equip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ equip: true })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'اعمال ناموفق بود', 'error');
    if (currentUser) currentUser.giftBadge = d.giftBadge || null;
    try { updateUserUI(); } catch (_e) {}
    toast('✅ گیفت روی پروفایل شما اعمال شد');
    openGiftView(g, true);
  } catch (_e) { toast('خطای شبکه', 'error'); }
};

window.unequipGift = async () => {
  const g = _gvGift;
  try {
    const r = await fetch('/api/gifts/none/equip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ equip: false })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'برداشتن ناموفق بود', 'error');
    if (currentUser) currentUser.giftBadge = null;
    try { updateUserUI(); } catch (_e) {}
    toast('گیفت از پروفایل برداشته شد');
    if (g) openGiftView(g, true);
  } catch (_e) { toast('خطای شبکه', 'error'); }
};

window.toggleGiftHidden = async () => {
  const g = _gvGift;
  if (!g) return;
  try {
    const r = await fetch('/api/gifts/' + encodeURIComponent(g.id) + '/visibility', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ hidden: !g.hidden })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'تغییر ناموفق بود', 'error');
    g.hidden = !!d.hidden;
    toast(g.hidden ? 'هدیه از پروفایل پنهان شد' : 'هدیه در پروفایل نمایش داده می‌شود');
    openGiftView(g, true);
    if (_viewingProfileOf) loadProfileGifts(_viewingProfileOf);
  } catch (_e) { toast('خطای شبکه', 'error'); }
};

/* دستهٔ سی‌اُم: خرید با بلک کوین از رباتِ فروشگاه. کاربر روی «خرید با سکه» در openGiftView
   می‌زند؛ سرور همان ردیفِ نمایشیِ ربات را قفل، سکه را کسر و مالکیت را به خریدار منتقل می‌کند.
   در جواب همان ردیف به‌صورتِ user_giftsِ خریدار برمی‌گردد تا پروفایلش به‌روز شود. */
/* دستهٔ سی‌ودوم: خرید از ربات — به‌جای idِ ردیفِ ربات، giftKey+model را می‌فرستیم تا سرور
   نسخهٔ تازه‌ای با همان مدل برای خریدار mint کند (ویترینِ مجازی، بدونِ انتقالِ ردیفِ ربات). */
window.buyBotGift = async () => {
  const g = _gvGift;
  if (!g) return;
  if (!giftShopOpen()) return toast('فروشگاه گیفت موقتاً غیرفعال است؛ خرید تا اطلاع ثانوی ممکن نیست', 'error');
  const giftKey = g.giftId || g.giftKey || g.id || '';
  const model = g.model || 'Original';
  const price = Number(g.price) || 0;
  const ok = await customConfirm({
    title: 'خرید هدیه',
    message: `${g.emoji || '🎁'} ${g.title} (${model}) را از رباتِ فروشگاه بخرید؟ ${faNum(price)} بلک کوین از حساب شما کم می‌شود.`,
    confirmText: 'خرید',
    icon: 'coin', iconClass: 'gold', confirmClass: 'green'
  });
  if (!ok) return;
  const btn = $('gv2-buy-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'در حال خرید…'; }
  try {
    const r = await fetch('/api/giftbot/buy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ giftKey, model })
    });
    const d = await r.json();
    if (!d || !d.success) {
      if (btn) { btn.disabled = false; btn.textContent = 'خرید · ' + faNum(price) + ' سکه'; }
      return toast((d && d.error) || 'خرید ناموفق بود', 'error');
    }
    if (currentUser && typeof d.coins === 'number') { currentUser.coins = d.coins; updateUserUI(); }
    closeGiftView();
    toast('✅ «' + (g.title || 'هدیه') + '» به حساب شما منتقل شد', 'success');
    loadMyGifts().catch(() => {});
    if (_viewingProfileOf) loadProfileGifts(_viewingProfileOf).catch(() => {});
  } catch (_e) {
    if (btn) { btn.disabled = false; btn.textContent = 'خرید · ' + faNum(price) + ' سکه'; }
    toast('خطای شبکه', 'error');
  }
};

// A shared /gift/<code> link lands on a server-rendered card whose button comes back here
// as ?gift=<code>; resolving it inside the app is what turns a link into a real gift view.
window.openGiftByCode = async code => {
  if (!code) return;
  try {
    const r = await fetch('/api/gifts/code/' + encodeURIComponent(code));
    const d = await r.json();
    if (!d.success || !d.gift) return toast(d.error || 'هدیه یافت نشد', 'error');
    const mine = !!(currentUser && d.gift.owner && d.gift.owner.toLowerCase() === String(currentUser.username).toLowerCase());
    openGiftView(d.gift, mine);
  } catch (_e) {}
};
let _giftLinkChecked = false;
function checkGiftDeepLink() {
  if (_giftLinkChecked) return;
  _giftLinkChecked = true;
  let code = '', qs = null;
  try {
    qs = new URLSearchParams(location.search);
    code = qs.get('gift') || '';
    // Direct /gift/<code> is served as its own page, but a rewrite could still land here.
    if (!code) { const m = location.pathname.match(/^\/gift\/([A-Za-z0-9]+)/); if (m) code = m[1]; }
  } catch (_e) {}
  if (code) setTimeout(() => openGiftByCode(code), 400);
  if (!qs) return;
  // آیتم ۱: دکمه‌ی «رفتن به فروشگاه NFT» در صفحه‌ی عمومی به /Game?shop=nft می‌آید.
  if (qs.get('shop') === 'nft') setTimeout(() => openNftShop(), 500);
  /* آیتم ۸: برگشت از درگاه. سرور نتیجه را در ?nft= می‌گذارد چون پل پرداخت روی دامنه‌ی دیگری
     است و راه دیگری برای رساندن پیام به داخل برنامه ندارد. */
  const pay = qs.get('nft') || '';
  if (pay) {
    const c = qs.get('code') || '';
    setTimeout(() => {
      if (pay === 'ok') { toast('🎁 پرداخت انجام شد و گیفت ساخته شد'); if (c) openGiftByCode(c); }
      else if (pay === 'soldout') toast('این گیفت تمام شد؛ مبلغ به‌صورت بلک کوین به حساب شما برگشت', 'error');
      else if (pay === 'cancel') toast('پرداخت لغو شد', 'error');
      else if (pay === 'off') toast('فروشگاه گیفت موقتاً غیرفعال است؛ خرید تا اطلاع ثانوی ممکن نیست', 'error');
      else toast('پرداخت ناموفق بود', 'error');
    }, 700);
  }
}
// رفتن به صفحه‌ی فروشگاه و باز کردن تب گیفت NFT.
function openNftShop() {
  _giftShopMode = 'shop';
  window._shopOpenTab = 'gift';
  try { goto('shop'); } catch (_e) {}
}

/* ============ آیتم ۶: بازار کاربر به کاربر ============
   فروشگاه رسمی گیفت نو می‌فروشد؛ بازار، گیفت‌های خودِ کاربران را با قیمتی که خودشان گذاشته‌اند.
   آمار پنل («چند نفر خریده‌اند و چند نفر گیفتشان را به دیگری فروخته‌اند») از همین‌جا می‌آید. */
let _nftMarketLoaded = false, _nftMarketLoad = null;
async function loadNftMarket() {
  if (!authToken) return;
  try {
    const r = await fetch('/api/nft/market', { headers: { Authorization: 'Bearer ' + authToken } });
    const d = await r.json();
    if (d.success && Array.isArray(d.listings)) { _nftMarket = d.listings; return true; }
  } catch (_e) {}
}
function renderNftMarket() {
  const grid = $('shop-grid');
  if (!grid || !isShopTabOpen('gift') || _giftShopMode !== 'market') return;
  grid.classList.add('nft-shop-grid');
  const head = giftShopOffBanner() + `<div class="nft-head">${nftModesHtml('market')}
      <div class="nft-note">گیفت کاربران؛ قیمت را فروشنده گذاشته است
        <button type="button" class="nft-refresh" onclick="refreshNftMarket()" title="به‌روزرسانی">↻</button>
      </div>
    </div>`;
  if (!_nftMarketLoaded) {
    grid.innerHTML = head + '<div class="shop-empty">در حال بارگذاری بازار…</div>';
    if (!_nftMarketLoad) _nftMarketLoad = loadNftMarket().then(ok => {
      _nftMarketLoaded = !!ok;
      _nftMarketLoad = null;
      if (!isShopTabOpen('gift') || _giftShopMode !== 'market') return;
      if (ok) renderNftMarket();
      else grid.innerHTML = head + '<div class="shop-empty">بازار در دسترس نیست؛ از دکمهٔ به‌روزرسانی استفاده کن</div>';
    });
    return;
  }
  const _marketOff = !giftShopOpen();
  const cards = _nftMarket.filter(l => _shopGiftRarity === 'all' || l.rarity === _shopGiftRarity).map(l => `
    <div class="shop-item gift-item nft-card rar-${escapeAttr(l.rarity)}${_marketOff ? ' shop-off' : ''}" data-rarity="${escapeAttr(l.rarity)}">
      <span class="nft-code">#${faNum(l.serial)}</span>
      <div class="art gift-art nft-art">${giftThumbHtml(l, 'gt')}</div>
      <div class="title">${escapeHtml(l.title)}</div>
      <div class="nft-seller">@${escapeHtml(l.seller)}</div>
      ${l.mine
        ? `<button class="price-btn ghost" onclick="unlistById('${l.id}')">حذف آگهی</button>`
        : `<button class="price-btn" onclick="buyMarketGift('${l.id}')">${faNum(l.price)} <img src="/cdn/coin.png" class="coin-ic-sm" onerror="this.outerHTML='🪙'"></button>`}
    </div>`).join('');
  grid.innerHTML = head + `<div class="nft-grid">${cards || '<div class="shop-empty">گیفتی برای نمایش نیست</div>'}</div>`;
}
window.refreshNftMarket = () => { _nftMarketLoaded = false; renderNftMarket(); };
window.buyMarketGift = async id => {
  const l = _nftMarket.find(x => x.id === id);
  if (!l) return;
  if (!giftShopOpen()) return toast('فروشگاه گیفت موقتاً غیرفعال است؛ خرید تا اطلاع ثانوی ممکن نیست', 'error');
  const ok = await customConfirm({
    title: 'خرید از بازار',
    message: `${l.title} شماره ${faNum(l.serial)} از @${l.seller} به قیمت ${faNum(l.price)} بلک کوین خریداری شود؟`,
    confirmText: 'خرید', icon: 'coin', iconClass: 'gold', confirmClass: 'green'
  });
  if (!ok) return;
  try {
    const r = await fetch('/api/nft/market/' + encodeURIComponent(id) + '/buy', {
      method: 'POST', headers: { Authorization: 'Bearer ' + authToken }
    });
    const d = await r.json();
    if (!d.success) { refreshNftMarket(); return toast(d.error || 'خرید ناموفق بود', 'error'); }
    if (currentUser && typeof d.coins === 'number') { currentUser.coins = d.coins; updateUserUI(); }
    toast('✅ گیفت خریداری شد');
    refreshNftMarket();
    if (l.code) openGiftByCode(l.code);
  } catch (_e) { toast('خطای شبکه', 'error'); }
};
window.unlistById = async id => {
  try {
    const r = await fetch('/api/nft/unlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ id })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'حذف آگهی ناموفق بود', 'error');
    toast('آگهی حذف شد');
    refreshNftMarket();
  } catch (_e) { toast('خطای شبکه', 'error'); }
};

/* قیمت‌گذاری ورودی لازم دارد و window.prompt در وب‌ویو یا بسته است یا زشت؛ پس همان قالب
   دیالوگ‌های خود بازی ساخته می‌شود. */
function giftPricePrompt(g) {
  return new Promise(resolve => {
    const old = document.getElementById('gp-dialog');
    if (old) old.remove();
    const div = document.createElement('div');
    div.id = 'gp-dialog';
    div.className = 'dialog-overlay center active';
    div.innerHTML = `
      <div class="dialog-sheet" style="max-width:360px;">
        <div class="dialog-header">
          <div class="dialog-header-title">فروش در بازار</div>
          <div class="dialog-header-sub" style="font-size:13px;margin-top:6px;">
            ${escapeHtml(g.title || 'گیفت')} شماره ${faNum(g.serial || 1)} — قیمت را به بلک کوین بنویسید
          </div>
        </div>
        <input class="glass-input" id="gp-price" type="number" inputmode="numeric" min="1" max="1000000" value="${g.price || 100}">
        <div class="gs-total">فروش به فروشگاه ${faNum(g.resale)} بلک کوین است؛ در بازار قیمت دست خودتان است.</div>
        <div class="profile-dlg-actions two" style="margin-top:12px;">
          <button class="dialog-btn glass" id="gp-cancel">انصراف</button>
          <button class="dialog-btn primary" id="gp-ok">گذاشتن در بازار</button>
        </div>
      </div>`;
    document.body.appendChild(div);
    const done = v => { div.remove(); resolve(v); };
    div.querySelector('#gp-cancel').onclick = () => done(null);
    div.querySelector('#gp-ok').onclick = () => {
      const n = parseInt(div.querySelector('#gp-price').value, 10) || 0;
      if (n < 1 || n > 1000000) return toast('قیمت بین ۱ تا ۱۰۰۰۰۰۰ بلک کوین باشد', 'error');
      done(n);
    };
    div.onclick = e => { if (e.target === div) done(null); };
  });
}
window.listGiftForSale = async () => {
  const g = _gvGift;
  if (!g) return;
  if (g.upgraded !== true) return toast('برای ثبت آگهی در بازار، ابتدا گیفت را ارتقا دهید', 'error');
  const price = await giftPricePrompt(g);
  if (!price) return;
  try {
    const r = await fetch('/api/nft/list', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ giftId: g.id, price })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'ثبت آگهی ناموفق بود', 'error');
    g.listingId = d.id; g.listPrice = d.price;
    toast('✅ گیفت با قیمت ' + faNum(d.price) + ' بلک کوین در بازار قرار گرفت');
    openGiftView(g, true);
    _nftMarketLoaded = false;
    if (_viewingProfileOf) loadProfileGifts(_viewingProfileOf);
  } catch (_e) { toast('خطای شبکه', 'error'); }
};
window.unlistGift = async () => {
  const g = _gvGift;
  if (!g || !g.listingId) return;
  try {
    const r = await fetch('/api/nft/unlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ id: g.listingId })
    });
    const d = await r.json();
    if (!d.success) return toast(d.error || 'حذف آگهی ناموفق بود', 'error');
    g.listingId = ''; g.listPrice = 0;
    toast('گیفت از بازار برداشته شد');
    openGiftView(g, true);
    _nftMarketLoaded = false;
    if (_viewingProfileOf) loadProfileGifts(_viewingProfileOf);
  } catch (_e) { toast('خطای شبکه', 'error'); }
};

// ===== In-app purchase (Myket) =====
let _myketLoaded = false, _myketCacheAt = 0, _myketCacheAuth = '', _myketPending = null;
let _stickerPacksAt = 0, _stickerPacksAuth = '', _stickerPacksPending = null;
async function loadMyketProducts(force) {
  const token = authToken || '';
  if (!force && _myketLoaded && _myketCacheAuth === token && Date.now() - _myketCacheAt < 5 * 60_000) return;
  if (_myketPending && _myketCacheAuth === token) return _myketPending;
  _myketCacheAuth = token;
  const task = (async () => {
    try {
      const r = await fetch('/api/purchase/products', {
        headers: token ? { Authorization: 'Bearer ' + token } : {}
      });
      const d = await r.json();
      if (token !== (authToken || '')) return;
      if (d.success && Array.isArray(d.products)) {
        SHOP_ITEMS_CLIENT.coin = d.products.filter(p => p.kind === 'consumable').map(p => ({
          id: p.plan, plan: p.plan, type: 'consumable',
          title: p.title || p.coins + ' سکه',
          coins: p.coins, price: p.price_text || '',
          art: '/cdn/coin-shop.png', myket: true
        }));
        SHOP_ITEMS_CLIENT.premium = d.products.filter(p => p.kind === 'subscription').map(p => ({
          id: p.plan, plan: p.plan, type: 'subscription',
          title: p.title || p.days + ' روزه',
          days: p.days, price: p.price_text || '',
          svg: 'star', myket: true
        }));
        _myketLoaded = true;
        _myketCacheAt = Date.now();
      }
    } catch (_) {}
  })().finally(() => { if (_myketPending === task) _myketPending = null; });
  _myketPending = task;
  await task;
  // پک‌های استیکر دیگر رندر فروشگاه را معطل نمی‌کنند؛ بعد از پاسخ محصولات در پس‌زمینه می‌آیند.
  if (token === (authToken || '')) loadStickerPacksForShop();
}
async function loadStickerPacksForShop(force) {
  const token = authToken;
  if (!token) return;
  if (!force && _stickerPacksAuth === token && (SHOP_ITEMS_CLIENT.sticker || []).length && Date.now() - _stickerPacksAt < 5 * 60_000) return;
  if (_stickerPacksPending && _stickerPacksAuth === token) return _stickerPacksPending;
  _stickerPacksAuth = token;
  const task = (async () => {
    try {
      const r = await fetch('/api/sticker-packs', { headers: { Authorization: 'Bearer ' + token } });
      const d = await r.json();
      if (token !== authToken) return;
      if (!d.success || !d.packs || !d.packs.length) return;
      SHOP_ITEMS_CLIENT.sticker = d.packs.map(pk => ({
        id: pk.id,
        title: pk.name,
        svg: 'sticker',
        color: '#f97316',
        cost: pk.price,
        preview: pk.stickers || [],
        free: pk.freeStickers || [],   // آیتم ۱۴: شیتِ پک روی اینها برچسب «رایگان» می‌زند
        isSticker: true,
        owned: pk.owned
      }));
      _stickerPacksAt = Date.now();
      const activeTab = document.querySelector('.shop-tab.active');
      if (activeTab && activeTab.dataset.shopTab === 'sticker' && currentPage === 'shop') {
        renderShop('sticker');
      }
    } catch (_) {}
  })().finally(() => { if (_stickerPacksPending === task) _stickerPacksPending = null; });
  _stickerPacksPending = task;
  return task;
}
/* ===== آیتم ۱۴: شیتِ نمایشِ کل پک استیکر =====
   «با کلیک روی استیکر، کل پک نشان داده شود.» روی کارتِ فروشگاه تنها یک نمونه جا میگرفت و
   هیچ راهی برای دیدنِ بقیه نبود - یعنی کاربر پیش از خرید نمیدانست چه میخرد. حالا نمونه و
   عنوانِ کارت کلیکپذیرند و همین شیت باز میشود: همهی استیکرها، قیمت یا «رایگان» یا «دارید»،
   و دکمهی خرید. ضربه روی هر استیکر همانجا بزرگش میکند تا جزئیاتش دیده شود.
   قالبش همان dialog-overlay/dialog-sheet بقیهی دیالوگهای بازی است تا یک زبانِ بصری بماند. */
let _spkOpenId = null;

async function openStickerPack(id) {
  _spkOpenId = id;
  let pack = (SHOP_ITEMS_CLIENT.sticker || []).find(s => s.id === id);
  if (!pack || !(pack.preview || []).length) {
    // either the packs have not been fetched yet, or the card came from a stale placeholder
    try {
      const r = await fetch('/api/sticker-packs', { headers: { Authorization: 'Bearer ' + authToken } });
      const d = await r.json();
      const pk = (d && d.success) ? (d.packs || []).find(p => p.id === id) : null;
      if (pk) {
        pack = { id: pk.id, title: pk.name, cost: pk.price, preview: pk.stickers || [], free: pk.freeStickers || [], isSticker: true, owned: pk.owned };
        if (!Array.isArray(SHOP_ITEMS_CLIENT.sticker)) SHOP_ITEMS_CLIENT.sticker = [];
        const at = SHOP_ITEMS_CLIENT.sticker.findIndex(s => s.id === id);
        if (at >= 0) SHOP_ITEMS_CLIENT.sticker[at] = pack; else SHOP_ITEMS_CLIENT.sticker.push(pack);
      }
    } catch (_) {}
  }
  // a second tap during the fetch must not let the first one paint over it
  if (_spkOpenId !== id) return;
  if (!pack) { _spkOpenId = null; toast('پک استیکر یافت نشد', 'error'); return; }
  renderStickerPackSheet(pack);
}

function spkOwnedNow(pack) {
  const isFree = (Number(pack.cost) || 0) === 0;
  const prem = !!(currentUser && (currentUser.isPremium || (currentUser.flags & 2)));
  const inv = !!(currentUser && Array.isArray(currentUser.inventory) && currentUser.inventory.indexOf(pack.id) >= 0);
  return { isFree, prem, owned: !!(pack.owned || isFree || prem || inv) };
}

function renderStickerPackSheet(pack) {
  const old = document.getElementById('spk-dialog');
  if (old) old.remove();
  const list = Array.isArray(pack.preview) ? pack.preview : [];
  const freeList = Array.isArray(pack.free) ? pack.free : [];
  const cost = Number(pack.cost) || 0;
  const st = spkOwnedNow(pack);
  const cells = list.length ? list.map(src => {
    const s = String(src);
    const isWebm = s.toLowerCase().endsWith('.webm');
    const isTgs = isTgsUrl(s);
    /* TGS داخلِ سلولِ شیت هم متحرک دیده می‌شود؛ ظرفِ .sticker-anim دادهٔ anim-src را می‌گیرد و بعد از
       append شدنِ شیت با playStickerAnim پر می‌شود. روی data-anim-src برای zoom هم تکیه می‌کنیم چون
       در این حالت <img>/<video>ای وجود ندارد که src از آن برداشته شود. */
    const inner = isWebm
      ? `<video src="${escapeAttr(s)}" autoplay loop muted playsinline onerror="this.outerHTML='😊'"></video>`
      : isTgs
        ? `<span class="spk-anim sticker-anim" data-anim-src="${escapeAttr(s)}"><span class="gt-em">😊</span></span>`
        : `<img src="${escapeAttr(s)}" loading="lazy" decoding="async" alt="" onerror="this.outerHTML='😊'">`;
    const ribbon = (!st.owned && freeList.indexOf(s) >= 0) ? '<span class="spk-free-ribbon">رایگان</span>' : '';
    return `<button class="spk-cell" type="button">${inner}${ribbon}</button>`;
  }).join('') : '<div class="spk-empty">این پک هنوز استیکری ندارد</div>';
  const meta = st.isFree
    ? '<b class="spk-free">رایگان</b>'
    : (st.owned ? '<b class="spk-have">دارید</b>' : cost.toLocaleString('fa-IR') + ' 💎');
  const foot = st.owned
    ? `<div class="shop-owned-badge spk-owned">${st.isFree ? '🆓 این پک رایگان است' : '✓ این پک را دارید'}</div>
       <div class="spk-hint">برای ارسال، در گفتگو روی 🙂 بزنید و پک «${escapeHtml(pack.title || '')}» را انتخاب کنید.</div>`
    : `<button class="price-btn gem spk-buy" type="button" onclick="buyItem('${escapeAttr(pack.id)}','sticker')">${cost.toLocaleString('fa-IR')} 💎 — خرید پک</button>
       ${freeList.length ? '<div class="spk-hint">استیکرهای نشاندار شده همین حالا رایگانند و بدون خرید قابل ارسال‌اند.</div>' : ''}`;
  const div = document.createElement('div');
  div.id = 'spk-dialog';
  div.className = 'dialog-overlay spk-overlay active';
  div.innerHTML = `
    <div class="dialog-sheet spk-sheet">
      <div class="dialog-close-btn" onclick="closeStickerPackSheet()" role="button" aria-label="بستن">✕</div>
      <div class="spk-head">
        <div class="spk-name">${escapeHtml(pack.title || 'پک استیکر')}</div>
        <div class="spk-meta">${list.length.toLocaleString('fa-IR')} استیکر • ${meta}</div>
      </div>
      <div class="spk-grid">${cells}</div>
      ${list.length ? '<div class="spk-tap-hint">👆 برای دیدن بزرگتر، روی هر استیکر بزنید</div>' : ''}
      <div class="spk-foot">${foot}</div>
    </div>`;
  document.body.appendChild(div);
  div.addEventListener('click', e => { if (e.target === div) closeStickerPackSheet(); });
  /* ضربه روی هر استیکر همان استیکر را بزرگ نشان میدهد. در جای خودش scale کردن جواب نمیدهد:
     بدنهی شیت overflow-y:auto دارد و سلولِ بزرگشده از دو طرف بریده میشود. پس یک لایهی
     جداگانه روی همهچیز ساخته میشود - همان کاری که #avatar-zoom برای آواتار میکند. */
  div.querySelectorAll('.spk-cell').forEach(c => {
    c.addEventListener('click', () => {
      const media = c.querySelector('img, video');
      /* برای سلولِ TGS هیچ img/video نیست؛ آدرس در data-anim-src روی ظرفِ .sticker-anim است. */
      const anim = c.querySelector('.sticker-anim[data-anim-src]');
      const src = anim ? anim.getAttribute('data-anim-src')
        : (media ? (media.currentSrc || media.src || media.dataset.src) : '');
      if (src) spkZoom(src);
    });
  });
  /* حالا که شیت در DOM است، TGSهای سلول‌ها را به لاتي ببند تا پیش‌نمایش متحرک شود. */
  try {
    div.querySelectorAll('.spk-anim.sticker-anim[data-anim-src]').forEach(function (b) {
      playStickerAnim(b, b.getAttribute('data-anim-src'));
    });
  } catch (_e) {}
}

function spkZoom(src) {
  const old = document.getElementById('spk-zoom');
  if (old) old.remove();
  const isWebm = String(src).toLowerCase().endsWith('.webm');
  const isTgs = isTgsUrl(src);
  const z = document.createElement('div');
  z.id = 'spk-zoom';
  z.className = 'spk-zoom-overlay active';
  /* TGS بزرگ‌شده هم متحرک است؛ ظرفِ لاتي می‌گیرد و بعد از append پرش می‌کنیم. */
  z.innerHTML = isWebm
    ? `<video src="${escapeAttr(src)}" autoplay loop muted playsinline></video>`
    : isTgs
      ? `<span class="spk-zoom-anim sticker-anim" data-anim-src="${escapeAttr(src)}"><span class="gt-em" style="font-size:80px">😊</span></span>`
      : `<img src="${escapeAttr(src)}" alt="">`;
  z.addEventListener('click', () => { z.classList.remove('active'); try { z.remove(); } catch (_) {} });
  document.body.appendChild(z);
  if (isTgs) { try { playStickerAnim(z.querySelector('.spk-zoom-anim'), src); } catch (_e) {} }
}

/* After a purchase (shop_purchased) or an admin grant (inventory_update) the sheet is usually
   still open and still showing a buy button - repaint it from the now-owned entry. */
function refreshStickerPackSheet(id) {
  if (_spkOpenId == null) return;
  if (id && _spkOpenId !== id) return;
  const pack = (SHOP_ITEMS_CLIENT.sticker || []).find(s => s.id === _spkOpenId);
  if (pack) renderStickerPackSheet(pack);
}

function closeStickerPackSheet() {
  _spkOpenId = null;
  const el = document.getElementById('spk-dialog');
  if (!el) return;
  el.classList.remove('active');
  el.classList.add('closing');
  setTimeout(() => { try { el.remove(); } catch (_) {} }, 200);
}
window.openStickerPack = openStickerPack;
window.refreshStickerPackSheet = refreshStickerPackSheet;
window.closeStickerPackSheet = closeStickerPackSheet;

// ===== Store detection =====
// The Android WebView injects a global variable to identify the store.
// AndroidPurchase.getStore() returns 'bazaar' or 'myket'.
// Falls back to 'myket' for backward compatibility.
function getInstallerStore() {
  // Priority 1: URL parameter (most reliable — set at loadUrl time, available immediately)
  // Bazaar project loadUrl: "https://black-board.ir?store=bazaar"
  // Myket project loadUrl:  "https://black-board.ir?store=myket" (or no param)
  try {
    const _sp = new URLSearchParams(window.location.search);
    const _sv = _sp.get('store');
    if (_sv === 'bazaar' || _sv === 'myket') {
      window._INSTALLER_STORE = _sv;
      return _sv;
    }
  } catch (_e1) { /* fall through */ }
  // Priority 2: set by evaluateJavascript in onPageFinished
  if (window._INSTALLER_STORE === 'bazaar' || window._INSTALLER_STORE === 'myket') {
    return window._INSTALLER_STORE;
  }
  // Priority 3: JavascriptInterface method
  try {
    if (window.AndroidPurchase && typeof window.AndroidPurchase.getStore === 'function') {
      const _s3 = window.AndroidPurchase.getStore();
      if (_s3 === 'bazaar' || _s3 === 'myket') return _s3;
    }
    if (window.AndroidBridge && typeof window.AndroidBridge.getStore === 'function') {
      const _s4 = window.AndroidBridge.getStore();
      if (_s4 === 'bazaar' || _s4 === 'myket') return _s4;
    }
  } catch (_e2) { /* fall through */ }
  return 'myket'; // default: backward compat with Myket project
}
function storeDisplayName() {
  return getInstallerStore() === 'bazaar' ? 'بازار' : 'مایکت';
}

// Is a native purchase bridge available? (injected by the Android WebView)
// Supports either bridge name: AndroidPurchase.buy(plan,type,token)
// or the legacy AndroidBridge.onPurchaseClicked(plan,type,token).
function hasMyketBridge() {
  const ap = window.AndroidPurchase,
    ab = window.AndroidBridge;
  return !!(ap && typeof ap.buy === 'function' || ab && typeof ab.onPurchaseClicked === 'function');
}
// Invoke whichever native bridge exists. Returns true if one was called.
function callNativePurchase(plan, type) {
  const tok = authToken || '';
  try {
    if (window.AndroidPurchase && typeof window.AndroidPurchase.buy === 'function') {
      window.AndroidPurchase.buy(plan, type, tok);
      return true;
    }
    if (window.AndroidBridge && typeof window.AndroidBridge.onPurchaseClicked === 'function') {
      window.AndroidBridge.onPurchaseClicked(plan, type, tok);
      return true;
    }
  } catch (e) {/* fall through */}
  return false;
}
/* ===== Item 34: buying a subscription for somebody else =====
   The store always bills this account - a payment cannot be made on another person's behalf - so a
   gift is an ordinary purchase with one extra fact attached: whose days these are. That fact has to
   be lodged with the server BEFORE the store dialog opens, because the payment leaves through the
   native bridge (or a ZarinPal redirect) and never returns through any code of ours that could carry
   it along. So this dialog validates the name, arms the intent, and only then starts paying.
   The name is judged server-side rather than here: only the server can say whether an account
   exists, is not this one and is not banned, and only its answer is worth putting on screen. */
let _giftPremiumArmed = '';   // the plan a gift is armed for right now, '' when none is
async function armPremiumGift(plan, username) {
  try {
    const r = await fetch('/api/purchase/gift-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
      body: JSON.stringify({ plan: plan || '', username: username || '' })
    });
    return await r.json();
  } catch (_e) { return { success: false, error: 'خطای شبکه' }; }
}
/* Disarms whatever is armed - called when the buyer backs out of the payment sheet and when the store
   reports a failure. An intent left lying around would otherwise attach itself to the next purchase
   of the same plan, which is a bewildering way to lose a subscription you meant to keep. */
async function clearPremiumGift() {
  if (!_giftPremiumArmed) return;
  _giftPremiumArmed = '';
  await armPremiumGift('', '');
}
window.clearPremiumGift = clearPremiumGift;

window.openPremiumGift = (plan, title, priceText) => {
  if (!authToken) { toast('ابتدا وارد حساب خود شوید', 'error'); return; }
  const old = document.getElementById('gp-dialog');
  if (old) old.remove();
  const div = document.createElement('div');
  div.id = 'gp-dialog';
  div.className = 'dialog-overlay center active';
  div.innerHTML = `
    <div class="dialog-sheet" style="max-width:380px;">
      <button class="dialog-close-btn" id="gp-close">
        <svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-x"/></svg>
      </button>
      <div class="dialog-header">
        <div class="dialog-header-icon purple">
          <svg viewBox="0 0 24 24" fill="currentColor"><use href="#i-gift"/></svg>
        </div>
        <div class="dialog-header-title">هدیه اشتراک ویژه</div>
        <div class="dialog-header-sub" style="font-size:13px; margin-top:6px; line-height:1.7;">
          «${escapeHtml(title)}»${priceText ? ' — ' + escapeHtml(priceText) : ''}<br>
          نام کاربری کسی که اشتراک برای او خریداری می‌شود را وارد کنید. مبلغ از حساب شما پرداخت
          می‌شود و روزهای اشتراک برای او فعال می‌گردد.
        </div>
      </div>
      <label class="gs-label" for="gp-user">گیرنده</label>
      <input class="glass-input" id="gp-user" type="text" maxlength="32" dir="ltr"
             autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="username">
      <div class="gp-err" id="gp-err" hidden></div>
      <div class="profile-dlg-actions two" style="margin-top:14px;">
        <button class="dialog-btn glass" id="gp-cancel">انصراف</button>
        <button class="dialog-btn purple" id="gp-ok">ادامه و پرداخت</button>
      </div>
    </div>`;
  document.body.appendChild(div);
  const close = () => div.remove();
  const err = m => {
    const e = div.querySelector('#gp-err');
    e.textContent = m;
    e.hidden = !m;
  };
  div.querySelector('#gp-close').onclick = close;
  div.querySelector('#gp-cancel').onclick = close;
  div.onclick = e => { if (e.target === div) close(); };
  const okBtn = div.querySelector('#gp-ok');
  const go = async () => {
    const uname = (div.querySelector('#gp-user').value || '').trim().replace(/^@/, '');
    if (!uname) return err('نام کاربری گیرنده را وارد کنید');
    err('');
    okBtn.disabled = true;
    okBtn.textContent = 'بررسی…';
    const d = await armPremiumGift(plan, uname);
    okBtn.disabled = false;
    okBtn.textContent = 'ادامه و پرداخت';
    /* A rejected name keeps the dialog open with what was typed still in it: "no such user" is
       nearly always a typo, and throwing the sheet away would make the buyer start over. */
    if (!d.success) return err(d.error || 'امکان ثبت هدیه نبود');
    _giftPremiumArmed = plan;
    close();
    buyMyket(plan, 'subscription', title, priceText, (d.target && d.target.username) || uname);
  };
  okBtn.onclick = go;
  const input = div.querySelector('#gp-user');
  input.onkeydown = e => { if (e.key === 'Enter') go(); };
  setTimeout(() => { try { input.focus(); } catch (_e2) {} }, 80);
};

// Start a real-money purchase. Dialog text shows the correct store name (Myket or Bazaar)
// based on which app installed the WebView.
window.buyMyket = async (plan, type, title, priceText, giftTo) => {
  const storeName = storeDisplayName();
  /* Item 34: giftTo is a username the server has already accepted and armed, so all that is left
     here is to say so on the confirm sheet - and to disarm it again if the buyer backs out, which
     is the one exit path the store will never tell us about. */
  const giftLine = giftTo ? ' برای ' + giftTo : '';
  // Check if we're in native app
  const inApp = !!(window.AndroidPurchase || window.myket_iab || window.cafebazaar_iab);
  if (!inApp) {
    // Show ZarinPal web payment option
    const ok = await customConfirm({
      title: '💳 پرداخت آنلاین',
      message: `«${title}»${giftLine}${priceText ? ' به قیمت ' + priceText : ''}\n\nدرگاه زرین‌پال — پس از پرداخت موفق ${giftTo ? 'اشتراک برای ' + giftTo + ' فعال' : 'سکه به حساب اضافه'} می‌شود`,
      icon: 'shop',
      iconClass: 'green',
      confirmText: 'پرداخت با زرین‌پال',
      confirmClass: 'green'
    });
    if (!ok) { await clearPremiumGift(); return; }
    // Redirect to ZarinPal
    try {
      const r = await fetch('/api/pay/zarinpal/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken },
        body: JSON.stringify({ plan })
      });
      const d = await r.json();
      if (d.success && d.url) {
        window.location.href = d.url;
      } else {
        toast(d.error || 'درگاه زرین‌پال فعال نیست — با نسخه اپ خرید کنید', 'error');
      }
    } catch (e) {
      toast('خطا در اتصال به درگاه', 'error');
    }
    return;
  }
  const ok = await customConfirm({
    title: giftTo ? '🎁 خرید هدیه' : 'خرید درون‌برنامه‌ای',
    message: `«${title}»${giftLine}${priceText ? ' به قیمت ' + priceText : ''} از طریق ${storeName} خریداری شود؟`,
    icon: 'shop',
    iconClass: 'green',
    confirmText: 'پرداخت',
    confirmClass: 'green'
  });
  if (!ok) { await clearPremiumGift(); return; }
  if (!callNativePurchase(plan, type)) {
    await clearPremiumGift();
    toast(`پرداخت فقط در نسخه اپ ${storeDisplayName()} فعال است`, 'error');
  }
};
// The native app calls this after a purchase attempt finishes (used when the
// SPA itself is loaded in the WebView instead of myket-shop.html). The live
// purchase_done WS event already refreshes balances; this is a friendly toast.
window.onPurchaseResult = (success, message, coins) => {
  // Reload inventory so newly purchased chalk/packs unlock immediately in-game
  if (success) {
    fetch('/api/my-inventory', { headers: { 'Authorization': 'Bearer ' + (authToken || '') } })
      .then(r => r.json()).then(d => { if (d.success && currentUser) currentUser.inventory = d.items || []; }).catch(() => {});
  }
  if (success) {
    toast(message || 'خرید با موفقیت انجام شد ✅', 'success');
    if (currentUser && coins != null && !isNaN(Number(coins))) {
      currentUser.coins = Number(coins);
      updateUserUI();
    }
  } else {
    clearPremiumGift(); // item 34: a store failure must not leave the gift armed for the next buy
    toast(message || 'پرداخت انجام نشد', 'error');
  }
};
// Optional: the WebView/native side can call this directly after it has a token,
// to verify against the server without a separate native HTTP call.
window.verifyPurchaseToken = async (plan, type, token) => {
  try {
    const r = await fetch('/api/purchase/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify({
        plan,
        type,
        tokens: token,
        store: getInstallerStore()
      })
    });
    const d = await r.json();
    if (d.success) {
      toast(d.message || 'خرید با موفقیت ثبت شد', 'success');
    } else {
      toast(d.message || 'خطا در ثبت خرید', 'error');
    }
    return d;
  } catch (_unused36) {
    toast('خطای شبکه', 'error');
    return {
      success: false
    };
  }
};
const shopClaimIds = new Map(), shopClaimsPending = new Set();
window.buyItem = async (id, category) => {
  if (!currentUser || !authToken) return toast('برای دریافت آیتم وارد حساب شو', 'error');
  const token = authToken, key = `${currentUser.id}:${category}:${id}`;
  if (shopClaimsPending.size) return;
  shopClaimsPending.add(key);
  // Find item details from SHOP_ITEMS_CLIENT
  const allItems = SHOP_ITEMS_CLIENT && SHOP_ITEMS_CLIENT[category] ? SHOP_ITEMS_CLIENT[category] : [];
  const item = allItems.find(x => x.id === id);
  const priceTxt = item ? item.price || ((item.cost || 0).toLocaleString('fa-IR') + ' بلک جم 💎') : 'این آیتم';
  const titleTxt = item ? item.title : 'آیتم';
  const isCoinPack = item && item.coins;
  try {
    const ok = await customConfirm({
      title: isCoinPack ? 'خرید سکه' : 'تایید خرید',
      message: isCoinPack ? `بسته «${titleTxt}» به قیمت ${priceTxt} خریداری شود؟ (${item.coins.toLocaleString('fa-IR')} سکه به حساب شما اضافه می‌شود)` : `«${titleTxt}» را به قیمت ${priceTxt} خریداری می‌کنید؟`,
      icon: 'shop', iconClass: 'green', confirmText: 'خرید', confirmClass: 'green'
    });
    if (!ok || token !== authToken) return;
    let claimId = shopClaimIds.get(key);
    if (!claimId) {
      claimId = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,'0')).join('');
      shopClaimIds.set(key, claimId);
    }
    const response = await fetch('/api/shop/claim', { method: 'POST', headers: {
      Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'
    }, body: JSON.stringify({ itemId: id, category, claimId }) });
    const result = await response.json().catch(() => null);
    if (response.ok && result?.success) {
      shopClaimIds.delete(key);
      if (token === authToken) handleWS({ type: 'shop_purchased', payload: result });
    } else {
      if (result?.success === false && response.status < 500 && response.status !== 429) shopClaimIds.delete(key);
      if (token === authToken) toast(result?.error || 'نتیجهٔ دریافت آیتم مشخص نیست؛ دوباره تلاش کن', 'error');
    }
  } catch (_) { if (token === authToken) toast('ارتباط قطع شد؛ دوباره تلاش کن', 'error'); }
  finally { shopClaimsPending.delete(key); }
};

// ============ SETTINGS ============
function toggleDayMode() {
  document.body.classList.toggle('day-mode');
  $('toggle-day').classList.toggle('on');
  const day = document.body.classList.contains('day-mode');
  setCookie('bb_day', day ? '1' : '0', 365);
  applyThemeColor(day);
}
/* آیتم ۳۱: نوار وضعیتِ اندروید رنگش را از همین متا می‌گیرد. اگر عوض نشود، در حالت روز
   یک نوارِ سیاه بالای صفحه‌ی کاغذی می‌ماند - همان ناهمخوانی‌ای که آیتم ۳۱ از آن می‌گوید.
   مقدارها باید با --bg-deep دو حالت در style.css یکی باشند. */
function applyThemeColor(day) {
  const t = document.querySelector('meta[name="theme-color"]');
  if (t) t.setAttribute('content', day ? '#f7f3fe' : '#120826');
}
window.toggleDayMode = toggleDayMode;
/* کلاس را اسکریپتِ درون index.html پیش از رنگ‌شدنِ صفحه گذاشته است؛ اینجا فقط کلید
   تنظیمات و رنگِ نوار وضعیت با آن هم‌گام می‌شوند. */
if (getCookie('bb_day') === '1') {
  document.body.classList.add('day-mode');
  $('toggle-day').classList.add('on');
  applyThemeColor(true);
}

// ============ GAME SETTINGS (item 11) ============
// Device preferences, not account ones: they describe how this phone should behave, so they
// live in the same cookie+localStorage pair the day-mode switch uses and survive a reinstall
// no more and no less than it does.
const GAME_PREFS = {
  vibe:       { key: 'bb_vibe',  def: '1' },
  toasts:     { key: 'bb_toast', def: '1' },
  autoscroll: { key: 'bb_ascrl', def: '1' },
  lite:       { key: 'bb_lite',  def: '0' },
  /* آیتم ۳ (دستهٔ پانزدهم): «متحرک بودن گیفت ها که به صورت پیشفرض خاموش باشه ولی اگه کاربر فعال کرد
     گیفت هایی که توی پروفایل های کاربران وقتی کلیک میکنی به صورت متحرک نمایش داده بشن». پیش‌فرض خاموش (‘0’)
     تا روی WebViewِ قدیمی سبک بماند؛ فقط اگر کاربر روشن کند گیفتِ کلیک‌شده و اوربیت متحرک می‌شوند. */
  giftanim:   { key: 'bb_giftanim',  def: '0' },
  /* آیتم ۴ (دستهٔ پانزدهم): «یه گزینه دیگه هم اضافه کن که پیام ها با اینتر فرستاده بشن یا هم بجاش فاصله
     اینتر باشه». روشن = اینتر پیام را می‌فرستد (رفتارِ فعلی)، خاموش = اینتر خطِ تازه می‌سازد. پیش‌فرض روشن. */
  entersend:  { key: 'bb_entersend', def: '1' },
  /* قطعِ همهٔ اعلان‌های اپِ اندروید. روشن = هیچ نوتیفی نمی‌آید؛ خاموش = اعلان‌ها می‌آیند (داخلِ برنامه
     فقط پیوی، بیرونِ برنامه پیوی/چت‌روم/کانالِ رسمی). پیش‌فرض خاموش. فقط یک کوکی است که
     NotificationService اندروید می‌خواندش (CookieManager/پلِ JS)؛ در مرورگرِ وب اثرِ دیگری ندارد. */
  notifmute:  { key: 'bb_notifmute', def: '0' },
  /* آیتم (دستهٔ جدید): «سوییچی تو تنظیماتِ کاربر که اگه فعال بود آهنگ پخش بشه … وقتی دکمهٔ پنل
     فعال شد این سوییچ هم خودکار فعال شود». پیش‌فرض روشن تا وقتی سازنده پخشِ خودکار را روشن کرد،
     آهنگ برای همه بدونِ اقدامِ کاربر پخش شود؛ کاربر می‌تواند خاموشش کند تا برای خودش سکوت شود. */
  music:      { key: 'bb_music',   def: '1' }
};
function gamePref(name) {
  const p = GAME_PREFS[name];
  if (!p) return false;
  const v = getCookie(p.key);
  return (v == null || v === '' ? p.def : v) === '1';
}
window.gamePref = gamePref;
// One function paints every switch and the low-power body class, so the section is correct on
// first open without a per-row initializer.
function applyGamePrefs() {
  document.body.classList.toggle('lite-mode', gamePref('lite'));
  document.querySelectorAll('[data-gpref]').forEach(el => {
    el.classList.toggle('on', gamePref(el.dataset.gpref));
  });
}
window.applyGamePrefs = applyGamePrefs;
window.toggleGamePref = name => {
  const p = GAME_PREFS[name];
  if (!p) return;
  setCookie(p.key, gamePref(name) ? '0' : '1', 365);
  applyGamePrefs();
  /* آیتم (دستهٔ جدید): سوییچِ «پخش آهنگ چت‌روم» باید بی‌درنگ اثر بگذارد — خاموش‌کردن آهنگِ در حالِ
     پخش را می‌ایستد و روشن‌کردنش (اگر پخشِ خودکار فعال و نوار دیده‌شونده باشد) دوباره شروعش می‌کند. */
  if (name === 'music') {
    if (musicOn()) maybeAutoplayChatroomSong();
    else { _crSongUnlock?.abort(); _crSongUnlock = null; _crSongAudio?.pause(); }
  }
};
// Haptics for the few moments worth interrupting a thumb for. Guarded because a desktop
// browser and some WebViews have no vibrator at all.
function buzz(ms) {
  if (!gamePref('vibe')) return;
  try { if (navigator.vibrate) navigator.vibrate(ms || 30); } catch (_e) {}
}
window.buzz = buzz;
// Stale assets are the usual cause of "it looks broken after an update". This drops the
// service-worker caches and reloads; the login cookie is deliberately left alone so the
// button cannot log anyone out.
window.clearAppCache = async () => {
  const ok = await customConfirm({
    title: 'پاک‌سازی حافظه موقت',
    message: 'فایل‌های ذخیره‌شده برنامه پاک و صفحه دوباره بارگذاری می‌شود. از حساب خود خارج نمی‌شوید.',
    confirmText: 'پاک کن',
    icon: 'trash', iconClass: 'red', confirmClass: 'red'
  });
  if (!ok) return;
  try {
    if (window.caches && caches.keys) {
      const names = await caches.keys();
      await Promise.all(names.map(n => caches.delete(n)));
    }
  } catch (_e) {}
  try {
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(r => r.unregister()));
    }
  } catch (_e) {}
  toast('حافظه موقت پاک شد — بارگذاری مجدد…');
  setTimeout(() => location.reload(true), 700);
};
applyGamePrefs();

// ============ ACTIVE SESSIONS ============
window.openSessionsDialog = async () => {
  const dlg = $('sessions-dialog');
  if (!dlg) return;
  dlg.classList.add('active');
  $('sessions-list').innerHTML = '<div style="text-align:center; color:var(--text-dim); padding:20px;">در حال بارگذاری...</div>';
  $('sessions-count-text').innerText = 'در حال بارگذاری...';
  try {
    const r = await fetch('/api/sessions', {
      headers: {
        Authorization: 'Bearer ' + authToken
      }
    });
    const d = await r.json();
    if (!d.success) {
      $('sessions-list').innerHTML = '<div style="text-align:center; color:#ef4444; padding:20px;">خطا در بارگذاری</div>';
      return;
    }
    const sessions = d.sessions || [];
    $('sessions-count-text').innerText = `${sessions.length} نشست فعال • ${d.activeConnections || 0} اتصال`;
    if (!sessions.length) {
      $('sessions-list').innerHTML = '<div style="text-align:center; color:var(--text-dim); padding:20px;">هیچ نشست فعالی نیست</div>';
      return;
    }
    $('sessions-list').innerHTML = sessions.map(s => {
      const exp = new Date(s.expiresAt).toLocaleString('fa-IR');
      const isCurrent = s.isCurrent;
      return `<div class="session-row ${isCurrent ? 'current' : ''}">
        <div class="session-info">
          <div class="session-id">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><use href="#i-user"/></svg>
            نشست ${s.id}
            ${isCurrent ? '<span class="session-badge">این دستگاه</span>' : ''}
          </div>
          <div class="session-exp">انقضا: ${exp}</div>
        </div>
        ${!isCurrent ? `<button class="session-kick" onclick="kickSession('${s.tokenHash}')">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><use href="#i-x"/></svg>
          پایان
        </button>` : ''}
      </div>`;
    }).join('');
  } catch (e) {
    $('sessions-list').innerHTML = '<div style="text-align:center; color:#ef4444; padding:20px;">خطا در ارتباط</div>';
  }
};
window.closeSessionsDialog = () => {
  var _$23;
  return (_$23 = $('sessions-dialog')) === null || _$23 === void 0 ? void 0 : _$23.classList.remove('active');
};
window.kickSession = async tokenHash => {
  const ok = await customConfirm({
    title: 'پایان دادن به نشست',
    message: 'این نشست از سیستم خارج خواهد شد. ادامه دهید؟',
    icon: 'x',
    iconClass: 'red',
    confirmText: 'پایان',
    confirmClass: 'red'
  });
  if (!ok) return;
  try {
    await fetch('/api/sessions/kick', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken
      },
      body: JSON.stringify({
        tokenHash
      })
    });
    toast('نشست پایان یافت', 'success');
    openSessionsDialog(); // refresh
  } catch (_unused37) {
    toast('خطا', 'error');
  }
};
window.kickAllOtherSessions = async () => {
  const ok = await customConfirm({
    title: 'پایان دادن به همه',
    message: 'به همه نشست‌های دیگر شما پایان داده می‌شود (به‌جز این دستگاه). ادامه دهید؟',
    icon: 'x',
    iconClass: 'red',
    confirmText: 'پایان همه',
    confirmClass: 'red'
  });
  if (!ok) return;
  try {
    await fetch('/api/sessions/kick-all', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + authToken
      }
    });
    toast('همه نشست‌های دیگر پایان یافتند', 'success');
    openSessionsDialog();
  } catch (_unused38) {
    toast('خطا', 'error');
  }
};
async function logout() {
  if (authToken) {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + authToken
        }
      });
    } catch (_unused39) {}
  }
  if (socket) socket.close();
  delCookie('bb_token');
  currentUser = null;
  hideChatNoticeBanner();
  stopChatroomSong();
  window.BBFriendStories?.close();
  authToken = null;
  location.reload();
}
window.logout = logout;
$('logout-btn').onclick = async () => {
  const ok = await customConfirm({
    title: 'خروج از حساب',
    message: 'از حساب کاربری خود خارج می‌شوید؟',
    icon: 'x',
    iconClass: 'red',
    confirmText: 'خروج',
    confirmClass: 'red'
  });
  if (ok) logout();
};

// ============ ADMIN PANEL ============
function enterAdminPanel() {
  if (!isStaff()) return;
  $('admin-panel').classList.add('active');
  /* Item 21: every staff rank can act in here now, so this read-only suffix no longer
     names a state anyone reaches - it stays as a guard against a role the panel was
     never meant to open on. */
  const ro = modCanAct() ? '' : ' • فقط مشاهده';
  $('admin-role-line').innerText = roleLabel(currentUser.role) + ' • کد ' + (currentUser.staffCode || '—') + ro;
  switchAdminTab('reports');
}
window.enterAdminPanel = enterAdminPanel;
window.exitAdminPanel = () => $('admin-panel').classList.remove('active');
function switchAdminTab(tab) {
  var _document$querySelect8;
  document.querySelectorAll('.admin-tab').forEach(t => t.classList.remove('active'));
  (_document$querySelect8 = document.querySelector(`[data-admin-tab="${tab}"]`)) === null || _document$querySelect8 === void 0 || _document$querySelect8.classList.add('active');
  document.querySelectorAll('.admin-page').forEach(p => p.style.display = 'none');
  $('admin-tab-' + tab).style.display = 'block';
  if (tab === 'reports') loadAdminReports();
  if (tab === 'rooms') loadAdminRooms();
  if (tab === 'stats') loadAdminStats();
}
window.switchAdminTab = switchAdminTab;
