// Rockets built from a description instead of by hand: the two-stage rocket in Settings, and any design
// read from an OpenRocket file (ork.js).
//
// A description is { name, stages: [upper, ..., lowest] } in metres. A stage is
//   { segs: [{ kind: "nose" | "tube" | "cone", len, r0, r1, shape, param, mat }], from the top down,
//     fins: [{ n, at, r, root, tip, sweep, span, th, rot, plan, mat }], at: from the stage's top to the root's
//       leading edge; plan(s): [leading, trailing] edge behind the root's leading edge, at share s of the span,
//     rail: [{ at, angle }] }
// mat: { color, metal, rough }.
"use strict";

FV.stageLen = (st) => st.segs.reduce((s, g) => s + g.len, 0);
FV.stageR = (st) => Math.max(...st.segs.map((g) => Math.max(g.r0, g.r1)));

// A generic two-stage rocket, 3 inch on 4 inch tube, about 3.8 m tall.
FV.TWO_STAGE = (() => {
  const white = { color: 0xf1f1ee }, dark = { color: 0x24262a, rough: 0.4 }, orange = { color: 0xe8641b }, alu = { color: 0xc6cbd0, metal: 0.9, rough: 0.28 };
  return {
    name: "Two stage",
    stages: [
      { segs: [{ kind: "nose", len: 0.05, r0: 0, r1: 0.0075, shape: "conical", mat: alu }, { kind: "cone", len: 0.5, r0: 0.0075, r1: 0.038, shape: "ogive", mat: orange },
        { kind: "tube", len: 0.4, r0: 0.038, r1: 0.038, mat: white }, { kind: "tube", len: 0.03, r0: 0.0384, r1: 0.0384, mat: orange }, { kind: "tube", len: 0.87, r0: 0.038, r1: 0.038, mat: white }],
        fins: [{ n: 4, at: 1.62, r: 0.038, root: 0.21, tip: 0.06, sweep: 0.15, span: 0.085, th: 0.0085, mat: orange }], rail: [] },
      { segs: [{ kind: "cone", len: 0.2, r0: 0.038, r1: 0.05, shape: "conical", mat: dark }, { kind: "tube", len: 0.35, r0: 0.05, r1: 0.05, mat: white }, { kind: "tube", len: 0.03, r0: 0.0505, r1: 0.0505, mat: orange }, { kind: "tube", len: 1.3, r0: 0.05, r1: 0.05, mat: white }],
        fins: [{ n: 4, at: 1.57, r: 0.05, root: 0.29, tip: 0.12, sweep: 0.17, span: 0.12, th: 0.01, mat: orange }], rail: [{ at: 0.62, angle: 45 }, { at: 1.48, angle: 45 }] },
    ],
  };
})();

// The radius of a nose or a shaped transition at share x (0 at the narrow end, 1 at the wide one).
FV.noseRadius = function (shape, x, len, r0, r1, param) {
  const R = r1 - r0, k = Math.max(0, Math.min(1, x));
  switch (shape) {
    case "ogive": { const rho = (R * R + len * len) / (2 * R); return r0 + Math.sqrt(Math.max(0, rho * rho - (len * (1 - k)) ** 2)) + R - rho; }
    case "ellipsoid": return r0 + R * Math.sqrt(k * (2 - k));
    case "power": return r0 + R * Math.pow(k, param ?? 0.5);
    case "parabolic": { const p = param ?? 1; return r0 + (R * (2 * k - p * k * k)) / (2 - p); }
    case "haack": { const a = Math.acos(1 - 2 * k), c = param ?? 0; return r0 + R * Math.sqrt(Math.max(0, (a - Math.sin(2 * a) / 2 + c * Math.sin(a) ** 3) / Math.PI)); }
    default: return r0 + R * k;
  }
};

// The radius of a part d metres below its top.
FV.segR = function (g, d) {
  if (g.src) return FV.segR(g.src, g.off + d); // a piece cut from a longer part
  if (g.kind === "tube") return g.r0;
  const grow = g.r1 >= g.r0, a = Math.min(g.r0, g.r1), b = Math.max(g.r0, g.r1), x = grow ? d / g.len : 1 - d / g.len;
  // A clipped transition is the wide end of a whole nose, cut off where it is as wide as the narrow end (c
  // metres from the missing tip).
  if (g.clip && a > 0 && b > a) {
    if (g.c == null) {
      let lo = 0, hi = g.len;
      const at = (c) => FV.noseRadius(g.shape, c / (c + g.len), c + g.len, 0, b, g.param);
      while (at(hi) < a && hi < 1e4 * g.len) hi *= 2;
      for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (at(m) < a) lo = m; else hi = m; }
      g.c = hi;
    }
    return FV.noseRadius(g.shape, (g.c + x * g.len) / (g.c + g.len), g.c + g.len, 0, b, g.param);
  }
  return FV.noseRadius(g.shape, x, g.len, a, b, g.param);
};
// The radius of a whole stage d metres below its top.
FV.stageRAt = function (st, d) {
  for (const g of st.segs) { if (d <= g.len) return FV.segR(g, d); d -= g.len; }
  return st.segs[st.segs.length - 1].r1;
};

// drops: how many times the flight drops a stage. Each drop takes the lowest stage left; a rocket with more
// stages than that loses the rest with the last drop.
FV.Scene.prototype.buildStack = function (spec, drops = 1) {
  const mm = 0.001, top = spec.stages[0], lower = spec.stages.slice(1);
  const L = FV.stageLen(top), R = FV.stageR(top), half = L / 2;
  const hi = new THREE.Group(), lo = new THREE.Group();
  const mats = new Map();
  const mat = (m, fin) => {
    const c = m || { color: fin ? 0xc8262c : 0xf1f1ee }, key = JSON.stringify(c) + fin;
    if (!mats.has(key)) mats.set(key, weathered(new THREE.MeshPhysicalMaterial({ color: c.color, metalness: c.metal || 0, roughness: c.rough ?? 0.36, clearcoat: c.metal ? 0.2 : 0.7, clearcoatRoughness: 0.2 }), { dust: 0, grime: fin ? 0.28 : 0.14, scratch: fin ? 0.12 : 0.06, scale: 12 }));
    return mats.get(key);
  };
  const add = (g, geo, m, y = 0) => { const o = new THREE.Mesh(geo, m); o.position.y = y; g.add(o); return o; };

  // Where the upper stage comes apart: the joint between two parts nearest 40% of the way down, or a cut
  // through a long tube there.
  let segs = [], y = 0;
  for (const g of top.segs) { segs.push({ ...g, y }); y += g.len; }
  const want = 0.4 * L, ends = segs.map((g) => g.y + g.len).filter((e) => e > 0.22 * L && e < 0.62 * L);
  let joint = ends.length ? ends.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a)) : want;
  if (!ends.length) {
    segs = segs.flatMap((g) => {
      if (!(g.y < joint && g.y + g.len > joint)) return [g];
      const rm = FV.segR(g, joint - g.y);
      return [{ ...g, len: joint - g.y, r1: rm, src: g, off: 0 }, { ...g, kind: g.kind === "nose" ? "cone" : g.kind, y: joint, len: g.y + g.len - joint, r0: rm, src: g, off: joint - g.y }];
    });
  }
  // A part as a turned surface. f0: how far down the stage frame's zero it starts; Y of its top.
  const part = (grp, g, Y) => {
    const pts = [], n = g.kind === "tube" ? 1 : 40;
    for (let i = 0; i <= n; i++) {
      const d = (i / n) * g.len;
      pts.push(new THREE.Vector2(Math.max(1e-5, FV.segR(g, d)), Y - d));
    }
    pts.reverse(); // bottom to top: faces outwards
    add(grp, new THREE.LatheGeometry(pts, 128), mat(g.mat));
    // Its two ends, closed: where the next part is a little narrower, you would see inside through the step.
    for (const [r, y, way] of [[g.r0, Y, -1], [g.r1, Y - g.len, 1]]) if (r > 0.002) add(grp, new THREE.RingGeometry(r * 0.85, r, 128).rotateX((way * Math.PI) / 2), mat(g.mat), y);
  };
  const fins = (grp, st, Ytop) => {
    for (const f of st.fins) {
      const ft = Math.max(f.th, 0.0025), fy = Ytop - f.at - f.root, dim = { x0: f.r * 0.9, root: f.root, tip: f.tip, span: f.span + f.r * 0.1, sweep: f.sweep, plan: f.plan, fy, ft };
      const geo = FV.finGeometry(dim), fil = FV.filletGeometry({ R: f.r, rf: Math.min(f.r * 0.42, f.span * 0.25), ...dim }), m = mat(f.mat, true);
      for (let i = 0; i < f.n; i++) { const g = new THREE.Group(); g.rotation.y = (i / f.n) * Math.PI * 2 + (f.rot || 0); g.add(new THREE.Mesh(geo, m), new THREE.Mesh(fil, m)); grp.add(g); }
    }
  };
  for (const g of segs) part(g.y + g.len / 2 < joint ? hi : lo, g, half - g.y);
  fins(lo, top, half);

  // Inside, seen when it comes apart: tube walls, bulkheads and eyebolts, and the coupler.
  const inner = new THREE.MeshStandardMaterial({ color: 0x8c7b62, roughness: 0.9, side: THREE.BackSide }), metal = new THREE.MeshStandardMaterial({ color: 0xb8bec6, metalness: 0.85, roughness: 0.3 });
  const wood = new THREE.MeshStandardMaterial({ color: 0xa88a62, roughness: 0.85 }), yj = half - joint;
  const rj = (segs.find((g) => Math.abs(g.y - joint) < 1e-6) || { r0: R }).r0, cl = Math.min(0.12, joint * 0.3);
  add(lo, new THREE.CylinderGeometry(rj * 0.985, rj * 0.985, 0.2, 48, 1, true), inner, yj - 0.1);
  add(lo, new THREE.CylinderGeometry(rj * 0.97, rj * 0.97, 6 * mm, 48), wood, yj - 0.16);
  add(lo, new THREE.TorusGeometry(rj * 0.18, rj * 0.035, 8, 20), metal, yj - 0.16 + rj * 0.2);
  add(hi, new THREE.CylinderGeometry(rj * 0.955, rj * 0.955, cl, 48, 1, true), new THREE.MeshStandardMaterial({ color: 0xc9b48c, roughness: 0.8 }), yj - cl / 2 + 0.01);
  add(hi, new THREE.CylinderGeometry(rj * 0.95, rj * 0.95, 6 * mm, 48), wood, yj - cl + 0.013);
  add(hi, new THREE.TorusGeometry(rj * 0.18, rj * 0.035, 8, 20), metal, yj - cl + 0.01 - rj * 0.2);
  this.eyes = { lo: yj - 0.16 + rj * 0.38, hi: yj - cl + 0.01 - rj * 0.38, r: rj * 0.95 };
  lo.add(FV.cordKnot(rj, this.eyes.lo)); hi.add(FV.cordKnot(rj, this.eyes.hi));

  // Motor end of a stage: a closure, the casing and a nozzle.
  const motorEnd = (grp, Y, r) => {
    add(grp, new THREE.CylinderGeometry(r * 0.97, r * 0.97, 3 * mm, 48), new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.6 }), Y + 1.5 * mm);
    add(grp, new THREE.CylinderGeometry(r * 0.72, r * 0.72, 12 * mm, 40), new THREE.MeshPhysicalMaterial({ color: 0x18191b, metalness: 0.6, roughness: 0.35, clearcoat: 0.5 }), Y - 5 * mm);
    const nz = new THREE.MeshStandardMaterial({ color: 0x5b4c40, roughness: 0.95, emissive: 0xff5a10, emissiveIntensity: 0 });
    add(grp, new THREE.LatheGeometry([new THREE.Vector2(r * 0.12, -4 * mm), new THREE.Vector2(r * 0.42, -14 * mm), new THREE.Vector2(r * 0.6, -14 * mm), new THREE.Vector2(r * 0.6, -8 * mm)], 40), nz, Y);
    return nz;
  };
  const tailR = (st) => st.segs[st.segs.length - 1].r1;
  this.flames = [];
  this.nozzleMats = [motorEnd(lo, -half, Math.max(0.006, tailR(top)))];
  this.addFlame(lo, Math.max(0.006, tailR(top)), -half);

  // The boosters, lowest first, in the same frame, hanging under the upper stage until each is dropped.
  const n = Math.min(lower.length, Math.max(1, drops)), first = lower.length - n + 1; // (stages in the uppermost booster)
  let Y = -half;
  this.boosters = [];
  for (let k = 0; k < n; k++) {
    const group = k ? [lower[first + k - 1]] : lower.slice(0, first), bo = new THREE.Group(), y1 = Y, st = group[0];
    for (const s of group) {
      let y0 = Y;
      for (const g of s.segs) { part(bo, g, y0); y0 -= g.len; }
      fins(bo, s, Y);
      Y = y0;
    }
    // Its open front end, where the motor above sat: the tube's rim and inner wall down to a bulkhead with an
    // eyebolt and two threaded rods.
    const rOut = (at) => FV.stageRAt(st, at), depth = Math.min(0.14, 0.5 * FV.stageLen(st)), wall = 0.06 * rOut(0) + 0.001, yb = y1 - depth, rb = rOut(depth) - wall, pts = [];
    for (let i = 0; i <= 12; i++) pts.push(new THREE.Vector2(Math.max(0.002, rOut((depth * i) / 12) - wall), y1 - (depth * i) / 12));
    const skin = inner.clone(); skin.side = THREE.DoubleSide; skin.color.set(0x6f6250);
    add(bo, new THREE.LatheGeometry(pts, 64), skin);
    add(bo, new THREE.RingGeometry(rOut(0) - wall, rOut(0), 64).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xa89a82, roughness: 0.8 }), y1 - 0.0002);
    add(bo, new THREE.CylinderGeometry(rb, rb, 6 * mm, 48), wood, yb);
    add(bo, new THREE.TorusGeometry(rb * 0.2, rb * 0.045, 10, 24), metal, yb + rb * 0.24);
    const eye = { eye: yb + rb * 0.44, top: y1, r: rOut(0) - wall };
    bo.add(FV.cordKnot(rb, eye.eye));
    for (const sx of [-1, 1]) { const rod = add(bo, new THREE.CylinderGeometry(rb * 0.06, rb * 0.06, 14 * mm, 10), metal, yb + 8 * mm); rod.position.x = sx * rb * 0.55; }
    const r = Math.max(0.006, tailR(group[group.length - 1]));
    this.nozzleMats.unshift(motorEnd(bo, Y, r));
    this.addFlame(bo, r, Y);
    this.boosters.unshift({ obj: bo, len: y1 - Y, mid: (y1 + Y) / 2, eye });
  }
  this.flames.reverse(); // lowest first, like the nozzles
  const BL = -half - Y;

  // Rail buttons, between two fins of the lowest stage, where each stage of the design has them, each on the
  // section it is on. None in the design: two on the lowest stage, below the joint.
  const last = lower.length ? lower[lower.length - 1] : top, f0 = last.fins[0], Rl = Math.max(...(lower.length ? lower : [top]).map(FV.stageR)), Ltot = L + BL;
  const lugA = f0 ? Math.PI / f0.n + (f0.rot || 0) : 0, lugDir = new THREE.Vector3(Math.cos(lugA), 0, -Math.sin(lugA));
  if (Ltot > 0.9) {
    const btn = new THREE.LatheGeometry([[0.001, 0], [5, 0], [5, 2], [3.5, 2.6], [3.5, 5], [8, 5.2], [8, 7.5], [0.001, 7.6]].map(([a, b]) => new THREE.Vector2(a * mm, b * mm)), 24).rotateZ(-Math.PI / 2), bm = new THREE.MeshPhysicalMaterial({ color: 0x1b1c1e, roughness: 0.35, clearcoat: 0.4 });
    const any = spec.stages.some((st) => st.rail?.length), low = f0 ? f0.at - 0.04 : FV.stageLen(last) * 0.85;
    let ytop = half;
    spec.stages.forEach((st, i) => {
      const ats = any ? (st.rail || []).map((b) => b.at) : st === last ? [lower.length ? FV.stageLen(last) * 0.4 : Math.max(L * 0.4, Math.min(joint + 0.08, low)), low] : [];
      for (const at of ats) {
        const m = new THREE.Mesh(btn, bm), grp = i ? this.boosters[Math.max(0, Math.min(n - 1, lower.length - i))].obj : at < joint ? hi : lo;
        m.position.copy(lugDir).multiplyScalar(FV.stageRAt(st, at) - 0.5 * mm).setY(ytop - at); m.rotation.y = lugA;
        grp.add(m);
      }
      ytop -= FV.stageLen(st);
    });
  }

  // Onboard camera fairing, above the joint, over a gap between the upper stage's fins.
  const ftop = top.fins[0], camA = ftop ? (3 * Math.PI) / ftop.n + (ftop.rot || 0) : 1, out = new THREE.Vector3(Math.cos(camA), 0, -Math.sin(camA)), camY = yj + Math.min(0.12, joint * 0.16);
  const fr = rj * 0.3, fl = rj * 2.2, pod = new THREE.Group(), shell = new THREE.MeshPhysicalMaterial({ color: 0x1d2024, roughness: 0.35, clearcoat: 0.6 });
  add(pod, new THREE.SphereGeometry(fr, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, (fl * 0.55) / fr, 1), shell, fl * 0.2);
  add(pod, new THREE.CylinderGeometry(fr, fr, fl * 0.4, 24), shell);
  pod.position.copy(out).multiplyScalar(rj - fr * 0.1).setY(camY); pod.rotation.y = camA;
  hi.add(pod);

  for (const g of [lo, hi, ...this.boosters.map((b) => b.obj)]) g.traverse((o) => { if (o.isMesh && !o.userData.noShadow && o.material.transparent !== true) { o.castShadow = true; o.receiveShadow = true; } });
  this.rocket = hi; this.lower = lo;
  this.world.add(hi, lo, ...this.boosters.map((b) => b.obj));
  this.tabs = []; this.bumpMats = []; this.lugDir = lugDir;
  Object.assign(this, { R: Math.max(R, Rl), L, Lall: Ltot, BL, tailToCg: half, noseToCg: half, sepY: yj, upC: (half + yj) / 2, upHalf: joint / 2, lowC: (yj - half) / 2,
    chuteK: Math.min(2.4, Math.max(1, L / 0.61)), finSpan: ftop ? ftop.span : 0.04 });
  const po = Math.max(2.6 * mm, rj * 0.9);
  this.camMount = { p: out.clone().multiplyScalar(rj + po).setY(camY - fl * 0.25), out };
  this.buildPad(Rl);
};

// Each spent booster on its own. It has no data in a log, so its path is made up. Until the next motor lights
// it slides back from what is above it, slowly at first: both are coasting and slow down almost alike. After
// that it flies on with the speed it had, starts to tumble, comes over the top and drifts down under its own
// parachute.
FV.boosterGap = (s) => 0.5 * s + 1.3 * s * s; // metres behind, s seconds after separation
FV.Scene.prototype.planBoosters = function () {
  this.boosters.forEach((b, j) => {
    b.path = null; b.drop = this.drops[j] ?? null;
    // What is still attached below the upper stage once this one is gone.
    b.above = this.boosters.slice(j + 1).reduce((s, x) => s + x.len, 0);
  });
  this.boosters.forEach((b, j) => {
    if (b.drop == null) return;
    const F = this.F, t0 = b.drop, next = this.boosters[j + 1]?.drop ?? Infinity, burn = FV.nextBurn(this.burns, t0), dt = 1 / 30, W = this.env.wind;
    const lit = (b.lit = Math.min(next, Math.max(t0, burn ? burn[0] : t0 + 2)));
    // The camera frames both for a moment, then follows the upper stage, however long the coast to the next motor
    // is. It is done with this booster before the next one goes.
    b.look = Math.min(lit, t0 + 0.8);
    b.ease = Math.max(0.05, Math.min(0.8, next - b.look - 0.1));
    // The middle of the booster while it slides back: where it would be still attached, less the gap.
    const near = (t) => { const P = this.pose(FV.sample(F, t)); return P.pos.addScaledVector(P.axis, -this.tailToCg - b.above - b.len / 2 - FV.boosterGap(t - t0)); };
    const pos = [], n0 = Math.ceil((lit - t0) / dt);
    let p = near(t0);
    for (let k = 0; k <= n0; k++) { p = near(t0 + k * dt); pos.push(p.x, p.y, p.z); }
    const e = 0.1, v = near(t0 + n0 * dt).sub(near(t0 + n0 * dt - e)).divideScalar(e), axis = this.pose(FV.sample(F, t0)).axis;
    let open = null, n = n0;
    for (; n < 60000; n++) {
      if (open == null && v.y < 0) open = n * dt + 1;
      const s = (n - n0) * dt, chute = open != null && n * dt > open, air = Math.exp(-Math.max(0, p.y) / 8500);
      const k = (chute ? 0.055 : 0.0002 + 0.0009 * Math.min(1, s / 5)) * air, sp = v.length(); // more drag as it turns sideways
      v.y -= FV.G * dt; v.multiplyScalar(1 / (1 + k * sp * dt)); // implicit drag: stable when the parachute snaps open
      if (chute) { v.x += (W.x * 2 - v.x) * 0.5 * dt; v.z += (W.z * 2 - v.z) * 0.5 * dt; }
      p.addScaledVector(v, dt);
      pos.push(p.x, p.y, p.z);
      if (p.y < this.env.groundY(p.x, p.z) + this.R) break;
    }
    b.path = { t0, dt, lit: lit - t0, pos: new Float32Array(pos), n: pos.length / 3 - 1, open: open ?? Infinity, axis: axis.clone(), q: this.toThreeQuat(FV.viewQuat(F, t0)) };
  });
};

// Just after a booster drops, the chase camera frames both: how much (0 to 1), how far below the upper stage's
// middle to look, how far to step back, and the length in the picture.
FV.Scene.prototype.stackView = function (t) {
  if (!this.BL) return { k: 0, down: 0, back: 0, len: this.L };
  const b = this.boosters.filter((x) => x.path && t > x.drop).pop();
  if (!b) return { k: 1, down: this.BL / 2, back: 0, len: this.Lall };
  const ease = (x) => { const u = Math.min(1, Math.max(0, x)); return u * u * (3 - 2 * u); };
  const k = 1 - ease((t - b.look) / b.ease), behind = b.above + k * (b.len + FV.boosterGap(Math.min(t, b.lit) - b.drop));
  return { k, down: behind / 2, back: 0.45 * k * ease((t - b.drop) / 1.1), len: this.L + b.above + k * b.len };
};

FV.Scene.prototype.updateBoosters = function (t) {
  const ease = (x) => { const w = Math.min(1, Math.max(0, x)); return w * w * (3 - 2 * w); }, up = new THREE.Vector3(0, 1, 0);
  for (const B of this.boosters) {
    const b = B.obj, bp = B.path, ch = B.chute;
    if (!bp || t < bp.t0) { b.visible = true; b.position.copy(this.lower.position); b.quaternion.copy(this.lower.quaternion); ch.visible = B.cord.visible = false; continue; }
    const u = Math.min(bp.n - 0.001, (t - bp.t0) / bp.dt), i = Math.max(0, Math.floor(u)), f = u - i, j = Math.min(bp.n, i + 1), at = (k) => bp.pos[3 * i + k] + (bp.pos[3 * j + k] - bp.pos[3 * i + k]) * f;
    const c = new THREE.Vector3(at(0), at(1), at(2)), s = t - bp.t0, landed = u >= bp.n - 0.01;
    // Far away it is less than a pixel.
    b.visible = c.distanceTo(this.camera.position) < 4000;
    const side = new THREE.Vector3(0.6, 0.1, 0.8).cross(bp.axis).normalize();
    const tumble = new THREE.Quaternion().setFromAxisAngle(side, 0.02 * Math.min(s, 3) + 0.8 * (() => { const x = Math.max(0, s - bp.lit); return x - 1.5 + 1.5 * Math.exp(-x / 1.5); })()).multiply(bp.q);
    const hang = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.1 * Math.sin(1.9 * t), 0.2 * t, 0.08 * Math.sin(1.5 * t + 1), "YXZ"));
    const q = tumble.slerp(hang, ease((s - bp.open) / 1.5));
    if (landed) { q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2); c.y = this.env.groundY(c.x, c.z) + this.R; }
    b.quaternion.copy(q);
    b.position.copy(c).sub(new THREE.Vector3(0, B.mid, 0).applyQuaternion(q));
    ch.visible = B.cord.visible = b.visible && s > bp.open && !landed;
    if (!ch.visible) continue;
    const k = 0.15 + 0.85 * ease((s - bp.open) / 0.9), head = c.clone().add(new THREE.Vector3(0, B.len / 2, 0).applyQuaternion(q));
    ch.position.copy(head).addScaledVector(up, 0.5);
    ch.scale.set(k, 0.4 + 0.6 * k, k);
    // Its cord, from the eyebolt inside the booster's front end.
    const E = B.eye, pts = [...this.cordOut(b.position, q, 1, E.eye, E.top, E.r, ch.position), ch.position];
    for (let i = 0; i < 2; i++) this.strand(B.cord.children[i], pts[i], pts[i + 1], 0.0014);
  }
};

// Each booster's parachute: canopy and lines as one piece, and the cord down to the booster.
FV.Scene.prototype.buildBoosterChutes = function () {
  if (!this.boosters.length) return;
  const m = this.canopy.material.clone(), r = this.Rc * 1.1, h = 1.3 * r * 2, line = new THREE.MeshStandardMaterial({ color: 0xece6d8, roughness: 0.7 }), unit = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true).translate(0, 0.5, 0);
  const cm = new THREE.MeshStandardMaterial({ color: 0xe8b830, roughness: 0.6 });
  m.color.set(0xffb070);
  for (const b of this.boosters) {
    const g = (b.chute = new THREE.Group()), c = new THREE.Mesh(this.drogueCanopy.geometry, m); c.scale.setScalar(1.1); c.position.y = h; c.castShadow = true; g.add(c);
    for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2, s = new THREE.Mesh(unit, line); this.strand(s, new THREE.Vector3(0, 0, 0), new THREE.Vector3(Math.cos(a) * r, h, Math.sin(a) * r), 0.0006); g.add(s); }
    b.cord = new THREE.Group(); b.cord.add(new THREE.Mesh(unit, cm), new THREE.Mesh(unit, cm));
    g.visible = b.cord.visible = false;
    this.world.add(g, b.cord);
  }
};
