// Scenery: a high-desert launch site in the spirit of the Mojave. Rolling ground with washes, a dry
// lakebed, 3D mountain ranges, creosote, grass, Joshua trees and rocks, and a club-launch site (bunker, canopies, trucks, windsock, tower, power line). Decoration only, from a fixed seed, so
// every frame and export looks the same.
//
// Ground, rock and sky are photographs from Poly Haven (CC0), packed into vendor/polyhaven.js by
// tools/make_assets.py. The sky photo lights the scene (image-based lighting); its sun was measured
// and painted out, and is drawn as a real light with shadows, at the measured sun/sky balance.
"use strict";

// Sky photo per preset; az = sun azimuth in the scene (rad, three.js x/z), gain = relative exposure.
FV.PRESETS = {
  midday: { sky: "midday", az: 0.96, gain: 1.0, fogDensity: 0.5e-4 },
  golden: { sky: "golden", az: 0.34, gain: 0.85, fogDensity: 0.62e-4 },
};

const WHITE = new THREE.Color(1, 1, 1);

// Weathering for props and vehicles, in object space (no UVs needed), so it follows the model:
//   dust: sand colour and a matte finish fading up from the ground, broken up by noise;
//   grime: darker streaks running down and blotches, and a mottled colour;
//   scratch: thin bright scratches (bare metal or worn paint);
// and the roughness varies with all of it, so highlights break up like on a real, used surface.
// scale: features per metre (larger for small objects).
function weathered(mat, { dust = 0.4, grime = 0.4, scratch = 0.2, scale = 1 } = {}) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uDust: { value: dust }, uGrime: { value: grime }, uScratch: { value: scratch }, uWScale: { value: scale } });
    sh.vertexShader = "varying vec3 vDustP;\n" + sh.vertexShader.replace("#include <begin_vertex>",
      "#include <begin_vertex>\n  vDustP = (modelMatrix * vec4(transformed, 1.0)).xyz - modelMatrix[3].xyz;");
    sh.fragmentShader = `varying vec3 vDustP;
uniform float uDust, uGrime, uScratch, uWScale;
float dHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float dNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(dHash(i), dHash(i + vec2(1, 0)), f.x), mix(dHash(i + vec2(0, 1)), dHash(i + vec2(1, 1)), f.x), f.y);
}
` + sh.fragmentShader
      .replace("#include <map_fragment>", `#include <map_fragment>
  vec2 dq = vec2(vDustP.x + vDustP.z * 0.83, vDustP.y);
  vec2 wq = dq * uWScale;
  float n1 = dNoise(wq * vec2(2.1, 2.7)), n2 = dNoise(wq * vec2(13.0, 11.0)), n4 = dNoise(wq * vec2(47.0, 41.0));
  // Grime: streaks washing down (stretched along y) and blotches; a mottled base.
  float streak = dNoise(vec2(wq.x * 23.0, wq.y * 1.3)) * dNoise(vec2(wq.x * 7.0 + 3.1, wq.y * 0.6));
  float grime = uGrime * clamp(0.75 * n1 * n1 + 1.1 * streak - 0.18, 0.0, 1.0);
  diffuseColor.rgb *= (1.0 - 0.5 * grime) * (1.0 + uGrime * (0.22 * (n2 - 0.5) + 0.12 * (n4 - 0.5)));
  // Scratches: short thin lines at random angles.
  float sa = dNoise(wq * 3.0) * 6.283, scr = 0.0;
  vec2 sd = vec2(cos(sa), sin(sa));
  scr = smoothstep(0.93, 0.99, dNoise(vec2(dot(wq, sd) * 260.0, dot(wq, vec2(-sd.y, sd.x)) * 6.0))) * smoothstep(0.45, 0.75, n2);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.78, 0.76), uScratch * scr);
  float dn = dNoise(dq * vec2(3.0, 5.0)) * 0.6 + dNoise(dq * vec2(9.0, 40.0)) * 0.4;
  float dust = uDust * clamp(smoothstep(1.05, 0.3, vDustP.y + (dn - 0.5) * 0.35) + 0.12 * dn, 0.0, 1.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.46, 0.37, 0.27), dust);
  float fvWRough = (n2 - 0.5) * 0.22 * (0.5 + uGrime) + grime * 0.25 - uScratch * scr * 0.3 + dust * 0.6;`)
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\n  roughnessFactor = clamp(roughnessFactor + fvWRough, 0.04, 1.0);")
      .replace("#include <metalnessmap_fragment>", "#include <metalnessmap_fragment>\n  metalnessFactor *= 1.0 - 0.8 * dust;");
  };
  mat.customProgramCacheKey = () => "weathered";
  return mat;
}
// Desert dust on a vehicle (light grime, few scratches).
function dusty(mat, amount) { return weathered(mat, { dust: amount, grime: 0.2, scratch: 0.08 }); }

// Site plan, loosely after a high-desert rocket range (FAR in the Mojave): a large graded square of
// bare dirt around the pads, dirt roads, a row of buildings along the main road and a walled
// compound of trailers, on orange-tan desert with dense small creosote. Metres; x east, z south
// (three.js), the pad at the origin. Rectangles: centre, half sizes, rotation.
FV.SITE = {
  graded: { cx: -8, cz: -20, hx: 82, hz: 74, rot: 0.05 },
  lots: [
    { cx: 150, cz: -98, hx: 72, hz: 20, rot: -0.005 }, // buildings along the road
    { cx: 330, cz: -82, hx: 50, hz: 30, rot: -0.005 }, // walled compound
    { cx: -150, cz: 120, hx: 16, hz: 14, rot: 0.4 }, // bunker on the north track
  ],
  // Every end either meets another road (on its centre line), runs into the graded yard (where it
  // spreads out and blends in), or carries on past the 3 km the strips are drawn to.
  roads: [
    [[[-4100, -120], [4100, -160]], 7],
    [[[-11, -66], [-6, -92], [0, -118], [2, -140]], 5],
    [[[-97, -139.5], [-99, -100], [-99, -20], [-93, 70], [-60, 190], [-20, 420], [10, 900], [90, 1700], [60, 3400]], 5],
    [[[44, 50], [74, 58], [160, 150], [260, 330], [420, 560], [700, 1100], [1150, 1750], [1800, 3400]], 5],
    [[[52, -10], [80, -7], [180, 40], [300, 60], [480, 40], [900, 70], [1700, 190], [4000, 420]], 4.5],
    [[[160, 150], [232, 118], [272, 40], [275, -50], [274, -100], [273, -141.3]], 4],
    [[[-40, 34], [-49, 55], [-90, 82], [-145, 95], [-205, 120], [-320, 160], [-700, 260], [-1700, 540], [-4000, 900]], 4],
    [[[-700, -136.6], [-760, -260], [-1500, -1400], [-1900, -2000]], 4],
    [[[900, -144.4], [960, 60], [1300, 900], [1500, 4100]], 4],
    [[[-2600, -127.3], [-2800, 1800], [-3300, 4100]], 3],
  ],
};
// The main road's line (its first entry above), as z at x, carried on past its ends.
FV.mainRoadZ = (x) => -120 - (x + 4100) * (40 / 8200);
// Road centre lines, smoothed (a centripetal Catmull-Rom spline through the plan's points, sampled
// every ~3 m), so bends are curves, not corners. Cached.
FV.roadLine = (i) => {
  FV._roads = FV._roads || [];
  if (!FV._roads[i]) {
    const pts = FV.SITE.roads[i][0];
    if (pts.length < 3) {
      const out = [], [[ax, az], [bx, bz]] = pts, n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 3));
      for (let k = 0; k <= n; k++) out.push([ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n]);
      FV._roads[i] = out;
    } else {
      const curve = new THREE.CatmullRomCurve3(pts.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, "centripetal");
      const n = Math.max(2, Math.ceil(curve.getLength() / 3));
      FV._roads[i] = curve.getSpacedPoints(n).map((v) => [v.x, v.z]);
    }
  }
  return FV._roads[i];
};
// Distance from (x, z) to the nearest smoothed road edge (negative on a road), via a 40 m grid of
// road segments built once.
FV.roadDist = (x, z) => {
  const C = 40;
  if (!FV._rgrid) {
    FV._rgrid = new Map();
    FV.SITE.roads.forEach(([, w], ri) => {
      const P = FV.roadLine(ri);
      for (let i = 1; i < P.length; i++) {
        const [ax, az] = P[i - 1], [bx, bz] = P[i], seg = [ax, az, bx, bz, w / 2];
        for (let gx = Math.floor((Math.min(ax, bx) - 10) / C); gx <= Math.floor((Math.max(ax, bx) + 10) / C); gx++)
          for (let gz = Math.floor((Math.min(az, bz) - 10) / C); gz <= Math.floor((Math.max(az, bz) + 10) / C); gz++) {
            const k = gx + "," + gz; if (!FV._rgrid.has(k)) FV._rgrid.set(k, []); FV._rgrid.get(k).push(seg);
          }
      }
    });
  }
  const list = FV._rgrid.get(Math.floor(x / C) + "," + Math.floor(z / C));
  if (!list) return Infinity;
  let d = Infinity;
  for (const [ax, az, bx, bz, hw] of list) {
    const ux = bx - ax, uz = bz - az, L2 = ux * ux + uz * uz || 1, f = Math.max(0, Math.min(1, ((x - ax) * ux + (z - az) * uz) / L2));
    d = Math.min(d, Math.hypot(x - ax - ux * f, z - az - uz * f) - hw);
  }
  return d;
};
FV.inRect = (R, x, z, m = 0) => {
  const c = Math.cos(R.rot), s = Math.sin(R.rot), dx = x - R.cx, dz = z - R.cz;
  return Math.abs(dx * c + dz * s) < R.hx + m && Math.abs(-dx * s + dz * c) < R.hz + m;
};
// Distance from (x, z) to a polyline.
FV.toLine = (pts, x, z) => {
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1], [bx, bz] = pts[i], ux = bx - ax, uz = bz - az, L2 = ux * ux + uz * uz;
    const f = Math.max(0, Math.min(1, ((x - ax) * ux + (z - az) * uz) / L2));
    d = Math.min(d, Math.hypot(x - ax - ux * f, z - az - uz * f));
  }
  return d;
};

FV.Env = class {
  constructor(renderer) {
    this.renderer = renderer;
    this.kinds = {}; // instanced plants by kind, for the quality levels (setDetail)
    this.group = new THREE.Group();
    this.haze = new THREE.Color();
    this.sunDir = new THREE.Vector3();
    this.wind = new THREE.Vector3(0.8, 0, -0.6).normalize(); // decorative wind (three.js world), 3 m/s
    this.windSpeed = 3;
    this.swayT = { value: 0 }; // flight time, for plants swaying in the wind (deterministic)
    this.seed = 12345;
    this.aniso = renderer.capabilities.getMaxAnisotropy();
    this.noiseTex = this.makeNoise(256);
    this.lake = { x: -1900, z: -2300, a: 1500, b: 800, rot: 0.5 };
    this.loadAssets();
    this.clouds = new FV.Clouds(renderer, this.noiseTex);
    this.clouds.clearPad(Object.values(FV.PRESETS).map((P) => this.sunFor(P).dir));
    this.buildSky();
    this.buildTerrain();
    this.buildScrub();
    this.buildGrass();
    this.buildRocks();
    this.buildJoshuaTrees(30, 600, 2600);
    // Site props (buildings, vehicles, launchers): one group, so the ones where a flight lands can be
    // hidden (keepClear).
    this.props = new THREE.Group();
    this.group.add(this.props);
    this.buildSite();
    this.buildRoads();
    this.buildOutskirts();
    this.buildMeadow(); // after the site, so it can keep off everything standing there
    this.setPreset("midday");
  }

  rnd() { return (this.seed = (this.seed * 16807) % 2147483647) / 2147483647; }

  // ------------------------------------------------------------ photo assets
  loadAssets() {
    const A = window.FV_ASSETS, loader = new THREE.TextureLoader(), waits = [];
    const load = (uri, srgb, repeat = true) => {
      let tex;
      waits.push(new Promise((res) => { tex = loader.load(uri, res, undefined, res); }));
      tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      if (repeat) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = this.aniso;
      return tex;
    };
    this.tex = {};
    this.texSlots = [];
    for (const [k, uri] of Object.entries(A.tex)) this.tex[k] = load(uri, k.endsWith("_diff"));
    // Visible sky and lighting: the photo averaged down to a smooth, high-precision (half-float)
    // map. The 8-bit JPEG itself shows its blocks and brightness steps when the ground camera zooms
    // in to a few degrees; detail up there comes from the clouds (clouds.js) instead.
    this.skyTex = {};
    const blank = new THREE.DataTexture(new Uint16Array(4), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType);
    blank.needsUpdate = true;
    for (const [k, s] of Object.entries(A.sky)) {
      this.skyTex[k] = blank;
      waits.push(new Promise((res) => {
        const img = new Image();
        img.onload = () => { this.skyTex[k] = this.smoothSky(img); res(); };
        img.onerror = res;
        img.src = s.img;
      }));
    }
    // Resolves when every image has decoded; the scene re-applies the preset then (env map).
    this.ready = Promise.all(waits);
  }

  // Average the sky photo in linear light over 8x8 blocks (fractional precision, no JPEG blocks),
  // blur once, and store as a 512x128 half-float texture with smooth bilinear filtering.
  smoothSky(img) {
    const W = img.naturalWidth, H = img.naturalHeight, B = 8, w = W / B, h = H / B;
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(img, 0, 0);
    const px = x.getImageData(0, 0, W, H).data;
    const lut = new Float32Array(256).map((_, i) => { const v = i / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    const acc = new Float32Array(w * h * 3);
    for (let yy = 0; yy < H; yy++) for (let xx = 0; xx < W; xx++) {
      const o = (yy * W + xx) * 4, k = (Math.floor(yy / B) * w + Math.floor(xx / B)) * 3;
      acc[k] += lut[px[o]]; acc[k + 1] += lut[px[o + 1]]; acc[k + 2] += lut[px[o + 2]];
    }
    const out = new Uint16Array(w * h * 4), toH = THREE.DataUtils.toHalfFloat, n = B * B;
    for (let r = 0; r < h; r++) for (let q = 0; q < w; q++) {
      let sr = 0, sg = 0, sb = 0, cnt = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const rr = Math.min(h - 1, Math.max(0, r + dy)), qq = (q + dx + w) % w, k = (rr * w + qq) * 3, wt = dx || dy ? 1 : 2;
        sr += acc[k] * wt; sg += acc[k + 1] * wt; sb += acc[k + 2] * wt; cnt += wt;
      }
      const o = ((h - 1 - r) * w + q) * 4; // image row 0 (zenith) -> top of the texture
      out[o] = toH(sr / cnt / n); out[o + 1] = toH(sg / cnt / n); out[o + 2] = toH(sb / cnt / n); out[o + 3] = toH(1);
    }
    const t = new THREE.DataTexture(out, w, h, THREE.RGBAFormat, THREE.HalfFloatType);
    t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.ClampToEdgeWrapping;
    t.magFilter = t.minFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
  }

  // ------------------------------------------------------------ height field
  static hash(i, j) {
    let h = (i * 374761393 + j * 668265263) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  static vnoise(x, z) {
    const i = Math.floor(x), j = Math.floor(z);
    let u = x - i, v = z - j;
    u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
    const H = FV.Env.hash, a = H(i, j), b = H(i + 1, j), c = H(i, j + 1), d = H(i + 1, j + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  static fbm(x, z, oct) {
    let s = 0, a = 1, t = 0;
    for (let o = 0; o < oct; o++) { s += a * FV.Env.vnoise(x, z); t += a; x = x * 2.03 + 17.1; z = z * 2.03 - 9.7; a *= 0.5; }
    return s / t;
  }
  // round: rounds the crests off (0: sharp).
  static ridged(x, z, oct, round = 0) {
    let s = 0, a = 1, t = 0, w = 1;
    for (let o = 0; o < oct; o++) {
      let n = 1 - Math.hypot(2 * FV.Env.vnoise(x, z) - 1, round);
      n = n * n * w;
      w = Math.min(1, n * 2);
      s += a * n; t += a; x = x * 2.1 + 5.3; z = z * 2.1 - 3.1; a *= 0.5;
    }
    return s / t;
  }
  lakeMask(x, z) {
    const L = this.lake, c = Math.cos(L.rot), s = Math.sin(L.rot), dx = x - L.x, dz = z - L.z;
    const u = (dx * c + dz * s) / L.a, v = (-dx * s + dz * c) / L.b;
    const d = Math.hypot(u, v);
    return d >= 1.05 ? 0 : d <= 0.85 ? 1 : (1.05 - d) / 0.2;
  }
  // Ground height (m) at x, z. Flat around the pads; rolling desert; ranges beyond ~2.5 km.
  // The graded square and the building lots are levelled: the rolling ground eases to their level
  // over 25 m around them.
  H(x, z) {
    let h = this.Hraw(x, z);
    if (Math.abs(x) > 1200 || Math.abs(z) > 1200) return h;
    const S = FV.SITE;
    if (!this._lotBase) this._lotBase = [0, ...S.lots.map((L) => this.Hraw(L.cx, L.cz))];
    [S.graded, ...S.lots].forEach((L, i) => {
      const c = Math.cos(L.rot), s = Math.sin(L.rot), dx = x - L.cx, dz = z - L.cz;
      const d = Math.hypot(Math.max(0, Math.abs(dx * c + dz * s) - L.hx), Math.max(0, Math.abs(-dx * s + dz * c) - L.hz));
      if (d >= 25) return;
      const u = d / 25, w = 1 - u * u * (3 - 2 * u);
      h += (this._lotBase[i] - h) * w; // toward the lot's level
    });
    return h;
  }
  Hraw(x, z) {
    const E = FV.Env, r = Math.hypot(x, z);
    let h = 0;
    if (r > 90) {
      // Rolling desert from 90 m out: long low swells, smaller undulations, a few low hills, and
      // shallow washes cut into it.
      const near = Math.min(1, (r - 90) / 350);
      const roll = (E.fbm(x / 450, z / 450, 4) - 0.5) * 22 + (E.fbm(x / 150 + 7, z / 150 + 3, 3) - 0.5) * 7 + (E.fbm(x / 45 - 3, z / 45 + 8, 2) - 0.5) * 1.6;
      const hills = 26 * Math.pow(Math.max(0, E.fbm(x / 900 - 4, z / 900 + 6, 3) - 0.52) * 2.2, 1.6);
      const wash = -3.5 * Math.pow(1 - Math.abs(2 * E.fbm(x / 800 + 11, z / 800 + 5, 3) - 1), 10);
      h = near * near * (3 - 2 * near) * (roll + hills + wash);
    }
    // Gentle micro-relief, except right at the pads, and faded out by 250 m: further out the mesh is
    // too coarse for 13 m bumps, which it turned into long streaks.
    // Graded ground (the pad square and the building lots) is flat.
    const S = FV.SITE, flat = r < 400 && (FV.inRect(S.graded, x, z, 6) || S.lots.some((L) => FV.inRect(L, x, z, 4)));
    const fl = flat ? 0 : Math.min(1, Math.max(0, (r - 12) / 40)) * (1 - Math.min(1, Math.max(0, (r - 100) / 150)));
    h += fl * (E.fbm(x / 13 + 3, z / 13 - 7, 3) - 0.5) * 0.35;
    const lm = this.lakeMask(x, z);
    if (lm > 0) h = h + (-1.5 - h) * lm * lm * (3 - 2 * lm);
    if (r > 2300) {
      const base = h;
      const ang = Math.atan2(z, x);
      const mask = Math.max(0, Math.min(1, 0.45 + 0.6 * Math.sin(ang * 2 + 0.3) + (E.fbm(Math.cos(ang) * 1.5 + 5, Math.sin(ang) * 1.5 + 5, 3) - 0.5) * 1.8));
      const ramp = Math.min(1, (r - 2300) / 2000), rr = ramp * ramp * (3 - 2 * ramp);
      // Beyond 9.5 km the ranges stop growing, and from 6.5 km they ease into broad, rounded forms:
      // the coarser mesh out there would turn sharp crests into needles.
      const far = Math.min(1, Math.max(0, (r - 6500) / 3000));
      let peaks = E.ridged(x / 1400, z / 1400, 6);
      if (far > 0) peaks += (E.ridged(x / 1400, z / 1400, 3, 0.22) - peaks) * far;
      h += rr * mask * peaks * (260 + 0.14 * (Math.min(r, 9500) - 2300));
      if (r > 6000) { const f = Math.min(1, (r - 6000) / 3000); let rg = E.ridged(x / 2600 + 3, z / 2600 - 2, 5);
        if (far > 0) rg += (E.ridged(x / 2600 + 3, z / 2600 - 2, 3, 0.18) - rg) * far;
        h += f * f * 420 * rg; }
      // The main road (and the power line beside it) runs through a gap in the ranges, not over them.
      // Its sides wander, and it closes again past the end of the line.
      const wide = 160 + 700 * E.fbm(x / 1300 + 31, z / 2600, 2), shut = Math.min(1, Math.max(0, (Math.abs(x) - 5200) / 3200));
      const gap = Math.max(shut, Math.min(1, Math.max(0, (Math.abs(z - FV.mainRoadZ(x)) - wide) / 1300)));
      // Down to the plain by 25 km, where the modelled ground hands over to the far one (buildEarth).
      const rim = Math.min(1, Math.max(0, (25000 - r) / 5000));
      h = base + (h - base) * gap * gap * (3 - 2 * gap) * rim * rim * (3 - 2 * rim);
    }
    return h;
  }
  slope(x, z) { const e = 2; return Math.hypot(this.H(x + e, z) - this.H(x - e, z), this.H(x, z + e) - this.H(x, z - e)) / (2 * e); }

  // ------------------------------------------------------------ procedural textures
  // Tileable value noise (several octaves), grey.
  makeNoise(N) {
    const acc = new Float32Array(N * N);
    let amp = 1, tot = 0;
    for (let cells = 4; cells <= 64; cells *= 2, amp *= 0.55) {
      const g = new Float32Array(cells * cells).map(() => this.rnd());
      const at = (i, j) => g[((j + cells) % cells) * cells + ((i + cells) % cells)];
      for (let py = 0; py < N; py++) for (let px = 0; px < N; px++) {
        const fx = (px / N) * cells, fy = (py / N) * cells, i = Math.floor(fx), j = Math.floor(fy);
        let u = fx - i, v = fy - j;
        u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
        const a = at(i, j) + (at(i + 1, j) - at(i, j)) * u, b = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * u;
        acc[py * N + px] += (a + (b - a) * v) * amp;
      }
      tot += amp;
    }
    // Half floats: slopes are taken from this noise over hundreds of metres, where 8-bit steps showed as a
    // woven pattern. Rows are stored bottom up.
    const px = new Uint16Array(N * N * 4), H = THREE.DataUtils.toHalfFloat, one = H(1);
    for (let k = 0; k < N * N; k++) {
      acc[k] /= tot;
      const o = 4 * ((N - 1 - Math.floor(k / N)) * N + (k % N));
      px[o] = px[o + 1] = px[o + 2] = H(acc[k]); px[o + 3] = one;
    }
    const t = new THREE.DataTexture(px, N, N, THREE.RGBAFormat, THREE.HalfFloatType);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
    t.anisotropy = this.aniso;
    t.userData = { values: acc, size: N }; // (top row first, for lookups on the CPU)
    t.needsUpdate = true;
    return t;
  }

  // Site map painted on a canvas: 2048 px over EXT metres, centred on the pad. Tints the photo ground
  // (roads, the lot, the lakebed, large patches) relative to the base colour #b9a17c.
  paintMap() {
    const N = 2048, EXT = 8192, c = document.createElement("canvas");
    c.width = c.height = N;
    const x = c.getContext("2d"), px = (m) => (m / EXT) * N, X = (m) => N / 2 + px(m);
    // Orange-tan desert (relative to the base, so the photo ground warms up).
    x.fillStyle = "#bc9262";
    x.fillRect(0, 0, N, N);
    // Broad patches, lighter and redder, at random angles (stretched ones all one way read as streaks).
    for (let i = 0; i < 700; i++) {
      const r = px(40 + this.rnd() * 300);
      const g = x.createRadialGradient(0, 0, 0, 0, 0, r);
      const col = ["128,104,76", "206,188,152", "176,112,70"][Math.floor(this.rnd() * 3)];
      g.addColorStop(0, `rgba(${col},0.16)`); g.addColorStop(1, `rgba(${col},0)`);
      x.save(); x.translate(this.rnd() * N, this.rnd() * N); x.rotate(this.rnd() * 6.283); x.scale(1, 0.6 + this.rnd() * 0.5); x.fillStyle = g;
      x.beginPath(); x.arc(0, 0, r, 0, 7); x.fill(); x.restore();
    }
    // Washes: meandering pale sandy channels, wider ones and many faint ones, and old vehicle tracks.
    const meander = (x0, z0, a0, len, w, col, wob) => {
      let a = a0, mx = x0, mz = z0;
      x.strokeStyle = col; x.lineWidth = Math.max(0.6, px(w)); x.lineCap = "round"; x.beginPath(); x.moveTo(X(mx), X(mz));
      for (let s = 0; s < len; s += 25) { a += (this.rnd() - 0.5) * wob; mx += Math.cos(a) * 25; mz += Math.sin(a) * 25; x.lineTo(X(mx), X(mz)); }
      x.stroke();
    };
    // (Winding, not straight: long straight pale lines read as artefacts from the air.)
    for (let i = 0; i < 12; i++) meander((this.rnd() - 0.5) * 7000, (this.rnd() - 0.5) * 7000, this.rnd() * 6.28, 1200 + this.rnd() * 2000, 8 + this.rnd() * 10, "rgba(214,196,160,0.22)", 1.0);
    for (let i = 0; i < 60; i++) meander((this.rnd() - 0.5) * 7000, (this.rnd() - 0.5) * 7000, this.rnd() * 6.28, 200 + this.rnd() * 600, 3 + this.rnd() * 3, "rgba(212,194,158,0.18)", 1.2);
    // Straw tint where the tall grass stands (buildMeadow), so it still reads from the air and past
    // where the grass itself is drawn. Painted small (16 m) and smoothed up: it only needs broad patches.
    {
      const M = 512, t = document.createElement("canvas"); t.width = t.height = M;
      const tx = t.getContext("2d"), img = tx.createImageData(M, M);
      for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
        const mx = ((i + 0.5) / M - 0.5) * EXT, mz = ((j + 0.5) / M - 0.5) * EXT, r = Math.hypot(mx, mz);
        const g = this.meadow(mx, mz), u = Math.min(1, Math.max(0, (g.patch - 0.34) / 0.2)) * g.near * (1 - Math.min(1, Math.max(0, (r - 1500) / 2000)));
        img.data.set([214, 184, 120, Math.round(95 * u)], (j * M + i) * 4);
      }
      tx.putImageData(img, 0, 0);
      x.imageSmoothingEnabled = true; x.imageSmoothingQuality = "high";
      x.drawImage(t, 0, 0, N, N);
    }
    // Painted only beyond 3 km: closer, the strips in buildRoads draw them sharp (painted ones
    // showed as a soft halo around the strips).
    x.strokeStyle = "rgba(222,206,174,0.6)"; x.lineCap = "round"; x.lineJoin = "round";
    x.save(); x.beginPath(); x.rect(0, 0, N, N); x.arc(X(0), X(0), px(3050), 0, 7, true); x.clip("evenodd");
    const road = (pts, w) => { x.lineWidth = Math.max(1, px(w)); x.beginPath(); let pen = false;
      // Where a track reaches the hills it stops, instead of running straight up and over them.
      for (const [a, b] of pts) { if (this.Hraw(a, b) > 40) { pen = false; continue; } if (pen) x.lineTo(X(a), X(b)); else x.moveTo(X(a), X(b)); pen = true; }
      x.stroke(); };
    FV.SITE.roads.forEach(([, w], i) => road(FV.roadLine(i).filter((p, k) => k % 8 === 0), w));
    x.restore();
    // Graded ground: pale, packed dirt.
    const rect = (R, col) => { x.save(); x.translate(X(R.cx), X(R.cz)); x.rotate(R.rot); x.fillStyle = col; x.fillRect(-px(R.hx), -px(R.hz), 2 * px(R.hx), 2 * px(R.hz)); x.restore(); };
    rect(FV.SITE.graded, "rgba(226,211,178,0.96)");
    for (const L of FV.SITE.lots) rect(L, L.col || "rgba(214,198,164,0.9)");
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = this.aniso;
    t.flipY = false; // canvas down = +z (south): flipped, the map lay mirrored on the ground
    return { tex: t, EXT };
  }

  // ------------------------------------------------------------ sky
  // The sky photo's colours (upper hemisphere, sun painted out) plus an analytic sun disc, the cumulus
  // and the thin higher layers of clouds.js. Below the horizon: a ground colour, so the reflection and
  // lighting map has a floor. As the camera climbs, the horizon drops, the sky overhead thins to black
  // and the air is left as a bright band along the horizon.
  buildSky() {
    const C = FV.CLOUD;
    const m = new THREE.ShaderMaterial({
      depthWrite: false, depthTest: false, side: THREE.BackSide,
      uniforms: {
        uSky: { value: null }, uRot: { value: 0 }, uGain: { value: 1 }, uSun: { value: this.sunDir },
        uSunRad: { value: new THREE.Vector3() }, uGround: { value: new THREE.Vector3() }, uDisc: { value: 1 },
        uNoise: { value: this.noiseTex }, uDome: { value: this.clouds.dome.texture }, uFar: { value: this.clouds.dome.texture }, uFarAt: { value: new THREE.Vector2() }, uFarK: { value: 0 }, uT: { value: 0 },
        uTopTex: { value: this.clouds.top.texture }, uVol: { value: null }, uOff: { value: this.clouds.offset }, uMarch: { value: 0 }, uPx: { value: 0.0007 },
        uCloudSun: { value: new THREE.Vector3() }, uCloudAmb: { value: new THREE.Vector3() },
      },
      vertexShader: `varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position.z = gl_Position.w; }`,
      fragmentShader: `precision highp sampler3D; uniform sampler3D uVol; uniform sampler2D uSky, uNoise, uDome, uFar, uTopTex; uniform vec2 uFarAt, uOff; uniform float uMarch, uPx, uFarK, uRot, uGain, uDisc, uT; uniform vec3 uSun, uSunRad, uGround, uCloudSun, uCloudAmb;
        varying vec3 vD;
        const vec2 WIND = vec2(${C.wind.map((v) => v.toFixed(1)).join(", ")});
        ${FV.CLOUD_MARCH()}
        vec3 skyAt(vec3 d){
          float c = cos(uRot), s = sin(uRot);
          vec3 q = vec3(d.x * c + d.z * s, d.y, -d.x * s + d.z * c);
          vec2 uv = vec2(atan(q.z, q.x) * 0.15915494 + 0.5, asin(clamp(q.y, 0.0, 1.0)) * 0.63661977);
          return texture2D(uSky, vec2(uv.x, max(uv.y, 0.002))).rgb * uGain;
        }
        ${FV.VEIL_GLSL}
        // The picture of the clouds from the pad, moved as a layer: where this line of sight meets the
        // layer, less the wind's drift, seen from the pad again.
        vec4 dome(sampler2D t, vec2 p){ vec3 e = normalize(vec3(p.x, ${C.mid.toFixed(1)}, p.y)); return texture2D(t, e.xz / (1.0 + e.y) * 0.5 + 0.5); }
        vec4 cumulus(vec3 d, vec3 haze){
          float H = ${C.mid.toFixed(1)} - cameraPosition.y;
          if (H < 100.0) return vec4(0.0);
          float dist = H / d.y;
          vec2 p = cameraPosition.xz + d.xz * dist - WIND * uT;
          vec4 c = uFarK < 1.0 ? dome(uDome, p) : vec4(0.0);
          if (uFarK > 0.0) c = mix(c, dome(uFar, p - uFarAt), uFarK);
          if (c.a < 0.004) return vec4(0.0);
          // Finer wisps at the edges than the picture holds, for the tripod's long lens.
          float near = smoothstep(0.1, 0.35, d.y), n = near > 0.0 ? vFbm(p / 900.0, 7) - 0.5 : 0.0;
          float a = clamp(c.a + n * 0.55 * near * 4.0 * c.a * (1.0 - c.a), 0.0, 1.0);
          vec3 col = (uCloudSun * c.r * 2.0 + uCloudAmb * c.g) * (1.0 + 0.3 * n * near);
          col = mix(haze, col, exp(-dist / 42000.0));
          return vec4(col, a * smoothstep(0.02, 0.06, d.y) * (1.0 - uMarch));
        }
        // The same clouds marched live, once the camera is off the ground: from below, and from among them.
        vec4 marched(vec3 d, vec3 haze){
          float y = cameraPosition.y, s1 = (cB + cT - y) / d.y;
          if (s1 <= 0.0) return vec4(0.0);
          float s0 = max(0.0, (cB - y) / d.y);
          if (s0 > 70000.0) return vec4(0.0);
          // Among the clouds, only those within about 20 km: further ones are below eye level (the Earth curves).
          float in_ = smoothstep(cB - 300.0, cB, y);
          vec4 m = cloudMarch(cameraPosition, d, s0, min(s1, s0 + mix(30000.0, 20000.0, in_)), 0.0, log2(max(1.0, max(s0, 400.0) * uPx / ${(C.tile / 2048).toFixed(1)})));
          if (m.a < 0.003) return vec4(0.0);
          return vec4(mix(haze, m.rgb / m.a, exp(-s0 / 42000.0)), m.a * (1.0 - smoothstep(45000.0, 70000.0, s0)) * uMarch);
        }
        // A thin layer overhead (see FV.VEILS), until the camera is level with it.
        vec4 over(int k, float y, float drift, vec3 d, vec3 haze){
          float H = y - cameraPosition.y;
          if (H < 10.0) return vec4(0.0);
          float dist = H / d.y;
          if (dist > 250000.0) return vec4(0.0);
          vec2 c = veil(k, cameraPosition.xz + d.xz * dist - WIND * drift * uT, normalize(uSun.xz));
          vec3 col = mix(haze, (uCloudSun + uCloudAmb) * c.y, exp(-dist / 90000.0));
          return vec4(col, c.x * smoothstep(0.004, 0.06, d.y) * (1.0 - smoothstep(90000.0, 250000.0, dist)) * smoothstep(10.0, 120.0, H));
        }
        void main(){
          vec3 d = normalize(vD);
          float h = max(0.0, cameraPosition.y), see = sqrt(2.0 * ${FV.EARTH.toFixed(1)} * h); // distance to the horizon
          float el = asin(clamp(d.y, -1.0, 1.0)) + see / ${FV.EARTH.toFixed(1)} * smoothstep(600.0, 3000.0, h);
          vec3 a = vec3(normalize(d.xz + 1e-6) * cos(el), sin(el)).xzy;
          vec3 c = skyAt(a);
          float thin = exp(-pow(h / 14000.0, 1.3)), band = exp(-max(el, 0.0) / max(0.016, 15000.0 / max(15000.0, see)));
          // Thin air scatters blue: without this the tan haze of low altitude stays on as a grey-brown band.
          c = mix(c, dot(c, vec3(0.3, 0.59, 0.11)) * vec3(0.5, 0.82, 1.4), 0.85 * (1.0 - thin));
          c *= mix(vec3(thin), mix(vec3(1.0), vec3(1.0, 1.1, 1.2), 1.0 - thin), max(thin, band));
          float s = dot(d, uSun);
          c += uSunRad * smoothstep(0.999985, 0.999993, s) * uDisc;          // disc, ~0.3 deg
          c += uSunRad * 0.0006 * pow(max(s, 0.0), 2000.0) * uDisc;            // tight glow
          // (Down to just under level, where the sheet under the camera takes over: FV.cloudDeck.)
          if (d.y > -0.008) {
            d.y = max(d.y, 0.003);
            vec3 haze = skyAt(normalize(vec3(d.x, 0.05, d.z)));
            vec4 o;
            ${[2, 1, 0].map((k) => `o = over(${k}, ${FV.VEILS[k].toFixed(1)}, ${(1 + k * 0.5).toFixed(1)}, d, haze); c = mix(c, o.rgb, o.a);`).join("\n            ")}
            if (uMarch < 1.0 && d.y > 0.012) { vec4 cu = cumulus(d, haze); c = mix(c, cu.rgb, cu.a); }
            if (uMarch > 0.0) { vec4 cm = marched(d, haze); c = mix(c, cm.rgb, cm.a); }
          }
          if (el < 0.0) c = mix(c, uGround, smoothstep(0.0, -0.04, el));
          gl_FragColor = vec4(c, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(100, 64, 32), m);
    // Drawn after the opaque scenery, depth-tested at the far plane (its depth is pinned there), so
    // its shader only runs on pixels that actually show sky.
    this.sky.renderOrder = 1000;
    this.sky.material.depthTest = true;
    this.sky.frustumCulled = false;
    this.group.add(this.sky);
    this.deck = FV.cloudDeck(this.clouds, { uNoise: m.uniforms.uNoise, uT: m.uniforms.uT, uCloudSun: m.uniforms.uCloudSun, uCloudAmb: m.uniforms.uCloudAmb, uSun: m.uniforms.uSun });
    this.group.add(this.deck);
    this.veils = FV.cloudVeils({ uNoise: m.uniforms.uNoise, uT: m.uniforms.uT, uCloudSun: m.uniforms.uCloudSun, uCloudAmb: m.uniforms.uCloudAmb, uSun: m.uniforms.uSun });
    this.group.add(this.veils);
  }

  // The ground past the 25 km of modelled terrain, for flights that climb high enough to see it: a disc
  // that falls away with the Earth's curve out to 1,200 km, in the same material (which paints broad
  // ranges and valleys of its own out there), so nothing marks where one ends and the other begins.
  // Only shown once the camera is above 1 km.
  buildEarth() {
    const NR = 110, NA = 180, pos = [], nor = [], idx = [];
    for (let i = 0; i <= NR; i++) {
      const r = 24300 + 1.2e6 * Math.pow(i / NR, 2.6);
      for (let j = 0; j < NA; j++) { const a = (j / NA) * Math.PI * 2; pos.push(Math.cos(a) * r, -6 - (r * r) / (2 * FV.EARTH), Math.sin(a) * r); nor.push(0, 1, 0); }
    }
    for (let i = 0; i < NR; i++) for (let j = 0; j < NA; j++) { const a = i * NA + j, b = i * NA + ((j + 1) % NA), c = a + NA, d = b + NA; idx.push(a, b, c, b, d, c); }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
    g.setIndex(idx);
    this.earth = new THREE.Mesh(g, this.groundMat);
    this.earth.frustumCulled = false; this.earth.visible = false;
    this.group.add(this.earth);
  }

  // Image-based lighting from the sky photo and the floor colour (diffuse light and reflections).
  buildEnvMap() {
    const sc = new THREE.Scene();
    const S = this.sky.material, m = new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, vertexShader: S.vertexShader, fragmentShader: S.fragmentShader });
    m.uniforms = { ...S.uniforms, uDisc: { value: 0 } };
    sc.add(new THREE.Mesh(new THREE.SphereGeometry(10, 64, 32), m));
    const pm = new THREE.PMREMGenerator(this.renderer);
    this.envMap?.dispose();
    this.envMap = pm.fromScene(sc, 0, 0.1, 100, { size: 512 }).texture;
    pm.dispose();
    m.dispose();
  }

  // ------------------------------------------------------------ material helpers
  // Shared GLSL: tangent-space normal fetch and world-space triplanar sampling.
  static get GLSL() {
    return `
      vec3 fvNor(sampler2D t, vec2 uv){ return texture2D(t, uv).xyz * 2.0 - 1.0; }
      vec3 fvToW(vec3 n, vec3 T, vec3 B, vec3 N){ return normalize(T * n.x + B * n.y + N * n.z); }
      vec3 fvTan(vec3 a, vec3 N){ return normalize(a - N * dot(a, N)); }
      // Triplanar: albedo, normal (whiteout blend) and ARM at world position p, scale S.
      void fvTri(sampler2D tD, sampler2D tN, sampler2D tA, vec3 p, vec3 N, float S, out vec3 alb, out vec3 nrm, out vec3 arm){
        vec3 w = pow(abs(N), vec3(4.0)); w /= dot(w, vec3(1.0));
        vec2 ux = p.zy / S, uy = p.xz / S, uz = p.xy / S;
        alb = texture2D(tD, ux).rgb * w.x + texture2D(tD, uy).rgb * w.y + texture2D(tD, uz).rgb * w.z;
        arm = texture2D(tA, ux).rgb * w.x + texture2D(tA, uy).rgb * w.y + texture2D(tA, uz).rgb * w.z;
        vec3 nx = fvNor(tN, ux), ny = fvNor(tN, uy), nz = fvNor(tN, uz);
        nx = vec3(nx.xy + N.zy, abs(nx.z) * N.x);
        ny = vec3(ny.xy + N.xz, abs(ny.z) * N.y);
        nz = vec3(nz.xy + N.xy, abs(nz.z) * N.z);
        nrm = normalize(nx.zyx * w.x + ny.xzy * w.y + nz.xyz * w.z);
      }`;
  }

  // Patch a MeshStandardMaterial so its fragment code below computes albedo (fvAlb), world normal
  // (fvNrm), roughness (fvRough) and occlusion (fvAO) from world position vFvW and normal vFvN.
  patch(mat, uniforms, decl, body, cacheKey) {
    for (const uo of Object.values(uniforms)) {
      const k = Object.keys(this.tex).find((k) => this.tex[k] === uo.value);
      if (k) this.texSlots.push({ uo, k });
    }
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uniforms);
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vFvW, vFvN;")
        .replace("#include <fog_vertex>", `#include <fog_vertex>
          vec4 fvP = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            fvP = instanceMatrix * fvP;
          #endif
          vFvW = (modelMatrix * fvP).xyz;
          vFvN = normalize(inverseTransformDirection(transformedNormal, viewMatrix));`);
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vFvW, vFvN;\n" + FV.Env.GLSL + decl)
        .replace("#include <map_fragment>", `vec3 fvAlb, fvNrm; float fvRough = 1.0, fvAO = 1.0, fvSh = 1.0;
          { ${body} }
          diffuseColor.rgb *= fvAlb;`)
        .replace("#include <roughnessmap_fragment>", "float roughnessFactor = roughness * fvRough;")
        .replace("#include <normal_fragment_maps>", "normal = normalize((viewMatrix * vec4(fvNrm, 0.0)).xyz);")
        .replace("#include <aomap_fragment>", `reflectedLight.indirectDiffuse *= fvAO; reflectedLight.indirectSpecular *= fvAO;
          reflectedLight.directDiffuse *= mix(1.0, fvAO, 0.6) * fvSh; reflectedLight.directSpecular *= fvSh;`);
    };
    mat.customProgramCacheKey = () => cacheKey;
    return mat;
  }

  // ------------------------------------------------------------ terrain
  // Polar grid around the pad, rings closer together near the middle.
  terrainGeometry(NR, NA, RMAX) {
    const n = 1 + NR * NA, pos = new Float32Array(n * 3);
    for (let i = 1; i <= NR; i++) {
      const r = RMAX * Math.pow(i / NR, 2.4);
      for (let j = 0; j < NA; j++) {
        const a = (j / NA) * Math.PI * 2, x = Math.cos(a) * r, z = Math.sin(a) * r, k = 1 + (i - 1) * NA + j;
        pos[3 * k] = x; pos[3 * k + 1] = this.H(x, z); pos[3 * k + 2] = z;
      }
    }
    const idx = new Uint32Array(3 * NA + 6 * (NR - 1) * NA);
    let w = 0;
    for (let j = 0; j < NA; j++) { idx[w++] = 0; idx[w++] = 1 + ((j + 1) % NA); idx[w++] = 1 + j; }
    for (let i = 1; i < NR; i++) for (let j = 0; j < NA; j++) {
      const a = 1 + (i - 1) * NA + j, b = 1 + (i - 1) * NA + ((j + 1) % NA), c = a + NA, d = b + NA;
      idx[w++] = a; idx[w++] = b; idx[w++] = c; idx[w++] = b; idx[w++] = d; idx[w++] = c;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    return geo;
  }

  // Height of the ground as drawn: the live terrain mesh's own triangles, not H. They differ on slopes
  // further out, where things laid flat on H (roads, baked shadows) sank into the mesh.
  meshY(x, z) {
    const { NR, NA, RMAX } = this.grid, r = Math.hypot(x, z), V = (i, j) => {
      if (i < 1) return [0, 0, 0];
      const R = RMAX * Math.pow(i / NR, 2.4), a = (j / NA) * Math.PI * 2;
      const X = Math.cos(a) * R, Z = Math.sin(a) * R;
      return [X, this.H(X, Z), Z];
    };
    const fj = ((((Math.atan2(z, x) / (Math.PI * 2)) % 1) + 1) % 1) * NA, j = Math.floor(fj);
    // Rings are straight between spokes, so a point can lie just inside the next one: try both.
    const i0 = Math.min(NR - 1, Math.floor(NR * Math.pow(r / RMAX, 1 / 2.4)));
    for (const i of [i0, i0 + 1, i0 - 1]) {
      if (i < 1 || i >= NR) continue;
      const a = V(i, j), b = V(i, j + 1), c = V(i + 1, j), d = V(i + 1, j + 1);
      for (const [p, q, s] of [[a, b, c], [b, d, c]]) {
        const D = (q[2] - s[2]) * (p[0] - s[0]) + (s[0] - q[0]) * (p[2] - s[2]);
        const u = ((q[2] - s[2]) * (x - s[0]) + (s[0] - q[0]) * (z - s[2])) / D, v = ((s[2] - p[2]) * (x - s[0]) + (p[0] - s[0]) * (z - s[2])) / D;
        if (u >= -1e-6 && v >= -1e-6 && u + v <= 1 + 1e-6) return u * p[1] + v * q[1] + (1 - u - v) * s[1];
      }
    }
    return this.H(x, z);
  }

  buildTerrain() {
    this.grid = { NR: 440, NA: 900, RMAX: 25000 };
    const map = this.paintMap();
    const geo = this.terrainGeometry(this.grid.NR, this.grid.NA, this.grid.RMAX); // to 25 km: with lighter haze a closer edge showed
    const L = this.lake, T = this.tex;
    const u = {
      tSandD: { value: T.sand_diff }, tSandN: { value: T.sand_nor }, tSandA: { value: T.sand_arm },
      tStD: { value: T.stony_diff }, tStN: { value: T.stony_nor }, tStA: { value: T.stony_arm },
      tLakeD: { value: T.lake_diff }, tLakeN: { value: T.lake_nor }, tRockD: { value: T.rock_diff }, tRockN: { value: T.rock_nor },
      uNoise: { value: this.noiseTex }, uMap: { value: map.tex }, uExt: { value: map.EXT },
      uLake: { value: new THREE.Vector4(L.x, L.z, L.a, L.b) }, uLakeRot: { value: L.rot }, uSunW: { value: this.sunDir },
    };
    const decl = `uniform sampler2D tSandD, tSandN, tSandA, tStD, tStN, tStA, tLakeD, tLakeN, tRockD, tRockN, uNoise, uMap;
      uniform float uExt, uLakeRot; uniform vec4 uLake;
      #ifdef FV_POM
      // 3D ground (cinematic): parallax occlusion mapping. March the view ray down into the photo's
      // height map (packed in the ARM texture's unused blue channel) to find which pebble it hits,
      // then march from there towards the sun to see whether other pebbles shade it.
      uniform vec3 uSunW;
      vec2 fvPom(sampler2D H, vec2 uv, vec3 T, vec3 B, vec3 N, float depth, out float sh) {
        vec3 V = normalize(cameraPosition - vFvW), Vt = vec3(dot(V, T), dot(V, B), dot(V, N));
        vec2 gx = dFdx(uv), gy = dFdy(uv);
        const int NS = 48;
        float layer = 1.0 / float(NS);
        vec2 d = -Vt.xy / max(Vt.z, 0.18) * depth * layer, p = uv;
        float cur = 0.0, hd = 1.0 - textureGrad(H, p, gx, gy).b, prev = hd;
        for (int i = 0; i < NS; i++) {
          if (cur >= hd) break;
          p += d; cur += layer; prev = hd;
          hd = 1.0 - textureGrad(H, p, gx, gy).b;
        }
        float a = hd - cur, b = prev - (cur - layer), w = clamp(a / (a - b + 1e-5), 0.0, 1.0);
        p -= d * w; cur -= layer * w;
        sh = 1.0;
        vec3 Lt = vec3(dot(uSunW, T), dot(uSunW, B), dot(uSunW, N));
        if (Lt.z > 0.02) {
          vec2 ld = Lt.xy / max(Lt.z, 0.1) * depth / 16.0, q = p;
          float lc = cur, occ = 0.0;
          for (int i = 1; i <= 16; i++) {
            q += ld; lc -= 1.0 / 16.0;
            if (lc <= 0.0) break;
            occ = max(occ, clamp((lc - (1.0 - textureGrad(H, q, gx, gy).b)) * 10.0, 0.0, 1.0) * (1.0 - float(i) / 17.0));
          }
          sh = 1.0 - 0.85 * occ;
        }
        return p;
      }
      #endif
      // Large-scale relief for distant slopes: ridged noise (gullies) plus two finer octaves, as a
      // height field whose gradient bends the normal. Smooth at any zoom, nothing repeats visibly.
      float fvRelief(vec2 q){
        return (1.0 - abs(2.0 * texture2D(uNoise, q / 420.0).r - 1.0)) + 0.35 * texture2D(uNoise, q / 110.0).r + 0.12 * texture2D(uNoise, q / 31.0).r;
      }
      // Distant scrub: one dark dot per bush on a jittered 6 m grid (about 65% of cells), with
      // anti-aliasing: once a dot is smaller than a pixel, its average darkening is used instead.
      vec2 fvH2(vec2 q){ q = vec2(dot(q, vec2(127.1, 311.7)), dot(q, vec2(269.5, 183.3))); return fract(sin(q) * 43758.5453); }
      // A bush stands up, a dot lies flat: seen at a grazing angle a dot squashes into a dash, so
      // each dot is stretched along the line of sight (vd, by k) to look round on screen.
      float fvScrub(vec2 q, vec2 vd, float k){
        vec2 c = floor(q / 6.0), f = fract(q / 6.0); float m = 0.0;
        for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
          vec2 o = vec2(i, j), h = fvH2(c + o), h2 = fvH2(c + o + 17.3);
          vec2 dv = f - o - (0.15 + 0.7 * h);
          float along = dot(dv, vd), across = dot(dv, vec2(-vd.y, vd.x));
          float r = (0.05 + 0.15 * h2.x * h2.x) * (0.85 + 0.3 * h.y), d = length(vec2(along / k, across));
          float occ = 0.25 + 0.6 * texture2D(uNoise, (c + o) * 6.0 / 170.0).r;   // patchy density
          m = max(m, step(1.0 - occ, h2.y) * smoothstep(r, r * 0.3, d) * (0.6 + 0.4 * h.x));
        }
        float fw = length(fwidth(q)) / 6.0;
        return mix(m, 0.05, smoothstep(0.12, 0.5, fw));
      }
      // Ranges a few tens of kilometres long, with ridges and foothills: 0 in the valleys, 1 on the crests.
      float fvLand(vec2 p){
        float home = 1.0 - smoothstep(38000.0, 95000.0, length(p));
        p = mat2(0.8, -0.6, 0.6, 0.8) * p;
        float a = 1.0 - abs(2.0 * texture2D(uNoise, p / 61000.0 + 0.2).r - 1.0), b = 1.0 - abs(2.0 * texture2D(uNoise, p.yx / 23000.0).r - 1.0);
        // Ranges in some regions, plains in others; ranges around the modelled ones near the pad.
        float w = max(home, smoothstep(0.4, 0.62, texture2D(uNoise, p / 270000.0 + 0.6).r * 0.65 + texture2D(uNoise, p.yx / 88000.0).r * 0.35));
        return (a * a * 0.55 + a * b * 0.35 + a * texture2D(uNoise, p / 6100.0).r * 0.2) * (0.16 + 0.84 * w) + 0.12 * (1.0 - w);
      }
      vec3 fvReliefN(vec2 q, vec3 N, float amp){
        float e = 3.0, h0 = fvRelief(q), hx = fvRelief(q + vec2(e, 0.0)), hz = fvRelief(q + vec2(0.0, e));
        return normalize(N - vec3(hx - h0, 0.0, hz - h0) * (amp / e));
      }`;
    // Photo ground at two scales and rotations blended by noise (no visible tiling), stony patches,
    // the cracked lakebed, rock on slopes and peaks; tinted by the site map; normals fade with range.
    const body = `
      vec3 Ng = normalize(vFvN); vec2 p = vFvW.xz;
      float dist = length(vFvW - cameraPosition);
      float fd = 1.0 - smoothstep(60.0, 700.0, dist);
      // Photo albedo fades to its average colour with range: a texture that repeats every few metres
      // shows as a regular pattern through a long lens. Variation far away comes from noise instead.
      float fa = 1.0 - smoothstep(120.0, 600.0, dist);
      #define NF(t, v) mix(textureLod(t, vec2(0.5), 20.0).rgb, v, fa)
      const float C = 0.80902, S = 0.58779;
      vec2 uA = p / 2.1, uB = vec2(C * p.x - S * p.y, S * p.x + C * p.y) / 5.3;
      vec3 TA = fvTan(vec3(1.0, 0.0, 0.0), Ng), BA = fvTan(vec3(0.0, 0.0, 1.0), Ng);
      vec3 TB = fvTan(vec3(C, 0.0, -S), Ng), BB = fvTan(vec3(S, 0.0, C), Ng);
      float wB = smoothstep(0.36, 0.64, texture2D(uNoise, p / 29.0).r);
      float pomK = 0.0, shA = 1.0, shS = 1.0;
      #ifdef FV_POM
      pomK = 1.0 - smoothstep(12.0, 26.0, dist);
      if (pomK > 0.0) { wB *= 1.0 - pomK; uA = fvPom(tSandA, uA, TA, BA, Ng, 0.035 / 2.1 * pomK, shA); }
      #endif
      vec3 alb = NF(tSandD, mix(texture2D(tSandD, uA).rgb, texture2D(tSandD, uB).rgb, wB));
      vec3 nrm = normalize(mix(fvToW(fvNor(tSandN, uA), TA, BA, Ng), fvToW(fvNor(tSandN, uB), TB, BB, Ng), wB));
      vec3 arm = mix(texture2D(tSandA, uA).rgb, texture2D(tSandA, uB).rgb, wB);
      // Stony patches.
      float ws = smoothstep(0.55, 0.7, texture2D(uNoise, p / 83.0).r + 0.3 * (texture2D(uNoise, p / 13.0).r - 0.5));
      if (ws > 0.001) {
        // Two copies at different scales and angles, blended by noise: one copy repeating every
        // 2.7 m lines up into a lattice (a honeycomb from above).
        vec2 uS = p / 2.7, uS2 = vec2(C * p.x - S * p.y, S * p.x + C * p.y) / 4.3 + 0.37;
        float wS = smoothstep(0.3, 0.7, texture2D(uNoise, p / 17.0 + 0.5).r);
        #ifdef FV_POM
        if (pomK > 0.0) { wS *= 1.0 - pomK; uS = fvPom(tStA, uS, TA, BA, Ng, 0.06 / 2.7 * pomK, shS); }
        #endif
        vec3 dS = mix(texture2D(tStD, uS).rgb, texture2D(tStD, uS2).rgb, wS);
        ws = clamp(ws * 1.6 - 0.6 * (1.0 - dot(dS, vec3(0.6))), 0.0, 1.0) * (1.0 - 0.6 * smoothstep(40.0, 220.0, dist));
        alb = mix(alb, NF(tStD, dS), ws);
        nrm = normalize(mix(nrm, normalize(mix(fvToW(fvNor(tStN, uS), TA, BA, Ng), fvToW(fvNor(tStN, uS2), TB, BB, Ng), wS)), ws));
        arm = mix(arm, mix(texture2D(tStA, uS).rgb, texture2D(tStA, uS2).rgb, wS), ws);
      }
      // Lakebed.
      float c = cos(uLakeRot), s = sin(uLakeRot); vec2 dl = p - uLake.xy;
      float lake = smoothstep(1.05, 0.62, length(vec2((dl.x * c + dl.y * s) / uLake.z, (-dl.x * s + dl.y * c) / uLake.w)));
      if (lake > 0.001) {
        vec2 uL = p / 3.4;
        alb = mix(alb, NF(tLakeD, texture2D(tLakeD, uL).rgb) * vec3(1.12, 1.1, 1.06), lake);
        // (No lakebed normal map: the lake is over 1 km away, where photo normals have faded out,
        // and the texture unit is needed for the cinematic sky light and flame shadows.)
        arm = mix(arm, vec3(1.0, 0.95, 0.0), lake);
      }
      // Beyond the hills: broad ranges and valleys as colour and slope only (see fvLand).
      float landK = smoothstep(11000.0, 23000.0, length(p)), landH = 0.0; vec3 landN = Ng;
      if (landK > 0.0) {
        landH = fvLand(p);
        landN = normalize(Ng - vec3(fvLand(p + vec2(500.0, 0.0)) - landH, 0.0, fvLand(p + vec2(0.0, 500.0)) - landH) * 3.4 * landK);
      }
      // Macro tint from the site map and large-scale variation (breaks up repetition far away).
      vec3 base = vec3(0.485, 0.356, 0.202);
      vec3 tint = texture2D(uMap, clamp(p / uExt + 0.5, 0.001, 0.999)).rgb / base;
      alb *= mix(vec3(1.0), tint, 0.5 * (1.0 - lake * 0.8));
      // (Patterns a few hundred metres across repeat; from kilometres up the repeats showed as a weave.)
      float hi = smoothstep(2500.0, 9000.0, dist);
      alb *= mix(0.86 + 0.28 * texture2D(uNoise, p / 190.0).r, 1.0, hi);
      alb *= mix(0.84 + 0.2 * texture2D(uNoise, p / 53.0).r + 0.12 * texture2D(uNoise, p / 17.0).r, 1.0, max(fa, hi));
      float al = dot(alb, vec3(0.3, 0.59, 0.11));
      alb = mix(vec3(al), alb, 0.62) * vec3(1.08, 1.02, 0.94) * 1.18;
      // Rock on slopes and peaks (biplanar, two scales).
      float slope = 1.0 - Ng.y, n2 = texture2D(uNoise, p / 37.0).r;
      float rk = clamp(smoothstep(0.14, 0.4, slope + (n2 - 0.5) * 0.25) + smoothstep(40.0, 220.0, vFvW.y) * 0.6, 0.0, 1.0);
      vec3 farN = landN;
      alb *= mix(vec3(1.0), mix(0.86, 1.12, texture2D(uNoise, p / 15000.0).r) * mix(vec3(1.22, 1.26, 1.34), vec3(0.74, 0.76, 0.82), smoothstep(0.38, 0.86, landH)), landK);
      if (rk > 0.001) {
        // Triplanar with smooth weights: blend the three projections instead of switching between
        // them, which left blocky patches with straight seams on the hills.
        vec3 tw = pow(abs(Ng), vec3(4.0)); tw /= dot(tw, vec3(1.0));
        vec2 ux = vFvW.zy, uy = vFvW.xz, uz = vFvW.xy;
        vec3 TX = fvTan(vec3(0.0, 0.0, 1.0), Ng), TY = fvTan(vec3(1.0, 0.0, 0.0), Ng), TZ = TY;
        vec3 BX = fvTan(vec3(0.0, 1.0, 0.0), Ng), BY = fvTan(vec3(0.0, 0.0, 1.0), Ng), BZ = BX;
        #define TRI_D(S) (texture2D(tRockD, ux / S).rgb * tw.x + texture2D(tRockD, uy / S).rgb * tw.y + texture2D(tRockD, uz / S).rgb * tw.z)
        #define TRI_N(S, k) normalize(fvToW(fvNor(tRockN, ux / S) * k, TX, BX, Ng) * tw.x + fvToW(fvNor(tRockN, uy / S) * k, TY, BY, Ng) * tw.y + fvToW(fvNor(tRockN, uz / S) * k, TZ, BZ, Ng) * tw.z)
        vec3 rock = NF(tRockD, mix(TRI_D(7.0), TRI_D(53.0), 0.5)) * vec3(1.1, 1.04, 0.97) * (0.92 + 0.12 * sin(vFvW.y * 0.11 + n2 * 9.0));
        // Mountains seen from km away: procedural relief (not faded with range), darker
        // desert-varnish patches and steeper faces.
        rock *= (0.68 + 0.6 * texture2D(uNoise, p / 900.0).r) * (1.0 - 0.25 * smoothstep(0.35, 0.8, slope));
        farN = normalize(mix(fvReliefN(p, Ng, 18.0 * (1.0 - 0.9 * hi)), landN, landK));
        alb = mix(alb, rock, rk);
        nrm = normalize(mix(nrm, TRI_N(7.0, vec3(1.0)), rk));        arm = mix(arm, vec3(0.9, 0.85, 0.0), rk);
      }
      // Distant scrub beyond the modelled bushes, not on the lakebed or steep rock.
      float scrubW = smoothstep(380.0, 520.0, dist) * (1.0 - lake) * (1.0 - smoothstep(0.3, 0.7, rk));
      if (scrubW > 0.001) {
        vec3 vw = vFvW - cameraPosition;
        vec2 vd = normalize(vw.xz + 1e-4);
        float k = clamp(0.75 / max(abs(dot(normalize(vw), Ng)), 0.05), 1.0, 4.0);
        float sc = fvScrub(p, vd, k);
        alb = mix(alb, vec3(0.15, 0.15, 0.09) * (0.8 + 0.4 * texture2D(uNoise, p / 9.0).r), 0.75 * scrubW * sc);
      }
      // Far away the photo detail fades out; keep its average darkening (occlusion, bumpy shading)
      // so there is no bright band where the fade happens.
      float aoMean = textureLod(tSandA, vec2(0.5), 20.0).r;
      fvAlb = alb * mix(0.9, 1.0, fd);
      fvNrm = normalize(mix(mix(landN, farN, rk), nrm, fd));
      fvAO = mix(aoMean, arm.r, fd);
      fvRough = mix(arm.g, 1.0, max(0.3, landK));
      fvSh = mix(shA, shS, ws);`;
    this.groundMat = this.patch(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 }), u, decl, body, "fv-ground");
    this.groundMat.defines = { FV_CLOUD_SAMPLER: "uNoise" }; // see FV.CLOUD_U: no spare texture unit
    const ground = (this.ground = new THREE.Mesh(geo, this.groundMat));
    ground.receiveShadow = true;
    this.group.add(ground);
    this.buildEarth();
  }

  // Photo rock, triplanar, for boulders and the bunker.
  rockMaterial(key, S = 1.6) {
    const T = this.tex;
    const u = { tRockD: { value: T.rock_diff }, tRockN: { value: T.rock_nor }, tRockA: { value: T.rock_arm } };
    return this.patch(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 }), u,
      "uniform sampler2D tRockD, tRockN, tRockA;",
      `vec3 a, n, r; fvTri(tRockD, tRockN, tRockA, vFvW, normalize(vFvN), ${S.toFixed(2)}, a, n, r);
       fvAlb = a * vec3(1.2, 1.08, 0.94); fvNrm = n; fvAO = r.r; fvRough = r.g;`, key);
  }

  // ------------------------------------------------------------ instancing helpers
  // Merge parts [{ geo, m (Matrix4), c (Color or fn) }] into one geometry with vertex colours.
  merge(parts, keepUv) {
    const pos = [], nor = [], col = [], uv = [];
    for (const { geo, m, c, n } of parts) {
      const g = geo.index ? geo.toNonIndexed() : geo.clone();
      g.applyMatrix4(m);
      if (!g.attributes.normal) g.computeVertexNormals();
      const p = g.attributes.position, nn = g.attributes.normal, tu = g.attributes.uv;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        pos.push(x, y, z);
        const N = n ? n(x, y, z, nn.getX(i), nn.getY(i), nn.getZ(i)) : [nn.getX(i), nn.getY(i), nn.getZ(i)];
        nor.push(N[0], N[1], N[2]);
        const cc = typeof c === "function" ? c(x, y, z) : c;
        col.push(cc.r, cc.g, cc.b);
        if (keepUv) uv.push(tu ? tu.getX(i) : 0, tu ? tu.getY(i) : 0);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    if (keepUv) geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    return geo;
  }

  // Instances in square cells of `cell` metres, one InstancedMesh per cell, so each cell is culled on
  // its own (camera and shadow passes) instead of drawing everything everywhere.
  chunked(geo, mat, items, cell, shadow = true, parent = this.group, kind = null) {
    const cells = new Map();
    for (const it of items) {
      const k = Math.floor(it.p.x / cell) + "," + Math.floor(it.p.z / cell);
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k).push(it);
    }
    for (const list of cells.values()) {
      const m = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((it, i) => { m.setMatrixAt(i, it.m); if (it.c) m.setColorAt(i, it.c); });
      m.castShadow = shadow; m.receiveShadow = true;
      m.computeBoundingSphere();
      m.userData.items = list;
      m.userData.castShadow0 = shadow;
      if (kind) (this.kinds[kind] = this.kinds[kind] || []).push(m);
      parent.add(m);
    }
  }

  // Random places on open ground (not the lot, roads, lake or steep slopes).
  // The tripod camera's view of the pad: it stands 40 m out at the sun's azimuth + 0.35 rad (see
  // scene.buildGroundCam), one spot per time of day. A plant in that wedge fills the frame, so none
  // are kept there. A filter applied after placement, so the random scenery elsewhere is unchanged.
  inTripodView(x, z) {
    for (const P of Object.values(FV.PRESETS)) {
      const a = P.az + 0.35, cx = Math.cos(a) * 40, cz = Math.sin(a) * 40, ux = -cx / 40, uz = -cz / 40;
      const t = (x - cx) * ux + (z - cz) * uz; // metres from the tripod towards the pad
      if (t < -5 || t > 42) continue;
      if (Math.abs((x - cx) * uz - (z - cz) * ux) < 2.5 + 0.2 * (40 - Math.max(0, t))) return true;
    }
    return false;
  }

  // Sun shadows on the ground for props beyond the sun's shadow map (it covers only the pad area, so
  // the buildings further out stood on the ground without one and looked like toys): each prop's
  // box (instances one by one) is projected along the sun onto the ground and the outline filled,
  // dark and see-through. Rebuilt when the sun or the shadow reach changes. Props the map covers
  // fully get their real shadows instead.
  bakeShadows() {
    if (!this.props) return;
    if (this.shadowMesh) { this.group.remove(this.shadowMesh); this.shadowMesh.geometry.dispose(); }
    const R = (this.shadowR || 45) * 0.85, s = this.sunDir, el = Math.max(0.08, s.y), k = Math.sqrt(1 - el * el) / el;
    const dx = -s.x / Math.hypot(s.x, s.z) * k, dz = -s.z / Math.hypot(s.x, s.z) * k;
    const pos = [], b = new THREE.Box3(), c = new THREE.Vector3();
    const hull = (P) => { // convex hull (monotone chain) of [x, z] points
      P.sort((a, q) => a[0] - q[0] || a[1] - q[1]);
      const cr = (o, a, q) => (a[0] - o[0]) * (q[1] - o[1]) - (a[1] - o[1]) * (q[0] - o[0]);
      const lo = [], up = [];
      for (const p of P) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
      for (let i = P.length - 1; i >= 0; i--) { const p = P[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
      return lo.slice(0, -1).concat(up.slice(0, -1));
    };
    const cast = (corners) => {
      let far = 0, g0 = Infinity;
      for (const p of corners) { far = Math.max(far, Math.hypot(p.x, p.z)); g0 = Math.min(g0, p.y); }
      if (far < R) return; // inside the real shadow map
      const P = [];
      for (const p of corners) { const h = Math.max(0, p.y - g0); P.push([p.x + dx * h, p.z + dz * h]); P.push([p.x, p.z]); }
      const H = hull(P); if (H.length < 3) return;
      let cx = 0, cz = 0; for (const [x, z] of H) { cx += x; cz += z; } cx /= H.length; cz /= H.length;
      const y = (x, z) => this.meshY(x, z) + 0.06 + 0.0003 * Math.hypot(x, z);
      for (let i = 0; i < H.length; i++) { const [ax, az] = H[i], [bx, bz] = H[(i + 1) % H.length]; pos.push(cx, y(cx, cz), cz, bx, y(bx, bz), bz, ax, y(ax, az), az); }
    };
    const boxCorners = (bb) => { const o = []; for (const X of [bb.min.x, bb.max.x]) for (const Y of [bb.min.y, bb.max.y]) for (const Z of [bb.min.z, bb.max.z]) o.push(new THREE.Vector3(X, Y, Z)); return o; };
    this.props.updateMatrixWorld(true);
    for (const o of this.props.children) {
      if (!o.visible) continue;
      if (o.isInstancedMesh && o.userData.items) {
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        const gb = o.geometry.boundingBox, m = new THREE.Matrix4();
        o.userData.items.forEach((it, i) => { o.getMatrixAt(i, m); if (m.elements[0] === 0 && m.elements[5] === 0) return; cast(boxCorners(gb).map((p) => p.applyMatrix4(m).applyMatrix4(o.matrixWorld))); });
        continue;
      }
      // Groups: each child mesh on its own (an L-shaped building, a tower's posts), small parts skipped.
      o.traverse((m) => {
        if (!m.isMesh || m.material.transparent || !m.castShadow) return;
        b.setFromObject(m); b.getSize(c);
        if (c.x * c.y * c.z < 0.02 && Math.max(c.x, c.y, c.z) < 1.5) return;
        if (m.geometry.boundingBox == null) m.geometry.computeBoundingBox();
        cast(boxCorners(m.geometry.boundingBox).map((p) => p.applyMatrix4(m.matrixWorld)));
      });
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    const mat = new THREE.MeshBasicMaterial({ color: 0x2a2018, transparent: true, opacity: 0.42, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    // Overlapping shadows must not darken twice: stencil each pixel once.
    mat.stencilWrite = true; mat.stencilRef = 1; mat.stencilFunc = THREE.NotEqualStencilFunc; mat.stencilZPass = THREE.ReplaceStencilOp;
    this.shadowMesh = new THREE.Mesh(g, mat);
    this.shadowMesh.renderOrder = 2;
    this.group.add(this.shadowMesh);
  }

  // Plant detail for the quality level: "full" (High), "mid" (Medium: a share of the grass), "light" (plants cast no shadows, no grass) or "min" (also no scrub beyond the near ring).
  setDetail(level) {
    const k = this.kinds;
    const full = level === "full", mid = level === "mid";
    for (const m of [...(k.bushNear || []), ...(k.rockSmall || [])]) m.castShadow = (full || mid) && m.userData.castShadow0;
    // Each cell's instances are in random order, so drawing only the first few thins it evenly.
    for (const [kind, share] of [["grass", 0.6], ["grassLow", 0.4], ["grassTall", 0.3]]) for (const m of k[kind] || []) {
      m.visible = full || mid;
      m.count = full ? m.userData.items.length : Math.ceil(m.userData.items.length * share);
    }
    for (const m of k.bushFar || []) m.visible = level !== "min";
  }

  // Hide the props within r metres of (x, z) (where a flight lands: no rocket on a roof), showing any
  // hidden for the previous flight again. Instanced ones are hidden one instance at a time.
  keepClear(x, z, r) {
    const zero = new THREE.Matrix4().makeScale(0, 0, 0), v = new THREE.Vector3(), sph = new THREE.Sphere();
    for (const o of this.props.children) {
      if (o.isInstancedMesh && o.userData.items) {
        o.userData.items.forEach((it, i) => o.setMatrixAt(i, Math.hypot(it.p.x - x, it.p.z - z) < r + 8 ? zero : it.m));
        o.instanceMatrix.needsUpdate = true;
        continue;
      }
      new THREE.Box3().setFromObject(o).getBoundingSphere(sph);
      v.copy(sph.center);
      o.visible = !(Math.hypot(v.x - x, v.z - z) < r + sph.radius);
    }
    this.bakeShadows();
  }

  // Graded or driven on: no plants or rocks.
  cleared(x, z) {
    const S = FV.SITE;
    if (FV.inRect(S.graded, x, z, 2) || S.lots.some((L) => FV.inRect(L, x, z, 2))) return true;
    if (FV.roadDist(x, z) < 1.5) return true;
    return false;
  }

  scatter(n, r0, r1, maxSlope = 0.25) {
    const out = [];
    for (let i = 0; i < n; i++) {
      const r = Math.sqrt(r0 * r0 + this.rnd() * (r1 * r1 - r0 * r0)), a = this.rnd() * Math.PI * 2;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (this.cleared(x, z)) continue;
      if (this.lakeMask(x, z) > 0) continue;
      if (r > 2200 && this.slope(x, z) > maxSlope) continue;
      out.push([x, this.H(x, z), z]);
    }
    return out;
  }

  // ------------------------------------------------------------ plants
  // Leaf atlas: small olive leaves on twigs (top 90%), a solid bark strip (bottom 6%) for stems.
  leafTexture() {
    const N = 512, c = document.createElement("canvas"); c.width = c.height = N;
    const x = c.getContext("2d");
    x.fillStyle = "#4a3f33"; x.fillRect(0, N * 0.94, N, N * 0.06);
    const top = N * 0.9;
    x.lineCap = "round";
    for (let i = 0; i < 70; i++) {          // twigs
      const x0 = this.rnd() * N, y0 = this.rnd() * top, a = this.rnd() * 6.28, l = 30 + this.rnd() * 80;
      x.strokeStyle = `rgba(${70 + this.rnd() * 30},${58 + this.rnd() * 20},${44},0.9)`; x.lineWidth = 1.2 + this.rnd() * 1.3;
      x.beginPath(); x.moveTo(x0, y0); x.lineTo(x0 + Math.cos(a) * l, y0 + Math.sin(a) * l); x.stroke();
    }
    for (let i = 0; i < 1500; i++) {        // leaves, denser towards the middle of each card
      const rr = Math.pow(this.rnd(), 0.7) * N * 0.46, a = this.rnd() * 6.28;
      const px = N / 2 + Math.cos(a) * rr, py = top / 2 + Math.sin(a) * rr * 0.95;
      if (py < 2 || py > top - 2) continue;
      const g = 70 + this.rnd() * 55, k = this.rnd();
      x.fillStyle = `rgb(${Math.round(g * (0.78 + 0.2 * k))},${Math.round(g * 0.95 + 12)},${Math.round(g * 0.5)})`;
      x.save(); x.translate(px, py); x.rotate(this.rnd() * 6.28);
      x.beginPath(); x.ellipse(0, 0, 2.2 + this.rnd() * 1.8, 5 + this.rnd() * 4, 0, 0, 7); x.fill(); x.restore();
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = this.aniso;
    return t;
  }

  // Plants sway in the decorative wind (the windsock's): bending more towards the top, in slow
  // gusts that roll across the ground, plus a quicker flutter. amp: metres of lean per metre^2 of
  // height. Driven by flight time, so scrubbing and export match.
  // upright: light both faces of each card from above (a two-sided material turns the normal round on
  // its back faces, which left half the grass dark).
  sway(mat, amp, upright = false) {
    const u = { uSwayT: this.swayT, uSwayW: { value: this.wind }, uSwayAmp: { value: amp } };
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader = "uniform float uSwayT, uSwayAmp; uniform vec3 uSwayW;\n" + sh.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>
        {
          float hgt = max(transformed.y, 0.0);
          vec3 wp = vec3(0.0), lw = uSwayW;
          #ifdef USE_INSTANCING
            wp = instanceMatrix[3].xyz;
            lw = transpose(mat3(instanceMatrix)) * uSwayW / max(dot(instanceMatrix[0].xyz, instanceMatrix[0].xyz), 1e-6);
          #endif
          float ph = dot(wp.xz, vec2(0.21, 0.17));
          float gust = 0.55 + 0.45 * sin(uSwayT * 0.6 - dot(wp.xz, uSwayW.xz) * 0.05 + wp.x * 0.003);
          float s = (0.55 + 0.3 * sin(uSwayT * 1.9 + ph) + 0.15 * sin(uSwayT * 4.3 + ph * 1.7)) * gust;
          transformed += lw * uSwayAmp * hgt * hgt * s;
          transformed.xz += vec2(0.6, -0.4) * uSwayAmp * 0.12 * hgt * sin(uSwayT * 11.0 + transformed.y * 17.0 + ph * 5.0);
        }`);
    };
    if (upright) {
      const prev = mat.onBeforeCompile;
      mat.onBeforeCompile = (sh, r) => {
        prev(sh, r);
        sh.fragmentShader = sh.fragmentShader.replace("#include <normal_fragment_begin>", "#include <normal_fragment_begin>\n  normal = normalize(vNormal);\n  nonPerturbedNormal = normal;");
      };
    }
    mat.customProgramCacheKey = () => "sway" + amp + upright;
    return mat;
  }

  // Creosote: stems from the base, leaf cards in an airy dome. Normals point out from the bush
  // centre, so the cards shade like a volume; darker inside and at the bottom.
  bushGeometry(cards, stems) {
    const parts = [], col = new THREE.Color();
    const card = (cx, cy, cz, sz) => {
      const g = new THREE.PlaneGeometry(sz, sz * 0.9);
      const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setY(i, 0.1 + uv.getY(i) * 0.9);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler((this.rnd() - 0.5) * 1.2, this.rnd() * 6.3, (this.rnd() - 0.5) * 0.8));
      parts.push({ geo: g, m: new THREE.Matrix4().compose(new THREE.Vector3(cx, cy, cz), q, new THREE.Vector3(1, 1, 1)),
        c: (x, y, z) => { const r = Math.hypot(x, z); return col.setScalar(0.42 + 0.58 * Math.min(1, y / 1.0) * (0.55 + 0.45 * Math.min(1, r / 0.6))).clone(); },
        n: (x, y, z) => { const v = new THREE.Vector3(x, (y - 0.3) * 1.3, z).normalize(); v.y = v.y * 0.7 + 0.3; return v.normalize().toArray(); } });
    };
    for (let i = 0; i < stems; i++) {
      const a = this.rnd() * 6.3, tilt = 0.25 + this.rnd() * 0.55, len = 0.55 + this.rnd() * 0.5;
      const d = new THREE.Vector3(Math.cos(a) * Math.sin(tilt), Math.cos(tilt), Math.sin(a) * Math.sin(tilt));
      const g = new THREE.CylinderGeometry(0.006, 0.011, len, 4, 1, true);
      const uv = g.attributes.uv; for (let k = 0; k < uv.count; k++) uv.setXY(k, 0.5, 0.03);
      parts.push({ geo: g, m: new THREE.Matrix4().compose(d.clone().multiplyScalar(len / 2), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d), new THREE.Vector3(1, 1, 1)),
        c: col.setScalar(0.55).clone() });
    }
    for (let i = 0; i < cards; i++) {
      const a = this.rnd() * 6.3, r = Math.sqrt(this.rnd()) * 0.55, y = 0.3 + this.rnd() * 0.65 - r * 0.35;
      card(Math.cos(a) * r, y, Math.sin(a) * r, 0.3 + this.rnd() * 0.25 + (stems ? 0 : 0.35));
    }
    return this.merge(parts, true);
  }

  buildScrub() {
    const leaf = this.leafTexture();
    const mat = new THREE.MeshStandardMaterial({ map: leaf, vertexColors: true, alphaTest: 0.5, alphaToCoverage: true, side: THREE.DoubleSide, roughness: 0.8 });
    this.sway(mat, 0.07);
    const near = this.bushGeometry(44, 11), far = this.bushGeometry(9, 0);
    this.bush = { mat, near, far };
    const o = new THREE.Object3D(), mk = (x, y, z) => {
      const s = 0.4 + this.rnd() * this.rnd() * 1.2;
      o.position.set(x, y - 0.03, z);
      o.rotation.set(0, this.rnd() * 6.3, 0);
      o.scale.set(s * (0.8 + this.rnd() * 0.5), s * (0.75 + this.rnd() * 0.35), s * (0.8 + this.rnd() * 0.5));
      o.updateMatrix();
      const h = 0.15 + this.rnd() * 0.06, v = 1.0 + this.rnd() * 0.35;
      return { p: o.position.clone(), m: o.matrix.clone(), c: new THREE.Color().setHSL(h, 0.1 + this.rnd() * 0.12, 0.5).multiplyScalar(v) };
    };
    // Detailed bushes out to 450 m; cheap ones (9 leaf cards, no stems, no shadows) out to 3.5 km at
    // a density that thins gently with range, so distant ground isn't bare through a long lens.
    const nearItems = this.scatter(12000, 22, 600).map(([x, y, z]) => mk(x, y, z)).filter((it) => !this.inTripodView(it.p.x, it.p.z));
    const farItems = [...this.scatter(45000, 600, 1600), ...this.scatter(55000, 1600, 3800), ...this.scatter(45000, 3800, 7000)].map(([x, y, z]) => mk(x, y, z));
    this.chunked(near, mat, nearItems, 120, true, this.group, "bushNear");
    // Far bushes: solid cards, no alpha test. Alpha-tested leaf cards thin out into nothing in their
    // smaller mipmaps, which is why the scrub seemed to stop a few hundred metres out.
    const farMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide, color: 0x8a8a70 });
    this.sway(farMat, 0.07);
    this.chunked(far, farMat, farItems, 800, false, this.group, "bushFar");
    // Contact shade: a soft dark patch under each bush near the pad.
    const c2 = document.createElement("canvas"); c2.width = c2.height = 64;
    const x2 = c2.getContext("2d"), gr = x2.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, "rgba(40,30,20,0.45)"); gr.addColorStop(1, "rgba(40,30,20,0)");
    x2.fillStyle = gr; x2.fillRect(0, 0, 64, 64);
    const dmat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c2), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
    const dg = new THREE.PlaneGeometry(2.2, 2.2).rotateX(-Math.PI / 2);
    this.chunked(dg, dmat, nearItems.map((it) => {
      const s = new THREE.Vector3().setFromMatrixScale(it.m);
      o.position.copy(it.p).y += 0.03; o.rotation.set(0, 0, 0); o.scale.set(s.x, 1, s.z); o.updateMatrix();
      return { p: it.p, m: o.matrix.clone() };
    }), 120, false);
  }

  // Dry grass tufts near the pads: crossed cards of thin straw blades.
  buildGrass() {
    const N = 256, c = document.createElement("canvas"); c.width = c.height = N;
    const x = c.getContext("2d");
    x.lineCap = "round";
    for (let i = 0; i < 90; i++) {
      const bx = N / 2 + (this.rnd() - 0.5) * N * 0.35, a = (this.rnd() - 0.5) * 1.1, l = N * (0.45 + this.rnd() * 0.5);
      const g = 150 + this.rnd() * 70;
      x.strokeStyle = `rgb(${g},${Math.round(g * 0.86)},${Math.round(g * 0.6)})`; x.lineWidth = 1.5 + this.rnd() * 1.5;
      x.beginPath(); x.moveTo(bx, N); x.quadraticCurveTo(bx + Math.sin(a) * l * 0.4, N - l * 0.6, bx + Math.sin(a) * l, N - l * Math.cos(a)); x.stroke();
    }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = this.aniso;
    const parts = [];
    for (let k = 0; k < 3; k++) {
      parts.push({ geo: new THREE.PlaneGeometry(0.42, 0.32).translate(0, 0.16, 0), m: new THREE.Matrix4().makeRotationY((k / 3) * Math.PI),
        c: (X, Y) => new THREE.Color().setScalar(0.55 + 0.45 * Math.min(1, Y / 0.25)), n: () => [0, 1, 0] });
    }
    const geo = this.merge(parts, true);
    const mat = new THREE.MeshStandardMaterial({ map: tex, vertexColors: true, alphaTest: 0.5, alphaToCoverage: true, side: THREE.DoubleSide, roughness: 0.9 });
    this.sway(mat, 0.9, true);
    this.grass = { geo, mat };
    const o = new THREE.Object3D();
    const items = this.scatter(24000, 6, 420).map(([X, Y, Z]) => {
      const s = 0.6 + this.rnd() * 0.9;
      o.position.set(X, Y - 0.01, Z); o.rotation.set(0, this.rnd() * 6.3, 0); o.scale.set(s, s * (0.7 + this.rnd() * 0.6), s); o.updateMatrix();
      return { p: o.position.clone(), m: o.matrix.clone(), c: this.straw(this.rnd(), this.rnd(), 1) };
    }).filter((it) => !this.inTripodView(it.p.x, it.p.z));
    this.chunked(geo, mat, items, 120, false, this.group, "grass");
  }

  // Pale straw, as dry grass in the sun: a near-neutral warm tint (the texture carries the colour).
  // u, v: random 0..1 for hue and brightness.
  straw(u, v, light = 1) { return new THREE.Color(1.0, 0.9 + 0.06 * u, 0.72 + 0.12 * u).multiplyScalar(light * (1.25 + 0.55 * v)); }

  // Straw texture for a card of grass: a tuft of `blades` rooted in the middle `base` of the width,
  // fanning out to ragged tips. thick: blade width in texels. Built with its own mipmaps that keep the same share of solid pixels at every size: ordinary
  // ones thin alpha-tested grass out to nothing a short way off.
  strawTexture(W, H, blades, base, thick) {
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.lineCap = "round";
    for (let i = 0; i < blades; i++) {
      const f = this.rnd() - 0.5, bx = W * (0.5 + f * base), side = f * 1.2 + (this.rnd() - 0.5) * 0.7;
      const tip = Math.min(W * 0.98, Math.max(W * 0.02, bx + side * W * 0.55)), l = H * (0.97 - 0.45 * Math.abs(side)) * (0.5 + 0.5 * Math.pow(this.rnd(), 0.6));
      const g = 165 + this.rnd() * 75, green = this.rnd() < 0.12 ? 0.93 : 0.86;
      x.strokeStyle = x.fillStyle = `rgb(${Math.round(g)},${Math.round(g * green)},${Math.round(g * 0.62)})`;
      x.lineWidth = thick * (0.7 + this.rnd() * 0.7);
      x.beginPath(); x.moveTo(bx, H); x.quadraticCurveTo(bx, H - l * 0.6, tip, H - l); x.stroke();
      if (this.rnd() < 0.35) { x.beginPath(); x.ellipse(tip, H - l + 2 * thick, thick * 0.95, thick * 3.2, (tip - bx) / l, 0, 7); x.fill(); } // seed head
    }
    const levels = [];
    let share = 0;
    for (let w = W, h = H, cur = c; ; w = Math.max(1, w >> 1), h = Math.max(1, h >> 1)) {
      if (levels.length) {
        const n = document.createElement("canvas"); n.width = w; n.height = h;
        const nx = n.getContext("2d", { willReadFrequently: true }); nx.imageSmoothingQuality = "high"; nx.drawImage(cur, 0, 0, w, h); cur = n;
      }
      const d = cur.getContext("2d").getImageData(0, 0, w, h).data, out = new Uint8Array(w * h * 4), a = [];
      for (let i = 3; i < d.length; i += 4) a.push(d[i]);
      let k = 1;
      if (!levels.length) share = a.filter((v) => v > 127).length / a.length;
      else { const s = [...a].sort((p, q) => q - p), t = s[Math.min(s.length - 1, Math.floor(share * s.length))]; k = 128 / Math.max(8, t); }
      for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) { // bottom row first; faint pixels get the straw colour, no dark fringe
        const i = (py * w + px) * 4, j = ((h - 1 - py) * w + px) * 4, solid = d[i + 3] > 40;
        out[j] = solid ? d[i] : 202; out[j + 1] = solid ? d[i + 1] : 174; out[j + 2] = solid ? d[i + 2] : 126; out[j + 3] = Math.min(255, d[i + 3] * k);
      }
      levels.push({ data: out, width: w, height: h });
      if (w === 1 && h === 1) break;
    }
    const t = new THREE.DataTexture(levels[0].data, W, H);
    t.mipmaps = levels; t.generateMipmaps = false;
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = this.aniso; t.needsUpdate = true;
    return t;
  }

  // Is (x, z) under something standing on the ground (a slab, a truck, a container)? Tested in each
  // part's own axes, so turned slabs are exact. Built on first use, once the site exists.
  onProp(x, z) {
    const C = 10;
    if (!this._feet) {
      this._feet = new Map();
      const add = (geo, m) => {
        if (!geo.boundingBox) geo.computeBoundingBox();
        const w = geo.boundingBox.clone().applyMatrix4(m);
        if (w.min.y > this.H((w.min.x + w.max.x) / 2, (w.min.z + w.max.z) / 2) + 0.45) return; // well clear of the ground
        const f = { inv: m.clone().invert(), b: geo.boundingBox, y: w.min.y + 0.05 };
        for (let i = Math.floor((w.min.x - 1) / C); i <= Math.floor((w.max.x + 1) / C); i++) for (let j = Math.floor((w.min.z - 1) / C); j <= Math.floor((w.max.z + 1) / C); j++) {
          const k = i + "," + j;
          if (!this._feet.has(k)) this._feet.set(k, []);
          this._feet.get(k).push(f);
        }
      };
      this.props.updateMatrixWorld(true);
      this.props.traverse((o) => {
        if (!o.isMesh || o.material.transparent) return;
        if (o.isInstancedMesh) for (const it of o.userData.items || []) add(o.geometry, it.m);
        else add(o.geometry, o.matrixWorld);
      });
    }
    const v = new THREE.Vector3(), g = 0.15;
    return (this._feet.get(Math.floor(x / C) + "," + Math.floor(z / C)) || []).some((f) => {
      v.set(x, f.y, z).applyMatrix4(f.inv);
      return v.x > f.b.min.x - g && v.x < f.b.max.x + g && v.y > f.b.min.y - g && v.y < f.b.max.y + g && v.z > f.b.min.z - g && v.z < f.b.max.z + g;
    });
  }

  // Where the tall grass grows: near, 0 at the edge of the levelled ground to 1 some 100 m beyond it;
  // patch, noise that breaks it into stands.
  meadow(x, z) {
    let d = Infinity;
    for (const L of [FV.SITE.graded, ...FV.SITE.lots]) {
      const lc = Math.cos(L.rot), ls = Math.sin(L.rot), dx = x - L.cx, dz = z - L.cz;
      d = Math.min(d, Math.hypot(Math.max(0, Math.abs(dx * lc + dz * ls) - L.hx), Math.max(0, Math.abs(-dx * ls + dz * lc) - L.hz)));
    }
    return { near: Math.min(1, Math.max(0, (d - 12) / 85)), patch: FV.Env.fbm(x / 95 + 31, z / 95 + 12, 3) };
  }

  // Two kinds of dry grass, as at FAR: short and sparse over the graded ground and the desert around
  // it, and tall, dense stands further out, in patches, starting past the edge of the site. High shows
  // all of it, Medium a thinned share (setDetail).
  buildMeadow() {
    const o = new THREE.Object3D(), G = FV.SITE.graded;
    // A stand of tufts: cards w x h at all angles, tipped a little (every third splayed well over, so the
    // stand shows from above too), scattered over a disc, taller in its middle.
    const clump = (cards, w, h, spread) => {
      const parts = [];
      for (let k = 0; k < cards; k++) {
        const b = k * 2.39996, q = Math.sqrt((k + 0.3) / cards), s = (1.12 - 0.5 * q) * (0.8 + this.rnd() * 0.45), sw = s * (0.85 + this.rnd() * 0.4);
        const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(k % 3 === 2 ? 0.95 + this.rnd() * 0.35 : (this.rnd() - 0.5) * 0.4, k * 1.9 + this.rnd(), 0, "YXZ"));
        m.setPosition(Math.cos(b) * q * spread + (this.rnd() - 0.5) * 0.2 * spread, 0, Math.sin(b) * q * spread + (this.rnd() - 0.5) * 0.2 * spread);
        const shade = 0.85 + this.rnd() * 0.25;
        parts.push({ geo: new THREE.PlaneGeometry(w * sw, h * s).translate(0, (h * s) / 2, 0), m,
          c: (X, Y) => new THREE.Color().setScalar(shade * (0.55 + 0.45 * Math.min(1, Y / (h * 0.6)))), n: () => [0, 1, 0] });
      }
      return this.merge(parts, true);
    };
    const material = (map, amp) => this.sway(new THREE.MeshStandardMaterial({ map, vertexColors: true, alphaTest: 0.5, alphaToCoverage: true, side: THREE.DoubleSide, roughness: 0.95 }), amp, true);
    const put = (list, x, z, sx, sy, light) => {
      o.position.set(x, this.H(x, z) - 0.015, z); o.rotation.set(0, this.rnd() * 6.3, 0); o.scale.set(sx, sy, sx); o.updateMatrix();
      list.push({ p: o.position.clone(), m: o.matrix.clone(), c: this.straw(this.rnd(), this.rnd(), light) });
    };

    // Short: 10-20 cm, thickest near the site, thinning out to 450 m. Kept off the pad itself.
    const low = [], lowGeo = clump(6, 0.3, 0.16, 0.3), lowMat = material(this.strawTexture(128, 64, 34, 0.55, 2.2), 1.2);
    const c = Math.cos(G.rot), s = Math.sin(G.rot);
    for (let i = 0; i < 15000; i++) {
      const u = (this.rnd() * 2 - 1) * G.hx, v = (this.rnd() * 2 - 1) * G.hz, x = G.cx + u * c - v * s, z = G.cz + u * s + v * c;
      if (FV.Env.fbm(x / 22 + 9, z / 22 - 4, 2) < 0.3 + this.rnd() * 0.3) continue; // loose patches, worn bare between
      if (Math.hypot(x, z) < 5 || FV.roadDist(x, z) < 0.8 || this.inTripodView(x, z) || this.onProp(x, z)) continue;
      put(low, x, z, 0.7 + this.rnd() * 0.8, 0.65 + this.rnd() * 0.6, 0.82);
    }
    for (let i = 0; i < 36000; i++) {
      const r = 60 + 390 * Math.pow(this.rnd(), 1.15), a = this.rnd() * 6.2832, x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (this.cleared(x, z) || this.onProp(x, z)) continue;
      put(low, x, z, 0.8 + this.rnd() * 1.0, 0.7 + this.rnd() * 0.8, 0.82);
    }
    // (No grass casts shadows: in low sun they were longer and darker than the grass itself.)
    this.chunked(lowGeo, lowMat, low, 150, false, this.group, "grassLow");

    // Tall: 45-90 cm stands about 2 m across. Distance from the site's levelled ground sets how many
    // and how tall; noise breaks them into patches.
    const tall = [], far = [], tallGeo = clump(12, 0.72, 0.66, 1.0), tallMat = material(this.strawTexture(256, 256, 64, 0.5, 2.6), 0.22);
    for (let i = 0; i < 165000; i++) {
      const r = 85 + 1515 * Math.pow(this.rnd(), 1.45), a = this.rnd() * 6.2832, x = Math.cos(a) * r, z = Math.sin(a) * r;
      const { near, patch } = this.meadow(x, z);
      if (this.rnd() > near || this.cleared(x, z) || this.lakeMask(x, z) > 0) continue;
      if (patch < 0.4 + (this.rnd() - 0.5) * 0.14) continue;
      const g = r > 500 ? 1.4 : 1; // further out: bigger stands, fewer needed
      put(r > 500 ? far : tall, x, z, g * (0.8 + this.rnd() * 0.6), (0.7 + 0.45 * near) * (0.75 + this.rnd() * 0.5), 0.78);
    }
    this.chunked(tallGeo, tallMat, tall, 250, false, this.group, "grassTall");
    this.chunked(tallGeo, tallMat, far, 700, false, this.group, "grassTall");
  }

  rockGeometry() {
    const g = new THREE.IcosahedronGeometry(1, 4), p = g.attributes.position, s = this.rnd() * 100;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const d = 1 + 0.38 * (FV.Env.fbm(x * 1.3 + s, z * 1.3 + y * 0.7, 4) - 0.5) + 0.1 * Math.sin(x * 5 + z * 3) + 0.05 * (FV.Env.fbm(x * 5 + s, y * 5 + z, 2) - 0.5);
      p.setXYZ(i, x * d, Math.max(-0.4, y * d * 0.62), z * d);
    }
    g.computeVertexNormals();
    return g;
  }

  buildRocks(sets, mat = this.rockMaterial("fv-rock", 1.4)) {
    this.rockMat = mat;
    const o = new THREE.Object3D();
    // Small rocks in clusters on the desert floor; boulders on the foothills.
    sets ||= [{ n: 1800, r0: 25, r1: 1800, s0: 0.1, s1: 0.7, cell: 120 }, { n: 900, r0: 1800, r1: 4200, s0: 1.5, s1: 7, slope: 0.6, cell: 800 }];
    for (const S of sets) {
      for (let v = 0; v < 3; v++) {
        const items = [];
        for (const [cx, , cz] of this.scatter(Math.round(S.n / 18), S.r0, S.r1, S.slope ?? 0.25)) {
          const k = 2 + Math.floor(this.rnd() * 9);
          for (let i = 0; i < k; i++) {
            const x = cx + (this.rnd() - 0.5) * S.s1 * 6, z = cz + (this.rnd() - 0.5) * S.s1 * 6;
            if (Math.hypot(x + 8, (z + 22) * 1.2) < 52) continue;
            const s = S.s0 + (S.s1 - S.s0) * Math.pow(this.rnd(), 2.4);
            o.position.set(x, this.H(x, z) - s * 0.15, z);
            o.rotation.set((this.rnd() - 0.5) * 0.4, this.rnd() * 6.3, (this.rnd() - 0.5) * 0.4);
            o.scale.set(s * (0.8 + this.rnd() * 0.5), s * (0.55 + this.rnd() * 0.4), s * (0.8 + this.rnd() * 0.5));
            o.updateMatrix();
            const l = 0.85 + this.rnd() * 0.3;
            items.push({ p: o.position.clone(), m: o.matrix.clone(), c: new THREE.Color(l * (1 + this.rnd() * 0.08), l, l * (0.92 + this.rnd() * 0.06)) });
          }
        }
        this.chunked(this.rockGeometry(), mat, items.filter((it) => !this.inTripodView(it.p.x, it.p.z)), S.cell * (S.s1 < 2 ? 3.3 : 2.5), S.s1 < 2, this.group, S.s1 < 2 ? "rockSmall" : null);
      }
    }
  }

  // Joshua tree: a leaning trunk forking into arms; each arm ends in a rosette of stiff blades over a
  // skirt of dead grey leaves.
  joshuaGeometry() {
    const parts = [], bark = new THREE.Color(0x5e5042), shag = new THREE.Color(0x8b7d68), dead = new THREE.Color(0x9a8d78);
    const M = (p, q, s = new THREE.Vector3(1, 1, 1)) => new THREE.Matrix4().compose(p, q, s);
    const up = new THREE.Vector3(0, 1, 0);
    const limb = (from, dir, len, r, depth) => {
      const q = new THREE.Quaternion().setFromUnitVectors(up, dir.clone().normalize());
      const mid = from.clone().addScaledVector(dir, len / 2);
      parts.push({ geo: new THREE.CylinderGeometry(r * 0.85, r, len, 9, 3), m: M(mid, q), c: (x, y, z) => (Math.sin(y * 40 + x * 30) > 0.3 ? shag : bark) });
      const end = from.clone().addScaledVector(dir, len);
      if (depth > 0) {
        const k = 1 + Math.floor(this.rnd() * 3);
        for (let i = 0; i < k; i++) {
          const a = this.rnd() * 6.3, d = new THREE.Vector3(Math.cos(a) * 0.8, 0.6 + this.rnd() * 0.6, Math.sin(a) * 0.8);
          limb(end, d.normalize(), 0.6 + this.rnd() * 0.9, r * 0.7, depth - 1);
        }
      } else {
        // Dead-leaf skirt, then the living rosette.
        parts.push({ geo: new THREE.ConeGeometry(r * 2.3, 0.5, 10, 1, true), m: M(end.clone().add(new THREE.Vector3(0, -0.12, 0)), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI)), c: dead });
        for (let i = 0; i < 30; i++) {
          const a = this.rnd() * 6.3, e = -0.1 + this.rnd() * 1.6;
          const d = new THREE.Vector3(Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e));
          const l = 0.32 + this.rnd() * 0.18;
          const g = 0.75 + this.rnd() * 0.4;
          parts.push({ geo: new THREE.ConeGeometry(0.022, l, 3), m: M(end.clone().addScaledVector(d, l / 2 + 0.04), new THREE.Quaternion().setFromUnitVectors(up, d)),
            c: new THREE.Color(0.26 * g, 0.33 * g, 0.16 * g) });
        }
      }
    };
    limb(new THREE.Vector3(0, 0, 0), new THREE.Vector3((this.rnd() - 0.5) * 0.3, 1, (this.rnd() - 0.5) * 0.3).normalize(), 1.6 + this.rnd() * 1.2, 0.2, 2);
    return this.merge(parts);
  }

  buildJoshuaTrees(n = 110, r0 = 70, r1 = 2600, mat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.85 })) {
    this.joshuaMat = mat;
    const o = new THREE.Object3D();
    for (let v = 0; v < 4; v++) {
      const items = this.scatter(n, r0, r1).map(([x, y, z]) => {
        const s = 0.7 + this.rnd() * 0.9;
        o.position.set(x, y - 0.05, z); o.rotation.set(0, this.rnd() * 6.3, 0); o.scale.setScalar(s); o.updateMatrix();
        return { p: o.position.clone(), m: o.matrix.clone() };
      });
      this.chunked(this.joshuaGeometry(), mat, items, 1300);
    }
  }

  // ------------------------------------------------------------ launch site
  buildSite() {
    // A fixed seed: the layout here doesn't shift when the plants or roads before it change.
    this.seed = 386225741;
    // Every prop weathered: dust from the ground, grime, and scratches on metal.
    const std = (color, { wscale, ...o } = {}) => weathered(new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...o }),
      { dust: 0.35, grime: 0.45, scratch: (o.metalness || 0) > 0.3 ? 0.45 : 0.12, scale: wscale || 1 });
    const add = (geo, mat, x, y, z, ry = 0, parent = this.props) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z); m.rotation.y = ry;
      m.castShadow = m.receiveShadow = true;
      parent.add(m);
      return m;
    };
    const box = (w, h, d, mat, x, z, ry = 0, y = 0, parent) => add(new THREE.BoxGeometry(w, h, d), mat, x, y + h / 2, z, ry, parent);
    const concrete = this.rockMaterial("fv-concrete", 0.9), steel = std(0x737b86, { roughness: 0.55, metalness: 0.6 }), dark = std(0x2a2d33, { roughness: 0.6 });
    concrete.color.set(0xd8d4cc);

    // Range cones: moulded orange PVC with two reflective collars, scuffed, sun-faded at the top and
    // dirty at the bottom, on a black rubber base.
    {
      const c = document.createElement("canvas"); c.width = 256; c.height = 512;
      const x = c.getContext("2d");
      const g = x.createLinearGradient(0, 0, 0, 512);
      g.addColorStop(0, "#f08a4a"); g.addColorStop(0.5, "#ff6a1a"); g.addColorStop(1, "#d9541a");
      x.fillStyle = g; x.fillRect(0, 0, 256, 512);
      // Collars (v = 1 at the base: canvas top is the tip).
      for (const [y0, h] of [[150, 58], [262, 46]]) {
        x.fillStyle = "#e9ecef"; x.fillRect(0, y0, 256, h);
        for (let i = 0; i < 900; i++) { x.fillStyle = `rgba(255,255,255,${0.2 + this.rnd() * 0.3})`; x.fillRect(this.rnd() * 256, y0 + this.rnd() * h, 2, 2); } // glass beads
      }
      for (let i = 0; i < 160; i++) { // scuffs and dirt
        x.fillStyle = `rgba(${60 + this.rnd() * 40},${45 + this.rnd() * 30},30,${0.05 + this.rnd() * 0.12})`;
        x.fillRect(this.rnd() * 256, 300 + this.rnd() * 212, 2 + this.rnd() * 14, 1 + this.rnd() * 3);
      }
      const dirt = x.createLinearGradient(0, 380, 0, 512); dirt.addColorStop(0, "rgba(110,85,60,0)"); dirt.addColorStop(1, "rgba(110,85,60,0.5)");
      x.fillStyle = dirt; x.fillRect(0, 380, 256, 132);
      const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = this.aniso;
      const coneMat = weathered(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55 }), { dust: 0.3, grime: 0.25, scratch: 0.05, scale: 4 });
      const rubber = std(0x1a1b1d, { roughness: 0.92, wscale: 4 });
      // Body: a lathe, points evenly up the height (so the texture's v is height); a flared foot,
      // straight sides, a rounded truncated top.
      const prof = [], H = 0.44;
      for (let i = 0; i <= 40; i++) {
        const y = (i / 40) * H, f = y / H;
        let r = 0.148 - 0.122 * f + 0.012 * Math.exp(-y / 0.008);
        if (y > H - 0.022) { const u = (y - (H - 0.022)) / 0.022; r = 0.0292 * Math.sqrt(Math.max(0, 1 - u * u)); }
        prof.push(new THREE.Vector2(Math.max(r, 0.0005), y));
      }
      const cg = new THREE.LatheGeometry(prof, 48);
      // Base: a moulded square with rounded corners and a soft edge, a raised collar round the cone.
      const sq = new THREE.Shape(), s = 0.17, rr = 0.035;
      sq.moveTo(-s + rr, -s); sq.lineTo(s - rr, -s); sq.quadraticCurveTo(s, -s, s, -s + rr); sq.lineTo(s, s - rr); sq.quadraticCurveTo(s, s, s - rr, s);
      sq.lineTo(-s + rr, s); sq.quadraticCurveTo(-s, s, -s, s - rr); sq.lineTo(-s, -s + rr); sq.quadraticCurveTo(-s, -s, -s + rr, -s);
      const bg = new THREE.ExtrudeGeometry(sq, { depth: 0.018, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.006, bevelSegments: 3, curveSegments: 6 }).rotateX(-Math.PI / 2).translate(0, 0.006, 0);
      const collar = new THREE.CylinderGeometry(0.158, 0.172, 0.02, 48);
      for (const [px, pz] of [[-3, 4], [3, 3], [-14, 3], [9, -4], [-22, 3], [12, -14]]) {
        const ry = this.rnd() * 6.28;
        add(cg, coneMat, px, 0.028, pz, ry);
        add(bg, rubber, px, 0, pz, ry);
        add(collar, rubber, px, 0.034, pz, ry);
      }
    }

    // Bunker with a blast wall facing the pads.
    box(5, 2.6, 4, concrete, 18, -60, -0.25);
    box(1.0, 2.0, 0.08, dark, 17.6, -57.9, -0.25, 0);
    box(7, 2.0, 0.4, concrete, 16.5, -53.5, -0.25);

    this.canopy(-24, -27, 0.3, 0x2c5fa8, add, box, std, steel, dark);
    this.canopy(-31, -31, 0.25, 0xb03a2e, add, box, std, steel, dark);
    // The tripod camera looks past the pad along bearing ~-105 deg (Midday) / ~-140 deg (Golden hour):
    // the white truck sits right behind the pad in the Midday tripod shot (on purpose), the red one
    // is kept a few degrees off the Golden-hour line.
    this.truck(-12, -46, 1.2, 0xe9e9e6);
    this.truck(-45, -26, 0.55, 0x8a1f1f);
    this.truck(6, -70, 2.6, 0x34495e);

    // Shipping container: corrugated steel (bump map).
    {
      const c = document.createElement("canvas"); c.width = 256; c.height = 8;
      const x = c.getContext("2d");
      for (let i = 0; i < 256; i++) { const v = 128 + 120 * Math.sign(Math.sin((i / 256) * Math.PI * 2 * 24)); x.fillStyle = `rgb(${v},${v},${v})`; x.fillRect(i, 0, 1, 8); }
      const bump = new THREE.CanvasTexture(c); bump.wrapS = bump.wrapT = THREE.RepeatWrapping; bump.repeat.set(1, 1);
      box(6.1, 2.6, 2.44, std(0x9c4a32, { roughness: 0.6, metalness: 0.35, bumpMap: bump, bumpScale: 2 }), -52, -14, 0.35);
    }

    // Windsock: striped, pointing downwind.
    {
      add(new THREE.CylinderGeometry(0.03, 0.04, 5, 8), steel, 9, 2.5, -16);
      // Nylon: faded stripes with stitched seams, a woven texture, grime and a frayed tail.
      const c = document.createElement("canvas"); c.width = 1024; c.height = 256;
      const x = c.getContext("2d");
      for (let i = 0; i < 5; i++) {
        const g = x.createLinearGradient(0, 0, 0, 256);
        const [a, b] = i % 2 ? ["#efeae0", "#e2dccf"] : ["#f2662a", "#d95420"];
        g.addColorStop(0, a); g.addColorStop(0.5, b); g.addColorStop(1, a);
        x.fillStyle = g; x.fillRect((i * 1024) / 5, 0, 1024 / 5 + 1, 256);
      }
      for (let y = 0; y < 256; y += 2) { x.fillStyle = "rgba(0,0,0,0.05)"; x.fillRect(0, y, 1024, 1); }
      for (let xx = 0; xx < 1024; xx += 2) { x.fillStyle = "rgba(255,255,255,0.04)"; x.fillRect(xx, 0, 1, 256); }
      for (let i = 1; i < 5; i++) for (let y = 0; y < 256; y += 6) { x.fillStyle = "rgba(60,40,30,0.4)"; x.fillRect((i * 1024) / 5 - 4, y, 2, 3); x.fillRect((i * 1024) / 5 + 3, y + 3, 2, 3); }
      for (let i = 0; i < 70; i++) { x.fillStyle = `rgba(90,70,50,${0.04 + this.rnd() * 0.08})`; x.beginPath(); x.ellipse(this.rnd() * 1024, this.rnd() * 256, 10 + this.rnd() * 50, 4 + this.rnd() * 20, 0, 0, 7); x.fill(); }
      x.fillStyle = "rgba(40,30,25,0.5)"; x.fillRect(0, 0, 14, 256); // hoop band
      for (let y = 0; y < 256; y += 3) { x.clearRect(1024 - 4 - this.rnd() * 10, y, 16, 3); } // frayed tail
      const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = this.aniso;
      const sockGeo = new THREE.CylinderGeometry(0.22, 0.09, 1.3, 20, 6, true).rotateZ(Math.PI / 2).translate(0.65, 0, 0);
      const uv = sockGeo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, 1 - uv.getY(i), uv.getX(i));
      this.sock = add(sockGeo, std(0xffffff, { map: tex, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.85, wscale: 3 }), 9, 4.95, -16);
      add(new THREE.TorusGeometry(0.22, 0.012, 8, 32).rotateY(Math.PI / 2), steel, 9, 4.95, -16).rotation.y = this.sock.rotation.y;
      this.sock.rotation.y = Math.atan2(-this.wind.z, this.wind.x);
    }

    // Power line roughly along the main road: wooden poles 55-68 m apart with a crossarm and
    // insulators, three thin sagging wires. Straight runs with an angle pole every kilometre or so
    // (a few degrees each), always on the north side of the road, 12-34 m from its centre line, so it never crosses it.
    const wood = new THREE.Color(0x5a4636), ins = new THREE.Color(0xb8bcc0), up = new THREE.Vector3(0, 1, 0);
    const unit = this.merge([
      { geo: new THREE.CylinderGeometry(0.11, 0.16, 10, 8).translate(0, 5, 0), m: new THREE.Matrix4(), c: wood },
      { geo: new THREE.BoxGeometry(0.1, 0.12, 2.4).translate(0, 9.45, 0), m: new THREE.Matrix4(), c: wood },
      ...[-1.1, 0, 1.1].map((dz) => ({ geo: new THREE.CylinderGeometry(0.035, 0.05, 0.2, 8), m: new THREE.Matrix4().makeTranslation(0, dz ? 9.6 : 10.05, dz), c: ins })),
    ]);
    const items = [], o = new THREE.Object3D(), wire = [];
    const zAt = (x) => -120 - (x + 4100) * (40 / 8200) - 22; // 22 m north of the main road
    const top = [];
    let px = -4170, pz = zAt(px), head = 0, run = 0;
    for (let i = 0; i < 140; i++) {
      if (i) {
        if (--run <= 0) {
          // Angle pole: turn a degree or two, aiming for a new distance from the road by the next one.
          head = -0.005 + ((this.rnd() - 0.5) * 18 - (pz - zAt(px))) / 1000;
          run = 12 + Math.floor(this.rnd() * 10);
        }
        const step = 55 + this.rnd() * 13;
        px += Math.cos(head) * step; pz += Math.sin(head) * step;
        pz = Math.max(zAt(px) - 12, Math.min(zAt(px) + 10, pz));
      }
      if (px > 4300) break;
      const x = px, z = pz, y = this.H(x, z);
      top.push([x, y, z]);
      // Each pole faces along the line (crossarm across it), leaning a little.
      const ry = i ? -Math.atan2(z - top[i - 1][2], x - top[i - 1][0]) : 0;
      o.position.set(x, y, z); o.rotation.set((this.rnd() - 0.5) * 0.03, ry, (this.rnd() - 0.5) * 0.04); o.updateMatrix();
      items.push({ p: o.position.clone(), m: o.matrix.clone() });
      if (i) {
        const [x0, y0, z0] = top[i - 1], len = Math.hypot(x - x0, z - z0), nx = -(z - z0) / len, nz = (x - x0) / len;
        const sag = 0.9 + this.rnd() * 0.6;
        for (const dz of [-1.1, 0, 1.1]) {
          const h = dz ? 9.7 : 10.15;
          for (let k = 0; k < 12; k++) {
            const f0 = k / 12, f1 = (k + 1) / 12, Y = (f) => y0 + (y - y0) * f + h - sag * 4 * f * (1 - f);
            wire.push(x0 + (x - x0) * f0 + nx * dz, Y(f0), z0 + (z - z0) * f0 + nz * dz, x0 + (x - x0) * f1 + nx * dz, Y(f1), z0 + (z - z0) * f1 + nz * dz);
          }
        }
      }
    }
    this.chunked(unit, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }), items, 600);
    this.seed = 2014325287; // (pinned again: the power line above may use more or fewer)
    this.buildRange(add, box, std, steel, dark, concrete);
    const wg = new THREE.BufferGeometry();
    wg.setAttribute("position", new THREE.Float32BufferAttribute(wire, 3));
    this.group.add(new THREE.LineSegments(wg, new THREE.LineBasicMaterial({ color: 0x202020, transparent: true, opacity: 0.45 })));
    void up;
  }

  // The rest of the range (FV.SITE): other launchers on the graded square, buildings along the road,
  // a walled compound of trailers. Repeated buildings are merged, vertex-coloured geometry drawn as
  // instances (a few draw calls for all of them).
  buildRange(add, box, std, steel, dark, concrete) {
    const C = (h) => new THREE.Color(h), M = (x, y, z, ry = 0) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry), new THREE.Vector3(1, 1, 1));
    const B = (w, h, d) => new THREE.BoxGeometry(w, h, d);
    const o = new THREE.Object3D();
    const place = (x, z, ry, c, y = 0, sx = 1) => { o.position.set(x, this.H(x, z) + y, z); o.rotation.set(0, ry, 0); o.scale.set(sx, 1, 1); o.updateMatrix(); return { p: o.position.clone(), m: o.matrix.clone(), c: c ? C(c) : undefined }; };
    const j = (a) => (this.rnd() - 0.5) * 2 * a; // jitter: nothing out here was placed with a ruler
    const vmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0.05 });

    // Office trailer, 12 x 3.6 m: white box on a skirt, windows, a door with steps, a roof cap, AC unit.
    const white = C(0xd9d6ce), skirt = C(0x7a7468), glass = C(0x1e2328), trim = C(0x6c7078);
    const tParts = [
      { geo: B(12, 2.7, 3.6), m: M(0, 2.05, 0), c: white },
      { geo: B(11.8, 0.7, 3.4), m: M(0, 0.35, 0), c: skirt },
      { geo: B(12.1, 0.12, 3.7), m: M(0, 3.45, 0), c: C(0xd9d9d6) },
      { geo: B(1.2, 1.0, 0.7), m: M(3.5, 3.95, 0), c: C(0xb8bcc0) },
      { geo: B(1.0, 2.0, 0.06), m: M(-1.5, 1.75, 1.82), c: trim },
      { geo: B(1.4, 0.5, 1.0), m: M(-1.5, 0.25, 2.3), c: C(0x9a9a96) },
    ];
    for (const sx of [-4.6, -2.9, 0.4, 2.2, 4.4]) for (const sz of [-1.81, 1.81]) if (!(sz > 0 && Math.abs(sx + 1.5) < 1)) tParts.push({ geo: B(1.1, 0.8, 0.04), m: M(sx, 2.3, sz), c: glass });
    const trailer = this.merge(tParts);
    const trailers = [];
    // Along the road, south side of the graded square, and in the compound (two rows).
    const tint = () => [0xf2f2ee, 0xe8e2d4, 0xefe9dc, 0xdfdcd4, 0xf1eee6][Math.floor(this.rnd() * 5)];
    { let x = 92; for (let i = 0; i < 6; i++) { trailers.push(place(x + j(1.5), -104 + j(2.5), Math.PI / 2 + j(0.08), tint(), 0, 0.75 + this.rnd() * 0.35)); x += 11 + this.rnd() * 9; } }
    for (let i = 0; i < 4; i++) trailers.push(place(-78 + i * 4.8 + j(0.6), -100 + j(1.5), Math.PI / 2 + 0.05 + j(0.05), tint(), 0, 0.8 + this.rnd() * 0.25));
    // The compound: trailers parked in loose rows, a few turned, gaps, some shorter.
    for (let r = 0; r < 3; r++) for (let i = 0; i < 6; i++) {
      if (this.rnd() < 0.25) continue;
      const turned = this.rnd() < 0.15;
      trailers.push(place(292 + i * 13 + j(2.5), -102 + r * 14 + j(2), (turned ? Math.PI / 2 : 0) + j(0.06), tint(), 0, 0.7 + this.rnd() * 0.4));
    }
    this.chunked(trailer, vmat, trailers, 200, true, this.props);

    // Shipping containers: corrugated sides, door bars at one end; each its own paint.
    const cParts = [{ geo: B(6.06, 2.59, 2.44), m: M(0, 1.295, 0), c: white }];
    for (let i = 0; i < 24; i++) for (const sz of [-1.235, 1.235]) cParts.push({ geo: B(0.08, 2.3, 0.04), m: M(-2.85 + i * 0.248, 1.3, sz), c: C(0xcfcfcf) });
    for (const sz of [-0.6, -0.3, 0.3, 0.6]) cParts.push({ geo: B(0.05, 2.4, 0.05), m: M(3.05, 1.3, sz), c: C(0xb0b0b0) });
    const cont = this.merge(cParts);
    const conts = [[-70, 32, 0.1, 0x8e3b2a], [-73, 27, 0.1, 0x2f5d8a], [205, -110, Math.PI / 2, 0x3f6b45], [212, -110, Math.PI / 2, 0xa7552f],
      [120, -82, 0, 0xc9b48a], [127, -82, 0, 0x7a2e26], [255, -100, 0.3, 0x2b4f7a], [40, -96, 0.05, 0x9c4a32],
      [300, -64, 0.04, 0x4d5e3c], [318, -63, -0.03, 0xa0522d], [352, -61, 1.6, 0x2b4f7a], [368, -96, 0.1, 0x8e3b2a]].map(([x, z, ry, c]) => place(x + j(1), z + j(1), ry + j(0.05), c));
    this.chunked(cont, weathered(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.35 }), { dust: 0.4, grime: 0.6, scratch: 0.3, scale: 0.6 }), conts, 200, true, this.props);

    // Sheds with a pitched roof.
    const roofG = new THREE.CylinderGeometry(1.9, 1.9, 3.4, 3, 1).rotateZ(Math.PI / 2).scale(1, 0.32, 1);
    const shed = this.merge([{ geo: B(3.2, 2.4, 3.0), m: M(0, 1.2, 0), c: C(0xd8d2c2) }, { geo: roofG, m: M(0, 2.55, 0), c: C(0x7f8890) }, { geo: B(0.9, 1.9, 0.05), m: M(0, 0.95, 1.52), c: trim }]);
    this.chunked(shed, vmat, [[70, -88, 0.1, 0], [76, -88, 0.1, 0], [-112, -60, 1.6, 0], [180, 70, 0.5, 0], [-140, 112, 0.4, 0]].map(([x, z, ry]) => place(x, z, ry)), 400, true, this.props);

    // Quonset hangar: a corrugated half-tube with end walls and a roll-up door.
    {
      const g = new THREE.Group(), R = 6.5, Lh = 20, x = 168, z = -96;
      const corr = document.createElement("canvas"); corr.width = 256; corr.height = 4;
      const cx = corr.getContext("2d");
      for (let i = 0; i < 256; i++) { const v = 150 + 90 * Math.sin((i / 256) * Math.PI * 2 * 32); cx.fillStyle = `rgb(${v},${v},${v})`; cx.fillRect(i, 0, 1, 4); }
      const bump = new THREE.CanvasTexture(corr); bump.wrapS = bump.wrapT = THREE.RepeatWrapping; bump.repeat.set(1, 6);
      const shell = new THREE.Mesh(new THREE.CylinderGeometry(R, R, Lh, 40, 1, true, -Math.PI / 2, Math.PI).rotateZ(Math.PI / 2), std(0xc4c7c9, { metalness: 0.35, roughness: 0.62, bumpMap: bump, bumpScale: 1.5, side: THREE.DoubleSide }));
      shell.castShadow = shell.receiveShadow = true;
      g.add(shell);
      for (const s of [-1, 1]) {
        const end = new THREE.Mesh(new THREE.CircleGeometry(R, 40, 0, Math.PI).rotateY(s * Math.PI / 2), std(0xe6e3dc));
        end.position.x = (s * Lh) / 2; end.castShadow = end.receiveShadow = true; g.add(end);
      }
      box(0.05, 4.2, 5, std(0x6f757c, { metalness: 0.4, roughness: 0.5 }), Lh / 2 + 0.03, 0, 0, 0, g);
      g.position.set(x, this.H(x, z), z); g.rotation.y = -0.005;
      this.props.add(g);
    }
    // Block building with a flat roof and a fenced yard; a water tank.
    {
      const bx = 232, bz = -96;
      box(22, 4.6, 13, std(0xe9e5dc, { roughness: 0.9 }), bx, bz, -0.005, this.H(bx, bz));
      box(22.3, 0.25, 13.3, std(0xf4f4f2, { roughness: 0.7 }), bx, bz, -0.005, this.H(bx, bz) + 4.6);
      box(8, 3.2, 6, std(0xd9d2c4, { roughness: 0.9 }), bx - 15, bz + 2, -0.005, this.H(bx, bz));
      // Windows, doors, a parapet and rooftop units.
      const y0 = this.H(bx, bz), glass = std(0x1c2125, { roughness: 0.08, metalness: 0.3 }), frame = std(0x8b8f94, { metalness: 0.4 });
      for (const sx of [-8, -4.5, -1, 2.5, 6]) { box(1.6, 1.1, 0.06, glass, bx + sx, bz + 6.53, -0.005, y0 + 1.6); box(1.75, 0.08, 0.12, frame, bx + sx, bz + 6.55, -0.005, y0 + 1.55); }
      box(1.1, 2.2, 0.08, std(0x5e6a74, { metalness: 0.4, roughness: 0.5 }), bx + 9, bz + 6.53, -0.005, y0);
      box(3.2, 3.4, 0.08, std(0x9aa0a5, { metalness: 0.5, roughness: 0.45 }), bx - 15, bz + 5.03, -0.005, y0); // roll-up door
      for (const [sx, sz] of [[-6, -2], [4, 3]]) box(1.6, 1.0, 1.2, std(0xc6c9cb, { metalness: 0.4, roughness: 0.5, wscale: 3 }), bx + sx, bz + sz, -0.005, y0 + 4.85);
      for (const sz of [-6.6, 6.6]) box(22.3, 0.45, 0.2, std(0xe9e5dc, { roughness: 0.9 }), bx, bz + sz, -0.005, y0 + 4.6);
      add(new THREE.CylinderGeometry(1.6, 1.6, 3.4, 24), std(0xb9b6ad, { metalness: 0.3, roughness: 0.5 }), 246, this.H(246, -84) + 1.7, -84);
    }
    // Compound wall (block, 2.4 m), with a gate gap on the road side.
    {
      const L = FV.SITE.lots[1], wall = std(0xcdbfa6, { roughness: 0.95 }), c = Math.cos(L.rot), s = Math.sin(L.rot);
      const seg = (ax, az, bx, bz) => {
        const len = Math.hypot(bx - ax, bz - az), mx = (ax + bx) / 2, mz = (az + bz) / 2;
        const wx = L.cx + mx * c - mz * s, wz = L.cz + mx * s + mz * c;
        box(len, 2.4, 0.25, wall, wx, wz, -Math.atan2(bz - az, bx - ax) - L.rot, this.H(wx, wz));
      };
      const hx = L.hx - 2, hz = L.hz - 2;
      seg(-hx, -hz, hx, -hz); seg(-hx, hz, -8, hz); seg(8, hz, hx, hz); seg(-hx, -hz, -hx, hz); seg(hx, -hz, hx, hz);
    }
    // Bunker on the north track: a low concrete block with a mound of dirt against it.
    box(6, 2.2, 5, concrete, -150, 120, 0.4, this.H(-150, 120));

    // Other launchers on the graded square, none near the camera's line to the pad.
    // A rail on a tripod stand: 3 m of 1515 aluminium extrusion, tilted a few degrees.
    const alu = std(0xc4c9cf, { metalness: 0.8, roughness: 0.35 });
    // A strut from a to b (local points) in group g.
    const strut = (g, a, b, r, mat) => {
      const d = new THREE.Vector3().subVectors(b, a), m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, d.length(), 8), mat);
      m.position.copy(a).add(b).multiplyScalar(0.5);
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
      m.castShadow = m.receiveShadow = true;
      g.add(m);
    };
    const stand = (x, z, ry, railLen, tilt) => {
      const g = new THREE.Group();
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2, foot = new THREE.Vector3(Math.cos(a) * 0.95, 0.02, Math.sin(a) * 0.95);
        strut(g, foot, new THREE.Vector3(Math.cos(a) * 0.06, 1.22, Math.sin(a) * 0.06), 0.022, steel);
        add(new THREE.CylinderGeometry(0.04, 0.05, 0.03, 12), dark, foot.x, 0.015, foot.z, 0, g);
      }
      add(new THREE.CylinderGeometry(0.1, 0.1, 0.25, 16), dark, 0, 1.3, 0, 0, g);
      const rail = new THREE.Group();
      add(B(0.038, railLen, 0.038), alu, 0, railLen / 2, 0, 0, rail);
      add(B(0.3, 0.3, 0.004), std(0x707478, { metalness: 0.5 }), 0, 0.15, 0, 0, rail); // blast plate
      rail.position.y = 1.35; rail.rotation.z = tilt;
      g.add(rail);
      g.position.set(x, this.H(x, z), z); g.rotation.y = ry;
      this.props.add(g);
    };
    stand(-47, 12, 0.4, 3, 0.08);
    stand(-43, 25, 1.2, 2.4, 0.05);
    // Small rod pads in a row: a plate on three legs, a 1 m rod.
    for (const [x, z] of [[20, -10], [23, -6], [26, -2]]) {
      const g = new THREE.Group();
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2 + 0.3;
        strut(g, new THREE.Vector3(Math.cos(a) * 0.24, 0, Math.sin(a) * 0.24), new THREE.Vector3(Math.cos(a) * 0.02, 0.33, Math.sin(a) * 0.02), 0.008, dark);
      }
      add(new THREE.CylinderGeometry(0.1, 0.1, 0.004, 32), steel, 0, 0.34, 0, 0, g);
      add(new THREE.CylinderGeometry(0.0025, 0.0025, 1.0, 6), steel, 0.03, 0.84, 0, 0, g);
      g.position.set(x, this.H(x, z), z);
      this.props.add(g);
    }
    // Rail on a trailer: a flatbed with an 8 m truss rail raised on a strut.
    {
      const g = new THREE.Group(), x = 40, z = 30;
      box(5.5, 0.35, 2.0, std(0x3a3f46, { roughness: 0.6, metalness: 0.4 }), 0, 0, 0, 0.55, g);
      for (const [wx, wz] of [[-0.6, 1.05], [-0.6, -1.05], [0.4, 1.05], [0.4, -1.05]]) add(new THREE.CylinderGeometry(0.33, 0.33, 0.22, 20).rotateX(Math.PI / 2), dark, wx, 0.33, wz, 0, g);
      add(B(1.6, 0.12, 0.12), steel, 3.4, 0.6, 0, 0, g); // tongue
      const truss = new THREE.Group();
      for (const s of [-0.12, 0.12]) add(B(0.05, 8, 0.05), steel, 0, 4, s, 0, truss);
      for (let y = 0.4; y < 8; y += 0.7) add(B(0.03, 0.03, 0.28), steel, 0, y, 0, 0, truss);
      add(B(0.04, 8, 0.04), alu, 0.08, 4, 0, 0, truss);
      truss.position.set(-2.4, 0.9, 0); truss.rotation.z = 0.18;
      g.add(truss);
      add(new THREE.CylinderGeometry(0.04, 0.04, 2.6, 8), steel, -1.3, 1.9, 0, 0, g).rotation.z = 0.75;
      g.position.set(x, this.H(x, z), z); g.rotation.y = 2.2;
      this.props.add(g);
    }
    // Static test stand: concrete slab, a steel frame holding a motor case horizontally.
    {
      const g = new THREE.Group(), x = -56, z = 36;
      box(5, 0.3, 3, concrete, 0, 0, 0, 0, g);
      for (const [px, pz] of [[-1.5, -0.8], [1.5, -0.8], [-1.5, 0.8], [1.5, 0.8]]) add(B(0.12, 1.6, 0.12), steel, px, 1.1, pz, 0, g);
      for (const pz of [-0.8, 0.8]) add(B(3.1, 0.12, 0.12), steel, 0, 1.9, pz, 0, g);
      add(B(0.2, 1.2, 1.8), steel, -1.5, 1.0, 0, 0, g); // thrust plate
      add(new THREE.CylinderGeometry(0.08, 0.08, 2.2, 20).rotateZ(Math.PI / 2), std(0x9aa0a6, { metalness: 0.7, roughness: 0.35 }), -0.3, 1.05, 0, 0, g);
      add(new THREE.CylinderGeometry(0.06, 0.1, 0.2, 20).rotateZ(Math.PI / 2), dark, 0.9, 1.05, 0, 0, g);
      g.position.set(x, this.H(x, z), z); g.rotation.y = 0.3;
      this.props.add(g);
    }
    // Round concrete blast pads.
    // Round concrete blast pads, scorched black in the middle with streaks out from it, cracked,
    // with a steel plate and expansion joints.
    {
      const N = 1024, c = document.createElement("canvas"); c.width = c.height = N;
      const x = c.getContext("2d"), C0 = N / 2;
      const soot = x.createRadialGradient(C0, C0, 10, C0, C0, C0 * 0.8);
      soot.addColorStop(0, "rgba(14,12,10,0.95)"); soot.addColorStop(0.35, "rgba(25,20,16,0.75)"); soot.addColorStop(0.7, "rgba(60,48,36,0.25)"); soot.addColorStop(1, "rgba(60,48,36,0)");
      x.fillStyle = soot; x.fillRect(0, 0, N, N);
      for (let i = 0; i < 220; i++) {
        const a = this.rnd() * 6.283, l = C0 * (0.3 + this.rnd() * 0.6);
        x.strokeStyle = `rgba(20,16,12,${0.04 + this.rnd() * 0.12})`; x.lineWidth = 2 + this.rnd() * 10;
        x.beginPath(); x.moveTo(C0, C0); x.lineTo(C0 + Math.cos(a) * l, C0 + Math.sin(a) * l); x.stroke();
      }
      x.strokeStyle = "rgba(30,26,22,0.55)"; x.lineWidth = 2;
      for (let i = 0; i < 9; i++) { // cracks
        let px = C0 + (this.rnd() - 0.5) * N * 0.7, py = C0 + (this.rnd() - 0.5) * N * 0.7, a = this.rnd() * 6.28;
        x.beginPath(); x.moveTo(px, py);
        for (let k = 0; k < 14; k++) { a += (this.rnd() - 0.5) * 1.2; px += Math.cos(a) * 18; py += Math.sin(a) * 18; x.lineTo(px, py); }
        x.stroke();
      }
      x.strokeStyle = "rgba(40,36,32,0.6)"; x.lineWidth = 5; // expansion joints
      x.beginPath(); x.moveTo(C0, 0); x.lineTo(C0, N); x.moveTo(0, C0); x.lineTo(N, C0); x.stroke();
      const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = this.aniso;
      const decal = new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.95, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
      for (const [px, pz, r] of [[-42, -4, 2.6], [46, -6, 3.2]]) {
        const y = this.H(px, pz);
        const m = add(new THREE.CylinderGeometry(r, r * 1.03, 0.12, 64), concrete, px, y + 0.06, pz);
        m.castShadow = false;
        const d = add(new THREE.CircleGeometry(r * 0.98, 64).rotateX(-Math.PI / 2), decal, px, y + 0.121, pz, this.rnd() * 6.28);
        d.castShadow = false;
        add(new THREE.BoxGeometry(0.9, 0.012, 0.9), std(0x3a3c40, { metalness: 0.35, roughness: 0.8, wscale: 3 }), px, y + 0.126, pz, 0.4).castShadow = false;
      }
    }
    // More vehicles by the buildings.
    this.truck(140, -82, 0.02, 0xd8d8d4);
    this.truck(268, -106, 3.1, 0x5b6b7a);
    this.buildFar(add, box, std, steel, dark, alu, strut);
  }

  // The pad area in the style of FAR's: concrete slabs with launch control pedestals, a tan box-truss
  // tower launcher with four rails on an I-beam base, a black gantry with stairs and a platform,
  // blast posts, a rail rack, a corrugated range shed, a telehandler and a light pole; sparse dry
  // grass on the graded ground. All placed clear of the tripod camera's lines to the pad.
  buildFar(add, box, std, steel, dark, alu, strut) {
    const V = (x, y, z) => new THREE.Vector3(x, y, z), up = V(0, 1, 0);
    const slabMat = std(0xc2bcb0, { roughness: 0.92, wscale: 0.7 });
    const tan = std(0xcdb795, { roughness: 0.62, metalness: 0.3, wscale: 1.2 });
    const black = std(0x26282b, { roughness: 0.55, metalness: 0.45 });
    const rust = std(0x6b3b22, { roughness: 0.8, metalness: 0.3, wscale: 3 });
    const groupAt = (x, z, ry = 0) => { const g = new THREE.Group(); g.position.set(x, this.H(x, z), z); g.rotation.y = ry; this.props.add(g); return g; };
    // Square tube or bar from a to b (w x w), in group g.
    const bar = (g, a, b, w, mat) => {
      const d = V().subVectors(b, a), m = new THREE.Mesh(new THREE.BoxGeometry(w, d.length(), w), mat);
      m.position.copy(a).add(b).multiplyScalar(0.5); m.quaternion.setFromUnitVectors(up, d.normalize());
      m.castShadow = m.receiveShadow = true; g.add(m); return m;
    };
    // I-beam along x, length L, height hh, flange width f.
    const ibeam = (L, hh, f, t) => {
      const s = new THREE.Shape();
      s.moveTo(-f / 2, 0); s.lineTo(f / 2, 0); s.lineTo(f / 2, t); s.lineTo(t / 2, t); s.lineTo(t / 2, hh - t); s.lineTo(f / 2, hh - t); s.lineTo(f / 2, hh);
      s.lineTo(-f / 2, hh); s.lineTo(-f / 2, hh - t); s.lineTo(-t / 2, hh - t); s.lineTo(-t / 2, t); s.lineTo(-f / 2, t); s.closePath();
      return new THREE.ExtrudeGeometry(s, { depth: L, bevelEnabled: false }).rotateY(Math.PI / 2).translate(-L / 2, 0, 0);
    };
    const slab = (g, w, d, x = 0, z = 0, ry = 0) => { const m = box(w, 0.14, d, slabMat, x, z, ry, -0.04, g); m.castShadow = false; return m; };
    // Launch control pedestal: a tan post with a grey outlet cover and a conduit stub.
    const pedestal = (x, z, ry) => {
      const g = groupAt(x, z, ry);
      box(0.24, 1.0, 0.2, tan, 0, 0, 0, 0, g);
      box(0.13, 0.17, 0.03, std(0x8d9196, { metalness: 0.4, roughness: 0.5, wscale: 6 }), 0, 0.111, 0, 0.62, g);
      box(0.26, 0.03, 0.22, tan, 0, 0, 0, 1.0, g);
    };

    // 1. Tower launcher: tan box truss (1.4 x 1.0 m, 9 m) with four aluminium rails, hinged on a pivot
    //    between two columns on an I-beam frame, leaning a few degrees, on a concrete pad.
    {
      const g = groupAt(-31, 17, 0.5);
      slab(g, 6.5, 4.6);
      const ib = ibeam(5.2, 0.3, 0.2, 0.02);
      for (const z of [-1.1, 1.1]) { const m = new THREE.Mesh(ib, tan); m.position.set(0, 0.1, z); m.castShadow = m.receiveShadow = true; g.add(m); }
      const ib2 = new THREE.Mesh(ibeam(2.6, 0.3, 0.2, 0.02), tan); ib2.rotation.y = Math.PI / 2; ib2.position.set(0.3, 0.1, 0); ib2.castShadow = true; g.add(ib2);
      for (const z of [-0.45, 0.45]) {
        bar(g, V(0, 0.4, z), V(0, 2.0, z), 0.22, tan); // pivot columns
        bar(g, V(-1.4, 0.4, z), V(0, 1.7, z), 0.1, tan); // diagonal braces
        bar(g, V(1.4, 0.4, z), V(0, 1.7, z), 0.1, tan);
      }
      add(new THREE.CylinderGeometry(0.12, 0.12, 1.25, 20).rotateX(Math.PI / 2), tan, 0, 2.0, 0, 0, g);
      for (const z of [-0.64, 0.64]) add(new THREE.CylinderGeometry(0.07, 0.07, 0.04, 6).rotateX(Math.PI / 2), black, 0, 2.0, z, 0, g);
      // Rusted plate on the base (a blast deflector).
      box(1.3, 0.02, 1.1, rust, 1.3, 0.2, 0.3, 0.42, g);
      const T = new THREE.Group(); T.position.set(0, 2.0, 0); T.rotation.z = -0.1; g.add(T);
      const W = 0.7, D = 0.5, Ht = 8.6, y0 = -1.3;
      for (const [cx, cz] of [[-W, -D], [W, -D], [-W, D], [W, D]]) bar(T, V(cx, y0, cz), V(cx, y0 + Ht, cz), 0.075, tan);
      for (const y of [y0 + 0.05, 1.7, 4.6, y0 + Ht - 0.05]) {
        bar(T, V(-W, y, -D), V(W, y, -D), 0.07, tan); bar(T, V(-W, y, D), V(W, y, D), 0.07, tan);
        bar(T, V(-W, y, -D), V(-W, y, D), 0.07, tan); bar(T, V(W, y, -D), V(W, y, D), 0.07, tan);
        // Gussets in the corners, and rusty clamp rods sticking out.
        for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) bar(T, V(sx * W, y - 0.3 * Math.sign(y - 2), sz * D * 0.55), V(sx * W * 0.62, y, sz * D), 0.05, tan);
        for (const sz of [-1, 1]) bar(T, V(-W - 0.35, y + 0.05, sz * D * 0.4), V(W + 0.35, y + 0.05, sz * D * 0.4), 0.025, rust);
      }
      for (const s of [-1, 1]) bar(T, V(-W, y0 + 0.1, s * D), V(W, 1.6, s * D), 0.06, tan); // side diagonal
      for (const [rx, rz, top] of [[-0.25, -0.1, 0.9], [-0.08, 0.1, 1.25], [0.08, -0.1, 1.1], [0.25, 0.1, 1.35]]) {
        add(new THREE.CylinderGeometry(0.028, 0.028, Ht + top, 16), alu, rx, y0 + (Ht + top) / 2 + 0.6, rz, 0, T);
      }
      // The pull rope from the top to the ground.
      const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 1, 5).translate(0, 0.5, 0), std(0x3c3226, { roughness: 1 }));
      const top = V(-W - 0.1, y0 + Ht, -D), foot = V(-W - 0.9, -2.0, -D - 0.2);
      rope.position.copy(foot); rope.quaternion.setFromUnitVectors(up, V().subVectors(top, foot).normalize()); rope.scale.y = top.distanceTo(foot);
      T.add(rope);
      pedestal(-33.6, 13.6, 0.5);
    }

    // 2. Black gantry: four posts, X bracing, a grated platform at 4.2 m with railings and a stair,
    //    the frame narrowing above it, on a concrete slab.
    {
      const g = groupAt(30, -24, -0.6);
      slab(g, 5.5, 5.5);
      const S = 1.1, Hp = 4.2, Ht = 9.2;
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        bar(g, V(sx * S, 0, sz * S), V(sx * S, Hp, sz * S), 0.12, black);
        bar(g, V(sx * S, Hp, sz * S), V(sx * 0.35, Ht, sz * 0.35), 0.09, black);
        box(0.3, 0.02, 0.3, black, sx * S, sz * S, 0, 0.1, g); // base plates
      }
      for (const [a, b] of [[[-1, -1], [1, -1]], [[1, -1], [1, 1]], [[1, 1], [-1, 1]], [[-1, 1], [-1, -1]]]) {
        const A = (k, y) => V(k[0] * S, y, k[1] * S);
        bar(g, A(a, 0.3), A(b, Hp - 0.2), 0.05, black); bar(g, A(b, 0.3), A(a, Hp - 0.2), 0.05, black);
        bar(g, A(a, Hp), A(b, Hp), 0.1, black);
        bar(g, A(a, Hp + 1.05), A(b, Hp + 1.05), 0.04, black); // railing
        bar(g, A(a, 7), A(b, 7).multiplyScalar(1), 0.05, black);
        const t = (k) => V(k[0] * 0.35, Ht, k[1] * 0.35);
        bar(g, t(a), t(b), 0.06, black);
      }
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) bar(g, V(sx * S, Hp, sz * S), V(sx * S, Hp + 1.05, sz * S), 0.04, black);
      // Grating: a dark plate with a fine grid (bump).
      const c = document.createElement("canvas"); c.width = c.height = 64; const x = c.getContext("2d");
      x.fillStyle = "#fff"; x.fillRect(0, 0, 64, 64); x.fillStyle = "#000"; for (let i = 0; i < 64; i += 8) { x.fillRect(i, 0, 3, 64); x.fillRect(0, i, 64, 2); }
      const gt = new THREE.CanvasTexture(c); gt.wrapS = gt.wrapT = THREE.RepeatWrapping; gt.repeat.set(12, 12);
      box(2.3, 0.04, 2.3, std(0x2c2e31, { metalness: 0.5, roughness: 0.6, alphaMap: gt, alphaTest: 0.5 }), 0, 0, 0, Hp, g);
      // Stair: stringers and treads up the side to the platform, a handrail.
      const s0 = V(S + 2.9, 0, -S + 0.45), s1 = V(S, Hp, -S + 0.45);
      for (const dz of [-0.4, 0.4]) { bar(g, V(s0.x, 0, s0.z + dz), V(s1.x, Hp, s1.z + dz), 0.06, black); bar(g, V(s0.x, 1.0, s0.z + dz), V(s1.x, Hp + 1.0, s1.z + dz), 0.035, black); }
      for (let i = 1; i < 18; i++) { const f = i / 18; box(0.22, 0.03, 0.8, black, s0.x + (s1.x - s0.x) * f, s0.z, 0, Hp * f, g); }
      add(new THREE.CylinderGeometry(0.035, 0.035, Ht + 0.8, 10), alu, 0.12, (Ht + 0.8) / 2, 0.1, 0, g); // the rail it holds
      pedestal(26.6, -20.5, -0.6);
    }

    // 3. More slabs with low blocks and pedestals; black blast posts; a rail rack.
    for (const [x, z, w, d, ry] of [[14, -27, 3.2, 2.4, -0.1], [-21, 31, 4, 3, 0.3], [56, 4, 3.6, 2.6, 0.15], [-52, -12, 3, 3, 0]]) {
      const g = groupAt(x, z, ry);
      slab(g, w, d);
      box(1.2, 0.35, 0.8, slabMat, w / 2 - 0.9, 0, 0, 0.1, g);
      box(0.6, 0.18, 0.8, slabMat, w / 2 - 0.9 - 0.85, 0, 0, 0.1, g);
      pedestal(x - w / 2 - 0.5, z + d / 2 + 0.3, ry);
    }
    for (const [x, z, hh] of [[10, -22, 2.6], [17, -18, 3.4], [-15, 26, 3.0], [41, 5, 2.4], [56, -14, 3.8]]) {
      const g = groupAt(x, z);
      add(new THREE.CylinderGeometry(0.08, 0.08, hh, 16), black, 0, hh / 2, 0, 0, g);
      add(new THREE.CylinderGeometry(0.22, 0.22, 0.25, 16), slabMat, 0, 0.1, 0, 0, g);
    }
    {
      const g = groupAt(60, -24, 0.9), wood = std(0x9a8466, { roughness: 0.95, wscale: 2 });
      for (const x of [-2, 0, 2]) for (const z of [-0.8, 0.8]) bar(g, V(x, 0, z), V(x, 2.1, z), 0.1, wood);
      for (const y of [0.9, 1.5, 2.1]) for (const z of [-0.8, 0.8]) bar(g, V(-2.1, y, z), V(2.1, y, z), 0.08, wood);
      for (const y of [0.98, 1.58]) for (const z of [-0.45, -0.15, 0.15, 0.45]) add(new THREE.CylinderGeometry(0.03, 0.03, 4.6, 10).rotateZ(Math.PI / 2), alu, 0, y, z, 0, g);
    }

    // 4. Range shed: tan corrugated walls, flat roof with an overhang, open front, an AC unit.
    {
      const g = groupAt(72, -46, -0.95);
      const corr = document.createElement("canvas"); corr.width = 256; corr.height = 4;
      const cx = corr.getContext("2d");
      for (let i = 0; i < 256; i++) { const v = 128 + 120 * Math.sign(Math.sin((i / 256) * Math.PI * 2 * 40)); cx.fillStyle = `rgb(${v},${v},${v})`; cx.fillRect(i, 0, 1, 4); }
      const bump = new THREE.CanvasTexture(corr); bump.wrapS = bump.wrapT = THREE.RepeatWrapping;
      const wall = std(0xb9a37f, { roughness: 0.7, metalness: 0.25, bumpMap: bump, bumpScale: 2.5 });
      box(9, 3, 0.08, wall, 0, -2.5, 0, 0, g); box(0.08, 3, 5, wall, -4.5, 0, 0, 0, g); box(0.08, 3, 5, wall, 4.5, 0, 0, 0, g);
      box(3, 3, 0.08, wall, -3, 2.5, 0, 0, g);
      box(10, 0.12, 6.4, std(0xdedbd3, { roughness: 0.6, metalness: 0.3 }), 0, 0.3, 0, 3.0, g);
      box(1.2, 0.8, 0.9, std(0xc9ccce, { roughness: 0.5, metalness: 0.4, wscale: 3 }), 2.5, -1.2, 0, 3.12, g);
      box(2.2, 0.75, 0.75, std(0x6b6e72, { roughness: 0.6 }), -2.6, -2.0, 0, 0, g); // workbench
      // Light pole by it.
      const lp = groupAt(66, -40);
      add(new THREE.CylinderGeometry(0.07, 0.12, 10, 12), steel, 0, 5, 0, 0, lp);
      box(0.9, 0.18, 0.45, std(0x55585c, { metalness: 0.5 }), 0.35, 0, 0, 9.9, lp);
    }

    // 5. A crew pickup parked by the shed.
    this.truck(52, -40, 2.4, 0xd6d3cc);

    // 7. From the aerial views: long slabs with rails lying on stands (some raised on a pivot), the big
    //    marked circle pad, trailers with solar arrays and a container line along the east edge, a row
    //    of small bermed huts, a bermed bunker in a corner, a fence line, soot under the gantry.
    // Tilt-up rail launchers: a 9 m T-slot rail on a hinge at the blast end, resting on a steel cradle
    // when lowered for loading, or raised to ~80° on a strut; a deflector plate, a winch post, a
    // concrete slab under it. Tall (raised) ones only where they stay out of the tripod's view.
    const railTex = (() => { const c = document.createElement("canvas"); c.width = 64; c.height = 4; const x = c.getContext("2d"); x.fillStyle = "#c9ced3"; x.fillRect(0, 0, 64, 4); x.fillStyle = "#3a3d42"; x.fillRect(27, 0, 10, 4); x.fillStyle = "rgba(255,255,255,0.35)"; x.fillRect(4, 0, 3, 4); x.fillRect(57, 0, 3, 4); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; })();
    const railMat = std(0xffffff, { map: railTex, metalness: 0.8, roughness: 0.35 });
    for (const [x, z, ry, up] of [[-50, -62, 0.6, 0], [-66, -30, 0.35, 0], [-30, -56, 0.9, 0], [45, -62, -0.5, 1], [-62, -48, 0.25, 0], [52, 22, 0.3, 1], [-22, 46, -0.4, 1]]) {
      const g = groupAt(x, z, ry);
      slab(g, 10.5, 2.2);
      // Hinge end (x = -4.6): two cheek plates, a pin, an angled deflector plate below the rail.
      for (const s of [-1, 1]) box(0.5, 0.9, 0.04, tan, -4.6, s * 0.16, 0, 0.1, g);
      add(new THREE.CylinderGeometry(0.035, 0.035, 0.42, 12).rotateX(Math.PI / 2), steel, -4.6, 0.85, 0, 0, g);
      const defl = box(0.9, 0.02, 0.9, rust, -4.0, 0, 0, 0.35, g); defl.rotation.z = 0.5;
      const angle = up ? 1.38 : 0.0;
      const R = new THREE.Group(); R.position.set(-4.6, 0.85, 0); R.rotation.z = angle; g.add(R);
      const rl = add(new THREE.BoxGeometry(9, 0.0381, 0.0381), railMat, 4.5, 0.03, 0, 0, R);
      rl.geometry.attributes.uv && rl.geometry.attributes.uv.array.forEach(() => {});
      add(new THREE.BoxGeometry(9, 0.08, 0.12), tan, 4.5, -0.04, 0, 0, R); // backbone under the rail
      for (let k = 0; k < 6; k++) bar(R, V(0.4 + k * 1.6, -0.08, 0), V(1.2 + k * 1.6, -0.25, 0), 0.04, tan); // truss
      bar(R, V(0.2, -0.25, 0), V(8.8, -0.25, 0), 0.05, tan);
      if (up) {
        // Strut from the slab to the rail's middle.
        const top = V(-4.6 + Math.cos(angle) * 3.5 - Math.sin(angle) * 0.25, 0.85 + Math.sin(angle) * 3.5, 0);
        bar(g, V(-1.6, 0.1, 0), top, 0.07, tan);
        for (const s of [-1, 1]) bar(g, V(-1.6, 0.1, s * 0.6), V(-1.6, 0.1, 0), 0.06, tan);
      } else {
        // Cradles holding it level for loading.
        for (const cx of [-0.8, 2.6]) { for (const s of [-1, 1]) bar(g, V(cx, 0.1, s * 0.45), V(cx, 0.6, 0), 0.05, tan); bar(g, V(cx, 0.6, -0.2), V(cx, 0.6, 0.2), 0.05, tan); }
      }
      // Hand winch post at the hinge end, cable to the rail.
      bar(g, V(-5.0, 0.1, 0.7), V(-5.0, 1.2, 0.7), 0.08, tan);
      add(new THREE.CylinderGeometry(0.08, 0.08, 0.18, 14).rotateX(Math.PI / 2), black, -5.0, 1.05, 0.62, 0, g);
      pedestal(x + Math.sin(ry) * 1.7, z + Math.cos(ry) * 1.7, ry);
    }
    {
      // Circle pad, 10 m: concrete with a painted ring and cross, and anchor bolts.
      const N = 1024, c = document.createElement("canvas"); c.width = c.height = N;
      const x = c.getContext("2d"), C0 = N / 2;
      x.fillStyle = "#d9d5cc"; x.fillRect(0, 0, N, N);
      for (let i = 0; i < 4000; i++) { const v = 170 + this.rnd() * 70; x.fillStyle = `rgba(${v},${v},${v - 8},0.25)`; x.fillRect(this.rnd() * N, this.rnd() * N, 2 + this.rnd() * 5, 2 + this.rnd() * 5); }
      x.strokeStyle = "rgba(240,236,226,0.9)"; x.lineWidth = 10; x.beginPath(); x.arc(C0, C0, C0 * 0.78, 0, 7); x.stroke();
      x.lineWidth = 6; x.beginPath(); x.moveTo(C0, C0 * 0.3); x.lineTo(C0, C0 * 1.7); x.moveTo(C0 * 0.3, C0); x.lineTo(C0 * 1.7, C0); x.stroke();
      for (let i = 0; i < 8; i++) { const a = (i / 8) * 6.283; x.fillStyle = "#555"; x.beginPath(); x.arc(C0 + Math.cos(a) * C0 * 0.55, C0 + Math.sin(a) * C0 * 0.55, 6, 0, 7); x.fill(); }
      const soot = x.createRadialGradient(C0, C0, 4, C0, C0, C0 * 0.35); soot.addColorStop(0, "rgba(40,34,28,0.55)"); soot.addColorStop(1, "rgba(40,34,28,0)");
      x.fillStyle = soot; x.fillRect(0, 0, N, N);
      const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = this.aniso;
      const g = groupAt(-66, -2);
      const top = weathered(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 }), { dust: 0, grime: 0.35, scratch: 0, scale: 0.6 });
      const m = add(new THREE.CylinderGeometry(5, 5.1, 0.16, 96), [slabMat, top, slabMat], 0, 0.04, 0, 0, g); m.castShadow = false;
    }
    {
      // Solar arrays: dark blue cells in a silver grid.
      const c = document.createElement("canvas"); c.width = 256; c.height = 512; const x = c.getContext("2d");
      x.fillStyle = "#c8ccd2"; x.fillRect(0, 0, 256, 512);
      for (let i = 0; i < 4; i++) for (let j = 0; j < 8; j++) { x.fillStyle = "#1f3566"; x.fillRect(4 + i * 63, 4 + j * 63, 59, 59); x.fillStyle = "rgba(120,160,230,0.12)"; x.fillRect(6 + i * 63, 6 + j * 63, 20, 55); }
      const st = new THREE.CanvasTexture(c); st.colorSpace = THREE.SRGBColorSpace; st.anisotropy = this.aniso;
      const panelMat = new THREE.MeshStandardMaterial({ map: st, roughness: 0.25, metalness: 0.5 });
      const white = std(0xf2f1ec, { roughness: 0.8 }), glass = std(0x1c2125, { roughness: 0.08, metalness: 0.3 });
      for (const [x0, z0, len] of [[58, 38, 16], [48, 40, 12]]) {
        const g = groupAt(x0, z0, 0);
        box(3.4, 3, len, white, 0, 0, 0, 0.7, g);
        box(3.2, 0.7, len - 0.2, std(0x8a8478), 0, 0, 0, 0, g);
        for (let k = 0; k < len / 2.4 - 1; k++) { const p = add(new THREE.BoxGeometry(2.6, 0.05, 2), panelMat, 0, 3.95, -len / 2 + 1.6 + k * 2.4, 0, g); p.rotation.x = 0.2; }
        for (let k = 0; k < 4; k++) box(0.04, 0.8, 1.1, glass, 1.72, -len / 2 + 2 + k * (len - 4) / 3, 0, 1.8, g);
      }
      // A ground-mounted array on a frame.
      const g2 = groupAt(40, 34, 0.1);
      for (let k = 0; k < 3; k++) { const p = add(new THREE.BoxGeometry(4, 0.06, 2.2), panelMat, 0, 1.3, k * 2.3, 0, g2); p.rotation.x = -0.45; bar(g2, V(-1.8, 0, k * 2.3), V(-1.8, 1.0, k * 2.3), 0.06, steel); bar(g2, V(1.8, 0, k * 2.3), V(1.8, 1.0, k * 2.3), 0.06, steel); }
    }
    {
      // Container line along the east edge.
      const g = groupAt(70, 4, 0), cmat = std(0xb5a58a, { roughness: 0.6, metalness: 0.35, wscale: 0.8 });
      for (let k = 0; k < 5; k++) box(2.44, 2.59, 6.06, k === 2 ? std(0x7d3b2b, { roughness: 0.6, metalness: 0.35 }) : cmat, 0, k * 6.3, 0, 0, g);
    }
    {
      // Small bermed huts in a row near the south road, and a bermed bunker in the corner.
      const dirt = std(0x9c8160, { roughness: 1, wscale: 0.5 }), hut = std(0xd9d2c2, { roughness: 0.85 });
      const berm = (g, w, h, d, x = 0, z = 0) => { const m = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12, 0, 6.283, 0, Math.PI / 2), dirt); m.scale.set(w, h, d); m.position.set(x, -0.05, z); m.castShadow = m.receiveShadow = true; g.add(m); };
      for (let k = 0; k < 5; k++) {
        const g = groupAt(22 + k * 9, -86, -0.35);
        berm(g, 2.6, 1.6, 1.6, 0, -1.6);
        box(2.2, 2.0, 2.0, hut, 0, 0.4, 0, 0, g);
        box(2.4, 0.08, 2.3, std(0x9ea3a8, { metalness: 0.4 }), 0, 0.4, 0, 2.0, g);
      }
      const g = groupAt(-78, -82, 0.7);
      berm(g, 9, 2.4, 3, 0, -2.6);
      box(8, 2.4, 3, std(0xbdb8ae, { roughness: 0.9, wscale: 0.6 }), 0, 0, 0, 0, g);
      box(2.2, 2.2, 2.2, std(0x2d2f33), -5.5, 1.5, 0, 0, g);
      box(2, 2.4, 2, std(0x8a5a3c, { roughness: 0.8 }), 5.6, 1.2, 0, 0, g);
    }
    {
      // Fence posts along the south road.
      const g = new THREE.Group(); this.props.add(g);
      for (let x = -88; x < 70; x += 6) { const z = -95.5; if (FV.roadDist(x, z) < 1) continue; add(new THREE.CylinderGeometry(0.04, 0.05, 1.3, 6), std(0x6e5f4e, { roughness: 0.9 }), x, this.H(x, z) + 0.65, z, 0, g); }
    }
    {
      // Soot and scorching on the ground under the gantry and the tower.
      const N = 512, c = document.createElement("canvas"); c.width = c.height = N; const x = c.getContext("2d");
      for (let i = 0; i < 60; i++) {
        const r = 30 + this.rnd() * 150, px = N / 2 + (this.rnd() - 0.5) * 140, py = N / 2 + (this.rnd() - 0.5) * 140;
        const gr = x.createRadialGradient(px, py, 0, px, py, r); gr.addColorStop(0, "rgba(30,24,18,0.18)"); gr.addColorStop(1, "rgba(30,24,18,0)");
        x.fillStyle = gr; x.fillRect(0, 0, N, N);
      }
      const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
      const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, color: 0xffffff, polygonOffset: true, polygonOffsetFactor: -4 });
      for (const [px, pz, r] of [[30, -24, 9], [-31, 17, 7]]) { const m = add(new THREE.PlaneGeometry(2 * r, 2 * r).rotateX(-Math.PI / 2), mat, px, this.H(px, pz) + 0.02, pz); m.castShadow = false; m.renderOrder = 1; }
    }

    // 6. Sparse dry grass on the graded ground (pale straw), none on the slabs or near the pad.
    if (this.grass) {
      const o = new THREE.Object3D(), items = [], G = FV.SITE.graded;
      for (let i = 0; i < 2600; i++) {
        const u = (this.rnd() * 2 - 1) * G.hx, v = (this.rnd() * 2 - 1) * G.hz, c = Math.cos(G.rot), s = Math.sin(G.rot);
        const x = G.cx + u * c - v * s, z = G.cz + u * s + v * c;
        if (Math.hypot(x, z) < 6 || this.inTripodView(x, z)) continue;
        if (FV.roadDist(x, z) < 1) continue;
        const sc = 0.35 + this.rnd() * 0.6;
        o.position.set(x, this.H(x, z) - 0.01, z); o.rotation.set(0, this.rnd() * 6.3, 0); o.scale.set(sc, sc * (0.6 + this.rnd() * 0.5), sc); o.updateMatrix();
        items.push({ p: o.position.clone(), m: o.matrix.clone(), c: this.straw(0.5, this.rnd(), 1) });
      }
      this.chunked(this.grass.geo, this.grass.mat, items.filter((it) => !this.onProp(it.p.x, it.p.z)), 120, false, this.group, "grass");
    }
  }

  // Dirt roads as strips laid on the ground out to 3 km (the painted ground map is too coarse for
  // their edges): packed pale dirt with two darker tyre ruts, loose gravel, and soft edges.
  buildRoads() {
    const c = document.createElement("canvas"); c.width = 256; c.height = 1024;
    const x = c.getContext("2d");
    x.fillStyle = "rgb(172,151,118)"; x.fillRect(0, 0, 256, 1024);
    for (let i = 0; i < 5000; i++) { const v = 120 + this.rnd() * 70; x.fillStyle = `rgba(${v},${v * 0.9},${v * 0.75},0.35)`; x.fillRect(this.rnd() * 256, this.rnd() * 1024, 1 + this.rnd() * 2, 1 + this.rnd() * 2); }
    for (const cx of [70, 186]) { // ruts, wandering a little
      for (let y = 0; y < 1024; y += 2) {
        const w = 26 + 6 * Math.sin(y * 0.02), ox = 5 * Math.sin(y * 0.013 + cx);
        const g = x.createLinearGradient(cx + ox - w / 2, 0, cx + ox + w / 2, 0);
        g.addColorStop(0, "rgba(150,125,95,0)"); g.addColorStop(0.5, "rgba(150,125,95,0.32)"); g.addColorStop(1, "rgba(150,125,95,0)");
        x.fillStyle = g; x.fillRect(cx + ox - w / 2, y, w, 2);
      }
    }
    // Soft edges: alpha falls off at both sides, wandering in and out (whole waves per repeat, each side
    // its own, so nothing repeats as teeth).
    const img = x.getImageData(0, 0, 256, 1024), d = img.data;
    for (let py = 0; py < 1024; py++) for (let px = 0; px < 256; px++) {
      const e = Math.min(px, 255 - px) / 256, q = (py / 1024) * 6.28319, sd = px < 128 ? 0 : 2.1;
      const n = 0.028 * Math.sin(q * 2 + sd) + 0.018 * Math.sin(q * 5 + sd * 2.3) + 0.01 * Math.sin(q * 9 + sd * 1.7);
      const u = Math.max(0, Math.min(1, (e - 0.045 + n) / 0.17));
      d[(py * 256 + px) * 4 + 3] = Math.round(200 * u * u * (3 - 2 * u));
    }
    x.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = this.aniso; tex.wrapT = THREE.RepeatWrapping;
    const mat = new THREE.MeshStandardMaterial({ map: tex, vertexColors: true, transparent: true, depthWrite: false, roughness: 0.97, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    const pos = [], uv = [], idx = [], col = [];
    for (let ri = 0; ri < FV.SITE.roads.length; ri++) {
      const W = FV.SITE.roads[ri][1] * 1.25;
      // The smoothed centre line, out to 3 km: every ~3 m near the site, ~9 m further out.
      const P = FV.roadLine(ri).filter((p, i, L) => i % 3 === 0 || i === L.length - 1 || Math.hypot(p[0], p[1]) < 900), D = [0];
      for (let i = 1; i < P.length; i++) D.push(D[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
      // How each end finishes: "join" (on another road: full strength right up to it), "yard" (spreads
      // out and fades into the packed dirt over 24 m) or "fade".
      const finish = ([ex, ez]) => {
        const main = FV.SITE.roads.some(([, w], rj) => rj !== ri && FV.roadLine(rj).some(([a, b]) => Math.hypot(a - ex, b - ez) < w / 2 + 1.6));
        return main ? "join" : FV.inRect(FV.SITE.graded, ex, ez, 4) ? "yard" : "fade";
      };
      const ends = [finish(P[0]), finish(P[P.length - 1])];
      let run = null, v = 0;
      const flush = () => { run = null; };
      for (let i = 0; i < P.length; i++) {
        const [px, pz] = P[i];
        if (Math.hypot(px, pz) > 3100) { flush(); continue; }
        const [qx, qz] = P[Math.min(P.length - 1, i + 1)], [ox, oz] = P[Math.max(0, i - 1)];
        let tx = qx - ox, tz = qz - oz; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
        let fa = 1, wide = 1;
        ends.forEach((kind, k) => {
          const d = k ? D[D.length - 1] - D[i] : D[i];
          if (kind === "join") return;
          const u = Math.min(1, d / (kind === "yard" ? 24 : 12)), s = u * u * (3 - 2 * u);
          fa = Math.min(fa, s);
          if (kind === "yard") wide = Math.max(wide, 2.1 - 1.1 * s);
        });
        fa = Math.min(fa, Math.max(0, (3100 - Math.hypot(px, pz)) / 250)); // the painted map takes over out there
        if (Math.hypot(px, pz) > 2300) fa = Math.min(fa, Math.min(1, Math.max(0, (45 - this.H(px, pz)) / 15))); // and tracks end at the hills
        const nx = -tz * wide * W / 2, nz = tx * wide * W / 2, base = pos.length / 3;
        if (i) v += Math.hypot(px - P[i - 1][0], pz - P[i - 1][1]) / (W * 4);
        for (const s of [-1, 1]) { const X = px + nx * s, Z = pz + nz * s; pos.push(X, this.meshY(X, Z) + 0.03 + 0.00035 * Math.hypot(X, Z), Z); uv.push(s < 0 ? 0 : 1, v); col.push(1, 1, 1, fa); }
        if (run != null) idx.push(run, run + 1, base, run + 1, base + 1, base);
        run = base;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(col, 4));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(new Float32Array(pos.length).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    g.setIndex(idx);
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true; m.renderOrder = 1;
    this.group.add(m);
  }

  // Pop-up canopy: fabric roof with a peak and sag between the struts, valance, truss legs, a table.
  canopy(x, z, ry, color, add, box, std, steel, dark) {
    const g = new THREE.Group(), cloth = std(color, { roughness: 0.85, side: THREE.DoubleSide });
    const roof = new THREE.PlaneGeometry(3.04, 3.04, 32, 32).rotateX(-Math.PI / 2), p = roof.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const u = p.getX(i) / 1.52, v = p.getZ(i) / 1.52, m = Math.max(Math.abs(u), Math.abs(v)), d = Math.abs(Math.abs(u) - Math.abs(v));
      p.setY(i, 0.48 * (1 - m) - 0.07 * Math.sin(Math.PI * Math.min(1, d)) * (1 - m * 0.7));
    }
    roof.computeVertexNormals();
    add(roof, cloth, 0, 2.27, 0, 0, g);
    for (const [a, b, rot] of [[0, 1.52, 0], [0, -1.52, 0], [1.52, 0, Math.PI / 2], [-1.52, 0, Math.PI / 2]]) {
      const val = add(new THREE.PlaneGeometry(3.04, 0.24), cloth, a, 2.15, b, rot, g);
      val.castShadow = true;
    }
    for (const [a, b] of [[-1.5, -1.5], [1.5, -1.5], [-1.5, 1.5], [1.5, 1.5]]) add(new THREE.BoxGeometry(0.035, 2.27, 0.035), steel, a, 1.135, b, 0, g);
    // Scissor truss under the eaves on each side.
    for (const [a, b, rot] of [[0, 1.5, 0], [0, -1.5, 0], [1.5, 0, Math.PI / 2], [-1.5, 0, Math.PI / 2]]) {
      for (const s of [-1, 1]) {
        const bar = add(new THREE.BoxGeometry(1.55, 0.02, 0.02), steel, a, 2.12, b, rot, g);
        bar.rotateZ(s * 0.18);
        bar.position.add(new THREE.Vector3(s * 0.75, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), rot));
        const bar2 = bar.clone(); bar2.rotation.z = -bar.rotation.z; g.add(bar2);
      }
    }
    box(1.8, 0.04, 0.75, std(0xe8e6e0), 0, 0, 0, 0.72, g);
    for (const [a, b] of [[-0.8, -0.3], [0.8, -0.3], [-0.8, 0.3], [0.8, 0.3]]) add(new THREE.CylinderGeometry(0.015, 0.015, 0.72, 6), dark, a, 0.36, b, 0, g);
    box(0.4, 0.3, 0.3, std(0x2f6fb0), -0.4, 0, 0, 0.74, g);
    box(0.5, 0.35, 0.35, std(0xd8d0c0), 0.5, 0, 0, 0, g);   // cooler
    g.position.set(x, 0, z); g.rotation.y = ry;
    this.props.add(g);
  }

  // Crew-cab pickup, ~5.9 x 2.0 x 1.9 m, front at +x. The cab and bed sides are extruded side
  // profiles with the wheel arches cut out; the bed is open; wheels are lathed tyres with tread and
  // six-spoke rims. Paint, tyres and plastics carry desert dust that fades up from the ground.
  // Parts are merged into one mesh per material (about a dozen draw calls per truck).
  truck(x, z, ry, color) {
    const T = FV.Env.truckKit || (FV.Env.truckKit = FV.Env.makeTruckKit());
    const paint = dusty(new THREE.MeshPhysicalMaterial({ color, roughness: 0.42, metalness: 0.25, clearcoat: 0.55, clearcoatRoughness: 0.22 }), 0.55);
    const buckets = new Map();
    const put = (mat, geo, p = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1]) => {
      const m = new THREE.Matrix4().compose(new THREE.Vector3(...p), new THREE.Quaternion().setFromEuler(new THREE.Euler(...r)), new THREE.Vector3(...s));
      if (!buckets.has(mat)) buckets.set(mat, []);
      buckets.get(mat).push({ geo, m, c: WHITE });
    };
    const { glass, trim, plastic, metal, chrome, tyre, lamp, red, plate, seam, dark } = T.mat;
    const rbox = T.rbox, ext = T.ext;
    const FW = 1.78, RW = -1.86, WY = 0.385, AR = 0.5, AY = 0.42; // wheel centres, arch radius/centre

    // Cab body to the beltline: nose, hood, doors; front arch cut out.
    const cab = new THREE.Shape();
    cab.moveTo(-1.0, 0.42); cab.lineTo(FW - AR, AY); cab.absarc(FW, AY, AR, Math.PI, 0, true);
    for (const p of [[2.8, 0.42], [2.93, 0.56], [2.96, 0.8], [2.94, 1.02], [2.84, 1.13], [1.6, 1.2], [1.05, 1.23], [-1.0, 1.23]]) cab.lineTo(...p);
    const cabGeo = ext(cab, 2.0, 0.07);
    T.tumble(cabGeo, 0.9, 0.05);
    put(paint, cabGeo);
    // Greenhouse: tinted glass, painted roof, pillars, black beltline trim. The greenhouse leans in
    // (TK per metre above the beltline), the roof rounds into the windshield and rear window, has
    // rounded edges and a slight crown, and overlaps the top of the glass like a roof rail.
    const TK = 0.2, lean = (y) => 1 - TK * (y - 1.21);
    const gh = new THREE.Shape();
    gh.moveTo(1.05, 1.21); gh.lineTo(0.24, 1.74); gh.quadraticCurveTo(0.12, 1.81, -0.05, 1.82);
    gh.lineTo(-0.7, 1.83); gh.quadraticCurveTo(-0.8, 1.82, -0.84, 1.74); gh.lineTo(-0.96, 1.21);
    const ghGeo = ext(gh, 1.76, 0.05);
    T.tumble(ghGeo, 1.21, TK);
    put(glass, ghGeo);
    const roof = new THREE.Shape();
    roof.moveTo(0.27, 1.73); roof.quadraticCurveTo(0.14, 1.835, -0.05, 1.85); roof.lineTo(-0.68, 1.862);
    roof.quadraticCurveTo(-0.83, 1.855, -0.875, 1.74);
    const roofGeo = ext(roof, 1.79, 0.045);
    T.tumble(roofGeo, 1.21, TK);
    { // crown: the top skin bows up ~2.5 cm at the centre line
      const p = roofGeo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const y = p.getY(i), w = Math.min(1, Math.max(0, (y - 1.79) / 0.05)), zn = p.getZ(i) / 0.81;
        p.setY(i, y + w * 0.025 * Math.max(0, 1 - zn * zn));
      }
      roofGeo.computeVertexNormals();
    }
    put(paint, roofGeo);
    put(trim, rbox(0.16, 0.05, 0.035, 0.015), [-0.6, 1.9, 0]); // shark-fin antenna
    put(red, rbox(0.03, 0.03, 0.32, 0.01), [-0.865, 1.775, 0], [0, 0, -0.5]); // third brake light
    for (const sz of [-1, 1]) {
      const zz = sz * 0.885 * lean(1.515), tilt = -sz * Math.atan(0.885 * TK);
      put(paint, rbox(1.0, 0.075, 0.04, 0.012), [0.62, 1.49, zz], [tilt, 0, 2.563]); // A
      put(paint, rbox(0.09, 0.56, 0.04, 0.012), [-0.02, 1.5, zz], [tilt, 0, 0]); // B
      put(paint, rbox(0.17, 0.58, 0.04, 0.012), [-0.88, 1.49, zz], [tilt, 0, -0.22]); // C
      put(trim, rbox(2.0, 0.03, 0.03, 0.01), [0.05, 1.225, sz * 0.9]);
    }
    // Bed: side walls with the rear arch, front wall, floor, liner tubs, rail caps, tailgate.
    const bs = new THREE.Shape();
    bs.moveTo(-1.03, 0.42); bs.lineTo(RW + AR, AY); bs.absarc(RW, AY, AR, 0, Math.PI, false);
    bs.lineTo(-2.88, 0.42); bs.lineTo(-2.88, 1.25); bs.lineTo(-1.03, 1.25);
    const bedGeo = ext(bs, 0.1, 0.025);
    for (const sz of [-1, 1]) {
      put(paint, bedGeo, [0, 0, sz * 0.95]);
      put(plastic, rbox(1.84, 0.035, 0.13, 0.012), [-1.955, 1.265, sz * 0.94]);
      put(plastic, rbox(0.95, 0.32, 0.22, 0.05), [RW, 0.86, sz * 0.77]);
    }
    put(paint, rbox(0.08, 0.66, 1.8, 0.02), [-1.08, 0.93, 0]);
    put(plastic, rbox(1.76, 0.03, 1.8, 0.01), [-1.97, 0.72, 0]);
    put(paint, rbox(0.075, 0.8, 1.79, 0.02), [-2.845, 0.85, 0]); // tailgate
    put(trim, rbox(0.03, 0.05, 0.24, 0.01), [-2.885, 1.12, 0]);
    put(plate, rbox(0.012, 0.15, 0.3, 0.004), [-2.886, 0.66, 0]);
    // Chassis and dark wheel-well liners (open, so the tyres stay visible inside the arches).
    put(dark, new THREE.BoxGeometry(5.3, 0.16, 1.0), [0, 0.4, 0]);
    for (const wx of [FW, RW]) for (const sz of [-1, 1]) {
      put(dark, T.liner, [wx, AY, sz * 0.83], [Math.PI / 2, 0, 0]);
      put(dark, new THREE.CircleGeometry(AR, 24, 0, Math.PI), [wx, AY, sz * 0.68], [0, sz > 0 ? Math.PI : 0, 0]);
      put(paint, T.flare, [wx, AY, sz * 0.995], [0, 0, 0], [1, 1, 0.55]); // body-colour arch lip
    }
    // Front: grille with bars, wrap-around headlamps, bumper, plate.
    put(plastic, rbox(0.06, 0.36, 1.22, 0.03), [2.955, 0.84, 0]);
    for (const gy of [0.74, 0.84, 0.94]) put(chrome, rbox(0.025, 0.03, 1.16, 0.01), [2.99, gy, 0]);
    put(chrome, rbox(0.03, 0.04, 1.3, 0.015), [2.975, 1.03, 0]);
    for (const sz of [-1, 1]) {
      put(lamp, rbox(0.06, 0.15, 0.36, 0.03), [2.935, 0.98, sz * 0.76]);
      put(lamp, rbox(0.26, 0.13, 0.03, 0.015), [2.8, 0.98, sz * 0.985]);
      put(red, rbox(0.035, 0.34, 0.1, 0.012), [-2.89, 1.0, sz * 0.95]);
      put(red, rbox(0.1, 0.34, 0.02, 0.008), [-2.84, 1.0, sz * 1.005]);
    }
    put(metal, rbox(0.24, 0.24, 2.04, 0.06), [2.99, 0.52, 0]);
    put(plate, rbox(0.012, 0.15, 0.3, 0.004), [3.115, 0.52, 0]);
    put(metal, rbox(0.22, 0.2, 2.0, 0.05), [-2.97, 0.5, 0]);
    // Sides: door seams, handles, mirrors, running boards, mud flaps.
    for (const sz of [-1, 1]) {
      const zs = sz * 1.002;
      for (const sx of [1.04, -0.01, -0.98]) put(seam, new THREE.BoxGeometry(0.008, 0.68, 0.006), [sx, 0.84, zs]);
      put(seam, new THREE.BoxGeometry(2.02, 0.008, 0.006), [0.03, 0.5, zs]);
      put(seam, new THREE.BoxGeometry(0.008, 0.7, 0.006), [-1.055, 0.85, sz * 1.0]); // cab-bed gap
      for (const hx of [0.62, -0.38]) put(trim, rbox(0.16, 0.035, 0.03, 0.012), [hx, 1.03, sz * 1.012]);
      put(plastic, rbox(0.11, 0.2, 0.24, 0.04), [0.94, 1.34, sz * 1.15]);
      put(plastic, rbox(0.07, 0.04, 0.17, 0.015), [0.98, 1.27, sz * 1.04]);
      put(metal, rbox(1.9, 0.05, 0.16, 0.02), [0.02, 0.36, sz * 1.07]);
      for (const bx of [-0.6, 0.6]) put(dark, new THREE.BoxGeometry(0.05, 0.08, 0.12), [bx, 0.39, sz * 0.99]);
      for (const wx of [FW, RW]) put(plastic, rbox(0.02, 0.27, 0.26, 0.005), [wx - 0.56, 0.27, sz * 0.86]);
    }
    // Wheels: tyre, rim barrel, brake disc, six-spoke face, centre cap.
    for (const wx of [FW, RW]) for (const sz of [-1, 1]) {
      const wz = sz * 0.86, out = sz;
      put(tyre, T.tyre, [wx, WY, wz], [Math.PI / 2, 0, 0], [1, 1, 0.985]);
      put(dark, T.barrel, [wx, WY, wz], [Math.PI / 2, 0, 0]);
      put(dark, T.disc, [wx, WY, wz - out * 0.02], [Math.PI / 2, 0, 0]);
      put(metal, T.spokes, [wx, WY, wz + out * 0.085], [0, sz > 0 ? 0 : Math.PI, 0]);
      put(trim, T.cap, [wx, WY, wz + out * 0.11], [Math.PI / 2, 0, 0]);
    }

    const g = new THREE.Group();
    for (const [mat, parts] of buckets) {
      const m = new THREE.Mesh(this.merge(parts, true), mat);
      m.castShadow = m.receiveShadow = true;
      g.add(m);
    }
    g.position.set(x, this.H(x, z) - 0.012, z); g.rotation.y = ry;
    this.props.add(g);
  }

  // Shared truck geometry and materials (built once).
  static makeTruckKit() {
    const ext = (shape, width, b) => new THREE.ExtrudeGeometry(shape, { depth: width - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelOffset: -b, bevelSegments: 3, curveSegments: 20 }).translate(0, 0, -(width - 2 * b) / 2);
    const rbox = (w, h, d, r) => {
      r = Math.min(r, w / 2 - 1e-3, h / 2 - 1e-3, d / 2 - 1e-3);
      const s = new THREE.Shape(), x0 = -w / 2, y0 = -h / 2;
      s.moveTo(x0 + r, y0); s.lineTo(x0 + w - r, y0); s.quadraticCurveTo(x0 + w, y0, x0 + w, y0 + r);
      s.lineTo(x0 + w, y0 + h - r); s.quadraticCurveTo(x0 + w, y0 + h, x0 + w - r, y0 + h);
      s.lineTo(x0 + r, y0 + h); s.quadraticCurveTo(x0, y0 + h, x0, y0 + h - r);
      s.lineTo(x0, y0 + r); s.quadraticCurveTo(x0, y0, x0 + r, y0);
      return new THREE.ExtrudeGeometry(s, { depth: Math.max(1e-3, d - 2 * r), bevelEnabled: true, bevelThickness: r, bevelSize: r, bevelOffset: -r, bevelSegments: 2, curveSegments: 3 }).translate(0, 0, -Math.max(1e-3, d - 2 * r) / 2);
    };
    // Sides lean in above the beltline-ish height y0 (tumblehome), by k per metre.
    const tumble = (geo, y0, k) => {
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) { const y = p.getY(i); if (y > y0) p.setZ(i, p.getZ(i) * (1 - k * (y - y0))); }
      geo.computeVertexNormals();
    };
    // Tyre: lathed section (radius 0.395 m, 0.27 m wide) with a tread band for the bump map.
    const sec = [[0.24, -0.12], [0.3, -0.134], [0.355, -0.133], [0.383, -0.118], [0.394, -0.09], [0.396, 0], [0.394, 0.09], [0.383, 0.118], [0.355, 0.133], [0.3, 0.134], [0.24, 0.12]];
    const tyreGeo = new THREE.LatheGeometry(sec.map(([r, y]) => new THREE.Vector2(r, y)), 56);
    const cv = document.createElement("canvas"); cv.width = 512; cv.height = 64;
    const cx = cv.getContext("2d");
    cx.fillStyle = "#808080"; cx.fillRect(0, 0, 512, 64);
    for (let i = 0; i < 64; i++) {
      const x0 = i * 8, o = i % 2 ? 3 : 0;
      cx.fillStyle = "#e0e0e0"; cx.fillRect(x0, 24, 6, 7 + o); cx.fillRect(x0 + 1 + o, 33, 6, 7);
      cx.fillStyle = "#909090"; cx.fillRect(x0, 17, 4, 5); cx.fillRect(x0 + 2, 42, 4, 5);
    }
    const tread = new THREE.CanvasTexture(cv); tread.wrapS = THREE.RepeatWrapping; tread.anisotropy = 8;
    // Six-spoke rim face: a disc with six windows.
    const face = new THREE.Shape(); face.absarc(0, 0, 0.236, 0, Math.PI * 2, false);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2, h = new THREE.Path(), wo = 0.12, wi = 0.3;
      h.absarc(0, 0, 0.205, a + wo, a + Math.PI / 3 - wo, false);
      h.absarc(0, 0, 0.085, a + Math.PI / 3 - wi, a + wi, true);
      face.holes.push(h);
    }
    const spokes = new THREE.ExtrudeGeometry(face, { depth: 0.02, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.006, bevelOffset: -0.006, bevelSegments: 2, curveSegments: 10 });
    const liner = new THREE.CylinderGeometry(0.5, 0.5, 0.3, 24, 1, true, Math.PI / 2, Math.PI);
    const flare = new THREE.TorusGeometry(0.505, 0.04, 8, 28, Math.PI);
    const std = ({ dust = 0.5, ...o }) => dusty(new THREE.MeshStandardMaterial(o), dust);
    const mat = {
      glass: new THREE.MeshPhysicalMaterial({ color: 0x141a20, roughness: 0.05, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03 }),
      trim: std({ color: 0x1c1d1f, roughness: 0.45, dust: 0.25 }),
      plastic: std({ color: 0x232426, roughness: 0.75, dust: 0.7 }),
      metal: std({ color: 0x8d9196, metalness: 0.85, roughness: 0.38, dust: 0.45 }),
      chrome: new THREE.MeshStandardMaterial({ color: 0xd4d8dd, metalness: 1, roughness: 0.16 }),
      tyre: std({ color: 0x2a2826, roughness: 0.9, bumpMap: tread, bumpScale: 2.5, dust: 0.45 }),
      lamp: new THREE.MeshPhysicalMaterial({ color: 0xc9d2d8, metalness: 0.5, roughness: 0.08, clearcoat: 1 }),
      red: new THREE.MeshPhysicalMaterial({ color: 0x8a0c0c, roughness: 0.12, clearcoat: 1, emissive: 0x2a0000 }),
      plate: std({ color: 0xe4e2d8, roughness: 0.5, dust: 0.3 }),
      seam: new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 1 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x0e0e0f, roughness: 0.9, side: THREE.DoubleSide }),
    };
    return { ext, rbox, tumble, tyre: tyreGeo, spokes, liner, flare, mat,
      barrel: new THREE.CylinderGeometry(0.236, 0.236, 0.23, 28, 1, true),
      disc: new THREE.CylinderGeometry(0.19, 0.19, 0.03, 28),
      cap: new THREE.CylinderGeometry(0.045, 0.05, 0.03, 16) };
  }

  // ------------------------------------------------------------ cinematic
  // Extras for cinematic export, loaded and built on the first one: the 4K ground and rock photos
  // (vendor/hd, ~60 MB, never loaded for the live view), terrain reaching 25 km on a finer mesh, and
  // about three times the plants and rocks, reaching further out. onStep(text) reports progress.
  loadCinematic(onStep) {
    if (this.cineReady) return this.cineReady;
    this.cineReady = (async () => {
      const names = ["sand", "stony", "lake", "rock", "disp"];
      for (let i = 0; i < names.length; i++) {
        onStep?.(`loading 4K ground photos (${i + 1} / ${names.length})`);
        await new Promise((res, rej) => {
          const s = document.createElement("script");
          s.src = `vendor/hd/${names[i]}.js`;
          s.onload = res;
          s.onerror = () => rej(new Error(`Couldn't load vendor/hd/${names[i]}.js`));
          document.head.appendChild(s);
        });
      }
      onStep?.("decoding 4K ground photos");
      const loader = new THREE.TextureLoader();
      this.texHD = {};
      await Promise.all(Object.entries(window.FV_ASSETS_HD).map(async ([k, uri]) => {
        const t = await loader.loadAsync(uri);
        t.colorSpace = k.endsWith("_diff") ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.anisotropy = this.aniso;
        this.texHD[k] = t;
      }));
      delete window.FV_ASSETS_HD; // the data URLs, now decoded
      // Height maps into the ARM textures' blue channel (metalness, unused on the ground): the
      // ground shader has no texture unit to spare for them.
      for (const k of ["sand", "stony"]) {
        const arm = this.texHD[k + "_arm"], h = this.texHD[k + "_disp"];
        if (!arm || !h) continue;
        const W = arm.image.width, c = document.createElement("canvas");
        c.width = c.height = W;
        const x = c.getContext("2d", { willReadFrequently: true });
        x.drawImage(h.image, 0, 0, W, W);
        const hd = x.getImageData(0, 0, W, W).data;
        x.drawImage(arm.image, 0, 0, W, W);
        const id = x.getImageData(0, 0, W, W);
        for (let i = 0; i < hd.length; i += 4) id.data[i + 2] = hd[i];
        x.putImageData(id, 0, 0);
        const t = new THREE.CanvasTexture(c);
        t.colorSpace = THREE.NoColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = this.aniso;
        this.texHD[k + "_arm"] = t;
        arm.dispose();
      }
      for (const k of Object.keys(this.texHD)) if (k.endsWith("_disp")) { this.texHD[k].dispose(); delete this.texHD[k]; }
      onStep?.("building the wider scenery");
      await new Promise((r) => setTimeout(r, 0));
      this.buildCineScenery();
    })();
    this.cineReady.catch(() => (this.cineReady = null));
    return this.cineReady;
  }

  buildCineScenery() {
    const g = (this.cineGroup = new THREE.Group()), main = this.group, seed = this.seed;
    g.visible = false;
    this.seed = 777; // a different random set from the live scenery, which stays as it is
    this.group = g;
    try {
      this.cineGround = new THREE.Mesh(this.terrainGeometry(560, 1600, 25000), this.groundMat);
      this.cineGround.receiveShadow = true;
      g.add(this.cineGround);
      const o = new THREE.Object3D(), B = this.bush;
      const bush = (x, y, z) => {
        const s = 0.4 + this.rnd() * this.rnd() * 1.2;
        o.position.set(x, y - 0.03, z); o.rotation.set(0, this.rnd() * 6.3, 0);
        o.scale.set(s * (0.8 + this.rnd() * 0.5), s * (0.75 + this.rnd() * 0.35), s * (0.8 + this.rnd() * 0.5)); o.updateMatrix();
        const h = 0.15 + this.rnd() * 0.06, v = 1.0 + this.rnd() * 0.35;
        return { p: o.position.clone(), m: o.matrix.clone(), c: new THREE.Color().setHSL(h, 0.1 + this.rnd() * 0.12, 0.5).multiplyScalar(v) };
      };
      const open = (it) => !this.inTripodView(it.p.x, it.p.z);
      // Detailed bushes twice as dense near the pad and on out to 1.2 km; cheap ones out to 7 km.
      this.chunked(B.near, B.mat, this.scatter(15000, 22, 1200).map(([x, y, z]) => bush(x, y, z)).filter(open), 120);
      this.chunked(B.far, B.mat, [...this.scatter(30000, 1200, 3500), ...this.scatter(40000, 3500, 7000)].map(([x, y, z]) => bush(x, y, z)), 1000, false);
      // Grass three times as dense, reaching 600 m.
      this.chunked(this.grass.geo, this.grass.mat, this.scatter(50000, 6, 600).map(([X, Y, Z]) => {
        const s = 0.6 + this.rnd() * 0.9;
        o.position.set(X, Y - 0.01, Z); o.rotation.set(0, this.rnd() * 6.3, 0); o.scale.set(s, s * (0.7 + this.rnd() * 0.6), s); o.updateMatrix();
        return { p: o.position.clone(), m: o.matrix.clone(), c: new THREE.Color().setHSL(0.11 + this.rnd() * 0.03, 0.3, 0.5).multiplyScalar(1.5 + this.rnd() * 0.4) };
      }).filter(open), 120);
      // Ground cover around the pad and the tripod: real pebbles (which cast shadows) and small dry
      // weeds, so the ground near the camera has things standing on it.
      const peb = new THREE.IcosahedronGeometry(1, 1), pp = peb.attributes.position;
      for (let i = 0; i < pp.count; i++) { const f = 0.8 + 0.4 * FV.Env.hash(i, 7); pp.setXYZ(i, pp.getX(i) * f, Math.max(-0.3, pp.getY(i) * f * 0.55), pp.getZ(i) * f); }
      peb.computeVertexNormals();
      const pebMat = this.rockMaterial("fv-pebble", 0.35), spots = [[0, 0, 30, 60000]];
      for (const P of Object.values(FV.PRESETS)) { const a = P.az + 0.35; spots.push([Math.cos(a) * 40, Math.sin(a) * 40, 12, 15000]); }
      const pebs = [], weeds = [];
      for (const [cx, cz, R, n] of spots) {
        for (let i = 0; i < n; i++) {
          const r = R * Math.sqrt(this.rnd()), a = this.rnd() * 6.283, x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
          if (Math.hypot(x, z) < 0.4) continue;
          const s = 0.006 + 0.04 * Math.pow(this.rnd(), 3);
          o.position.set(x, this.H(x, z) - s * 0.2, z); o.rotation.set((this.rnd() - 0.5) * 0.6, this.rnd() * 6.3, (this.rnd() - 0.5) * 0.6);
          o.scale.set(s * (0.8 + this.rnd() * 0.5), s, s * (0.8 + this.rnd() * 0.5)); o.updateMatrix();
          const l = 0.75 + this.rnd() * 0.45;
          pebs.push({ p: o.position.clone(), m: o.matrix.clone(), c: new THREE.Color(l * 1.05, l, l * 0.92) });
          if (i % 12 === 0) {
            const w = 0.25 + this.rnd() * 0.35;
            o.position.set(x + 0.3, this.H(x + 0.3, z) - 0.005, z); o.rotation.set(0, this.rnd() * 6.3, 0); o.scale.set(w, w * (0.6 + this.rnd() * 0.6), w); o.updateMatrix();
            weeds.push({ p: o.position.clone(), m: o.matrix.clone(), c: new THREE.Color().setHSL(0.1 + this.rnd() * 0.04, 0.3, 0.45).multiplyScalar(1.4) });
          }
        }
      }
      this.chunked(peb, pebMat, pebs, 15);
      this.chunked(this.grass.geo, this.grass.mat, weeds, 20);
      this.buildRocks([{ n: 3600, r0: 25, r1: 2500, s0: 0.1, s1: 0.7, cell: 120 }, { n: 1800, r0: 2500, r1: 7000, s0: 1.5, s1: 7, slope: 0.6, cell: 800 }], this.rockMat);
      this.buildJoshuaTrees(260, 70, 4500, this.joshuaMat);
    } finally {
      this.group = main;
      this.seed = seed;
    }
    this.group.add(g);
  }

  // Cinematic on or off: the 4K photos in place of the 2K ones, and the wider scenery in place of
  // the live terrain. Only after loadCinematic.
  setCinematic(on) {
    this.shadowR = on ? 100 : 45; // the sun's shadow map reach (scene.js); props beyond get baked shadows
    this.bakeShadows();
    if (!this.cineGroup) return;
    for (const { uo, k } of this.texSlots) uo.value = on && this.texHD[k] ? this.texHD[k] : this.tex[k];
    this.cineGroup.visible = on;
    this.ground.visible = !on;
    if (on) this.groundMat.defines.FV_POM = ""; else delete this.groundMat.defines.FV_POM;
    this.groundMat.needsUpdate = true;
  }

  // ------------------------------------------------------------ lighting presets
  // Sky photo, its sun as a directional light, exposure gain, fog. Values are in units where a white
  // horizontal surface in sun and sky reads ~0.95 before tone mapping.
  sunFor(P) {
    const d = window.FV_ASSETS.sky[P.sky].sunDir, rot = P.az - Math.atan2(d[2], d[0]), c = Math.cos(rot), s = Math.sin(rot);
    return { rot, dir: new THREE.Vector3(d[0] * c - d[2] * s, d[1], d[0] * s + d[2] * c).normalize() };
  }
  // Redraw the clouds for the sun's direction, once per change; resolves when they are in the sky and in
  // the lighting map.
  lightClouds() {
    const at = this.clouds.farAt, key = this.sunDir.toArray().concat(at ? [at.x, at.y] : []).map((v) => v.toFixed(3)).join();
    if (key !== this.cloudKey) {
      this.cloudKey = key;
      this.cloudsLit = this.clouds.bake(this.sunDir).then(() => {
        if (this.cloudKey !== key) return;
        const u = this.sky.material.uniforms;
        if (at) { u.uFar.value = this.clouds.far.texture; u.uFarAt.value.copy(at); }
        this.buildEnvMap(); this.onSky?.();
      });
    }
    return this.cloudsLit;
  }
  // A flight landing at (x, z) at time t: is a second dome of clouds needed, and from when it shows
  // (fading over 6 s, halfway down)?
  setLanding(x, z, t, tTop) {
    const W = FV.CLOUD.wind, q = new THREE.Vector2(x - W[0] * t, z - W[1] * t);
    this.clouds.farAt = q.length() > 1200 ? q : null;
    this.farFrom = (tTop + t) / 2;
    this.lightClouds();
  }
  // The ground's height as it is drawn now (the cinematic ground is finer than the live one).
  groundY(x, z) { return this.cineGroup?.visible ? this.H(x, z) : this.meshY(x, z); }
  setPreset(name) {
    const P = FV.PRESETS[name] || FV.PRESETS.midday, A = window.FV_ASSETS.sky[P.sky];
    this.preset = P;
    const { dir, rot } = this.sunFor(P);
    this.sunDir.copy(dir);
    const E = A.sunE * this.sunDir.y + A.skyE, G = (3.0 / E) * P.gain;
    this.skyIrr = A.skyE * G; // sky light on level ground, scene units (cinematic sky light)
    this.sunIrr = A.sunE * G * this.sunDir.y;
    const u = this.sky.material.uniforms;
    u.uSky.value = this.skyTex[P.sky];
    u.uRot.value = rot;
    u.uGain.value = G;
    u.uSunRad.value.set(...A.sunCol).multiplyScalar(60 * G);
    u.uGround.value.set(0.34, 0.27, 0.19).multiplyScalar((E * G) / Math.PI);
    u.uCloudSun.value.set(...A.sunCol).multiplyScalar((A.sunE * G * 0.95) / Math.PI);
    u.uCloudAmb.value.set(0.72, 0.78, 0.9).multiplyScalar((A.skyE * G * 0.95) / Math.PI);
    this.haze.setRGB(...A.horizon).multiplyScalar(G * 1.05).multiply(new THREE.Color(1.04, 1.0, 0.94));
    this.buildEnvMap();
    this.bakeShadows();
    return { sunCol: new THREE.Color(...A.sunCol), sunI: A.sunE * G, fog: this.haze, fogDensity: P.fogDensity, sunSky: A.sunCol };
  }

  // Haze colour from height h: warm desert haze near the ground, blue air from far above.
  hazeAt(h) {
    const k = Math.min(1, Math.max(0, (h - 1500) / 14000)), l = this.haze.r * 0.3 + this.haze.g * 0.59 + this.haze.b * 0.11;
    return (this._hz = this._hz || new THREE.Color()).copy(this.haze).lerp((this._hb = this._hb || new THREE.Color()).setRGB(0.5 * l, 0.72 * l, 1.05 * l), k);
  }

  // Keep the sky dome centred on the camera; flutter the windsock.
  update(camera, t = 0) {
    this.sky.position.copy(camera.position);
    const FK = this.sky.material.uniforms.uFarK;
    FK.value = this.clouds.farAt && this.sky.material.uniforms.uFar.value === this.clouds.far.texture ? Math.min(1, Math.max(0, (t - this.farFrom) / 6)) : 0;
    const h = camera.position.y, up = h > 1000, D = this.deck.material.uniforms;
    this.earth.visible = up;
    // Cumulus: the dome picture near the ground, marched live from 400 to 700 m up, with the sheet for what
    // is seen against the ground once the camera is over their base.
    const ready = !!this.clouds.ready, U = this.sky.material.uniforms;
    U.uMarch.value = ready && h < FV.CLOUD.base + FV.CLOUD.thick ? Math.min(1, Math.max(0, (h - 400) / 300)) : h >= 700 ? 1 : 0;
    this.deck.visible = ready && h > FV.CLOUD.base;
    this.deck.position.y = Math.min(FV.CLOUD.mid, h - 40);
    if (ready) D.uVol.value = U.uVol.value = this.clouds.vol.texture;
    U.uPx.value = (camera.fov * Math.PI) / 180 / 1000;
    this.veils.children.forEach((v, k) => { v.visible = h > FV.VEILS[k] + 10; v.material.uniforms.uFade.value = Math.min(1, Math.max(0, (h - FV.VEILS[k] - 10) / 110)); });
    if (up) {
      this.veils.userData.haze.value.copy(this.hazeAt(h)); this.veils.userData.fog.value = this.fogDensity || 5e-5;
      D.uFade.value = 1;
      D.uHaze.value.copy(this.hazeAt(h)); D.uFog.value = this.fogDensity || 5e-5;
      D.uPx.value = (camera.fov * Math.PI) / 180 / 1000;
    }
    this.sky.material.uniforms.uT.value = t;
    this.swayT.value = t;
    if (this.sock) {
      this.sock.rotation.y = Math.atan2(-this.wind.z, this.wind.x) + 0.12 * Math.sin(t * 1.7) + 0.05 * Math.sin(t * 4.3);
      this.sock.rotation.z = -0.25 + 0.06 * Math.sin(t * 2.9);
    }
  }
};
