'use strict';

const { randomBytes } = require('node:crypto');

function createMatchOffers({ publish, send, now = Date.now, delay = 10_000, ttl = 120_000 }) {
  const candidates = new Map();
  const asList = () => [...candidates.values()].filter(c => c.offer && c.end > now()).map(c => c.offer).slice(0, 16);
  const assign = () => publish({ type: 'match-offers', payload: asList() });
  const forget = (key, entry) => {
    if (candidates.get(key) !== entry) return false;
    clearTimeout(entry.timer); clearInterval(entry.check);
    candidates.delete(key);
    return !!entry.offer;
  };

  function watch(key, owner, metadata, eligible) {
    if (!owner?.user || candidates.has(key) || candidates.size >= 200) return;
    const actor = String(owner.user.id);
    if ([...candidates.values()].some(c => c.actor === actor)) return;
    const entry = { owner, actor, eligible, offer: null, end: 0 };
    candidates.set(key, entry);
    entry.timer = setTimeout(async () => {
      if (!await Promise.resolve().then(eligible).catch(() => false)) { forget(key, entry); return; }
      if (candidates.get(key) !== entry) return;
      entry.offer = { id: randomBytes(12).toString('hex'), name: owner.user.username, ...metadata };
      entry.end = now() + ttl;
      assign();
      let checking = false;
      entry.check = setInterval(async () => {
        if (checking) return;
        checking = true;
        if (entry.end <= now() || !await Promise.resolve().then(eligible).catch(() => false)) {
          if (forget(key, entry)) assign();
        }
        checking = false;
      }, 5000);
      entry.check.unref?.();
    }, delay);
    entry.timer.unref?.();
  }

  function stop(owner) {
    let changed = false;
    for (const [key, entry] of candidates) if (entry.owner === owner) changed = forget(key, entry) || changed;
    if (changed) assign();
  }

  async function accept(ws, id) {
    const hit = [...candidates].find(([, entry]) => entry.offer?.id === id);
    if (!hit) return;
    const [key, entry] = hit;
    if (entry.actor === String(ws.user?.id)) return;
    if (entry.end <= now() || !await Promise.resolve().then(entry.eligible).catch(() => false)) {
      if (forget(key, entry)) assign();
      return;
    }
    if (candidates.get(key) === entry) send(ws, { type: 'match-offer-enter', payload: entry.offer });
  }

  return { watch, stop, accept, list: ws => send(ws, { type: 'match-offers', payload: asList() }) };
}

module.exports = { createMatchOffers };
