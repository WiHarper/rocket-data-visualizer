// Wiring: flight loading, layout, playback loop, controls, keyboard and export buttons.
"use strict";

// A row of buttons acting as one choice (camera, speed). Same interface as a <select>:
// .value (string) and .onchange.
FV.Seg = class {
  constructor(el) {
    this.el = el;
    this._v = el.querySelector("button.on")?.dataset.v ?? null;
    el.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-v]");
      if (!b || b.dataset.v === this._v) return;
      this.value = b.dataset.v;
      if (this.onchange) this.onchange();
    });
  }
  get value() { return this._v; }
  set value(v) {
    this._v = String(v);
    for (const b of this.el.querySelectorAll("button[data-v]")) b.classList.toggle("on", b.dataset.v === this._v);
  }
};

// Toggle group with the segmented look: each button on or off on its own, at least one always on.
// .values: the data-v of every button that is on, in button order.
FV.Toggles = class {
  constructor(el) {
    this.el = el;
    el.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-v]");
      if (!b) return;
      if (b.classList.contains("on") && this.values.length === 1) return; // keep one on
      b.classList.toggle("on");
      b.setAttribute("aria-pressed", b.classList.contains("on"));
      if (this.onchange) this.onchange();
    });
    for (const b of el.querySelectorAll("button[data-v]")) b.setAttribute("aria-pressed", b.classList.contains("on"));
  }
  get values() { return [...this.el.querySelectorAll("button[data-v].on")].map((b) => b.dataset.v); }
};

const EVENT_MARKS = [
  { ev: "launch", label: "Launch", c: "#ff8a3d" }, { ev: "burnout", label: "Burnout", c: "#4ea1ff" },
  { ev: "apogee", label: "Apogee", c: "#3ccf91" }, { ev: "eject", label: "Ejection", c: "#ff5a6a" },
  { ev: "shock", label: "Ejection", open: "Chute open", c: "#ff5a6a" },
  { ev: "landing", label: "Landing", c: "#b38cff" },
];

// The airframe a flight shows by default: its own, else the tab rocket when the log has tab commands.
FV.defaultRocket = (F) => F.rocket_model || (F.tab ? "tabs" : "classic");

class App {
  constructor() {
    const $ = (id) => document.getElementById(id);
    this.el = {
      stage: $("stage"), c3d: $("c3d"), hud: $("hud"), play: $("play"), scrub: $("scrub"), marks: $("marks"), bfull: $("bfull"), theme: $("theme"), hbar: $("hbar"), bsound: $("bsound"),
      flight: $("flight"), speed: $("speed"), auto: $("auto"), cam: $("cam"), chase: $("chase"), light: $("light"), controls: $("controls"),
      xrange: $("xrange"), xfps: $("xfps"), xinfo: $("xinfo"),
      xview: $("xview"), xq: $("xq"), xres: $("xres"), xspp: $("xspp"), xspprow: $("xspprow"), xread: $("xread"), xsound: $("xsound"), xreadrow: $("xreadrow"), xqhint: $("xqhint"),
      modal: $("modal"), mtext: $("mtext"), mbar: $("mbar"), mcancel: $("mcancel"),
      quality: $("quality"), qinfo: $("qinfo"), blink: $("blink"), fnotes: $("fnotes"), loading: $("loading"), ltext: $("ltext"),
      xmp4: $("xmp4"), rocket: $("rocket"), evtab: $("evtab"), rstats: $("rstats"), rhint: $("rhint"), broll: $("broll"),
    };
    this.el.speed = new FV.Seg(this.el.speed);
    for (const k of ["xq", "xres", "xfps", "xspp"]) this.el[k] = new FV.Seg(this.el[k]);
    this.el.xview = new FV.Toggles(this.el.xview);
    this.el.cam = new FV.Seg(this.el.cam);
    if (!$("gate").hidden) return; // phone notice (viewer/gate.js)
    if (!document.createElement("canvas").getContext("webgl2")) {
      return this.fail("This browser can't run the 3D view (WebGL 2 is off or unsupported). Try a current Chrome, Edge, Firefox or Safari, with hardware acceleration turned on.");
    }
    try { this.init(); } catch (e) { console.error(e); this.fail("The viewer failed to start: " + e.message); }
  }

  fail(msg) {
    this.el.loading.classList.remove("done");
    this.el.loading.innerHTML = `<div id="ltext"></div><div class="sub"></div>`;
    this.el.loading.firstChild.textContent = "The viewer can't start";
    this.el.loading.lastChild.textContent = msg;
  }

  init() {
    this.tl = new FV.Timeline();
    this.tl.auto = this.el.auto.checked;
    this.tl.reel = this.el.cam.value === "highlights"; // the default camera
    this.el.auto.disabled = this.tl.reel;
    this.tl.speed = +this.el.speed.value;
    this.scene = new FV.Scene(this.el.c3d);
    this.scene.applyPreset(this.el.light.value); // Golden hour by default
    this.charts = new FV.Charts(this.el.stage, this);
    this.hud = new FV.Hud(this.el.hud);
    this.exporter = new FV.Exporter(this);
    this.sound = new FV.Sound();
    this.playing = false;
    this.exporting = false;
    this.cache = {};

    const list = window.FLIGHT_LIST || [];
    if (!list.length) {
      return this.fail("No flights found. Run build_all.bat (see README).");
    }
    const want = new URLSearchParams(location.search).get("flight");
    const rk = new URLSearchParams(location.search).get("rocket");
    this.urlRocket = ["classic", "delta", "tabs"].includes(rk) ? rk : null;
    // One built-in flight (synthetic); ?flight= can pick another bundle if one is added.
    this.curId = want && list.includes(want) ? want : list.includes("synthetic") ? "synthetic" : list[0];
    this.loader = new FV.LoadUI(this);
    if (!("VideoEncoder" in window)) { this.el.xmp4.disabled = true; this.el.xmp4.title = "MP4 export needs WebCodecs (a current Chrome or Edge)"; }
    this.qPref = localStorage.getItem("fv.quality") || "auto";
    this.el.quality.value = this.qPref;
    this.qSamples = [];
    this.qCeil = FV.QUALITY.length - 1;
    this.setQ(this.qPref === "auto" ? FV.QUALITY_PRESETS.medium : FV.QUALITY_PRESETS[this.qPref]);
    this.bind();
    // Canvas text (HUD, charts) only uses a web font once it is loaded, so wait for both faces.
    const faces = ["600 12px 'Geist Mono'", "400 12px Roboto"].map((f) => document.fonts.load(f));
    Promise.all(faces).catch(() => {}).then(() => this.loadFlight(this.curId));
    requestAnimationFrame((ts) => this.loop(ts));
  }

  // Event times set by hand, per flight (built-in id, or an upload's title), on this computer. A saved
  // flight can carry its own (ev_override in its bundle); these win over them.
  evKey(id = this.curId, raw = this.raw) { return "fv.ev." + (id === "upload" ? "upload:" + (raw?.title || "") : id); }
  overrides(id, raw) {
    let o = {};
    try { o = JSON.parse(localStorage.getItem(this.evKey(id, raw)) || "{}"); } catch (e) { /* storage blocked */ }
    return { ...(raw?.ev_override || {}), ...o };
  }
  prepared(id, raw) {
    const ov = this.overrides(id, raw), key = id + "|" + JSON.stringify(ov);
    if (!this.cache[key]) this.cache[key] = FV.prepare(raw, ov);
    return this.cache[key];
  }

  loadFlight(id) {
    this.curId = id;
    const go = () => {
      this.raw = window.FLIGHTS[id];
      this.setFlight(this.prepared(id, this.raw));
      if (!this.urlDone) { this.urlDone = true; this.applyUrl(); }
      this.firstShown();
    };
    if (window.FLIGHTS && window.FLIGHTS[id]) return go();
    this.el.ltext.textContent = "Loading flight";
    const s = document.createElement("script");
    s.src = "flights/" + id + ".js";
    s.onload = go;
    s.onerror = () => (this.F ? alert("Could not load flights/" + id + ".js") : this.fail("Could not load flights/" + id + ".js. Check your connection and reload."));
    document.head.appendChild(s);
  }

  // A flight built from the user's files (Load data).
  showUpload(raw) {
    for (const k in this.cache) if (k.startsWith("upload|")) delete this.cache[k];
    this.curId = "upload";
    this.raw = raw;
    this.setFlight(this.prepared("upload", raw));
  }

  // New hand-set event times (from the Events panel): rebuild the flight, keep the moment and view.
  setOverride(k, v) {
    const key = this.evKey(), ov = this.overrides(this.curId, { title: this.raw.title });
    // Stored on the detected timeline: a typed time is on the current one, which a hand-set launch moved.
    const shift = this.F.shift || 0;
    if (v == null) delete ov[k];
    else ov[k] = v + shift;
    try {
      const base = this.raw.ev_override || {}, own = {};
      for (const j in ov) if (ov[j] !== base[j]) own[j] = ov[j];
      if (v == null && base[k] != null) own[k] = null; // reset a saved flight's own time: back to detected
      if (Object.keys(own).length) localStorage.setItem(key, JSON.stringify(own)); else localStorage.removeItem(key);
    } catch (e) { /* storage blocked */ }
    const t = this.tl.t + shift; // on the detected timeline
    this.setFlight(this.prepared(this.curId, this.raw), true);
    this.seek(t - (this.F.shift || 0));
    this.charts.applyWindow(this.tl.t, true);
  }
  resetOverrides() {
    try { localStorage.setItem(this.evKey(), JSON.stringify(Object.fromEntries(Object.keys(this.raw.ev_override || {}).map((k) => [k, null])))); } catch (e) { /* storage blocked */ }
    try { if (!this.raw.ev_override) localStorage.removeItem(this.evKey()); } catch (e) { /* storage blocked */ }
    this.setFlight(this.prepared(this.curId, this.raw), true);
  }

  // The Events panel: one row per event, the detected time and a box for your own.
  buildEvents() {
    const F = this.F, box = this.el.evtab, ov = F.overridden || [];
    const rows = [["launch", "Launch"], ["burnout", "Burnout"], ["apogee", "Apogee"], ["eject", "Ejection"], ["shock", "Chute open"], ["landing", "Landing"]];
    const cur = { ...F.ev, eject: F.ev.sep, shock: F.ev.shock };
    box.innerHTML = "<tr><td></td><td class='auto'>detected</td><td class='auto'>in use</td><td></td></tr>";
    for (const [k, label] of rows) {
      const auto = F.evAuto[k], tr = document.createElement("tr");
      const fmt = (v) => (v == null ? "none" : v.toFixed(3));
      tr.innerHTML = `<td>${label}</td><td class="auto">${fmt(auto)}</td><td><input type="number" step="0.001"></td><td><button title="Back to the detected time">&times;</button></td>`;
      const inp = tr.querySelector("input"), b = tr.querySelector("button");
      inp.value = cur[k] != null ? cur[k].toFixed(3) : "";
      inp.classList.toggle("set", ov.includes(k));
      b.disabled = !ov.includes(k);
      inp.onchange = () => { const v = inp.value.trim() === "" ? null : +inp.value; if (v == null || Number.isFinite(v)) this.setOverride(k, v); };
      b.onclick = () => this.setOverride(k, null);
      box.appendChild(tr);
    }
  }

  // The Roll panel: how the roll went, from the gyro (and the commanded fin tab angle, if logged).
  buildRoll() {
    const F = this.F, el = this.el;
    el.broll.hidden = !F.has_gyro;
    if (!F.has_gyro) return;
    const imu = F.imu, e = F.ev, burn = e.burnout ?? 1.6, apo = e.apogee;
    const span = (a, b, fn) => { let n = 0, s = 0, m = 0; for (let i = 0; i < imu.t.length; i++) if (imu.t[i] >= a && imu.t[i] <= b) { const v = fn(i); s += Math.abs(v); m = Math.max(m, Math.abs(v)); n++; } return { mean: n ? s / n : NaN, max: m }; };
    const rate = (i) => imu.spin[i];
    const boost = span(0, burn, rate), coast = span(burn, apo, rate), fl = span(0, e.sep ?? apo, rate);
    const roll = (t) => FV.interp(imu.t, imu.roll, t);
    const f = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : "–");
    const rows = [
      ["Peak roll rate, launch to ejection", f(fl.max) + " °/s"],
      ["Mean |roll rate|, boost", f(boost.mean) + " °/s"],
      ["Mean |roll rate|, coast", f(coast.mean) + " °/s"],
      ["Roll angle at burnout", f(roll(burn)) + "°"],
      ["Roll angle at apogee", f(roll(apo)) + "°"],
      ["Turns, launch to apogee", f(roll(apo) / 360, 2)],
    ];
    if (F.tab) {
      let m = 0, s = 0, n = 0;
      for (let i = 0; i < F.tab.t.length; i++) if (F.tab.t[i] >= 0 && F.tab.t[i] <= apo) { m = Math.max(m, Math.abs(F.tab.deg[i])); s += Math.abs(F.tab.deg[i]); n++; }
      rows.push(["Peak tab command, to apogee", f(m, 1) + "°"], ["Mean |tab command|, to apogee", f(n ? s / n : NaN, 1) + "°"]);
    }
    el.rstats.innerHTML = rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join("");
    el.rhint.textContent = (F.tab ? "The roll chart shows roll rate and the commanded tab angle. " : "The roll chart shows roll rate and roll angle. A log with a fin tab angle column (degrees) adds the commanded angle. ")
      + "Roll angle is integrated from the gyro, zero at launch.";
  }

  // Once: when the first flight is up and the scenery photos are decoded, measure the GPU (Auto
  // quality) and drop the loading screen.
  firstShown() {
    if (this.shown) return;
    this.shown = true;
    this.el.ltext.textContent = "Loading scenery";
    this.scene.env.ready.then(() => {
      if (this.qPref === "auto") this.bench();
      if (window.fvLoading) fvLoading.done();
      this.el.loading.classList.add("done");
      setTimeout(() => (this.el.loading.hidden = true), 500);
    });
  }

  // ------------------------------------------------------------ quality
  setQ(i) {
    this.scene.setQuality(i);
    const q = FV.QUALITY[this.scene.qi];
    this.el.qinfo.textContent = this.qPref === "auto" ? "Auto is using " + q.label : "";
    this.refine = null;
    this.refineKey = null;
  }
  // Time a few Medium frames (readPixels waits for the GPU) and start Auto from what they say.
  bench() {
    const sc = this.scene, gl = sc.renderer.getContext(), px = new Uint8Array(4), ms = [];
    this.setQ(FV.QUALITY_PRESETS.medium);
    for (let i = 0; i < 11; i++) {
      const t0 = performance.now();
      sc.version++;
      this.render();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      if (i >= 3) ms.push(performance.now() - t0);
    }
    ms.sort((a, b) => a - b);
    const m = ms[ms.length >> 1];
    this.setQ(m < 7 ? 4 : m < 12 ? 3 : m < 22 ? 2 : m < 40 ? 1 : 0);
    this.benchMs = m;
  }
  // Auto quality while playing: step down below 40 fps, step up while frames keep pace with the
  // display; after a step down, never climb past that level again (no flip-flopping).
  adapt(dt) {
    if (this.qPref !== "auto" || !this.playing || this.exporting || !dt) { this.qSamples.length = 0; return; }
    // Judge every 90 frames or 1.5 s, whichever comes first (a slow GPU can't wait 90 frames).
    this.qSamples.push(dt);
    const sum = this.qSamples.reduce((x, y) => x + y, 0);
    if (this.qSamples.length < 90 && !(sum > 1.5 && this.qSamples.length >= 4)) return;
    const m = this.qSamples.sort((a, b) => a - b)[this.qSamples.length >> 1];
    this.qSamples.length = 0;
    this.refresh = Math.min(this.refresh || 1, m);
    const qi = this.scene.qi, last = this.qLast;
    this.qLast = null;
    // A step down that didn't speed things up: the limit is elsewhere (CPU, display). Undo it and stop.
    if (last && m > 0.88 * last.m) { this.qCeil = last.from; this.qLocked = true; this.setQ(last.from); return; }
    if (this.qLocked) return;
    if (m > 1 / 40 && qi > 0) { // below 40 fps
      const to = Math.max(0, qi - (m > 1 / 12 ? 2 : 1)); // very slow: two steps at once
      this.qLast = { from: qi, m };
      this.qCeil = to;
      this.setQ(to);
    } else if (m < 1.15 * this.refresh && m < 1 / 50 && qi < this.qCeil) this.setQ(qi + 1); // keeping pace with the display
  }

  // ------------------------------------------------------------ links
  linkUrl() {
    const el = this.el, p = new URLSearchParams();
    if (this.curId !== "synthetic") p.set("flight", this.curId);
    p.set("t", this.tl.t.toFixed(3));
    if (el.cam.value !== "highlights") p.set("cam", el.cam.value);
    if (this.rocketPick !== FV.defaultRocket(this.F)) p.set("rocket", this.rocketPick);
    if (el.light.value !== "golden") p.set("light", el.light.value);
    if (el.speed.value !== "1") p.set("speed", el.speed.value);
    if (el.auto.checked) p.set("auto", "1");
    if (el.chase.value !== "1") p.set("chase", el.chase.value);
    const w = this.charts.win;
    if (w !== "full") p.set("win", Array.isArray(w) ? w.map((x) => x.toFixed(3)).join(",") : String(w));
    return location.origin + location.pathname + "?" + p.toString();
  }
  async copyLink() {
    const b = this.el.blink, url = this.linkUrl();
    try { await navigator.clipboard.writeText(url); b.textContent = "Copied"; }
    catch { prompt("Link", url); }
    setTimeout(() => (b.textContent = "Copy link"), 1500);
  }

  setFlight(F, keep) {
    this.F = F;
    this.pause();
    if (!keep) { this.tl.t = -1.0; this.charts.win = "full"; }
    this.tl.reset(F);
    if (!keep) this.rocketPick = this.urlRocket || FV.defaultRocket(F);
    this.el.rocket.value = this.rocketPick;
    this.scene.model = this.rocketPick;
    this.scene.setFlight(F);
    this.charts.setFlight(F);
    this.el.scrub.min = F.tMin;
    this.el.scrub.max = F.tMax;
    const up = this.curId === "upload";
    // Burnout is the program (the wordmark in the header); the flight's own name sits beside it.
    this.flightName = F.title;
    document.title = this.curId === "synthetic" ? "Burnout" : F.title + " | Burnout";
    this.el.fnotes.replaceChildren(...[F.subtitle, ...(F.notes || []), F.rocket_note].filter(Boolean).map((n) => Object.assign(document.createElement("li"), { textContent: n })));
    this.el.flight.textContent = this.flightName;
    this.el.blink.disabled = up;
    this.el.blink.title = up ? "Your own data isn't uploaded, so it can't be linked" : "Copy a link to this moment";
    this.buildEvents();
    this.buildRoll();
    this.layout();
    this.updateExportInfo();
  }

  // Size the stage. layout(): fill the window above the controls (responsive design size).
  // layout(cssW): the fixed 1280 x 720 export layout at cssW CSS px wide.
  // ?flight=synthetic&t=1.2&win=boost|full|20|4|1|a,b&cam=chase|ground&chase=1&light=midday|golden&speed=0.1&auto=1
  applyUrl() {
    const p = new URLSearchParams(location.search), el = this.el;
    if (p.has("speed")) { el.speed.value = p.get("speed"); this.tl.speed = +p.get("speed"); }
    if (p.has("auto")) { el.auto.checked = p.get("auto") !== "0"; this.tl.auto = el.auto.checked; }
    if (p.has("chase")) el.chase.value = p.get("chase");
    if (p.has("light")) { el.light.value = p.get("light"); el.light.onchange(); }
    if (p.has("cam")) { el.cam.value = ["chase", "ground", "onboard"].includes(p.get("cam")) ? p.get("cam") : "highlights"; el.cam.onchange(); }
    const w = p.get("win");
    if (w) {
      if (w.includes(",")) this.setChartWindow(w.split(",").map(Number));
      else if (w === "boost") { this.setChartWindow([-0.25, (this.F.ev.burnout ?? 1.6) + 0.35]); this.seek(-0.25); }
      else this.setChartWindow(w === "full" ? "full" : +w);
    }
    if (p.has("t")) this.seek(+p.get("t"));
    this.updateExportInfo();
  }

  layout(cssW) {
    if (!this.F) return;
    let W = 1280, H = 720;
    if (!cssW) {
      const fs = document.body.classList.contains("fs");
      const availW = Math.max(640, window.innerWidth);
      const availH = Math.max(360, window.innerHeight - (fs ? 0 : this.el.controls.offsetHeight));
      const aspect = availW / availH;
      if (aspect >= 1.25) { H = 720; W = Math.round(Math.min(2600, Math.max(1100, H * aspect))); }
      else { W = 1000; H = Math.round(Math.min(1700, Math.max(800, W / aspect))); }
      cssW = Math.floor(W * Math.max(0.5, Math.min(availW / W, availH / H)));
    }
    FV.L = FV.makeLayout(W, H);
    this.cssW = cssW;
    const s = cssW / FV.L.W, h = Math.floor(FV.L.H * s);
    const st = this.el.stage;
    st.style.width = cssW + "px";
    st.style.height = h + "px";
    const V = FV.L.view;
    this.el.c3d.style.left = V.x * s + "px";
    this.el.c3d.style.top = V.y * s + "px";
    // Live: sharp under pinch-zoom too (FV.pr). Exports: the plain device ratio, so output size is exact.
    const pr = this.exporting ? devicePixelRatio : FV.pr();
    this.lastPr = pr;
    this.scene.resize(V.w * s, V.h * s, pr);
    this.hud.resize(cssW, h, pr, s);
    st.style.setProperty("--s", s); // header controls scale with the stage
    Object.assign(this.el.hbar.style, { left: V.x * s + "px", top: V.y * s + "px", width: Math.max(120, V.w - 175) * s + "px" });
    this.charts.build(s, pr);
    this.buildMarks();
    this.render();
  }

  render() {
    const F = this.F;
    if (!F) return;
    const t = Math.max(F.tMin, Math.min(F.tMax, this.tl.t));
    const r = FV.sample(F, t);
    // Highlights: the camera this moment of the flight cuts to.
    if (this.tl.reel && !this.exporting) { const c = FV.reelAt(F, t)[2]; if (c !== this.scene.mode) this.scene.setMode(c, true); }
    if (this.scene.mode === "chase") r.chase = FV.chaseAt(F, t, +this.el.chase.value);
    this.scene.update(r, t);
    this.charts.applyWindow(t);
    this.hud.draw(F, r, this);
    if (!this.exporting) {
      this.el.scrub.value = t;
      this.el.scrub.style.setProperty("--p", ((100 * (t - F.tMin)) / (F.tMax - F.tMin)).toFixed(2) + "%");
    }
  }

  loop(ts) {
    const raw = this.last ? (ts - this.last) / 1000 : 0, dt = Math.min(0.1, raw);
    this.last = ts;
    this.adapt(raw);
    if (this.F && !this.exporting) {
      const t0 = this.tl.t;
      if (this.playing) {
        this.tl.advance(this.F, dt);
        if (this.tl.t >= this.F.tMax) { this.tl.t = this.F.tMax; this.pause(); }
      }
      this.renderOrRefine();
      this.sound.update(this.F, this.tl.t, t0, this.playing, this.scene.soundPath());
    } else if (this.F) this.sound.update(this.F, this.tl.t, this.tl.t, false); // exporting: flight sounds off
    requestAnimationFrame((t) => this.loop(t));
  }

  // While playing, or when anything changed: a normal frame. When the view is still: keep adding
  // jittered sub-renders and show their average (anti-aliasing like a paused cinematic frame), then
  // stop drawing until something changes.
  renderOrRefine() {
    const sc = this.scene, key = [this.tl.t, sc.mode, this.el.chase.value, sc.version, ...sc.camera.matrixWorld.elements].join();
    if (this.playing || key !== this.refineKey) {
      if (this.refine?.n) this.refine.end();
      this.render();
      this.refineKey = [this.tl.t, sc.mode, this.el.chase.value, sc.version, ...sc.camera.matrixWorld.elements].join();
      this.still = 0;
      return;
    }
    const R = (this.refine = this.refine || new FV.Cinematic(sc)), N = sc.q.refine;
    if (++this.still < 3 || this.still > N + 3) return;
    const t = Math.max(this.F.tMin, Math.min(this.F.tMax, this.tl.t));
    if (this.still === 3) R.begin();
    for (let i = 0; i < 2 && R.n < N; i++) R.sample(this, t, R.n + 1, N, 0, false);
    if (R.n % 8 === 0 || R.n >= N) R.present(this, t, t);
    if (R.n >= N) { R.end(); this.still = N + 4; }
    this.refineKey = [this.tl.t, sc.mode, this.el.chase.value, sc.version, ...sc.camera.matrixWorld.elements].join();
  }

  play() {
    if (this.tl.t >= this.F.tMax - 0.01) this.tl.t = this.F.tMin;
    this.playing = true;
    this.tl.reset(this.F);
    this.el.play.classList.add("on");
  }
  pause() { this.playing = false; this.el.play.classList.remove("on"); }
  seek(t) {
    this.tl.t = Math.max(this.F.tMin, Math.min(this.F.tMax, t));
    this.tl.reset(this.F);
  }
  setChartWindow(w) {
    this.charts.win = w;
    this.charts.applyWindow(this.tl.t, true);
    this.updateExportInfo();
  }

  jumpTime(ev) {
    const e = this.F.ev;
    return { launch: -0.5, burnout: e.burnout != null ? e.burnout - 0.4 : null, apogee: e.apogee - 1.5,
      eject: e.eject != null ? e.eject - 0.6 : null,
      shock: e.shock != null ? e.shock - (e.eject != null ? 0.4 : 0.6) : null, landing: e.landing != null ? e.landing - 2 : null }[ev];
  }

  updateExportInfo() {
    if (!this.F) return;
    const fps = +this.el.xfps.value, [a, b] = this.exporter.range(this.el.xrange.value);
    const n = this.exporter.frameTimes(a, b, fps).length;
    this.el.xinfo.textContent = `${FV.fmtT(a)} to ${FV.fmtT(b)}: ${(n / fps).toFixed(1)} s of video at the current speed`;
  }

  // Cinematic export settings, or null for the normal (real-time quality) export.
  cineOpts() {
    const el = this.el;
    // Cinematic: 16 or 64 renders averaged per frame (edges, soft shadows, sky light); no motion blur
    // or depth of field.
    return el.xq.value === "cine" ? { res: el.xres.value, spp: +el.xspp.value, blur: false, dof: false } : null;
  }

  async runExport(kind) {
    const ex = this.exporter, el = this.el;
    this.pause();
    ex.cancel = false;
    el.modal.hidden = false;
    el.mtext.textContent = "Rendering";
    el.mbar.style.width = "0%";
    // One file per selected shot, one after another.
    const views = kind === "reel" ? [FV.EXPORT_VIEWS.reel] : el.xview.values.map((k) => FV.EXPORT_VIEWS[k]);
    let shot = "";
    const progress = (f, txt) => { el.mbar.style.width = (f * 100).toFixed(1) + "%"; el.mtext.textContent = `Rendering ${kind === "reel" ? "highlight reel" : kind.toUpperCase()}${shot}: ${txt}`; };
    try {
      const o = this.cineOpts();
      for (let i = 0; i < views.length && !ex.cancel; i++) {
        const v = views[i];
        shot = views.length > 1 ? ` (${v.label}, ${i + 1} of ${views.length})` : "";
        if (kind === "reel") { await ex.mp4(null, +el.xfps.value, progress, o, v, ex.reelPlan(+el.xfps.value)); break; }
        if (kind === "png") await ex.png(o, progress, v);
        else await ex.mp4(el.xrange.value, +el.xfps.value, progress, o, v);
      }
    } catch (e) {
      alert("Export failed: " + e.message);
      console.error(e);
    } finally {
      el.modal.hidden = true;
    }
  }

  // Event marks above the scrubber; a label that would overlap the previous one shows on hover only.
  buildMarks() {
    const F = this.F, box = this.el.marks;
    box.replaceChildren();
    const at = { launch: 0, burnout: F.ev.burnout, apogee: F.ev.apogee, eject: F.ev.eject, shock: F.ev.shock, landing: F.ev.landing };
    let lastEnd = -Infinity;
    const w = box.clientWidth || 600;
    for (const m0 of EVENT_MARKS) {
      // With the charge seen on its own, the shock is the chute opening.
      const m = m0.open && F.ev.eject != null ? { ...m0, label: m0.open, c: "#ffb347" } : m0;
      const t = at[m.ev];
      if (t == null || this.jumpTime(m.ev) == null) continue;
      const f = (t - F.tMin) / (F.tMax - F.tMin);
      const b = document.createElement("button");
      b.className = "mark";
      b.style.left = (100 * f).toFixed(3) + "%";
      b.style.setProperty("--c", m.c);
      b.title = `Jump to ${m.label.toLowerCase()} (${FV.fmtT(t)})`;
      b.innerHTML = `<span>${m.label}</span><i></i>`;
      b.onclick = () => this.seek(this.jumpTime(m.ev));
      box.appendChild(b);
      const half = (m.label.length * 5.6) / 2 + 4, x = f * w;
      if (x - half < lastEnd) b.classList.add("quiet"); else lastEnd = x + half;
    }
  }

  // Theme setting: "system" (follow the OS, also when it changes), "light" or "dark". Remembered.
  setThemePref(pref, quiet) {
    try { if (pref === "system") localStorage.removeItem("fv.theme"); else localStorage.setItem("fv.theme", pref); } catch (e) { /* storage blocked */ }
    this.themePref = pref;
    this.el.theme.value = pref;
    this.applyTheme(quiet);
  }
  applyTheme(quiet) {
    const name = this.themePref === "system" ? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : this.themePref;
    if (quiet !== true && FV.T.name === name) return;
    FV.T = FV.THEMES[name];
    document.documentElement.dataset.theme = name;
    document.querySelector('meta[name="theme-color"]').content = name === "dark" ? "#1c1c1d" : "#f1f2f3";
    if (!quiet) this.layout();
  }

  toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  }
  poke() {
    const b = document.body;
    b.classList.remove("idle");
    clearTimeout(this.idleT);
    if (!b.classList.contains("fs")) return;
    this.idleT = setTimeout(() => {
      if (this.el.controls.matches(":hover") || document.querySelector(":popover-open, dialog[open]")) return this.poke();
      b.classList.add("idle");
    }, 2500);
  }

  bind() {
    const el = this.el;
    el.play.onclick = () => (this.playing ? this.pause() : this.play());
    el.scrub.oninput = () => this.seek(+el.scrub.value);
    el.bfull.onclick = () => this.toggleFullscreen();
    // Sound starts on the first click or key press (browsers block audio before one).
    const soundLabel = () => {
      el.bsound.classList.toggle("muted", !this.sound.on);
      el.bsound.title = this.sound.on ? "Mute (M)" : "Unmute (M)";
      el.bsound.setAttribute("aria-label", this.sound.on ? "Mute" : "Unmute");
    };
    soundLabel();
    el.bsound.onclick = () => { this.sound.setOn(!this.sound.on); soundLabel(); };
    for (const ev of ["pointerdown", "keydown"]) window.addEventListener(ev, () => this.sound.start(), true);
    let saved = null;
    try { saved = localStorage.getItem("fv.theme"); } catch (e) { /* storage blocked */ }
    this.setThemePref(saved === "light" || saved === "dark" ? saved : "system", true);
    el.theme.onchange = () => this.setThemePref(el.theme.value);
    matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => this.themePref === "system" && this.applyTheme());
    // Pinch-zoom: re-render the canvases at the new magnification once the gesture settles.
    if (window.visualViewport) visualViewport.addEventListener("resize", () => {
      clearTimeout(this.pinchT);
      this.pinchT = setTimeout(() => { if (!this.exporting && Math.abs(FV.pr() - this.lastPr) > 0.05) this.layout(); }, 200);
    });
    document.addEventListener("fullscreenchange", () => {
      document.body.classList.toggle("fs", !!document.fullscreenElement);
      this.layout();
      this.poke();
    });
    // Fullscreen: the bar fades after 2.5 s without mouse movement (not while over it or a panel is open).
    window.addEventListener("mousemove", () => this.poke());
    el.speed.onchange = () => { this.tl.speed = +el.speed.value; this.updateExportInfo(); };
    el.auto.onchange = () => { this.tl.auto = el.auto.checked; this.updateExportInfo(); };
    el.cam.onchange = () => {
      this.tl.reel = el.cam.value === "highlights";
      el.auto.disabled = this.tl.reel; // Highlights paces itself
      if (!this.tl.reel) this.scene.setMode(el.cam.value, true);
      el.chase.disabled = !["chase", "highlights"].includes(el.cam.value);
      if (this.F) { this.tl.reset(this.F); this.updateExportInfo(); this.render(); }
    };
    el.light.onchange = () => this.scene.applyPreset(el.light.value);
    el.rocket.onchange = () => { this.rocketPick = el.rocket.value; this.scene.model = this.rocketPick; this.scene.setFlight(this.F); this.layout(); };
    document.getElementById("evreset").onclick = () => this.resetOverrides();
    el.xrange.onchange = el.xfps.onchange = () => this.updateExportInfo();
    const xq = () => {
      const cine = el.xq.value === "cine";
      if (!cine) el.xres.value = "1080p";
      for (const b of el.xres.el.querySelectorAll("button")) b.disabled = !cine;
      el.xspprow.hidden = !cine;
      el.xqhint.textContent = cine
        ? "Cinematic renders a much heavier scene: 3D ground, dense plants to the horizon, sky light and soft shadows, volumetric smoke, cloud shadows. Much slower: minutes per few seconds of video. 64 samples is cleaner than 16, four times slower. The first one loads extra scenery."
        : "Standard renders like the live view, in 1080p.";
    };
    el.xq.onchange = xq;
    xq();
    el.xview.onchange = () => (el.xreadrow.hidden = !el.xview.values.some((k) => k !== "dash"));
    // Panels are manual popovers (Firefox closes automatic ones when a dropdown opens): close them on
    // a click outside the panel and its button, and on Esc.
    const panels = [...document.querySelectorAll(".panel[popover]")];
    document.addEventListener("pointerdown", (e) => {
      for (const p of panels) {
        if (!p.matches(":popover-open") || p.contains(e.target)) continue;
        if (e.target.closest(`[popovertarget="${p.id}"]`)) continue;
        p.hidePopover();
      }
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") for (const p of panels) if (p.matches(":popover-open")) p.hidePopover(); });
    for (const p of panels) p.addEventListener("beforetoggle", (e) => { if (e.newState === "open") for (const q of panels) if (q !== p && q.matches(":popover-open")) q.hidePopover(); });
    for (const b of document.querySelectorAll("[data-ev]")) b.onclick = () => this.seek(this.jumpTime(b.dataset.ev));
    document.getElementById("xpng").onclick = () => this.runExport("png");
    document.getElementById("xmp4").onclick = () => this.runExport("mp4");
    document.getElementById("xreel").onclick = () => this.runExport("reel");
    el.mcancel.onclick = () => (this.exporter.cancel = true);
    el.blink.onclick = () => this.copyLink();
    el.quality.onchange = () => {
      this.qPref = el.quality.value;
      localStorage.setItem("fv.quality", this.qPref);
      this.qCeil = FV.QUALITY.length - 1;
      this.qLocked = false;
      if (this.qPref === "auto") this.bench();
      else this.setQ(FV.QUALITY_PRESETS[this.qPref]);
    };
    // Export runs from its panel: close the panel first so it isn't in the way.
    for (const id of ["xpng", "xmp4", "xreel"]) document.getElementById(id).addEventListener("click", () => document.getElementById("pexp").hidePopover(), true);
    window.addEventListener("resize", () => {
      if (this.exporting) return;
      this.layout();
      clearTimeout(this.rebench);
      if (this.qPref === "auto" && this.shown) this.rebench = setTimeout(() => { this.qCeil = FV.QUALITY.length - 1; this.qLocked = false; this.bench(); }, 600);
    });
    window.addEventListener("keydown", (e) => {
      if (e.target.tagName === "SELECT" || e.target.tagName === "INPUT" && e.target.type !== "range" || this.exporting || document.querySelector("dialog[open]")) return;
      if (e.code === "Space") { e.preventDefault(); this.playing ? this.pause() : this.play(); }
      else if (e.code === "ArrowRight" || e.code === "ArrowLeft") {
        e.preventDefault();
        const d = (e.shiftKey ? 1 : this.F.imuHz > 200 ? 1 / 960 : 0.05) * (e.code === "ArrowRight" ? 1 : -1);
        this.pause();
        this.seek(this.tl.t + d);
      } else if (e.key === "Home") this.seek(this.F.tMin);
      else if (e.key === "w" || e.key === "W") this.setChartWindow("full");
      else if (e.key === "f" || e.key === "F") this.toggleFullscreen();
      else if (e.key === "m" || e.key === "M") el.bsound.click();
      else if (e.key === "t" || e.key === "T") this.setThemePref(FV.T.name === "dark" ? "light" : "dark");
      else if (e.key === "c" || e.key === "C") { el.cam.value = { highlights: "chase", chase: "ground", ground: "onboard", onboard: "highlights" }[el.cam.value]; el.cam.onchange(); }
      else if (e.key === "?") document.getElementById("phelp").togglePopover();
    });
  }
}

window.addEventListener("DOMContentLoaded", () => (window.app = new App()));
