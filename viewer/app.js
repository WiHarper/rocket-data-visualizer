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

const EVENT_MARKS = [
  { ev: "launch", label: "Launch", c: "#ff8a3d" }, { ev: "burnout", label: "Burnout", c: "#4ea1ff" },
  { ev: "apogee", label: "Apogee", c: "#3ccf91" }, { ev: "eject", label: "Ejection", c: "#ff5a6a" },
  { ev: "shock", label: "Ejection", open: "Chute open", c: "#ff5a6a" },
  { ev: "main", label: "Main", c: "#ffb347" },
  { ev: "landing", label: "Landing", c: "#b38cff" },
];

// The airframe a flight shows by default: its own, else the tab rocket when the log has tab commands.
FV.defaultRocket = (F) => F.rocket_model || (F.burn2 ? "twostage" : F.tab ? "tabs" : "classic"); // (two burns: the two-stage rocket)

class App {
  constructor() {
    const $ = (id) => document.getElementById(id);
    this.el = {
      stage: $("stage"), c3d: $("c3d"), vcv: $("vcv"), hud: $("hud"), play: $("play"), scrub: $("scrub"), marks: $("marks"), bfull: $("bfull"), theme: $("theme"), hbar: $("hbar"), bsound: $("bsound"),
      flight: $("flight"), speed: $("speed"), auto: $("auto"), cam: $("cam"), chase: $("chase"), light: $("light"), controls: $("controls"),
      xrange: $("xrange"), xfps: $("xfps"), xinfo: $("xinfo"),
      xview: $("xview"), xcam: $("xcam"), xquick: $("xquick"), xquickrow: $("xquickrow"), xviewhint: $("xviewhint"), xcamhint: $("xcamhint"), xtext: $("xtext"), xfast: $("xfast"), xres: $("xres"), xread: $("xread"), xsound: $("xsound"), xreadrow: $("xreadrow"), xqhint: $("xqhint"),
      modal: $("modal"), mtext: $("mtext"), mbar: $("mbar"), mstep: $("mstep"), mleft: $("mleft"), chartlist: $("chartlist"), mcancel: $("mcancel"),
      quality: $("quality"), qinfo: $("qinfo"), fnotes: $("fnotes"), loading: $("loading"), ltext: $("ltext"),
      xmp4: $("xmp4"), rocket: $("rocket"), evtab: $("evtab"),
    };
    this.el.speed = new FV.Seg(this.el.speed);
    for (const k of ["xres", "xfps"]) this.el[k] = new FV.Seg(this.el[k]);
    for (const k of ["xview", "xcam"]) this.el[k] = new FV.Seg(this.el[k]);
    this.el.cam = new FV.Seg(this.el.cam);
    if (!$("gate").hidden) return; // phone notice (viewer/gate.js)
    if (!document.createElement("canvas").getContext("webgl2")) {
      return this.fail("This browser can't run the 3D view (WebGL 2 is off or unsupported). Try a current Chrome, Edge, Firefox or Safari, with hardware acceleration turned on.");
    }
    try { this.init(); } catch (e) { console.error(e); this.fail("The viewer failed to start: " + e.message); }
  }

  fail(msg) {
    if (document.getElementById("about")) this.homeAbout();
    this.el.loading.classList.remove("done");
    this.el.loading.innerHTML = `<div id="ltext"></div><div class="sub"></div>`;
    this.el.loading.firstChild.textContent = "The viewer can't start";
    this.el.loading.lastChild.textContent = msg;
  }

  init() {
    this.tl = new FV.Timeline();
    this.tl.auto = this.el.auto.checked;
    this.tl.reel = this.el.cam.value === "highlights"; // the default camera
    this.tl.speed = +this.el.speed.value;
    this.scene = new FV.Scene(this.el.c3d);
    this.scene.applyPreset(this.el.light.value); // Golden hour by default
    this.charts = new FV.Charts(this.el.stage, this);
    this.hud = new FV.Hud(this.el.hud);
    this.exporter = new FV.Exporter(this);
    this.sound = new FV.Sound();
    this.video = new FV.LaunchVideo(this);
    this.playing = false;
    this.exporting = false;
    this.cache = {};

    const list = window.FLIGHT_LIST || [];
    if (!list.length) {
      return this.fail("No flights found. Run build_all.bat (see README).");
    }
    const want = new URLSearchParams(location.search).get("flight");
    const rk = new URLSearchParams(location.search).get("rocket");
    this.urlRocket = ["classic", "delta", "tabs", "twostage"].includes(rk) ? rk : null;
    // The demo flight; ?flight= can pick another bundle.
    this.curId = want && list.includes(want) ? want : list.includes("demo") ? "demo" : list[0];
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
    const src = "flights/" + id + ".js";
    const run = () => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = go;
      s.onerror = () => (this.F ? alert("Could not load " + src) : this.fail("Could not load " + src + ". Check your connection and reload."));
      document.head.appendChild(s);
    };
    // Download it first with byte progress for the loading bar (the script tag then comes from the
    // browser cache); from file://, where fetch isn't allowed, straight to the script tag.
    if (location.protocol === "file:" || !window.ReadableStream) return run();
    fetch(src).then(async (res) => {
      const total = +res.headers.get("content-length") || 0, rd = res.body.getReader();
      let n = 0;
      for (;;) {
        const { done, value } = await rd.read();
        if (done) break;
        n += value.length;
        if (total && window.fvLoading) fvLoading.part(id + ".js", n / total);
      }
    }).catch(() => {}).finally(run);
  }

  // A flight built from the user's files (Load data).
  showUpload(raw) {
    for (const k in this.cache) if (k.startsWith("upload|")) delete this.cache[k];
    this.curId = "upload";
    this.raw = raw;
    this.setFlight(this.prepared("upload", raw));
  }

  // A rocket read from an .ork file: a choice in Settings from now on.
  setOrk(spec) {
    FV.orkSpec = spec;
    const o = this.el.rocket.querySelector('option[value="ork"]');
    o.hidden = false;
    o.textContent = `${spec.name} (.ork)`;
  }
  flyOrk() { this.el.rocket.value = "ork"; this.el.rocket.onchange(); }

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

  // The stagings of this flight: "stage", then "stage2" and so on.
  stageKeys() { return ["stage", ...Object.keys(this.F.ev).filter((k) => /^stage\d/.test(k))]; }
  stageName(k) { return this.F.drops.length > 1 ? `Staging ${k.slice(5) || 1}` : "Staging"; }

  // The Events panel: one row per event, the detected time and a box for your own.
  buildEvents() {
    const F = this.F, box = this.el.evtab, ov = F.overridden || [];
    const rows = [["launch", "Launch"], ["burnout", "Burnout"], ...(F.burns.length || F.drops.length ? this.stageKeys().map((k) => [k, this.stageName(k)]) : []), ["apogee", "Apogee"], ["eject", "Ejection"], ["shock", F.ev.main != null ? "Drogue open" : "Chute open"], ["main", "Main chute"], ["landing", "Landing"]];
    const cur = { ...F.ev, eject: F.ev.sep, shock: F.ev.shock };
    box.innerHTML = "<tr><td></td><td class='head'>detected</td><td class='head'>in use</td><td></td></tr>";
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

  // The Charts panel: one row per chart, in order. Tick to show it; drag a row, or use the arrows, to
  // move it.
  buildChartList() {
    const C = this.charts, box = this.el.chartlist;
    const apply = () => { C.savePrefs(); this.buildChartList(); this.layout(); };
    const move = (k, to) => { const o = C.order.filter((x) => x !== k); o.splice(Math.max(0, Math.min(o.length, to)), 0, k); C.order = o; apply(); };
    box.replaceChildren(...C.order.map((k, i) => {
      const d = FV.CHARTS.find((c) => c.key === k), here = C.has(k), li = document.createElement("li");
      li.draggable = true;
      li.className = here ? "" : "none";
      li.innerHTML = `<span class="grip" aria-hidden="true">⠿</span><label><input type="checkbox"${C.off.has(k) ? "" : " checked"}> ${d.name}${here ? "" : ` <span class="hint">(not in this log)</span>`}</label>
        <button class="up" title="Move up" aria-label="Move ${d.name} up">↑</button><button class="dn" title="Move down" aria-label="Move ${d.name} down">↓</button>`;
      li.querySelector("input").onchange = (e) => { if (e.target.checked) C.off.delete(k); else C.off.add(k); apply(); };
      const up = li.querySelector(".up"), dn = li.querySelector(".dn");
      up.disabled = i === 0; dn.disabled = i === C.order.length - 1;
      up.onclick = () => move(k, i - 1);
      dn.onclick = () => move(k, i + 1);
      li.ondragstart = (e) => { this.dragKey = k; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", k); li.classList.add("drag"); };
      li.ondragend = () => { this.dragKey = null; li.classList.remove("drag"); for (const x of box.children) x.classList.remove("over"); };
      li.ondragover = (e) => { if (!this.dragKey) return; e.preventDefault(); for (const x of box.children) x.classList.toggle("over", x === li); };
      li.ondrop = (e) => { if (!this.dragKey) return; e.preventDefault(); e.stopPropagation(); move(this.dragKey, i); };
      return li;
    }));
  }

  // Once: when the first flight is up and the scenery photos are decoded, measure the GPU (Auto
  // quality) and drop the loading screen.
  firstShown() {
    if (this.shown) return;
    this.shown = true;
    this.el.ltext.textContent = "Loading scenery";
    this.scene.env.ready.then(() => this.scene.warm()).catch((e) => console.warn("warm-up", e)).then(() => {
      if (this.qPref === "auto") this.bench();
      if (window.fvLoading) fvLoading.done();
      const go = () => {
        this.el.loading.classList.add("done");
        setTimeout(() => { this.el.loading.hidden = true; this.homeAbout(); }, 500);
      };
      if (!window.fvLoading?.first) return go();
      // First visit: the About text stays up until Start is pressed.
      const b = document.getElementById("lstart");
      this.el.ltext.hidden = true;
      this.el.loading.querySelector(".lbar").hidden = true;
      b.hidden = false;
      b.focus({ preventScroll: true });
      b.onclick = () => { b.onclick = null; b.blur(); try { localStorage.setItem("fv.seen", "1"); } catch (e) { /* storage blocked */ } go(); };
    });
  }
  // The About text is written once, on the loading screen; afterwards it lives in the About panel.
  homeAbout() { document.getElementById("aboutbody").append(document.getElementById("about")); }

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
    this.force3d = true; // (also while a video covers it)
    this.setQ(FV.QUALITY_PRESETS.medium);
    for (let i = 0; i < 11; i++) {
      const t0 = performance.now();
      sc.version++;
      this.render();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      if (i >= 3) ms.push(performance.now() - t0);
    }
    this.force3d = false;
    ms.sort((a, b) => a - b);
    const m = ms[ms.length >> 1];
    this.setQ(m < 7 ? 4 : m < 12 ? 3 : m < 22 ? 2 : m < 40 ? 1 : 0);
    this.benchMs = m;
  }
  // Is there room for the next level up? Times two frames at this level (readPixels waits for the GPU)
  // and scales by how much more that level draws. Frames keeping pace with the display don't say how
  // much is spare, and switching level to find out freezes the view for a moment, twice if it's wrong.
  roomAbove(qi) {
    const gl = this.scene.renderer.getContext(), px = new Uint8Array(4), wait = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    let best = Infinity;
    wait();
    for (let i = 0; i < 2; i++) { const t0 = performance.now(); this.scene.version++; this.render(); wait(); best = Math.min(best, performance.now() - t0); }
    return best * [1.5, 1.7, 2.3, 1.6][qi] < 1050 * Math.max(this.refresh, 1 / 75);
  }
  // Auto quality while playing: step down below 40 fps or when it keeps stuttering, step up while
  // frames keep pace with the display; after a step down, never climb past that level again (no
  // flip-flopping). Stutter: the share of time lost in frames much longer than the typical one (a
  // steady 60 fps with regular hitches has a perfect median). One hitch is forgiven (a camera cut, the
  // browser tidying up): it takes two bad windows out of three.
  adapt(dt) {
    // (Over half a second: the tab was hidden or the computer busy elsewhere, not the 3D view.)
    if (this.qPref !== "auto" || !this.playing || this.exporting || this.videoOn() || !dt || dt > 0.5) { this.qSamples.length = 0; return; }
    // Judge every 90 frames or 1.5 s, whichever comes first (a slow GPU can't wait 90 frames).
    this.qSamples.push(dt);
    const sum = this.qSamples.reduce((x, y) => x + y, 0);
    if (this.qSamples.length < 90 && !(sum > 1.5 && this.qSamples.length >= 4)) return;
    const m = this.qSamples.sort((a, b) => a - b)[this.qSamples.length >> 1];
    let lost = 0;
    for (const x of this.qSamples) if (x > 1.8 * m && x > 0.028) lost += x - m;
    const hitch = lost / sum, recent = (this.qHitch = [...(this.qHitch || []), hitch].slice(-3));
    this.qSamples.length = 0;
    this.refresh = Math.min(this.refresh || 1, m);
    const qi = this.scene.qi, last = this.qLast;
    if (last?.hitch) {
      // After a step down for stutter: watch three windows (the first also has the switch itself in
      // it). Still about as bad: the 3D isn't the cause, so go back and stop judging by stutter.
      if (++last.n < 3) return;
      this.qLast = null;
      this.qHitch = [];
      if (Math.min(recent[1], recent[2]) > 0.7 * last.hitch) { this.qCeil = last.from; this.qNoHitch = true; this.setQ(last.from); }
      return;
    }
    this.qLast = null;
    // A step down that didn't speed things up: the limit is elsewhere (CPU, display). Undo it and stop.
    if (last && m > 0.88 * last.m) { this.qCeil = last.from; this.qLocked = true; this.setQ(last.from); return; }
    if (this.qLocked) return;
    const bad = recent.filter((h) => h > 0.07);
    if (bad.length >= 2 && m <= 1 / 40 && qi > 0 && !this.qNoHitch) {
      this.qLast = { from: qi, hitch: bad.reduce((x, y) => x + y, 0) / bad.length, n: 0 };
      this.qHitch = [];
      this.qCeil = qi - 1;
      this.setQ(qi - 1);
      return;
    }
    if (m > 1 / 40 && qi > 0) { // below 40 fps
      const to = Math.max(0, qi - (m > 1 / 12 ? 2 : 1)); // very slow: two steps at once
      this.qLast = { from: qi, m };
      this.qCeil = to;
      this.setQ(to);
    } else if (m < 1.15 * this.refresh && m < 1 / 50 && hitch < 0.03 && qi < this.qCeil) {
      if (this.roomAbove(qi)) this.setQ(qi + 1); else this.qCeil = qi;
    } // keeping pace with the display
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
    // Long flights get a 20x button.
    const long = F.tMax - F.tMin > 240;
    document.getElementById("fast").hidden = !long;
    if (!long && this.tl.speed === 20) { this.el.speed.value = "1"; this.tl.speed = 1; }
    // Burnout is the program (the wordmark in the header); the flight's own name sits beside it.
    this.flightName = F.title;
    document.title = F.title ? F.title + " | Burnout" : "Burnout";
    this.el.fnotes.replaceChildren(...[F.subtitle, ...(F.notes || []), F.rocket_note].filter(Boolean).map((n) => Object.assign(document.createElement("li"), { textContent: n })));
    document.getElementById("thisflight").hidden = this.curId !== "upload";
    this.el.flight.textContent = this.flightName;
    this.buildEvents();
    this.buildChartList();
    this.layout();
    this.updateExportInfo();
  }

  // Size the stage. layout(): fill the window above the controls (responsive design size).
  // layout(cssW): the fixed 1280 x 720 export layout at cssW CSS px wide.
  // ?flight=high&t=1.2&win=boost|full|20|4|1|a,b&cam=chase|ground&chase=1&light=midday|golden&speed=2&auto=1
  applyUrl() {
    const p = new URLSearchParams(location.search), el = this.el;
    if (p.has("speed")) { this.tl.speed = Math.max(1, +p.get("speed") || 1); el.speed.value = String(this.tl.speed); }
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
    Object.assign(this.el.vcv.style, { left: V.x * s + "px", top: V.y * s + "px", width: V.w * s + "px", height: V.h * s + "px" });
    this.el.vcv.width = Math.round(V.w * s * pr);
    this.el.vcv.height = Math.round(V.h * s * pr);
    this.hud.resize(cssW, h, pr, s);
    st.style.setProperty("--s", s); // header controls scale with the stage
    Object.assign(this.el.hbar.style, { left: V.x * s + "px", top: V.y * s + "px", width: Math.max(120, V.w - 175) * s + "px" });
    this.charts.build(s, pr);
    this.buildMarks();
    this.render();
  }

  // Whether the user's video is on screen: its camera is picked and it has footage of this moment. Where it
  // has none, the 3D view shows, cut as in Highlights.
  videoOn() { return !this.exporting && !this.force3d && this.el.cam.value === "video" && this.video.covers(this.tl.t); }

  // no3d: lay everything out for this moment, but leave drawing the 3D view to the caller.
  render(no3d = false) {
    const F = this.F;
    if (!F) return;
    const t = Math.max(F.tMin, Math.min(F.tMax, this.tl.t));
    const r = FV.sample(F, t);
    // Highlights: the camera this moment of the flight cuts to.
    if (this.tl.reel && !this.exporting) { const c = FV.liveCamAt(F, t); if (c !== this.scene.mode) this.scene.setMode(c, true); }
    if (this.scene.mode === "chase") r.chase = FV.chaseAt(F, t, +this.el.chase.value);
    const vid = this.videoOn();
    this.el.vcv.hidden = !vid;
    this.scene.update(r, t, no3d || vid);
    if (vid) this.video.paint();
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
        if (this.videoOn()) this.video.sync(t0);
        if (this.tl.t >= this.F.tMax) { this.tl.t = this.F.tMax; this.pause(); }
      }
      const vid = this.videoOn();
      if (!vid || !this.playing) this.video.sync(t0);
      this.renderOrRefine();
      this.sound.hush(vid);
      this.sound.update(this.F, this.tl.t, t0, this.playing && !vid, this.scene.soundPath());
    } else if (this.F) this.sound.update(this.F, this.tl.t, this.tl.t, false); // exporting: flight sounds off
    requestAnimationFrame((t) => this.loop(t));
  }

  // While playing, or when anything changed: a normal frame. When the view is still: keep adding
  // jittered sub-renders and show their average (anti-aliasing like a paused cinematic frame), then
  // stop drawing until something changes.
  renderOrRefine() {
    if (this.videoOn()) {
      const v = this.video.v, k = ["video", this.tl.t, v.currentTime, v.seeking, this.video.pics, this.video.framed, this.scene.version].join();
      if (this.refine?.n) this.refine.end();
      if (this.playing || k !== this.refineKey) this.render();
      this.refineKey = k;
      this.still = 0;
      return;
    }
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
  pause() { this.playing = false; this.video.v?.pause(); this.el.play.classList.remove("on"); }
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
    if (/^stage/.test(ev)) return e[ev] != null ? e[ev] - 1 : null;
    if (/^burn\d/.test(ev)) return this.F.burns[ev.slice(4) - 2][1] - 0.6;
    return { launch: -0.5, burnout: e.burnout != null ? e.burnout - 0.4 : null, apogee: e.apogee - 1.5,
      eject: e.eject != null ? e.eject - 0.6 : null,
      shock: e.shock != null ? e.shock - (e.eject != null ? 0.4 : 0.6) : null, main: e.main != null ? e.main - 1 : null, landing: e.landing != null ? e.landing - 2 : null }[ev];
  }

  // The Export panel's notes: what each choice means, and how long the video will be.
  updateExportInfo() {
    if (!this.F) return;
    const el = this.el, dash = el.xview.value === "dash", reel = el.xcam.value === "highlights", quick = reel && el.xquick.checked, vid = el.xcam.value === "video";
    el.xviewhint.textContent = dash ? `Charts, readouts and ${vid ? "your video" : "the 3D view"}.` : `Only ${vid ? "your video" : "the 3D view"}, filling the frame.`;
    el.xview.el.querySelector('[data-v="3d"]').textContent = vid ? "Video only" : "3D view only";
    el.xcamhint.textContent = { highlights: "Cuts between the other three at the key moments.", chase: "Follows beside the rocket, from the angle you have set.", ground: "From a tripod near the pad, like real launch footage.", onboard: "From the rocket, looking down at the fins.", video: "Your own launch video, with the 3D view where it has no footage." }[el.xcam.value];
    el.xquickrow.hidden = !reel;
    el.xreadrow.hidden = dash;
    const fps = +el.xfps.value, n = this.exporter.plan(el.xrange.value, fps, this.exportView(), quick).times.length, sec = n / fps;
    const [a, b] = this.exporter.range(el.xrange.value), auto = this.tl.auto ? ", with the quiet parts sped up" : "";
    const len = (x) => (x < 99.95 ? x.toFixed(1) + " s" : Math.floor(Math.round(x) / 60) + " min " + (Math.round(x) % 60) + " s");
    el.xinfo.textContent = `${FV.fmtT(a)} to ${FV.fmtT(b)}, ${len(b - a)} of flight. The video will be ${len(sec)} long${quick ? ", with the quiet parts sped up" : `, at ${this.tl.speed}x${auto}`}.`;
  }
  exportView() { return FV.exportView(this.el.xview.value, this.el.xcam.value); }

  // How an export is drawn. Videos: the wider scenery in steady light, 4 passes averaged per frame (clean
  // edges, finer clouds). Pictures: 64 passes, with soft shadows and shaded sky light built up from them.
  // Faster export: the live scenery in one pass, without the 65 MB download.
  exportOpts(kind) {
    const el = this.el, res = el.xres.value;
    if (el.xfast.checked) return { res, fast: true };
    return kind === "png" ? { res, spp: 64 } : { res, spp: 4, steady: true };
  }

  async runExport(kind) {
    const ex = this.exporter, el = this.el;
    this.pause();
    ex.cancel = false;
    el.modal.hidden = false;
    el.mtext.textContent = kind === "png" ? "Saving picture" : "Saving video";
    el.mstep.textContent = el.mleft.textContent = "";
    el.mbar.style.width = "0%";
    // Time left, from the pace so far: smoothed, refreshed once a second, and rounded, so it counts down
    // steadily. It sits at the right end of its own line, apart from the frame count.
    let t0 = null, f0 = 0, est = null, shown = 0;
    const progress = (f, txt) => {
      const now = performance.now();
      el.mbar.style.width = (f * 100).toFixed(1) + "%";
      el.mstep.textContent = txt;
      if (f <= 0) return;
      if (t0 == null) { t0 = now; f0 = f; return; }
      if (now - t0 < 2500 || now - shown < 1000 || f <= f0) return;
      const left = ((now - t0) / 1000) * ((1 - f) / (f - f0));
      est = est == null ? left : 0.75 * Math.max(0, est - (now - shown) / 1000) + 0.25 * left;
      shown = now;
      el.mleft.textContent = est > 5400 ? `about ${(est / 3600).toFixed(1)} h left` : est > 90 ? `about ${Math.round(est / 60)} min left` : est > 10 ? `about ${Math.ceil(est / 5) * 5} s left` : "nearly done";
    };
    try {
      const o = this.exportOpts(kind), v = this.exportView();
      if (kind === "png") await ex.png(o, progress, v);
      else await ex.mp4(el.xrange.value, +el.xfps.value, progress, o, v, v.reel && !v.video && el.xquick.checked);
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
    const at = { launch: 0, burnout: F.ev.burnout, apogee: F.ev.apogee, eject: F.ev.eject, shock: F.ev.shock, main: F.ev.main, landing: F.ev.landing };
    let lastEnd = -Infinity;
    const w = box.clientWidth || 600;
    const marks = EVENT_MARKS.slice(0, 2), add = (ev, label, c, t) => { if (t != null) { at[ev] = t; marks.push({ ev, label, c }); } };
    for (const k of this.stageKeys()) add(k, this.stageName(k), "#e8c14a", F.ev[k]);
    F.burns.forEach((b, i) => add("burn" + (i + 2), `Burnout ${i + 2}`, "#4ea1ff", b[1]));
    marks.sort((a, b) => at[a.ev] - at[b.ev]);
    for (const m0 of [...marks, ...EVENT_MARKS.slice(2)]) {
      // With the charge seen on its own, the shock is the chute opening.
      // With a main parachute, the first one is the drogue.
      const two = F.ev.main != null;
      const m = m0.open && F.ev.eject != null ? { ...m0, label: two ? "Drogue open" : m0.open, c: "#ffb347" } : m0.open && two ? { ...m0, label: "Drogue" } : m0;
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
      this.tl.reel = ["highlights", "video"].includes(el.cam.value); // (Video: the 3D shots where it has no footage)
      if (!this.tl.reel) this.scene.setMode(el.cam.value, true);
      el.chase.disabled = !["chase", "highlights", "video"].includes(el.cam.value);
      if (this.F) { this.tl.reset(this.F); this.updateExportInfo(); this.render(); }
    };
    el.light.onchange = () => this.scene.applyPreset(el.light.value);
    el.rocket.onchange = () => { this.rocketPick = el.rocket.value; this.scene.model = this.rocketPick; this.scene.setFlight(this.F); this.layout(); };
    document.getElementById("evreset").onclick = () => this.resetOverrides();
    el.xrange.onchange = el.xfps.onchange = () => this.updateExportInfo();
    const xq = () => {
      el.xqhint.textContent = el.xfast.checked
        ? "Uses the same scenery as the live view, with no extra download."
        : "Draws extra scenery. The first export downloads about 65 MB for it.";
    };
    el.xfast.onchange = xq;
    xq();
    document.getElementById("xff").hidden = !/firefox/i.test(navigator.userAgent);
    el.xview.onchange = el.xcam.onchange = el.xquick.onchange = () => this.updateExportInfo();
    document.getElementById("chartreset").onclick = () => { this.charts.resetPrefs(); this.buildChartList(); this.layout(); };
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
    // Export opens on the camera in use.
    document.getElementById("pexp").addEventListener("beforetoggle", (e) => { if (e.newState === "open") { el.xcam.value = el.cam.value; this.updateExportInfo(); } });
    for (const b of document.querySelectorAll("[data-ev]")) b.onclick = () => this.seek(this.jumpTime(b.dataset.ev));
    document.getElementById("xpng").onclick = () => this.runExport("png");
    document.getElementById("xmp4").onclick = () => this.runExport("mp4");
    el.mcancel.onclick = () => (this.exporter.cancel = true);
    el.quality.onchange = () => {
      this.qPref = el.quality.value;
      localStorage.setItem("fv.quality", this.qPref);
      this.qCeil = FV.QUALITY.length - 1;
      this.qLocked = false;
      if (this.qPref === "auto") this.bench();
      else this.setQ(FV.QUALITY_PRESETS[this.qPref]);
    };
    // Export runs from its panel: close the panel first so it isn't in the way.
    for (const id of ["xpng", "xmp4"]) document.getElementById(id).addEventListener("click", () => document.getElementById("pexp").hidePopover(), true);
    window.addEventListener("resize", () => {
      if (this.exporting) return;
      this.layout();
      clearTimeout(this.rebench);
      if (this.qPref === "auto" && this.shown) this.rebench = setTimeout(() => { this.qCeil = FV.QUALITY.length - 1; this.qLocked = false; this.bench(); }, 600);
    });
    window.addEventListener("keydown", (e) => {
      if (!el.loading.hidden) return;
      if (e.target.tagName === "SELECT" || e.target.tagName === "INPUT" && e.target.type !== "range" || this.exporting || document.querySelector("dialog[open]")) return;
      if (e.code === "Space") { e.preventDefault(); this.playing ? this.pause() : this.play(); }
      else if (e.code === "ArrowRight" || e.code === "ArrowLeft") {
        e.preventDefault();
        const d = (e.shiftKey ? 1 : this.F.imuHz > 200 ? 1 / 960 : 0.05) * (e.code === "ArrowRight" ? 1 : -1);
        this.pause();
        this.seek(this.tl.t + d);
      } else if (e.key === "Home") this.seek(0);
      else if (e.key === "w" || e.key === "W") this.setChartWindow("full");
      else if (e.key === "f" || e.key === "F") this.toggleFullscreen();
      else if (e.key === "m" || e.key === "M") el.bsound.click();
      else if (e.key === "t" || e.key === "T") this.setThemePref(FV.T.name === "dark" ? "light" : "dark");
      else if (e.key === "c" || e.key === "C") { el.cam.value = { highlights: "chase", chase: "ground", ground: "onboard", onboard: this.video.lift != null ? "video" : "highlights", video: "highlights" }[el.cam.value]; el.cam.onchange(); }
      else if (e.key === "?") document.getElementById("phelp").togglePopover();
    });
  }
}

window.addEventListener("DOMContentLoaded", () => (window.app = new App()));
