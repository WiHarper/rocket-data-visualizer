// Flight data model, lookups, layout and the timeline (shared by live playback and export).
"use strict";
const FV = (window.FV = {});
FV.G = 9.80665;

// Stage layout in design units. Exports always use 1280 x 720 (scaled to 1920 or 3840 px wide).
// Live, the stage fills the window: in landscape it stays 720 units tall and widens, the 3D view
// taking 60% of the extra width; in a tall window the 3D view sits above the charts.
FV.makeLayout = function (W, H) {
  const head = 0; // no header bar: title, picker and clock are drawn over the 3D view
  if (W / H < 1.25) {
    const vh = Math.round((H - head) * 0.5);
    return { W, H, head, stacked: true, view: { x: 0, y: head, w: W, h: vh }, charts: { x: 6, y: head + vh + 6, w: W - 12, h: H - head - vh - 12 } };
  }
  const vw = Math.round(Math.max(440, 560 + 0.6 * (W - 1280)));
  return { W, H, head, view: { x: 0, y: head, w: vw, h: H - head }, charts: { x: vw + 6, y: head + 6, w: W - vw - 12, h: H - head - 12 } };
};
FV.L = FV.makeLayout(1280, 720);

// Canvas colours (HUD and charts) for each theme; the page's CSS has the same palettes.
// In light mode the data colours are darkened so thin lines read on white.
FV.THEMES = {
  dark: {
    name: "dark", card: "#212529", raised: "#2c3237", line: "#424246", text: "#f2f2f2", muted: "#a0a0a0", faint: "#606368",
    panel: "24,25,27", ring: "#3a3d42", spoke: "#4a4d52", axis: "#a8a8a8", tick: "#3a3d42", grid: "#2c2f33",
    labelBg: "rgba(33,37,41,0.88)", zero: "rgba(220,220,220,0.22)", dataEv: "rgba(225,225,225,0.4)", playhead: "rgba(255,255,255,0.85)",
    keyText: "#bdbdbd", band: 0.11, peak: "#ffcf5c", ser: (c) => c,
  },
  light: {
    name: "light", card: "#ffffff", raised: "#eef0f2", line: "#d5d8dc", text: "#1b1d20", muted: "#5c6166", faint: "#a3a8ae",
    panel: "250,250,248", ring: "#cdd1d6", spoke: "#bcc1c7", axis: "#50555b", tick: "#d5d8dc", grid: "#eceef1",
    labelBg: "rgba(255,255,255,0.92)", zero: "rgba(0,0,0,0.25)", dataEv: "rgba(40,40,40,0.35)", playhead: "rgba(20,20,20,0.75)",
    keyText: "#454a50", band: 0.16, peak: "#c08a00", ser: (c) => shade(c, 0.32),
  },
};
function shade(c, k) {
  if (!/^#[0-9a-f]{6}$/i.test(c)) return c;
  const n = parseInt(c.slice(1), 16), f = (v) => Math.round(v * (1 - k)).toString(16).padStart(2, "0");
  return "#" + f((n >> 16) & 255) + f((n >> 8) & 255) + f(n & 255);
}
FV.T = FV.THEMES[document.documentElement.dataset.theme === "light" ? "light" : "dark"];

// Pixel ratio for the live canvases. Pinch-zoom magnifies the page without changing
// devicePixelRatio, so multiply by the visual viewport's scale to stay sharp (capped).
FV.pr = () => Math.min(4, devicePixelRatio * (window.visualViewport ? visualViewport.scale : 1));

FV.STATES = [
  { name: "INIT", color: null },
  { name: "PAD", color: "#909090" },
  { name: "BOOST", color: "#ff8a3d" },
  { name: "COAST", color: "#4ea1ff" },
  { name: "DESCENT", color: "#3ccf91" },
  { name: "LANDED", color: "#b38cff" },
  { name: "SAFE", color: "#ff4d5e" },
];

// ---------------------------------------------------------------- decoding
function b64ToBuf(s) {
  const bin = atob(s);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8.buffer;
}
FV.decode = function decode(o) {
  if (o === null || typeof o !== "object") return o;
  if (ArrayBuffer.isView(o)) return o; // bundles built in the browser (FV.Import) hold typed arrays
  if (Array.isArray(o)) return o.map(decode);
  if (typeof o.f32 === "string") return new Float32Array(b64ToBuf(o.f32));
  if (typeof o.f64 === "string") return new Float64Array(b64ToBuf(o.f64));
  const r = {};
  for (const k in o) r[k] = decode(o[k]);
  return r;
};

// ---------------------------------------------------------------- lookups
// Index of the last sample with t[i] <= x (clamped to [0, n-1]).
FV.idx = function (t, x) {
  let lo = 0, hi = t.length - 1;
  if (x <= t[0]) return 0;
  if (x >= t[hi]) return hi;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (t[m] <= x) lo = m; else hi = m;
  }
  return lo;
};
FV.interp = function (t, v, x) {
  const i = FV.idx(t, x);
  if (i >= t.length - 1 || x <= t[0]) return v[i];
  const f = (x - t[i]) / (t[i + 1] - t[i]);
  return v[i] + (v[i + 1] - v[i]) * f;
};
FV.step = function (t, v, x) { return v[FV.idx(t, x)]; };
// Mean of v over (x - w, x]; falls back to interpolation when no sample is inside.
FV.meanBack = function (t, v, x, w) {
  const b = FV.idx(t, x), a = FV.idx(t, x - w);
  if (b <= a) return FV.interp(t, v, x);
  let s = 0;
  for (let i = a + 1; i <= b; i++) s += v[i];
  return s / (b - a);
};
FV.quatAt = function (imu, x) {
  const t = imu.t, q = imu.q, i = FV.idx(t, x);
  const j = Math.min(i + 1, t.length - 1);
  const f = j > i && x > t[i] ? (x - t[i]) / (t[j] - t[i]) : 0;
  let a = [q[4 * i], q[4 * i + 1], q[4 * i + 2], q[4 * i + 3]];
  let b = [q[4 * j], q[4 * j + 1], q[4 * j + 2], q[4 * j + 3]];
  if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0) b = b.map((v) => -v);
  const r = a.map((v, k) => v + (b[k] - v) * f);
  const n = Math.hypot(...r);
  return r.map((v) => v / n); // [w, x, y, z], body -> world (ENU, z up)
};

function prefixMax(t, v, from) {
  const out = new Float32Array(v.length);
  let m = -Infinity;
  for (let i = 0; i < v.length; i++) {
    if (t[i] >= from && v[i] > m) m = v[i];
    out[i] = m;
  }
  return out;
}

// ---------------------------------------------------------------- flight
// ov: event times set by hand ({ launch, burnout, apogee, eject, shock, landing }, seconds on the
// flight's own detected timeline), which replace the detected ones. A launch time moves T0.
FV.EV_KEYS = ["launch", "burnout", "apogee", "eject", "shock", "landing"];
FV.prepare = function (raw, ov) {
  const F = FV.decode(raw);
  const G = FV.G;
  ov = ov || {};
  // A new launch time: every clock moves so it is T0 (copies: an upload's arrays are shared with the raw bundle).
  const L = ov.launch != null && Math.abs(ov.launch) > 1e-6 ? ov.launch : 0;
  F.shift = L;
  F.events = F.events.map((e) => ({ ...e, t: e.t - L }));
  if (L) {
    const sh = (o) => { if (o && o.t) o.t = Float64Array.from(o.t, (v) => v - L); };
    F.imu = { ...F.imu }; F.baro = { ...F.baro };
    if (F.status) F.status = { ...F.status };
    if (F.tab) F.tab = { ...F.tab };
    [F.imu, F.baro, F.status, F.tab].forEach(sh);
    F.t_launch_abs += L;
  }
  const imu = F.imu, baro = F.baro;
  imu.axialG = imu.az.map((v) => v / G);
  imu.magG = imu.mag.map((v) => v / G);
  imu.maxAxialG = prefixMax(imu.t, imu.axialG, -0.5);
  baro.maxAgl = prefixMax(baro.t, baro.agl, -1);
  baro.maxVz = prefixMax(baro.t, baro.vz, 0);
  if (F.has_gyro) {
    // Roll angle (relative, integrated from the z rate) for the spin dial.
    const r = new Float64Array(imu.t.length);
    for (let i = 1; i < r.length; i++) r[i] = r[i - 1] + 0.5 * (imu.spin[i] + imu.spin[i - 1]) * (imu.t[i] - imu.t[i - 1]);
    // Zero at launch: the roll angle is relative (no compass).
    const r0 = FV.interp(imu.t, r, 0);
    for (let i = 0; i < r.length; i++) r[i] -= r0;
    imu.roll = r;
  }
  F.tMin = Math.min(imu.t[0], baro.t[0]);
  F.tMax = Math.max(imu.t[imu.t.length - 1], baro.t[baro.t.length - 1]);
  F.events.sort((a, b) => a.t - b.t);
  const find = (ev, src) => F.events.find((e) => e.event === ev && (!src || e.source === src));
  F.ev = {
    launch: 0,
    burnout: (find("burnout", "data") || find("burnout") || { t: null }).t,
    apogee: F.stats.t_apogee - F.t_launch_abs,
    // shock: the ejection, or when the charge shows separately (eject), the chute opening.
    shock: F.stats.t_shock != null ? F.stats.t_shock - F.t_launch_abs : null,
    eject: F.stats.t_ejection != null ? F.stats.t_ejection - F.t_launch_abs : null,
    landing: F.stats.t_landing != null ? F.stats.t_landing - F.t_launch_abs : null,
    pyro: (find("pyro") || { t: null }).t,
  };
  // Detected times (on this timeline), for the event editor.
  F.evAuto = { ...F.ev, eject: F.ev.eject ?? F.ev.shock, launch: -L };
  const set = (k) => (ov[k] != null ? ov[k] - L : null);
  for (const k of ["burnout", "apogee", "landing"]) if (set(k) != null) F.ev[k] = set(k);
  if (set("eject") != null || set("shock") != null) {
    // Ejection (the charge) and the chute opening: one event when they coincide, two when the opening is later.
    const sep = set("eject") ?? (F.ev.eject ?? F.ev.shock);
    const open = set("shock") ?? (F.ev.eject != null ? F.ev.shock : null);
    if (open == null || sep == null || open <= sep + 0.05) { F.ev.shock = sep ?? open; F.ev.eject = null; }
    else { F.ev.eject = sep; F.ev.shock = open; }
  }
  F.overridden = Object.keys(ov).filter((k) => ov[k] != null);
  if (F.overridden.length) {
    // Chart markers for the data-derived events follow the times in use.
    const names = { burnout: "burnout", apogee: "apogee", eject: "ejection", shock: "shock", landing: "landing" };
    F.events = F.events.filter((e) => e.source !== "data");
    F.events.push({ t: 0, event: "launch", source: "data" });
    for (const k in names) if (F.ev[k] != null) F.events.push({ t: F.ev[k], event: names[k], source: "data" });
    F.events.sort((a, b) => a.t - b.t);
  }
  // Separation: the charge if it was seen on its own, else the (single) ejection shock.
  F.ev.sep = F.ev.eject ?? F.ev.shock;
  // State runs for the coloured band.
  F.stateRuns = [];
  if (F.status) {
    const st = F.status;
    let a = 0;
    for (let i = 1; i <= st.t.length; i++) {
      if (i === st.t.length || st.state[i] !== st.state[a]) {
        F.stateRuns.push({ a: st.t[a], b: i < st.t.length ? st.t[i] : st.t[st.t.length - 1], s: st.state[a] });
        a = i;
      }
    }
  }
  F.imuHz = F.stats.imu_hz;
  F.baroHz = F.stats.baro_hz;
  // Altitude used only to place the rocket in the 3D view (charts and readouts keep the raw baro):
  // 0 on the pad, a smooth trajectory in flight, held at rest after landing. Baro noise is about
  // +/-0.3 m; a plain moving average left frame-to-frame steps that a telephoto (ground) camera
  // shows as jitter. Instead: local quadratic regression with Gaussian weights. It keeps position,
  // speed and acceleration of the real motion (no lag, no rounding of the boost) and removes the
  // noise smoothly. Narrower around the boost, where the motion changes fastest; one-sided at launch
  // and landing, so the pad and ground never leak into the flight.
  {
    const t = baro.t, a = baro.agl, n = t.length, v = new Float32Array(n);
    const land = F.ev.landing ?? Infinity, boostEnd = (F.ev.burnout ?? 1.6) + 0.6;
    let lo = 0;
    for (let i = 0; i < n; i++) {
      const ti = t[i];
      if (ti < 0) { v[i] = 0; continue; }
      const sg = ti < boostEnd ? 0.12 : 0.45, W = 2.5 * sg;
      while (t[lo] < ti - W) lo++;
      let S0 = 0, S1 = 0, S2 = 0, S3 = 0, S4 = 0, T0 = 0, T1 = 0, T2 = 0;
      for (let j = lo; j < n && t[j] <= ti + W; j++) {
        if (t[j] < 0 || t[j] > land) continue;
        const d = t[j] - ti, w = Math.exp(-0.5 * (d / sg) * (d / sg)), d2 = d * d;
        S0 += w; S1 += w * d; S2 += w * d2; S3 += w * d2 * d; S4 += w * d2 * d2;
        T0 += w * a[j]; T1 += w * a[j] * d; T2 += w * a[j] * d2;
      }
      // Solve the 3x3 normal equations for the value at d = 0 (Cramer's rule).
      const det = S0 * (S2 * S4 - S3 * S3) - S1 * (S1 * S4 - S2 * S3) + S2 * (S1 * S3 - S2 * S2);
      const c0 = Math.abs(det) > 1e-12
        ? (T0 * (S2 * S4 - S3 * S3) - S1 * (T1 * S4 - S3 * T2) + S2 * (T1 * S3 - S2 * T2)) / det
        : S0 > 0 ? T0 / S0 : a[i];
      v[i] = Math.max(0, c0);
    }
    // On the ground after landing: the baro settles a little off zero, so ease that offset out over
    // the last 2 s of descent and pin the rocket to the ground.
    if (land < Infinity) {
      const off = v[FV.idx(t, land + 0.5)];
      for (let i = 0; i < n; i++) {
        if (t[i] > land + 0.5) v[i] = 0;
        else if (t[i] > land - 2) { const u = (t[i] - (land - 2)) / 2.5; v[i] = Math.max(0, v[i] - off * u * u * (3 - 2 * u)); }
      }
    }
    baro.aglView = v;
  }
  FV.computeChase(F);
  FV.computeTrack(F);
  return F;
};

// ---------------------------------------------------------------- sideways motion (estimate)
// There is no GPS, so horizontal position is estimated by dead reckoning: the IMU's specific force,
// rotated to the world by the gyro attitude, minus gravity as measured on the pad, integrated twice
// from first motion. Valid while the rocket flies on its own (launch to ejection); after the ejection
// shock the chute swings and the estimate would only drift, so the position is held there and the
// rocket descends vertically from that point. Heading is relative (no compass): the direction of the
// track is real relative to the pad attitude, its compass bearing is not known. Needs the gyro.
FV.computeTrack = function (F) {
  F.track = null;
  if (!F.has_gyro) return;
  const imu = F.imu, e = F.ev;
  const tStop = (e.sep != null && e.sep > e.apogee - 3 ? e.sep : e.apogee + 1) - 0.03;
  const world = (i) => {
    const f = [imu.ax[i], imu.ay[i], imu.az[i]], [w, x, y, z] = FV.quatAt(imu, imu.t[i]);
    const cx = y * f[2] - z * f[1], cy = z * f[0] - x * f[2], cz = x * f[1] - y * f[0];
    return [f[0] + 2 * (w * cx + y * cz - z * cy), f[1] + 2 * (w * cy + z * cx - x * cz), f[2] + 2 * (w * cz + x * cy - y * cx)];
  };
  // Gravity and accel bias in world axes, from the pad.
  const g = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < imu.t.length && imu.t[i] < -0.2; i++) {
    if (imu.t[i] < -2) continue;
    const a = world(i);
    g[0] += a[0]; g[1] += a[1]; g[2] += a[2]; n++;
  }
  if (!n) return;
  g[0] /= n; g[1] /= n; g[2] /= n;
  // Integrate (trapezoid) on the IMU's own samples, from first motion to the ejection shock.
  const ts = [0], px = [0], py = [0], pz = [0];
  let vx = 0, vy = 0, vz = 0, x = 0, y = 0, z = 0, prevA = null, prevT = 0;
  for (let i = 0; i < imu.t.length; i++) {
    const t = imu.t[i];
    if (t <= 0) continue;
    if (t > tStop) break;
    const w = world(i), a = [w[0] - g[0], w[1] - g[1], w[2] - g[2]], dt = t - prevT;
    const pa = prevA || a;
    const nvx = vx + 0.5 * (pa[0] + a[0]) * dt, nvy = vy + 0.5 * (pa[1] + a[1]) * dt, nvz = vz + 0.5 * (pa[2] + a[2]) * dt;
    x += 0.5 * (vx + nvx) * dt; y += 0.5 * (vy + nvy) * dt; z += 0.5 * (vz + nvz) * dt;
    vx = nvx; vy = nvy; vz = nvz; prevA = a; prevT = t;
    ts.push(t); px.push(x); py.push(y); pz.push(z);
  }
  // Resample to a 120 Hz grid for fast lookup; hold after the end.
  const dt = 1 / 120, N = Math.ceil(tStop / dt) + 2, gx = new Float32Array(N), gy = new Float32Array(N);
  for (let k = 0; k < N; k++) { const t = Math.min(k * dt, prevT); gx[k] = FV.interp(ts, px, t); gy[k] = FV.interp(ts, py, t); }
  // Quality check: the same integration vertically, against the baro altitude at the stop time.
  const zBaro = FV.interp(F.baro.t, F.baro.aglView, prevT);
  F.track = { dt, x: gx, y: gy, tEnd: prevT, zErr: z - zBaro, end: [x, y] };
};
// Estimated sideways position (ENU east, north metres from the pad) at time t; 0 without a track.
FV.trackAt = function (F, t) {
  const tr = F.track;
  if (!tr || t <= 0) return [0, 0];
  const p = Math.min(tr.x.length - 1.001, t / tr.dt), i = Math.floor(p), f = p - i;
  return [tr.x[i] + (tr.x[i + 1] - tr.x[i]) * f, tr.y[i] + (tr.y[i + 1] - tr.y[i]) * f];
};

// ---------------------------------------------------------------- chase camera
// Camera offset driven by measured acceleration: the rocket's world acceleration (IMU rotated by the
// gyro attitude, minus gravity as measured on the pad) drives a damped spring, so thrust pushes the
// rocket up the screen and a sideways kick pushes it sideways. Acceleration only, never integrated
// to a position, so it cannot drift: a visual effect, not a position estimate.
// Without a gyro the direction is unknown: vertical only (axial assumed vertical), faded out after apogee.
// Two springs: a soft one (1 Hz) for sustained thrust and drag, a stiff one (4 Hz) so short shocks
// (ejection, chute opening, landing) show as a snap. Input averaged over 1/60 s: keeps a shock's
// velocity change, cancels motor vibration.
FV.CHASE = { hz: 240, avg: 1 / 60, springs: [{ f0: 1.0, zeta: 0.55, gain: 1 }, { f0: 4.0, zeta: 0.3, gain: 8 }], limUp: 0.24, limDown: 0.22, limH: 0.28, knee: 8 };
FV.computeChase = function (F) {
  const imu = F.imu, C = FV.CHASE, dt = 1 / C.hz;
  const t0 = F.tMin, N = Math.ceil((F.tMax - t0) / dt) + 1;
  const avg = F.imuHz > 2 / C.avg;
  const body = (t) => avg
    ? [FV.meanBack(imu.t, imu.ax, t, C.avg), FV.meanBack(imu.t, imu.ay, t, C.avg), FV.meanBack(imu.t, imu.az, t, C.avg)]
    : [FV.interp(imu.t, imu.ax, t), FV.interp(imu.t, imu.ay, t), FV.interp(imu.t, imu.az, t)];
  const world = (t) => {
    const f = body(t);
    if (!F.has_gyro) return [0, 0, f[2]];
    const [w, x, y, z] = FV.quatAt(imu, t);
    // v' = v + 2w (u x v) + 2 u x (u x v)
    const cx = y * f[2] - z * f[1], cy = z * f[0] - x * f[2], cz = x * f[1] - y * f[0];
    return [f[0] + 2 * (w * cx + y * cz - z * cy), f[1] + 2 * (w * cy + z * cx - x * cz), f[2] + 2 * (w * cz + x * cy - y * cx)];
  };
  // Gravity (plus any accel bias) as the world reading on the pad.
  const g = [0, 0, 0];
  let n = 0;
  for (let t = -2; t <= -0.2; t += dt) {
    if (t < imu.t[0]) continue;
    const a = world(t);
    g[0] += a[0]; g[1] += a[1]; g[2] += a[2]; n++;
  }
  if (n) { g[0] /= n; g[1] /= n; g[2] /= n; } else g[2] = FV.G;
  const out = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
  const st = C.springs.map((p) => ({ w: 2 * Math.PI * p.f0, z: p.zeta, g: p.gain, d: [0, 0, 0], v: [0, 0, 0] }));
  for (let k = 0; k < N; k++) {
    const t = t0 + k * dt;
    const a = world(t);
    let fade = 1;
    if (!F.has_gyro) fade = t < F.ev.apogee ? 1 : Math.max(0, 1 - (t - F.ev.apogee) / 1.0);
    for (let j = 0; j < 3; j++) {
      const acc = (a[j] - g[j]) * fade;
      let sum = 0;
      for (const p of st) {
        p.v[j] += (acc - 2 * p.z * p.w * p.v[j] - p.w * p.w * p.d[j]) * dt;
        p.d[j] += p.v[j] * dt;
        sum += p.g * p.d[j];
      }
      out[j][k] = sum;
    }
  }
  // Largest offset in the flight, in any direction: it maps to the edge of the frame (see chaseAt).
  let M = 1e-3;
  for (let k = 0; k < N; k++) M = Math.max(M, Math.abs(out[2][k]), Math.hypot(out[0][k], out[1][k]));
  F.chase = { t0, dt, x: out[0], y: out[1], z: out[2], max: M, vertOnly: !F.has_gyro };
};
// Offset (ENU metres) of the rocket from the screen centre at time x; strength 0 = rigid follow.
FV.chaseAt = function (F, x, strength) {
  const c = F.chase, C = FV.CHASE;
  const p = Math.max(0, Math.min(c.x.length - 1.001, (x - c.t0) / c.dt));
  const i = Math.floor(p), f = p - i;
  const at = (a) => a[i] + (a[i + 1] - a[i]) * f;
  const dx = at(c.x) * strength, dy = at(c.y) * strength, dz = at(c.z) * strength;
  // Logarithmic, never a hard cap: small kicks still move the rocket, big ones compress. One scale
  // for the whole flight (its largest offset reaches the frame edge at 1x), so up, down and sideways
  // stay comparable. Less room below: the readout panel covers the bottom of the view.
  const d0 = c.max / C.knee, norm = Math.log1p(c.max / d0);
  const g = (v, lim) => (lim * Math.log1p(Math.abs(v) / d0)) / norm;
  const h = Math.hypot(dx, dy), hs = h > 1e-9 ? g(h, C.limH) / h : 0;
  return [dx * hs, dy * hs, Math.sign(dz) * g(dz, dz >= 0 ? C.limUp : C.limDown)];
};

// Current readings at time x, for the HUD and the 3D scene.
FV.sample = function (F, x) {
  const imu = F.imu, baro = F.baro, G = FV.G;
  const avgW = F.imuHz > 200 ? 0.02 : 0; // smooth 960 Hz vibration for the needle
  const r = {
    t: x,
    agl: FV.interp(baro.t, baro.agl, x),
    aglView: FV.interp(baro.t, baro.aglView, x),
    side: FV.trackAt(F, x),
    vz: FV.interp(baro.t, baro.vz, x),
    maxAgl: 0,
    axialG: avgW ? FV.meanBack(imu.t, imu.axialG, x, avgW) : FV.interp(imu.t, imu.axialG, x),
    magG: avgW ? FV.meanBack(imu.t, imu.magG, x, avgW) : FV.interp(imu.t, imu.magG, x),
    maxAxialG: 0,
    state: F.status ? FV.step(F.status.t, F.status.state, x) : null,
    flAgl: F.status ? FV.step(F.status.t, F.status.agl, x) : null,
  };
  if (x < F.status?.t[0]) r.state = null;
  // "So far" maxima include the interpolated current value.
  r.maxAgl = Math.max(0, FV.step(baro.t, baro.maxAgl, x), x > -1 ? r.agl : 0);
  r.maxVz = x < 0 ? 0 : Math.max(0, FV.step(baro.t, baro.maxVz, x) || 0, r.vz);
  r.maxAxialG = Math.max(0, FV.step(imu.t, imu.maxAxialG, x), x > -0.5 ? r.axialG : 0);
  if (F.has_gyro) {
    r.q = FV.quatAt(imu, x);
    r.tilt = FV.interp(imu.t, imu.tilt, x);
    r.spinDps = avgW ? FV.meanBack(imu.t, imu.spin, x, 0.05) : FV.interp(imu.t, imu.spin, x);
    r.roll = FV.interp(imu.t, imu.roll, x);
  }
  // Commanded fin tab angle (degrees), when the log has it.
  r.tab = F.tab ? FV.interp(F.tab.t, F.tab.deg, x) : 0;
  return r;
};

// ---------------------------------------------------------------- highlights
// The highlight reel export: the flight cut between the cameras at its key moments, slow on the
// launch and the ejection, quick through the coast and the descent.
// [from, to, camera, speed (flight s per real s)], in order; cached per flight.
FV.reelSegs = function (F) {
  if (F._reel) return F._reel;
  const e = F.ev, burn = e.burnout ?? 1.6, apo = e.apogee, sep = e.sep ?? apo + 1, open = e.shock ?? sep;
  const land = e.landing ?? Math.min(F.tMax - 2, open + 20);
  // speed null: fit the stretch into `fit` seconds (at least 1x).
  const raw = [
    [-Infinity, -0.35, "chase", 1],
    [-0.35, 0.7, "ground", 0.2],
    [0.7, burn + 0.6, "onboard", 0.3],
    [burn + 0.6, apo - 1.6, "chase", null, 2.5],
    [apo - 1.6, sep - 0.4, "ground", 0.6],
    [sep - 0.4, open + 0.8, "chase", 0.3],
    [open + 0.8, open + 4.5, "onboard", 1],
    [open + 4.5, land - 2, "ground", null, 4],
    [land - 2, land + 2, "chase", 0.6],
    [land + 2, Infinity, "chase", 1],
  ];
  const out = [];
  let prev = -Infinity;
  for (const [a0, b, cam, sp, fit] of raw) {
    const a = Math.max(prev, a0);
    if (b - a < 0.05) continue;
    out.push([a, b, cam, sp ?? Math.max(1, (Math.min(b, F.tMax) - a) / fit)]);
    prev = b;
  }
  return (F._reel = out);
};
FV.reelAt = function (F, t) {
  const s = FV.reelSegs(F);
  for (const g of s) if (t < g[1]) return g;
  return s[s.length - 1];
};
// The Highlights camera (live, at normal speed): the same cuts, with each shot long enough to watch
// in real time. [from, to, camera]; cached per flight.
FV.liveSegs = function (F) {
  if (F._live) return F._live;
  const e = F.ev, burn = e.burnout ?? 1.6, apo = e.apogee, sep = e.sep ?? apo + 1, open = e.shock ?? sep;
  const land = e.landing ?? Math.min(F.tMax - 2, open + 20);
  const raw = [
    [-Infinity, -1.5, "chase"], [-1.5, 1.2, "ground"], [1.2, burn + 2.5, "onboard"], [burn + 2.5, apo - 2, "chase"],
    [apo - 2, sep - 0.5, "ground"], [sep - 0.5, open + 3, "chase"], [open + 3, open + 8, "onboard"],
    [open + 8, land - 4, "ground"], [land - 4, Infinity, "chase"],
  ];
  const out = [];
  let prev = -Infinity;
  for (const [a0, b, cam] of raw) { const a = Math.max(prev, a0); if (b - a < 0.3) continue; out.push([a, b, cam]); prev = b; }
  return (F._live = out);
};
FV.liveCamAt = function (F, t) {
  const s = FV.liveSegs(F);
  for (const g of s) if (t < g[1]) return g[2];
  return s[s.length - 1][2];
};

// ---------------------------------------------------------------- timeline
// Auto slow-mo: speed factors by flight phase, multiplied by the user speed.
FV.autoFactor = function (F, x) {
  const e = F.ev;
  const zones = [
    [e.launch - 0.6, (e.burnout ?? 1.5) + 0.6, 0.1],
    [e.sep != null ? e.sep - 0.4 : NaN, e.shock + 0.9, 0.15],
    [e.apogee - 1.2, e.apogee + 0.8, 0.4],
    [e.landing != null ? e.landing - 0.6 : NaN, e.landing + 1.5, 0.4],
  ];
  for (const [a, b, f] of zones) if (x >= a && x <= b) return f;
  if (x < e.launch) return 1;
  if (e.landing != null && x > e.landing) return 8;
  if (x > e.apogee) return 4;
  return 1;
};

FV.Timeline = class {
  constructor() { this.t = 0; this.cur = 1; this.speed = 1; this.auto = false; this.reel = false; }
  target(F) { return this.speed * (this.auto ? FV.autoFactor(F, this.t) : 1); }
  reset(F) { this.cur = this.target(F); }
  // Advance by dtReal seconds of wall (or video) time; speed changes ease over ~0.2 s.
  advance(F, dtReal) {
    const tg = this.target(F);
    this.cur += (tg - this.cur) * Math.min(1, dtReal / 0.2);
    this.t += dtReal * this.cur;
    return this.t;
  }
};

FV.fmtT = (x) => (x < 0 ? "T−" : "T+") + Math.abs(x).toFixed(3) + " s";
