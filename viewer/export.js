// Frame-exact export: PNG of the current frame, MP4 (WebCodecs H.264 + mp4-muxer) and GIF (gifenc).
// The stage is re-laid out in the fixed 16:9 layout at 1920 px wide, every frame is rendered at a fixed time step, and the
// canvases (3D, charts, HUD) are composited. Nothing is screen-recorded.
"use strict";

// Export views: the dashboard as laid out on screen, or the 3D view alone, full frame, with a given camera.
FV.EXPORT_VIEWS = {
  dash: { id: "dash", label: "dashboard", full: false, cam: null, tag: "" },
  chase: { id: "chase", label: "3D chase", full: true, cam: "chase", tag: "_3d_chase" },
  ground: { id: "ground", label: "3D ground", full: true, cam: "ground", tag: "_3d_ground" },
};

FV.Exporter = class {
  constructor(app) { this.app = app; this.cancel = false; }

  range(kind) {
    const F = this.app.F, e = F.ev;
    const end = Math.min(F.tMax, (e.landing ?? F.tMax) + 3);
    switch (kind) {
      case "view": {
        const w = this.app.charts.win;
        return Array.isArray(w) ? w : [Math.max(F.tMin, -2), end];
      }
      case "boost": return [-0.5, (e.burnout ?? 1.6) + 1.0];
      case "apogee": return [e.apogee - 2, (e.shock ?? e.apogee + 3) + 2.5];
      case "ascent": return [-1, e.apogee + 1];
      default: return [Math.max(F.tMin, -2), end];
    }
  }

  // Flight times of each video frame, using the current speed and auto slow-mo settings.
  frameTimes(a, b, fps, max = 20000) {
    const tl = new FV.Timeline();
    tl.speed = this.app.tl.speed;
    tl.auto = this.app.tl.auto;
    tl.t = a;
    tl.reset(this.app.F);
    const ts = [];
    while (tl.t <= b && ts.length < max) {
      ts.push(tl.t);
      tl.advance(this.app.F, 1 / fps);
    }
    return ts;
  }

  // Lay out for a W x H device-px output, run fn, restore. cine: render the 3D view at output
  // resolution. A full-frame view sizes the 3D canvas to the whole output and switches its camera.
  async atSize(W, H, fn, cine, view = FV.EXPORT_VIEWS.dash) {
    const app = this.app, sc = app.scene, dpr = devicePixelRatio;
    const oldMode = sc.mode, oldRest = sc.REST, oldQ = sc.qi;
    await sc.env.ready; // photo textures decoded
    app.exporting = true;
    sc.setQuality(FV.QUALITY.length - 1); // exports always at the top quality, whatever the live level
    sc.cinematic = !!cine;
    if (view.cam && view.cam !== oldMode) sc.setMode(view.cam, true);
    app.layout(W / dpr);
    if (view.full) {
      sc.REST = 0.02; // no readout panel to keep clear: centre the rocket
      sc.resize(W / dpr, H / dpr, dpr);
    }
    try { return await fn(); }
    finally {
      app.exporting = false; sc.cinematic = false; sc.REST = oldRest;
      sc.setQuality(oldQ);
      if (sc.mode !== oldMode) sc.setMode(oldMode, true);
      app.layout(); app.render();
    }
  }

  // Render one frame at flight time t (dt = flight time to the next frame), cinematic if o is set.
  async frame(t, dt, o, onSub) {
    const app = this.app;
    app.tl.t = t;
    app.render();
    if (o) {
      this.cine = this.cine || new FV.Cinematic(app.scene);
      await this.cine.render(app, t, dt, o, onSub);
    }
  }

  // Output size: 1920x1080, or 3840x2160 for a cinematic 4K export.
  size(o) { return o && o.res === "4k" ? [3840, 2160] : [1920, 1080]; }

  composite(out, view = FV.EXPORT_VIEWS.dash) {
    const app = this.app, c = out.getContext("2d");
    if (view.full) {
      c.drawImage(app.el.c3d, 0, 0, out.width, out.height);
      if (app.el.xread.checked) this.readout(c, out.width, out.height);
      return;
    }
    const st = app.el.stage.getBoundingClientRect();
    const k = out.width / st.width;
    c.fillStyle = "#212529";
    c.fillRect(0, 0, out.width, out.height);
    const put = (cv) => {
      const r = cv.getBoundingClientRect();
      c.drawImage(cv, (r.left - st.left) * k, (r.top - st.top) * k, r.width * k, r.height * k);
    };
    put(app.el.c3d);
    for (const u of app.charts.plots) put(u.ctx.canvas);
    put(app.el.hud);
  }

  // Small corner readout for full-frame views: flight time, altitude, vertical speed.
  readout(c, W, H) {
    const app = this.app, F = app.F, t = Math.max(F.tMin, Math.min(F.tMax, app.tl.t)), r = FV.sample(F, t), s = H / 1080;
    const lines = [FV.fmtT(t), `ALT ${r.agl.toFixed(1)} m`, `VS ${r.vz >= 0 ? "+" : "−"}${Math.abs(r.vz).toFixed(1)} m/s`];
    const x = 36 * s, y = H - 36 * s - 108 * s;
    c.save();
    c.fillStyle = "rgba(24,25,27,0.5)";
    c.beginPath(); c.roundRect(x, y, 250 * s, 108 * s, 10 * s); c.fill();
    c.fillStyle = "#ffffff";
    c.textBaseline = "alphabetic";
    lines.forEach((l, i) => { c.font = `${i ? 600 : 700} ${(i ? 22 : 26) * s}px 'Geist Mono', ui-monospace, 'Cascadia Mono', monospace`; c.fillText(l, x + 16 * s, y + (34 + i * 31) * s); });
    c.restore();
  }

  async png(o, progress, view = FV.EXPORT_VIEWS.dash) {
    const t = this.app.tl.t, [W, H] = this.size(o);
    const ft = this.frameTimes(t, Math.min(this.app.F.tMax, t + 1), 30, 2);
    const dt = ft.length > 1 ? ft[1] - ft[0] : 1 / 30;
    await this.atSize(W, H, async () => {
      await this.frame(t, dt, o, async (k, n) => { progress(k / n, `sample ${k} / ${n}`); await yieldUI(); return this.cancel; });
      const out = canvas(W, H);
      this.composite(out, view);
      if (!this.cancel) download(await new Promise((r) => out.toBlob(r, "image/png")), this.name("frame_" + tag(t) + view.tag + (o ? "_cinematic" : ""), "png"));
    }, o, view);
    this.app.seek(t);
  }

  async mp4(kind, fps, progress, o, view = FV.EXPORT_VIEWS.dash) {
    if (typeof VideoEncoder === "undefined") throw new Error("This browser has no WebCodecs VideoEncoder. Use Chrome or Edge.");
    const [W, H] = this.size(o), k4 = W > 1920;
    // Hardware encoding is ~4x faster than Chrome's software default at 1080p; fall back if unavailable.
    // Rate control: constant quality (a fixed quantizer per frame) first. A bitrate target is only a
    // ceiling to some hardware encoders: an RTX 5070 asked for 16 Mbit/s in "variable" mode delivered
    // 3.3 Mbit/s, which looked like a badly compressed web video. Then constant bitrate, then variable.
    let cfg = null;
    const rate = k4 ? 60e6 : o ? 24e6 : 16e6, QP = k4 ? 20 : 18;
    const codecs = k4 ? [fps > 30 ? "avc1.640034" : "avc1.640033", "avc1.640034"] : [fps > 30 ? "avc1.64002A" : "avc1.640028", "avc1.42E02A"];
    for (const codec of codecs) {
      for (const hw of ["prefer-hardware", "no-preference"]) {
        for (const mode of ["quantizer", "constant", "variable"]) {
          const c = { codec, width: W, height: H, framerate: fps, hardwareAcceleration: hw, bitrateMode: mode };
          if (mode !== "quantizer") c.bitrate = rate;
          if (!cfg && (await VideoEncoder.isConfigSupported(c)).supported) cfg = c;
        }
      }
    }
    if (!cfg) throw new Error(`No H.264 encoder available for ${W}x${H} in this browser.`);
    const qOpt = cfg.bitrateMode === "quantizer" ? { avc: { quantizer: QP } } : {};
    const [a, b] = this.range(kind);
    const times = this.frameTimes(a, b, fps);
    const muxer = new Mp4Muxer.Muxer({ target: new Mp4Muxer.ArrayBufferTarget(), video: { codec: "avc", width: W, height: H, frameRate: fps }, fastStart: "in-memory" });
    let err = null;
    const enc = new VideoEncoder({ output: (ch, meta) => muxer.addVideoChunk(ch, meta), error: (e) => (err = e) });
    enc.configure(cfg);
    const t0 = this.app.tl.t;
    await this.atSize(W, H, async () => {
      const out = canvas(W, H);
      const start = performance.now();
      const eta = (f) => { const s = ((performance.now() - start) / 1000) * (1 / f - 1); return f > 0.002 ? `, about ${s > 90 ? Math.round(s / 60) + " min" : Math.round(s) + " s"} left` : ""; };
      for (let i = 0; i < times.length; i++) {
        if (this.cancel || err) break;
        const dt = (times[i + 1] ?? times[i] + (times[i] - (times[i - 1] ?? times[i] - 1 / fps))) - times[i];
        this.app.tl.cur = i ? (times[i] - times[i - 1]) * fps : this.app.tl.cur;
        await this.frame(times[i], dt, o, async (k, n) => {
          const f = (i + k / n) / times.length;
          progress(f, `frame ${i + 1} / ${times.length}, sample ${k} / ${n}${eta(f)}`);
          await yieldUI();
          return this.cancel;
        });
        if (this.cancel) break;
        this.composite(out, view);
        const vf = new VideoFrame(out, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
        enc.encode(vf, { keyFrame: i % (fps * 2) === 0, ...qOpt });
        vf.close();
        while (enc.encodeQueueSize > 4) await new Promise((r) => enc.addEventListener("dequeue", r, { once: true }));
        if (o || i % 3 === 0) { progress((i + 1) / times.length, `frame ${i + 1} / ${times.length}${eta((i + 1) / times.length)}`); await yieldUI(); }
      }
      await enc.flush();
    }, o, view);
    this.app.seek(t0);
    if (err) throw err;
    if (this.cancel) return;
    muxer.finalize();
    download(new Blob([muxer.target.buffer], { type: "video/mp4" }), this.name(kind + "_" + fps + "fps" + view.tag + (o ? "_cinematic_" + (k4 ? "4k" : "1080p") : ""), "mp4"));
  }

  async gif(kind, fps, progress, o, view = FV.EXPORT_VIEWS.dash, width = 800) {
    const H = Math.round((width * 9) / 16);
    const [a, b] = this.range(kind);
    const times = this.frameTimes(a, b, fps, 900);
    const gif = gifenc.GIFEncoder();
    const t0 = this.app.tl.t;
    await this.atSize(1920, 1080, async () => {
      const big = canvas(1920, 1080), small = canvas(width, H);
      const sc = small.getContext("2d", { willReadFrequently: true });
      sc.imageSmoothingQuality = "high";
      for (let i = 0; i < times.length; i++) {
        if (this.cancel) break;
        this.app.tl.cur = i ? (times[i] - times[i - 1]) * fps : this.app.tl.cur;
        const dt = (times[i + 1] ?? times[i] + 1 / fps) - times[i];
        await this.frame(times[i], dt, o && { ...o, res: "1080p" }, async () => { await yieldUI(); return this.cancel; });
        this.composite(big, view);
        sc.drawImage(big, 0, 0, width, H);
        const data = sc.getImageData(0, 0, width, H).data;
        const palette = gifenc.quantize(data, 256);
        gif.writeFrame(gifenc.applyPalette(data, palette), width, H, { palette, delay: Math.round(1000 / fps) });
        if (o || i % 2 === 0) { progress(i / times.length, `frame ${i + 1} / ${times.length}`); await yieldUI(); }
      }
    }, o, view);
    this.app.seek(t0);
    if (this.cancel) return;
    gif.finish();
    download(new Blob([gif.bytes()], { type: "image/gif" }), this.name(kind + "_" + fps + "fps" + view.tag, "gif"));
  }

  name(what, ext) { return `tinyfc_${this.app.F.id}_${what}.${ext}`; }
};

function canvas(w, h) { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; }
// Yield to the event loop without setTimeout, which background tabs throttle to 1 s.
const _mc = new MessageChannel();
const _waiters = [];
_mc.port1.onmessage = () => _waiters.shift()?.();
function yieldUI() { return new Promise((r) => { _waiters.push(r); _mc.port2.postMessage(0); }); }
function tag(t) { return (t < 0 ? "Tm" : "Tp") + Math.abs(t).toFixed(3).replace(".", "s"); }
function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}
