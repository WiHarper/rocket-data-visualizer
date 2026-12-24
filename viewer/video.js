// The user's own launch video in place of the 3D view: opening it, lining it up with the log, playing it
// in step with the charts, and its frames and sound for exports. The file never leaves the computer.
"use strict";

FV.VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|3gp|mts)$/i;

FV.LaunchVideo = class {
  constructor(app) {
    const $ = (id) => document.getElementById(id);
    this.app = app;
    this.v = null;      // the <video>
    this.lift = null;   // seconds into the video at which the rocket leaves the pad (flight time 0)
    this.cv = $("vcv");
    this.dlg = $("dvid");
    this.pos = $("vpos");
    this.row = $("vrow");
    const step = (d) => { this.v.pause(); this.to(this.v.currentTime + d); };
    this.pos.oninput = () => { this.v.pause(); this.to(+this.pos.value); };
    $("vback").onclick = () => step(-1 / 30);
    $("vfwd").onclick = () => step(1 / 30);
    $("vplay").onclick = () => { if (this.v.paused) { this.v.playbackRate = 1; this.v.muted = !app.sound.on; this.v.play().catch(() => {}); } else this.v.pause(); };
    $("vset").onclick = () => this.setLift(this.v.currentTime);
    $("vline").onclick = () => { $("pset").hidePopover(); this.lineUp(); };
    $("vdrop").onclick = () => this.remove();
    // Scroll to look closer at the pad, around the pointer.
    this.zoom = 1;
    $("vbox").addEventListener("wheel", (e) => {
      e.preventDefault();
      const r = $("vbox").getBoundingClientRect(), v = this.v;
      const was = this.zoom, z = (this.zoom = Math.max(1, Math.min(12, was * Math.exp(-e.deltaY * 0.002))));
      const px = e.clientX - r.left, py = e.clientY - r.top, [ox, oy] = this.pan || [0, 0], k = z / was;
      const keep = (o, size) => Math.min(0, Math.max(size * (1 - z), o)); // never past its edges
      this.pan = [keep(px - (px - ox) * k, r.width), keep(py - (py - oy) * k, r.height)];
      v.style.transform = `translate(${this.pan[0]}px, ${this.pan[1]}px) scale(${z})`;
    }, { passive: false });
    this.dlg.addEventListener("close", () => this.v?.pause());
    this.frameWith(this.cv);
    $("vfit").onclick = () => this.setFrame({ ...this.frame, fill: false, z: 1 });
    $("vfill").onclick = () => this.setFrame({ ...this.frame, fill: true, z: 1 });
  }

  // Framing. fill: covers the whole view (or else the whole video shows); z: zoom on top of that; x, y: the
  // spot of the video (0 to 1) at the middle of the view.
  static whole() { return { fill: false, z: 1, x: 0.5, y: 0.5 }; }

  // Where the video goes in a w by h view: its corner and scale. below: the height the readouts take at the
  // bottom, which the video keeps clear of until it is too tall to.
  place(w, h, below = 0, f = this.frame) {
    const W = this.v.videoWidth, V = this.v.videoHeight, H = h - below, fit = Math.min(w / W, H / V), cover = Math.max(w / W, h / V);
    const s = (f.fill ? cover : fit) * f.z, vw = W * s, vh = V * s;
    const put = (at, size, room, all) => (size <= room ? (room - size) / 2 : Math.min(0, Math.max(Math.min(0, all - size), all / 2 - at * size))); // no gap past its edges
    return { x: put(f.x, vw, w, w), y: put(f.y, vh, H, h), s, vw, vh, fit, cover, max: Math.max(8 * fit, 2 * cover) };
  }

  // The same for the view on screen, in CSS pixels.
  onScreen(f) { const r = this.cv.getBoundingClientRect(); return { r, p: this.place(r.width, r.height, FV.LaunchVideo.strip() * r.height, f) }; }

  setFrame(f, save = true) {
    this.frame = f;
    this.framed++; // (redraws a paused view)
    document.getElementById("vfit").classList.toggle("on", !f.fill && f.z === 1);
    document.getElementById("vfill").classList.toggle("on", f.fill && f.z === 1);
    if (save) try { localStorage.setItem(this.key() + "|frame", JSON.stringify(f)); } catch (e) { /* storage blocked */ }
  }

  // Put the video's corner at x, y (CSS pixels) at scale s, as far as its edges allow.
  moveTo(x, y, s) {
    const { r, p } = this.onScreen(), f = { ...this.frame };
    s = Math.max(p.fit, Math.min(p.max, s));
    f.fill = s >= p.cover * (1 - 1e-6); // zoomed in enough to fill the view: it also fills an export of another shape
    f.z = Math.max(1, s / (f.fill ? p.cover : p.fit));
    f.x = (r.width / 2 - x) / (this.v.videoWidth * s);
    f.y = (r.height / 2 - y) / (this.v.videoHeight * s);
    // Keep the middle it really got, so dragging back from an edge responds at once.
    const q = this.onScreen(f).p;
    f.x = q.vw > r.width ? (r.width / 2 - q.x) / q.vw : this.frame.x;
    f.y = q.vh > r.height ? (r.height / 2 - q.y) / q.vh : this.frame.y;
    this.setFrame(f, !this.drag);
  }
  // Zoom to scale s around the pointer.
  zoomAt(e, s) {
    const { r, p } = this.onScreen(), k = Math.max(p.fit, Math.min(p.max, s)) / p.s, px = e.clientX - r.left, py = e.clientY - r.top;
    this.moveTo(px - (px - p.x) * k, py - (py - p.y) * k, p.s * k);
  }

  // Scroll to zoom, drag to move, double-click for Fit or Fill.
  frameWith(cv) {
    cv.addEventListener("wheel", (e) => { e.preventDefault(); this.zoomAt(e, this.onScreen().p.s * Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
    cv.addEventListener("pointerdown", (e) => {
      if (e.button) return;
      const { p } = this.onScreen();
      this.drag = { x: p.x - e.clientX, y: p.y - e.clientY };
      cv.setPointerCapture(e.pointerId);
    });
    cv.addEventListener("pointermove", (e) => {
      if (!this.drag) return;
      const { p } = this.onScreen();
      this.moveTo(e.clientX + this.drag.x, e.clientY + this.drag.y, p.s);
      // Past an edge: carry on from there, so it follows as soon as the pointer turns back.
      const q = this.onScreen().p;
      this.drag = { x: q.x - e.clientX, y: q.y - e.clientY };
    });
    const end = () => { if (this.drag) { this.drag = null; if (this.v) this.setFrame(this.frame); } };
    for (const n of ["pointerup", "pointercancel", "lostpointercapture"]) cv.addEventListener(n, end);
    cv.addEventListener("dblclick", (e) => {
      if (this.frame.fill) this.setFrame({ ...this.frame, fill: false, z: 1 });
      else this.zoomAt(e, this.onScreen().p.cover);
    });
  }

  // Open a file far enough to know that this browser can show it.
  static open(file) {
    return new Promise((ok, no) => {
      const v = document.createElement("video"), url = URL.createObjectURL(file);
      const bad = (why) => { clearTimeout(late); v.removeAttribute("src"); URL.revokeObjectURL(url); no(new Error(why)); };
      const cant = `This browser can't play ${file.name}. iPhones often record HEVC, which not every browser supports. Save it as an H.264 MP4, or try another browser.`;
      const late = setTimeout(() => bad(cant), 20000);
      v.playsInline = true;
      v.preload = "auto";
      v.onerror = () => bad(cant);
      v.onloadeddata = () => {
        if (!v.videoWidth) return bad(cant); // (only its sound can be played)
        if (!Number.isFinite(v.duration)) return bad(`${file.name} doesn't say how long it is. Save it again as an MP4.`);
        clearTimeout(late);
        v.onerror = v.onloadeddata = null;
        ok({ v, url, file });
      };
      v.src = url;
    });
  }

  // Take an opened video. One lined up before on this computer goes straight on screen.
  use({ v, url, file }) {
    this.remove();
    Object.assign(this, { v, url, file });
    document.getElementById("vbox").replaceChildren(v);
    const show = () => { this.pos.value = v.currentTime; document.getElementById("vtime").textContent = v.currentTime.toFixed(2) + " s"; };
    v.addEventListener("timeupdate", show);
    v.addEventListener("seeked", show);
    for (const e of ["play", "pause"]) v.addEventListener(e, () => { document.getElementById("vplay").textContent = v.paused ? "Play" : "Pause"; });
    // Counts the pictures as they arrive: one can come a moment after the jump to it is reported done.
    this.pics = 0;
    if (v.requestVideoFrameCallback) { const tick = () => { this.pics++; v.requestVideoFrameCallback(tick); }; v.requestVideoFrameCallback(tick); }
    this.gap = 1 / 15;
    this.at = null;
    this.pos.max = v.duration;
    this.pos.value = 0;
    this.zoom = 1;
    this.pan = null;
    this.framed = 0;
    let f = null;
    try { f = JSON.parse(localStorage.getItem(this.key() + "|frame")); } catch (e) { /* storage blocked */ }
    const ok = f && [f.z, f.x, f.y].every(Number.isFinite) && f.z >= 1;
    this.setFrame(ok ? { fill: !!f.fill, z: f.z, x: f.x, y: f.y } : FV.LaunchVideo.whole(), false);
    this.row.hidden = false;
    document.getElementById("vname").textContent = file.name;
    let saved = null;
    try { saved = localStorage.getItem(this.key()); } catch (e) { /* storage blocked */ }
    if (saved != null && Number.isFinite(+saved)) this.setLift(+saved); else this.lineUp();
  }
  key() { return `fv.vid.${this.file.name}|${this.file.size}|${this.file.lastModified}`; }

  lineUp() {
    this.app.pause();
    if (this.lift != null) this.to(this.lift);
    if (!this.dlg.open) this.dlg.showModal();
  }

  setLift(s) {
    const app = this.app;
    this.lift = s;
    try { localStorage.setItem(this.key(), s.toFixed(4)); } catch (e) { /* storage blocked */ }
    if (this.dlg.open) this.dlg.close();
    this.buttons(true);
    app.el.cam.value = "video";
    app.el.cam.onchange();
    app.seek(-0.5);
  }

  remove() {
    if (!this.v) return;
    const app = this.app;
    this.v.pause();
    this.v.removeAttribute("src");
    this.v.load();
    this.v.remove();
    URL.revokeObjectURL(this.url);
    this.v = this.lift = this.file = this.audio = null;
    this.row.hidden = true;
    this.buttons(false);
    if (app.el.xcam.value === "video") app.el.xcam.value = "highlights";
    if (app.el.cam.value === "video") { app.el.cam.value = "highlights"; app.el.cam.onchange(); }
  }
  buttons(on) { for (const b of document.querySelectorAll('[data-v="video"]')) b.hidden = !on; }

  // Whether the footage has a picture for flight time t.
  covers(t) { return this.lift != null && t + this.lift >= 0 && t + this.lift < this.v.duration - 0.04; }

  // A hair past the wanted time, so rounding can't land on the frame before it.
  clamp(s) { return Math.max(0, Math.min(this.v.duration - 0.02, s)) + 0.001; }
  to(s) { this.v.currentTime = this.clamp(s); }

  // Each animation frame. While it plays, the video leads and the flight clock follows it, so its sound
  // never skips. t0: flight time on the previous frame.
  sync(t0) {
    const v = this.v, app = this.app, tl = app.tl;
    if (!v || this.dlg.open) return;
    const on = app.videoOn();
    if (!on || !app.playing) {
      if (!v.paused) v.pause();
      if (on && !v.seeking && Math.abs(v.currentTime - this.clamp(tl.t + this.lift)) > 0.002) this.to(tl.t + this.lift);
      this.held = 0;
      return;
    }
    const rate = Math.min(16, tl.cur); // (the fastest browsers allow)
    if (Math.abs(v.playbackRate - rate) > 0.01 * rate) v.playbackRate = rate;
    v.muted = !app.sound.on || tl.cur > 1.05 || !!this.blocked;
    if (!v.seeking && Math.abs(v.currentTime - (t0 + this.lift)) > 0.3 + 0.1 * rate) this.to(t0 + this.lift);
    if (v.paused && !this.starting) {
      if (!v.seeking && Math.abs(v.currentTime - (t0 + this.lift)) > 0.02) this.to(t0 + this.lift);
      this.starting = true;
      this.blocked = false;
      v.play().catch(() => { v.muted = this.blocked = true; return v.play(); }) // (no sound allowed yet: play it silent)
        .catch(() => {}).finally(() => (this.starting = false));
    }
    // Wait for the picture, but not for long: a video that is stuck mustn't stop the flight.
    if (v.seeking || v.paused || v.readyState < 3) {
      this.held = this.held || performance.now();
      if (performance.now() - this.held < 1500 && !v.ended) tl.t = t0;
      return;
    }
    this.held = 0;
    tl.t = Math.max(t0, v.currentTime - this.lift);
  }

  // Draw the current picture into a box, framed as the user set it, with plain bars where it doesn't reach.
  draw(c, x, y, w, h, below = 0) {
    const p = this.place(w, h, below);
    c.save();
    c.beginPath();
    c.rect(x, y, w, h);
    c.clip();
    c.fillStyle = "#141517";
    c.fillRect(x, y, w, h);
    c.imageSmoothingQuality = "high";
    c.drawImage(this.v, x + p.x, y + p.y, p.vw, p.vh);
    c.restore();
  }
  // Live: into its canvas over the 3D view.
  paint() { this.draw(this.cv.getContext("2d"), 0, 0, this.cv.width, this.cv.height, FV.LaunchVideo.strip() * this.cv.height); }
  static strip() { return 92 / FV.L.view.h; }

  // When the picture the browser has now belongs in the video (s), or null if it can't say.
  stamp() {
    if (typeof VideoFrame === "undefined") return null;
    try { const f = new VideoFrame(this.v), s = f.timestamp / 1e6; f.close(); return s; } catch (e) { return null; }
  }

  // Exports: the exact picture for flight time t.
  async frameAt(t) {
    const v = this.v, s = this.clamp(t + this.lift);
    await this.jump(s);
    // Browsers can say a jump is done while still handing out the picture from before it, so check its time.
    // gap: the shortest time between two pictures seen so far.
    const t0 = performance.now();
    let back = false;
    for (;;) {
      const p = this.stamp();
      if (p == null) return;
      if (this.at != null && p > this.at + 0.002) this.gap = Math.min(this.gap, p - this.at);
      if ((p <= s + 0.001 && p > s - 1.1 * this.gap) || performance.now() - t0 > 400) { this.at = p; return; }
      // The picture after the wanted one (Chrome does this just before a keyframe): ask for a little earlier.
      if (p > s + 0.001 && !back && performance.now() - t0 > 40) { back = true; await this.jump(Math.max(0, s - 0.4 * this.gap)); }
      await new Promise((r) => setTimeout(r, 2));
    }
  }
  async jump(s) {
    const v = this.v;
    if (!v.seeking && v.readyState >= 2 && Math.abs(v.currentTime - s) < 1e-4) return;
    v.currentTime = s;
    await new Promise((ok) => {
      const late = setTimeout(done, 8000);
      function done() { if (v.seeking) return; clearTimeout(late); v.removeEventListener("seeked", done); ok(); }
      v.addEventListener("seeked", done);
    });
  }

  // Exports: put the video's own sound into L and R (48 kHz) for the frames that show it, silent where the
  // flight is sped up. times: flight time of each frame.
  async mixInto(L, R, times, fps) {
    if (this.audio === null || this.audio === undefined) {
      try { this.audio = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(await this.file.arrayBuffer()); }
      catch (e) { this.audio = false; } // no sound in it, or more than the browser can take in at once
    }
    const A = this.audio, a = A && A.getChannelData(0), b = A && A.getChannelData(A.numberOfChannels > 1 ? 1 : 0), per = 48000 / fps, fade = 480;
    const kind = (i) => {
      if (!this.covers(times[i])) return 0; // the 3D view's sound
      const dt = (times[i + 1] ?? times[i] + (times[i] - (times[i - 1] ?? times[i] - 1 / fps))) - times[i];
      return Math.abs(dt * fps - 1) < 0.05 ? 1 : 2;
    };
    for (let i = 0; i < times.length; ) {
      const k = kind(i), from = i;
      while (++i < times.length && kind(i) === k);
      if (!k) continue;
      const n0 = Math.round(from * per), n1 = Math.min(L.length, Math.round(i * per)), s0 = Math.round((times[from] + this.lift) * 48000);
      for (let n = n0; n < n1; n++) {
        const s = s0 + n - n0, g = Math.min(1, (n - n0) / fade, (n1 - n) / fade);
        L[n] = k === 1 && A ? (a[s] || 0) * g : 0;
        R[n] = k === 1 && A ? (b[s] || 0) * g : 0;
      }
    }
  }
};
