// Frame-exact export: PNG of the current frame, or MP4 (WebCodecs H.264 + mp4-muxer).
// The stage is re-laid out in the fixed 16:9 layout at 1920 px wide, every frame is rendered at a fixed time step, and the
// canvases (3D, charts, HUD) are composited. Nothing is screen-recorded.
"use strict";

// What an export films: layout "dash" (the dashboard as laid out on screen) or "3d" (the 3D view alone,
// full frame), with one of the live cameras; "highlights" cuts between the others (reel), and "video" is the
// user's own footage, with those cuts where it has none.
FV.exportView = function (layout, cam) {
  const full = layout === "3d", video = cam === "video", reel = cam === "highlights" || video;
  return { full, reel, video, cam: reel ? "chase" : cam, tag: `${full ? "_3d" : ""}_${cam === "ground" ? "tripod" : cam}` };
};
FV.DASH = { full: false, reel: false, cam: null, tag: "" };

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

  // Each frame's flight time and, with cuts, its camera. quick: the long stretches sped up
  // (FV.reelSegs); otherwise the current speed and the Speed up quiet parts setting.
  plan(kind, fps, view, quick) {
    const F = this.app.F, [from, to] = this.range(kind);
    if (!quick) {
      const times = this.frameTimes(from, to, fps);
      return { times, cams: view.reel ? times.map((t) => FV.liveCamAt(F, t)) : null };
    }
    const times = [], cams = [];
    for (const [a0, b0, cam, speed] of FV.reelSegs(F)) {
      const a = Math.max(a0, F.tMin, from), b = Math.min(b0, F.tMax, to);
      for (let t = a; t < b; t += speed / fps) { times.push(t); cams.push(cam); }
    }
    return { times, cams };
  }

  // Flight times of each video frame, using the current speed and the Speed up quiet parts setting.
  frameTimes(a, b, fps, max = 120000) {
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

  // Lay out for a W x H device-px output, run fn, restore. o: see app.exportOpts. A full-frame view sizes the 3D canvas to the whole output and switches its camera.
  async atSize(W, H, fn, o, view = FV.DASH) {
    const cine = !o.fast;
    this.view = view;
    const app = this.app, sc = app.scene, dpr = devicePixelRatio;
    const oldMode = sc.mode, oldRest = sc.REST, oldQ = sc.qi;
    await sc.env.ready; // photo textures decoded
    await sc.env.lightClouds();
    // The 4K photos and wider scenery, loaded and built on the first export that uses them.
    if (cine) await sc.env.loadCinematic((s) => this.progress?.(0, s));
    app.exporting = true;
    sc.setQuality(FV.QUALITY.length - 1); // exports always at the top quality, whatever the live level
    sc.cinematic = cine;
    sc.oneToOne = o.fast && W > 1920; // 4K: the live view's supersampling would draw it at 8K
    if (cine) sc.setCinematicScene(true, o.steady);
    if (view.cam && view.cam !== oldMode) sc.setMode(view.cam, true);
    app.layout(W / dpr);
    if (view.full) {
      sc.REST = 0.02; // no readout panel to keep clear: centre the rocket
      sc.resize(W / dpr, H / dpr, dpr);
    }
    try { return await fn(); }
    finally {
      app.exporting = false; sc.cinematic = sc.oneToOne = false; sc.REST = oldRest;
      sc.setCinematicScene(false);
      sc.setQuality(oldQ);
      if (sc.mode !== oldMode) sc.setMode(oldMode, true);
      app.layout(); app.render();
    }
  }

  // Render one frame at flight time t (dt = flight time to the next frame): o.spp passes averaged, or one
  // pass as on screen (o.fast).
  async frame(t, dt, o, onSub) {
    const app = this.app;
    app.tl.t = t;
    this.onVideo = !!this.view.video && app.video.covers(t);
    app.render(!o.fast || this.onVideo);
    if (this.onVideo) await app.video.frameAt(t);
    else if (!o.fast) {
      this.cine = this.cine || new FV.Cinematic(app.scene);
      await this.cine.render(app, t, dt, o, onSub);
    }
  }

  size(o) { return o.res === "4k" ? [3840, 2160] : [1920, 1080]; }

  composite(out, view = FV.DASH) {
    const app = this.app, c = out.getContext("2d");
    if (view.full) {
      if (this.onVideo) app.video.draw(c, 0, 0, out.width, out.height);
      else c.drawImage(app.el.c3d, 0, 0, out.width, out.height);
      if (app.el.xread.checked) this.readout(c, out.width, out.height);
      return;
    }
    const st = app.el.stage.getBoundingClientRect();
    const k = out.width / st.width;
    c.fillStyle = FV.T.card;
    c.fillRect(0, 0, out.width, out.height);
    const put = (cv) => {
      const r = cv.getBoundingClientRect();
      c.drawImage(cv, (r.left - st.left) * k, (r.top - st.top) * k, r.width * k, r.height * k);
    };
    if (this.onVideo) {
      const r = app.el.c3d.getBoundingClientRect(), h = r.height * k;
      app.video.draw(c, (r.left - st.left) * k, (r.top - st.top) * k, r.width * k, h, FV.LaunchVideo.strip() * h);
    } else put(app.el.c3d);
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

  async png(o, progress, view = FV.DASH) {
    this.progress = progress;
    const t = this.app.tl.t, [W, H] = this.size(o);
    if (view.reel) view = { ...view, cam: FV.liveCamAt(this.app.F, t) };
    const ft = this.frameTimes(t, Math.min(this.app.F.tMax, t + 1), 30, 2);
    const dt = ft.length > 1 ? ft[1] - ft[0] : 1 / 30;
    if (view.video && this.app.video.covers(t)) o = { ...o, fast: true }; // nothing 3D to draw: skip its download
    await this.atSize(W, H, async () => {
      await this.frame(t, dt, o, async (k, n) => { progress(k / n, `Sample ${k} of ${n}`); await yieldUI(); return this.cancel; });
      const out = canvas(W, H);
      this.composite(out, view);
      if (!this.cancel) download(await new Promise((r) => out.toBlob(r, "image/png")), this.name("frame_" + tag(t) + view.tag + "_" + (W > 1920 ? "4k" : "1080p"), "png"));
    }, o, view);
    this.app.seek(t);
  }

  async mp4(kind, fps, progress, o, view = FV.DASH, quick = false) {
    this.progress = progress;
    if (typeof VideoEncoder === "undefined") throw new Error("This browser has no WebCodecs VideoEncoder. Use Chrome or Edge.");
    const [W, H] = this.size(o), k4 = W > 1920;
    // Hardware encoding is ~4x faster than Chrome's software default at 1080p; fall back if unavailable.
    // Rate control: constant quality (a fixed quantizer per frame) first. A bitrate target is only a
    // ceiling to some hardware encoders: an RTX 5070 asked for 16 Mbit/s in "variable" mode delivered
    // 3.3 Mbit/s, which looked like a badly compressed web video. Then constant bitrate, then variable.
    let cfg = null;
    const rate = k4 ? 60e6 : 24e6, QP = k4 ? 20 : 18;
    const codecs = k4 ? [fps > 30 ? "avc1.640034" : "avc1.640033", "avc1.640034"] : [fps > 30 ? "avc1.64002A" : "avc1.640028", "avc1.42E02A"];
    for (const codec of codecs) {
      for (const hw of ["prefer-hardware", "no-preference"]) {
        for (const mode of ["quantizer", "constant", "variable"]) {
          // Annex B: SPS/PPS come in the stream, so the MP4 header is built here (H264.avcC) and does
          // not depend on the encoder's decoderConfig, which Firefox doesn't send.
          const c = { codec, width: W, height: H, framerate: fps, hardwareAcceleration: hw, bitrateMode: mode, avc: { format: "annexb" } };
          if (mode !== "quantizer") c.bitrate = rate;
          if (!cfg && (await VideoEncoder.isConfigSupported(c)).supported) cfg = c;
        }
      }
    }
    if (!cfg) throw new Error(`No H.264 encoder available for ${W}x${H} in this browser.`);
    // B-frames (Firefox's software encoder always uses them, even in low-latency mode) come out in
    // decode order, so presentation timestamps go backwards. Probe how deep the reordering is, then
    // give each chunk an increasing decode time and a composition offset, as MP4 stores B-frames.
    const depth = await reorderDepth(cfg);
    let nOut = 0;
    const cto = (ts) => (depth ? ts - Math.round(((nOut++ - depth) * 1e6) / fps) : undefined);
    const qOpt = cfg.bitrateMode === "quantizer" ? { avc: { quantizer: QP } } : {};
    const { times, cams } = this.plan(kind, fps, view, quick);
    if (view.video && times.every((t) => this.app.video.covers(t))) o = { ...o, fast: true }; // nothing 3D to draw: skip its download
    // Soundtrack: rendered from the same frame times before the video (it takes a second or two).
    if (this.app.el.xsound.checked) progress(0, "Sound");
    const audio = this.app.el.xsound.checked ? await this.soundtrack(times, fps, view, cams) : null;
    const muxer = new Mp4Muxer.Muxer({ target: new Mp4Muxer.ArrayBufferTarget(), video: { codec: "avc", width: W, height: H, frameRate: fps },
      ...(audio ? { audio: { codec: "opus", numberOfChannels: 2, sampleRate: 48000 } } : {}), fastStart: "in-memory", firstTimestampBehavior: "offset" });
    let err = null, haveConfig = false;
    const output = (ch, meta) => {
      try {
        const raw = new Uint8Array(ch.byteLength);
        ch.copyTo(raw);
        const dur = ch.duration ?? Math.round(1e6 / fps);
        if (!H264.isAnnexB(raw)) {
          // The browser ignored the Annex B request: pass through, starting at the first chunk with a config.
          if (!haveConfig && !meta?.decoderConfig?.description) return;
          if (meta?.decoderConfig) meta.decoderConfig.colorSpace = BT709;
          muxer.addVideoChunk(ch, meta, undefined, cto(ch.timestamp));
          haveConfig = true;
          return;
        }
        let { data, sps, pps } = H264.toAvcc(raw);
        let m;
        if (!haveConfig) {
          // SPS/PPS: in the stream (Chrome), else in the encoder's description, either as an avcC
          // record or as Annex B (Firefox can put them there and leave them out of the frames).
          const dc = meta?.decoderConfig, desc = dc?.description && new Uint8Array(dc.description.buffer ?? dc.description);
          let avcC = null;
          if (sps && pps) avcC = H264.avcC(sps, pps);
          else if (desc && H264.isAnnexB(desc)) { const d = H264.toAvcc(desc); if (d.sps && d.pps) { sps = d.sps; avcC = H264.avcC(d.sps, d.pps); } }
          else if (desc && desc[0] === 1) { avcC = desc; sps = desc.subarray(8); }
          if (!avcC) { if (ch.type === "key") throw new Error("The video encoder gave no SPS/PPS (stream setup) for the first keyframe."); return; }
          m = { decoderConfig: {
            codec: H264.codec(sps), codedWidth: W, codedHeight: H, description: avcC,
            colorSpace: BT709,
          } };
          haveConfig = true;
        }
        muxer.addVideoChunkRaw(data, ch.type, ch.timestamp, dur, m, cto(ch.timestamp));
      } catch (e) { err ||= e; }
    };
    const enc = new VideoEncoder({ output, error: (e) => (err ||= e) });
    enc.configure(cfg);
    const t0 = this.app.tl.t;
    await this.atSize(W, H, async () => {
      const out = canvas(W, H);
      for (let i = 0; i < times.length; i++) {
        if (this.cancel || err) break;
        const dt = (times[i + 1] ?? times[i] + (times[i] - (times[i - 1] ?? times[i] - 1 / fps))) - times[i];
        this.app.tl.cur = i ? (times[i] - times[i - 1]) * fps : this.app.tl.cur;
        if (cams && cams[i] !== this.app.scene.mode) this.app.scene.setMode(cams[i], true); // a cut
        await this.frame(times[i], dt, o, async (k, n) => {
          const f = (i + k / n) / times.length;
          progress(f, `Frame ${i + 1} of ${times.length}`);
          await yieldUI();
          return this.cancel;
        });
        if (this.cancel) break;
        this.composite(out, view);
        const vf = new VideoFrame(out, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
        enc.encode(vf, { keyFrame: i % (fps * 2) === 0, ...qOpt });
        vf.close();
        while (enc.encodeQueueSize > 4) await new Promise((r) => enc.addEventListener("dequeue", r, { once: true }));
        if (!o.fast || i % 3 === 0) { progress((i + 1) / times.length, `Frame ${i + 1} of ${times.length}`); await yieldUI(); }
      }
      await enc.flush();
    }, o, view);
    this.app.seek(t0);
    if (err) throw err;
    if (this.cancel) return;
    if (!haveConfig) throw new Error("The video encoder produced no usable frames.");
    if (audio) for (const a of audio) muxer.addAudioChunkRaw(a.data, a.type, a.ts, a.dur, a.meta);
    muxer.finalize();
    download(new Blob([muxer.target.buffer], { type: "video/mp4" }), this.name(kind + "_" + fps + "fps" + view.tag + "_" + (k4 ? "4k" : "1080p"), "mp4"));
  }

  // The video's sound (FV.Sound.render) encoded as Opus, 48 kHz stereo: [{ data, type, ts, dur, meta }],
  // or null if this browser can't encode it (the video is then silent).
  async soundtrack(times, fps, view, cams) {
    const cfg = { codec: "opus", sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 };
    if (typeof AudioEncoder === "undefined" || typeof OfflineAudioContext === "undefined") return null;
    try { if (!(await AudioEncoder.isConfigSupported(cfg)).supported) return null; } catch (e) { return null; }
    const sc = this.app.scene;
    // Per frame with cuts: heard from the tripod in its shots, from the rocket in the others.
    let path = sc.soundPath(view.cam || sc.mode);
    if (cams) { const by = {}; path = cams.map((c) => (c in by ? by[c] : (by[c] = sc.soundPath(c)))); }
    const buf = await FV.Sound.render(this.app.F, times, fps, path);
    const out = [];
    let err = null;
    const enc = new AudioEncoder({
      output: (ch, meta) => { const data = new Uint8Array(ch.byteLength); ch.copyTo(data); out.push({ data, type: ch.type, ts: ch.timestamp, dur: ch.duration || 20000, meta }); },
      error: (e) => (err ||= e),
    });
    enc.configure(cfg);
    const n = Math.min(buf.length, Math.round((times.length / fps) * 48000)), L = buf.getChannelData(0), R = buf.getChannelData(1), B = 4800;
    if (view.video) await this.app.video.mixInto(L, R, times, fps);
    for (let i = 0; i < n; i += B) {
      const k = Math.min(B, n - i), data = new Float32Array(2 * k);
      data.set(L.subarray(i, i + k), 0);
      data.set(R.subarray(i, i + k), k);
      const ad = new AudioData({ format: "f32-planar", sampleRate: 48000, numberOfFrames: k, numberOfChannels: 2, timestamp: Math.round((i / 48000) * 1e6), data });
      enc.encode(ad);
      ad.close();
    }
    await enc.flush();
    enc.close();
    if (err) throw err;
    if (!out.length) return null;
    // Opus in MP4 needs its header (OpusHead): the encoder's, or one built here with a pre-skip of
    // 312 samples (libopus's look-ahead at 48 kHz).
    const dc = out.find((c) => c.meta?.decoderConfig?.description)?.meta.decoderConfig;
    let head = dc && new Uint8Array(dc.description.buffer ?? dc.description, dc.description.byteOffset ?? 0, dc.description.byteLength);
    if (!head || head.length < 19) {
      head = new Uint8Array(19);
      const v = new DataView(head.buffer);
      head.set([79, 112, 117, 115, 72, 101, 97, 100, 1, 2]); // "OpusHead", version 1, 2 channels
      v.setUint16(10, 312, true); v.setUint32(12, 48000, true);
    }
    out.forEach((c) => (c.meta = undefined));
    out[0].meta = { decoderConfig: { codec: "opus", sampleRate: 48000, numberOfChannels: 2, description: head } };
    return out;
  }

  // burnout_<what>_<log name>.ext, with an OpenRocket rocket's name if the flight has none (the demo).
  name(what, ext) {
    const F = this.app.F, from = F.file || F.title || (this.app.scene.model === "ork" && (FV.orkSpec.file || FV.orkSpec.name)) || "";
    const slug = from.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_|_$/g, "").slice(0, 40).replace(/_$/, "");
    return `burnout_${what}${slug ? "_" + slug : ""}.${ext}`;
  }
};

// How the frames are coded, written into the MP4 so players show the right colours. The encoder's own
// description isn't used: some report the RGB canvas they were given instead of the video they made.
const BT709 = { primaries: "bt709", transfer: "bt709", matrix: "bt709", fullRange: false };

// How many frames the encoder holds back for reordering (B-frames): 0 for Chrome, 1 for Firefox.
async function reorderDepth(cfg) {
  const ts = [];
  let depth = 0;
  const enc = new VideoEncoder({ output: (ch) => ts.push(ch.timestamp), error: () => {} });
  try {
    enc.configure(cfg);
    const c = canvas(cfg.width, cfg.height), x = c.getContext("2d");
    for (let i = 0; i < 8; i++) {
      x.fillStyle = `hsl(${i * 40},60%,50%)`; x.fillRect(0, 0, c.width, c.height);
      const f = new VideoFrame(c, { timestamp: i * 33333 });
      enc.encode(f, { keyFrame: i === 0 });
      f.close();
    }
    await enc.flush();
    ts.forEach((t, k) => (depth = Math.max(depth, k - Math.round(t / 33333))));
  } catch (e) { /* probe failed: assume no reordering */ }
  enc.close();
  return depth;
}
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

// H.264 Annex B (start codes) -> MP4 (length-prefixed NAL units plus an avcC header).
const H264 = {
  isAnnexB(b) { return b.length > 4 && b[0] === 0 && b[1] === 0 && (b[2] === 1 || (b[2] === 0 && b[3] === 1)); },
  nals(b) {
    const out = [];
    let i = 0, start = -1;
    while (i + 3 <= b.length) {
      if (b[i] === 0 && b[i + 1] === 0 && (b[i + 2] === 1 || (b[i + 2] === 0 && b[i + 3] === 1))) {
        if (start >= 0) out.push(b.subarray(start, i));
        i += b[i + 2] === 1 ? 3 : 4;
        start = i;
      } else i++;
    }
    if (start >= 0) out.push(b.subarray(start));
    return out.filter((n) => n.length);
  },
  // Length-prefixed frame data, keeping SPS/PPS in-band (allowed) and dropping access unit delimiters.
  toAvcc(b) {
    let sps = null, pps = null;
    const keep = [];
    for (const n of this.nals(b)) {
      const type = n[0] & 31;
      if (type === 7) sps = n;
      if (type === 8) pps = n;
      if (type !== 9) keep.push(n);
    }
    const data = new Uint8Array(keep.reduce((a, n) => a + 4 + n.length, 0));
    let o = 0;
    for (const n of keep) {
      data[o] = n.length >>> 24; data[o + 1] = (n.length >>> 16) & 255; data[o + 2] = (n.length >>> 8) & 255; data[o + 3] = n.length & 255;
      data.set(n, o + 4);
      o += 4 + n.length;
    }
    return { data, sps, pps };
  },
  codec(sps) { return "avc1." + [sps[1], sps[2], sps[3]].map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase(); },
  // AVCDecoderConfigurationRecord (ISO 14496-15). High profiles add the chroma/bit-depth bytes (4:2:0, 8 bit).
  avcC(sps, pps) {
    const high = [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(sps[1]);
    const a = [1, sps[1], sps[2], sps[3], 0xff, 0xe1, sps.length >> 8, sps.length & 255, ...sps, 1, pps.length >> 8, pps.length & 255, ...pps];
    if (high) a.push(0xfc | 1, 0xf8, 0xf8, 0);
    return new Uint8Array(a);
  },
};
