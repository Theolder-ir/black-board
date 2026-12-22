(() => {
  'use strict';
  let offers = [], config;
  const valid = o => o && ['chat', 'playboard'].includes(o.target) && typeof o.id === 'string';
  function render() {
    for (const target of ['chat','playboard']) {
      const box = document.getElementById('match-offers-' + target);
      if (!box) continue;
      const rows = offers.filter(o => o.target === target);
      box.hidden = !rows.length || target === 'chat' && !config?.inGeneral();
      box.replaceChildren(...rows.map(o => {
        const b = document.createElement('button'); b.className = 'bb-match-offer'; b.type = 'button';
        const title = document.createElement('b'), sub = document.createElement('small');
        title.textContent = `${o.title} · ${Number(o.seats).toLocaleString('fa-IR')} نفره`;
        sub.textContent = `${o.name} منتظر هم‌بازی است`;
        b.append(title, sub); b.onclick = () => config?.send('match-offer-accept', { id: o.id }); return b;
      }));
    }
  }
  window.BBMatchOffers = { setup(c) { config = c; }, render,
    handle(packet) {
      if (packet.type === 'match-offers') { offers = Array.isArray(packet.payload) ? packet.payload.filter(valid) : []; render(); return true; }
      if (packet.type === 'match-offer-enter') { if (valid(packet.payload)) config?.enter(packet.payload); return true; }
      return false;
    }
  };
})();
