// Sound, synthesized with Web Audio (no files): a quiet desert wind, and flight sounds driven by the
// data while playing. Motor roar follows the measured axial acceleration while it burns; air rush
// follows the vertical speed, wobbling at the measured spin rate; the ejection shock pops; the chute
// flutters on the way down. Flight-logic state changes beep like a piezo, and after landing a
// recovery beeper repeats. Event sounds fire only when playback crosses them, never on a seek.
// Exports are silent.
"use strict";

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
    const C = (this.ctx = new (window.AudioContext || window.webkitAudioContext)());
    const comp = C.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4;
    this.master = C.createGain();
    this.master.gain.value = 0.8;
    this.master.connect(comp).connect(C.destination);
    this.white = noise(C, 2, false);
    this.brown = noise(C, 4, true);
    const chain = (buf, type, f, q) => {
      const src = C.createBufferSource(); src.buffer = buf; src.loop = true;
      const flt = C.createBiquadFilter(); flt.type = type; flt.frequency.value = f; flt.Q.value = q;
      const g = C.createGain(); g.gain.value = 0;
      src.connect(flt).connect(g).connect(this.master);
      src.start(0, Math.random() * buf.duration);
      return { flt, g };
    };
    this.wind = chain(this.brown, "lowpass", 420, 0.5);
    this.roar = chain(this.white, "lowpass", 900, 0.7);
    this.rumble = chain(this.brown, "lowpass", 160, 0.7);
    this.air = chain(this.white, "bandpass", 600, 0.8);
    this.flutter = chain(this.brown, "bandpass", 320, 1.2);
  }

  setOn(on) {
    this.on = on;
    try { localStorage.setItem("fv.sound", on ? "on" : "off"); } catch (e) { /* storage blocked */ }
    if (on) this.start();
    else if (this.ctx) this.ctx.suspend();
  }

  // Each animation frame. t0: flight time on the previous frame.
  update(F, t, t0, playing) {
    const C = this.ctx;
    if (!C || !this.on || C.state !== "running") return;
    const now = C.currentTime, set = (p, v, tc = 0.06) => p.setTargetAtTime(v, now, tc);
    // Wind: always, slowly swelling and fading.
    set(this.wind.g.gain, 0.05 * (1 + 0.35 * Math.sin(now * 0.21) + 0.25 * Math.sin(now * 0.57 + 1)), 0.5);
    set(this.wind.flt.frequency, 380 + 120 * Math.sin(now * 0.33), 0.5);

    const r = FV.sample(F, Math.max(F.tMin, Math.min(F.tMax, t)));
    const ev = F.ev, land = ev.landing ?? Infinity, ej = ev.shock ?? ev.apogee;
    const burning = playing && t >= 0 && t <= (ev.burnout ?? 2) + 0.05 && r.axialG > 1.5;
    const thrust = Math.min(1, Math.max(0, r.axialG / 12));
    set(this.roar.g.gain, burning ? 0.1 + 0.35 * Math.sqrt(thrust) : 0, burning ? 0.02 : 0.15);
    set(this.roar.flt.frequency, 700 + 2600 * thrust);
    set(this.rumble.g.gain, burning ? 0.25 + 0.5 * thrust : 0, burning ? 0.02 : 0.25);
    // Air rush in flight: louder and brighter with speed; fins wobble it at the roll rate.
    const flying = playing && t > 0 && t < land;
    const sp = Math.abs(r.vz), rps = (r.spinDps || 0) / 360, wob = 1 + 0.35 * Math.sin(2 * Math.PI * rps * t);
    set(this.air.g.gain, flying && t < ej ? Math.min(1, (sp / 70) ** 2) * 0.16 * wob : 0, 0.05);
    set(this.air.flt.frequency, 250 + sp * 22);
    // Chute flutter under the canopy.
    set(this.flutter.g.gain, flying && t > ej + 0.3 ? 0.05 * (1 + 0.5 * Math.sin(2 * Math.PI * 1.4 * t)) : 0, 0.1);

    // One-shots: only when playback moves forward across them in a short step.
    if (!playing || !(t > t0) || t - t0 > 0.5) return;
    const crossed = (x) => x != null && t0 < x && t >= x;
    if (crossed(0)) this.burst(0.35, 1800, 0.6);
    if (crossed(ev.shock)) { this.burst(0.18, 2500, 0.55); this.thump(90, 0.35, 0.7); }
    if (crossed(land)) this.thump(70, 0.25, 0.4);
    for (const run of F.stateRuns) {
      if (!crossed(run.a)) continue;
      const f = { 2: 1320, 3: 1100, 4: 880, 5: 1320 }[run.s];
      if (f) this.beep(f, 0.09, 0.12);
    }
    for (const e of F.events) if (e.source === "flight logic" && e.event.startsWith("pyro") && crossed(e.t)) this.burst(0.03, 5000, 0.25);
    // Recovery beeper after landing: three beeps every 2 s of flight time.
    if (land < Infinity && t > land + 1 && Math.floor((t - land - 1) / 2) !== Math.floor((t0 - land - 1) / 2)) {
      for (let i = 0; i < 3; i++) this.beep(2700, 0.07, 0.06, i * 0.14);
    }
  }

  burst(dur, lp, gain) {
    const C = this.ctx, now = C.currentTime;
    const src = C.createBufferSource(); src.buffer = this.white;
    const f = C.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = lp;
    const g = C.createGain();
    g.gain.setValueAtTime(0, now); g.gain.linearRampToValueAtTime(gain, now + 0.005); g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(now, Math.random()); src.stop(now + dur + 0.05);
  }
  thump(freq, dur, gain) {
    const C = this.ctx, now = C.currentTime, o = C.createOscillator(), g = C.createGain();
    o.frequency.setValueAtTime(freq * 1.6, now); o.frequency.exponentialRampToValueAtTime(freq * 0.6, now + dur);
    g.gain.setValueAtTime(gain, now); g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    o.connect(g).connect(this.master);
    o.start(now); o.stop(now + dur + 0.05);
  }
  // A small piezo: a square wave, softened.
  beep(freq, dur, gain, delay = 0) {
    const C = this.ctx, at = C.currentTime + delay, o = C.createOscillator(), f = C.createBiquadFilter(), g = C.createGain();
    o.type = "square"; o.frequency.value = freq;
    f.type = "lowpass"; f.frequency.value = 3500;
    g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(gain, at + 0.005); g.gain.setValueAtTime(gain, at + dur - 0.01); g.gain.linearRampToValueAtTime(0, at + dur);
    o.connect(f).connect(g).connect(this.master);
    o.start(at); o.stop(at + dur + 0.02);
  }
};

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
