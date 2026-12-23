// Sound, synthesized with Web Audio (no files): a quiet desert wind, and flight sounds driven by the
// data while playing. Motor roar follows the measured axial acceleration while it burns; air rush
// follows the vertical speed, wobbling at the measured spin rate; a pyro channel firing is a
// black-powder charge; the ejection pops (a bang when the charge shows on its own in the data, then a
// fabric snap and whump when the chute catches); the chute flutters on the way down. Flight-logic
// state changes beep like a piezo, and after landing a recovery beeper repeats. Event sounds fire
// only when playback crosses them, never on a seek.
//
// From the tripod, sound takes time to arrive: everything from the rocket is heard distance / 343 m/s
// late (the roar starts a beat after the flame), quieter and duller with range.
//
// The same graph and driver run live (AudioContext) and for MP4 export (OfflineAudioContext, one
// step per video frame), so the video sounds like playback.
"use strict";

const SPEED_OF_SOUND = 343;

FV.Sound = class {
  constructor() {
    let saved = null;
    try { saved = localStorage.getItem("fv.sound"); } catch (e) { /* storage blocked */ }
    this.on = saved !== "off";
    this.ctx = null;
    // A hidden tab stops the animation loop, so stop the sound with it.
    document.addEventListener("visibilitychange", () => {
      if (!this.ctx) return;
      if (document.hidden) this.ctx.suspend();
      else if (this.on) this.ctx.resume();
    });
  }

  // Browsers only allow audio after a click or key press: called from those.
  start() {
    if (!this.on) return;
    if (this.ctx) { if (this.ctx.state === "suspended") this.ctx.resume(); return; }
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.v = FV.Sound.graph(this.ctx, this.ctx.destination);
  }

  setOn(on) {
    this.on = on;
    try { localStorage.setItem("fv.sound", on ? "on" : "off"); } catch (e) { /* storage blocked */ }
    if (on) this.start();
    else if (this.ctx) this.ctx.suspend();
  }

  // Silence while the user's own video plays its sound instead.
  hush(on) {
    if (!this.v || on === this.hushed) return;
    this.hushed = on;
    this.v.master.gain.setTargetAtTime(on ? 0 : 0.8, this.ctx.currentTime, 0.03);
  }

  // Each animation frame. t0: flight time on the previous frame. path(t): { delay, dist } from the
  // rocket to the listener (see FV.Sound.drive).
  update(F, t, t0, playing, path) {
    const C = this.ctx;
    if (!C || !this.on || C.state !== "running") return;
    FV.Sound.drive(this.v, F, t, t0, playing, C.currentTime, 0, path);
  }

  // Build the voices on any audio context, into dest.
  static graph(C, dest) {
    const V = { C };
    const comp = C.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4;
    V.master = C.createGain();
    V.master.gain.value = 0.8;
    V.master.connect(comp).connect(dest);
    // Everything from the rocket goes through one bus: level and air absorption with distance.
    V.bus = C.createGain();
    V.air = C.createBiquadFilter(); V.air.type = "lowpass"; V.air.frequency.value = 20000; V.air.Q.value = 0.5;
    V.bus.connect(V.air).connect(V.master);
    // Bangs carry: their own path with a gentler fall-off and no muffling.
    V.loud = C.createGain();
    V.loud.connect(V.master);
    V.white = noise(C, 2, false);
    V.brown = noise(C, 4, true);
    const chain = (buf, type, f, q, out) => {
      const src = C.createBufferSource(); src.buffer = buf; src.loop = true;
      const flt = C.createBiquadFilter(); flt.type = type; flt.frequency.value = f; flt.Q.value = q;
      const g = C.createGain(); g.gain.value = 0;
      src.connect(flt).connect(g).connect(out);
      src.start(0, Math.random() * buf.duration);
      return { flt, g };
    };
    V.wind = chain(V.brown, "lowpass", 420, 0.5, V.master);
    V.roar = chain(V.white, "lowpass", 900, 0.7, V.bus);
    V.rumble = chain(V.brown, "lowpass", 160, 0.7, V.bus);
    V.rush = chain(V.white, "bandpass", 600, 0.8, V.bus);
    V.flutter = chain(V.brown, "bandpass", 320, 1.2, V.bus);
    return V;
  }

  // Set the voices for flight time t (previous step t0) at audio time `when`. step: audio seconds
  // per step (0 live: one-shots play now; export: one frame, so a one-shot lands where its event
  // falls between two frames). path(t) -> { delay (s), dist (m) }, or null for a listener at the rocket.
  static drive(V, F, t, t0, playing, when, step, path) {
    const set = (p, v, tc = 0.06) => p.setTargetAtTime(v, when, tc);
    // Wind: always, slowly swelling and fading.
    set(V.wind.g.gain, 0.05 * (1 + 0.35 * Math.sin(when * 0.21) + 0.25 * Math.sin(when * 0.57 + 1)), 0.5);
    set(V.wind.flt.frequency, 380 + 120 * Math.sin(when * 0.33), 0.5);

    // What the listener hears now left the rocket `delay` seconds ago: solve te + delay(te) = t.
    let te = t, te0 = t0, dist = 0;
    if (path) {
      for (let k = 0; k < 2; k++) te = t - path(clampT(F, te)).delay;
      for (let k = 0; k < 2; k++) te0 = t0 - path(clampT(F, te0)).delay;
      dist = path(clampT(F, te)).dist;
    }
    // Level falls off gently with distance (kept audible); high frequencies go first.
    set(V.bus.gain, dist > 15 ? Math.max(0.12, Math.pow(15 / dist, 0.6)) : 1, 0.1);
    set(V.air.frequency, Math.max(1800, 20000 / (1 + dist / 120)), 0.1);
    set(V.loud.gain, dist > 15 ? Math.max(0.55, Math.pow(15 / dist, 0.25)) : 1, 0.1);

    const r = FV.sample(F, clampT(F, te));
    const ev = F.ev, land = ev.landing ?? Infinity, ej = ev.shock ?? ev.apogee; // ej: chute open
    const burning = playing && te >= 0 && (te <= (ev.burnout ?? 2) + 0.05 || F.burns.some((b) => te >= b[0] && te <= b[1] + 0.05)) && (F.derived_acc || r.axialG > 1.5);
    const thrust = Math.min(1, Math.max(0, r.axialG / 12));
    set(V.roar.g.gain, burning ? 0.1 + 0.35 * Math.sqrt(thrust) : 0, burning ? 0.02 : 0.15);
    set(V.roar.flt.frequency, 700 + 2600 * thrust);
    set(V.rumble.g.gain, burning ? 0.25 + 0.5 * thrust : 0, burning ? 0.02 : 0.25);
    // Air rush in flight: louder and brighter with speed; fins wobble it at the roll rate.
    const flying = playing && te > 0 && te < land;
    const sp = Math.abs(r.vz), rps = (r.spinDps || 0) / 360, wob = 1 + 0.35 * Math.sin(2 * Math.PI * rps * te);
    set(V.rush.g.gain, flying && te < ej ? Math.min(1, (sp / 70) ** 2) * 0.16 * wob * Math.exp(-Math.max(0, r.agl) / 9000) : 0, 0.05); // (no wind where there is no air)
    set(V.rush.flt.frequency, Math.min(9000, 250 + sp * 22));
    // Chute flutter under the canopy.
    set(V.flutter.g.gain, flying && te > ej + 0.3 ? 0.05 * (1 + 0.5 * Math.sin(2 * Math.PI * 1.4 * te)) : 0, 0.1);

    // One-shots: only when playback moves forward across them in a short step.
    if (!playing || !(te > te0) || te - te0 > 0.5) return;
    // Audio time of an event at flight time x inside this step (live: now).
    const at = (x) => (step ? when - (step * (te - x)) / (te - te0) : when);
    const crossed = (x) => x != null && te0 < x && te >= x;
    if (crossed(0)) burst(V, at(0), 0.35, 1800, 0.6);
    for (const [b] of F.burns) if (crossed(b)) burst(V, at(b), 0.35, 1800, 0.6);
    for (const x of F.drops) if (crossed(x)) charge(V, at(x));
    // A pyro channel firing is a black-powder charge. When it falls within a second of the visible
    // ejection (the measured shock), the bang plays at the ejection, so it matches the picture.
    const pyros = F.events.filter((e) => e.source === "flight logic" && e.event.startsWith("pyro")).map((e) => e.t);
    // A charge seen in the data on its own (ev.eject) is always a bang; the chute opening after it
    // is a fabric snap and a low whump.
    const sep = ev.sep, synced = sep != null && pyros.some((x) => Math.abs(x - sep) < 1);
    if (crossed(sep)) {
      if (synced || ev.eject != null) charge(V, at(sep));
      else { burst(V, at(sep), 0.18, 2500, 0.55); thump(V, at(sep), 90, 0.35, 0.7); }
    }
    if (ev.eject != null && crossed(ev.shock)) { snap(V, at(ev.shock)); thump(V, at(ev.shock), 70, 0.4, 0.8); }
    if (crossed(ev.main)) { charge(V, at(ev.main)); snap(V, at(ev.main + 0.9)); thump(V, at(ev.main + 0.9), 70, 0.4, 0.8); }
    if (crossed(land)) thump(V, at(land), 70, 0.25, 0.4);
    // Every flight-logic state change: the same short beep.
    for (const run of F.stateRuns) if (run.s > 1 && crossed(run.a)) beep(V, at(run.a), 1320, 0.09, 0.12);
    if (!synced) for (const x of pyros) if (crossed(x)) charge(V, at(x));
    // Recovery beeper after landing: three beeps every 2 s of flight time.
    if (land < Infinity && te > land + 1 && Math.floor((te - land - 1) / 2) !== Math.floor((te0 - land - 1) / 2)) {
      const x = land + 1 + 2 * Math.floor((te - land - 1) / 2);
      for (let i = 0; i < 3; i++) beep(V, at(x) + i * 0.14, 2700, 0.07, 0.06);
    }
  }

  // The export's soundtrack: one step per video frame (flight times `times`, fps), rendered offline.
  // path: one for the whole video, or one per frame (a video that cuts between cameras).
  // Returns an AudioBuffer (48 kHz stereo).
  static async render(F, times, fps, path) {
    const rate = 48000, len = Math.ceil(((times.length + 1) / fps) * rate);
    const C = new OfflineAudioContext(2, len, rate);
    const V = FV.Sound.graph(C, C.destination);
    for (let i = 0; i < times.length; i++) {
      FV.Sound.drive(V, F, times[i], i ? times[i - 1] : times[i] - 1 / fps, true, i / fps, 1 / fps, Array.isArray(path) ? path[i] : path);
    }
    return C.startRendering();
  }
};

function clampT(F, t) { return Math.max(F.tMin, Math.min(F.tMax, t)); }

function burst(V, at, dur, lp, gain) {
  const C = V.C;
  const src = C.createBufferSource(); src.buffer = V.white;
  const f = C.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = lp;
  const g = C.createGain();
  g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(gain, at + 0.005); g.gain.exponentialRampToValueAtTime(0.001, at + dur);
  src.connect(f).connect(g).connect(V.bus);
  src.start(at, Math.random()); src.stop(at + dur + 0.05);
}
function thump(V, at, freq, dur, gain) {
  const C = V.C, o = C.createOscillator(), g = C.createGain();
  o.frequency.setValueAtTime(freq * 1.6, at); o.frequency.exponentialRampToValueAtTime(freq * 0.6, at + dur);
  g.gain.setValueAtTime(gain, at); g.gain.exponentialRampToValueAtTime(0.001, at + dur);
  o.connect(g).connect(V.bus);
  o.start(at); o.stop(at + dur + 0.05);
}
// A black-powder charge: a sharp crack, a low boom, the body tube ringing, and a rumbling tail.
function charge(V, at) {
  const C = V.C;
  const noiseHit = (buf, type, f, q, gain, attack, dur) => {
    const src = C.createBufferSource(); src.buffer = buf;
    const flt = C.createBiquadFilter(); flt.type = type; flt.frequency.value = f; flt.Q.value = q;
    const g = C.createGain();
    g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(gain, at + attack); g.gain.exponentialRampToValueAtTime(0.001, at + dur);
    src.connect(flt).connect(g).connect(V.loud);
    src.start(at, Math.random()); src.stop(at + dur + 0.05);
  };
  noiseHit(V.white, "highpass", 1200, 0.7, 1.6, 0.001, 0.08);   // crack
  noiseHit(V.white, "bandpass", 1050, 14, 1.4, 0.002, 0.35);    // tube ring
  noiseHit(V.brown, "lowpass", 380, 0.7, 1.2, 0.004, 1.2);      // rumble tail
  noiseHit(V.brown, "lowpass", 200, 0.7, 0.7, 0.25, 1.6);       // echo off the hills
  const o = C.createOscillator(), g = C.createGain();            // boom: a falling low sine
  o.frequency.setValueAtTime(120, at); o.frequency.exponentialRampToValueAtTime(38, at + 0.55);
  g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(1.5, at + 0.004); g.gain.exponentialRampToValueAtTime(0.001, at + 0.7);
  o.connect(g).connect(V.loud);
  o.start(at); o.stop(at + 0.65);
}
// The chute catching: a short fabric crack and flap (band-passed noise), loud but softer than a charge.
function snap(V, at) {
  const C = V.C, src = C.createBufferSource(); src.buffer = V.white;
  const f = C.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = 650; f.Q.value = 1.2;
  const g = C.createGain();
  g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(0.9, at + 0.004); g.gain.exponentialRampToValueAtTime(0.2, at + 0.05);
  g.gain.linearRampToValueAtTime(0.35, at + 0.09); g.gain.exponentialRampToValueAtTime(0.001, at + 0.35);
  src.connect(f).connect(g).connect(V.loud);
  src.start(at, Math.random()); src.stop(at + 0.4);
}
// A small piezo on the flight computer: a square wave, softened.
function beep(V, at, freq, dur, gain) {
  const C = V.C, o = C.createOscillator(), f = C.createBiquadFilter(), g = C.createGain();
  o.type = "square"; o.frequency.value = freq;
  f.type = "lowpass"; f.frequency.value = 3500;
  g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(gain, at + 0.005); g.gain.setValueAtTime(gain, at + dur - 0.01); g.gain.linearRampToValueAtTime(0, at + dur);
  o.connect(f).connect(g).connect(V.bus);
  o.start(at); o.stop(at + dur + 0.02);
}

// Looping noise buffer: white, or brown (integrated white, for wind and rumble).
function noise(C, seconds, brown) {
  const n = Math.round(C.sampleRate * seconds), b = C.createBuffer(1, n, C.sampleRate), d = b.getChannelData(0);
  let last = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.random() * 2 - 1;
    if (brown) { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; } else d[i] = w;
  }
  return b;
}
