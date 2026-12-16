/*
 * iAssist by AK — live listening engine (shared by Capture & transcript and AK Quick Answer).
 *
 * What it does
 *  - Opens the microphone with echo-cancellation, noise-suppression and auto-gain.
 *  - Watches the sound level continuously and cuts the audio into short utterances
 *    (a pause of ~0.65 s ends one) so each utterance can be transcribed + translated at once.
 *  - Quiet / far-away voices: the speech threshold adapts to the room's noise floor
 *    (three sensitivity levels) and every utterance is volume-normalised before upload.
 *  - Keeps ~0.3 s of "pre-roll" so the first syllable is never clipped.
 *  - Encodes each utterance as 16 kHz mono WAV (works on every browser, incl. iPhone Safari).
 *
 * It also provides AkPlayer (plays the spoken answer; unlocked by a tap so phones allow it
 * and the sound follows the phone's output, e.g. Bluetooth headphones) and a female-voice
 * fallback using the browser's built-in voices.
 */
(function () {
  'use strict';
  const TARGET_RATE = 16000;
  const FRAME = 2048;

  const LEVELS = {
    normal: { mult: 3.0, minAbs: 0.006 },
    high:   { mult: 2.2, minAbs: 0.0025 },
    max:    { mult: 1.7, minAbs: 0.0013 }
  };

  const WORKLET_SRC = `
    class AkTap extends AudioWorkletProcessor {
      constructor(){ super(); this.buf = new Float32Array(${FRAME}); this.n = 0; }
      process(inputs){
        const ch = inputs[0] && inputs[0][0];
        if (!ch) return true;
        for (let i = 0; i < ch.length; i++) {
          this.buf[this.n++] = ch[i];
          if (this.n === ${FRAME}) { this.port.postMessage(this.buf.slice(0)); this.n = 0; }
        }
        return true;
      }
    }
    registerProcessor('ak-tap', AkTap);
  `;

  function downsample(f32, inRate) {
    if (inRate === TARGET_RATE) return f32;
    const ratio = inRate / TARGET_RATE;
    const n = Math.floor(f32.length / ratio);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const s = Math.floor(i * ratio);
      const e = Math.min(f32.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      for (let j = s; j < e; j++) sum += f32[j];
      out[i] = sum / Math.max(1, e - s);
    }
    return out;
  }

  function encodeWav(f32, rate) {
    const buf = new ArrayBuffer(44 + f32.length * 2);
    const v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + f32.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, f32.length * 2, true);
    for (let i = 0; i < f32.length; i++) {
      const s = Math.max(-1, Math.min(1, f32[i]));
      v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  /** Pure segmentation core (no browser APIs) so it can be unit-tested. */
  class Segmenter {
    constructor(opts) {
      opts = opts || {};
      this.rate = opts.sampleRate || 48000;
      this.level = LEVELS[opts.sensitivity] || LEVELS.high;
      this.silenceSec = (opts.silenceMs ?? 420) / 1000;
      this.maxSec = opts.maxSegmentSec ?? 4.5;
      this.minVoicedFrames = 3;
      this.onSegment = opts.onSegment || function () {};
      this.onLevel = opts.onLevel || function () {};
      this.floor = 0.003;
      this.preroll = [];
      this.prerollMax = Math.ceil(0.3 * this.rate / FRAME) + 1;
      this.reset();
    }
    reset() { this.speaking = false; this.seg = []; this.voiced = 0; this.t = 0; this.lastVoice = 0; this.segLen = 0; }
    setSensitivity(name) { this.level = LEVELS[name] || this.level; }
    threshold() { return Math.max(this.level.minAbs, this.floor * this.level.mult); }
    push(frame) {
      let sum = 0;
      for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
      const rms = Math.sqrt(sum / frame.length);
      const dt = frame.length / this.rate;
      this.t += dt;
      const thr = this.threshold();
      const voiced = rms > thr;
      this.onLevel(Math.min(1, rms / (thr * 3)), this.speaking);
      if (!this.speaking) {
        // Track the room's noise floor only while nobody is talking.
        this.floor = Math.min(0.05, Math.max(0.0005, this.floor * 0.96 + rms * 0.04));
        this.preroll.push(frame);
        if (this.preroll.length > this.prerollMax) this.preroll.shift();
        if (voiced) {
          this.speaking = true;
          this.seg = this.preroll.slice();
          this.preroll = [];
          this.segLen = this.seg.length * FRAME / this.rate;
          this.voiced = 1;
          this.lastVoice = this.t;
        }
        return;
      }
      this.seg.push(frame);
      this.segLen += dt;
      if (voiced) { this.voiced++; this.lastVoice = this.t; }
      const silentFor = this.t - this.lastVoice;
      if (silentFor >= this.silenceSec) return this.finish('pause');
      // Very long talk: cut at the first quiet moment after maxSec (hard cut 2 s later).
      if (this.segLen >= this.maxSec && (rms < thr * 1.6 || this.segLen >= this.maxSec + 2)) this.finish('length', true);
    }
    finish(reason, continueSpeaking) {
      const frames = this.seg;
      const voiced = this.voiced;
      this.seg = []; this.voiced = 0; this.segLen = 0;
      this.speaking = !!continueSpeaking;
      if (continueSpeaking) this.lastVoice = this.t;
      if (voiced < this.minVoicedFrames) return;
      let total = 0; frames.forEach(f => total += f.length);
      const all = new Float32Array(total);
      let o = 0; frames.forEach(f => { all.set(f, o); o += f.length; });
      const mono = downsample(all, this.rate);
      let peak = 0;
      for (let i = 0; i < mono.length; i++) { const a = Math.abs(mono[i]); if (a > peak) peak = a; }
      // Make quiet speech loud enough for recognition (up to 30x), never clip.
      const gain = peak > 0.0008 ? Math.min(30, 0.85 / peak) : 1;
      if (gain !== 1) for (let i = 0; i < mono.length; i++) mono[i] *= gain;
      this.onSegment({ blob: encodeWav(mono, TARGET_RATE), seconds: mono.length / TARGET_RATE, reason: reason, gain: gain });
    }
    flush() { if (this.speaking) this.finish('stop'); this.speaking = false; this.preroll = []; }
  }

  class LiveListener {
    constructor(opts) {
      this.opts = opts || {};
      this.paused = false; this.muted = false; this.running = false;
    }
    async start() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('This browser cannot use the microphone. Open the app over HTTPS in a current Chrome, Edge or Safari.');
      }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) throw new Error('This browser does not support Web Audio.');
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      this.ctx = new AC({ latencyHint: 'interactive' });
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      this.seg = new Segmenter({
        sampleRate: this.ctx.sampleRate,
        sensitivity: this.opts.sensitivity,
        silenceMs: this.opts.silenceMs,
        maxSegmentSec: this.opts.maxSegmentSec,
        onSegment: s => { if (!this.paused && !this.muted) this.opts.onSegment && this.opts.onSegment(s); },
        onLevel: (l, sp) => this.opts.onLevel && this.opts.onLevel(l, sp)
      });
      const src = this.ctx.createMediaStreamSource(this.stream);
      const sink = this.ctx.createGain(); sink.gain.value = 0; sink.connect(this.ctx.destination);
      const onFrame = f => {
        if (this.paused || this.muted) { this.seg.reset(); this.seg.preroll = []; return; }
        this.seg.push(f);
      };
      let ok = false;
      if (this.ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
        try {
          const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
          await this.ctx.audioWorklet.addModule(url);
          URL.revokeObjectURL(url);
          this.node = new AudioWorkletNode(this.ctx, 'ak-tap');
          this.node.port.onmessage = e => onFrame(e.data);
          src.connect(this.node); this.node.connect(sink);
          ok = true;
        } catch (e) { ok = false; }
      }
      if (!ok) {
        this.node = this.ctx.createScriptProcessor(FRAME, 1, 1);
        this.node.onaudioprocess = e => onFrame(new Float32Array(e.inputBuffer.getChannelData(0)));
        src.connect(this.node); this.node.connect(sink);
      }
      this.running = true;
      // Keep the screen awake so the phone does not stop the microphone.
      try { if (navigator.wakeLock) this.wake = await navigator.wakeLock.request('screen'); } catch (e) { /* optional */ }
      // If the headset or mic is unplugged mid-meeting, tell the page.
      this.stream.getAudioTracks().forEach(t => { t.onended = () => this.opts.onEnded && this.opts.onEnded(); });
    }
    setSensitivity(n) { if (this.seg) this.seg.setSensitivity(n); }
    /** Call when the page becomes visible again: phones may suspend audio and release the wake lock. */
    async wakeUp() {
      try { if (this.ctx && this.ctx.state !== 'running') await this.ctx.resume(); } catch (e) {}
      try { if (this.running && navigator.wakeLock && (!this.wake || this.wake.released)) this.wake = await navigator.wakeLock.request('screen'); } catch (e) {}
    }
    pause() { this.paused = true; if (this.seg) this.seg.flush(); }
    resume() { this.paused = false; }
    /** Mute while the app is speaking so it never hears its own voice. */
    setMuted(m) { this.muted = !!m; if (m && this.seg) { this.seg.reset(); this.seg.preroll = []; } }
    stop() {
      this.running = false;
      try { if (this.seg && !this.paused) this.seg.flush(); } catch (e) {}
      try { this.node && this.node.disconnect(); } catch (e) {}
      try { this.stream && this.stream.getTracks().forEach(t => t.stop()); } catch (e) {}
      try { this.ctx && this.ctx.close(); } catch (e) {}
      try { this.wake && this.wake.release(); } catch (e) {}
      this.stream = null; this.ctx = null; this.node = null; this.wake = null;
    }
  }

  /** Send results to the page in the order they were spoken, even if requests finish out of order. */
  function orderedRunner() {
    let tail = Promise.resolve();
    return function run(work, apply) {
      const p = Promise.resolve().then(work);       // starts immediately (parallel network calls)
      tail = tail.then(() => p.then(apply, err => apply(null, err)));
      return tail;
    };
  }

  class AkPlayer {
    constructor() { this.ctx = null; this.src = null; }
    /** Call from a tap/click handler. Phones refuse to play audio until the page has done this once. */
    unlock() {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!this.ctx) this.ctx = new AC();
      if (this.ctx.state === 'suspended') this.ctx.resume();
      try {
        const b = this.ctx.createBuffer(1, 1, 22050), s = this.ctx.createBufferSource();
        s.buffer = b; s.connect(this.ctx.destination); s.start(0);
      } catch (e) {}
    }
    async playWav(arrayBuffer) {
      this.stop();
      this.unlock();
      const buf = await this.ctx.decodeAudioData(arrayBuffer.slice(0));
      const s = this.ctx.createBufferSource();
      s.buffer = buf; s.connect(this.ctx.destination);
      this.src = s;
      return new Promise(res => { s.onended = () => { if (this.src === s) this.src = null; res(); }; s.start(0); });
    }
    stop() { try { this.src && this.src.stop(); } catch (e) {} this.src = null; }
  }

  const FEMALE = /female|woman|samantha|karen|moira|tessa|serena|victoria|susan|zira|hazel|aria|jenny|libby|sonia|natasha|catherine|heera|kalpana|neerja|swara|fiona|allison|ava|joanna|amelie|hortense|marie|anna|katja|helena|laila|zariyah|google us english|google uk english female/i;
  function pickFemaleVoice(lang) {
    if (!('speechSynthesis' in window)) return null;
    const want = String(lang || 'en').slice(0, 2).toLowerCase();
    const pool = speechSynthesis.getVoices().filter(v => v.lang.toLowerCase().startsWith(want));
    return pool.find(v => FEMALE.test(v.name)) || pool[0] || null;
  }
  /** Browser-voice fallback (used only if the server voice is unavailable). */
  function speakFallback(text, lang) {
    return new Promise(res => {
      if (!('speechSynthesis' in window)) return res();
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      const v = pickFemaleVoice(lang || 'en');
      if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-US';
      u.pitch = 1.1; u.rate = 1.03;
      u.onend = u.onerror = () => res();
      speechSynthesis.speak(u);
    });
  }
  if ('speechSynthesis' in window) { speechSynthesis.getVoices(); speechSynthesis.onvoiceschanged = () => speechSynthesis.getVoices(); }

  window.AK = { LiveListener, Segmenter, AkPlayer, orderedRunner, speakFallback, encodeWav, LEVELS };
})();
