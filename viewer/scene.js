// 3D view: the rocket on a vertical altitude axis, oriented by the gyro-integrated attitude.
// World: three.js y = up (altitude AGL, measured). Horizontal position is not measured: with a gyro
// it follows the IMU dead-reckoning estimate (FV.computeTrack), otherwise the rocket stays on the
// vertical axis. Flame, smoke, nose separation and the chute are decoration timed from measured
// events (burnout, ejection shock, landing); they never move the rocket.
"use strict";

// Cloud shadows: materials with FV_CLOUDS defined dim the sun (directional light 0) by the
// clouds of clouds.js (the same field), projected along the sun and drifting with the wind. Patched into three's
// shared shader chunks once; it only compiles in where the define is set (shadeByClouds).
FV.CLOUD_U = { fvCloudTex: { value: null }, fvCloud: { value: new THREE.Vector4(0, 0, 0, 0.72) }, fvSunDir: { value: new THREE.Vector3(0, 1, 0) }, fvCloudOff: { value: new THREE.Vector2() } };
(() => {
  const C = THREE.ShaderChunk, on = "#if defined( FV_CLOUDS ) && defined( USE_SHADOWMAP )";
  C.shadowmap_pars_vertex += `\n${on}\nvarying vec3 vFvCW;\n#endif\n`;
  C.worldpos_vertex += `\n${on}\nvFvCW = worldPosition.xyz;\n#endif\n`;
  C.shadowmap_pars_fragment += `\n${on}
varying vec3 vFvCW; uniform vec4 fvCloud; uniform vec3 fvSunDir; uniform vec2 fvCloudOff;
// The ground shader already uses 15 of the 16 texture units: it points this at its own noise texture.
#ifndef FV_CLOUD_SAMPLER
uniform sampler2D fvCloudTex;
#define FV_CLOUD_SAMPLER fvCloudTex
#endif
${FV.CLOUD_FIELD("FV_CLOUD_SAMPLER")}
${FV.CLOUD_INSIDE("FV_CLOUD_SAMPLER", false, FV.CLOUD.cover + 0.02, FV.CLOUD.cover + 0.1)}
float fvCloudShade(vec3 w) {
  if (w.y > ${FV.CLOUD.base.toFixed(1)}) return 1.0;
  vec2 q = w.xz + fvSunDir.xz / max(fvSunDir.y, 0.12) * (${(FV.CLOUD.base + 300).toFixed(1)} - w.y) + fvCloud.xy; // (fvCloud.xy: offset less drift)
  return 1.0 - fvCloud.w * cloudIn(q - fvCloudOff, fvCloudOff);
}
#endif\n`;
  const k = "getDirectionalLightInfo( directionalLight, directLight );";
  if (!C.lights_fragment_begin.includes(k)) console.warn("cloud shadows: three's light loop changed");
  C.lights_fragment_begin = C.lights_fragment_begin.replace(k, `${k}\n\t\t${on}\n\t\tif ( UNROLLED_LOOP_INDEX == 0 ) directLight.color *= fvCloudShade( vFvCW );\n\t\t#endif`);
})();

// GLSL helpers for custom shaders (logarithmic depth, see the renderer setup).
const LOGD_V = "#include <common>\n#include <logdepthbuf_pars_vertex>\n";
const LOGD_F = "#include <logdepthbuf_pars_fragment>\n";

// Live rendering quality, lowest to highest. mul: render resolution as a multiple of the screen's
// (above 1 is supersampling); ao: ambient occlusion; shadow: sun shadow map size; refine: sub-renders
// averaged while the view is still. Exports always render at the top level.
// msaa: samples of the scene target; plants: env.setDetail level. Low is meant for integrated GPUs.
FV.QUALITY = [
  { label: "Low", mul: 0.5, ao: false, bloom: false, shadow: 1024, refine: 6, msaa: 0, plants: "min" },
  { label: "Low", mul: 0.7, ao: false, bloom: false, shadow: 2048, refine: 8, msaa: 2, plants: "light" },
  { label: "Medium", mul: 1, ao: false, bloom: true, shadow: 4096, refine: 24, plants: "mid" },
  { label: "High", mul: 1.5, ao: true, bloom: true, shadow: 8192, refine: 48 },
  { label: "High", mul: 2, ao: true, bloom: true, shadow: 8192, refine: 48 },
];
FV.QUALITY_PRESETS = { low: 1, medium: 2, high: 4 };
// Haze in cinematic, relative to the live view's (the terrain reaches 25 km instead of 9.5).
FV.CINE_FOG = 0.6;

// The three airframes (Settings, Rocket). Fin sizes in mm: root chord, tip chord, span, leading-edge
// sweep; te lifts the trailing edge above the tail (room for the tabs behind it).
FV.ROCKETS = {
  // Sizes (mm): about 2 ft for the trapezoid-fin rocket, about 4 ft for the other two.
  classic: { label: "Trapezoid fins", base: "#f3f4f6", stripe: "#c8262c", accent: 0xc8262c,
    dims: { diameter_mm: 33, length_mm: 610, nose_mm: 115, payload_mm: 150, coupler_mm: 5 },
    fin: { kind: "trap", root: 105, tip: 45, span: 58, sweep: 52 } },
  delta: { label: "Clipped delta fins", base: "#1b2a4a", stripe: "#c9ced6", accent: 0xc5cad2, accentMetal: 0.75, accentRough: 0.3,
    dims: { diameter_mm: 54, length_mm: 1220, nose_mm: 230, payload_mm: 280, coupler_mm: 8 },
    fin: { kind: "trap", root: 230, tip: 40, span: 115, sweep: 190 } },
  // Tabs: set into a notch in each fin's trailing edge (flush, the fin's thickness), hinged at the
  // notch's forward edge; s0-s1 of the span, chord mm deep.
  // Fins: flat plates (th mm thick) with a tapered leading edge, so a tab's few degrees show past the fin.
  tabs: { label: "Fins with roll tabs", base: "#f3f4f6", stripe: "#1f5cc4", accent: 0x1f5cc4, tabs: true, tabCol: 0xf3f4f6,
    dims: { diameter_mm: 54, length_mm: 1220, nose_mm: 230, payload_mm: 280, coupler_mm: 8 },
    fin: { kind: "trap", root: 210, tip: 130, span: 110, sweep: 80, te: 0, th: 10, flat: true, notch: { s0: 0.313, s1: 0.687, chord: 38 } } },
};
// The airframe to draw for a flight. A flight's bundle can ask for the trapezoid-fin rocket in another size
// (rocket.scale: the demo flight's is a 4 ft one).
FV.airframe = function (model, rocket) {
  const M = FV.ROCKETS[model] || FV.ROCKETS.classic, k = M === FV.ROCKETS.classic ? rocket?.scale || 1 : 1;
  if (k === 1) return M;
  const by = (o) => Object.fromEntries(Object.entries(o).map(([n, v]) => [n, typeof v === "number" ? v * k : v]));
  return { ...M, dims: by(M.dims), fin: by(M.fin) };
};
// Fin thickness along the chord (u: 0 leading edge, 1 trailing edge), as a share of the thickest:
// a rounded nose, full thickness 40% back, tapering to a blunt trailing edge.
FV.finSection = (u) => (u < 0.4 ? Math.sqrt(Math.max(0, 1 - Math.pow((0.4 - u) / 0.4, 2.2))) : 1 - 0.65 * Math.pow((u - 0.4) / 0.6, 1.4));
// A flat plate: the leading edge tapered over the front 15% of the chord, full thickness from there back.
FV.flatSection = (u) => (u < 0.15 ? 1 - Math.pow(1 - u / 0.15, 2) : 1);
// One fin, in its own frame (x out from the axis, y along the body from the tail, z across): the airfoil
// section above along the swept chord, with a rounded tip, and the notch a roll tab sits in.
// plan(s), if given: how far the leading and trailing edges are behind the root's leading edge at share s of
// the span, for shapes other than a trapezoid.
FV.finEdges = ({ root, tip, sweep, fy, plan }) => {
  const le = fy + root;
  return { lead: (s) => (plan ? le - plan(s)[0] : le - sweep * s), trail: (s) => (plan ? le - plan(s)[1] : fy + (root - sweep - tip) * s) };
};
FV.finGeometry = function ({ x0, root, tip, span, sweep, fy, ft, notch, plan, sec = FV.finSection }) {
  const pos = [], nor = [], idx = [], { lead, trail: teAt } = FV.finEdges({ root, tip, sweep, fy, plan }), NW = 26, cap = Math.min(0.5, (ft * 0.5) / span);
  // Point on the skin: s along the span, w from -1 (trailing edge, one side) through 0 (nose) to 1.
  const P = (s, w, end) => {
    const u = w * w * end, lx = lead(s), c = Math.max(1e-4, lx - teAt(s)), q = Math.max(0, (s - (1 - cap)) / cap);
    return [x0 + s * span, lx - u * c, Math.sign(w) * ft * 0.5 * Math.min(1, c / (2.2 * ft)) * sec(u) * Math.sqrt(Math.max(0.0004, 1 - q * q))];
  };
  const strip = (s0, s1, cut, NSp) => {
    const base = pos.length / 3, W = 2 * NW + 1;
    const end = (s) => (cut ? 1 - cut / (lead(s) - teAt(s)) : 1);
    for (let i = 0; i <= NSp; i++) {
      const s = s0 + (s1 - s0) * (s1 === 1 ? 1 - Math.pow(1 - i / NSp, 2) : i / NSp);
      for (let j = 0; j < W; j++) {
        const w = (j - NW) / NW, e = 1e-3, p = P(s, w, end(s)), a = P(Math.max(0, s - e), w, end(s)), b = P(Math.min(1 - cap * 0.02, s + e), w, end(s)), c = P(s, Math.max(-1, w - e), end(s)), d = P(s, Math.min(1, w + e), end(s));
        pos.push(...p);
        const U = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], V = [d[0] - c[0], d[1] - c[1], d[2] - c[2]];
        let n = [U[1] * V[2] - U[2] * V[1], U[2] * V[0] - U[0] * V[2], U[0] * V[1] - U[1] * V[0]];
        const l = Math.hypot(...n) || 1, g = n[2] * p[2] + n[1] * (w === 0 ? 1 : 0) < 0 ? -1 : 1;
        nor.push((g * n[0]) / l, (g * n[1]) / l, (g * n[2]) / l);
      }
    }
    for (let i = 0; i < NSp; i++) for (let j = 0; j < W - 1; j++) { const a = base + i * W + j, b = a + 1, c = a + W, d = c + 1; idx.push(a, b, c, b, d, c); }
    // The blunt trailing edge (or the notch's forward wall).
    const t = pos.length / 3;
    for (let i = 0; i <= NSp; i++) for (const j of [0, W - 1]) { const k = 3 * (base + i * W + j); pos.push(pos[k], pos[k + 1], pos[k + 2]); nor.push(0, -1, 0); }
    for (let i = 0; i < NSp; i++) { const a = t + 2 * i; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  };
  if (!notch) strip(0, 1, 0, 24);
  else {
    strip(0, notch.s0, 0, 8); strip(notch.s0, notch.s1, notch.chord, 8); strip(notch.s1, 1, 0, 16);
    // The notch's two side walls.
    for (const [s, sg] of [[notch.s0, 1], [notch.s1, -1]]) {
      const base = pos.length / 3, c = lead(s) - teAt(s), u0 = 1 - notch.chord / c, N = 6;
      for (let i = 0; i <= N; i++) { const u = u0 + ((1 - u0) * i) / N, h = ft * 0.5 * sec(u); for (const z of [-h, h]) { pos.push(x0 + s * span, lead(s) - u * c, z); nor.push(sg, 0, 0); } }
      for (let i = 0; i < N; i++) { const a = base + 2 * i; if (sg > 0) idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); else idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return g;
};
// Both fillets of one fin, in the fin's frame (x out, y along the axis from the tail, z across).
FV.filletGeometry = function ({ R, rf, x0, root, tip, span, sweep, fy, ft, plan, sec = FV.finSection }) {
  const { lead, trail } = FV.finEdges({ root, tip, sweep, fy, plan }), rise = Math.max(1e-3, (lead(0) - lead(0.25)) / (0.25 * span)); // how fast the leading edge falls back, per metre out
  const NS = 96, NA = 14, pos = [], nor = [], idx = [], le = fy + root, ahead = rf * 1.2;
  // Half the fin's thickness at height x and station y, 0 in front of its (swept, rounded) leading edge.
  const half = (x, y) => {
    const s = Math.min(1, Math.max(0, (x - x0) / span)), lx = lead(s), d = lx - y;
    if (d <= 0) return 0;
    return ft * 0.5 * sec(Math.min(1, d / Math.max(1e-4, lx - trail(s))));
  };
  for (const sd of [1, -1]) {
    const base = pos.length / 3;
    for (let i = 0; i <= NS; i++) {
      // Stations from the tail to a little ahead of the leading edge, closer together at the front.
      const f = 1 - Math.pow(1 - i / NS, 1.6), y = fy + f * (root + ahead);
      const past = Math.max(0, (y - le) / ahead);
      // It climbs no higher than the leading edge is at this station, so it runs out to a point at the front.
      const room = 0.22 * rf + (0.85 * Math.max(0, le - y)) / rise;
      const r = past > 0 ? Math.max(0.004 * rf, 0.22 * rf * (1 - past) * (1 - past)) : rf * Math.tanh(room / rf) / Math.tanh(Math.max(1, (0.22 * rf + (0.85 * root) / rise) / rf));
      const h = 0.98 * half(R + r * 0.8, y);
      const zc = Math.min(h + r, (R + r) * 0.98), xc = Math.sqrt((R + r) * (R + r) - zc * zc);
      // From the fin's side round to the tube, as angles about the arc's centre in the (z, x) plane.
      const t0 = Math.PI, t1 = Math.atan2(-xc, -zc);
      let d = t1 - t0; if (d < 0) d += 2 * Math.PI; if (d > Math.PI) d -= 2 * Math.PI;
      for (let j = 0; j <= NA; j++) {
        const t = t0 + (d * j) / NA, cz = Math.cos(t), cx = Math.sin(t);
        // A hair inside both surfaces at the ends, so no gap shows.
        const sink = j === 0 || j === NA ? r * 0.015 + 0.00015 : 0;
        pos.push(xc + (r + sink) * cx, y, sd * (zc + (r + sink) * cz));
        nor.push(-cx, 0, -sd * cz);
      }
    }
    const W = NA + 1;
    for (let i = 0; i < NS; i++) for (let j = 0; j < NA; j++) {
      const a = base + i * W + j, b = a + 1, c = a + W, e = c + 1;
      if (sd < 0) idx.push(a, b, c, b, e, c); else idx.push(a, c, b, b, c, e);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return g;
};

FV.Scene = class {
  constructor(canvas) {
    this.canvas = canvas;
    // Logarithmic depth: the view spans 1 cm (rocket up close) to ~10 km (mountains). A normal depth
    // buffer can't resolve a bush in front of the ground at that range, and objects blink out.
    // No canvas MSAA: everything is drawn through the composer's 4x MSAA target, and the canvas only
    // receives full-screen passes.
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true, logarithmicDepthBuffer: true, powerPreference: "high-performance" }));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.NeutralToneMapping;
    r.toneMappingExposure = 1.0;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap; // soft edges from shadow.radius
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.01, 1.5e6); // to the horizon from 100 km up
    this.controls = new THREE.OrbitControls(this.camera, canvas);
    this.controls.enableDamping = false;
    this.controls.zoomSpeed = 1.2;
    this.mode = "chase";
    this.model = "classic"; // airframe (FV.ROCKETS)
    this.REST = 0.14; // m
    this.k = 1; // rocket size multiplier (wide view)
    this.version = 0; // bumped when anything not captured by the camera and time changes (refinement)

    // Scenery and image-based lighting from the sky photo; the photo's sun is a real light.
    this.env = new FV.Env(r);
    this.scene.add(this.env.group);
    this.env.earth.receiveShadow = true; // (so that it takes the clouds' shadows)
    this.shadeByClouds(this.env.group);
    this.scene.fog = new THREE.FogExp2(0xffffff, 1.25e-4);
    this.scene.environmentIntensity = 1;
    // Sun with an 8k shadow map over the pad area.
    const sun = (this.sun = new THREE.DirectionalLight(0xffffff, 3));
    sun.castShadow = true;
    sun.shadow.mapSize.set(8192, 8192);
    Object.assign(sun.shadow.camera, { left: -45, right: 45, top: 45, bottom: -45, near: 1, far: 340 });
    sun.shadow.bias = -0.0002;
    sun.shadow.normalBias = 0.012;
    sun.shadow.radius = 3;
    this.scene.add(sun, sun.target);
    // Cinematic sky light: each sample moves it to another direction in the sky (FV.Cinematic), with
    // its own shadow map, so the average is sky light that real objects block (soft shading under
    // and around everything). The image-based sky light is turned down by as much.
    const sky = (this.skyLight = new THREE.DirectionalLight(0xffffff, 0));
    sky.shadow.mapSize.set(4096, 4096);
    Object.assign(sky.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, near: 1, far: 520 });
    sky.shadow.bias = -0.0004; sky.shadow.normalBias = 0.02; sky.shadow.radius = 4;
    sky.visible = false;
    this.scene.add(sky, sky.target);
    // Light bounced off the ground, which the image-based light carried before it was turned down.
    this.bounce = new THREE.HemisphereLight(0x000000, 0x000000, 1);
    this.bounce.visible = false;
    this.scene.add(this.bounce);
    // Motor glow on the ground and the rocket while burning.
    this.glow = new THREE.PointLight(0xff9a40, 0, 25, 2);
    this.scene.add(this.glow);

    this.world = new THREE.Group();
    this.scene.add(this.world);
    this.buildPost();
    this.setQuality(4);
    this.applyPreset("golden");
    // The photos decode asynchronously: rebuild the lighting map once they are in.
    this.env.onSky = () => { this.scene.environment = this.env.envMap; this.version++; };
    this.env.ready.then(() => this.applyPreset(this.preset));
  }

  // Post-processing, all in linear HDR: scene (4x MSAA) -> ambient occlusion (GTAO, from the depth
  // buffer) -> bloom -> grade (vignette, grain) -> tone mapping and sRGB.
  buildPost() {
    const r = this.renderer;
    const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(4, 4) });
    const C = (this.composer = new THREE.EffectComposer(r, rt));
    this.renderPass = new THREE.RenderPass(this.scene, this.camera);
    C.addPass(this.renderPass);
    const ao = (this.aoPass = new THREE.GTAOPass(this.scene, this.camera, 4, 4, { depthTexture: rt.depthTexture }));
    for (const m of [ao.gtaoMaterial, ao.pdMaterial]) {
      m.uniforms.fvNear = { value: this.camera.near };
      m.uniforms.fvFar = { value: this.camera.far };
    }
    // Thin objects (pad legs, rods) must not count as thick walls, or they leave dark smudges on the
    // ground behind them.
    ao.updateGtaoMaterial({ radius: 0.5, distanceExponent: 1.4, thickness: 0.25, scale: 1.0, samples: 16 });
    ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
    ao.blendIntensity = 0.9;
    C.addPass(ao);
    this.bloom = new THREE.UnrealBloomPass(new THREE.Vector2(4, 4), 0.22, 0.55, 1.6);
    C.addPass(this.bloom);
    // Sun shafts (cinematic): march from each pixel towards the sun on screen, adding up the sky that
    // is brighter than a threshold. Smoke, terrain and the rocket are darker, so they block it, and
    // faint rays show through gaps in the trail. Only while the sun is on or near the screen.
    this.shafts = new THREE.ShaderPass({
      uniforms: { tDiffuse: { value: null }, uSun: { value: new THREE.Vector2() }, uStr: { value: 0 }, uTh: { value: 10 }, uAsp: { value: 1 }, uCol: { value: new THREE.Vector3(1, 0.9, 0.75) } },
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: `uniform sampler2D tDiffuse; uniform vec2 uSun; uniform float uStr, uTh, uAsp; uniform vec3 uCol; varying vec2 vUv;
        float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main(){
          vec3 c = texture2D(tDiffuse, vUv).rgb;
          vec2 d = (uSun - vUv) / 72.0, p = vUv + d * h(gl_FragCoord.xy);
          float acc = 0.0, w = 1.0;
          for (int i = 0; i < 72; i++) {
            p += d;
            if (p.x < 0.0 || p.y < 0.0 || p.x > 1.0 || p.y > 1.0) break;
            float l = dot(texture2D(tDiffuse, p).rgb, vec3(0.2126, 0.7152, 0.0722));
            acc += min(max(l - uTh, 0.0), 20.0) * w; w *= 0.975;
          }
          vec2 q = (vUv - uSun) * vec2(uAsp, 1.0);
          gl_FragColor = vec4(c + uCol * (acc / 72.0) * uStr * exp(-dot(q, q) * 5.0), 1.0);
        }`,
    });
    this.shafts.enabled = false;
    C.addPass(this.shafts);
    // Heat shimmer: ripple the image along the exhaust while the motor burns (screen space).
    this.shimmer = new THREE.ShaderPass({
      uniforms: { tDiffuse: { value: null }, uNoise: { value: this.env.noiseTex }, uA: { value: new THREE.Vector2() }, uB: { value: new THREE.Vector2() },
        uW: { value: 0.01 }, uStr: { value: 0 }, uT: { value: 0 }, uAsp: { value: 1 } },
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: `uniform sampler2D tDiffuse, uNoise; uniform vec2 uA, uB; uniform float uW, uStr, uT, uAsp; varying vec2 vUv;
        void main(){
          vec2 p = vec2(vUv.x * uAsp, vUv.y), a = vec2(uA.x * uAsp, uA.y), b = vec2(uB.x * uAsp, uB.y);
          vec2 ab = b - a; float h = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-8), 0.0, 1.0);
          float d = length(p - a - ab * h) / (uW * (0.6 + 1.6 * h));
          float m = exp(-d * d) * smoothstep(0.0, 0.08, h) * (1.0 - h);
          vec2 q = p / (uW * 6.0);
          vec2 n = vec2(texture2D(uNoise, q + vec2(0.0, uT * 3.1)).r, texture2D(uNoise, q * 1.3 + vec2(0.37, uT * 2.3)).r) - 0.5;
          gl_FragColor = texture2D(tDiffuse, vUv + n * uStr * m);
        }`,
    });
    this.shimmer.enabled = false;
    C.addPass(this.shimmer);
    this.grade = new THREE.ShaderPass({
      uniforms: { tDiffuse: { value: null }, uVig: { value: 0.22 }, uGrain: { value: 0.025 }, uSeed: { value: 0 }, uSat: { value: 1.06 } },
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: `uniform sampler2D tDiffuse; uniform float uVig, uGrain, uSeed, uSat; varying vec2 vUv;
        float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233)) + uSeed) * 43758.5453); }
        void main(){
          vec3 c = texture2D(tDiffuse, vUv).rgb;
          float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
          c = max(mix(vec3(l), c, uSat), 0.0);
          vec2 q = vUv - 0.5; c *= 1.0 - uVig * dot(q, q) * 2.2;
          c *= 1.0 + uGrain * (h(gl_FragCoord.xy) + h(gl_FragCoord.xy + 17.3) - 1.0);
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
    C.addPass(this.grade);
    C.addPass(new THREE.OutputPass());
    // Dither: about one 8-bit step of triangular noise on the final (sRGB) image, so smooth gradients
    // like the sky don't band on the 8-bit canvas or in the video.
    this.dither = new THREE.ShaderPass({
      uniforms: { tDiffuse: { value: null }, uSeed: { value: 0 } },
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: `uniform sampler2D tDiffuse; uniform float uSeed; varying vec2 vUv;
        float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233)) + uSeed * 7.13) * 43758.5453); }
        void main(){
          vec4 c = texture2D(tDiffuse, vUv);
          float n = h(gl_FragCoord.xy) + h(gl_FragCoord.xy + 31.7) - 1.0;
          gl_FragColor = vec4(c.rgb + n / 255.0, 1.0);
        }`,
    });
    C.addPass(this.dither);
  }

  // Render through the post chain. skipScene: the colour is already in the composer's read buffer
  // (cinematic average); only the post passes run.
  render(skipScene, seed = 0) {
    const C = this.composer, depth = C.readBuffer.depthTexture;
    this.aoPass.gtaoMaterial.uniforms.tDepth.value = depth;
    this.aoPass.pdMaterial.uniforms.tDepth.value = depth;
    this.grade.uniforms.uSeed.value = seed;
    this.dither.uniforms.uSeed.value = seed % 97;
    this.renderPass.enabled = !skipScene;
    this.updateShafts();
    C.render();
    this.renderPass.enabled = true;
  }

  applyPreset(name) {
    const P = this.env.setPreset(name);
    this.preset = name;
    this.sun.color.copy(P.sunCol);
    this.sun.intensity = P.sunI;
    this.sun.position.copy(this.env.sunDir).multiplyScalar(this.cineOn ? 260 : 160);
    this.scene.fog.color.copy(P.fog);
    this.scene.fog.density = P.fogDensity * (this.cineOn ? FV.CINE_FOG : 1);
    this.scene.environment = this.env.envMap;
    this.sunSky = P.sunSky;
    if (this.smokeMat) this.smokeMat.uniforms.uSunCol.value.set(...P.sunSky);
    this.env.lightClouds();
    this.version++;
  }
  // ------------------------------------------------------------ build per flight
  setFlight(F) {
    this.F = F;
    this.world.clear();
    // Launch pad: a 2 ft rocket on a rod pad, the 4 ft ones on a pad half as big again with a rail.
    this.spec = this.model === "ork" ? FV.orkSpec : this.model === "twostage" ? FV.TWO_STAGE : null;
    const dims = FV.airframe(this.model, F.rocket).dims, tall = this.spec ? this.spec.stages.reduce((s, st) => s + FV.stageLen(st), 0) * 1000 : dims ? dims.length_mm : 0;
    this.padK = tall > 900 ? 1.5 : 1;
    this.PAD = 0.3 * this.padK; // launch pad height (m): the blast plate the rocket sits on
    this.rocketDims = F.rocket;
    this.apo = Math.max(30, F.stats.apogee_agl_m);
    const e = F.ev;
    // Ejection: the shock near apogee if there is one, else a second after apogee.
    this.tEj = e.sep != null && e.sep > e.apogee - 3 ? e.sep : e.apogee + 1;
    // Chute opening: the measured opening if the charge was seen separately, else with the ejection.
    this.tOpen = e.eject != null && e.shock != null && e.shock > this.tEj ? e.shock : this.tEj;
    // Dual deployment: the first chute is a small drogue, and the main opens here (else null).
    this.tMain = e.main != null && e.main > this.tOpen + 0.5 ? e.main : null;
    this.tBurn = e.burnout ?? 1.6;
    // Burns, as [start, end], and the times a staged rocket drops a booster.
    this.burns = [[0, this.tBurn], ...F.burns];
    this.tBurnLast = this.burns[this.burns.length - 1][1];
    this.drops = this.spec && this.spec.stages.length > 1 ? F.drops.slice(0, this.spec.stages.length - 1) : [];
    // Sideways estimate (see FV.computeTrack): the rocket weathercocks into the wind, so the
    // decorative wind blows back along the track; ground height where it lands.
    const end = F.track ? F.track.end : [0, 0], top = F.track?.top || end;
    this.landXZ = [end[0], -end[1]];
    this.landY = this.env.groundY(this.landXZ[0], this.landXZ[1]);
    this.env.setLanding(this.landXZ[0], this.landXZ[1], F.ev.landing ?? F.tMax, e.apogee);
    this.env.keepClear(this.landXZ[0], this.landXZ[1], 6); // nothing standing where it lands
    if (Math.hypot(top[0], top[1]) > 1) this.env.wind.set(-top[0], 0, top[1]).normalize();
    else this.env.wind.set(0.8, 0, -0.6).normalize();
    this.buildRuler();
    this.buildRocket(F.rocket);
    this.buildChute();
    this.buildBoosterChutes();
    this.planBoosters();
    this.buildTrail();
    this.buildSmoke();
    this.buildSparks();
    this.buildGroundCam();
    this.setMode(this.mode, true);
  }


  // The altitude pole (ticks, rings and height labels) was removed; the empty group and label list
  // stay so setMode and the rest need no special case.
  buildRuler() {
    this.decor = new THREE.Group();
    this.world.add(this.decor);
    this.labels = [];
  }

  // Paint for a tube section (u around, v up; u = 0 faces +x once the mesh is turned): white with
  // faint mottling and the spiral seam of a wound paper tube; detail(x, u, v, ppm, W, Hh) adds the rest.
  tubeTexture(lenMm, R, detail, base = "#f3f4f6") {
    const circ = 2 * Math.PI * R * 1000, ppm = 6.5;
    const W = Math.round(circ * ppm), Hh = Math.round(lenMm * ppm);
    const c = document.createElement("canvas"); c.width = W; c.height = Hh;
    const x = c.getContext("2d");
    x.fillStyle = base; x.fillRect(0, 0, W, Hh);
    for (let i = 0; i < Math.round(lenMm * 3.3); i++) { x.fillStyle = `rgba(${120 + (i % 60)},${120 + (i % 50)},130,0.025)`; x.fillRect(Math.random() * W, Math.random() * Hh, 2 + Math.random() * 8, 2 + Math.random() * 8); }
    // Spiral seam: one turn per 70 mm, seen faintly through the paint.
    x.strokeStyle = "rgba(90,95,105,0.12)"; x.lineWidth = 1.6;
    for (let y0 = -70 * ppm; y0 < Hh + 70 * ppm; y0 += 70 * ppm) { x.beginPath(); x.moveTo(0, y0); x.lineTo(W, y0 - 70 * ppm); x.stroke(); }
    const u = (f) => f * W, v = (mm) => Hh - mm * ppm; // canvas x of a fraction around; y of a height (mm) up the section
    detail(x, u, v, ppm, W, Hh);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    return t;
  }

  // Lower body: soot and scuffs at the tail, an arrow sticker and a warning triangle between two fins
  // (pictograms only, no text), and shear-pin screws at the top for the coupler.
  bodyTexture(bodyMm, R, finRootMm, M) {
    return this.tubeTexture(bodyMm, R, (x, u, v, ppm, W) => {
      const BLUE = M.stripe;
      const g = x.createLinearGradient(0, v(0), 0, v(45));
      g.addColorStop(0, "rgba(40,36,32,0.55)"); g.addColorStop(1, "rgba(40,36,32,0)");
      x.fillStyle = g; x.fillRect(0, v(45), W, 45 * ppm);
      for (let i = 0; i < 60; i++) { x.fillStyle = "rgba(40,36,32,0.06)"; x.fillRect(Math.random() * W, v(10 + Math.random() * 50), 1.5 * ppm, (10 + Math.random() * 40) * ppm); }
      for (let i = 0; i < 25; i++) { x.fillStyle = "rgba(120,110,100,0.12)"; x.fillRect(Math.random() * W, v(Math.random() * finRootMm * 1.3), (1 + Math.random() * 4) * ppm, 0.4 * ppm); }
      // Double pinstripe around the body, a third of the way up.
      x.fillStyle = BLUE;
      x.fillRect(0, v(bodyMm * 0.36 + 1.4), W, 1.4 * ppm);
      x.fillRect(0, v(bodyMm * 0.36 - 2.2), W, 0.6 * ppm);
      const cx = u(0.125), sy = finRootMm + 16;
      x.save(); x.translate(cx, v(sy)); x.scale(1.6, 1.6); x.translate(-cx, -v(sy));
      // Arrow sticker: white tag, blue border, an up arrow.
      x.fillStyle = "#ffffff"; x.strokeStyle = BLUE; x.lineWidth = 0.6 * ppm;
      x.beginPath(); x.roundRect(cx - 3.5 * ppm, v(sy + 7), 7 * ppm, 13 * ppm, 1 * ppm); x.fill(); x.stroke();
      x.fillStyle = BLUE;
      x.fillRect(cx - 0.6 * ppm, v(sy + 3), 1.2 * ppm, 7 * ppm);
      x.beginPath(); x.moveTo(cx, v(sy + 5.5)); x.lineTo(cx - 2.2 * ppm, v(sy + 2.5)); x.lineTo(cx + 2.2 * ppm, v(sy + 2.5)); x.fill();
      x.restore();
      // Warning triangle with an exclamation mark drawn as a bar and a dot.
      const ty = 16;
      x.save(); x.translate(cx, v(ty + 3)); x.scale(1.5, 1.5); x.translate(-cx, -v(ty + 3));
      x.beginPath(); x.moveTo(cx, v(ty + 6)); x.lineTo(cx - 3.6 * ppm, v(ty)); x.lineTo(cx + 3.6 * ppm, v(ty)); x.closePath(); x.fill();
      x.fillStyle = "#ffffff";
      x.fillRect(cx - 0.4 * ppm, v(ty + 4.2), 0.8 * ppm, 2.4 * ppm);
      x.fillRect(cx - 0.4 * ppm, v(ty + 1.3), 0.8 * ppm, 0.8 * ppm);
      x.restore();
      // Shear pins (two screws) just below the coupler.
      for (const f of [0.125, 0.625]) { x.fillStyle = "#9aa1aa"; x.beginPath(); x.arc(u(f), v(bodyMm - 6), 0.9 * ppm, 0, 7); x.fill(); x.fillStyle = "#6b727c"; x.fillRect(u(f) - 0.7 * ppm, v(bodyMm - 6) - 0.12 * ppm, 1.4 * ppm, 0.24 * ppm); }
    }, M.base);
  }

  // Upper section: three static-port holes around the middle and a switch-access sticker near the
  // bottom (a blue-edged tag with a round port).
  payloadTexture(lenMm, R, M) {
    return this.tubeTexture(lenMm, R, (x, u, v, ppm) => {
      for (const f of [0.125, 0.458, 0.792]) {
        x.fillStyle = "#2a2d33"; x.beginPath(); x.arc(u(f), v(lenMm * 0.55), 0.8 * ppm, 0, 7); x.fill();
        x.strokeStyle = "rgba(60,64,72,0.25)"; x.lineWidth = 0.3 * ppm; x.beginPath(); x.arc(u(f), v(lenMm * 0.55), 1.4 * ppm, 0, 7); x.stroke();
      }
      const cx = u(0.625), y = 14;
      x.save(); x.translate(cx, v(y + 4.5)); x.scale(1.5, 1.5); x.translate(-cx, -v(y + 4.5));
      x.fillStyle = "#ffffff"; x.strokeStyle = M.stripe; x.lineWidth = 0.6 * ppm;
      x.beginPath(); x.roundRect(cx - 3 * ppm, v(y + 9), 6 * ppm, 9 * ppm, 1.2 * ppm); x.fill(); x.stroke();
      x.fillStyle = "#2a2d33"; x.beginPath(); x.arc(cx, v(y + 6), 1.5 * ppm, 0, 7); x.fill();
      x.fillStyle = M.stripe; x.fillRect(cx - 1.8 * ppm, v(y + 2.4), 3.6 * ppm, 0.9 * ppm);
      x.restore();
    }, M.base);
  }

  // Three airframes of about the same size (the flight's diameter and length): fin shape and colours
  // differ. "tabs" has a hinged roll-control tab on each fin's trailing edge, driven by the logged
  // command angle. The avionics (the IMU the data comes from) ride in the upper section, under the nose:
  // after separation that section follows the data, and the booster hangs below it on the shock cord.
  buildRocket(rk0) {
    if (this.spec) return this.buildStack(this.spec, this.drops.length);
    this.flames = []; this.boosters = []; this.BL = 0;
    const mm = 0.001, M = FV.airframe(this.model, rk0), rk = { ...rk0, ...M.dims };
    const R = (rk.diameter_mm / 2) * mm, L = rk.length_mm * mm;
    const nose = rk.nose_mm * mm, pay = rk.payload_mm * mm, cpl = rk.coupler_mm * mm;
    const body = L - nose - pay - cpl;
    const lo = new THREE.Group(), hi = new THREE.Group();
    const gloss = { roughness: 0.36, clearcoat: 0.8, clearcoatRoughness: 0.15 };
    const tubeMat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, map: this.bodyTexture(body / mm, R, M.fin.root, M), ...gloss });
    const plain = new THREE.MeshPhysicalMaterial({ color: 0xffffff, ...gloss });
    const accent = new THREE.MeshPhysicalMaterial({ color: M.accent, roughness: M.accentRough ?? 0.4, metalness: M.accentMetal ?? 0, clearcoat: 0.8, clearcoatRoughness: 0.2 });
    // Fins: painted, with mottled paint, scuffs and a few scratches, and grime towards the tail.
    const finMat = weathered(new THREE.MeshPhysicalMaterial({ color: M.finCol ?? M.accent, roughness: (M.accentRough ?? 0.4) + 0.05, metalness: M.accentMetal ?? 0, clearcoat: 0.6, clearcoatRoughness: 0.3 }),
      { dust: 0, grime: 0.32, scratch: 0.12, scale: 14 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.6 });
    const cyl = (r, h, mat, y, parent, seg = 64, open = false) => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, seg, 1, open), mat);
      m.position.y = y;
      parent.add(m);
      return m;
    };
    // Body tubes are finely divided: seen along the body from the onboard camera, 64 flat facets showed
    // as a zigzag in the painted stripes.
    cyl(R, body, tubeMat, body / 2, lo, 384, true).rotation.y = -Math.PI / 2; // texture u = 0 faces +x
    cyl(R * 1.012, cpl, accent, body + cpl / 2, lo, 64, true);
    // (Its ends closed: it is a hair wider than the tubes, and from above you would see inside.)
    for (const [y, way] of [[body + cpl, -1], [body, 1]]) { const ring = new THREE.Mesh(new THREE.RingGeometry(R * 0.96, R * 1.012, 96).rotateX((way * Math.PI) / 2), accent); ring.position.y = y; lo.add(ring); }
    // Inside (seen at separation, and by the onboard camera): the tube's wall, a bulkhead a little way
    // down with an eyebolt for the shock cord, and the cord's knot.
    const inner = new THREE.MeshStandardMaterial({ color: 0x8c7b62, roughness: 0.9, side: THREE.BackSide });
    const metal = new THREE.MeshStandardMaterial({ color: 0xb8bec6, metalness: 0.85, roughness: 0.3 });
    const wood = new THREE.MeshStandardMaterial({ color: 0xa88a62, roughness: 0.85 });
    cyl(R * 0.985, 0.2, inner, body + cpl - 0.1, lo, 64, true);
    const bh = cyl(R * 0.98, 6 * mm, wood, body + cpl - 0.16, lo, 48);
    const eye = new THREE.Mesh(new THREE.TorusGeometry(R * 0.18, R * 0.035, 8, 20), metal); eye.position.y = body + cpl - 0.16 + R * 0.2; lo.add(eye);
    for (const s of [-1, 1]) { const nut = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.07, R * 0.07, 3 * mm, 6), metal); nut.position.set(s * R * 0.12, body + cpl - 0.157, 0); lo.add(nut); }
    void bh;
    // Upper section (avionics bay): body colour, a band under the nose.
    const band = Math.min(pay * 0.3, R * 1.8);
    plain.map = this.payloadTexture((pay - band) / mm, R, M);
    // Relief from the paint: stickers, pinstripes and seams stand a hair proud of the tube.
    for (const m of [tubeMat, plain]) { m.bumpMap = m.map; m.bumpScale = 0.5; }
    this.bumpMats = [tubeMat, plain];
    cyl(R, pay - band, plain, body + cpl + (pay - band) / 2, hi, 256, true).rotation.y = -Math.PI / 2;
    // The avionics bay's coupler sticks out below the upper section into the booster; its end is a
    // bulkhead with an eyebolt, two threaded rods and a switch-band screw pattern.
    {
      const cl = Math.min(0.1, pay * 0.4), cpm = new THREE.MeshStandardMaterial({ color: 0xc9b48c, roughness: 0.8 });
      cyl(R * 0.96, cl, cpm, body + cpl - cl / 2 + 0.01, hi, 64, true);
      cyl(R * 0.955, cl + 0.02, inner, body + cpl - cl / 2 + 0.02, hi, 64, true);
      const by = body + cpl - cl + 0.012;
      cyl(R * 0.955, 6 * mm, wood, by, hi, 48);
      const e2 = new THREE.Mesh(new THREE.TorusGeometry(R * 0.18, R * 0.035, 8, 20), metal); e2.position.y = by - R * 0.2; hi.add(e2);
      // Where the shock cord is tied: the far side of each eyebolt (rocket frame; see updateRecovery).
      this.eyes = { lo: body + cpl - 0.16 + R * 0.38 - L / 2, hi: by - R * 0.38 - L / 2, r: R * 0.95 };
      for (const [g, y] of [[lo, this.eyes.lo], [hi, this.eyes.hi]]) g.add(FV.cordKnot(R, y + L / 2));
      for (const s of [-1, 1]) { const rod = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.04, R * 0.04, 8 * mm, 8), metal); rod.position.set(s * R * 0.45, by - 4 * mm, 0); hi.add(rod); }
    }
    cyl(R, band, accent, body + cpl + pay - band / 2, hi);
    // Fins: an airfoil section in the model's planform, thicker on a bigger rocket (1.5 cm on the 4 ft
    // ones, about 9 mm on the 2 ft one).
    // (A model can give its own thickness, th mm, and flat plates.)
    const f = M.fin, ft = f.th ? f.th * mm : Math.max(2 * mm, R * 0.555), fy = (f.te || 0) * mm;
    const finDim = { x0: R * 0.9, root: f.root * mm, tip: f.tip * mm, span: f.span * mm + R * 0.1, sweep: f.sweep * mm, fy, ft, sec: f.flat ? FV.flatSection : FV.finSection };
    const fg = FV.finGeometry({ ...finDim, notch: f.notch && { s0: f.notch.s0, s1: f.notch.s1, chord: f.notch.chord * mm } });
    // Fillets, as on a fin with tip-to-tip plies: a concave curve that leaves the body tube flush and runs
    // up into the fin's face, so the two read as one piece. In each section it is an arc of radius rf
    // touching both the tube (a circle) and the fin's side at that point of the chord; toward the leading
    // edge it wraps round the front of the fin and feathers out on the tube.
    const filletG = FV.filletGeometry({ R, rf: R * 0.42, ...finDim });
    const nf = rk.fins || 3;
    this.tabs = [];
    for (let i = 0; i < nf; i++) {
      const fin = new THREE.Group();
      fin.rotation.y = (i / nf) * Math.PI * 2;
      fin.add(new THREE.Mesh(fg, finMat), new THREE.Mesh(filletG, finMat));
      if (M.tabs) {
        // Tab: fills the notch in the fin (a hair smaller), turning about a pin at its forward edge.
        const span = finDim.span, n = M.fin.notch, gap = 0.5 * mm;
        const tw = (n.s1 - n.s0) * span - 2 * gap, tc = n.chord * mm - gap;
        const pivot = new THREE.Group();
        pivot.position.set(finDim.x0 + ((n.s0 + n.s1) / 2) * span, fy + n.chord * mm, 0);
        // As thick as the fin around it (at the hinge and at the trailing edge).
        const tabG = new THREE.BoxGeometry(tw, tc, 1), tp = tabG.attributes.position, sMid = (n.s0 + n.s1) / 2, chord = finDim.root - finDim.sweep * sMid;
        for (let k = 0; k < tp.count; k++) tp.setZ(k, tp.getZ(k) * ft * 1.03 * finDim.sec(1 - (tp.getY(k) > 0 ? (n.chord * mm) / chord : 0)));
        tabG.computeVertexNormals();
        const plate = new THREE.Mesh(tabG, new THREE.MeshPhysicalMaterial({ color: M.tabCol, roughness: 0.4, clearcoat: 0.7, clearcoatRoughness: 0.2 }));
        plate.position.y = -tc / 2 - gap;
        const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.6 * mm, 0.6 * mm, tw + 2 * gap, 12).rotateZ(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xb8bec6, metalness: 0.8, roughness: 0.3 }));
        pin.position.y = -0.6 * mm;
        pivot.add(plate, pin);
        fin.add(pivot);
        this.tabs.push(pivot);
      }
      lo.add(fin);
    }
    const lugA = Math.PI / nf, lugDir = new THREE.Vector3(Math.cos(lugA), 0, -Math.sin(lugA));
    this.lugDir = lugDir;
    if (this.padK > 1) {
      // Rail buttons (delrin, on screws) for the 1515 rail, one above the fins, one at mid-body.
      const btn = new THREE.LatheGeometry([new THREE.Vector2(0.001, 0), new THREE.Vector2(5 * mm, 0), new THREE.Vector2(5 * mm, 2 * mm), new THREE.Vector2(3.5 * mm, 2.6 * mm), new THREE.Vector2(3.5 * mm, 5 * mm), new THREE.Vector2(8 * mm, 5.2 * mm), new THREE.Vector2(8 * mm, 7.5 * mm), new THREE.Vector2(0.001, 7.6 * mm)], 24).rotateZ(-Math.PI / 2);
      const bm = new THREE.MeshPhysicalMaterial({ color: 0x1b1c1e, roughness: 0.35, clearcoat: 0.4 });
      for (const y of [M.fin.root * mm + 30 * mm, body * 0.55]) {
        const m = new THREE.Mesh(btn, bm); m.position.copy(lugDir).multiplyScalar(R - 0.5 * mm).setY(y); m.rotation.y = lugA; lo.add(m);
      }
      // A vent hole on the avionics bay, and an aluminium nose tip.
      const vent = new THREE.Mesh(new THREE.CircleGeometry(1.6 * mm, 16), new THREE.MeshBasicMaterial({ color: 0x0b0b0c }));
      vent.position.set(R + 0.1 * mm, body + cpl + pay * 0.4, 0); vent.rotation.y = Math.PI / 2; hi.add(vent);
    } else {
      const lug = cyl(1.8 * mm, 40 * mm, tubeMat, body * 0.45, lo, 16);
      lug.position.set(R + 1.8 * mm, lug.position.y, 0);
      lug.position.applyAxisAngle(new THREE.Vector3(0, 1, 0), lugA);
    }
    // Onboard camera pod: between two fins (not the lug's), halfway up, lens looking aft.
    const camA = 3 * Math.PI / nf, out = new THREE.Vector3(Math.cos(camA), 0, -Math.sin(camA));
    // On the avionics bay, so after separation it moves with the IMU and position data.
    const camY = body + cpl + pay * 0.3;
    // A slim fairing lying along the tube, standing about a quarter of its radius proud, the lens in its
    // flat aft end.
    const fr = R * 0.3, fl = R * 2.2, pod = new THREE.Group(), shell = new THREE.MeshPhysicalMaterial({ color: 0x1d2024, roughness: 0.35, clearcoat: 0.6 });
    const nosePart = new THREE.Mesh(new THREE.SphereGeometry(fr, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, fl * 0.55 / fr, 1), shell); nosePart.position.y = fl * 0.2;
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(fr, fr, fl * 0.4, 24), shell);
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(fr * 0.5, fr * 0.5, 1 * mm, 20), new THREE.MeshPhysicalMaterial({ color: 0x0a0c10, roughness: 0.05, metalness: 0.2, clearcoat: 1 }));
    lens.position.set(fr * 0.35, -fl * 0.2 - 0.3 * mm, 0);
    pod.add(nosePart, barrel, lens);
    pod.position.copy(out).multiplyScalar(R - fr * 0.1).setY(camY); pod.rotation.y = camA;
    hi.add(pod);
    // The picture is taken from a little further out than the lens is drawn, so it sees the fins' faces
    // (and the tabs) at an angle, not edge-on; further out on the tab rocket, so the tabs show.
    const podOut = M.tabs ? R * 2.2 : Math.max(2.6 * mm, R * 0.9);
    // Motor: casing poking out of the tail, nozzle, retainer hook; sized to the airframe (18 mm in a
    // 25 mm tube, scaled up for larger ones).
    cyl(R * 0.98, 2 * mm, dark, 1 * mm, lo, 48);
    if (this.padK > 1) {
      // Screw-on motor retainer: a black anodised cap with a knurled ring, proud of the tail.
      const ret = new THREE.MeshPhysicalMaterial({ color: 0x18191b, metalness: 0.6, roughness: 0.35, clearcoat: 0.5 });
      cyl(R * 0.62, 12 * mm, ret, -5 * mm, lo, 48);
      cyl(R * 0.66, 5 * mm, ret, -8 * mm, lo, 24);
    }
    const motor = new THREE.Group(); motor.scale.setScalar(Math.max(1, R / (12.4 * mm))); lo.add(motor);
    cyl(9 * mm, 8 * mm, new THREE.MeshStandardMaterial({ color: 0xc8a676, roughness: 0.85 }), -2 * mm, motor, 32);
    this.nozzleMat = new THREE.MeshStandardMaterial({ color: 0x6b5a4a, roughness: 0.95, emissive: 0xff5a10, emissiveIntensity: 0 });
    motor.add(new THREE.Mesh(new THREE.LatheGeometry([new THREE.Vector2(3 * mm, -6.2 * mm), new THREE.Vector2(8.8 * mm, -6.2 * mm), new THREE.Vector2(8.8 * mm, -5.6 * mm), new THREE.Vector2(2.2 * mm, -3 * mm)], 32), this.nozzleMat));
    const hook = new THREE.Mesh(new THREE.BoxGeometry(1.2 * mm, 14 * mm, 0.6 * mm), new THREE.MeshStandardMaterial({ color: 0xb8bec6, metalness: 0.8, roughness: 0.3 }));
    hook.position.set(0, 1 * mm, 9.3 * mm);
    motor.add(hook);
    this.buildFlame(lo, R);

    // Nose cone, on the upper section. Origin at its base; shoulder below. Tangent ogive.
    const prof = [new THREE.Vector2(0, -16 * mm), new THREE.Vector2(R * 0.94, -16 * mm), new THREE.Vector2(R * 0.94, 0)];
    const rho = (R * R + nose * nose) / (2 * R);
    for (let i = 0; i <= 40; i++) {
      const y = (i / 40) * nose, sTip = nose - y;
      prof.push(new THREE.Vector2(Math.max(0, Math.sqrt(Math.max(0, rho * rho - (nose - sTip) ** 2)) + R - rho), y));
    }
    const nc = new THREE.Mesh(new THREE.LatheGeometry(prof, 64), accent);
    nc.position.y = body + cpl + pay;
    hi.add(nc);
    if (this.padK > 1) {
      // Machined aluminium tip on the bigger noses.
      const tl = nose * 0.07, tip = [];
      for (let i = 0; i <= 12; i++) { const y = nose - tl + (i / 12) * tl, sT = nose - y; tip.push(new THREE.Vector2(Math.max(0, Math.sqrt(Math.max(0, rho * rho - (nose - sT) ** 2)) + R - rho) * 1.01 + 0.0001, y)); }
      const tm = new THREE.Mesh(new THREE.LatheGeometry(tip, 48), new THREE.MeshStandardMaterial({ color: 0xd4d8dc, metalness: 0.9, roughness: 0.25 }));
      tm.position.y = body + cpl + pay; hi.add(tm);
    }

    // Whole-rocket frame: origin at the CG (mid-length), y along the axis.
    const cgFromTail = L * 0.5;
    for (const g of [lo, hi]) g.children.forEach((c) => (c.position.y -= cgFromTail));
    for (const g of [lo, hi]) g.traverse((o) => { if (o.isMesh && !o.userData.noShadow && o.material.transparent !== true) { o.castShadow = true; o.receiveShadow = true; } });
    this.rocket = hi; // follows the data all flight
    this.lower = lo; // follows it until separation, then hangs on the cord
    this.world.add(hi, lo);
    this.nozzleMats = [this.nozzleMat]; this.Lall = L;
    this.R = R; this.L = L; this.tailToCg = cgFromTail; this.noseToCg = L - cgFromTail;
    this.sepY = body + cpl - cgFromTail; // the joint between the sections, rocket frame
    this.upC = (body + cpl + L) / 2 - cgFromTail; // middle of the upper section
    this.upHalf = (L - body - cpl) / 2;
    this.lowC = (body + cpl) / 2 - cgFromTail;
    // The chute and its cords grow with the rocket (sized for a 2 ft rocket at 1).
    this.chuteK = Math.min(2.4, Math.max(1, L / 0.61));
    this.finSpan = M.fin.span * mm;
    this.camMount = { p: out.clone().multiplyScalar(R + podOut).setY(camY - 11 * mm - cgFromTail), out };
    this.buildPad(R);
  }

  // Launch pad: a round steel blast deflector, PAD m up, sitting on the hub where three splayed legs
  // meet; a 3 mm launch rod along the rocket axis at T-0 in a clamp on the plate; igniter leads from
  // two clips by the nozzle, across the plate, over its edge and along the ground to the controller.
  // The rocket sits on the plate (see pose: drawn PAD higher until it is 2 m up).
  buildPad(Rreal) {
    // Built at the rod pad's size, then scaled up for the big pad (padK); the rail goes in separately.
    const K = this.padK || 1, R = Rreal / K;
    const mm = 0.001, pad = new THREE.Group(), up = new THREE.Vector3(0, 1, 0), PH = this.PAD / K, PR = 0.13, PT = 0.005;
    const ax = this.bodyAxis(FV.viewQuat(this.F, -0.05));
    const aniso = this.renderer.capabilities.getMaxAnisotropy();
    const steel = new THREE.MeshStandardMaterial({ color: 0xa3abb5, metalness: 0.7, roughness: 0.58 });
    const black = new THREE.MeshStandardMaterial({ color: 0x26292d, roughness: 0.45, metalness: 0.4 });
    const rubber = new THREE.MeshStandardMaterial({ color: 0x151617, roughness: 0.9 });
    const mesh = (geo, mat, p, q) => { const m = new THREE.Mesh(geo, mat); if (p) m.position.copy(p); if (q) m.quaternion.copy(q); pad.add(m); return m; };
    const along = (a, b, r, mat, seg = 10) => {
      const d = b.clone().sub(a);
      return mesh(new THREE.CylinderGeometry(r, r, d.length(), seg), mat, a.clone().add(b).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(up, d.normalize()));
    };
    // Plate face: spun (circular-brushed) steel, a sooty blast mark with streaks fanning out, heat
    // tint at its edge and scratches; the roughness map follows (soot is matte). Bolts are real geometry.
    const N = 1024, c = document.createElement("canvas"), cr = document.createElement("canvas");
    c.width = c.height = cr.width = cr.height = N;
    const x = c.getContext("2d"), xr = cr.getContext("2d"), C0 = N / 2;
    x.fillStyle = "#9aa2ab"; x.fillRect(0, 0, N, N);
    xr.fillStyle = "rgb(0,175,0)"; xr.fillRect(0, 0, N, N);
    for (let r = 4; r < C0; r += 1.3) {
      const v = 140 + Math.floor(Math.random() * 40);
      x.strokeStyle = `rgba(${v},${v + 6},${v + 14},0.35)`; x.lineWidth = 0.8;
      x.beginPath(); x.arc(C0, C0, r, 0, 7); x.stroke();
    }
    for (let i = 0; i < 70; i++) { // scratches
      const a = Math.random() * 6.28, r0 = Math.random() * C0 * 0.9, l = 20 + Math.random() * 90;
      x.strokeStyle = `rgba(${Math.random() < 0.5 ? "230,235,240" : "60,62,66"},0.25)`; x.lineWidth = 0.7;
      x.beginPath(); x.moveTo(C0 + Math.cos(a) * r0, C0 + Math.sin(a) * r0); x.lineTo(C0 + Math.cos(a) * r0 + Math.cos(a + 1.2) * l, C0 + Math.sin(a) * r0 + Math.sin(a + 1.2) * l); x.stroke();
    }
    const heat = x.createRadialGradient(C0, C0, C0 * 0.25, C0, C0, C0 * 0.75);
    heat.addColorStop(0, "rgba(120,80,150,0.18)"); heat.addColorStop(0.5, "rgba(170,120,60,0.15)"); heat.addColorStop(1, "rgba(170,120,60,0)");
    x.fillStyle = heat; x.fillRect(0, 0, N, N);
    for (const [ctx, col] of [[x, "18,15,12"], [xr, "0,240,0"]]) {
      const soot = ctx.createRadialGradient(C0, C0, 6, C0, C0, C0 * 0.55);
      soot.addColorStop(0, `rgba(${col},0.97)`); soot.addColorStop(0.45, `rgba(${col},0.7)`); soot.addColorStop(1, `rgba(${col},0)`);
      ctx.fillStyle = soot; ctx.fillRect(0, 0, N, N);
      for (let i = 0; i < 160; i++) { // streaks fanning out from the blast
        const a = Math.random() * 6.28, l = C0 * (0.35 + Math.random() * 0.45);
        ctx.strokeStyle = `rgba(${col},${0.05 + Math.random() * 0.12})`; ctx.lineWidth = 2 + Math.random() * 6;
        ctx.beginPath(); ctx.moveTo(C0, C0); ctx.lineTo(C0 + Math.cos(a) * l, C0 + Math.sin(a) * l); ctx.stroke();
      }
    }
    const tex = (cv, srgb) => { const t = new THREE.CanvasTexture(cv); t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.anisotropy = aniso; return t; };
    const face = new THREE.MeshStandardMaterial({ map: tex(c, true), roughnessMap: tex(cr, false), roughness: 1, metalness: 0.65, color: 0xffffff });
    // Plate: a disc with a rolled edge, on a hub.
    mesh(new THREE.CylinderGeometry(PR, PR, PT, 96), [steel, face, steel], new THREE.Vector3(0, PH - PT / 2, 0));
    mesh(new THREE.TorusGeometry(PR, PT * 0.6, 8, 96).rotateX(Math.PI / 2), steel, new THREE.Vector3(0, PH - PT / 2, 0));
    for (let i = 0; i < 4; i++) { // bolts through the plate into the hub flange
      const a = i * Math.PI / 2 + Math.PI / 4;
      mesh(new THREE.CylinderGeometry(4 * mm, 4 * mm, 2.5 * mm, 6), steel, new THREE.Vector3(Math.cos(a) * PR * 0.82, PH + 1.2 * mm, -Math.sin(a) * PR * 0.82));
    }
    // Hub under the plate: a flange, a body with three leg sockets, and a thumbscrew.
    const hubY = PH - PT - 0.025;
    mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.006, 32), black, new THREE.Vector3(0, PH - PT - 0.003, 0));
    mesh(new THREE.CylinderGeometry(0.028, 0.034, 0.045, 24), black, new THREE.Vector3(0, hubY, 0));
    mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.03, 12).rotateZ(Math.PI / 2), black, new THREE.Vector3(0.045, hubY, 0));
    mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.008, 6).rotateZ(Math.PI / 2), rubber, new THREE.Vector3(0.062, hubY, 0));
    // Legs from the hub, splayed out to rubber feet; the wire leaves between two of them.
    const legA = (i) => (i / 3) * Math.PI * 2 + 0.5;
    for (let i = 0; i < 3; i++) {
      const a = legA(i), out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      const top = out.clone().multiplyScalar(0.03).setY(hubY), end = out.clone().multiplyScalar(0.34).setY(0.012);
      mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.03, 12), black, out.clone().multiplyScalar(0.035).setY(hubY - 0.004), new THREE.Quaternion().setFromUnitVectors(up, end.clone().sub(top).normalize()));
      along(top, end, 6 * mm, black, 12);
      mesh(new THREE.CylinderGeometry(10 * mm, 12 * mm, 12 * mm, 12), rubber, end.clone().setY(0.006));
    }
    // Rod, offset from the body by the launch lug, standing in a clamp on the plate (rod pad only).
    if (K === 1) {
      // Through the launch lug, which sits between two fins.
      const q0 = this.toThreeQuat(FV.viewQuat(this.F, -0.05));
      const foot = this.lugDir.clone().applyQuaternion(q0).setY(0).normalize().multiplyScalar(R + 1.8 * mm).setY(PH);
      along(foot, foot.clone().addScaledVector(ax, 0.9), 1.5 * mm, steel, 8);
      along(foot.clone().addScaledVector(ax, -0.002), foot.clone().addScaledVector(ax, 0.035), 7 * mm, black, 16);
      mesh(new THREE.BoxGeometry(0.03, 0.012, 0.02), black, foot.clone().setY(PH + 0.006));
    }
    // Igniter leads (a twisted pair): clips just outside the motor, across the plate top, over the
    // rim, down to the ground between two legs, then along the ground in a lazy curve to the box.
    const wa = (legA(1) + legA(2)) / 2; // midway between two legs
    const dir = (u) => { const a = wa + 0.3 * Math.sin(u * 1.3) + 0.1 * Math.sin(u * 4.1); return new THREE.Vector3(Math.cos(a), 0, Math.sin(a)); };
    const out0 = new THREE.Vector3(Math.cos(wa), 0, Math.sin(wa));
    const path = [];
    let p = out0.clone().multiplyScalar(0.5);
    for (let u = 0; u < 5; u += 0.08) { path.push(p.clone()); p = p.clone().addScaledVector(dir(u), 0.08); }
    for (const [k, col] of [[-1, 0xc0262b], [1, 0x1c1d20]]) {
      const side = new THREE.Vector3(-out0.z, 0, out0.x).multiplyScalar(0.004 * k);
      const clip = out0.clone().multiplyScalar(R + 0.012).add(side).setY(PH + 0.012);
      const pts = [clip, out0.clone().multiplyScalar(R + 0.03).add(side).setY(PH + 0.002)];
      for (let i = 1; i <= 4; i++) pts.push(out0.clone().multiplyScalar(R + 0.03 + (PR - R - 0.03) * (i / 4)).add(side).setY(PH + 0.0012)); // on the plate
      pts.push(out0.clone().multiplyScalar(PR + 0.006).add(side).setY(PH - 0.001));                                                         // over the rim
      for (let i = 1; i <= 10; i++) {                                                                                                      // hanging down
        const u = i / 10, q = out0.clone().multiplyScalar(PR + 0.006 + (0.5 - PR - 0.006) * u).add(side);
        q.y = Math.max(this.env.H(q.x, q.z) + 0.0012, (PH - 0.001) * (1 - u) * (1 - u) - 0.02 * Math.sin(Math.PI * u));
        pts.push(q);
      }
      for (let i = 1; i < path.length; i++) {
        const q = path[i].clone(), d = dir(i * 0.08), sd = new THREE.Vector3(-d.z, 0, d.x);
        q.addScaledVector(sd, 0.0016 * k * Math.cos(i * 1.9));
        q.y = this.env.H(q.x, q.z) + 0.0011;
        pts.push(q);
      }
      pad.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, false, "centripetal"), pts.length * 4, 0.9 * mm, 6), new THREE.MeshStandardMaterial({ color: col, roughness: 0.45 })));
      const cm = new THREE.MeshStandardMaterial({ color: k < 0 ? 0xc8322a : 0x2a2c30, roughness: 0.35, metalness: 0.5 });
      const cq = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), out0);
      for (const j of [-1, 1]) mesh(new THREE.BoxGeometry(0.004, 0.0015, 0.016), cm, clip.clone().add(new THREE.Vector3(0, j * 0.0012, 0)), cq);
    }
    const box = path[path.length - 1].clone();
    box.y = this.env.H(box.x, box.z);
    const bq = new THREE.Quaternion().setFromAxisAngle(up, 0.6);
    mesh(new THREE.BoxGeometry(0.16, 0.07, 0.11), new THREE.MeshStandardMaterial({ color: 0xd8d2c4, roughness: 0.55 }), box.clone().setY(box.y + 0.035), bq);
    mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.01, 16), new THREE.MeshStandardMaterial({ color: 0xc81e24, roughness: 0.4 }), box.clone().setY(box.y + 0.074));
    pad.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
    pad.scale.setScalar(K);
    this.world.add(pad);
    if (K > 1) {
      // 1515 rail, 2.4 m: an aluminium extrusion with a T-slot in each face, standing in a base clamp on
      // the plate along the rocket's axis, on the side of its rail buttons; a stop collar near the top.
      const q = this.toThreeQuat(FV.viewQuat(this.F, -0.05));
      const side = this.lugDir.clone().applyQuaternion(q), rq = q.clone();
      const rail = new THREE.Group();
      const alu = new THREE.MeshStandardMaterial({ color: 0xc7ccd2, metalness: 0.85, roughness: 0.32 });
      const slot = new THREE.MeshStandardMaterial({ color: 0x3a3d42, metalness: 0.6, roughness: 0.5 });
      const RL = Math.max(2.4, 1.25 * (this.Lall || 0)), W = 0.0381;
      const body = new THREE.Mesh(new THREE.BoxGeometry(W, RL, W), alu); body.position.y = RL / 2; rail.add(body);
      for (const [x, z, w, d] of [[W / 2, 0, 0.002, 0.0082], [-W / 2, 0, 0.002, 0.0082], [0, W / 2, 0.0082, 0.002], [0, -W / 2, 0.0082, 0.002]]) {
        const s = new THREE.Mesh(new THREE.BoxGeometry(w, RL, d), slot); s.position.set(x, RL / 2, z); rail.add(s);
      }
      const clamp = new THREE.Mesh(new THREE.BoxGeometry(W * 2.2, 0.08, W * 2.2), black); clamp.position.y = 0.04; rail.add(clamp);
      const cap = new THREE.Mesh(new THREE.BoxGeometry(W * 1.1, 0.01, W * 1.1), black); cap.position.y = RL + 0.005; rail.add(cap);
      const stop = new THREE.Mesh(new THREE.BoxGeometry(W * 1.4, 0.03, W * 1.4), black); stop.position.y = RL - 0.25; rail.add(stop);
      rail.quaternion.copy(rq);
      rail.position.copy(side).multiplyScalar(Rreal + 0.0075 + W / 2).setY(this.PAD - 0.01);
      rail.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
      this.world.add(rail);
    }
  }

  // Flame: two shader cones (hot core, outer plume) with flicker and shock diamonds, plus a glow sprite.
  buildFlame(g, R) {
    const mm = 0.001;
    const fl = new THREE.Group();
    const mat = (hot) => new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      uniforms: { uT: { value: 0 }, uThrust: { value: 1 }, uNoise: { value: this.env.noiseTex }, uHot: { value: hot } },
      vertexShader: LOGD_V + `varying vec2 vUv; varying vec3 vN, vV;
        void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalMatrix * normal; vV = -mv.xyz; gl_Position = projectionMatrix * mv;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: LOGD_F + `uniform float uT, uThrust, uHot; uniform sampler2D uNoise; varying vec2 vUv; varying vec3 vN, vV;
        void main(){
          #include <logdepthbuf_fragment>
          float s = 1.0 - vUv.y;
          float fres = abs(dot(normalize(vN), normalize(vV)));
          float n = texture2D(uNoise, vec2(vUv.x * 2.0, s * 1.2 - uT * 7.0)).r;
          float n2 = texture2D(uNoise, vec2(vUv.x * 5.0 + 0.3, s * 3.0 - uT * 13.0)).r;
          float len = 0.3 + 0.7 * uThrust;
          float body = smoothstep(len, len * 0.25, s + (n - 0.5) * 0.45 + (n2 - 0.5) * 0.15);
          float diamonds = 1.0 + 0.9 * pow(abs(sin(s * 42.0)), 8.0) * smoothstep(0.5, 0.0, s) * uHot;
          vec3 hotc = vec3(1.0, 0.97, 0.86), mid = vec3(1.0, 0.6, 0.2), cool = vec3(0.8, 0.22, 0.06);
          vec3 col = mix(hotc, mid, smoothstep(0.0, 0.3 + 0.3 * uHot, s));
          col = mix(col, cool, smoothstep(0.35, 0.95, s));
          float a = body * pow(fres, 1.5 + uHot) * diamonds * (0.75 + 0.5 * n2) * (0.55 + 0.6 * uHot);
          gl_FragColor = vec4(col * a * 3.2, a);
        }`,
    });
    const plume = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.4, R * 1.6, R * 16, 32, 24, true), mat(0));
    plume.position.y = -6.2 * mm - R * 8;
    const core = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.28, R * 0.55, R * 6, 32, 16, true), mat(1));
    core.position.y = -6.2 * mm - R * 3;
    plume.userData.noShadow = core.userData.noShadow = true;
    plume.renderOrder = core.renderOrder = 5;
    fl.add(plume, core);
    // Glow at the nozzle exit (also the ignition flash).
    const c = document.createElement("canvas"); c.width = c.height = 128;
    const x = c.getContext("2d"), gr = x.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, "rgba(255,240,200,1)"); gr.addColorStop(0.2, "rgba(255,170,80,0.55)"); gr.addColorStop(1, "rgba(255,120,40,0)");
    x.fillStyle = gr; x.fillRect(0, 0, 128, 128);
    this.glowSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.7, color: new THREE.Color(1.6, 1.6, 1.6) }));
    this.glowSprite.position.y = -8 * mm;
    fl.add(this.glowSprite);
    g.add(fl);
    (this.flames = this.flames || []).push({ obj: fl, mats: [plume.material, core.material], sprite: this.glowSprite, r: R });
  }
  // A flame under a stage whose tail is at y in its group's frame.
  addFlame(g, R, y) { this.buildFlame(g, R); this.flames[this.flames.length - 1].obj.position.y = y; }

  // Parachute: 12 in ripstop canopy, 8 red/white gores with stitched seams, a reinforced hem and a
  // spill hole. Each gore billows out between the seams and the hem is pulled in at the line
  // attachments (scalloped); the fabric ripples a little in flight (updateCanopy). Shroud lines and the
  // shock cord are thin tubes, so they hold up in close and 4K shots.
  buildChute() {
    const ck = this.chuteK || 1, Rc = 0.15 * ck, Hc = 0.09 * ck, prof = [];
    for (let i = 0; i <= 20; i++) { const a = 0.08 + (i / 20) * (Math.PI / 2 - 0.08); prof.push(new THREE.Vector2(Rc * Math.sin(a), Hc * Math.cos(a))); }
    const c = document.createElement("canvas"); c.width = 1024; c.height = 128;
    const x = c.getContext("2d");
    for (let i = 0; i < 8; i++) {
      x.fillStyle = i % 2 ? "#f2efe8" : "#d8282e"; x.fillRect(i * 128, 0, 128, 128);
      // Ripstop grid, faint.
      x.strokeStyle = i % 2 ? "rgba(0,0,0,0.05)" : "rgba(0,0,0,0.08)"; x.lineWidth = 1;
      for (let k = 4; k < 128; k += 8) { x.beginPath(); x.moveTo(i * 128 + k, 0); x.lineTo(i * 128 + k, 128); x.stroke(); x.beginPath(); x.moveTo(i * 128, k); x.lineTo(i * 128 + 128, k); x.stroke(); }
    }
    // Seams (double-stitched) and the hem band (top of the canvas = the rim).
    for (let i = 0; i <= 8; i++) { x.fillStyle = "rgba(40,20,20,0.45)"; x.fillRect(i * 128 - 2, 0, 4, 128); x.fillStyle = "rgba(255,255,255,0.25)"; x.fillRect(i * 128 - 5, 0, 1, 128); x.fillRect(i * 128 + 4, 0, 1, 128); }
    x.fillStyle = "rgba(30,20,20,0.35)"; x.fillRect(0, 0, 1024, 6);
    x.fillStyle = "rgba(255,255,255,0.3)"; x.fillRect(0, 8, 1024, 1);
    x.fillStyle = "rgba(30,20,20,0.3)"; x.fillRect(0, 122, 1024, 6); // spill-hole band
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    const geo = new THREE.LatheGeometry(prof, 96);
    this.canopyBase = geo.attributes.position.array.slice();
    this.canopyN = prof.length;
    this.canopy = new THREE.Mesh(geo, new THREE.MeshPhysicalMaterial({ map: tex, side: THREE.DoubleSide, roughness: 0.6, sheen: 0.6, sheenRoughness: 0.4, sheenColor: new THREE.Color(1, 1, 1) }));
    this.canopy.castShadow = true;
    this.world.add(this.canopy);
    // The same canopy collapsed on the ground: folded flat, bunched sideways, wrinkled.
    const fg = new THREE.LatheGeometry(prof, 48), fp = fg.attributes.position;
    for (let i = 0; i < fp.count; i++) {
      const x = fp.getX(i), z = fp.getZ(i), r = Math.hypot(x, z) / Rc, a = Math.atan2(z, x);
      const fold = 0.5 + 0.5 * Math.sin(a * 5 + r * 7);
      fp.setXYZ(i, x * 0.8 * (1.05 + 0.2 * Math.sin(a * 3)), 0.006 + 0.03 * fold * r + 0.008 * Math.sin(a * 11 + r * 13), z * 0.45);
    }
    fg.computeVertexNormals();
    this.canopyFlat = new THREE.Mesh(fg, this.canopy.material);
    this.canopyFlat.castShadow = this.canopyFlat.receiveShadow = true;
    this.canopyFlat.visible = false;
    this.world.add(this.canopyFlat);
    this.Rc = Rc;
    // Drogue (dual deployment): the same canopy at a third of the size in orange, on its own lines.
    this.drogue = new THREE.Group();
    const dm = this.canopy.material.clone();
    dm.color.set(0xffa860);
    this.drogueCanopy = new THREE.Mesh(new THREE.LatheGeometry(prof, 48), dm);
    this.drogueCanopy.castShadow = true;
    this.drogueLines = new THREE.Group();
    this.drogue.add(this.drogueCanopy, this.drogueLines);
    this.drogue.visible = false;
    this.world.add(this.drogue);
    // Lines and cord as unit cylinders placed between two points each frame (see strand).
    const unit = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true).translate(0, 0.5, 0);
    const lineMat = new THREE.MeshStandardMaterial({ color: 0xece6d8, roughness: 0.7 });
    const cordMat = new THREE.MeshStandardMaterial({ color: 0xe8b830, roughness: 0.6 });
    this.shrouds = new THREE.Group();
    for (let i = 0; i < 8; i++) this.shrouds.add(new THREE.Mesh(unit, lineMat));
    this.cord = new THREE.Group();
    for (let i = 0; i < 16; i++) this.cord.add(new THREE.Mesh(unit, cordMat));
    // Swivel / quick link where the lines meet.
    this.swivel = new THREE.Mesh(new THREE.TorusGeometry(0.004, 0.0012, 8, 16), new THREE.MeshStandardMaterial({ color: 0xb0b6be, metalness: 0.8, roughness: 0.3 }));
    for (let i = 0; i < 7; i++) this.drogueLines.add(new THREE.Mesh(unit, i < 6 ? lineMat : cordMat));
    for (const g of [this.shrouds, this.cord, this.drogueLines]) g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    this.world.add(this.shrouds, this.cord, this.swivel);
  }

  // Place a unit cylinder between a and b with radius r.
  strand(m, a, b, r) {
    const d = b.clone().sub(a), L = d.length();
    m.visible = L > 1e-5;
    if (!m.visible) return;
    m.position.copy(a);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.divideScalar(L));
    m.scale.set(r, L, r);
  }

  // Canopy shape this frame: gores billow between the seams, the hem pulls in at the 8 line
  // attachments, and the fabric ripples (more while inflating). Deterministic in t.
  updateCanopy(t, infl) {
    const p = this.canopy.geometry.attributes.position, B = this.canopyBase, N = this.canopyN;
    for (let i = 0; i < p.count; i++) {
      const x = B[3 * i], y = B[3 * i + 1], z = B[3 * i + 2], a = Math.atan2(z, x), j = i % N, v = j / (N - 1);
      const gore = Math.abs(Math.sin(4 * a));                       // 0 at a seam, 1 mid-gore
      const bulge = 1 + 0.07 * gore * Math.sin(Math.PI * Math.min(1, v * 1.15)) - 0.1 * (1 - gore) * v * v;
      const rip = 1 + (0.012 + 0.04 * (1 - infl)) * Math.sin(a * 3 + t * 9.0 + v * 6.0) * v;
      const sc = bulge * rip;
      p.setXYZ(i, x * sc, y + 0.006 * gore * Math.sin(t * 7 + a * 5) * v, z * sc);
    }
    p.needsUpdate = true;
    this.canopy.geometry.computeVertexNormals();
  }

  // Body z (nose) in three.js world coordinates.
  bodyAxis(q) {
    if (!q) return new THREE.Vector3(0, 1, 0);
    return new THREE.Vector3(0, 1, 0).applyQuaternion(this.toThreeQuat(q));
  }
  // ENU (z up) body->world quaternion to three.js (y up); body z maps to the model's +y.
  toThreeQuat(q) { return new THREE.Quaternion(q[1], q[3], -q[2], q[0]); }

  // Rocket pose (CG position, orientation) at a sample, at true scale.
  pose(s, k = 1) {
    const q = this.toThreeQuat(s.vq);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    const side = Math.sqrt(Math.max(0, 1 - up.y * up.y));
    // After separation the data follows the upper (avionics) section alone: lift it by its own length.
    const sb = this.sepBlend(s.t);
    const below = this.belowAt(s.t);
    const lift = (1 - sb) * ((up.y >= 0 ? (this.tailToCg + below) * up.y : this.noseToCg * -up.y) + this.R * side) + sb * (this.upHalf * Math.abs(up.y) + this.R * side);
    const sd = s.side || [0, 0], land = this.F.ev.landing ?? Infinity;
    // Height is measured from the pad, but the ground where it lands can be higher or lower: that
    // difference comes in over the lower part of the descent.
    const u = s.t <= this.F.ev.apogee ? 0 : s.t >= land ? 1 : 1 - Math.min(1, s.aglView / Math.max(60, 5 * Math.abs(this.landY))), gy = this.landY * u * u * (3 - 2 * u);
    // On the pad the rocket stands on the blast plate, PAD up; drawn that much higher until it is
    // 2 m up (decoration: the measured altitude is unchanged).
    // (+6.5 mm: the motor's nozzle sticks out below the tail and rests on the plate.)
    const pad = s.t < this.F.ev.apogee ? (this.PAD + 0.0065) * Math.max(0, 1 - Math.max(0, s.aglView) / 2) : 0;
    return { q, axis: up, pos: new THREE.Vector3(sd[0], s.aglView + gy + pad + lift * k, -sd[1]) };
  }

  // Length of the boosters attached, each easing to 0 over the second after it is dropped (the rocket is placed
  // by its tail, and the tail is suddenly higher up).
  belowAt(t) { return this.boosters.reduce((s, b, j) => { const u = this.drops[j] == null ? 0 : Math.min(1, Math.max(0, t - this.drops[j])); return s + b.len * (1 - u * u * (3 - 2 * u)); }, 0); }
  // How many boosters have been dropped by time t: also which of the flames and nozzles (lowest first) is at the tail.
  dropped(t) { return this.drops.reduce((n, x) => n + (t >= x ? 1 : 0), 0); }
  // From the rocket's middle to the nozzle that is burning at time t.
  tailAt(t) { const n = this.dropped(t); return this.tailToCg + this.boosters.reduce((s, b, j) => s + (j >= n ? b.len : 0), 0); }
  // In a burn at time t?
  burningAt(t) { return this.burns.some(([a, b]) => t >= a && t <= b + 0.05); }
  // 0 before separation, easing to 1 over the second after it: the tracked point moves from the whole
  // rocket's middle to the upper section's.
  sepBlend(t) { const u = Math.min(1, Math.max(0, (t - this.tEj) / 1.0)); return u * u * (3 - 2 * u); }

  buildTrail() {
    const b = this.F.baro, n = b.t.length;
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
    const c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const sd = FV.trackAt(this.F, b.t[i]);
      pos[3 * i] = sd[0]; pos[3 * i + 1] = FV.viewAlt(this.F, b.t[i]); pos[3 * i + 2] = -sd[1];
      const st = this.F.status ? FV.step(this.F.status.t, this.F.status.state, b.t[i]) : 3;
      c.set(FV.STATES[st]?.color || "#8a93a6");
      col.set([c.r, c.g, c.b], 3 * i);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    this.trail = new THREE.Line(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9 }));
    this.world.add(this.trail);
  }

  // Smoke and dust: deterministic particles (fixed seed, birth times), so scrubbing and export match.
  // Exhaust smoke through the burn, a thin delay-charge trail to ejection, an ejection puff, and a
  // ground cloud and dust at ignition. They drift with a light wind, grow, and fade; the exhaust
  // trail hangs in the sky for a minute or more, spreading and drifting downwind.
  buildSmoke() {
    const F = this.F, mm = 0.001;
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const sph = (r) => { const u = rnd() * 2 - 1, a = rnd() * 6.283, s = Math.sqrt(1 - u * u); return new THREE.Vector3(s * Math.cos(a) * r, u * r, s * Math.sin(a) * r); };
    const pos = [], vel = [], prm = [], prm2 = [], tint = [];
    const emit = (p, v, birth, life, size0, grow, a0, tau, col) => {
      pos.push(p.x, p.y, p.z); vel.push(v.x, v.y, v.z);
      prm.push(birth, life, size0, grow); prm2.push(a0, tau); tint.push(col[0], col[1], col[2]);
    };
    const tail = (t) => { const s = FV.sample(F, t), P = this.pose(s); return { p: P.pos.clone().addScaledVector(P.axis, -this.tailAt(t) - 6 * mm), a: P.axis, s }; };
    const white = [0.93, 0.93, 0.92], grey = [0.6, 0.6, 0.6], dust = [0.78, 0.66, 0.5];
    // Exhaust during the burn.
    for (const [b0, b1] of this.burns) for (let t = b0; t < b1; t += 1 / 1100) {
      const T = tail(t);
      const v = T.a.clone().multiplyScalar(-(9 + rnd() * 6)).add(sph(1.5));
      emit(T.p.clone().add(sph(0.005)), v, t, 55 + rnd() * 30, 0.07, 0.26 + rnd() * 0.1, 0.62, 0.12, [0.88, 0.88, 0.87]);
    }
    // Ground cloud where the exhaust hits the plate, and dust.
    for (let i = 0; i < 360; i++) {
      const t = rnd() * 0.45, a = rnd() * 6.283, sp = 2 + rnd() * 4;
      const isDust = i % 3 === 0;
      emit(new THREE.Vector3(0, (isDust ? 0.03 : this.PAD) + rnd() * 0.04, 0), new THREE.Vector3(Math.cos(a) * sp, (isDust ? 0.3 : -0.4) + rnd() * 0.8, Math.sin(a) * sp), t, 6 + rnd() * 6,
        isDust ? 0.06 : 0.08, isDust ? 0.25 : 0.4, isDust ? 0.25 : 0.32, 0.45, isDust ? dust : white);
    }
    // Delay-charge smoke: thin and grey, from burnout to ejection.
    for (let t = this.tBurnLast; t < Math.min(this.tEj, this.tBurnLast + 14); t += 1 / 650) {
      const T = tail(t);
      emit(T.p, T.a.clone().multiplyScalar(-1.5).add(sph(0.3)), t, 35 + rnd() * 15, 0.05, 0.17, 0.3, 0.2, grey);
    }
    // Ejection puff from the top of the body tube.
    {
      const s = FV.sample(F, this.tEj), P = this.pose(s), top = P.pos.clone().addScaledVector(P.axis, this.sepY);
      const puff = (at, n) => {
        const s = FV.sample(F, at), P = this.pose(s), o = P.pos.clone().addScaledVector(P.axis, -this.upHalf);
        for (let i = 0; i < n; i++) emit(o.clone().add(sph(0.02)), sph(1).multiplyScalar(1 + rnd() * 3), at + rnd() * 0.06, 6 + rnd() * 5, 0.06, 0.4, 0.4, 0.3, [0.8, 0.79, 0.77]);
      };
      if (this.tMain != null) puff(this.tMain, 140);
      for (const at of this.drops) {
        const s = FV.sample(F, at), P = this.pose(s), o = P.pos.clone().addScaledVector(P.axis, -this.tailAt(at));
        for (let i = 0; i < 90; i++) emit(o.clone().add(sph(0.03)), sph(1).multiplyScalar(0.5 + rnd() * 2), at + rnd() * 0.05, 2 + rnd() * 2, 0.05, 0.25, 0.3, 0.25, [0.8, 0.79, 0.77]);
      }
      for (let i = 0; i < 220; i++) emit(top.clone().add(sph(0.02)), sph(1).multiplyScalar(1 + rnd() * 3).addScaledVector(P.axis, 2), this.tEj + rnd() * 0.06, 8 + rnd() * 6, 0.06, 0.5, 0.42, 0.3, [0.8, 0.79, 0.77]);
    }
    // Dust kicked up where the rocket lands.
    const land = F.ev.landing;
    if (land != null) {
      const L = this.landXZ;
      for (let i = 0; i < 140; i++) {
        const a = rnd() * 6.283, sp = 0.4 + rnd() * 1.6;
        emit(new THREE.Vector3(L[0] + (rnd() - 0.5) * 0.3, this.landY + 0.03 + rnd() * 0.05, L[1] + (rnd() - 0.5) * 0.3),
          new THREE.Vector3(Math.cos(a) * sp, 0.2 + rnd() * 0.6, Math.sin(a) * sp), land + rnd() * 0.08, 4 + rnd() * 3, 0.05, 0.2, 0.32, 0.35, dust);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("vel", new THREE.Float32BufferAttribute(vel, 3));
    g.setAttribute("prm", new THREE.Float32BufferAttribute(prm, 4));
    g.setAttribute("prm2", new THREE.Float32BufferAttribute(prm2, 2));
    g.setAttribute("tint", new THREE.Float32BufferAttribute(tint, 3));
    const P = { sunSky: this.sunSky || [1, 0.97, 0.92] };
    this.smokeMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: {
        uT: { value: 0 }, uScale: { value: 1 }, uPx: { value: 500 }, uWind: { value: this.env.wind.clone().multiplyScalar(this.env.windSpeed) },
        uSunV: { value: new THREE.Vector3() }, uSunCol: { value: new THREE.Vector3(...P.sunSky) }, uNoise: { value: this.env.noiseTex },
        uSunW: { value: this.env.sunDir }, uFlame: { value: new THREE.Vector3() }, uFlameI: { value: 0 }, uFlameR: { value: 1 },
      },
      vertexShader: LOGD_V + `attribute vec3 vel, tint; attribute vec4 prm; attribute vec2 prm2;
        uniform float uT, uScale, uPx, uFlameI, uFlameR; uniform vec3 uWind, uSunW, uFlame; varying float vA, vShade, vFl; varying vec3 vTint; varying vec2 vSeed;
        void main(){
          float age = uT - prm.x;
          if (age < 0.0 || age > prm.y) { gl_PointSize = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          float tau = prm2.y;
          // Drift: wind stronger higher up (shear), slow coherent meanders along the trail (they depend
          // on height, so neighbours move together), and per-puff diffusion growing like sqrt(age).
          float fid = float(gl_VertexID);
          vec3 rn = fract(sin(vec3(fid * 12.9898, fid * 78.233, fid * 37.719)) * 43758.5453) * 2.0 - 1.0;
          float shear = 0.45 + 0.55 * clamp(position.y / 60.0, 0.0, 1.6);
          vec3 meander = vec3(sin(position.y * 0.07 + age * 0.15), 0.25 * sin(position.y * 0.11 + 1.3), cos(position.y * 0.05 + age * 0.12)) * 0.22 * age;
          vec3 spread = rn * vec3(0.22, 0.12, 0.22) * sqrt(age);
          vec3 p = position + vel * tau * (1.0 - exp(-age / tau)) + uWind * age * shear + vec3(0.0, 0.12 * age, 0.0)
                 + meander + spread;
          // Lit by the motor flame: an orange glow falling off with distance from the nozzle.
          float fd = length(p - uFlame) / uFlameR;
          vFl = uFlameI / (1.0 + fd * fd * 6.0);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          float size = uScale * (prm.z + prm.w * sqrt(age) * (1.0 + 0.04 * age));
          // Far off, a puff is smaller than a pixel: draw it a pixel and a half wide and fainter by as much,
          // or the trail breaks up into dashes.
          float px = size * uPx / -mv.z, thin = min(1.0, px / 1.5);
          gl_PointSize = clamp(px, 1.5, 1400.0);
          float grow = (prm.z + prm.w * sqrt(age)) / prm.z;
          vA = prm2.x * clamp(age * 25.0, 0.0, 1.0) * pow(1.0 - age / prm.y, 1.4) * clamp(4.0 / grow, 0.22, 1.0) * thin;
          vTint = tint; vSeed = vec2(fract(float(gl_VertexID) * 0.1234), fract(float(gl_VertexID) * 0.5678));
          // Self-shadowing: a puff on the far side of the trail from the sun is in the trail's shade,
          // more so where the smoke is still thick (young), so the trail reads as a column.
          float side = dot(normalize(spread + rn * 0.02), uSunW);
          float thick = clamp(vA * 2.2, 0.0, 1.0);
          vShade = 1.0 - 0.5 * thick * smoothstep(0.3, -0.7, side);
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: LOGD_F + `uniform vec3 uSunV, uSunCol; uniform sampler2D uNoise; varying float vA, vShade, vFl; varying vec3 vTint; varying vec2 vSeed;
        void main(){
          #include <logdepthbuf_fragment>
          vec2 c = gl_PointCoord * 2.0 - 1.0; c.y = -c.y;
          float r2 = dot(c, c); if (r2 > 1.0) discard;
          float n = texture2D(uNoise, gl_PointCoord * 0.5 + vSeed).r;
          vec3 N = vec3(c, sqrt(1.0 - r2));
          // Thick smoke: darker on the side away from the sun (more contrast than thin wisps).
          float k = mix(0.6, 0.95, clamp(vA * 2.0, 0.0, 1.0));
          float lit = clamp(dot(N, uSunV) * k + 0.5 - 0.25 * k, 0.0, 1.0) * vShade;
          vec3 col = vTint * (vec3(0.45, 0.48, 0.55) * mix(0.75, 1.0, vShade) + uSunCol * lit * 0.75) + vec3(1.0, 0.5, 0.18) * vFl;
          // Soft, ragged puffs that merge into a continuous trail (no hard rims).
          float a = vA * pow(1.0 - r2, 1.6) * mix(0.45, 1.0, smoothstep(0.2, 0.8, n));
          gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
          #include <colorspace_fragment>
        }`,
    });
    this.smoke = new THREE.Points(g, this.smokeMat);
    this.smoke.frustumCulled = false;
    // Cinematic: the smoke casts shadows (sun and sky light). In the shadow pass each puff keeps a
    // random share of its pixels in proportion to its opacity, a new pattern every sample, so the
    // frame's average is a soft, partly see-through shadow of the trail on the ground and rocket.
    const su = this.smokeMat.uniforms;
    const du = Object.assign({}, su, { uPxO: { value: 60 }, uSeed: { value: 0 } });
    this.smokeDepth = du;
    const vs = this.smokeMat.vertexShader.replace("uniform float uT, uScale, uPx,", "uniform float uPxO; uniform float uT, uScale, uPx,")
      .replace("float px = size * uPx / -mv.z,", "float px = size * uPxO,");
    if (!vs.includes("size * uPxO")) console.warn("smoke shadows: the smoke shader changed");
    this.smoke.customDepthMaterial = new THREE.ShaderMaterial({
      uniforms: du, vertexShader: vs,
      fragmentShader: LOGD_F + `uniform sampler2D uNoise; uniform float uSeed; varying float vA; varying vec2 vSeed;
        void main(){
          #include <logdepthbuf_fragment>
          vec2 c = gl_PointCoord * 2.0 - 1.0; float r2 = dot(c, c); if (r2 > 1.0) discard;
          float n = texture2D(uNoise, gl_PointCoord * 0.5 + vSeed).r;
          float a = vA * pow(1.0 - r2, 1.6) * mix(0.45, 1.0, smoothstep(0.2, 0.8, n));
          float h = fract(sin(dot(gl_FragCoord.xy + uSeed * 17.31, vec2(12.9898, 78.233))) * 43758.5453);
          if (h > a * 1.8) discard;
          gl_FragColor = vec4(1.0);
        }`,
    });
    // The flame's point light: no smoke shadows (the puffs would draw as specks there).
    this.smoke.customDistanceMaterial = new THREE.ShaderMaterial({ vertexShader: "void main(){ gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }", fragmentShader: "void main(){ gl_FragColor = vec4(1.0); discard; }" });
    this.smoke.renderOrder = 4;
    this.world.add(this.smoke);
  }

  // Sparks spat from the black-powder motor while it burns.
  buildSparks() {
    const F = this.F, mm = 0.001;
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const pos = [], vel = [], prm = [];
    for (const [b0, b1] of this.burns) for (let t = b0; t < b1; t += 1 / 500) {
      const s = FV.sample(F, t), P = this.pose(s), p = P.pos.clone().addScaledVector(P.axis, -this.tailAt(t) - 8 * mm);
      const v = P.axis.clone().multiplyScalar(-(12 + rnd() * 14)).add(new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(6));
      pos.push(p.x, p.y, p.z); vel.push(v.x, v.y, v.z); prm.push(t, 0.08 + rnd() * 0.3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("vel", new THREE.Float32BufferAttribute(vel, 3));
    g.setAttribute("prm", new THREE.Float32BufferAttribute(prm, 2));
    this.sparkMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uT: { value: 0 }, uPx: { value: 500 }, uScale: { value: 1 } },
      vertexShader: LOGD_V + `attribute vec3 vel; attribute vec2 prm; uniform float uT, uPx, uScale; varying float vA;
        void main(){ float age = uT - prm.x;
          if (age < 0.0 || age > prm.y) { gl_PointSize = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          vec3 p = position + vel * age + vec3(0.0, -4.9, 0.0) * age * age;
          vec4 mv = modelViewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv;
          gl_PointSize = max(1.5, uScale * 0.006 * uPx / -mv.z);
          vA = 1.0 - age / prm.y;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: LOGD_F + `varying float vA; void main(){
          #include <logdepthbuf_fragment>
          vec2 c = gl_PointCoord - 0.5; float d = dot(c, c); if (d > 0.25) discard;
          gl_FragColor = vec4(vec3(1.0, 0.72, 0.32) * vA * (1.0 - d * 4.0) * 1.5, 1.0); }`,
    });
    this.sparks = new THREE.Points(g, this.sparkMat);
    this.sparks.frustumCulled = false;
    this.world.add(this.sparks);
  }

  // Ground camera: a tripod 40 m from the pad, at eye height, with the sun behind it. An operator pans
  // to follow the rocket and zooms: wide for the boost (the rocket is too fast to frame tight), then
  // in on the coast, apogee and descent. Pan and zoom lag like a person's, and the camera has a little
  // hand-held wobble. Precomputed on a fixed time grid, so every frame and export is the same.
  // The rocket itself is still drawn at exactly the measured altitude on the vertical axis.
  buildGroundCam() {
    const F = this.F, env = this.env, dt = 1 / 120;
    const sd = env.sunDir, az = Math.atan2(sd.z, sd.x) + 0.35, D = 40;
    const C = new THREE.Vector3(Math.cos(az) * D, 0, Math.sin(az) * D);
    C.y = env.H(C.x, C.z) + 1.6;
    const t0 = F.tMin, n = Math.ceil((F.tMax - t0) / dt) + 1;
    const aim = [new Float32Array(n), new Float32Array(n), new Float32Array(n)], fov = new Float32Array(n);
    const land = F.ev.landing ?? Infinity, coast = this.tBurn + 0.3;
    const L = this.landXZ;
    const high = this.spec ? (this.L + this.BL) / 2 : 0.4, P = [0, high, 0], V = [0, 0, 0]; // starts on the rocket
    let f = Math.log(Math.max(14, (2 * Math.atan(1.35 * high / D) * 180) / Math.PI)), fv = 0;
    for (let i = 0; i < n; i++) {
      const t = t0 + i * dt, wa = t < coast ? 9 : 5;
      // The operator anticipates: aim where the rocket will be one follower lag ahead (a critically
      // damped follower trails a steady motion by 2/w), so only changes in speed show as lag.
      const tl = Math.min(F.tMax, t + 1.7 / wa);
      const alt = FV.viewAlt(F, tl), sd = FV.trackAt(F, tl);
      // Where the operator wants the rocket, and how much height the frame should show.
      // (A tall rocket: its middle, and a frame it fits in.)
      const tall = this.spec ? this.L + this.belowAt(tl) : 0;
      const want = [sd[0], alt + Math.max(0.3, tl < this.tEj ? tall / 2 : 0), -sd[1]];
      const dist = Math.hypot(want[0] - C.x, want[1] - C.y, want[2] - C.z);
      let frameH;
      const least = Math.max(4.5, 1.35 * (tall + this.PAD));
      if (t < 0) frameH = least;
      else if (t < coast) frameH = least + 0.45 * alt;
      else if (t < land + 1) frameH = Math.max(4, dist * (0.05 + 0.3 * Math.min(1, Math.max(0, dist - 1500) / 5000))); // far too high to see the rocket: show the sky and its trail
      else { want[0] = L[0]; want[1] = this.landY + 0.3; want[2] = L[1]; frameH = 5; }
      if (t > this.tOpen && t < land + 1) want[1] += 0.35; // rocket and chute together
      const d = Math.hypot(want[0] - C.x, want[1] - C.y, want[2] - C.z);
      const wantF = Math.log(Math.min(40, Math.max(0.9, (2 * Math.atan(frameH / 2 / d) * 180) / Math.PI)));
      // Critically damped followers: pan/tilt quick, zoom slower.
      const wf = 3.2;
      for (let j = 0; j < 3; j++) {
        V[j] += (wa * wa * (want[j] - P[j]) - 2 * wa * V[j]) * dt; P[j] += V[j] * dt;
        aim[j][i] = P[j];
      }
      fv += (wf * wf * (wantF - f) - 2 * wf * fv) * dt; f += fv * dt;
      fov[i] = Math.exp(f);
    }
    this.gcam = { C, t0, dt, aim, fov };
  }

  // Sound path from the rocket to the listener (see FV.Sound.drive): the tripod in the ground view;
  // none in the chase view, which flies with the rocket.
  soundPath(mode = this.mode) {
    if (mode !== "ground" || !this.gcam) return null;
    const C = this.gcam.C, F = this.F;
    return (t) => {
      const sd = FV.trackAt(F, t), y = FV.viewAlt(F, t);
      const d = Math.hypot(sd[0] - C.x, y - C.y, -sd[1] - C.z);
      return { delay: d / 343, dist: d };
    };
  }

  groundCamAt(t) {
    const g = this.gcam, x = Math.max(0, Math.min(g.fov.length - 1.001, (t - g.t0) / g.dt)), i = Math.floor(x), u = x - i;
    const at = (a) => a[i] + (a[i + 1] - a[i]) * u;
    const aim = new THREE.Vector3(at(g.aim[0]), at(g.aim[1]), at(g.aim[2])), fov = at(g.fov);
    // Hand-held wobble, a fraction of the field of view (deterministic in t).
    const w = (a, b, c) => Math.sin(t * a + b) * 0.6 + Math.sin(t * c + 2 * b) * 0.4;
    const k = (fov * Math.PI) / 180 * 0.012;
    return { pos: g.C, aim, fov, dx: w(1.3, 0.4, 3.7) * k, dy: w(1.1, 1.9, 2.9) * k };
  }
  // ------------------------------------------------------------ views
  // Two cameras: "chase" (orbitable, follows the rocket, moved by measured acceleration) and
  // "ground" (the tripod operator). Anything else falls back to chase.
  setMode(mode) {
    if (mode !== "ground" && mode !== "onboard") mode = "chase";
    this.mode = mode;
    // Up close on the pod, the near plane must be closer; the chase camera keeps its own up.
    this.camera.near = mode === "onboard" ? 0.003 : 0.01;
    this.camera.up.set(0, 1, 0);
    this.camera.updateProjectionMatrix();
    for (const m of [this.aoPass.gtaoMaterial, this.aoPass.pdMaterial]) m.uniforms.fvNear.value = this.camera.near;
    // Paint relief breaks up into wobbly lines at the grazing angle the onboard camera sees the body at.
    for (const m of this.bumpMats || []) m.bumpScale = mode === "onboard" ? 0 : 0.5;
    this.k = 1;
    this.decor.scale.set(1, 1, 1);
    for (const s of this.labels) {
      const sc = 0.36;
      s.scale.set(sc, sc / 4, 1);
      s.position.set(s.userData.right ? 0.62 : -0.52 - sc * 1.02, s.userData.h, 0);
    }
    const ground = mode === "ground";
    this.decor.visible = !ground;
    for (const s of this.labels) s.visible = !ground;
    this.controls.enabled = mode === "chase";
    this.trail.visible = false;
    this.smokeMat.uniforms.uScale.value = 1;
    this.sparkMat.uniforms.uScale.value = 1;
    this.resetCamera();
  }

  resetCamera() {
    if (this.mode !== "chase") return;
    const p = this.rocket.position.clone();
    // Aim a little below the rocket so it rests above the readout panel at the bottom of the view.
    this.controls.target.copy(p).y -= this.REST;
    // Further back for a longer rocket (the 2 ft one at 1).
    const back = Math.min(30, Math.max(0.8, (this.Lall || 0.61) / 0.61 * (this.BL ? 0.75 : 1)));
    if (this.BL) p.addScaledVector(new THREE.Vector3(0, 1, 0).applyQuaternion(this.rocket.quaternion), -this.stackView(this.lastT ?? -1).down);
    this.camera.position.copy(p).add(new THREE.Vector3(1.2 * back, 0.28 - this.REST, 1.45 * back));
    this.anchor = p.clone();
    this.zoom = 1;
    this.zoomLimits();
    this.controls.update();
  }

  // Chase zoom: from just clear of the rocket to 400 m away, where the site is still in view and the haze
  // hasn't swallowed it. (Both move with the step back under the chute, this.zoom.)
  zoomLimits() {
    this.controls.minDistance = (0.16 + 0.5 * (this.L || 0.61)) * this.zoom;
    this.controls.maxDistance = 400 * this.zoom;
  }

  // ------------------------------------------------------------ per frame
  update(s, t, noRender) {
    const F = this.F, k = this.k, mm = 0.001;
    const P = this.pose(s, k);
    this.rocket.quaternion.copy(P.q);
    this.rocket.scale.setScalar(k);
    // After separation P.pos is the upper section's middle.
    this.rocket.position.copy(P.pos).addScaledVector(P.axis, -this.upC * k * this.sepBlend(t));
    // Roll tabs at the commanded angle.
    for (const p of this.tabs) p.rotation.x = -(s.tab || 0) * Math.PI / 180;

    // Flame while burning (axial accel above ~1.5 g between launch and burnout + a little).
    this.lastT = t;
    const burning = this.burningAt(t) && (F.derived_acc || s.axialG > 1.5);
    // The stage that is burning: the lowest one left.
    const stage = Math.min(this.flames.length - 1, this.dropped(t)), fl = this.flames[stage];
    const thrust = F.derived_acc ? 0.8 : Math.min(1, Math.max(0.15, s.axialG / 10));
    for (const x of this.flames) x.obj.visible = burning && x === fl;
    for (const m of fl.mats) { m.uniforms.uT.value = t; m.uniforms.uThrust.value = thrust; }
    const flash = t >= 0 && t < 0.12 ? 1 - t / 0.12 : 0;
    fl.sprite.scale.setScalar(fl.r * (2.2 + 2.5 * thrust + 6 * flash));
    this.glow.intensity = burning ? (0.3 * Math.min(1.6, s.axialG / 6) + 0.6 * flash) * k * k : 0;
    this.glow.distance = 25 * k;
    this.glow.position.copy(P.pos).addScaledVector(P.axis, -(this.tailAt(t) + 0.35) * k);
    // Nozzle ember after burnout.
    this.nozzleMats.forEach((m, i) => {
      const b = this.burns.filter((x) => t >= x[0] && this.dropped(x[0]) === i).pop(); // the last one it fired
      m.emissiveIntensity = !b ? 0 : t > b[1] ? 2.5 * Math.exp(-(t - b[1]) / 0.7) : burning && i === stage ? 2.5 : 0;
    });

    // Nose cone, shock cord and chute.
    this.updateRecovery(t, P, k);
    this.updateBoosters(t);

    if (this.mode === "onboard") {
      // Onboard: the pod's lens on the avionics bay, looking aft down the body to the fins (and their
      // tabs), top of the frame away from it.
      const cam = this.camera, lw = this.rocket, mt = this.camMount;
      lw.updateMatrixWorld();
      const pos = mt.p.clone().applyMatrix4(lw.matrixWorld);
      const q = lw.getWorldQuaternion(new THREE.Quaternion());
      const out = mt.out.clone().applyQuaternion(q), down = new THREE.Vector3(0, -1, 0).applyQuaternion(q);
      // Aimed at the fins' trailing edges beside the camera's line, a little out from the body, with a
      // moderate lens, so the fins and their tabs fill the lower frame.
      // Aimed down at the fin can (just inside the body's edge on the camera's side), so the body runs
      // up the lower middle of the frame and the fins and tabs sit in the middle, clear of the readouts.
      const aim = new THREE.Vector3(0, -this.tailToCg + 0.04, 0).addScaledVector(mt.out, this.R * 0.6 + (this.finSpan || 0.04) * 0.375).applyMatrix4(lw.matrixWorld);
      const look = aim.sub(pos).normalize();
      cam.position.copy(pos);
      cam.up.copy(out);
      cam.lookAt(pos.clone().add(look));
      this.controls.target.copy(pos).add(look);
      if (cam.fov !== 23) { cam.fov = 23; cam.updateProjectionMatrix(); }
      this.renderer.toneMappingExposure = 1;
    } else if (this.mode === "ground") {
      const g = this.groundCamAt(t), cam = this.camera;
      cam.position.copy(g.pos);
      this.controls.target.copy(g.aim);
      cam.lookAt(this.controls.target);
      cam.rotateY(g.dx); cam.rotateX(g.dy);
      if (cam.fov !== g.fov) { cam.fov = g.fov; cam.updateProjectionMatrix(); }
      this.renderer.toneMappingExposure = this.groundExposure(t);
    } else {
      this.renderer.toneMappingExposure = 1;
      if (this.camera.fov !== 38) { this.camera.fov = 38; this.camera.updateProjectionMatrix(); }
    }

    const px = this.canvas.height / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
    this.smokeMat.uniforms.uT.value = t;
    this.smokeMat.uniforms.uPx.value = px;
    const su = this.smokeMat.uniforms;
    su.uFlame.value.copy(this.glow.position);
    su.uFlameR.value = 0.9 * k;
    su.uFlameI.value = burning ? 1.4 * thrust + 2.5 * flash : 0;
    this.sparkMat.uniforms.uT.value = t;
    this.sparkMat.uniforms.uPx.value = px;
    const n = FV.idx(F.baro.t, t) + 1;
    this.trail.geometry.setDrawRange(0, t < F.baro.t[0] ? 0 : n);

    if (this.mode === "chase") {
      // The camera tracks an anchor: the rocket minus the acceleration-driven chase offset
      // (ENU -> three.js), so the rocket moves within the frame.
      const anchor = this.rocket.position.clone();
      const sv = this.stackView(t);
      if (sv.down) anchor.addScaledVector(P.axis, -sv.down); // the middle of the whole stack
      if (s.chase) anchor.sub(new THREE.Vector3(s.chase[0], s.chase[2], -s.chase[1]));
      // Under the chute: frame rocket and canopy together (aim higher, step back), until it lands.
      const land = F.ev.landing ?? Infinity;
      const frame = Math.min(1, Math.max(0, (t - this.tOpen - 0.2) / 1.2)) * (1 - Math.min(1, Math.max(0, (t - land - 0.5) / 1.5)));
      const fr = frame * frame * (3 - 2 * frame);
      anchor.y += 0.3 * fr * k;
      // Several boosters: closer in as the rocket gets shorter.
      const near = this.boosters.length > 1 ? Math.max(0.3, sv.len / this.Lall) : 1;
      const zoom = (1 + 0.8 * fr) * (1 + sv.back) * near;
      if (!this.anchor) this.anchor = anchor.clone();
      this.camera.position.add(anchor.clone().sub(this.anchor));
      this.controls.target.copy(anchor).y -= this.REST;
      const off = this.camera.position.clone().sub(this.controls.target);
      off.multiplyScalar(zoom / (this.zoom || 1));
      this.camera.position.copy(this.controls.target).add(off);
      if (zoom !== this.zoom) { this.zoom = zoom; this.zoomLimits(); }
      this.anchor = anchor;
    }
    if (this.mode === "chase") {
      this.controls.update();
      // Keep the chase camera at least 30 cm above the ground under it.
      const cp = this.camera.position, floor = this.env.groundY(cp.x, cp.z) + 0.3;
      if (cp.y < floor) { cp.y = floor; this.camera.lookAt(this.controls.target); }
    }
    this.camera.updateMatrixWorld();
    this.updateShimmer(t, P, k, s);
    this.smokeMat.uniforms.uSunV.value.copy(this.env.sunDir).transformDirection(this.camera.matrixWorldInverse);
    const co = this.env.clouds.offset;
    FV.CLOUD_U.fvCloud.value.x = co.x - FV.CLOUD.wind[0] * t; FV.CLOUD_U.fvCloud.value.y = co.y - FV.CLOUD.wind[1] * t;
    this.reach();
    this.env.update(this.camera, t);
    if (!noRender) this.render(false, t);
  }

  // What changes as the camera climbs: the haze turns blue, and contact shading (for things a few metres away;
  // on ground far below it only leaves a weave) fades out.
  reach() {
    const h = this.camera.position.y, ao = 1 - Math.min(1, Math.max(0, (h - 40) / 160));
    this.aoPass.enabled = this.q.ao && ao > 0;
    this.aoPass.blendIntensity = 0.9 * ao;
    this.scene.fog.color.copy(this.env.hazeAt(h));
    this.env.fogDensity = this.scene.fog.density;
  }

  updateShafts() {
    const sh = this.shafts, cam = this.camera;
    sh.enabled = false;
    if (!this.cineOn) return;
    const p = cam.position.clone().addScaledVector(this.env.sunDir, 1000).project(cam);
    const v = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    if (v.dot(this.env.sunDir) < 0.05 || p.z > 1) return;
    const x = p.x * 0.5 + 0.5, y = p.y * 0.5 + 0.5;
    if (x < -0.6 || x > 1.6 || y < -0.6 || y > 1.6) return;
    sh.enabled = true;
    sh.uniforms.uSun.value.set(x, y);
    sh.uniforms.uAsp.value = cam.aspect;
    sh.uniforms.uStr.value = 0.12;
    sh.uniforms.uCol.value.set(...(this.sunSky || [1, 0.9, 0.75]));
  }

  // Tripod exposure: like a camera on auto, a little brighter while the frame is mostly ground and
  // darker while it is mostly sky, adapting over about half a second. From the camera path, so
  // every frame and export is the same.
  groundExposure(t) {
    let sum = 0;
    for (let i = 0; i < 8; i++) {
      const g = this.groundCamAt(t - i * 0.08), d = g.aim.clone().sub(g.pos);
      const el = Math.asin(d.y / d.length()), fovV = (g.fov * Math.PI) / 180;
      sum += Math.min(1, Math.max(0, 0.5 + el / fovV)); // share of the frame above the horizon
    }
    return 1 + 0.3 * (0.5 - sum / 8);
  }

  // Place the heat-shimmer band on screen: from the nozzle back along the exhaust, ~1.2 m.
  updateShimmer(t, P, k, s) {
    const sh = this.shimmer, u = sh.uniforms, lb = this.burns.filter((b) => t >= b[0]).pop() || this.burns[0], after = t - lb[1];
    const str = t < 0 ? 0 : after < 0 ? Math.min(1, Math.max(0.3, s.axialG / 8)) : Math.max(0, 1 - after / 0.4);
    sh.enabled = str > 0.001;
    if (!sh.enabled) return;
    const cam = this.camera, noz = P.pos.clone().addScaledVector(P.axis, -this.tailAt(t) * k);
    const end = noz.clone().addScaledVector(P.axis, -1.2 * k);
    const d = Math.max(0.05, noz.distanceTo(cam.position)), fovH = 2 * Math.tan((cam.fov * Math.PI) / 360) * d;
    const toUv = (v) => { const q = v.clone().project(cam); return new THREE.Vector2(q.x * 0.5 + 0.5, q.y * 0.5 + 0.5); };
    if (noz.clone().project(cam).z > 1) { sh.enabled = false; return; }
    u.uA.value.copy(toUv(noz));
    u.uB.value.copy(toUv(end));
    u.uW.value = (0.05 * k) / fovH;
    u.uStr.value = str * 0.35 * u.uW.value;
    u.uT.value = t;
    u.uAsp.value = cam.aspect;
  }

  // Separation and chute, timed from the measured ejection and landing. The upper (avionics) section
  // keeps following the data; the booster is decorative after separation: it is pushed off aft, then
  // hangs on the shock cord below the upper section, tail down, and lies beside it after landing.
  updateRecovery(t, P, k) {
    const sm = (a, b, x) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
    const up = new THREE.Vector3(0, 1, 0);
    const dt = t - this.tEj, land = this.F.ev.landing ?? Infinity;
    const lw = this.lower, rk = this.rocket;
    lw.scale.setScalar(k);
    if (dt < 0) {
      lw.position.copy(rk.position);
      lw.quaternion.copy(rk.quaternion);
      this.canopy.visible = this.canopyFlat.visible = this.shrouds.visible = this.cord.visible = this.swivel.visible = this.drogue.visible = false;
      return;
    }
    // When the chute opened measurably later than the charge (gap), it trails as a narrow streamer on
    // its lines until then, and inflates with the opening jolt.
    const gap = this.tOpen - this.tEj, late = gap > 0.2;
    const sep = sm(0, 0.3, dt), hang = sm(0.25, late ? gap + 0.6 : 1.0, dt);
    const dual = this.tMain != null, dtm = dual ? t - this.tMain : 0;
    const infl0 = late ? 0.12 * sm(0.3, gap, dt) + 0.88 * sm(gap - 0.05, gap + 0.45, dt) : sm(0.35, 1.0, dt);
    // The big canopy: the only chute, or the main of a dual deployment, which streams out of the joint
    // on its lines for a moment before it fills.
    const infl = dual ? 0.12 * sm(0.1, 0.7, dtm) + 0.88 * sm(0.6, 1.5, dtm) : infl0;
    const lineOut = dual ? sm(0, 0.6, dtm) : late ? sm(0.2, gap * 0.85, dt) : 0;
    const lying = sm(land + 0.2, land + 1.6, t);
    const ck = this.chuteK || 1, cordLen = 0.5 * k * ck;
    const conf = P.pos.clone().addScaledVector(up, cordLen);
    // Where the booster would be still joined, pushed off aft along the axis.
    const joined = rk.position.clone().addScaledVector(P.axis, -0.45 * k * sep);
    // Hanging: its top 0.4 m below the upper section, swinging a little.
    const sw = 0.12 * Math.sin(t * 2.1 + 0.6) * (1 - lying), sw2 = 0.08 * Math.sin(t * 1.7 + 2.1) * (1 - lying);
    // It turns with the avionics bay above it on the cord (both spin together under the chute), a little behind.
    const F = this.F, spin = F.has_gyro ? (FV.interp(F.imu.t, F.imu.roll, t - 0.3) * Math.PI) / 180 : 0;
    const qh = new THREE.Quaternion().setFromEuler(new THREE.Euler(sw, 0.4 + spin + 0.15 * Math.sin(t * 0.5), sw2, "YXZ"));
    const hangTop = P.pos.clone().addScaledVector(up, -(this.upHalf + 0.4 * ck) * k).add(new THREE.Vector3(0.04 * k, 0, 0.03 * k));
    const hangPos = hangTop.clone().sub(new THREE.Vector3(0, this.sepY * k, 0).applyQuaternion(qh));
    const lq = rk.quaternion.clone().slerp(qh, hang);
    const lp = joined.clone().lerp(hangPos, hang);
    // On the ground: lying on its side beside the upper section.
    const L = this.landXZ, ly = this.landY;
    const qg = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2).premultiply(new THREE.Quaternion().setFromAxisAngle(up, 0.7));
    const gpos = new THREE.Vector3(L[0] + 0.12 * k, ly + this.R * k, L[1] + 0.32 * k).sub(new THREE.Vector3(0, this.lowC * k, 0).applyQuaternion(qg));
    lp.lerp(gpos, lying);
    lq.slerp(qg, lying);
    // It touches down first: it stands on its tail on the ground while the cord above goes slack.
    const la = new THREE.Vector3(0, 1, 0).applyQuaternion(lq), lh = (this.sepY - this.lowC) * k;
    const mid = new THREE.Vector3(0, this.lowC * k, 0).applyQuaternion(lq).add(lp), low = this.env.groundY(mid.x, mid.z) + lh * Math.abs(la.y) + this.R * k * Math.sqrt(Math.max(0, 1 - la.y * la.y));
    if (t > this.F.ev.apogee + 2 && mid.y < low) lp.y += low - mid.y;
    lw.position.copy(lp);
    lw.quaternion.copy(lq);
    const upBot = new THREE.Vector3(0, this.sepY * k, 0).applyQuaternion(rk.quaternion).add(rk.position);

    // Canopy above the confluence point, breathing a little; flattened on the ground after landing.
    const breathe = 1 + 0.04 * Math.sin(t * 2 * Math.PI * 1.1);
    const rad = Math.max(0.05, infl) * breathe, hgt = Math.max(0.15, infl);
    const canopyBase = conf.clone().addScaledVector(up, 0.2 * k * ck * Math.max(0.3, infl));
    // The chute comes out of the joint and is pulled up past the line junction as it opens, so the lines
    // always run down from the canopy.
    const nosePos = upBot.clone().lerp(conf, dual ? sm(0, 0.25, dtm) : sm(0, 0.25, dt));
    const groundCanopy = new THREE.Vector3(L[0] + 0.55 * k, ly + 0.01, L[1] + 0.4 * k);
    this.canopy.visible = true;
    this.canopy.position.copy(nosePos.clone().lerp(canopyBase, Math.min(1, Math.max(infl * 1.4, lineOut)))).lerp(groundCanopy, lying);
    this.canopy.scale.set(rad * k * (1 - 0.25 * lying), hgt * k * (1 - 0.75 * lying), rad * k * (1 - 0.45 * lying));
    this.canopy.quaternion.identity();
    const flat = lying > 0.5;
    this.canopy.visible = !flat;
    this.canopyFlat.visible = flat;
    this.canopyFlat.position.set(groundCanopy.x, ly, groundCanopy.z);
    this.canopyFlat.scale.setScalar(k);
    if (!flat) this.updateCanopy(t, infl);
    // Shroud lines: from the hem at each seam (pulled in there) to the swivel.
    const cp = conf.clone().lerp(groundCanopy.clone().add(new THREE.Vector3(-0.25 * k, 0, -0.15 * k)), lying);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const rim = flat
        ? new THREE.Vector3(Math.cos(a) * this.Rc * 0.8 * k, 0.01, Math.sin(a) * this.Rc * 0.45 * k).add(this.canopyFlat.position)
        : new THREE.Vector3(Math.cos(a) * this.Rc * 0.9 * this.canopy.scale.x, 0, Math.sin(a) * this.Rc * 0.9 * this.canopy.scale.z).add(this.canopy.position);
      this.strand(this.shrouds.children[i], cp, rim, 0.0005 * k);
    }
    // Lines and swivel from the moment the chute is out (it is never loose).
    this.shrouds.visible = true;
    this.swivel.visible = true;
    this.swivel.position.copy(cp);
    this.swivel.scale.setScalar(k);
    // Shock cord: the booster's eyebolt, out of its tube -> the upper section's eyebolt -> swivel, sagging
    // between.
    const E = this.eyes, eyeHi = new THREE.Vector3(0, E.hi * k, 0).applyQuaternion(rk.quaternion).add(rk.position);
    const [eyeLo, mouth] = this.cordOut(lp, lq, k, E.lo, this.sepY, E.r, eyeHi), cps = [eyeLo];
    for (const [a, b, n, sag] of [[eyeLo, mouth, 2, 0], [mouth, eyeHi, 8, 0.04], [eyeHi, cp, 6, 0.04]]) for (let i = 1; i <= n; i++) {
      const p = a.clone().lerp(b, i / n);
      p.y -= sag * k * Math.sin((Math.PI * i) / n) * (1 - lying) * Math.min(1, a.distanceTo(b) / (0.3 * k));
      cps.push(p);
    }
    for (let i = 0; i < 16; i++) this.strand(this.cord.children[i], cps[i], cps[i + 1], 0.0012 * k);
    this.cord.visible = true;
    if (dual && dtm < 0) this.canopy.visible = this.canopyFlat.visible = this.shrouds.visible = false;
    this.updateDrogue(t, dual, { infl: infl0, dt, conf, upBot, up, k, ck, lying, flat, sm, dtm });
  }

  // A cord tied to an eyebolt inside a tube (at height eye, the tube's mouth at height top, both in the
  // tube's own frame, inner radius r) and leading to a point: its two first points, the eyebolt and where
  // it leaves the tube. Straight if it can be, else over the rim.
  cordOut(pos, quat, k, eye, top, r, to) {
    const T = to.clone().sub(pos).applyQuaternion(quat.clone().invert()).divideScalar(k), side = Math.hypot(T.x, T.z), out = new THREE.Vector3(T.x, 0, T.z);
    if (T.y > top) { out.multiplyScalar((top - eye) / (T.y - eye)); const s = out.length(); if (s > r) out.multiplyScalar(r / s); out.y = top; }
    else if (side < r) out.multiplyScalar(0.5).setY((eye + T.y) / 2); // the other end is still inside the tube
    else out.multiplyScalar(r / side).setY(top);
    return [new THREE.Vector3(0, eye, 0), out].map((p) => p.multiplyScalar(k).applyQuaternion(quat).add(pos));
  }

  // The drogue flies above the joint until the main opens, then trails beside it on its cord, half
  // collapsed in the main's wake; after landing it lies flat nearby.
  updateDrogue(t, dual, { infl, dt, conf, upBot, up, k, ck, lying, flat, sm, dtm }) {
    this.drogue.visible = dual;
    if (!dual) return;
    const c = this.drogueCanopy, size = 0.36, aside = sm(0, 1.4, dtm), L = this.landXZ;
    const at = conf.clone().lerp(upBot.clone().lerp(conf, 0.25), aside); // where its cord is tied
    const sway = new THREE.Vector3(Math.sin(t * 2.6), 0, Math.cos(t * 2.1)).multiplyScalar(0.02 * ck);
    const open = infl * (1 - 0.45 * aside), wob = 1 + 0.06 * Math.sin(t * 9);
    const len = (0.12 + 0.2 * Math.max(0.2, infl)) * ck;
    const away = new THREE.Vector3(0.75, 0.55, -0.5).normalize();
    const tow = upBot.clone().lerp(at, sm(0, 0.25, dt));
    const junction = tow.clone().addScaledVector(up.clone().lerp(away, aside).normalize(), 0.1 * ck * Math.max(0.2, infl) * k).add(sway);
    const base = junction.clone().addScaledVector(up.clone().lerp(away, aside * 0.7).normalize(), len * 0.8 * k);
    const ground = new THREE.Vector3(L[0] - 0.4 * ck * k, this.landY + 0.012, L[1] - 0.25 * ck * k);
    base.lerp(ground, lying); junction.lerp(ground.clone().add(new THREE.Vector3(0.1, 0, 0.12).multiplyScalar(ck * k)), lying);
    c.position.copy(base);
    c.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), base.clone().sub(junction).normalize().lerp(up, flat ? 1 : 0).normalize());
    const r = size * k * Math.max(0.12, open) * wob, h = size * k * Math.max(0.35, open);
    c.scale.set(r, h * (1 - 0.85 * lying), r);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2, rim = new THREE.Vector3(Math.cos(a) * this.Rc * 0.95, 0, Math.sin(a) * this.Rc * 0.95).multiply(c.scale).applyQuaternion(c.quaternion).add(base);
      this.strand(this.drogueLines.children[i], junction, rim, 0.0004 * k);
    }
    this.strand(this.drogueLines.children[6], tow, junction, 0.001 * k);
  }

  // Let the clouds' shadows fall on everything under root. (Shared by the live and the cinematic view.)
  shadeByClouds(root) {
    const E = this.env, U = FV.CLOUD_U;
    U.fvCloudTex.value = E.noiseTex; U.fvSunDir.value = E.sunDir; U.fvCloudOff.value = E.clouds.offset;
    root.traverse((o) => {
      for (const m of o.isMesh ? (Array.isArray(o.material) ? o.material : [o.material]) : []) {
        if (!m.isMeshStandardMaterial || m.userData.fvCloudPatched) continue;
        const prev = m.onBeforeCompile;
        m.onBeforeCompile = function (sh, r) { if (prev) prev.call(this, sh, r); Object.assign(sh.uniforms, FV.CLOUD_U); };
        m.userData.fvCloudPatched = true;
        m.defines = m.defines || {};
        m.defines.FV_CLOUDS = "";
        m.needsUpdate = true;
      }
    });
  }

  // Cinematic scenery on or off (after env.loadCinematic): 4K ground photos, terrain and plants
  // reaching much further, a camera range to match with lighter haze, sun shadows over a wider area
  // from a sharper map, and finer ambient occlusion. Soft shadow edges come from FV.Cinematic, which
  // moves the sun across its disc between samples.
  // steady (videos): the wider scenery in the live view's light, which needs no averaging: the sky light
  // comes from the sky picture and ambient occlusion, and the sun's shadows are softened in one pass.
  setCinematicScene(on, steady = false) {
    if (!!this.cineOn === on && (!on || this.steady === steady)) return;
    this.cineOn = on;
    this.steady = steady = on && steady;
    const sky = on && !steady;
    this.env.setCinematic(on);
    this.landY = this.env.groundY(this.landXZ[0], this.landXZ[1]);
    // Sky light with shadows (70% of the sky's light; the image-based light keeps 30%, and its
    // reflections), ground bounce, and cloud shadows on the sun.
    const E = this.env;
    this.skyLight.visible = this.skyLight.castShadow = sky;
    this.skyLight.color.setRGB(0.78, 0.86, 1.0);
    this.bounce.visible = sky;
    this.bounce.groundColor.setRGB(0.34, 0.27, 0.19).multiplyScalar((E.skyIrr + E.sunIrr) * 0.7);
    this.scene.environmentIntensity = sky ? 0.3 : 1;
    this.grade.uniforms.uSat.value = sky ? 0.98 : 1.06; // (cinematic's light is richer by itself: this matches the live view)
    this.shadeByClouds(this.scene);
    this.aoPass.updateGtaoMaterial({ samples: on ? 32 : 16 });
    // The motor flame casts shadows (rod, deflector, the rocket on the ground) at ignition.
    const gl = this.glow;
    gl.castShadow = on;
    if (on) { gl.shadow.mapSize.set(1024, 1024); gl.shadow.camera.near = 0.02; gl.shadow.camera.far = 25; gl.shadow.bias = -0.003; gl.shadow.radius = 2; }
    const P = FV.PRESETS[this.preset];
    this.scene.fog.density = (P?.fogDensity ?? this.scene.fog.density) * (on ? FV.CINE_FOG : 1);
    const sh = this.sun.shadow, big = on && this.renderer.capabilities.maxTextureSize >= 12288, e = on ? 100 : 45;
    Object.assign(sh.camera, { left: -e, right: e, top: e, bottom: -e, far: on ? 520 : 340 });
    sh.camera.updateProjectionMatrix();
    this.sun.position.copy(this.env.sunDir).multiplyScalar(on ? 260 : 160);
    const size = big ? 12288 : this.q.shadow;
    if (sh.mapSize.x !== size) { sh.mapSize.set(size, size); if (sh.map) { sh.map.dispose(); sh.map = null; } }
    // Sky light shadows cover +/-50 m at the sun map's texels per metre, so the smoke's shadow-pass
    // point size (uPxO) is right for both.
    const pxm = size / (2 * e), ks = this.skyLight.shadow, skySize = Math.min(this.renderer.capabilities.maxTextureSize, Math.round(pxm * 100));
    if (on && ks.mapSize.x !== skySize) { ks.mapSize.set(skySize, skySize); if (ks.map) { ks.map.dispose(); ks.map = null; } }
    Object.assign(ks.camera, { left: -50, right: 50, top: 50, bottom: -50 });
    ks.camera.updateProjectionMatrix();
    if (this.smoke) { this.smoke.castShadow = sky; this.smokeDepth.uPxO.value = pxm; }
    this.renderer.shadowMap.needsUpdate = true;
    this.version++;
  }

  // Quality level (index into FV.QUALITY). Cheap to change: no scene rebuild.
  // Behind the loading screen: compile every material's shader and draw everything once, also what is
  // hidden or out of view now (smoke, chute, the far side of the site). Otherwise each one froze the
  // view for about 0.1 s the first time it appeared in flight.
  async warm() {
    await this.env.lightClouds();
    const r = this.renderer, rt = this.composer.renderTarget1, old = r.getRenderTarget(), undo = [];
    r.setRenderTarget(rt); // the shaders differ between this target and the canvas
    const compiled = r.compileAsync(this.scene, this.camera);
    r.setRenderTarget(old);
    await Promise.race([compiled, new Promise((ok) => setTimeout(ok, 8000))]);
    this.scene.traverse((o) => {
      if (o.isLight || o === this.env.cineGroup) return; // (lights change every shader)
      undo.push([o, o.visible, o.frustumCulled]);
      o.visible = true; o.frustumCulled = false;
    });
    r.setRenderTarget(rt);
    r.render(this.scene, this.camera);
    r.setRenderTarget(old);
    for (const [o, v, f] of undo) { o.visible = v; o.frustumCulled = f; }
    this.version++;
  }

  setQuality(i) {
    const q = (this.q = FV.QUALITY[(this.qi = Math.max(0, Math.min(FV.QUALITY.length - 1, i)))]);
    this.aoPass.enabled = q.ao;
    this.bloom.enabled = q.bloom;
    this.env.setDetail(q.plants || "full");
    this.env.cloudDiv = i <= 1 ? 2 : i === 2 ? 2 : 2.5; // the cloud picture's share of the view's resolution
    // Multisampling of the scene target (the depth texture comes along); a change rebuilds the targets.
    const ms = q.msaa ?? 4, C = this.composer;
    for (const rt of [C.renderTarget1, C.renderTarget2]) if (rt.samples !== ms) { rt.samples = ms; rt.dispose(); }
    const sh = this.sun.shadow;
    if (sh.mapSize.x !== q.shadow) {
      sh.mapSize.set(q.shadow, q.shadow);
      if (sh.map) { sh.map.dispose(); sh.map = null; }
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.version++;
    if (this.size) this.resize(...this.size);
  }

  resize(wCss, hCss, dpr) {
    this.size = [wCss, hCss, dpr];
    // Live: the quality level's resolution (supersampled at High) on top of MSAA. Exports with
    // the wider scenery: output resolution (they jitter instead). Faster exports in 4K too.
    const m = this.q.mul;
    this.renderer.setPixelRatio(this.cinematic || this.oneToOne ? dpr : Math.max(0.5, Math.min(3, m > 1 ? 3 : dpr, dpr * m)));
    this.renderer.setSize(wCss, hCss, false);
    const pr = this.renderer.getPixelRatio();
    this.composer.setPixelRatio(pr);
    this.composer.setSize(wCss, hCss);
    this.version++;
    this.canvas.style.width = wCss + "px";
    this.canvas.style.height = hCss + "px";
    this.camera.aspect = wCss / hCss;
    this.camera.updateProjectionMatrix();
  }
};

// The knot of a shock cord on an eyebolt of a rocket of radius R.
FV.cordKnot = (R, y) => {
  const m = new THREE.Mesh(new THREE.SphereGeometry(Math.max(0.0022, R * 0.07), 12, 10), new THREE.MeshStandardMaterial({ color: 0xe8b830, roughness: 0.6 }));
  m.position.y = y;
  return m;
};

// Height of a lying nose cone's axis above the ground.
function R0(sc, k) { return sc.R * k; }
