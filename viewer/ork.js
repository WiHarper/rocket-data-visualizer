// OpenRocket files (.ork): the rocket's shape, for the 3D model, and its saved simulations, as flights.
// An .ork file is XML, usually inside a zip (sometimes gzip, or plain). Everything in it is SI.
"use strict";

FV.Ork = (() => {
  const kids = (e, tag) => (e ? [...e.children].filter((c) => !tag || c.tagName === tag) : []);
  const kid = (e, tag) => kids(e, tag)[0];
  const text = (e, tag) => kid(e, tag)?.textContent.trim() ?? null;
  // "auto 0.027" and "0.027" alike; null for a bare "auto".
  const num = (s) => { const m = s == null ? null : String(s).match(/-?\d*\.?\d+(?:[eE][-+]?\d+)?(?!.*\d)/); return m ? +m[0] : null; };
  const val = (e, tag, d = 0) => num(text(e, tag)) ?? d;

  async function inflate(bytes, how) {
    if (typeof DecompressionStream === "undefined") throw new Error("This browser can't unpack .ork files. Try a current Chrome, Edge or Firefox.");
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream(how))).arrayBuffer());
  }
  // File -> XML document.
  async function read(file) {
    let b = new Uint8Array(await file.arrayBuffer());
    const bad = () => new Error(`${file.name} isn't an OpenRocket file, or it is damaged.`);
    if (b[0] === 0x50 && b[1] === 0x4b) {
      // Zip: the directory at the end says where the design is and how it is packed.
      const v = new DataView(b.buffer);
      let end = b.length - 22;
      while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
      if (end < 0) throw bad();
      let p = v.getUint32(end + 16, true), pick = null;
      for (let i = v.getUint16(end + 10, true); i > 0 && v.getUint32(p, true) === 0x02014b50; i--) {
        const nl = v.getUint16(p + 28, true), name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nl));
        if (/\.(ork|xml)$/i.test(name) && !pick) pick = { how: v.getUint16(p + 10, true), size: v.getUint32(p + 20, true), at: v.getUint32(p + 42, true) };
        p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
      }
      if (!pick) throw bad();
      const from = pick.at + 30 + v.getUint16(pick.at + 26, true) + v.getUint16(pick.at + 28, true), raw = b.subarray(from, from + pick.size);
      b = pick.how === 0 ? raw : await inflate(raw, "deflate-raw");
    } else if (b[0] === 0x1f && b[1] === 0x8b) b = await inflate(b, "gzip");
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(b), "application/xml");
    if (doc.querySelector("parsererror") || doc.documentElement.tagName !== "openrocket") throw bad();
    return doc;
  }

  // ------------------------------------------------------------------ shape
  // Colour: the part's own paint if it has one, else from what it is made of.
  function finish(e, part) {
    const p = kid(kid(e, "appearance"), "paint");
    if (p) return { color: (+p.getAttribute("red") << 16) | (+p.getAttribute("green") << 8) | +p.getAttribute("blue"), rough: 0.6 - 0.4 * val(kid(e, "appearance"), "shine", 0.5) };
    const m = (text(e, "material") || "").toLowerCase();
    if (/carbon/.test(m)) return { color: 0x26282c, rough: 0.35 };
    if (/steel|alumin|titan|brass/.test(m)) return { color: 0xc3c8ce, metal: 0.9, rough: 0.3 };
    return { color: part === "tube" ? 0xf1f1ee : part === "nose" ? 0xc8262c : 0xc8262c };
  }
  // Where a part sits in its parent, measured from the parent's top.
  function place(e, len, parentLen) {
    const o = kid(e, "axialoffset") || kid(e, "position"), how = o?.getAttribute("method") || o?.getAttribute("type") || "bottom", x = num(o?.textContent) ?? 0;
    return how === "top" ? x : how === "middle" ? (parentLen - len) / 2 + x : how === "bottom" ? parentLen - len + x : x;
  }
  function fin(e, seg) {
    const tag = e.tagName, n = Math.max(1, Math.round(val(e, "fincount", val(e, "instancecount", 3)))), rot = (val(e, "angleoffset", val(e, "rotation", 0)) * Math.PI) / 180;
    const f = { n, rot, th: Math.max(0.0015, val(e, "thickness", 0.003)), mat: finish(e, "fin") };
    if (tag === "trapezoidfinset") Object.assign(f, { root: val(e, "rootchord"), tip: val(e, "tipchord"), sweep: val(e, "sweeplength"), span: val(e, "height") });
    else if (tag === "ellipticalfinset") {
      const c = val(e, "rootchord");
      Object.assign(f, { root: c, tip: 0.1 * c, sweep: 0.45 * c, span: val(e, "height"), plan: (s) => { const h = (c / 2) * Math.sqrt(Math.max(0.0004, 1 - s * s)); return [c / 2 - h, c / 2 + h]; } });
    } else if (tag === "freeformfinset") {
      // Points along the edge: x behind the root's leading edge, y out from the body.
      const P = kids(kid(e, "finpoints"), "point").map((p) => [+p.getAttribute("x"), +p.getAttribute("y")]);
      if (P.length < 3) return null;
      const root = P[P.length - 1][0], span = Math.max(...P.map((p) => p[1]));
      const cut = (s) => {
        const y = Math.min(0.999, Math.max(0.001, s)) * span, xs = [];
        for (let i = 1; i < P.length; i++) { const [a, b] = [P[i - 1], P[i]]; if ((a[1] - y) * (b[1] - y) <= 0 && a[1] !== b[1]) xs.push(a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1])); }
        return xs.length > 1 ? [Math.min(...xs), Math.max(...xs)] : [0, root];
      };
      const t = cut(1);
      Object.assign(f, { root, tip: t[1] - t[0], sweep: t[0], span, plan: cut });
    } else return null;
    if (!(f.root > 0 && f.span > 0)) return null;
    f.r = seg.r1; f.at = seg.y + place(e, f.root, seg.len);
    return f;
  }
  // The design as a description for FV.Scene.buildStack; notes: what was left out.
  function design(doc) {
    const rocket = doc.querySelector("openrocket > rocket"), notes = [], stages = [];
    let r = 0;
    for (const s of kids(kid(rocket, "subcomponents"), "stage")) {
      const segs = [], fins = [], rail = [];
      let y = 0;
      const list = kids(kid(s, "subcomponents"));
      list.forEach((e, i) => {
        const tag = e.tagName, len = val(e, "length");
        if (!/^(nosecone|bodytube|transition)$/.test(tag) || !(len > 0)) return;
        // Automatic radii take the neighbour's: the one above, or the next one down that says.
        const below = () => { for (const n of list.slice(i + 1)) { const v = num(text(n, "radius")) ?? num(text(n, "foreradius")); if (v) return v; } return r || 0.02; };
        const seg = tag === "bodytube" ? { kind: "tube", r0: num(text(e, "radius")) ?? (r || below()) }
          : tag === "nosecone" ? { kind: "nose", r0: 0, r1: num(text(e, "aftradius")) ?? below() } : { kind: "cone", r0: num(text(e, "foreradius")) ?? r, r1: num(text(e, "aftradius")) ?? below() };
        if (tag === "bodytube") seg.r1 = seg.r0;
        Object.assign(seg, { len, y, shape: text(e, "shape") || "ogive", clip: text(e, "shapeclipped") === "true", param: num(text(e, "shapeparameter")) ?? undefined, mat: finish(e, tag === "bodytube" ? "tube" : "nose") });
        if (seg.shape === "ogive" && (seg.param ?? 1) < 0.5) seg.shape = "conical";
        segs.push(seg);
        for (const c of kids(kid(e, "subcomponents"))) {
          if (/finset$/.test(c.tagName)) { const f = fin(c, seg); if (f) fins.push(f); else if (c.tagName === "tubefinset") notes.push("Tube fins aren't drawn."); }
          else if (c.tagName === "railbutton" || c.tagName === "launchlug") {
            const k = Math.max(1, val(c, "instancecount", 1)), sep = val(c, "instanceseparation", 0);
            for (let j = 0; j < k; j++) rail.push({ at: y + place(c, 0, len) + j * sep });
          } else if (/podset|parallelstage|boosterset/.test(c.tagName)) notes.push("Pods and side boosters aren't drawn.");
        }
        y += len; r = seg.r1;
      });
      if (segs.length) stages.push({ name: text(s, "name"), segs, fins, rail: rail.filter((b) => b.at > 0 && b.at < y) });
    }
    if (!stages.length) throw new Error("There is no rocket in that .ork file.");
    return { name: text(rocket, "name") || "Rocket", stages, notes: [...new Set(notes)] };
  }

  // ------------------------------------------------------------------ simulations
  // Every simulation, with its stored curves if the file has them.
  function sims(doc) {
    return [...doc.querySelectorAll("openrocket > simulations > simulation")].map((s) => {
      const d = kid(s, "flightdata"), b = kid(d, "databranch"), a = (k) => num(d?.getAttribute(k));
      return { name: text(s, "name") || "Simulation", branch: b && kids(b, "datapoint").length > 20 ? b : null, apogee: a("maxaltitude"), accel: a("maxacceleration") };
    });
  }
  // One simulation as a flight, in the form FV.prepare takes. There is nothing to estimate here: position and
  // attitude are the simulation's own.
  function flight(sim, name) {
    const b = sim.branch, types = b.getAttribute("types").split(","), col = {}, N = kids(b, "datapoint"), G = FV.G;
    // Column names: as OpenRocket 24.12 and earlier write them, then as 26.11 does.
    const want = { t: ["Time", "time"], alt: ["Altitude", "altitude"], vz: ["Vertical velocity", "velocity_z"], az: ["Vertical acceleration", "acceleration_z"], al: ["Lateral acceleration", "acceleration_xy"], at: ["Total acceleration", "acceleration_total"],
      x: ["Position East of launch", "position_x"], y: ["Position North of launch", "position_y"], el: ["Vertical orientation (zenith)", "orientation_theta"], hd: ["Lateral orientation (azimuth)", "orientation_phi"],
      roll: ["Roll rate", "Roll rate (Z)", "roll_rate"], thrust: ["Thrust", "thrust_force"], drag: ["Drag force", "drag_force"], mass: ["Mass", "mass"] };
    const idx = Object.fromEntries(Object.entries(want).map(([k, names]) => [k, types.findIndex((n) => names.includes(n.trim()))]));
    if (idx.t < 0 || idx.alt < 0) throw new Error("That simulation has no altitude.");
    for (const k in idx) col[k] = [];
    let last = -Infinity;
    for (const p of N) {
      const v = p.textContent.split(","), t = +v[idx.t];
      if (!(t > last) || !Number.isFinite(+v[idx.alt])) continue;
      last = t;
      for (const k in idx) { const q = idx[k] < 0 ? NaN : +v[idx[k]]; col[k].push(Number.isFinite(q) ? q : k === "el" && col.el.length ? col.el[col.el.length - 1] : idx[k] < 0 ? NaN : 0); }
    }
    // T+0 is when the first motor lights: a simulation can wait a while before that.
    const t0 = Math.min(...[...b.children].filter((e) => e.tagName === "event" && e.getAttribute("type") === "ignition").map((e) => +e.getAttribute("time"))), wait = t0 > 0.05 && t0 < 1e4 ? t0 : 0;
    if (wait) col.t = col.t.map((x) => x - wait);
    const ev = [...b.children].filter((e) => e.tagName === "event").map((e) => ({ t: +e.getAttribute("time") - wait, k: e.getAttribute("type") })).sort((a, c) => a.t - c.t);
    const all = (k) => ev.filter((e) => e.k === k).map((e) => e.t), n = col.t.length, t = Float64Array.from(col.t), f32 = (f) => Float32Array.from({ length: n }, (_, i) => f(i));
    let ia = 0;
    for (let i = 0; i < n; i++) if (col.alt[i] > col.alt[ia]) ia = i;
    const tApo = t[ia], outs = all("burnout").filter((x) => x < tApo), igns = all("ignition").filter((x) => x > 0.5 && x < tApo), seps = all("stageseparation").filter((x) => x > 0.5 && x < tApo - 1);
    // The burns after the first: from each ignition to the last burnout before the next one. A motor lit while
    // another still burns makes that burn longer.
    const burns = [];
    for (const x of igns) {
      const next = igns.find((z) => z > x + 0.05) ?? Infinity, prev = burns[burns.length - 1];
      const end = outs.filter((y) => y > x && y <= next).pop() ?? outs.find((y) => y > x);
      if (end == null) continue;
      if (prev && x < prev[1] - 0.05) prev[1] = Math.max(prev[1], end); else burns.push([x, end]);
    }
    const chutes = all("recoverydevicedeployment").filter((x) => x > 0.5), land = all("groundhit")[0] ?? null, open = chutes.find((x) => x >= tApo - 3) ?? null, main = chutes.filter((x) => open != null && x > open + 1)[0] ?? null;
    // What an accelerometer along the axis would read: thrust less drag on the way up, the pull of the chute after.
    const ax = f32((i) => (t[i] < (open ?? tApo) && col.mass[i] > 0 ? (col.thrust[i] - (Number.isFinite(col.drag[i]) ? col.drag[i] : 0)) / col.mass[i] : col.az[i] + G));
    const mag = f32((i) => Math.max(Math.abs(ax[i]), Math.hypot(col.az[i] + G, Number.isFinite(col.al[i]) ? col.al[i] : 0)));
    // Separation, at least 1.2 s before the second motor lights: simulations often put both at one instant,
    // which shows neither.
    const drops = (seps.length ? seps : burns.slice(0, 1).map((x) => x[0])).map((x) => {
      const out = [0, ...outs].filter((y) => y < x + 0.001).pop(), next = burns.find((y) => y[0] >= x - 0.05);
      return next ? Math.max(out + 0.2, Math.min(x, next[0] - 1.2)) : x;
    }), early = seps.length && seps[0] - drops[0] > 0.05 ? seps[0] - drops[0] : 0;
    const has = idx.el >= 0 && idx.hd >= 0, q = new Float32Array(4 * n), tilt = new Float32Array(n), spin = new Float32Array(n);
    let rollA = 0;
    for (let i = 0; i < n && has; i++) {
      // The nose's elevation and heading; hanging under a parachute, upright and swinging a little.
      const hang = open != null && t[i] > open ? Math.min(1, (t[i] - open) / 1.5) : 0, w = hang * hang * (3 - 2 * hang);
      let th = Math.PI / 2 - col.el[i], hd = col.hd[i];
      if (open != null && t[i] > open) { const j = FV.idx(t, open); th = (Math.PI / 2 - col.el[j]) * (1 - w) + w * (0.08 + 0.05 * Math.sin(1.6 * t[i])); hd = col.hd[j]; }
      if (land != null && t[i] > land - 0.05) th = Math.PI / 2;
      if (i) rollA += (Number.isFinite(col.roll[i]) ? col.roll[i] : 0) * (t[i] - t[i - 1]) * (1 - w);
      const h = th / 2, a = [Math.cos(h), -Math.sin(hd) * Math.sin(h), Math.cos(hd) * Math.sin(h), 0], r = [Math.cos(rollA / 2), 0, 0, Math.sin(rollA / 2)];
      q.set([a[0] * r[0] - a[3] * r[3], a[1] * r[0] + a[2] * r[3], a[2] * r[0] - a[1] * r[3], a[0] * r[3] + a[3] * r[0]], 4 * i);
      tilt[i] = (Math.abs(th) * 180) / Math.PI; spin[i] = ((Number.isFinite(col.roll[i]) ? col.roll[i] : 0) * (1 - w) * 180) / Math.PI;
    }
    const last1 = (a) => Math.abs(a[a.length - 1] || 0), away = idx.x >= 0 && idx.y >= 0 ? Math.hypot(last1(col.x), last1(col.y)) : 0;
    let vmax = 0, amax = 0, smax = 0;
    for (let i = 0; i < n; i++) { vmax = Math.max(vmax, col.vz[i] || 0); if (t[i] < tApo) amax = Math.max(amax, ax[i]); smax = Math.max(smax, Math.abs(spin[i])); }
    const z = new Float32Array(n), hz = Math.round(1 / Math.max(1e-3, (t[n - 1] - t[0]) / n)), D = (e, x) => ({ t: x, event: e, source: "data" });
    return {
      id: "upload", title: name, subtitle: `OpenRocket simulation, ${sim.name}`, notes: ["Simulated in OpenRocket, not measured. Position and attitude come from the simulation, up to the parachute."].concat(wait ? [`The first motor lights ${wait.toFixed(1)} s into the simulation. Times here count from then.`] : [],
        early ? [`The simulation drops ${drops.length > 1 ? "each" : "the"} booster ${burns[0] && burns[0][0] - seps[0] < 0.05 ? "as" : "just before"} the ${drops.length > 1 ? "next" : "second"} motor lights. It is shown ${early.toFixed(1)} s earlier so you can see it.`] : [],
        away > FV.GROUND ? [`The simulation lands ${Math.round(away / 1000).toLocaleString("en-US")} km from the pad, beyond the ground in the 3D view. The rocket is drawn closer in, landing about 23 km away.`] : []),
      rocket: { name, diameter_mm: 50, length_mm: 1000 }, rocket_note: "", rocket_model: "ork", t_launch_abs: 0, clip_mps2: null, vz_window_s: 0, has_gyro: has, derived_acc: false,
      stats: { ground_alt_m: 0, apogee_agl_m: col.alt[ia], t_apogee: tApo, max_axial_mps2: amax, max_mag_mps2: amax, max_vz_mps: vmax, max_spin_dps: smax, imu_hz: hz, baro_hz: hz, t_shock: open, t_ejection: null, t_main: main, t_landing: land, t_burns: burns, t_stage: drops[0] ?? null, t_stages: drops },
      validation: [], imu: { t, ax: z, ay: z, az: ax, mag, ...(has ? { q, tilt, spin, rate: f32((i) => Math.abs(spin[i])) } : {}) }, baro: { t, agl: f32((i) => col.alt[i]), vz: f32((i) => col.vz[i]) }, status: null,
      path: idx.x >= 0 && idx.y >= 0 ? { t, x: f32((i) => col.x[i]), y: f32((i) => col.y[i]) } : null,
      events: [D("launch", 0), ...outs.slice(0, 1).map((x) => D("burnout", x)), ...drops.map((x, i) => D(i ? `staging ${i + 1}` : "staging", x)), ...burns.flatMap((x, i) => [D(`ignition ${i + 2}`, x[0]), D(`burnout ${i + 2}`, x[1])]), D("apogee", tApo), ...(open != null ? [D("shock", open)] : []), ...(main != null ? [D("main", main)] : []), ...(land != null ? [D("landing", land)] : [])],
    };
  }
  return { read, design, sims, flight };
})();
