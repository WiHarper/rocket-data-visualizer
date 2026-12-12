// The country around the range: a few homesteads, parked and passing cars along the main road, a water
// tank, a radio mast and a small solar field, thinning out to about 3 km. Seen from a few hundred metres
// or more, so the shapes are simple; each kind is one merged, vertex-coloured mesh drawn as instances.
"use strict";

FV.Env.prototype.buildOutskirts = function () {
  const keep = this.seed;
  this.seed = 71993;
  const M = THREE.Matrix4, C = (h) => new THREE.Color(h), at = (x, y, z) => new M().makeTranslation(x, y, z);
  const box = (w, h, d, x, y, z, c) => ({ geo: new THREE.BoxGeometry(w, h, d), m: at(x, y, z), c });
  const cyl = (r0, r1, h, n, x, y, z, c) => ({ geo: new THREE.CylinderGeometry(r0, r1, h, n), m: at(x, y, z), c });
  // A gable roof: w along x, d across the ridge, h tall, overhanging by o.
  const gable = (w, d, h, y, c, o = 0.4) => {
    const s = new THREE.Shape(); s.moveTo(-d / 2 - o, 0); s.lineTo(d / 2 + o, 0); s.lineTo(0, h); s.closePath();
    return { geo: new THREE.ExtrudeGeometry(s, { depth: w + 2 * o, bevelEnabled: false }).rotateY(Math.PI / 2).translate(-w / 2 - o, 0, 0), m: at(0, y, 0), c };
  };
  const white = C(0xffffff), glass = C(0x1b2126), tyre = C(0x17181a), grey = C(0x9aa0a6), roof = C(0x6f5a4a), tin = C(0xb9bfc4), rust = C(0x8a5436);
  const wheels = (L, W, r) => [-1, 1].flatMap((a) => [-1, 1].map((b) => ({ geo: new THREE.CylinderGeometry(r, r, 0.22, 14).rotateX(Math.PI / 2), m: at(a * L * 0.31, r, b * (W / 2 - 0.08)), c: tyre })));
  const tapered = (w0, w1, d0, d1, h, x, y, c) => { // a cabin: narrower at the top
    const g = new THREE.BoxGeometry(w0, h, d0), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) if (p.getY(i) > 0) { p.setX(i, p.getX(i) * (w1 / w0)); p.setZ(i, p.getZ(i) * (d1 / d0)); }
    g.computeVertexNormals();
    return { geo: g, m: at(x, y, 0), c };
  };
  const kinds = {
    sedan: [tapered(4.5, 4.3, 1.8, 1.7, 0.62, 0, 0.66, white), tapered(2.5, 1.6, 1.6, 1.3, 0.55, -0.15, 1.22, glass), tapered(1.62, 1.5, 1.32, 1.2, 0.05, -0.15, 1.5, white), ...wheels(4.5, 1.8, 0.33)],
    suv: [tapered(4.7, 4.6, 1.95, 1.85, 0.8, 0, 0.82, white), tapered(3.3, 2.9, 1.8, 1.55, 0.6, -0.5, 1.5, glass), tapered(2.95, 2.8, 1.58, 1.5, 0.07, -0.5, 1.83, white), ...wheels(4.7, 1.95, 0.39)],
    pickup: [tapered(5.6, 5.5, 2, 1.9, 0.7, 0, 0.85, white), tapered(2, 1.5, 1.85, 1.55, 0.62, 0.35, 1.5, glass), tapered(1.55, 1.4, 1.6, 1.5, 0.07, 0.35, 1.84, white), box(2.2, 0.06, 1.6, -1.65, 1.21, 0, C(0x26282b)), ...wheels(5.6, 2, 0.41)],
    house: [box(13, 3.6, 8, 0, 1.2, 0, white), gable(13, 8, 2.1, 3, roof), box(4.5, 0.15, 2.6, 1.5, 2.7, 5.2, roof), box(0.12, 2.6, 0.12, -0.6, 1.3, 6.3, white), box(0.12, 2.6, 0.12, 3.6, 1.3, 6.3, white),
      box(1.0, 2.1, 0.06, 1, 1.05, 4.02, C(0x4a3a2c)), ...[-4.6, -2, 4.6].map((x) => box(1.3, 1.1, 0.06, x, 1.7, 4.02, glass)), ...[-4, 0, 4].map((x) => box(1.3, 1.1, 0.06, x, 1.7, -4.02, glass)), box(0.7, 1.6, 0.7, -3, 4.9, -1.4, grey)],
    trailer: [box(16, 2.7, 4.2, 0, 1.95, 0, white), box(16.2, 0.16, 4.5, 0, 3.36, 0, tin), box(15.6, 0.6, 3.9, 0, 0.3, 0, C(0x8b8577)), box(0.9, 2, 0.06, 2, 1.7, 2.12, C(0x5a5f66)), ...[-6, -3.4, 5.4].map((x) => box(1.2, 0.9, 0.06, x, 2.2, 2.12, glass)), box(1.6, 0.7, 1.2, 2, 0.35, 2.7, C(0x6c5a45))],
    shed: [box(6, 3.2, 5, 0, 1.2, 0, white), gable(6, 5, 1.1, 2.8, tin, 0.25), box(2.6, 2.4, 0.06, 0, 1.2, 2.53, C(0x5d4b3a))],
    tank: [cyl(1.3, 1.3, 2.4, 20, 0, 1.2, 0, white), cyl(0.1, 1.34, 0.35, 20, 0, 2.55, 0, white)],
    propane: [{ geo: new THREE.CapsuleGeometry(0.5, 2, 6, 14).rotateZ(Math.PI / 2), m: at(0, 0.95, 0), c: white }, box(0.2, 0.5, 0.7, -0.8, 0.25, 0, grey), box(0.2, 0.5, 0.7, 0.8, 0.25, 0, grey)],
    junk: [box(2.4, 0.9, 1.2, 0, 0.4, 0, rust), box(1.2, 1.3, 1, 1.5, 0.5, 1.1, grey), box(3, 0.25, 0.3, -0.5, 0.15, 1.6, C(0x8d7a5e))],
    post: [cyl(0.05, 0.06, 1.3, 6, 0, 0.6, 0, C(0x7a6a56))],
    panel: [{ geo: new THREE.BoxGeometry(4, 0.08, 2.2), m: new M().makeRotationX(-0.45).setPosition(0, 1.35, 0), c: C(0x1c2c50) }, box(0.12, 1.2, 0.12, -1.4, 0.6, 0, grey), box(0.12, 1.2, 0.12, 1.4, 0.6, 0, grey)],
    bigtank: [cyl(7, 7, 8, 40, 0, 3.6, 0, white), cyl(0.4, 7.2, 1.1, 40, 0, 8.1, 0, white), box(0.5, 8, 0.1, 7.02, 3.8, 0, grey)],
    mast: Array.from({ length: 9 }, (_, k) => ({ geo: new THREE.CylinderGeometry(0.28, 0.28, 5, 4), m: at(0, 2.5 + k * 5, 0), c: k % 2 ? C(0xe8e6e0) : C(0xc23b2a) })).concat([box(3, 2.4, 2.4, 4, 1, 2, C(0xc8c2b4))]),
  };
  const items = Object.fromEntries(Object.keys(kinds).map((k) => [k, []])), o = new THREE.Object3D(), E = new THREE.Vector3();
  const put = (kind, x, z, ry = 0, col = null, s = 1) => {
    // Level on the lowest ground under it; the meshes reach a little below their own zero.
    o.position.set(x, this.meshY(x, z) - 0.03, z); o.rotation.set(0, ry, 0); o.scale.setScalar(s);
    if (/sedan|suv|pickup/.test(kind)) { // vehicles tilt with the ground
      const e = 1.4, c = Math.cos(ry), n = Math.sin(ry);
      o.rotation.order = "YXZ";
      o.rotation.z = Math.atan2(this.meshY(x + c * e, z - n * e) - this.meshY(x - c * e, z + n * e), 2 * e);
    }
    o.updateMatrix();
    items[kind].push({ p: E.set(x, 0, z).clone(), m: o.matrix.clone(), c: col && C(col) });
  };
  const pick = (a) => a[Math.floor(this.rnd() * a.length)];
  const paints = [0xe9e7e2, 0xd5d7da, 0x2a2d31, 0x8e949b, 0x7e2a24, 0x27466e, 0xb8a98c, 0x3d5245, 0xdad4c4], walls = [0xd9cdb4, 0xc9b79a, 0xe4ddcd, 0xb9a58a, 0xa9b0a6, 0xd8bfa4];
  const car = (x, z, ry) => put(pick(["sedan", "suv", "suv", "pickup", "pickup"]), x, z, ry, pick(paints));

  // Along the main road: on it, heading either way, and pulled over on the shoulder.
  for (const [x, side, onRoad] of [[-470, 1, 0], [-820, -1, 1], [-1290, 1, 1], [-1310, -1, 0], [-1980, 1, 1], [-2620, -1, 1], [520, -1, 1], [545, 1, 0], [552.5, 1, 0], [940, 1, 1], [1430, -1, 1], [1463, -1, 1], [2070, 1, 0], [2480, 1, 1], [2950, -1, 1]]) {
    const z = FV.mainRoadZ(x) + side * (onRoad ? 1.7 : 5.6);
    car(x, z, (side > 0 ? 0 : Math.PI) + 0.005 + (onRoad ? 0 : (this.rnd() - 0.5) * 0.16));
  }
  // Homesteads, each turned its own way: a house or a trailer, a shed, a tank, a car or two, some clutter
  // and a line of fence posts. [x, z, heading, type]
  for (const [x, z, a, kind] of [[640, -232, 0.1, "house"], [1130, -62, 3.0, "trailer"], [1240, -230, 0.3, "house"], [1760, -236, -0.2, "trailer"], [2290, -58, 2.9, "house"], [2840, -240, 0.2, "trailer"],
    [-560, -232, -0.1, "trailer"], [-1080, -240, 0.25, "house"], [-1560, -55, 3.3, "house"], [-2190, -236, 0.1, "trailer"], [-2780, -60, 3.0, "house"],
    [-85, 640, 1.4, "trailer"], [105, 1210, -1.5, "house"], [395, 700, -0.8, "house"], [880, 1180, 2.2, "trailer"], [1010, 190, 3.1, "trailer"], [-900, 400, 0.4, "house"]]) {
    const c = Math.cos(a), s = Math.sin(a), P = (u, v) => [x + u * c + v * s, z - u * s + v * c];
    const R = () => (this.rnd() - 0.5) * 4;
    put(kind, x, z, a, pick(walls));
    put("shed", ...P(17 + R(), -7 + R()), a + pick([0, Math.PI / 2, 0.2]), pick(walls), 0.8 + this.rnd() * 0.5);
    put(pick(["tank", "propane"]), ...P(-12 + R(), -5 + R()), a, pick([0xe8e6df, 0x6f8a76, 0xd8d2c2]));
    put("junk", ...P(20 + R(), 6 + R()), this.rnd() * 6, null);
    car(...P(-4 + R(), 9 + R()), a + R() * 0.2);
    if (this.rnd() < 0.6) car(...P(5 + R(), 10 + R()), a + 1.5 + R() * 0.1);
    for (let k = -6; k <= 6; k++) put("post", ...P(k * 5, -17), a);
  }
  // Solar field, water tank, radio mast.
  for (let i = 0; i < 12; i++) for (let j = 0; j < 14; j++) put("panel", 1500 + i * 5 + Math.floor(i / 6) * 8, 395 + j * 5.5, 0);
  put("shed", 1490, 480, 0, 0xc9ccce, 0.7);
  put("bigtank", -640, 690, 0.5, 0xd9d2c0);
  put("mast", 1960, 830, 0.3);

  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0.05 });
  const shiny = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.25 });
  for (const k in kinds) if (items[k].length) this.chunked(this.merge(kinds[k]), /sedan|suv|pickup|panel|propane/.test(k) ? shiny : mat, items[k], 900, true, this.props);
  this.seed = keep;
};
