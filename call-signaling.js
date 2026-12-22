'use strict';
const crypto = require('crypto');

/** Blackboard-account WebRTC signaling. No media engine or TURN service is implied by this module. */
function createCallSignaling(options) {
  const { send, getUser, socketsFor, isBlocked, isBanned = () => false } = options;
  if (![send, getUser, socketsFor, isBlocked].every(f => typeof f === 'function')) throw new Error('Call adapter dependencies required');
  const now = options.now || Date.now;
  const schedule = options.schedule || ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; });
  const unschedule = options.unschedule || clearTimeout;
  const records = new Map();
  const busy = new Map();
  const invites = new Map();
  const iceRates = new Map();
  const configured = !!options.enabled && Array.isArray(options.turnUrls) && options.turnUrls.length > 0 &&
    options.turnUrls.every(url => typeof url === 'string' && url.length <= 2048 && !url.includes('@') && /^turns?:[^\s]+$/.test(url)) && typeof options.turnSecret === 'string' && options.turnSecret.length >= 24;
  const online = user => [...socketsFor(String(user.id))].filter(ws => ws.readyState === 1 && String(ws.user?.id) === String(user.id));
  const peer = user => ({ id: user.id, username: user.username, avatar: user.avatar || '' });
  const event = (ws, type, payload = {}) => send(ws, { type, payload });
  const error = (ws, code, callId, requestId) => event(ws, 'call-error', { code,
    ...(typeof callId === 'string' && /^[a-f0-9]{32}$/.test(callId) ? { callId } : {}),
    ...(typeof requestId === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(requestId) ? { requestId } : {}) });

  function iceFor(userId) {
    if (!configured) return { success: true, enabled: false, reason: 'CALLS_NOT_CONFIGURED', iceServers: [] };
    const ttl = Math.max(600, Math.min(7200, Number(options.turnTtlSeconds) || 3600));
    const username = Math.floor(now() / 1000 + ttl) + ':' + String(userId);
    const credential = crypto.createHmac('sha1', options.turnSecret).update(username).digest('base64');
    return { success: true, enabled: true, iceTransportPolicy: 'relay', expiresIn: ttl,
      iceServers: [{ urls: options.turnUrls.slice(), username, credential }] };
  }

  function finish(call, reason) {
    if (!call || !records.has(call.id)) return;
    records.delete(call.id); busy.delete(call.callerId); busy.delete(call.calleeId);
    if (call.timer) unschedule(call.timer);
    const recipients = new Set([call.callerWs, ...online({ id: call.calleeId })]);
    for (const ws of recipients) event(ws, 'call-ended', { callId: call.id, reason });
  }
  function timeout(call, ms, reason) {
    if (call.timer) unschedule(call.timer);
    call.timer = schedule(() => finish(call, reason), ms);
  }
  function participant(ws, id) {
    const call = records.get(id);
    if (!call || !ws.user) { error(ws, 'UNKNOWN_CALL', id); return null; }
    const uid = String(ws.user.id);
    if (uid !== call.callerId && uid !== call.calleeId) { error(ws, 'NOT_PARTICIPANT', id); return null; }
    return call;
  }
  function selected(ws, call) {
    if (ws !== call.callerWs && ws !== call.calleeWs) { error(ws, 'WRONG_DEVICE', call.id); return false; }
    return true;
  }
  async function invite(ws, payload) {
    const requestId = payload?.requestId;
    const reject = code => error(ws, code, null, requestId);
    if (requestId !== undefined && (typeof requestId !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(requestId))) return reject('INVALID_REQUEST');
    const mediaType = payload?.mediaType ?? 'audio';
    if (!['audio', 'video'].includes(mediaType)) return reject('INVALID_MEDIA_TYPE');
    const caller = ws.user;
    if (!caller || isBanned(caller)) return reject('UNAUTHORIZED');
    const callerId = String(caller.id);
    const history = (invites.get(callerId) || []).filter(time => now() - time < 60_000);
    if (history.length >= 5) return reject('RATE_LIMIT');
    invites.set(callerId, [...history, now()]);
    const username = typeof payload?.toUsername === 'string' ? payload.toUsername.trim() : '';
    if (!username || username.length > 40) return reject('INVALID_TARGET');
    const target = await getUser(username);
    if (!target || String(target.id) === callerId || isBanned(target)) return reject('UNAVAILABLE');
    if (await isBlocked(caller.id, target.id)) return reject('UNAVAILABLE');
    // Re-check after awaited lookups: simultaneous invites must not reserve one user twice.
    if (ws.readyState !== 1 || String(ws.user?.id) !== callerId) return;
    const calleeId = String(target.id);
    if (busy.has(callerId) || busy.has(calleeId)) return reject('BUSY');
    const receivers = online(target);
    if (!receivers.length) return reject('OFFLINE');
    const call = { id: crypto.randomBytes(16).toString('hex'), callerId, calleeId, callerWs: ws,
      calleeWs: null, state: 'ringing', mediaType, requestId, createdAt: now(), timer: null };
    records.set(call.id, call); busy.set(callerId, call.id); busy.set(calleeId, call.id);
    timeout(call, 45_000, 'no-answer');
    event(ws, 'call-ringing', { callId: call.id, peer: peer(target), mediaType, ...(requestId ? {requestId} : {}) });
    receivers.forEach(receiver => event(receiver, 'call-incoming', { callId: call.id, peer: peer(caller), mediaType }));
  }
  function accept(ws, payload) {
    const call = participant(ws, payload?.callId);
    if (!call) return;
    if (String(ws.user.id) !== call.calleeId || call.state !== 'ringing') return error(ws, 'INVALID_STATE', call.id);
    call.calleeWs = ws; call.state = 'connecting'; timeout(call, 30_000, 'setup-timeout');
    online({ id: call.calleeId }).filter(other => other !== ws).forEach(other => event(other, 'call-claimed', { callId: call.id }));
    event(call.callerWs, 'call-accepted', { callId: call.id });
    event(ws, 'call-peer-ready', { callId: call.id });
  }
  function sdp(ws, payload) {
    const call = participant(ws, payload?.callId);
    if (!call || !selected(ws, call)) return;
    const text = payload?.sdp;
    if (typeof text !== 'string' || Buffer.byteLength(text) > 48 * 1024 || !text.startsWith('v=0')) return error(ws, 'INVALID_SDP', call.id);
    if (payload.type === 'offer' && ws === call.callerWs && call.state === 'connecting') call.state = 'offered';
    else if (payload.type === 'answer' && ws === call.calleeWs && call.state === 'offered') {
      call.state = 'active'; timeout(call, 30 * 60_000, 'duration-limit');
    } else return error(ws, 'INVALID_STATE', call.id);
    event(ws === call.callerWs ? call.calleeWs : call.callerWs, 'call-sdp', { callId: call.id, type: payload.type, sdp: text });
  }
  function candidate(ws, payload) {
    const call = participant(ws, payload?.callId);
    if (!call || !selected(ws, call) || call.state === 'ringing') return;
    const uid = String(ws.user.id);
    const recent = (iceRates.get(uid) || []).filter(time => now() - time < 10_000);
    if (recent.length >= 80) return error(ws, 'ICE_RATE_LIMIT', call.id);
    iceRates.set(uid, [...recent, now()]);
    const c = payload?.candidate;
    if (c !== null && (!c || typeof c.candidate !== 'string' || c.candidate.length > 4096 ||
      c.sdpMid != null && (typeof c.sdpMid !== 'string' || c.sdpMid.length > 64) ||
      c.sdpMLineIndex != null && (!Number.isInteger(c.sdpMLineIndex) || c.sdpMLineIndex < 0 || c.sdpMLineIndex > 64))) return error(ws, 'INVALID_ICE', call.id);
    event(ws === call.callerWs ? call.calleeWs : call.callerWs, 'call-ice', { callId: call.id,
      candidate: c === null ? null : { candidate: c.candidate, sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null } });
  }
  async function handle(ws, type, payload) {
    if (!['call-invite', 'call-accept', 'call-decline', 'call-sdp', 'call-ice', 'call-hangup'].includes(type)) return false;
    if (!ws.user || ws.readyState !== 1 || isBanned(ws.user)) { error(ws, 'UNAUTHORIZED', payload?.callId, payload?.requestId); return true; }
    if (!configured) { error(ws, 'CALLS_NOT_CONFIGURED', payload?.callId, payload?.requestId); return true; }
    if (type === 'call-invite') await invite(ws, payload);
    else if (type === 'call-accept') accept(ws, payload);
    else if (type === 'call-sdp') sdp(ws, payload);
    else if (type === 'call-ice') candidate(ws, payload);
    else {
      const call = participant(ws, payload?.callId);
      if (call && (type === 'call-decline' && call.state === 'ringing' && String(ws.user.id) === call.calleeId || selected(ws, call)))
        finish(call, type === 'call-decline' ? 'declined' : 'hangup');
    }
    return true;
  }
  function disconnect(ws) {
    const id = busy.get(String(ws.user?.id));
    const call = records.get(id);
    if (call && (ws === call.callerWs || ws === call.calleeWs || call.state === 'ringing' && !online({ id: call.calleeId }).length)) finish(call, 'disconnected');
  }
  function close() { for (const call of [...records.values()]) finish(call, 'server-stopped'); invites.clear(); iceRates.clear(); }
  return { handle, disconnect, close, iceFor, records };
}
module.exports = { createCallSignaling };
