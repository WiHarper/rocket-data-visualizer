// Wiring: flight loading, layout, playback loop, controls, keyboard and export buttons.
"use strict";

class App {
  constructor() {
    const $ = (id) => document.getElementById(id);
    this.el = {
      stage: $("stage"), c3d: $("c3d"), hud: $("hud"), play: $("play"), scrub: $("scrub"), clock: $("clock"),
      flight: $("flight"), speed: $("speed"), auto: $("auto"), win: $("win"), cam: $("cam"), chase: $("chase"), light: $("light"), controls: $("controls"),
      xrange: $("xrange"), xfps: $("xfps"), xinfo: $("xinfo"), valid: $("valid"),
      xcine: $("xcine"), xvdash: $("xvdash"), xvchase: $("xvchase"), xvground: $("xvground"), xread: $("xread"), xres: $("xres"), xspp: $("xspp"), xblur: $("xblur"), xdof: $("xdof"),
      modal: $("modal"), mtext: $("mtext"), mbar: $("mbar"), mcancel: $("mcancel"),
    };
    this.tl = new FV.Timeline();
    this.tl.auto = this.el.auto.checked;
    this.tl.speed = +this.el.speed.value;
    this.scene = new FV.Scene(this.el.c3d);
    this.charts = new FV.Charts(this.el.stage, this);
    this.hud = new FV.Hud(this.el.hud);
    this.exporter = new FV.Exporter(this);
    this.playing = false;
    this.exporting = false;
    this.cache = {};

    const list = window.FLIGHT_LIST || [];
    if (!list.length) {
      document.body.insertAdjacentHTML("afterbegin", '<p class="err">No flights found. Run <code>build_all.bat</code> (see README).</p>');
      return;
    }
    for (const id of list) this.el.flight.add(new Option(id, id));
    const want = new URLSearchParams(location.search).get("flight");
    if (want && list.includes(want)) this.el.flight.value = want;
    this.bind();
    // Canvas text (HUD, charts) only uses a web font once it is loaded, so wait for both faces.
    const faces = ["600 12px 'Geist Mono'", "400 12px Roboto"].map((f) => document.fonts.load(f));
    Promise.all(faces).catch(() => {}).then(() => this.loadFlight(this.el.flight.value));
    requestAnimationFrame((ts) => this.loop(ts));
  }

  loadFlight(id) {
    const go = () => {
      this.cache[id] = this.cache[id] || FV.prepare(window.FLIGHTS[id]);
      this.setFlight(this.cache[id]);
      if (!this.urlDone) { this.urlDone = true; this.applyUrl(); }
    };
    if (window.FLIGHTS && window.FLIGHTS[id]) return go();
    const s = document.createElement("script");
    s.src = "flights/" + id + ".js";
    s.onload = go;
    s.onerror = () => alert("Could not load flights/" + id + ".js");
    document.head.appendChild(s);
  }

  setFlight(F) {
    this.F = F;
    this.pause();
    this.tl.t = -1.0;
    this.tl.reset(F);
    this.charts.win = "full";
    this.el.win.value = "full";
    this.scene.setFlight(F);
    this.charts.setFlight(F);
    this.el.scrub.min = F.tMin;
    this.el.scrub.max = F.tMax;
    const v = F.validation || [];
    const ok = v.filter((r) => r.ok).length;
    this.el.valid.textContent = v.length ? `Validation: ${ok}/${v.length} checks pass` : "";
    this.el.valid.className = ok === v.length ? "ok" : "bad";
    this.el.valid.title = v.map((r) => `${r.ok ? "PASS" : "FAIL"}  ${r.check} = ${r.value == null ? "-" : r.value.toFixed(3)}  in [${r.lo}, ${r.hi}]`).join("\n");
    document.title = F.title + " | TinyFC flight viewer";
    for (const b of document.querySelectorAll("[data-ev]")) b.disabled = this.jumpTime(b.dataset.ev) == null;
    this.layout();
    this.updateExportInfo();
  }

  // Size the stage (CSS px). Default: fit the window above the controls.
  // ?flight=synthetic&t=1.2&win=boost|full|20|4|1|a,b&cam=follow|chase|wide|free&chase=1&light=midday|golden&speed=0.1&auto=0
  applyUrl() {
    const p = new URLSearchParams(location.search), el = this.el;
    if (p.has("speed")) { el.speed.value = p.get("speed"); this.tl.speed = +p.get("speed"); }
    if (p.has("auto")) { el.auto.checked = p.get("auto") !== "0"; this.tl.auto = el.auto.checked; }
    if (p.has("chase")) el.chase.value = p.get("chase");
    if (p.has("light")) { el.light.value = p.get("light"); el.light.onchange(); }
    if (p.has("cam")) { el.cam.value = p.get("cam"); el.cam.onchange(); }
    const w = p.get("win");
    if (w) {
      if (w.includes(",")) this.setChartWindow(w.split(",").map(Number));
      else { el.win.value = w; el.win.onchange(); }
    }
    if (p.has("t")) this.seek(+p.get("t"));
    this.updateExportInfo();
  }

  layout(cssW) {
    if (!this.F) return;
    if (!cssW) {
      const availW = window.innerWidth - 24;
      const availH = window.innerHeight - this.el.controls.offsetHeight - 24;
      cssW = Math.max(640, Math.floor(Math.min(availW, (availH * 16) / 9)));
    }
    this.cssW = cssW;
    const s = cssW / FV.L.W, h = FV.L.H * s;
    const st = this.el.stage;
    st.style.width = cssW + "px";
    st.style.height = h + "px";
    const V = FV.L.view;
    this.el.c3d.style.left = V.x * s + "px";
    this.el.c3d.style.top = V.y * s + "px";
    this.scene.resize(V.w * s, V.h * s, devicePixelRatio);
    this.hud.resize(cssW, h, devicePixelRatio, s);
    this.charts.build(s);
    this.render();
  }

  render() {
    const F = this.F;
    if (!F) return;
    const t = Math.max(F.tMin, Math.min(F.tMax, this.tl.t));
    const r = FV.sample(F, t);
    if (this.scene.mode === "chase") r.chase = FV.chaseAt(F, t, +this.el.chase.value);
    this.scene.update(r, t);
    this.charts.applyWindow(t);
    this.hud.draw(F, r, this);
    if (!this.exporting) {
      this.el.scrub.value = t;
      this.el.clock.textContent = FV.fmtT(t);
    }
  }

  loop(ts) {
    const dt = this.last ? Math.min(0.1, (ts - this.last) / 1000) : 0;
    this.last = ts;
    if (this.F && !this.exporting) {
      if (this.playing) {
        this.tl.advance(this.F, dt);
        if (this.tl.t >= this.F.tMax) { this.tl.t = this.F.tMax; this.pause(); }
      }
      this.renderOrRefine();
    }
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
    const R = (this.refine = this.refine || new FV.Cinematic(sc)), N = 48;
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
    this.el.play.textContent = "❚❚";
  }
  pause() { this.playing = false; this.el.play.textContent = "▶"; }
  seek(t) {
    this.tl.t = Math.max(this.F.tMin, Math.min(this.F.tMax, t));
    this.tl.reset(this.F);
  }
  setChartWindow(w) {
    this.charts.win = w;
    this.el.win.value = Array.isArray(w) ? "custom" : String(w);
    this.charts.applyWindow(this.tl.t, true);
    this.updateExportInfo();
  }

  jumpTime(ev) {
    const e = this.F.ev;
    return { launch: -0.5, burnout: e.burnout != null ? e.burnout - 0.4 : null, apogee: e.apogee - 1.5,
      shock: e.shock != null ? e.shock - 0.6 : null, landing: e.landing != null ? e.landing - 2 : null }[ev];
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
    return el.xcine.checked ? { res: el.xres.value, spp: +el.xspp.value, blur: el.xblur.checked, dof: el.xdof.checked } : null;
  }

  async runExport(kind) {
    const ex = this.exporter, el = this.el;
    this.pause();
    ex.cancel = false;
    el.modal.hidden = false;
    el.mtext.textContent = "Rendering…";
    el.mbar.style.width = "0%";
    const progress = (f, txt) => { el.mbar.style.width = (f * 100).toFixed(1) + "%"; el.mtext.textContent = `Rendering ${kind.toUpperCase()}: ${txt}`; };
    try {
      const o = this.cineOpts();
      // One file per ticked view, one after another.
      const views = ["dash", "chase", "ground"].filter((v) => el["xv" + v].checked).map((v) => FV.EXPORT_VIEWS[v]);
      if (!views.length) throw new Error("Tick at least one view (Dashboard, 3D chase or 3D ground).");
      for (let i = 0; i < views.length && !ex.cancel; i++) {
        const v = views[i], pre = views.length > 1 ? `view ${i + 1} of ${views.length} (${v.label}), ` : "";
        const prog = (f, txt) => progress((i + f) / views.length, pre + txt);
        if (kind === "png") await ex.png(o, prog, v);
        else if (kind === "mp4") await ex.mp4(el.xrange.value, +el.xfps.value, prog, o, v);
        else await ex.gif(el.xrange.value, Math.min(20, +el.xfps.value), prog, o, v);
      }
    } catch (e) {
      alert("Export failed: " + e.message);
      console.error(e);
    } finally {
      el.modal.hidden = true;
    }
  }

  bind() {
    const el = this.el;
    el.play.onclick = () => (this.playing ? this.pause() : this.play());
    el.scrub.oninput = () => this.seek(+el.scrub.value);
    el.flight.onchange = () => this.loadFlight(el.flight.value);
    el.speed.onchange = () => { this.tl.speed = +el.speed.value; this.updateExportInfo(); };
    el.auto.onchange = () => { this.tl.auto = el.auto.checked; this.updateExportInfo(); };
    el.win.onchange = () => {
      const v = el.win.value;
      if (v === "boost") {
        this.setChartWindow([-0.25, (this.F.ev.burnout ?? 1.6) + 0.35]);
        this.seek(-0.25);
      } else if (v !== "custom") this.setChartWindow(v === "full" ? "full" : +v);
    };
    el.cam.onchange = () => { this.scene.setMode(el.cam.value, true); el.chase.disabled = el.cam.value !== "chase"; };
    el.light.onchange = () => this.scene.applyPreset(el.light.value);
    el.xrange.onchange = el.xfps.onchange = () => this.updateExportInfo();
    el.xcine.onchange = () => { for (const k of ["xres", "xspp", "xblur", "xdof"]) el[k].disabled = !el.xcine.checked; };
    for (const b of document.querySelectorAll("[data-ev]")) b.onclick = () => this.seek(this.jumpTime(b.dataset.ev));
    document.getElementById("xpng").onclick = () => this.runExport("png");
    document.getElementById("xmp4").onclick = () => this.runExport("mp4");
    document.getElementById("xgif").onclick = () => this.runExport("gif");
    el.mcancel.onclick = () => (this.exporter.cancel = true);
    window.addEventListener("resize", () => !this.exporting && this.layout());
    window.addEventListener("keydown", (e) => {
      if (e.target.tagName === "SELECT" || this.exporting) return;
      if (e.code === "Space") { e.preventDefault(); this.playing ? this.pause() : this.play(); }
      else if (e.code === "ArrowRight" || e.code === "ArrowLeft") {
        e.preventDefault();
        const d = (e.shiftKey ? 1 : this.F.imuHz > 200 ? 1 / 960 : 0.05) * (e.code === "ArrowRight" ? 1 : -1);
        this.pause();
        this.seek(this.tl.t + d);
      } else if (e.key === "Home") this.seek(this.F.tMin);
      else if (e.key === "f") this.setChartWindow("full");
    });
  }
}

window.addEventListener("DOMContentLoaded", () => (window.app = new App()));
