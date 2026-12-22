const SHOP_ITEMS_CLIENT = {
  theme: [
    { id: 'none', title: 'پیش‌فرض', cost: 0 },
    { id: 'theme_vio', title: 'بنفشِ شاد', cost: 3 },
    { id: 'theme_cyan', title: 'فیروزه‌ایِ روشن', cost: 5 },
    { id: 'theme_amber', title: 'کهرباییِ گرم', cost: 10 },
    { id: 'theme_rose', title: 'رزِ ملایم', cost: 8 },
    { id: 'theme_midnight', title: 'نیمه‌شب', cost: 9 },
    { id: 'theme_aurora', title: 'شفق قطبی', cost: 12 },
    { id: 'theme_forest', title: 'جنگل', cost: 11 },
    { id: 'theme_sunset', title: 'غروب', cost: 14 },
    { id: 'theme_candy', title: 'آب‌نبات', cost: 15 },
    { id: 'theme_galaxy', title: 'کهکشان', cost: 18 }
  ],
  cover: [
    { id: 'none', title: 'بدون کاور', cost: 0 },
    { id: 'cover_ocean', title: 'اقیانوس', cost: 10 },
    { id: 'cover_sakura', title: 'شکوفه', cost: 14 },
    { id: 'cover_flame', title: 'شعله', cost: 13 },
    { id: 'cover_neon', title: 'نئون', cost: 16 },
    { id: 'cover_matrix', title: 'ماتریکس', cost: 18 },
    { id: 'cover_gold', title: 'طلایی', cost: 22 },
    { id: 'cover_royal', title: 'سلطنتی', cost: 26 },
    { id: 'cover_rain', title: 'باران', cost: 19 },
    { id: 'cover_snow', title: 'برف', cost: 20 },
    { id: 'cover_leaves', title: 'برگ‌ریزان', cost: 21 },
    { id: 'cover_wind', title: 'باد', cost: 23 }
  ],
  halo: [
    { id: 'none', title: 'بدون هاله', cost: 0 },
    { id: 'halo_pulse', title: 'تپش', cost: 13 },
    { id: 'halo_spin', title: 'گردان', cost: 15 },
    { id: 'halo_ice', title: 'یخی', cost: 20 },
    { id: 'halo_neon', title: 'نئونی', cost: 22 },
    { id: 'halo_rainbow', title: 'رنگین‌کمان', cost: 24 },
    { id: 'halo_fire', title: 'آتشین', cost: 26 },
    { id: 'halo_gold', title: 'طلایی', cost: 32 },
    { id: 'halo_flower', title: 'شکوفه', cost: 28 },
    { id: 'halo_heart', title: 'قلب', cost: 30 },
    { id: 'halo_star', title: 'ستاره', cost: 34 },
    { id: 'halo_crown', title: 'تاج', cost: 40 }
  ],
  coin: [],
  premium: [],
  chalk: [{
    id: 'chalk_red',
    title: 'گچ قرمز',
    svg: 'chalk',
    color: '#ef4444',
    cost: 2
  }, {
    id: 'chalk_blue',
    title: 'گچ آبی',
    svg: 'chalk',
    color: '#3b82f6',
    cost: 2
  }, {
    id: 'chalk_green',
    title: 'گچ سبز',
    svg: 'chalk',
    color: '#22c55e',
    cost: 2
  }, {
    id: 'chalk_purple',
    title: 'گچ بنفش',
    svg: 'chalk',
    color: '#a855f7',
    cost: 2
  }, {
    id: 'chalk_pink',
    title: 'گچ صورتی',
    svg: 'chalk',
    color: '#ec4899',
    cost: 2
  }, {
    id: 'chalk_orange',
    title: 'گچ نارنجی',
    svg: 'chalk',
    color: '#f97316',
    cost: 2
  }, {
    id: 'chalk_yellow',
    title: 'گچ زرد',
    svg: 'chalk',
    color: '#eab308',
    cost: 2
  }, {
    id: 'chalk_cyan',
    title: 'گچ فیروزه‌ای',
    svg: 'chalk',
    color: '#06b6d4',
    cost: 2
  }, {
    id: 'chalk_white',
    title: 'گچ سفید',
    svg: 'chalk',
    color: '#ffffff',
    cost: 1
  }, {
    id: 'chalk_neon',
    title: 'گچ نئونی',
    svg: 'sparkle',
    color: '#00e676',
    cost: 10
  }],
  background: [{
    id: 'bg_classic',
    title: 'تخته کلاسیک',
    svg: 'board',
    color: '#16a34a',
    cost: 3
  }, {
    id: 'bg_modern',
    title: 'تخته مدرن',
    svg: 'board',
    color: '#6366f1',
    cost: 5
  }, {
    id: 'bg_neon',
    title: 'تخته نئونی',
    svg: 'sparkle',
    color: '#06b6d4',
    cost: 10
  }, {
    id: 'bg_fantasy',
    title: 'تخته فانتزی',
    svg: 'star',
    color: '#a855f7',
    cost: 8
  }],
  other: [{
    id: 'friend5',
    title: '+۵ ظرفیت دوستان',
    svg: 'userplus',
    color: '#22c55e',
    cost: 5
  }, {
    id: 'friend10',
    title: '+۱۰ ظرفیت دوستان',
    svg: 'userplus',
    color: '#16a34a',
    cost: 9
  }, {
    id: 'friend20',
    title: '+۲۰ ظرفیت دوستان',
    svg: 'userplus',
    color: '#15803d',
    cost: 16
  }, {
    id: 'text_cheer',
    title: 'پکیج متن تشویقی',
    svg: 'megaphone',
    color: '#f59e0b',
    comingSoon: true
  }, {
    id: 'text_funny',
    title: 'پکیج متن طنز',
    svg: 'smile',
    color: '#eab308',
    comingSoon: true
  }],
  sticker: [], // loaded from /api/sticker-packs
  get message() {
    return Object.entries(GAME_MSG_PACKS).map(([id, pk]) => ({
      id,
      title: pk.title,
      svg: 'chat',
      color: '#8b5cf6',
      cost: pk.price,
      count: pk.messages.length
    }));
  }
};

function shopSvgIcon(name, color) {
  const c = color || 'currentColor';
  const paths = {
    star: '<path d="M12 2l3 7h7l-5.5 4.5 2 7L12 16l-6.5 4.5 2-7L2 9h7z"/>',
    chalk: '<path d="M16.24 3.56l4.95 4.94c.78.79.78 2.05 0 2.84L12 20.53a4 4 0 0 1-5.66 0L2.81 17a2 2 0 0 1 0-2.83L14.23 2.76a2 2 0 0 1 2.01.8z"/>',
    sparkle: '<path d="M12 2l1.8 5.2L19 9l-5.2 1.8L12 16l-1.8-5.2L5 9l5.2-1.8zM18 14l.9 2.6L21.5 17.5l-2.6.9L18 21l-.9-2.6L14.5 17.5l2.6-.9z"/>',
    board: '<path d="M3 4h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-7l2 3h-2l-2-3H5l-2 3H1l2-3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"/>',
    megaphone: '<path d="M3 11v2a1 1 0 0 0 1 1h2l3 4h2V6H9L6 10H4a1 1 0 0 0-1 1zm12-5v12a4 4 0 0 0 0-12z"/>',
    smile: '<path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM8 9a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm8 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm-4 9a5 5 0 0 0 4.5-2.8h-9A5 5 0 0 0 12 18z"/>',
    userplus: '<path d="M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-3.3 0-6 1.8-6 4v2h9v-2c0-.7.2-1.3.5-1.9A11 11 0 0 0 9 13zm10-3v3h3v2h-3v3h-2v-3h-3v-2h3v-3z"/>',
    sticker: '<path d="M5 3h14a2 2 0 0 1 2 2v9l-7 7H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm9 16v-4a1 1 0 0 1 1-1h4z"/>',
    gift: '<path d="M11 7H8.6a1.6 1.6 0 1 1 1.6-1.6V7zm2 0V5.4A1.6 1.6 0 1 1 15.4 7H13zm-1-2.1A3.6 3.6 0 0 0 5.7 7H4a1 1 0 0 0-1 1v2.4a1 1 0 0 0 1 1h7V7.9h2v3.5h7a1 1 0 0 0 1-1V8a1 1 0 0 0-1-1h-1.7A3.6 3.6 0 0 0 12 4.9zM4.6 13.4V20a1 1 0 0 0 1 1H11v-7.6H4.6zm8.4 0V21h5.4a1 1 0 0 0 1-1v-6.6H13z"/>',
    chat: '<path d="M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm3 5h10v2H7zm0 4h7v2H7z"/>'
  };
  return `<svg viewBox="0 0 24 24" width="40" height="40" fill="${c}">${paths[name] || paths.star}</svg>`;
}
let _activeShopTab = '', _gemShopPaint = 0, _shopGiftRarity = 'all';
const isShopTabOpen = tab => currentPage === 'shop' && _activeShopTab === tab;
function updateShopHud() {
  if (!currentUser) return;
  for (const key of ['coins', 'gems', 'level']) {
    const value = faNum(currentUser[key] || (key === 'level' ? 1 : 0));
    const el = $('hud-' + key);
    if (el) el.textContent = value;
    const balance = $('me-' + key);
    if (balance) {
      balance.textContent = value;
      balance.classList.toggle('long-balance', key !== 'level' && value.length > 9);
    }
  }
  const gemBalance = $('gem-balance-display');
  if (gemBalance) gemBalance.textContent = faNum(currentUser.gems || 0);
}
document.querySelectorAll('.shop-tab').forEach(t => { t.onclick = () => renderShop(t.dataset.shopTab); });
document.querySelectorAll('#aaa-rarity-filters [data-rar]').forEach(btn => {
  btn.onclick = () => {
    _shopGiftRarity = btn.dataset.rar;
    btn.parentNode.querySelectorAll('[data-rar]').forEach(b => {
      const active = b === btn;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    if (isShopTabOpen('gift')) renderGiftShop();
  };
});
function renderShop(tab) {
  const grid = $('shop-grid');
  if (!grid) return;
  if (tab === 'coin' && window._shopCoinsVisible === false) tab = 'premium';
  if (tab === 'premium' && window._shopPremiumVisible === false) tab = 'chalk';
  const changed = _activeShopTab !== tab;
  _activeShopTab = tab;
  document.querySelectorAll('.shop-tab').forEach(t => {
    const active = t.dataset.shopTab === tab;
    t.classList.toggle('active', active);
    t.setAttribute('aria-pressed', String(active));
  });
  const filters = $('aaa-rarity-filters');
  if (filters) filters.hidden = tab !== 'gift';
  grid.dataset.shopTab = tab;
  grid.classList.remove('nft-shop-grid');
  if (tab === 'gift') return renderGiftShop();
  if (tab === 'gem') {
    if (changed) grid.innerHTML = '<p class="shop-empty">در حال بارگذاری…</p>';
    return renderGemShop();
  }
  const items = SHOP_ITEMS_CLIENT[tab] || [];
  if (!items.length) {
    grid.innerHTML = '<p class="shop-empty">هنوز آیتمی در این دسته نیست</p>';
    return;
  }
  const owned = currentUser && currentUser.inventory ? currentUser.inventory : [];
  const allUnlocked = hasAllUnlocked(); // premium/staff → everything unlocked
  const selectedBoard = getSelectedBoard();
  const ownedBadge = `<div class="shop-owned-badge"><svg viewBox="0 0 24 24" width="14" height="14" fill="#fff"><path d="M9 16.2l-3.5-3.5L4 14.2 9 19.2 20 8.2l-1.4-1.4z"/></svg> خریداری شده</div>`;
  const premiumBadge = `<div class="shop-owned-badge premium"><svg viewBox="0 0 24 24" width="14" height="14" fill="#fff"><path d="M12 2l3 7h7l-5.5 4.5 2 7L12 16l-6.5 4.5 2-7L2 9h7z"/></svg> با پرمیوم</div>`;
  const selectedBadge = `<div class="shop-selected-badge"><svg viewBox="0 0 24 24" width="14" height="14" fill="#fff"><path d="M9 16.2l-3.5-3.5L4 14.2 9 19.2 20 8.2l-1.4-1.4z"/></svg> انتخاب‌شده</div>`;
  grid.innerHTML = items.map(i => {
    const isOwned = owned.includes(i.id);
    const isBoard = tab === 'background';
    const isRepeatable = tab === 'other' && i.id && i.id.startsWith('friend');

    if (i.coins) {
      const t = (i.title || '').replace(/'/g, '’'),
        pr = (i.price || '').replace(/'/g, '’');
      const coin = size => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><use href="#i-coin"/></svg>`;
      return `
        <div class="shop-item">
          <div class="art coin-pack-art">${i.art ? `<img src="${escapeAttr(i.art)}" alt="" loading="lazy" onerror="this.remove()">` : ''}${coin(40)}</div>
          <div class="title">${escapeHtml(i.title)}</div>
          <div class="coins-amount">${coin(13)} <bdi dir="ltr">+${faNum(i.coins)}</bdi></div>
          <button class="price-btn" onclick="buyMyket('${i.plan || i.id}','consumable','${t}','${pr}')">${i.price || 'خرید'}</button>
        </div>`;
    }

    if (tab === 'premium') {
      const t = (i.title || '').replace(/'/g, '’'),
        pr = (i.price || '').replace(/'/g, '’');
      const daysLine = i.days ? `<div class="shop-sub">${i.days.toLocaleString('fa-IR')} روز</div>` : '';
      return `
        <div class="shop-item">
          <div class="art shop-svg-art">${shopSvgIcon(i.svg, i.color)}</div>
          <div class="title">${i.title}</div>
          ${daysLine}
          <button class="price-btn" onclick="buyMyket('${i.plan || i.id}','subscription','${t}','${pr}')">${i.price || 'خرید'}</button>
          <button class="gift-prem-btn" onclick="openPremiumGift('${i.plan || i.id}','${t}','${pr}')">🎁 هدیه به یک دوست</button>
        </div>`;
    }

    if (i.isSticker) {
      const ownedPack = i.owned || (currentUser?.inventory || []).includes(i.id);
      const isFree = (i.cost || 0) === 0;

      const isPremiumUser = !!(currentUser && (currentUser.isPremium || (currentUser.flags & 2)));

      const allStickers = Array.isArray(i.preview) ? i.preview : [];
      const previewSrc = allStickers[0] || '';
      const previewHtml = previewSrc
        ? `<img src="${escapeAttr(previewSrc)}" loading="lazy" decoding="async" onerror="this.outerHTML='😊'">`
        : '';
      let actionHtml;
      if (ownedPack || isFree || isPremiumUser) {
        const label = isFree ? '🆓 رایگان' : (isPremiumUser && !ownedPack ? '👑 با پرمیوم' : '✓ دارید');
        actionHtml = `<div class="shop-owned-badge">${label}</div>`;
      } else {
        actionHtml = `<button class="price-btn gem" onclick="buyItem('${escapeAttr(i.id)}','sticker')">${(i.cost||0).toLocaleString('fa-IR')} 💎</button>`;
      }

      const cnt = allStickers.length;
      return `<div class="shop-item${isFree ? ' is-free' : ''}">
        <button type="button" class="art sticker-art" data-pack="${escapeAttr(i.id)}" onclick="openStickerPack(this.dataset.pack)" aria-label="نمایش ${escapeAttr(i.title)}">
          ${previewHtml || '<span class="sticker-art-fallback">😊</span>'}
          ${cnt > 0 ? `<span class="spk-count">${cnt.toLocaleString('fa-IR')} استیکر</span>` : ''}
          <span class="spk-zoom" aria-hidden="true">🔍</span>
        </button>
        <button type="button" class="title spk-title" data-pack="${escapeAttr(i.id)}" onclick="openStickerPack(this.dataset.pack)">${escapeHtml(i.title)}${isFree ? ' <span style="font-size:10px;color:#86efac">رایگان</span>' : ''}</button>
        ${actionHtml}
      </div>`;
    }

    if (i.comingSoon) {
      return `
        <div class="shop-item coming-soon">
          <div class="art shop-svg-art">${shopSvgIcon(i.svg, i.color)}</div>
          <div class="title">${i.title}</div>
          <div class="shop-soon-badge">به زودی</div>
          <button class="price-btn disabled" disabled>به زودی</button>
        </div>`;
    }

    const effectivelyOwned = isOwned || allUnlocked && !isRepeatable;
    const countLine = i.count ? `<div class="shop-sub">${i.count.toLocaleString('fa-IR')} پیام</div>` : '';
    const priceBtn = `<button class="price-btn gem" onclick="buyItem('${i.id}','${tab}')">${i.cost} 💎</button>`;

    if (tab === 'theme' || tab === 'cover' || tab === 'halo') {
      const isNone = i.id === 'none';
      const equippedId = (currentUser && currentUser[tab]) || '';
      const isEquipped = isNone ? !equippedId : equippedId === i.id;
      const have = isNone || isOwned || allUnlocked;
      const preview = tab === 'halo'
        ? `<div class="ap-sw ap-halo ${isNone ? '' : haloClass(i.id)}"><span>${escapeHtml(getInitial(currentUser && currentUser.username || 'B'))}</span></div>`
        : `<div class="ap-sw ap-${tab}" data-ap="${isNone ? '' : i.id}"></div>`;
      let action;
      if (isEquipped) action = selectedBadge;
      else if (have) action = `<button class="select-btn" onclick="equipAppearance('${tab}','${i.id}')">${isNone ? 'برداشتن' : 'انتخاب'}</button>`;
      else action = priceBtn;
      return `
        <div class="shop-item app-item ${have ? 'owned' : ''} ${isEquipped ? 'selected' : ''}">
          <div class="art ap-art">${preview}</div>
          <div class="title">${i.title}</div>
          ${have && !isNone && !isOwned ? premiumBadge : ''}
          ${action}
        </div>`;
    }

    if (isBoard) {
      const isSelected = selectedBoard === i.id;
      let actionHtml;
      if (effectivelyOwned) {
        actionHtml = isSelected ? selectedBadge : `<button class="select-btn" onclick="selectBoard('${i.id}')">انتخاب</button>`;
      } else {
        actionHtml = priceBtn;
      }
      const badge = effectivelyOwned ? isOwned ? '' : premiumBadge : '';
      return `
        <div class="shop-item board-item ${effectivelyOwned ? 'owned' : ''} ${isSelected ? 'selected' : ''}" data-board-theme="${i.id}">
          <div class="art shop-svg-art">${shopSvgIcon(i.svg, i.color)}</div>
          <div class="title">${i.title}</div>
          ${badge}
          ${actionHtml}
        </div>`;
    }

    if (isRepeatable) {
      return `
        <div class="shop-item">
          <div class="art shop-svg-art">${shopSvgIcon(i.svg, i.color)}</div>
          <div class="title">${i.title}</div>
          ${priceBtn}
        </div>`;
    }

    return `
      <div class="shop-item ${effectivelyOwned ? 'owned' : ''}">
        <div class="art shop-svg-art">${shopSvgIcon(i.svg, i.color)}</div>
        <div class="title">${i.title}</div>
        ${countLine}
        ${effectivelyOwned ? isOwned ? ownedBadge : premiumBadge : priceBtn}
      </div>`;
  }).join('');
}
