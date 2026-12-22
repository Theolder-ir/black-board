'use strict';

const { randomBytes, createHmac } = require('node:crypto');
const ROOM = /^(?:public|official|staff_private|[rp]_[a-z0-9_]{2,24})$/;
const TYPES = new Set(['watch', 'start', 'join', 'leave', 'mic', 'mute', 'kick', 'end', 'sdp', 'ice', 'audio']);
const PCM_FRAME = /^[A-Za-z0-9+/]{1280}$/;

function createTurnConfig(env = process.env, now = Date.now) {
  const urls = String(env.TURN_URLS || '').split(',').map(u => u.trim()).filter(Boolean);
  const secret = String(env.TURN_SECRET || '');
  const enabled = env.CALLS_ENABLED === '1' && secret.length >= 24 && urls.length > 0 && urls.length <= 6 &&
    urls.every(u => /^turns?:[^\s@/#]{1,250}$/.test(u));
  return { enabled, forUser(id) {
    if (!enabled) return { success: false, code: 'UNAVAILABLE' };
    const ttl = Math.max(3600, Math.min(86400, Number(env.TURN_TTL_SECONDS) || 21600));
    const username = `${Math.floor(now() / 1000) + ttl}:${id}`;
    const credential = createHmac('sha1', secret).update(username).digest('base64');
    return { success: true, iceServers: [{ urls, username, credential }], iceTransportPolicy: 'relay' };
  } };
}

function createRoomVoice({ send, authorize, canAct, onModerate, enabled, transport = 'rtc', maxMembers = 8, maxRooms = 32, now = Date.now }) {
  const sessions = new Map(), watchers = new Map(), watching = new WeakMap(), joined = new Map();
  const requests = new WeakMap(), rates = new WeakMap();
  const emit = (ws, type, payload) => send(ws, { type: 'room-voice-' + type, payload });
  const uid = ws => String(ws.user?.id || '');
  const live = ws => ws.readyState === 1 && !!uid(ws);
  const error = (ws, code) => emit(ws, 'error', { code });

  function sendState(ws, room, access) {
    const call = sessions.get(room);
    emit(ws, 'status', { room, canStart: enabled && !!access?.manage, canJoin: enabled && access?.join === true, available: enabled,
      active: !!call, callId: call?.id, count: call?.members.size || 0, limit: maxMembers, transport });
  }

  function publish(room) {
    for (const [ws, access] of watchers.get(room) || []) sendState(ws, room, access);
    const call = sessions.get(room);
    if (!call) return;
    const members = [...call.members.values()].map(p => ({ peerId: p.peerId, userId: p.uid, name: p.name, speaking: p.speaking, muted: p.muted || p.chatMuted }));
    for (const p of call.members.values()) emit(p.ws, 'roster', { callId: call.id, room, me: p.peerId, members, manage: p.manage, transport });
  }

  function end(call, reason) {
    if (sessions.get(call.room) !== call) return;
    sessions.delete(call.room);
    for (const p of call.members.values()) {
      joined.delete(p.uid);
      emit(p.ws, 'left', { callId: call.id, reason });
    }
    call.members.clear();
    publish(call.room);
  }

  function leave(call, member, reason) {
    call.members.delete(member.peerId);
    joined.delete(member.uid);
    emit(member.ws, 'left', { callId: call.id, reason });
    publish(call.room);
  }

  function unwatch(ws) {
    const room = watching.get(ws), map = watchers.get(room);
    if (map) { map.delete(ws); if (!map.size) watchers.delete(room); }
    watching.delete(ws);
  }

  function rate(ws, signal) {
    const t = now();
    const data = rates.get(ws) || {};
    const key = signal ? 'signal' : 'action';
    const slot = data[key];
    if (!slot || t - slot.at >= 10_000) data[key] = { at: t, n: 1 };
    else if (++slot.n > (signal ? 240 : 24)) return false;
    rates.set(ws, data);
    return true;
  }

  function relay(call, member, op, packet) {
    const target = call.members.get(packet.to);
    if (!target || target === member || !live(target.ws)) return;
    if (op === 'sdp') {
      const { type, sdp } = packet;
      if (!['offer', 'answer'].includes(type) || typeof sdp !== 'string' || Buffer.byteLength(sdp) > 20 * 1024 ||
          !sdp.startsWith('v=0') || !/(?:^|\r?\n)m=audio /.test(sdp) || /(?:^|\r?\n)m=(?!audio )/.test(sdp) ||
          (sdp.match(/(?:^|\r?\n)m=audio /g) || []).length !== 1) return;
      emit(target.ws, op, { callId: call.id, from: member.peerId, type, sdp });
      return;
    }
    const c = packet.candidate;
    if (!c || typeof c.candidate !== 'string' || c.candidate.length > 1500 ||
        (c.sdpMid != null && (typeof c.sdpMid !== 'string' || c.sdpMid.length > 64)) ||
        (c.sdpMLineIndex != null && c.sdpMLineIndex !== 0)) return;
    emit(target.ws, op, { callId: call.id, from: member.peerId,
      candidate: { candidate: c.candidate, sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null,
        ...(typeof c.usernameFragment === 'string' && c.usernameFragment.length <= 256 ? { usernameFragment:c.usernameFragment } : {}) } });
  }

  async function handle(ws, type, packet = {}) {
    if (typeof type !== 'string' || !type.startsWith('room-voice-')) return false;
    const op = type.slice(11);
    if (!TYPES.has(op) || !live(ws) || !packet || typeof packet !== 'object') return true;
    const signal = op === 'sdp' || op === 'ice';
    if (op !== 'audio' && !rate(ws, signal)) return true;
    const room = typeof packet.room === 'string' && ROOM.test(packet.room) ? packet.room : '';
    const userId = uid(ws);
    if (op === 'watch') {
      unwatch(ws);
      const token = {};
      requests.set(ws, token);
      if (!room) return true;
      if (!enabled) { sendState(ws, room, null); return true; }
      const access = await authorize(ws.user, room);
      if (!live(ws) || token !== requests.get(ws)) return true;
      if (!access) { emit(ws, 'status', { room, available: false, active: false }); return true; }
      if (!watchers.has(room)) watchers.set(room, new Map());
      watchers.get(room).set(ws, access);
      watching.set(ws, room);
      sendState(ws, room, access);
      return true;
    }
    if (!enabled) { error(ws, 'UNAVAILABLE'); return true; }
    if (op === 'end' && room) {
      const call = sessions.get(room);
      if (!call || call.id !== packet.callId || watching.get(ws) !== room) return true;
      const access = await authorize(ws.user, room);
      if (live(ws) && access?.manage) end(call, 'ended');
      else error(ws, 'DENIED');
      return true;
    }
    if (op === 'start' || op === 'join') {
      if (!room || watching.get(ws) !== room) { error(ws, 'DENIED'); return true; }
      const access = await authorize(ws.user, room);
      if (!live(ws) || watching.get(ws) !== room) return true;
      if (!access || (op === 'start' && !access.manage)) { error(ws, 'DENIED'); return true; }
      if (op === 'join' && access.join !== true) { error(ws, 'PREMIUM'); return true; }
      const existing = joined.get(userId);
      if (existing) {
        if (existing.member.ws === ws && existing.call.room === room) publish(room);
        else error(ws, 'BUSY');
        return true;
      }
      let call = sessions.get(room);
      if (!call && op === 'start') {
        if (sessions.size >= maxRooms) { error(ws, 'FULL'); return true; }
        call = { room, id: randomBytes(16).toString('hex'), members: new Map(), kicked: new Set(), muted: new Set() };
        sessions.set(room, call);
      }
      if (op === 'start' && access.join !== true) { publish(room); emit(ws, 'started', { room }); return true; }
      if (!call || (op === 'join' && packet.callId && packet.callId !== call.id)) { error(ws, 'NOT_ACTIVE'); return true; }
      if (call.kicked.has(userId)) { error(ws, 'KICKED'); return true; }
      if (call.members.size >= maxMembers) { error(ws, 'FULL'); return true; }
      const member = { ws, uid: userId, peerId: randomBytes(12).toString('hex'), name: ws.user.username,
        manage: !!access.manage, speaking: false, muted: call.muted.has(userId), chatMuted: !!access.muted, micRevision: 0 };
      call.members.set(member.peerId, member);
      joined.set(userId, { call, member });
      publish(room);
      return true;
    }
    const entry = joined.get(userId);
    if (!entry || entry.member.ws !== ws || packet.callId !== entry.call.id) return true;
    const { call, member } = entry;
    if (op === 'audio') {
      if (transport !== 'ws' || !member.speaking || member.muted || member.chatMuted || typeof packet.frame !== 'string' || !PCM_FRAME.test(packet.frame)) return true;
      const t = now();
      const bucket = member.frames || (member.frames = { at:t, tokens:9 });
      bucket.tokens = Math.min(9, bucket.tokens + Math.max(0, t - bucket.at) * .028);
      bucket.at = t;
      if (bucket.tokens < 1) return true;
      bucket.tokens--;
      const payload = { callId: call.id, from: member.peerId, frame: packet.frame };
      for (const p of call.members.values()) {
        // رله صدای کهنه را کنار می‌گذارد تا پشتِ شبکهٔ کند جمع نشود و گپ متوقف نشود.
        if (p !== member && live(p.ws) && (p.ws.bufferedAmount || 0) < 16384) emit(p.ws, 'audio', payload);
      }
      return true;
    }
    if (signal) { if (transport === 'rtc') relay(call, member, op, packet); return true; }
    if (op === 'leave') { leave(call, member, 'leave'); return true; }
    if (op === 'mic') {
      const revision = ++member.micRevision;
      if (!packet.on) { if (member.speaking) { member.speaking = false; publish(call.room); } return true; }
      const access = await authorize(ws.user, call.room);
      if (joined.get(userId) !== entry || revision !== member.micRevision) return true;
      if (!access || access.join !== true) { leave(call, member, 'denied'); return true; }
      member.chatMuted = !!access.muted;
      if (member.muted || member.chatMuted) { member.speaking = false; publish(call.room); error(ws, 'MUTED'); return true; }
      member.speaking = true;
      publish(call.room);
      return true;
    }
    const access = await authorize(ws.user, call.room);
    if (joined.get(userId) !== entry) return true;
    if (!access?.manage) { error(ws, 'DENIED'); return true; }
    if (op === 'end') { end(call, 'ended'); return true; }
    const target = call.members.get(packet.to);
    if (!target || target === member || !(await canAct(ws.user, target.ws.user, call.room))) { error(ws, 'DENIED'); return true; }
    if (joined.get(userId) !== entry || call.members.get(target.peerId) !== target) return true;
    if (op === 'kick') {
      if (call.kicked.size >= 500) { error(ws, 'DENIED'); return true; }
      call.kicked.add(target.uid);
      leave(call, target, 'kicked');
      onModerate?.(ws.user, 'call_kick', target.uid, call.room);
    } else if (op === 'mute') {
      if (packet.on === false) call.muted.delete(target.uid);
      else if (call.muted.size < 500) call.muted.add(target.uid);
      else { error(ws, 'DENIED'); return true; }
      target.muted = packet.on !== false;
      if (target.muted) { target.speaking = false; target.micRevision++; }
      publish(call.room);
      onModerate?.(ws.user, target.muted ? 'call_mute' : 'call_unmute', target.uid, call.room);
    }
    return true;
  }

  function disconnect(ws) {
    unwatch(ws);
    requests.delete(ws);
    const entry = joined.get(uid(ws));
    if (entry?.member.ws === ws) leave(entry.call, entry.member, 'disconnected');
  }

  function penalty(room, id, kind, active) {
    if (kind === 'ban' && active && room) for (const ws of watchers.get(room)?.keys() || []) {
      if (uid(ws) === String(id)) { unwatch(ws); emit(ws, 'status', { room, available: false, active: false }); }
    }
    const entry = joined.get(String(id));
    if (!entry || (room && entry.call.room !== room)) return;
    if (kind === 'ban' && active) leave(entry.call, entry.member, 'denied');
    else if (kind === 'mute') {
      entry.member.chatMuted = active;
      if (active) { entry.member.speaking = false; entry.member.micRevision++; }
      publish(entry.call.room);
    }
  }

  function closeRoom(room) {
    for (const ws of watchers.get(room)?.keys() || []) {
      unwatch(ws); emit(ws, 'status', { room, available: false, active: false });
    }
    const call = sessions.get(room); if (call) end(call, 'ended');
  }
  function close() { for (const call of sessions.values()) end(call, 'ended'); }
  return { handle, disconnect, penalty, closeRoom, close };
}

module.exports = { createRoomVoice, createTurnConfig };
