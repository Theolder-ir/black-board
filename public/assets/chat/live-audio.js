(() => {
  'use strict';
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const rate = 12000, frameSize = 480;
  let ctx, microphone, processor, sink, stream;
  const lanes = new Map();

  function arm() {
    if (!AudioCtx) return false;
    if (!ctx || ctx.state === 'closed') ctx = new AudioCtx();
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    return true;
  }

  function stopInput() {
    if (processor) processor.onaudioprocess = null;
    for (const node of [microphone, processor, sink]) { try { node?.disconnect(); } catch (_) {} }
    microphone = processor = sink = stream = null;
  }

  function capture(media, send) {
    if (stream === media) return;
    stopInput();
    try {
      if (!media || !arm()) return;
      microphone = ctx.createMediaStreamSource(media);
      processor = ctx.createScriptProcessor(1024, 1, 1);
      sink = ctx.createGain(); sink.gain.value = 0;
      const frame = new Uint8Array(frameSize * 2), view = new DataView(frame.buffer);
      let pos = 0, phase = 0, sum = 0, count = 0;
      processor.onaudioprocess = evt => {
        const samples = evt.inputBuffer.getChannelData(0);
        for (let i = 0; i < samples.length; i++) {
          sum += samples[i]; count++; phase += rate;
          if (phase < ctx.sampleRate) continue;
          phase -= ctx.sampleRate;
          view.setInt16(pos++ * 2, Math.max(-32768, Math.min(32767, Math.round(sum / count * 32768))), true);
          sum = 0; count = 0;
          if (pos === frameSize) {
            let bytes = ''; for (let j = 0; j < frame.length; j++) bytes += String.fromCharCode(frame[j]);
            send(btoa(bytes)); pos = 0;
          }
        }
      };
      microphone.connect(processor); processor.connect(sink); sink.connect(ctx.destination);
      stream = media;
    } catch (_) { stopInput(); }
  }

  function discard(key) {
    const lane = lanes.get(key);
    if (!lane) return;
    for (const node of lane.nodes) { try { node.stop(); } catch (_) {} }
    lanes.delete(key);
  }

  function play(key, encoded) {
    if (!ctx || ctx.state !== 'running' || typeof encoded !== 'string' || encoded.length !== 1280) return;
    try {
      const raw = atob(encoded);
      if (raw.length !== frameSize * 2) return;
      let lane = lanes.get(key);
      const t = ctx.currentTime;
      // Packet jitter is expected on the relay. Keep a short playout buffer and
      // let it drain instead of interrupting all the audio already scheduled.
      if (lane && lane.until > t + .28) return;
      if (!lane) { lane = { until: 0, nodes: new Set() }; lanes.set(key, lane); }
      const buf = ctx.createBuffer(1, frameSize, rate), values = buf.getChannelData(0);
      for (let i=0; i<frameSize; i++) {
        const n = raw.charCodeAt(2*i) | (raw.charCodeAt(2*i+1) << 8);
        values[i] = (n >= 32768 ? n - 65536 : n) / 32768;
      }
      const s = ctx.createBufferSource(); s.buffer = buf; s.connect(ctx.destination);
      const at = lane.until > t + .008 ? lane.until : t + .115;
      lane.until = at + frameSize / rate; lane.nodes.add(s);
      s.onended = () => { lane.nodes.delete(s); s.disconnect(); };
      s.start(at);
    } catch (_) {}
  }

  function reset() {
    stopInput(); for (const key of lanes.keys()) discard(key);
    if (ctx && ctx.state !== 'closed') ctx.close().catch(() => {});
    ctx = null;
  }
  window.BBLiveAudio = { supported: Boolean(AudioCtx), arm, capture, stopInput, play, discard, reset, blocked: () => ctx?.state === 'suspended', silence() { for (const key of lanes.keys()) discard(key); } };
})();
