(() => {
  'use strict';
  let options, active = false, generation = 0, pending = false;
  const items = new Map();
  function add(item) {
    if (!item || !/^(?:[a-f0-9]{32}|audit-\d+)$/.test(item.id) || items.has(item.id)) return false;
    items.set(item.id, item);
    if (items.size > 200) items.delete(items.keys().next().value);
    return true;
  }
  function append(item) { if (active && add(item)) options.render([item], false); }
  function close() {
    if (!active) return;
    generation++; active = false; items.clear();
    options.send('staff-room-watch', { on: false });
  }
  async function refresh() {
    const epoch = generation;
    try {
      const r = await fetch('/api/staff-room', { headers: { Authorization: 'Bearer ' + options.token() }, cache: 'no-store' });
      const data = await r.json();
      if (!active || epoch !== generation) return;
      if (!r.ok || !data.success) throw Error();
      for (const item of data.items || []) { if (!add(item) && items.has(item.id)) items.set(item.id, item); }
      options.render([...items.values()].sort((a,b) => Number(a.time) - Number(b.time)), true);
    } catch (_) { if (active && epoch === generation) options.notify('دسترسی به اتاق پرسنل ممکن نیست', 'error'); }
  }
  async function post(text) {
    if (!active || pending) return false;
    pending = true;
    const epoch = generation;
    try {
      const r = await fetch('/api/staff-room', { method: 'POST', headers: { Authorization: 'Bearer ' + options.token(), 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
      const data = await r.json();
      if (!r.ok || !data.success) throw Error();
      if (epoch === generation) append(data.item);
      return true;
    } catch (_) { options.notify('ارسال پیام ناموفق بود', 'error'); return false; }
    finally { pending = false; }
  }
  function reconnect() { if (active) { options.send('staff-room-watch', { on: true }); refresh(); } }
  window.BBStaffRoom = { setup(config) { options = config; }, close, append, post, reconnect,
    pollUpdate(update) {
      const item = items.get(update.messageId);
      if (item?.poll) item.poll = { ...item.poll, ...update.poll };
    }, open() {
    if (active || !options) return;
    generation++; active = true;
    reconnect();
  } };
})();
