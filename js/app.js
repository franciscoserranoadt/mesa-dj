/* =========================================================
   PULSO DJ — mesa de mezclas para móvil y tablet
   Web Audio API, sin librerías externas.
   ========================================================= */
(() => {
'use strict';

// ---------------------------------------------------------------- utilidades
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fmt = s => { s = Math.max(0, s); const m = Math.floor(s / 60); return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem('pulso.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('pulso.' + k, JSON.stringify(v)); } catch (e) {} }
};
let toastT;
function toast(msg, ms = 2200) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
}
const CFG = window.PULSO_CONFIG || {};
const BASE = /^https?:$/.test(location.protocol) ? './' : (CFG.pagesUrl || './');

// Colores de la rueda Camelot (1..12)
const CAMELOT_COLORS = ['#ff6b9a', '#ff7b54', '#ffb347', '#ffe066', '#c6f36b', '#6ee7a8', '#4fe0d1', '#4cc3ff', '#6f9bff', '#9a85ff', '#d27dff', '#ff7ad9'];
const keyColor = c => c ? CAMELOT_COLORS[(parseInt(c) - 1) % 12] : '#777';
function keyMatch(a, b) {
  if (!a || !b) return 0;
  const na = parseInt(a), nb = parseInt(b), la = a.slice(-1), lb = b.slice(-1);
  if (a === b) return 2;
  if (la === lb && (Math.abs(na - nb) === 1 || Math.abs(na - nb) === 11)) return 1;
  if (na === nb) return 1;
  return 0;
}

// ---------------------------------------------------------------- ajustes
const settings = Object.assign({ skin: 'neon', pitchRange: 8, xfCurve: 'smooth', zoom: 8, limiter: 'on' }, store.get('settings', {}));
const saveSettings = () => store.set('settings', settings);

// ---------------------------------------------------------------- motor de audio
let ctx = null, master = null, keylockReady = false;
function ensureAudio() {
  if (ctx) { if (ctx.state !== 'running') ctx.resume(); return ctx; }
  ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
  master = {};
  master.sum = ctx.createGain();
  master.vol = ctx.createGain(); master.vol.gain.value = 0.85;
  master.lim = ctx.createDynamicsCompressor();
  Object.assign(master.lim, {});
  master.lim.threshold.value = -2; master.lim.knee.value = 0; master.lim.ratio.value = 20;
  master.lim.attack.value = 0.002; master.lim.release.value = 0.12;
  master.out = ctx.createGain();
  master.sum.connect(master.vol);
  applyLimiter();
  master.split = ctx.createChannelSplitter(2);
  master.anL = ctx.createAnalyser(); master.anR = ctx.createAnalyser();
  master.anL.fftSize = master.anR.fftSize = 1024;
  master.out.connect(master.split); master.split.connect(master.anL, 0); master.split.connect(master.anR, 1);
  master.out.connect(ctx.destination);
  master.rec = ctx.createMediaStreamDestination();
  master.out.connect(master.rec);
  decks.forEach(d => d.init());
  applyMasterVolume(); applyXfader();
  // keylock: el módulo se carga aparte; mientras tanto el audio va directo
  if (ctx.audioWorklet) {
    ctx.audioWorklet.addModule('js/keylock-worklet.js').then(() => {
      keylockReady = true;
      decks.forEach(d => d.attachKeylock());
    }).catch(e => { console.warn('keylock no disponible', e); });
  }
  return ctx;
}
function applyLimiter() {
  if (!master) return;
  try { master.vol.disconnect(); master.lim.disconnect(); } catch (e) {}
  if (settings.limiter === 'on') { master.vol.connect(master.lim); master.lim.connect(master.out); }
  else master.vol.connect(master.out);
}

function makeIR(sec = 2.8) {
  const n = Math.floor(ctx.sampleRate * sec), b = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c); let lp = 0;
    for (let i = 0; i < n; i++) { lp = lp * 0.6 + (Math.random() * 2 - 1) * 0.4; d[i] = lp * Math.pow(1 - i / n, 3.2); }
  }
  return b;
}

// Efectos por plato: ECO, REVERB, FLANGER, CRUSH
const FX_LIST = [
  { id: 'echo', name: 'ECO' }, { id: 'reverb', name: 'REVERB' }, { id: 'flanger', name: 'FLANGER' }, { id: 'crush', name: 'CRUSH' }
];
function buildFx(deck) {
  const fx = {};
  { // eco sincronizado al BPM (corchea con puntillo)
    const i = ctx.createGain(), d = ctx.createDelay(4), fb = ctx.createGain(), lp = ctx.createBiquadFilter(), o = ctx.createGain();
    fb.gain.value = 0.5; lp.type = 'lowpass'; lp.frequency.value = 4500;
    i.connect(d); d.connect(lp); lp.connect(fb); fb.connect(d); lp.connect(o);
    fx.echo = { in: i, out: o, insert: false, bpm(b) { d.delayTime.setTargetAtTime(60 / b * 0.75, ctx.currentTime, 0.05); } };
  }
  { // reverb
    const i = ctx.createGain(), cv = ctx.createConvolver(), o = ctx.createGain();
    cv.buffer = makeIR(); o.gain.value = 1.4; i.connect(cv); cv.connect(o);
    fx.reverb = { in: i, out: o, insert: false, bpm() {} };
  }
  { // flanger
    const i = ctx.createGain(), d = ctx.createDelay(0.05), lfo = ctx.createOscillator(), dep = ctx.createGain(), fb = ctx.createGain(), o = ctx.createGain();
    d.delayTime.value = 0.004; lfo.frequency.value = 0.25; dep.gain.value = 0.0028; fb.gain.value = 0.7;
    lfo.connect(dep); dep.connect(d.delayTime); lfo.start();
    i.connect(d); d.connect(fb); fb.connect(d); d.connect(o); i.connect(o);
    fx.flanger = { in: i, out: o, insert: true, bpm(b) { lfo.frequency.setValueAtTime(b / 60 / 8, ctx.currentTime); } };
  }
  { // bitcrusher
    const i = ctx.createGain(), ws = ctx.createWaveShaper(), lp = ctx.createBiquadFilter(), o = ctx.createGain();
    const c = new Float32Array(4096); for (let k = 0; k < c.length; k++) { const x = k / 2048 - 1; c[k] = Math.round(x * 6) / 6; }
    ws.curve = c; lp.type = 'lowpass'; lp.frequency.value = 6000; o.gain.value = 0.9;
    i.connect(ws); ws.connect(lp); lp.connect(o);
    fx.crush = { in: i, out: o, insert: true, bpm() {} };
  }
  Object.values(fx).forEach(f => f.out.connect(deck.n.fxRet));
  return fx;
}

// ---------------------------------------------------------------- plato
class Deck {
  constructor(i) {
    this.i = i; this.buffer = null; this.meta = null; this.src = null; this.srcGain = null;
    this.playing = false; this.offset = 0; this.t0 = 0; this.curRate = 1; this.pitch = 0; this.nudge = 0;
    this.cue = 0; this.hot = [null, null, null, null]; this.loop = null; this.sync = false;
    this.fxOn = null; this.fxWet = 0.5; this.wave = null; this.loading = false;
    this.ui = {};
  }
  get bpm() { return this.meta ? this.meta.bpm : 0; }
  get rate() { return 1 + this.pitch; }
  get effRate() { return this.rate * (1 + this.nudge); }
  get liveBpm() { return this.bpm * this.rate; }
  get beatLen() { return this.bpm ? 60 / this.bpm : 0.5; }
  get firstBeat() { return this.meta ? (this.meta.firstBeat || 0) : 0; }
  get duration() { return this.buffer ? this.buffer.duration : 0; }

  init() {
    const n = this.n = {};
    n.pre = ctx.createGain();            // entrada del plato (aquí se inserta el keylock)
    n.trim = ctx.createGain();
    n.pre.connect(n.trim);
    n.low = ctx.createBiquadFilter(); n.low.type = 'lowshelf'; n.low.frequency.value = 180;
    n.mid = ctx.createBiquadFilter(); n.mid.type = 'peaking'; n.mid.frequency.value = 1100; n.mid.Q.value = 0.7;
    n.high = ctx.createBiquadFilter(); n.high.type = 'highshelf'; n.high.frequency.value = 4500;
    n.filt = ctx.createBiquadFilter(); n.filt.type = 'lowpass'; n.filt.frequency.value = 22000; n.filt.Q.value = 0.7;
    n.dry = ctx.createGain(); n.fxSend = ctx.createGain(); n.fxSend.gain.value = 0; n.fxRet = ctx.createGain();
    n.fader = ctx.createGain(); n.xf = ctx.createGain();
    n.an = ctx.createAnalyser(); n.an.fftSize = 1024;
    n.trim.connect(n.low); n.low.connect(n.mid); n.mid.connect(n.high); n.high.connect(n.filt);
    n.filt.connect(n.dry); n.filt.connect(n.fxSend); n.dry.connect(n.fader); n.fxRet.connect(n.fader);
    n.fader.connect(n.an); n.fader.connect(n.xf); n.xf.connect(master.sum);
    this.fx = buildFx(this);
    // aplica el estado de los controles
    Object.entries(this.params || {}).forEach(([k, v]) => this.set(k, v));
  }

  set(param, v) {
    this.params = this.params || {}; this.params[param] = v;
    if (!ctx) return;
    const n = this.n, now = ctx.currentTime, T = 0.015;
    const eqDb = x => x < 0 ? (x <= -0.98 ? -40 : x * 26) : x * 6;
    switch (param) {
      case 'trim': n.trim.gain.setTargetAtTime(Math.pow(10, v * 12 / 20), now, T); break;
      case 'hi': n.high.gain.setTargetAtTime(eqDb(v), now, T); break;
      case 'mid': n.mid.gain.setTargetAtTime(eqDb(v), now, T); break;
      case 'low': n.low.gain.setTargetAtTime(eqDb(v), now, T); break;
      case 'filter': {
        if (Math.abs(v) < 0.03) { n.filt.type = 'lowpass'; n.filt.frequency.setTargetAtTime(22000, now, T); n.filt.Q.value = 0.7; }
        else if (v < 0) { n.filt.type = 'lowpass'; n.filt.Q.value = 1.6; n.filt.frequency.setTargetAtTime(20000 * Math.pow(60 / 20000, -v), now, T); }
        else { n.filt.type = 'highpass'; n.filt.Q.value = 1.6; n.filt.frequency.setTargetAtTime(20 * Math.pow(9000 / 20, v), now, T); }
        break;
      }
      case 'fader': n.fader.gain.setTargetAtTime(v * v, now, T); break;
    }
  }

  // ---- posición y transporte
  // Todo cambio (arrancar, parar, saltar, cambiar tempo) se programa LA segundos en el futuro.
  // Así el audio real y la posición calculada coinciden al milisegundo, también en Android,
  // donde el audio se procesa por bloques y "ahora" no es exacto.
  posAt(time) {
    if (!this.buffer) return 0;
    if (!this.playing || !ctx) return this.offset;
    let p = this.offset + Math.max(0, time - this.t0) * this.curRate;
    if (this.loop && this.loop.active) {
      const { a, b } = this.loop;
      if (p > b) p = a + ((p - a) % (b - a));
    }
    return Math.min(p, this.duration);
  }
  position() { return this.posAt(ctx ? ctx.currentTime : 0); }
  reanchor() {
    if (!this.playing || !this.src) return;
    const when = ctx.currentTime + LA;
    this.offset = this.posAt(when); this.t0 = when; this.curRate = this.effRate;
    this.src.playbackRate.setValueAtTime(this.curRate, when);
  }
  startSource(when) {
    const src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = this.buffer; src.playbackRate.value = this.effRate;
    if (this.loop && this.loop.active) { src.loop = true; src.loopStart = this.loop.a; src.loopEnd = this.loop.b; }
    g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(1, when + 0.005);
    src.connect(g); g.connect(this.n.pre);
    src.start(when, clamp(this.offset, 0, this.duration - 0.01));
    src.onended = () => {
      if (this.src === src && this.playing && !(this.loop && this.loop.active)) {
        this.playing = false; this.offset = this.duration; this.src = null; refreshDeck(this);
      }
    };
    this.src = src; this.srcGain = g; this.t0 = when; this.curRate = this.effRate;
  }
  stopSource(when) {
    if (!this.src) return;
    const src = this.src, g = this.srcGain;
    g.gain.setValueAtTime(1, when); g.gain.linearRampToValueAtTime(0, when + 0.005);
    try { src.stop(when + 0.008); } catch (e) {}
    setTimeout(() => { try { src.disconnect(); g.disconnect(); } catch (e) {} }, (LA + 0.3) * 1000);
    this.src = null;
  }
  play() {
    if (!this.buffer) { toast('Carga un tema en el plato ' + 'AB'[this.i]); openLibrary(); return; }
    ensureAudio();
    if (this.playing) return;
    if (this.offset >= this.duration - 0.05) this.offset = 0;
    const when = ctx.currentTime + LA;
    if (this.sync) { // arranca ya cuadrado con el otro plato
      const o = decks[1 - this.i];
      if (o.playing && o.bpm && this.bpm) this.offset = this.phaseTarget(o, when, this.offset);
    }
    this.playing = true; this.startSource(when);
    wakeLock(true);
    refreshDeck(this);
  }
  pause() {
    if (!this.playing) return;
    const when = ctx.currentTime + LA;
    this.offset = this.posAt(when); this.stopSource(when); this.playing = false;
    refreshDeck(this);
  }
  toggle() { this.playing ? this.pause() : this.play(); }
  seek(t, keepLoop = false) {
    if (!this.buffer) return;
    t = clamp(t, 0, this.duration - 0.02);
    if (this.loop && this.loop.active && !keepLoop && (t < this.loop.a || t > this.loop.b)) this.exitLoop();
    if (this.playing) { const when = ctx.currentTime + LA; this.stopSource(when); this.offset = t; this.startSource(when); }
    else this.offset = t;
  }
  snap(t) { // cuadra al beat más cercano
    if (!this.bpm) return t;
    const bl = this.beatLen, k = Math.round((t - this.firstBeat) / bl);
    return this.firstBeat + k * bl;
  }
  cuePress() {
    if (!this.buffer) return;
    if (this.playing) { this.pause(); this.seek(this.cue); }
    else {
      const p = this.position();
      if (Math.abs(p - this.cue) < 0.02) { this.play(); this.cueHeld = true; }
      else { this.cue = this.snap(p); if (Math.abs(this.cue - p) > 0.15) this.cue = p; this.seek(this.cue); toast('Punto CUE fijado'); }
    }
    refreshDeck(this);
  }
  cueRelease() {
    if (this.cueHeld) { this.cueHeld = false; this.pause(); this.seek(this.cue); refreshDeck(this); }
  }
  setPitch(p) { this.pitch = p; this.reanchor(); this.updateFxTempo(); this.applyKeylock(); refreshDeck(this); followSync(this); }
  // ---- keylock: los dos platos pasan siempre por el corrector (mismo retardo => el SYNC no se descuadra)
  attachKeylock() {
    if (this.n.kl || !keylockReady) return;
    try {
      this.n.kl = new AudioWorkletNode(ctx, 'keylock', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
      this.n.pre.disconnect(); this.n.pre.connect(this.n.kl); this.n.kl.connect(this.n.trim);
      this.applyKeylock();
    } catch (e) { console.warn(e); }
  }
  toggleKeylock() {
    ensureAudio();
    if (!keylockReady) { toast('El keylock aún se está cargando o este dispositivo no lo admite'); return; }
    this.keylock = !this.keylock; this.applyKeylock(); refreshDeck(this);
    toast(this.keylock ? `Keylock ${'AB'[this.i]}: el tono no cambia al mover el tempo` : `Keylock ${'AB'[this.i]} desactivado`);
  }
  applyKeylock() {
    if (this.n && this.n.kl) this.n.kl.parameters.get('ratio').setValueAtTime(this.keylock ? 1 / this.rate : 1, ctx.currentTime);
  }
  setNudge(x) { this.nudge = x; this.reanchor(); }

  // ---- loops
  setLoop(beats) {
    if (!this.buffer || !this.bpm) return;
    if (this.loop && this.loop.active && this.loop.beats === beats) { this.exitLoop(); return; }
    const p = this.position(), bl = this.beatLen;
    let a = this.loop && this.loop.active ? this.loop.a : this.firstBeat + Math.floor((p - this.firstBeat) / bl + 1e-4) * bl;
    a = Math.max(0, a);
    const b = Math.min(this.duration - 0.01, a + beats * bl);
    this.loop = { a, b, beats, active: true };
    if (this.playing && this.src) {
      const at = Math.max(ctx.currentTime, this.t0), p0 = this.posAt(at);   // nunca antes del arranque programado
      this.offset = p0; this.t0 = at;
      this.src.loop = true; this.src.loopStart = a; this.src.loopEnd = b;
      if (p0 > b) this.seek(a + ((p0 - a) % (b - a)), true);
    }
    refreshDeck(this);
  }
  exitLoop() {
    if (!this.loop) return;
    if (this.playing) { const at = Math.max(ctx.currentTime, this.t0); this.offset = this.posAt(at); this.t0 = at; if (this.src) this.src.loop = false; }
    this.loop.active = false; refreshDeck(this);
  }

  // ---- hot cues
  hotPress(k) {
    if (!this.buffer) return;
    if (this.hot[k] == null) { const p = this.position(); const s = this.snap(p); this.hot[k] = Math.abs(s - p) < 0.08 ? s : p; toast(`Hot cue ${k + 1} guardado`); }
    else { this.seek(this.hot[k]); if (!this.playing) this.play(); }
    refreshDeck(this);
  }
  hotClear(k) { this.hot[k] = null; toast(`Hot cue ${k + 1} borrado`); refreshDeck(this); }

  // ---- efectos
  setFx(id) {
    ensureAudio();
    if (this.fxOn) { try { this.n.fxSend.disconnect(this.fx[this.fxOn].in); } catch (e) {} }
    this.fxOn = this.fxOn === id ? null : id;
    if (this.fxOn) { this.n.fxSend.connect(this.fx[this.fxOn].in); this.updateFxTempo(); }
    this.applyFxWet(); refreshDeck(this);
  }
  applyFxWet() {
    if (!ctx) return;
    const now = ctx.currentTime, on = !!this.fxOn, ins = on && this.fx[this.fxOn].insert;
    this.n.fxSend.gain.setTargetAtTime(on ? this.fxWet : 0, now, 0.02);
    this.n.dry.gain.setTargetAtTime(ins ? 1 - this.fxWet * 0.85 : 1, now, 0.02);
  }
  updateFxTempo() { if (this.fx && this.bpm) Object.values(this.fx).forEach(f => f.bpm(this.liveBpm)); }

  // ---- sincronización
  toggleSync() {
    const other = decks[1 - this.i];
    if (this.sync) { this.sync = false; refreshDeck(this); return; }
    if (!this.buffer || !other.buffer) { toast('Necesitas un tema en cada plato para sincronizar'); return; }
    this.sync = true;
    this.matchTempo(other);
    if (this.playing && other.playing) this.alignPhase();
    toast(`Plato ${'AB'[this.i]} sincronizado a ${other.liveBpm.toFixed(1)} BPM`);
    refreshDeck(this);
  }
  matchTempo(other) {
    let p = other.liveBpm / this.bpm - 1;
    const range = settings.pitchRange / 100;
    if (Math.abs(p) > range) { const nr = [8, 16, 50].find(r => r / 100 >= Math.abs(p)) || 50; settings.pitchRange = nr; saveSettings(); syncSettingsUI(); }
    this.pitch = p; this.reanchor(); this.updateFxTempo(); this.applyKeylock(); refreshDeck(this);
  }
  // posición en la que tiene que estar este plato en 'when' para que sus beats caigan con los de 'o'
  phaseTarget(o, when, myPos) {
    const ph = (p, d) => ((((p - d.firstBeat) / d.beatLen) % 1) + 1) % 1;
    let dphi = ph(o.posAt(when), o) - ph(myPos, this);
    if (dphi > 0.5) dphi -= 1; if (dphi < -0.5) dphi += 1;
    return myPos + dphi * this.beatLen;
  }
  alignPhase() {
    const o = decks[1 - this.i];
    if (!o.playing || !this.playing || !o.bpm || !this.bpm) return;
    const when = ctx.currentTime + LA;
    const target = this.phaseTarget(o, when, this.posAt(when));
    if (Math.abs(target - this.posAt(when)) < 0.002) return;   // ya está cuadrado
    this.stopSource(when); this.offset = clamp(target, 0, this.duration - 0.02); this.startSource(when);
  }
}
function followSync(changed) {
  const other = decks[1 - changed.i];
  if (other.sync && other.buffer && changed.buffer) { other.matchTempo(changed); other.alignPhase(); }
}

const decks = [new Deck(0), new Deck(1)];

// ---------------------------------------------------------------- análisis de onda
const WAVE_FPS = 150;
const LA = 0.06;   // anticipación (s) para programar cambios de audio con precisión
function analyse(buffer) {
  const sr = buffer.sampleRate, n = buffer.length, L = buffer.getChannelData(0), R = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : L;
  const hop = Math.round(sr / WAVE_FPS), bins = Math.ceil(n / hop);
  const low = new Float32Array(bins), mid = new Float32Array(bins), high = new Float32Array(bins);
  const aL = 1 - Math.exp(-2 * Math.PI * 200 / sr), aH = 1 - Math.exp(-2 * Math.PI * 2500 / sr);
  let lp = 0, lp2 = 0;
  for (let b = 0; b < bins; b++) {
    let ml = 0, mm = 0, mh = 0;
    const e = Math.min(n, (b + 1) * hop);
    for (let i = b * hop; i < e; i++) {
      const x = (L[i] + R[i]) * 0.5;
      lp += aL * (x - lp); lp2 += aH * (x - lp2);
      const l = Math.abs(lp), m = Math.abs(lp2 - lp), h = Math.abs(x - lp2);
      if (l > ml) ml = l; if (m > mm) mm = m; if (h > mh) mh = h;
    }
    low[b] = ml; mid[b] = mm; high[b] = mh;
  }
  const norm = a => { let mx = 0; for (const v of a) if (v > mx) mx = v; const k = mx ? 1 / mx : 1; for (let i = 0; i < a.length; i++) a[i] = Math.pow(a[i] * k, 0.8); };
  norm(low); norm(mid); norm(high);
  return { low, mid, high, bins };
}

// Detección de BPM para MP3 propios (energía de graves + peine de pulsos con fase)
async function detectBpm(buffer) {
  const sr = buffer.sampleRate, secs = Math.min(buffer.duration - 1, 75), start = Math.min(45, Math.max(0, (buffer.duration - secs) / 2));
  const off = new OfflineAudioContext(2, Math.floor(secs * sr), sr);
  const s = off.createBufferSource(); s.buffer = buffer;
  const lp = off.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 160;
  const hp2 = off.createBiquadFilter(); hp2.type = 'highpass'; hp2.frequency.value = 100;
  const lp2 = off.createBiquadFilter(); lp2.type = 'lowpass'; lp2.frequency.value = 250;
  const mg = off.createChannelMerger(2);
  s.connect(lp); lp.connect(mg, 0, 0); s.connect(hp2); hp2.connect(lp2); lp2.connect(mg, 0, 1); mg.connect(off.destination);
  s.start(0, start, secs);
  const rendered = await off.startRendering(), data = rendered.getChannelData(0), kickBand = rendered.getChannelData(1);
  const fps = 400, hop = sr / fps, m = Math.floor(data.length / hop), env = new Float32Array(m), kick = new Float32Array(m);
  for (let i = 0; i < m; i++) {
    let e = 0, pk = 0; const a = Math.floor(i * hop), b = Math.floor((i + 1) * hop);
    for (let j = a; j < b; j++) { e += data[j] * data[j]; const v = Math.abs(kickBand[j]); if (v > pk) pk = v; }
    env[i] = Math.sqrt(e / (b - a)); kick[i] = pk;
  }
  const on = new Float32Array(m); for (let i = 1; i < m; i++) on[i] = Math.max(0, env[i] - env[i - 1]);
  // 1) tempo: peine de pulsos sobre los ataques de graves
  const score = bpm => {
    const p = fps * 60 / bpm; let best = 0;
    for (let ph = 0; ph < p; ph += 1) {
      let acc = 0, n = 0;
      for (let k = ph; k < m; k += p) { const i = Math.round(k); acc += on[i] + 0.5 * ((on[i - 1] || 0) + (on[i + 1] || 0)); n++; }
      acc /= n; if (acc > best) best = acc;
    }
    return best;
  };
  let best = -1, bestBpm = 120;
  for (let b = 88; b <= 180; b += 0.5) { const sc = score(b); if (sc > best) { best = sc; bestBpm = b; } }
  let fine = bestBpm; best = -1;
  for (let b = bestBpm - 0.6; b <= bestBpm + 0.6; b += 0.02) { const sc = score(b); if (sc > best) { best = sc; fine = b; } }
  let bpm = Math.round(fine * 10) / 10;
  if (Math.abs(bpm - Math.round(bpm)) < 0.15) bpm = Math.round(bpm);
  // 2) fase: el pico de la banda 100-250 Hz (el golpe del bombo) marca el beat
  const p = fps * 60 / bpm; let bk = 0, bv = -1;
  for (let ph = 0; ph < p; ph++) { let acc = 0, n = 0; for (let k = ph; k < m - 1; k += p) { acc += kick[Math.round(k)]; n++; } acc /= n; if (acc > bv) { bv = acc; bk = ph; } }
  const bl = 60 / bpm; let first = start + bk / fps - 0.010; first = ((first % bl) + bl) % bl;
  return { bpm, firstBeat: first };
}

// ---------------------------------------------------------------- controles: knob y fader
const ARC0 = -135, ARC1 = 135;
function polar(cx, cy, r, deg) { const a = (deg - 90) * Math.PI / 180; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; }
function arcPath(d0, d1, r = 40) {
  if (Math.abs(d1 - d0) < 0.5) return '';
  const [x0, y0] = polar(50, 50, r, Math.min(d0, d1)), [x1, y1] = polar(50, 50, r, Math.max(d0, d1));
  return `M${x0} ${y0} A${r} ${r} 0 ${Math.abs(d1 - d0) > 180 ? 1 : 0} 1 ${x1} ${y1}`;
}
class Knob {
  constructor({ label, min = -1, max = 1, value = 0, center = true, onChange, killAtMin = false }) {
    Object.assign(this, { label, min, max, value, def: value, center, onChange, killAtMin });
    const el = this.el = document.createElement('div'); el.className = 'knob';
    el.innerHTML = `<svg viewBox="0 0 100 100"><path class="k-bg" d="${arcPath(ARC0, ARC1)}"/><path class="k-arc"/><circle class="k-face" cx="50" cy="50" r="30"/><line class="k-ptr" x1="50" y1="50" x2="50" y2="26"/></svg><label>${label}</label>`;
    this.arc = $('.k-arc', el); this.ptr = $('.k-ptr', el);
    let y0, v0, lastTap = 0;
    el.addEventListener('pointerdown', e => {
      e.preventDefault(); el.setPointerCapture(e.pointerId); y0 = e.clientY; v0 = this.value;
      const t = performance.now(); if (t - lastTap < 300) { this.set(this.def, true); } lastTap = t;
    });
    el.addEventListener('pointermove', e => {
      if (!el.hasPointerCapture(e.pointerId)) return;
      const dy = (y0 - e.clientY) / 160 * (this.max - this.min);
      this.set(clamp(v0 + dy, this.min, this.max), true);
    });
    el.addEventListener('wheel', e => { e.preventDefault(); this.set(clamp(this.value - Math.sign(e.deltaY) * 0.05 * (this.max - this.min), this.min, this.max), true); }, { passive: false });
    this.render();
  }
  set(v, fire) {
    if (this.center && Math.abs(v - (this.min + this.max) / 2) < 0.025 * (this.max - this.min)) v = (this.min + this.max) / 2;
    this.value = v; this.render(); if (fire && this.onChange) this.onChange(v);
  }
  render() {
    const f = (this.value - this.min) / (this.max - this.min), deg = ARC0 + f * (ARC1 - ARC0);
    this.arc.setAttribute('d', this.center ? arcPath(0, deg) : arcPath(ARC0, deg));
    this.ptr.setAttribute('transform', `rotate(${deg} 50 50)`);
    this.el.classList.toggle('kill', this.killAtMin && this.value <= this.min + 0.02);
  }
}
class Fader {
  constructor({ dir = 'v', value = 0.75, center = null, onChange, invert = false }) {
    Object.assign(this, { dir, value, def: center ?? value, onChange, invert });
    const el = this.el = document.createElement('div'); el.className = `fader ${dir}`;
    el.innerHTML = '<div class="ticks"></div><div class="track"></div><div class="fill"></div><div class="thumb"></div>';
    this.thumb = $('.thumb', el); this.fill = $('.fill', el); this.center = center;
    let lastTap = 0;
    const move = e => {
      const r = el.getBoundingClientRect(), pad = 8;
      let f = dir === 'v' ? 1 - (e.clientY - r.top - pad) / (r.height - pad * 2) : (e.clientX - r.left - pad) / (r.width - pad * 2);
      f = clamp(f, 0, 1);
      if (center != null && Math.abs(f - center) < 0.02) f = center;
      this.set(f, true);
    };
    el.addEventListener('pointerdown', e => {
      e.preventDefault(); el.setPointerCapture(e.pointerId);
      const t = performance.now(); if (t - lastTap < 300) { this.set(this.def, true); lastTap = 0; return; } lastTap = t;
      move(e);
    });
    el.addEventListener('pointermove', e => { if (el.hasPointerCapture(e.pointerId)) move(e); });
    this.render();
  }
  set(v, fire) { this.value = v; this.render(); if (fire && this.onChange) this.onChange(v); }
  render() {
    const p = this.value * 100;
    if (this.dir === 'v') {
      this.thumb.style.top = `calc(8px + (100% - 16px) * ${1 - this.value})`;
      const c = this.center ?? 0;
      const a = Math.min(c, this.value), b = Math.max(c, this.value);
      Object.assign(this.fill.style, { left: '50%', width: '5px', marginLeft: '-2.5px', top: `calc(8px + (100% - 16px) * ${1 - b})`, height: `calc((100% - 16px) * ${b - a})` });
    } else {
      this.thumb.style.left = `calc(8px + (100% - 16px) * ${this.value})`;
      const c = this.center ?? 0; const a = Math.min(c, this.value), b = Math.max(c, this.value);
      Object.assign(this.fill.style, { top: '50%', height: '5px', marginTop: '-2.5px', left: `calc(8px + (100% - 16px) * ${a})`, width: `calc((100% - 16px) * ${b - a})` });
    }
  }
}

// ---------------------------------------------------------------- interfaz de cada plato
const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M7 4.5v15l12-7.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M7 4h3.5v16H7zM13.5 4H17v16h-3.5z"/></svg>'
};
const HOT_COLORS = ['#ff3b6b', '#ffb020', '#22d3ee', '#a3e635'];
function buildDeck(d) {
  const el = $(`.deck[data-deck="${d.i}"]`);
  el.innerHTML = `
    <div class="d-head">
      <div class="d-letter">${'AB'[d.i]}</div>
      <div class="d-info"><div class="d-title">Plato vacío</div><div class="d-sub">Toca «Temas» para cargar música</div></div>
      <div class="d-stats">
        <span class="keybadge" hidden></span>
        <div class="stat bpm"><b>---.-</b><small>BPM</small></div>
        <div class="stat"><b class="tm">-0:00</b><small>RESTA</small></div>
      </div>
    </div>
    <div class="overview"><canvas></canvas></div>
    <div class="d-mid">
      <div class="platter-wrap"><div class="platter"><div class="disc"></div><div class="label"><span>${'AB'[d.i]}</span></div><div class="marker"></div></div></div>
      <div class="pitch"><small>TEMPO</small><div class="pslot"></div><span class="pval">0.0%</span><button class="klock" title="Keylock: cambiar el tempo sin cambiar el tono">KEY</button></div>
    </div>
    <div class="transport">
      <button class="tp cue">CUE</button>
      <button class="tp play">${ICON.play}</button>
      <button class="tp sync">SYNC</button>
      <button class="tp exit">⟳ OUT</button>
    </div>
    <div class="pads">
      <div class="pad-tabs"><button data-mode="cues" class="on">HOT CUES</button><button data-mode="loop">LOOP</button><button data-mode="fx">EFECTOS</button></div>
      <div class="pad-row"></div>
    </div>`;
  const u = d.ui = {
    el, title: $('.d-title', el), sub: $('.d-sub', el), bpm: $('.stat.bpm b', el), tm: $('.tm', el), key: $('.keybadge', el),
    ov: $('.overview canvas', el), platter: $('.platter', el), disc: $('.disc', el), pval: $('.pval', el),
    klock: $('.klock', el), play: $('.tp.play', el), cue: $('.tp.cue', el), sync: $('.tp.sync', el), exit: $('.tp.exit', el), padRow: $('.pad-row', el), mode: 'cues'
  };
  // pitch
  const pf = u.pitchFader = new Fader({ dir: 'v', value: 0.5, center: 0.5, onChange: v => { d.setPitch((v - 0.5) * 2 * settings.pitchRange / 100); if (d.sync) { d.sync = false; } } });
  pf.el.style.setProperty('--c', `var(--${'ab'[d.i]})`);
  $('.pslot', el).replaceWith(pf.el);
  // transporte
  u.play.addEventListener('pointerdown', e => { e.preventDefault(); d.toggle(); });
  u.klock.addEventListener('pointerdown', e => { e.preventDefault(); d.toggleKeylock(); });
  u.cue.addEventListener('pointerdown', e => { e.preventDefault(); d.cuePress(); });
  u.cue.addEventListener('pointerup', () => d.cueRelease());
  u.cue.addEventListener('pointerleave', () => d.cueRelease());
  u.sync.addEventListener('pointerdown', e => { e.preventDefault(); d.toggleSync(); });
  u.exit.addEventListener('pointerdown', e => { e.preventDefault(); if (d.loop && d.loop.active) d.exitLoop(); else if (d.loop) d.setLoop(d.loop.beats); else toast('No hay loop activo'); });
  // pads
  $$('.pad-tabs button', el).forEach(b => b.addEventListener('click', () => { u.mode = b.dataset.mode; $$('.pad-tabs button', el).forEach(x => x.classList.toggle('on', x === b)); buildPads(d); }));
  buildPads(d);
  // overview: tocar para saltar
  $('.overview', el).addEventListener('pointerdown', e => { if (!d.buffer) return; const r = e.currentTarget.getBoundingClientRect(); d.seek((e.clientX - r.left) / r.width * d.duration); });
  // plato (jog): arrastrar = empujar el tempo; en pausa = buscar
  let last = null, vel = 0, relT;
  const ang = e => { const r = u.platter.getBoundingClientRect(); return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) * 180 / Math.PI; };
  u.platter.addEventListener('pointerdown', e => { e.preventDefault(); u.platter.setPointerCapture(e.pointerId); last = { a: ang(e), t: performance.now() }; u.platter.classList.add('touch'); });
  u.platter.addEventListener('pointermove', e => {
    if (!last || !d.buffer) return;
    let a = ang(e), da = a - last.a; if (da > 180) da -= 360; if (da < -180) da += 360;
    const t = performance.now(), dt = Math.max(1, t - last.t); last = { a, t };
    const secs = da / 360 * 1.8;
    if (d.playing) { vel = clamp((da / dt) * 0.08, -0.6, 0.6); d.setNudge(vel); clearTimeout(relT); relT = setTimeout(() => d.setNudge(0), 90); }
    else { d.seek(d.position() + secs); }
  });
  const up = () => { last = null; u.platter.classList.remove('touch'); clearTimeout(relT); if (d.nudge) d.setNudge(0); };
  u.platter.addEventListener('pointerup', up); u.platter.addEventListener('pointercancel', up);
}

function buildPads(d) {
  const u = d.ui, row = u.padRow; row.innerHTML = '';
  if (u.mode === 'cues') {
    for (let k = 0; k < 4; k++) {
      const b = document.createElement('button'); b.className = 'pad'; b.style.setProperty('--pc', HOT_COLORS[k]); b.textContent = k + 1;
      let lt; b.addEventListener('pointerdown', e => { e.preventDefault(); lt = setTimeout(() => { lt = null; if (d.hot[k] != null) d.hotClear(k); }, 550); });
      b.addEventListener('pointerup', () => { if (lt) { clearTimeout(lt); lt = null; d.hotPress(k); } });
      b.addEventListener('pointerleave', () => { if (lt) { clearTimeout(lt); lt = null; } });
      row.appendChild(b);
    }
    const s = document.createElement('div'); row.appendChild(s);
  } else if (u.mode === 'loop') {
    [2, 4, 8, 16].forEach(n => {
      const b = document.createElement('button'); b.className = 'pad'; b.dataset.beats = n; b.innerHTML = `${n}<small style="font-size:8px;opacity:.7"> BEATS</small>`;
      b.addEventListener('pointerdown', e => { e.preventDefault(); ensureAudio(); d.setLoop(n); });
      row.appendChild(b);
    });
    row.appendChild(document.createElement('div'));
  } else {
    FX_LIST.forEach(f => {
      const b = document.createElement('button'); b.className = 'pad'; b.dataset.fx = f.id; b.textContent = f.name;
      b.addEventListener('pointerdown', e => { e.preventDefault(); d.setFx(f.id); });
      row.appendChild(b);
    });
    const k = new Knob({ label: 'WET', min: 0, max: 1, value: d.fxWet, center: false, onChange: v => { d.fxWet = v; d.applyFxWet(); } });
    k.el.style.setProperty('--c', `var(--${'ab'[d.i]})`);
    row.appendChild(k.el);
  }
  refreshDeck(d);
}

function refreshDeck(d) {
  const u = d.ui; if (!u.el) return;
  u.play.classList.toggle('on', d.playing); u.play.innerHTML = d.playing ? ICON.pause : ICON.play;
  u.sync.classList.toggle('on', d.sync);
  u.klock.classList.toggle('on', !!d.keylock);
  u.cue.classList.toggle('on', !d.playing && d.buffer && Math.abs(d.position() - d.cue) < 0.02);
  u.exit.classList.toggle('on', !!(d.loop && d.loop.active)); u.exit.style.color = d.loop && d.loop.active ? `var(--${'ab'[d.i]})` : '';
  u.pval.textContent = `${d.pitch >= 0 ? '+' : ''}${(d.pitch * 100).toFixed(1)}%`;
  u.pitchFader.set(clamp(0.5 + d.pitch / (2 * settings.pitchRange / 100), 0, 1));
  u.bpm.textContent = d.bpm ? d.liveBpm.toFixed(1) : '---.-';
  if (u.mode === 'cues') $$('.pad', u.padRow).forEach((b, k) => b.classList.toggle('set', d.hot[k] != null));
  if (u.mode === 'loop') $$('.pad', u.padRow).forEach(b => b.classList.toggle('on', !!(d.loop && d.loop.active && d.loop.beats == b.dataset.beats)));
  if (u.mode === 'fx') $$('.pad', u.padRow).forEach(b => b.classList.toggle('on', d.fxOn === b.dataset.fx));
  updateMasterBpm(); updateLibHint();
}

// ---------------------------------------------------------------- carga de temas
async function loadTrack(d, track) {
  ensureAudio();
  if (d.playing) { toast(`El plato ${'AB'[d.i]} está sonando: páusalo antes de cargar otro tema`); return; }
  d.loading = true;
  const u = d.ui; u.title.textContent = track.title; u.sub.textContent = 'Cargando…';
  const ld = document.createElement('div'); ld.className = 'loading'; ld.textContent = '0%'; u.platter.appendChild(ld);
  try {
    let ab;
    if (track.fileObj) ab = await track.fileObj.arrayBuffer();
    else {
      const res = await fetch(BASE + track.file);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const total = +res.headers.get('content-length') || 0;
      if (res.body && total) {
        const rd = res.body.getReader(), parts = []; let got = 0;
        for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; ld.textContent = Math.round(got / total * 100) + '%'; }
        const all = new Uint8Array(got); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; } ab = all.buffer;
      } else ab = await res.arrayBuffer();
    }
    ld.textContent = 'Analizando…';
    const buf = await ctx.decodeAudioData(ab);
    if (track.fileObj && !track.bpm) Object.assign(track, await detectBpm(buf), { camelot: null });
    d.buffer = buf; d.meta = track; d.offset = 0; d.pitch = 0; d.loop = null; d.hot = [null, null, null, null]; d.sync = false;
    d.cue = track.firstBeat || 0; d.offset = d.cue;
    d.wave = analyse(buf); d.ovImg = null;
    u.title.textContent = track.title;
    u.sub.textContent = `${track.genreLabel || 'Mi música'} · ${track.artist || CFG.artist || ''}`;
    u.key.hidden = !track.camelot; u.key.textContent = track.camelot || ''; u.key.style.setProperty('--kc', keyColor(track.camelot));
    d.updateFxTempo();
    toast(`«${track.title}» en el plato ${'AB'[d.i]}`);
  } catch (err) {
    console.error(err); u.title.textContent = 'Error al cargar'; u.sub.textContent = String(err.message || err);
    toast('No se pudo cargar el tema. ¿Tienes conexión?');
  } finally { ld.remove(); d.loading = false; refreshDeck(d); renderLibrary(); }
}

// ---------------------------------------------------------------- mezclador
const mixer = { xf: 0.5, master: 0.85, knobs: [], ui: { low: [], fader: [], xf: null } };
function buildMixer() {
  const el = $('#mixer');
  el.innerHTML = `<div class="mx-top"><span class="mx-title">MIXER</span><div class="mslot"></div></div>
    <div class="mx-body">
      <div class="strip" data-deck="0"></div>
      <div class="fcol" data-deck="0"><span class="lbl">A</span><div class="fslot"></div></div>
      <div class="meters"><div class="meter" data-m="0"><i></i></div><div class="meter" data-m="L"><i></i></div><div class="meter" data-m="R"><i></i></div><div class="meter" data-m="1"><i></i></div></div>
      <div class="fcol" data-deck="1"><span class="lbl">B</span><div class="fslot"></div></div>
      <div class="strip" data-deck="1"></div>
    </div>
    <div class="mx-bottom"><span class="xl a">A</span><div class="xslot"></div><span class="xl b">B</span></div>`;
  const mk = new Knob({ label: 'MASTER', min: 0, max: 1, value: mixer.master, center: false, onChange: v => { mixer.master = v; applyMasterVolume(); } });
  mk.el.style.setProperty('--k', 'clamp(26px, 5.6vh, 40px)'); mk.el.style.setProperty('--c', 'var(--hot)');
  $('.mslot', el).replaceWith(mk.el);
  decks.forEach(d => {
    const strip = $(`.strip[data-deck="${d.i}"]`, el);
    [['trim', 'GAIN', false], ['hi', 'HI', true], ['mid', 'MID', true], ['low', 'LOW', true], ['filter', 'FILTER', false]].forEach(([p, lbl, kill]) => {
      const k = new Knob({ label: lbl, onChange: v => d.set(p, v), killAtMin: kill });
      if (p === 'filter') k.el.querySelector('label').textContent = 'FILTRO';
      if (p === 'low') mixer.ui.low[d.i] = k;
      strip.appendChild(k.el); d.set(p, 0);
    });
    const f = new Fader({ dir: 'v', value: 0.8, onChange: v => d.set('fader', v) });
    $(`.fcol[data-deck="${d.i}"] .fslot`, el).replaceWith(f.el); d.set('fader', 0.8); mixer.ui.fader[d.i] = f;
  });
  const xf = new Fader({ dir: 'h', value: 0.5, center: 0.5, onChange: v => { mixer.xf = v; applyXfader(); updateMasterBpm(); } });
  xf.el.classList.add('xfader'); mixer.ui.xf = xf;
  $('.xslot', el).replaceWith(xf.el);
}
function applyXfader() {
  if (!ctx) return;
  const x = mixer.xf; let a, b;
  if (settings.xfCurve === 'cut') { a = x <= 0.88 ? 1 : (1 - x) / 0.12; b = x >= 0.12 ? 1 : x / 0.12; }
  else { a = Math.cos(x * Math.PI / 2); b = Math.sin(x * Math.PI / 2); a = Math.min(1, a * 1.414); b = Math.min(1, b * 1.414); }
  decks[0].n.xf.gain.setTargetAtTime(a, ctx.currentTime, 0.01);
  decks[1].n.xf.gain.setTargetAtTime(b, ctx.currentTime, 0.01);
}
function applyMasterVolume() { if (master) master.vol.gain.setTargetAtTime(mixer.master * 1.1, ctx.currentTime, 0.02); }
function audibleDeck() {
  const w = decks.map((d, i) => (d.playing ? 1 : 0) * (d.params?.fader ?? 0.8) * (i === 0 ? 1 - mixer.xf : mixer.xf) + (d.buffer ? 0.001 : 0));
  return w[0] >= w[1] ? decks[0] : decks[1];
}
function updateMasterBpm() { const d = audibleDeck(); $('#masterBpm').textContent = d.bpm ? d.liveBpm.toFixed(1) : '---.-'; }

// ---------------------------------------------------------------- dibujo (bucle de animación)
function fitCanvas(c) {
  const r = c.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; return true; }
  return false;
}
function cssVar(n) { return getComputedStyle(document.body).getPropertyValue(n).trim(); }
let colors = {};
function readColors() { colors = { a: cssVar('--a'), b: cssVar('--b'), hot: cssVar('--hot') }; decks.forEach(d => d.ovImg = null); }

function drawWave(d) {
  const c = $(`.wave[data-deck="${d.i}"] canvas`); fitCanvas(c);
  const g = c.getContext('2d'), W = c.width, H = c.height, mid = H / 2;
  g.clearRect(0, 0, W, H);
  const col = d.i ? colors.b : colors.a;
  if (!d.wave) { g.fillStyle = 'rgba(255,255,255,.06)'; g.fillRect(0, mid - 1, W, 2); return; }
  const pos = d.position(), Z = settings.zoom, w = d.wave;
  const t0 = pos - Z / 2, pxs = Z / W;
  // loop
  if (d.loop && d.loop.active) {
    const x0 = (d.loop.a - t0) / pxs, x1 = (d.loop.b - t0) / pxs;
    g.fillStyle = 'rgba(255,255,255,.08)'; g.fillRect(x0, 0, x1 - x0, H);
    g.fillStyle = col; g.fillRect(x0, 0, 2, H); g.fillRect(x1 - 2, 0, 2, H);
  }
  // rejilla de beats
  if (d.bpm) {
    const bl = d.beatLen; let k = Math.ceil((t0 - d.firstBeat) / bl);
    for (;; k++) {
      const t = d.firstBeat + k * bl, x = (t - t0) / pxs; if (x > W) break;
      const bar = ((k % 4) + 4) % 4 === 0;
      g.fillStyle = bar ? 'rgba(255,255,255,.35)' : 'rgba(255,255,255,.12)'; g.fillRect(Math.round(x), 0, bar ? 2 : 1, H);
    }
  }
  // onda en 3 bandas
  const step = Math.max(1, Math.floor(W / 900));
  for (let x = 0; x < W; x += step) {
    const t = t0 + x * pxs, b = Math.floor(t * WAVE_FPS);
    if (b < 0 || b >= w.bins) continue;
    const past = x < W / 2;
    const lo = w.low[b] * mid * 0.95, mi = w.mid[b] * mid * 0.75, hi = w.high[b] * mid * 0.55;
    g.globalAlpha = past ? 0.45 : 1;
    g.fillStyle = col; g.fillRect(x, mid - lo, step, lo * 2);
    g.fillStyle = 'rgba(255,255,255,.55)'; g.fillRect(x, mid - mi, step, mi * 2);
    g.fillStyle = '#fff'; g.fillRect(x, mid - hi, step, hi * 2);
  }
  g.globalAlpha = 1;
  // cue y hot cues
  const mark = (t, c2) => { const x = (t - t0) / pxs; if (x < -10 || x > W + 10) return; g.fillStyle = c2; g.beginPath(); g.moveTo(x - 6, 0); g.lineTo(x + 6, 0); g.lineTo(x, 9); g.fill(); g.fillRect(x - 1, 0, 2, H); };
  mark(d.cue, colors.hot);
  d.hot.forEach((h, k) => h != null && mark(h, HOT_COLORS[k]));
}

const SEC_COL = { intro1: '#3b82f6', intro2: '#22c55e', groove: '#14b8a6', break: '#eab308', drop: '#ef4444', drop2: '#ef4444', outro2: '#22c55e', outro1: '#3b82f6' };
function drawOverview(d) {
  const c = d.ui.ov, resized = fitCanvas(c), g = c.getContext('2d'), W = c.width, H = c.height;
  const col = d.i ? colors.b : colors.a;
  g.clearRect(0, 0, W, H);
  if (!d.wave) return;
  if (!d.ovImg || resized) {
    const off = document.createElement('canvas'); off.width = W; off.height = H; const o = off.getContext('2d');
    const w = d.wave, per = w.bins / W, mh = H - 4;
    for (let x = 0; x < W; x++) {
      let lo = 0, hi = 0; const s = Math.floor(x * per), e = Math.floor((x + 1) * per);
      for (let b = s; b < e; b++) { if (w.low[b] > lo) lo = w.low[b]; if (w.high[b] > hi) hi = w.high[b]; }
      o.fillStyle = col; o.fillRect(x, (mh - lo * mh) / 2, 1, lo * mh);
      o.fillStyle = 'rgba(255,255,255,.7)'; o.fillRect(x, (mh - hi * mh * 0.6) / 2, 1, hi * mh * 0.6);
    }
    if (d.meta && d.meta.sections) {
      const bl = 240 / d.bpm;
      d.meta.sections.forEach(s => { o.fillStyle = SEC_COL[s.name] || '#888'; o.fillRect(s.bar * bl / d.duration * W, H - 3, s.bars * bl / d.duration * W - 1, 3); });
    }
    d.ovImg = off;
  }
  g.drawImage(d.ovImg, 0, 0);
  const px = d.position() / d.duration * W;
  g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(0, 0, px, H - 3);
  g.fillStyle = '#fff'; g.fillRect(px - 1, 0, 2, H);
  g.fillStyle = colors.hot; g.fillRect(d.cue / d.duration * W - 1, 0, 2, H);
  d.hot.forEach((h, k) => { if (h != null) { g.fillStyle = HOT_COLORS[k]; g.fillRect(h / d.duration * W - 1, 0, 2, H); } });
  if (d.loop && d.loop.active) { g.fillStyle = 'rgba(255,255,255,.25)'; g.fillRect(d.loop.a / d.duration * W, 0, (d.loop.b - d.loop.a) / d.duration * W, H); }
}

const meterLv = { 0: 0, 1: 0, L: 0, R: 0 }, tmpBuf = new Float32Array(1024);
function level(an) { an.getFloatTimeDomainData(tmpBuf); let p = 0; for (let i = 0; i < tmpBuf.length; i++) { const v = Math.abs(tmpBuf[i]); if (v > p) p = v; } return p; }
function drawMeters() {
  if (!ctx) return;
  const src = { 0: decks[0].n.an, 1: decks[1].n.an, L: master.anL, R: master.anR };
  for (const k in src) {
    const p = level(src[k]); const db = 20 * Math.log10(p + 1e-6), f = clamp((db + 48) / 48, 0, 1);
    meterLv[k] = Math.max(f, meterLv[k] * 0.9);
    const el = $(`.meter[data-m="${k}"] i`); if (el) el.style.height = (meterLv[k] * 100).toFixed(1) + '%';
  }
}

// medidor de fase: separación entre los beats de A y B (centro = cuadrados)
function drawPhase() {
  const el = $('#phase'); if (!el) return;
  const [A, B] = decks;
  if (!ctx || !A.playing || !B.playing || !A.bpm || !B.bpm) { el.classList.add('off'); return; }
  el.classList.remove('off');
  const t = ctx.currentTime;
  const ph = d => ((((d.posAt(t) - d.firstBeat) / d.beatLen) % 1) + 1) % 1;
  let dphi = ph(B) - ph(A); if (dphi > 0.5) dphi -= 1; if (dphi < -0.5) dphi += 1;
  const ms = dphi * A.beatLen / A.rate * 1000;
  el.style.setProperty('--x', (50 + dphi * 100).toFixed(1) + '%');
  el.classList.toggle('ok', Math.abs(ms) < 12);
  el.title = `Desfase ${ms.toFixed(0)} ms`;
}

let lastUi = 0;
function frame(t) {
  decks.forEach(d => {
    drawWave(d); drawOverview(d);
    const p = d.position();
    d.ui.disc.style.transform = `rotate(${(p * 200) % 360}deg)`;
    $('.label', d.ui.platter).style.transform = `rotate(${(p * 200) % 360}deg)`;
    if (t - lastUi > 120) d.ui.tm.textContent = d.buffer ? '-' + fmt(d.duration - p) : '-0:00';
  });
  if (t - lastUi > 120) { lastUi = t; if (rec.on) $('#recTime').textContent = fmt((performance.now() - rec.t0) / 1000); }
  drawMeters();
  drawPhase();
  requestAnimationFrame(frame);
}


// ---------------------------------------------------------------- AUTOMIX
// Mezcla sola como un DJ: elige el siguiente tema (mismo estilo, tono compatible, BPM cercano),
// lo precarga, y en el outro del tema que suena entra cuadrado al compás:
//   compás 0-8  crossfader al centro (el entrante sin graves)
//   compás 16   cambio de graves (bass swap)
//   compás 16-28 crossfader al entrante · 28-32 se baja el saliente y se para.
// Después el tempo vuelve poco a poco al original del tema nuevo (con keylock no cambia el tono).
const auto = { on: false, master: null, next: null, phase: 'idle', mixStart: 0, len: 32, history: [], timer: null, homing: false };
const XF_SIDE = i => i === 0 ? 0 : 1;
function setCtl(w, v) { if (w) w.set(v, true); }
function trackBars(d) {
  const m = d.meta, bl = d.beatLen;
  return m && m.bars ? m.bars : Math.floor((d.duration - d.firstBeat) / (4 * bl));
}
function mixPoint(d) {   // compás donde empieza la mezcla de salida
  const m = d.meta, bars = trackBars(d);
  let bar;
  const out = m && m.sections ? m.sections.filter(s => s.name === 'outro2').pop() : null;
  if (out) bar = out.bar;
  else bar = Math.max(8, Math.floor((bars - 32) / 8) * 8);
  return { bar, len: Math.max(8, Math.min(32, bars - bar)) };
}
function barTime(d, bar) { return d.firstBeat + bar * 4 * d.beatLen; }
function pickNext(cur) {
  const pool = catalog.tracks.length ? catalog.tracks : localTracks;
  if (!pool.length) return null;
  const recent = new Set(auto.history.slice(-12));
  const score = t => {
    if (!cur) return Math.random();
    let s = Math.random() * 0.8;
    if (t.genre && t.genre === cur.genre) s += 3;
    s += keyMatch(cur.camelot, t.camelot) * 1.2;
    const db = cur.bpm && t.bpm ? Math.abs(t.bpm - cur.bpm) / cur.bpm * 100 : 0;
    s -= db > 6 ? 6 : db * 0.4;
    if (recent.has(t.id || t.title)) s -= 10;
    return s;
  };
  return pool.filter(t => t !== cur).map(t => [score(t), t]).sort((a, b) => b[0] - a[0])[0]?.[1] || null;
}
function updateAutoUI() {
  const b = $('#btnAuto'); if (!b) return;
  b.classList.toggle('on', auto.on);
  const st = $('#autoState');
  if (st) st.textContent = !auto.on ? 'AUTO' : auto.phase === 'mixing' ? 'MEZCLANDO' : auto.next && auto.next.meta ? 'LISTO' : 'AUTO';
}
async function prepareNext() {
  const M = auto.master, N = decks[1 - M.i];
  if (N.playing || N.loading) return;
  const t = pickNext(M.meta);
  if (!t) return;
  auto.phase = 'loading'; updateAutoUI();
  await loadTrack(N, t);
  if (!auto.on || N.meta !== t) { auto.phase = 'idle'; return; }
  setCtl(mixer.ui.low[N.i], -1); setCtl(mixer.ui.fader[N.i], 0.8);
  auto.next = N; auto.phase = 'ready';
  const mp = mixPoint(M); auto.mixStart = barTime(M, mp.bar); auto.len = mp.len;
  // si ya hemos pasado el punto de mezcla (automix activado tarde), mezcla en el próximo bloque de 8 compases
  const pos = M.position(), barLen = 4 * M.beatLen;
  if (pos > auto.mixStart - 1) {
    const nb = Math.ceil((pos - M.firstBeat) / barLen / 8 + 0.15) * 8;
    auto.mixStart = barTime(M, nb); auto.len = Math.max(4, Math.min(16, trackBars(M) - nb));
  }
  toast(`Automix · siguiente: «${t.title}» (${t.bpm ? Math.round(t.bpm) + ' BPM' : ''}${t.camelot ? ' · ' + t.camelot : ''})`, 3000);
  updateAutoUI();
}
function autoTick() {
  if (!auto.on || !ctx) return;
  const M = auto.master;
  if (!M || !M.buffer) return;
  // tempo de vuelta al original tras la mezcla
  if (auto.homing && auto.phase !== 'mixing') {
    if (Math.abs(M.pitch) < 0.0005) { M.pitch = 0; auto.homing = false; M.setPitch(0); syncPitchUI(M); }
    else { const step = Math.sign(M.pitch) * Math.min(Math.abs(M.pitch), 0.00025); M.setPitch(M.pitch - step); syncPitchUI(M); }
  }
  if (!M.playing) return;
  if (auto.phase === 'idle') { prepareNext(); return; }
  if (auto.phase === 'ready') {
    const N = auto.next, pos = M.position(), left = (auto.mixStart - pos) / M.curRate;
    if (left < 0.6) {
      // entra el siguiente, cuadrado al compás exacto
      N.matchTempo(M); N.sync = true;
      const when = Math.max(ctx.currentTime + LA, ctx.currentTime + left);
      const mPos = M.posAt(when);
      N.offset = clamp(N.firstBeat + (mPos - auto.mixStart) / M.curRate * N.effRate, 0, N.duration - 1);
      N.playing = true; N.startSource(when); refreshDeck(N); syncPitchUI(N);
      auto.phase = 'mixing'; auto.swapped = false; updateAutoUI();
    }
    return;
  }
  if (auto.phase === 'mixing') {
    const N = auto.next, L = auto.len, barLen = 4 * M.beatLen;
    const b = (M.position() - auto.mixStart) / barLen;
    const sM = XF_SIDE(M.i), sN = XF_SIDE(N.i);
    const lerp = (a, c, t) => a + (c - a) * clamp(t, 0, 1);
    let xf;
    if (b < L * 0.25) xf = lerp(sM, 0.5, b / (L * 0.25));
    else if (b < L * 0.5) xf = 0.5;
    else xf = lerp(0.5, sN, (b - L * 0.5) / (L * 0.375));
    if (Math.abs(xf - mixer.xf) > 0.002) setCtl(mixer.ui.xf, xf);
    if (!auto.swapped && b >= L * 0.5) {   // bass swap
      auto.swapped = true; setCtl(mixer.ui.low[M.i], -1); setCtl(mixer.ui.low[N.i], 0);
    }
    if (b >= L * 0.875) setCtl(mixer.ui.fader[M.i], lerp(0.8, 0, (b - L * 0.875) / (L * 0.125)));
    if (b >= L || !M.playing || M.position() >= M.duration - 0.3) {
      M.pause(); setCtl(mixer.ui.fader[M.i], 0.8); setCtl(mixer.ui.low[M.i], 0); setCtl(mixer.ui.xf, sN);
      N.sync = false; refreshDeck(N); refreshDeck(M);
      auto.history.push(N.meta.id || N.meta.title);
      auto.master = N; auto.next = null; auto.phase = 'idle'; auto.homing = Math.abs(N.pitch) > 0.0005;
      updateAutoUI();
    }
  }
}
function syncPitchUI(d) {
  const f = d.ui && d.ui.pitchFader; if (!f) return;
  f.set(clamp(0.5 + d.pitch * 100 / settings.pitchRange / 2, 0, 1), false);
}
async function toggleAuto() {
  ensureAudio();
  if (auto.on) {
    auto.on = false; clearInterval(auto.timer); auto.timer = null;
    if (auto.phase === 'mixing' && auto.next) { setCtl(mixer.ui.low[auto.next.i], 0); }
    else if (auto.next && !auto.next.playing) setCtl(mixer.ui.low[auto.next.i], 0);
    auto.phase = 'idle'; auto.next = null; updateAutoUI(); toast('Automix desactivado: vuelves a mandar tú'); return;
  }
  if (!catalog.tracks.length && !localTracks.length) { toast('No hay temas en la biblioteca'); return; }
  auto.on = true; auto.phase = 'idle'; auto.next = null; auto.homing = false;
  // plato que manda: el que suena (si suenan los dos, el que más se oye)
  let M = decks.find(d => d.playing) ? audibleDeck() : null;
  if (M && decks[1 - M.i].playing) decks[1 - M.i].pause();
  if (!M) {
    M = decks.find(d => d.buffer) || decks[0];
    if (!M.buffer) { const t = pickNext(null); await loadTrack(M, t); }
    if (!auto.on) return;
    M.seek(M.firstBeat); M.play();
  }
  setCtl(mixer.ui.xf, XF_SIDE(M.i)); setCtl(mixer.ui.fader[M.i], 0.8); setCtl(mixer.ui.low[M.i], 0);
  auto.master = M; if (M.meta) auto.history.push(M.meta.id || M.meta.title);
  auto.timer = setInterval(autoTick, 50);
  updateAutoUI();
  toast('Automix activado: mezcla en el outro de cada tema, cuadrado al compás', 3000);
}

// ---------------------------------------------------------------- biblioteca
let catalog = { genres: [], tracks: [] };
const localTracks = [];
let libTab = 'all';
async function loadCatalog() {
  try {
    const r = await fetch(BASE + 'tracks/catalog.json', { cache: 'no-cache' });
    catalog = await r.json();
  } catch (e) { console.warn(e); toast('No se pudo leer el catálogo de temas'); }
  buildTabs(); renderLibrary();
}
function buildTabs() {
  const tabs = [{ id: 'all', label: 'Todos', count: catalog.tracks.length }, ...catalog.genres, { id: 'local', label: 'Mis temas', count: localTracks.length }];
  $('#libTabs').innerHTML = tabs.map(t => `<button data-tab="${t.id}" class="${t.id === libTab ? 'on' : ''}">${esc(t.label)}<em>${t.count ?? ''}</em></button>`).join('');
  $$('#libTabs button').forEach(b => b.addEventListener('click', () => { libTab = b.dataset.tab; buildTabs(); renderLibrary(); }));
}
function updateLibHint() {
  const h = $('#libHint'); if (!h) return;
  const d = audibleDeck();
  h.innerHTML = d.meta ? `Sonando en <b>${'AB'[d.i]}</b>: ${esc(d.meta.title)} · ${d.liveBpm.toFixed(1)} BPM${d.meta.camelot ? ' · ' + d.meta.camelot : ''}. Las marcas <b>♪</b> casan en tono.` : 'Carga un tema en el plato A o B. Los temas están ordenados por estilo.';
}
function renderLibrary() {
  const list = $('#libList'); if (!list) return;
  const q = ($('#libSearch').value || '').toLowerCase().trim();
  let items = libTab === 'local' ? localTracks : libTab === 'all' ? catalog.tracks : catalog.tracks.filter(t => t.genre === libTab);
  if (q) items = items.filter(t => `${t.title} ${t.genreLabel} ${t.bpm} ${t.camelot} ${t.key}`.toLowerCase().includes(q));
  const ref = audibleDeck().meta;
  if (!items.length) { list.innerHTML = `<div class="empty">${libTab === 'local' ? 'Toca «Mis MP3» para añadir canciones de tu móvil.' : 'No hay temas que coincidan.'}</div>`; return; }
  list.innerHTML = items.map((t, i) => {
    const m = ref && ref !== t ? keyMatch(ref.camelot, t.camelot) : 0;
    const la = decks[0].meta === t, lb = decks[1].meta === t;
    return `<div class="row ${la ? 'loaded-a' : ''} ${lb ? 'loaded-b' : ''}" data-i="${i}">
      <span class="n">${String(i + 1).padStart(2, '0')}</span>
      <div class="t"><b>${esc(t.title)}</b><small>${esc(t.genreLabel || 'Mi música')}${t.key ? ' · ' + esc(t.key) : ''}</small></div>
      <span class="match">${m === 2 ? '♪ mismo tono' : m === 1 ? '♪ armónico' : ''}</span>
      ${t.camelot ? `<span class="keybadge" style="--kc:${keyColor(t.camelot)}">${t.camelot}</span>` : '<span></span>'}
      <span class="bp">${t.bpm ? t.bpm.toFixed ? t.bpm.toFixed(t.bpm % 1 ? 1 : 0) : t.bpm : '…'}</span>
      <span class="du">${t.duration ? fmt(t.duration) : ''}</span>
      <div class="ld"><button class="la">A</button><button class="lb">B</button></div>
    </div>`;
  }).join('').replace(/<span class="du">([^<]*)<\/span>\s*<div class="ld">/g, '<span class="du">$1</span><div class="ld">');
  $$('.row', list).forEach(row => {
    const t = items[+row.dataset.i];
    $('.la', row).addEventListener('click', () => { loadTrack(decks[0], t); closeSheets(); });
    $('.lb', row).addEventListener('click', () => { loadTrack(decks[1], t); closeSheets(); });
  });
}
function openLibrary() { $('#library').hidden = false; renderLibrary(); updateLibHint(); }
function closeSheets() { $$('.sheet').forEach(s => s.hidden = true); }

// ---------------------------------------------------------------- grabación
const rec = { on: false, mr: null, chunks: [], t0: 0 };
function toggleRec() {
  ensureAudio();
  const btn = $('#btnRec');
  if (!rec.on) {
    const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
    const mime = types.find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
    try { rec.mr = new MediaRecorder(master.rec.stream, mime ? { mimeType: mime, audioBitsPerSecond: 192000 } : undefined); }
    catch (e) { toast('Este dispositivo no permite grabar la sesión'); return; }
    rec.chunks = []; rec.mr.ondataavailable = e => e.data.size && rec.chunks.push(e.data);
    rec.mr.onstop = saveRecording; rec.mr.start(1000); rec.on = true; rec.t0 = performance.now();
    btn.classList.add('on'); toast('Grabando la sesión…');
  } else { rec.mr.stop(); rec.on = false; btn.classList.remove('on'); $('#recTime').textContent = 'REC'; }
}
function saveRecording() {
  const type = rec.mr.mimeType || 'audio/webm', ext = type.includes('ogg') ? 'ogg' : type.includes('mp4') ? 'm4a' : 'webm';
  const blob = new Blob(rec.chunks, { type });
  const d = new Date(), name = `Sesion-PULSO-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}.${ext}`;
  if (window.AndroidDJ && window.AndroidDJ.saveFile) {
    const fr = new FileReader();
    fr.onload = () => { const ok = window.AndroidDJ.saveFile(String(fr.result).split(',')[1], name, type); toast(ok ? `Guardada en Descargas: ${name}` : 'No se pudo guardar la grabación', 4000); };
    fr.readAsDataURL(blob); return;
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  toast(`Sesión guardada: ${name}`, 4000);
}

// ---------------------------------------------------------------- skins y ajustes
const SKINS = [
  { id: 'neon', name: 'Neón', desc: 'Cian y magenta de club', c: ['#05050a', '#00e5ff', '#ff2bd6', '#ffe600'] },
  { id: 'rojo', name: 'Hard Rojo', desc: 'Para hard techno y schranz', c: ['#080303', '#ff3b30', '#ff9500', '#ffffff'] },
  { id: 'acido', name: 'Ácido 303', desc: 'Verde rave', c: ['#030703', '#b6ff00', '#00ffa3', '#b6ff00'] },
  { id: 'synthwave', name: 'Synthwave', desc: 'Atardecer retro', c: ['#1a0629', '#ff6ad5', '#8c7dff', '#ffd166'] },
  { id: 'oro', name: 'Gold VIP', desc: 'Negro y dorado', c: ['#070604', '#f5c451', '#e9e2cf', '#f5c451'] },
  { id: 'hielo', name: 'Hielo', desc: 'Azul glaciar', c: ['#040a11', '#7fdbff', '#ffffff', '#7fdbff'] },
  { id: 'carbono', name: 'Carbono', desc: 'Minimal en blanco y negro', c: ['#0a0a0b', '#f2f2f2', '#9a9aa2', '#ff453a'] }
];
function applySkin(id) {
  settings.skin = id; document.body.dataset.skin = id; saveSettings();
  $$('.skin').forEach(s => s.classList.toggle('on', s.dataset.id === id));
  const m = document.querySelector('meta[name="theme-color"]'); const sk = SKINS.find(s => s.id === id); if (m && sk) m.content = sk.c[0];
  requestAnimationFrame(readColors);
}
function buildSkins() {
  $('#skinGrid').innerHTML = SKINS.map(s => `<button class="skin" data-id="${s.id}" style="--sbg:linear-gradient(160deg, ${s.c[0]}, #000)">
    <div class="sw"><i style="background:${s.c[1]}"></i><i style="background:${s.c[2]}"></i><i style="background:${s.c[3]}"></i></div><b>${s.name}</b><small>${s.desc}</small></button>`).join('');
  $$('.skin').forEach(b => b.addEventListener('click', () => applySkin(b.dataset.id)));
  $$('.seg').forEach(seg => seg.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const k = seg.dataset.setting; let v = b.dataset.v; if (k === 'pitchRange' || k === 'zoom') v = +v;
    settings[k] = v; saveSettings(); syncSettingsUI();
    if (k === 'xfCurve') applyXfader(); if (k === 'limiter') applyLimiter(); if (k === 'pitchRange') decks.forEach(refreshDeck);
  }));
  syncSettingsUI();
}
function syncSettingsUI() { $$('.seg').forEach(seg => $$('button', seg).forEach(b => b.classList.toggle('on', String(settings[seg.dataset.setting]) === b.dataset.v))); }

// ---------------------------------------------------------------- varios
let wl = null;
async function wakeLock(on) { try { if (on && 'wakeLock' in navigator && !wl) { wl = await navigator.wakeLock.request('screen'); wl.addEventListener('release', () => wl = null); } } catch (e) {} }
document.addEventListener('visibilitychange', () => { if (!document.hidden && decks.some(d => d.playing)) wakeLock(true); });

function init() {
  document.body.dataset.skin = settings.skin;
  decks.forEach(buildDeck); buildMixer(); buildSkins(); readColors();
  $('#btnLib').addEventListener('click', openLibrary);
  $('#btnAuto').addEventListener('click', toggleAuto);
  $('#btnSkin').addEventListener('click', () => { $('#skins').hidden = false; });
  $('#btnRec').addEventListener('click', toggleRec);
  $('#btnFull').addEventListener('click', async () => {
    try { if (!document.fullscreenElement) { await document.documentElement.requestFullscreen(); await screen.orientation.lock('landscape').catch(() => {}); } else await document.exitFullscreen(); } catch (e) { toast('Pantalla completa no disponible aquí'); }
  });
  $$('[data-close]').forEach(b => b.addEventListener('click', closeSheets));
  $$('.sheet').forEach(s => s.addEventListener('click', e => { if (e.target === s) closeSheets(); }));
  $('#libSearch').addEventListener('input', renderLibrary);
  $('#fileInput').addEventListener('change', e => {
    [...e.target.files].forEach(f => localTracks.push({ title: f.name.replace(/\.[^.]+$/, ''), genreLabel: 'Mi música', fileObj: f, artist: '' }));
    libTab = 'local'; buildTabs(); renderLibrary(); toast(`${e.target.files.length} tema(s) añadidos. El BPM se calcula al cargarlos.`);
    e.target.value = '';
  });
  $('#rotateHint').addEventListener('click', e => e.currentTarget.classList.add('gone'));
  // ondas de arriba: arrastrar con el dedo para avanzar o retroceder
  $$('.wave').forEach(w => {
    const d = decks[+w.dataset.deck];
    let drag = null;
    w.style.touchAction = 'none';
    w.addEventListener('pointerdown', e => {
      if (!d.buffer) return;
      e.preventDefault(); w.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, pos: d.position(), wasPlaying: d.playing, moved: false };
      w.classList.add('dragging');
    });
    w.addEventListener('pointermove', e => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) < 4) return;
      if (!drag.moved) { drag.moved = true; if (drag.wasPlaying) d.pause(); }
      const secsPerPx = settings.zoom / w.getBoundingClientRect().width;
      d.seek(clamp(drag.pos - dx * secsPerPx, 0, d.duration - 0.05), true);
    });
    const end = () => {
      if (!drag) return;
      w.classList.remove('dragging');
      if (drag.moved && drag.wasPlaying) d.play();
      drag = null;
    };
    w.addEventListener('pointerup', end); w.addEventListener('pointercancel', end);
  });
  // la barra de resumen (debajo del título) también se puede arrastrar
  $$('.overview').forEach((ov, i) => {
    const d = decks[i];
    ov.style.touchAction = 'none';
    ov.addEventListener('pointermove', e => {
      if (!d.buffer || !(e.buttons & 1) && e.pointerType === 'mouse') return;
      if (e.pointerType !== 'mouse' && !ov.hasPointerCapture(e.pointerId)) return;
      const r = ov.getBoundingClientRect(); d.seek(clamp((e.clientX - r.left) / r.width, 0, 1) * d.duration);
    });
    ov.addEventListener('pointerdown', e => { try { ov.setPointerCapture(e.pointerId); } catch (_) {} });
  });
  document.addEventListener('pointerdown', () => ensureAudio(), { once: true });
  // atajos de teclado (tablet con teclado u ordenador)
  document.addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT') return;
    const k = e.key.toLowerCase();
    if (k === 'q') decks[0].toggle(); if (k === 'p') decks[1].toggle();
    if (k === 'w') decks[0].cuePress(); if (k === 'o') decks[1].cuePress();
    if (k === 'l') openLibrary();
  });
  window.addEventListener('resize', () => decks.forEach(d => d.ovImg = null));
  loadCatalog();
  requestAnimationFrame(frame);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  // demo para capturas: ?demo=1
  if (/demo=1/.test(location.search)) window.PULSO_DEMO = { auto, toggleAuto, autoTick, decks, loadTrack, catalog: () => catalog, applySkin, ensureAudio, openLibrary, mixer, ctx: () => ctx, master: () => master };
}
document.addEventListener('DOMContentLoaded', init);
})();
