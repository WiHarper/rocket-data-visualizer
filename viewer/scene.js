// 3D view: the rocket on a vertical altitude axis, oriented by the gyro-integrated attitude.
// World: three.js y = up (altitude AGL, measured). Horizontal position is not measured: with a gyro
// it follows the IMU dead-reckoning estimate (FV.computeTrack), otherwise the rocket stays on the
// vertical axis. Flame, smoke, nose separation and the chute are decoration timed from measured
// events (burnout, ejection shock, landing); they never move the rocket.
"use strict";

// GLSL helpers for custom shaders (logarithmic depth, see the renderer setup).
const LOGD_V = "#include <common>\n#include <logdepthbuf_pars_vertex>\n";
const LOGD_F = "#include <logdepthbuf_pars_fragment>\n";

// Live rendering quality, lowest to highest. mul: render resolution as a multiple of the screen's
// (above 1 is supersampling); ao: ambient occlusion; shadow: sun shadow map size; refine: sub-renders
// averaged while the view is still. Exports always render at the top level.
FV.QUALITY = [
  { label: "Low", mul: 0.6, ao: false, bloom: false, shadow: 2048, refine: 8 },
  { label: "Low", mul: 0.85, ao: false, bloom: false, shadow: 2048, refine: 8 },
  { label: "Medium", mul: 1, ao: false, bloom: true, shadow: 4096, refine: 24 },
  { label: "High", mul: 1.5, ao: true, bloom: true, shadow: 8192, refine: 48 },
  { label: "High", mul: 2, ao: true, bloom: true, shadow: 8192, refine: 48 },
];
FV.QUALITY_PRESETS = { low: 1, medium: 2, high: 4 };
// Haze in cinematic, relative to the live view's (the terrain reaches 25 km instead of 9.5).
FV.CINE_FOG = 0.6;

FV.Scene = class {
  constructor(canvas) {
    this.canvas = canvas;
    // Logarithmic depth: the view spans 1 cm (rocket up close) to ~10 km (mountains). A normal depth
    // buffer can't resolve a bush in front of the ground at that range, and objects blink out.
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, logarithmicDepthBuffer: true, powerPreference: "high-performance" }));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.NeutralToneMapping;
    r.toneMappingExposure = 1.0;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap; // soft edges from shadow.radius
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.01, 14000);
    this.controls = new THREE.OrbitControls(this.camera, canvas);
    this.controls.enableDamping = false;
    this.controls.zoomSpeed = 1.2;
    this.mode = "chase";
    this.REST = 0.14; // m
    this.k = 1; // rocket size multiplier (wide view)
    this.version = 0; // bumped when anything not captured by the camera and time changes (refinement)

    // Scenery and image-based lighting from the sky photo; the photo's sun is a real light.
    this.env = new FV.Env(r);
    this.scene.add(this.env.group);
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
    // Motor glow on the ground and the rocket while burning.
    this.glow = new THREE.PointLight(0xff9a40, 0, 25, 2);
    this.scene.add(this.glow);

    this.world = new THREE.Group();
    this.scene.add(this.world);
    this.buildPost();
    this.setQuality(4);
    this.applyPreset("golden");
    // The photos decode asynchronously: rebuild the lighting map once they are in.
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
    ao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.4, thickness: 1.5, scale: 1.0, samples: 16 });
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
    this.version++;
  }
  // ------------------------------------------------------------ build per flight
  setFlight(F) {
    this.F = F;
    this.world.clear();
    this.rocketDims = F.rocket;
    this.apo = Math.max(30, F.stats.apogee_agl_m);
    const e = F.ev;
    // Ejection: the shock near apogee if there is one, else a second after apogee.
    this.tEj = e.shock != null && e.shock > e.apogee - 3 ? e.shock : e.apogee + 1;
    this.tBurn = e.burnout ?? 1.6;
    // Sideways estimate (see FV.computeTrack): the rocket weathercocks into the wind, so the
    // decorative wind blows back along the track; ground height where it lands.
    const end = F.track ? F.track.end : [0, 0];
    this.landXZ = [end[0], -end[1]];
    this.landY = this.env.H(this.landXZ[0], this.landXZ[1]);
    if (Math.hypot(end[0], end[1]) > 1) this.env.wind.set(-end[0], 0, end[1]).normalize();
    else this.env.wind.set(0.8, 0, -0.6).normalize();
    this.buildRuler();
    this.buildRocket(F.rocket);
    this.buildChute();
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
  tubeTexture(lenMm, R, detail) {
    const circ = 2 * Math.PI * R * 1000, ppm = 6.5;
    const W = Math.round(circ * ppm), Hh = Math.round(lenMm * ppm);
    const c = document.createElement("canvas"); c.width = W; c.height = Hh;
    const x = c.getContext("2d");
    x.fillStyle = "#f3f4f6"; x.fillRect(0, 0, W, Hh);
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
  bodyTexture(bodyMm, R, finRootMm) {
    return this.tubeTexture(bodyMm, R, (x, u, v, ppm, W) => {
      const BLUE = "#1f5cc4";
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
    });
  }

  // Upper section: three static-port holes around the middle and a switch-access sticker near the
  // bottom (a blue-edged tag with a round port).
  payloadTexture(lenMm, R) {
    return this.tubeTexture(lenMm, R, (x, u, v, ppm) => {
      for (const f of [0.125, 0.458, 0.792]) {
        x.fillStyle = "#2a2d33"; x.beginPath(); x.arc(u(f), v(lenMm * 0.55), 0.8 * ppm, 0, 7); x.fill();
        x.strokeStyle = "rgba(60,64,72,0.25)"; x.lineWidth = 0.3 * ppm; x.beginPath(); x.arc(u(f), v(lenMm * 0.55), 1.4 * ppm, 0, 7); x.stroke();
      }
      const cx = u(0.625), y = 14;
      x.save(); x.translate(cx, v(y + 4.5)); x.scale(1.5, 1.5); x.translate(-cx, -v(y + 4.5));
      x.fillStyle = "#ffffff"; x.strokeStyle = "#1f5cc4"; x.lineWidth = 0.6 * ppm;
      x.beginPath(); x.roundRect(cx - 3 * ppm, v(y + 9), 6 * ppm, 9 * ppm, 1.2 * ppm); x.fill(); x.stroke();
      x.fillStyle = "#2a2d33"; x.beginPath(); x.arc(cx, v(y + 6), 1.5 * ppm, 0, 7); x.fill();
      x.fillStyle = "#1f5cc4"; x.fillRect(cx - 1.8 * ppm, v(y + 2.4), 3.6 * ppm, 0.9 * ppm);
      x.restore();
    });
  }

  buildRocket(rk) {
    const mm = 0.001;
    const R = (rk.diameter_mm / 2) * mm, L = rk.length_mm * mm;
    const nose = rk.nose_mm * mm, pay = rk.payload_mm * mm, cpl = rk.coupler_mm * mm;
    const body = L - nose - pay - cpl;
    const g = new THREE.Group();
    // A generic model rocket: white tube, blue nose, band, joint ring and fins.
    const white = new THREE.MeshPhysicalMaterial({ color: 0xffffff, map: this.bodyTexture(body / mm, R, rk.fin_root_mm), roughness: 0.36, clearcoat: 0.8, clearcoatRoughness: 0.15 });
    const plain = new THREE.MeshPhysicalMaterial({ color: 0xf3f4f6, roughness: 0.36, clearcoat: 0.8, clearcoatRoughness: 0.15 });
    const blue = new THREE.MeshPhysicalMaterial({ color: 0x1f5cc4, roughness: 0.4, clearcoat: 0.8, clearcoatRoughness: 0.2 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.6 });
    const cyl = (r, h, mat, y, seg = 64, open = false, parent = g) => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, seg, 1, open), mat);
      m.position.y = y;
      parent.add(m);
      return m;
    };
    const tube = cyl(R, body, white, body / 2);
    tube.rotation.y = -Math.PI / 2; // texture u = 0 faces +x
    cyl(R * 1.012, cpl, blue, body + cpl / 2);
    // Payload section: white, with a blue band under the nose.
    const band = Math.min(pay * 0.3, R * 1.8);
    plain.map = this.payloadTexture((pay - band) / mm, R);
    // Relief from the paint: stickers, pinstripes and seams stand a hair proud of the tube.
    for (const m of [white, plain]) { m.bumpMap = m.map; m.bumpScale = 0.5; }
    plain.color.set(0xffffff);
    cyl(R, pay - band, plain, body + cpl + (pay - band) / 2).rotation.y = -Math.PI / 2;
    cyl(R, band, blue, body + cpl + pay - band / 2);
    // Fins: rounded edges (bevelled extrusion), swept planform.
    const root = rk.fin_root_mm * mm, tip = rk.fin_tip_mm * mm, span = rk.fin_span_mm * mm, sweep = rk.fin_sweep_mm * mm, b = 0.5 * mm;
    const sh = new THREE.Shape();
    sh.moveTo(b, b); sh.lineTo(b, root - b); sh.lineTo(span - b, root - sweep - b * 0.5); sh.lineTo(span - b, root - sweep - tip + b); sh.closePath();
    const fg = new THREE.ExtrudeGeometry(sh, { depth: 0.6 * mm, bevelEnabled: true, bevelThickness: 0.5 * mm, bevelSize: b, bevelSegments: 3, curveSegments: 4 });
    fg.computeVertexNormals();
    fg.translate(R * 0.96, 0, -0.3 * mm);
    const nf = rk.fins || 3;
    for (let i = 0; i < nf; i++) {
      const f = new THREE.Mesh(fg, blue);
      f.rotation.y = (i / nf) * Math.PI * 2;
      g.add(f);
    }
    const lug = cyl(1.8 * mm, 40 * mm, white, body * 0.45, 16);
    lug.position.set(R + 1.8 * mm, lug.position.y, 0);
    lug.position.applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / nf);
    // Motor: 18 mm casing poking out of the tail, clay nozzle, engine hook.
    cyl(9 * mm, 8 * mm, new THREE.MeshStandardMaterial({ color: 0xc8a676, roughness: 0.85 }), -2 * mm, 32);
    cyl(R * 0.98, 2 * mm, dark, 1 * mm, 48);
    this.nozzleMat = new THREE.MeshStandardMaterial({ color: 0x6b5a4a, roughness: 0.95, emissive: 0xff5a10, emissiveIntensity: 0 });
    const nz = new THREE.Mesh(new THREE.LatheGeometry([new THREE.Vector2(3 * mm, -6.2 * mm), new THREE.Vector2(8.8 * mm, -6.2 * mm), new THREE.Vector2(8.8 * mm, -5.6 * mm), new THREE.Vector2(2.2 * mm, -3 * mm)], 32), this.nozzleMat);
    g.add(nz);
    const hook = new THREE.Mesh(new THREE.BoxGeometry(1.2 * mm, 14 * mm, 0.6 * mm), new THREE.MeshStandardMaterial({ color: 0xb8bec6, metalness: 0.8, roughness: 0.3 }));
    hook.position.set(0, 1 * mm, 9.3 * mm);
    g.add(hook);
    this.buildFlame(g, R);

    const cgFromTail = L * 0.5;
    g.children.forEach((c) => (c.position.y -= cgFromTail));
    g.traverse((o) => { if (o.isMesh && !o.userData.noShadow && o.material.transparent !== true) { o.castShadow = true; o.receiveShadow = true; } });
    this.rocket = new THREE.Group();
    this.rocket.add(g);
    this.world.add(this.rocket);
    this.R = R; this.L = L; this.tailToCg = cgFromTail; this.noseToCg = L - cgFromTail;
    this.topY = body + cpl + pay - cgFromTail; // top of the payload bay, body frame

    // Nose cone (separate: it comes off at ejection). Origin at its base; shoulder below. Tangent ogive.
    const prof = [new THREE.Vector2(0, -16 * mm), new THREE.Vector2(R * 0.94, -16 * mm), new THREE.Vector2(R * 0.94, 0)];
    const rho = (R * R + nose * nose) / (2 * R);
    for (let i = 0; i <= 40; i++) {
      const y = (i / 40) * nose, sTip = nose - y;
      prof.push(new THREE.Vector2(Math.max(0, Math.sqrt(Math.max(0, rho * rho - (nose - sTip) ** 2)) + R - rho), y));
    }
    this.nose = new THREE.Mesh(new THREE.LatheGeometry(prof, 64), blue);
    this.nose.castShadow = this.nose.receiveShadow = true;
    this.world.add(this.nose);
    this.noseLen = nose;

    this.buildPad(R);
  }

  // Launch pad: a 3 mm launch rod along the rocket axis at T-0 through a clamp, a sooty square blast
  // deflector on three splayed legs, and igniter clip leads running off to the launch controller.
  buildPad(R) {
    const mm = 0.001, pad = new THREE.Group(), up = new THREE.Vector3(0, 1, 0);
    const ax = this.bodyAxis(FV.sample(this.F, -0.05).q);
    const steel = new THREE.MeshStandardMaterial({ color: 0x9aa4b2, metalness: 0.75, roughness: 0.3 });
    const black = new THREE.MeshStandardMaterial({ color: 0x1d1f22, roughness: 0.55, metalness: 0.2 });
    const mesh = (geo, mat, p, q) => { const m = new THREE.Mesh(geo, mat); if (p) m.position.copy(p); if (q) m.quaternion.copy(q); pad.add(m); return m; };
    const along = (a, b, r, mat, seg = 10) => {
      const d = b.clone().sub(a);
      return mesh(new THREE.CylinderGeometry(r, r, d.length(), seg), mat, a.clone().add(b).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(up, d.normalize()));
    };
    // Rod, offset from the body by the launch lug, standing in a clamp collar on the deflector.
    const foot = new THREE.Vector3(R + 3.5 * mm, 0.004, 0);
    along(foot, foot.clone().addScaledVector(ax, 0.9), 1.5 * mm, steel, 8);
    along(foot.clone().addScaledVector(ax, -0.004), foot.clone().addScaledVector(ax, 0.03), 7 * mm, black, 16);
    // Blast deflector: a 20 cm steel plate, sooty in the middle, on a hub and three legs.
    const c = document.createElement("canvas"); c.width = c.height = 256;
    const x = c.getContext("2d");
    x.fillStyle = "#8d939a"; x.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 400; i++) { x.fillStyle = `rgba(${60 + (i % 40)},${55 + (i % 30)},50,0.05)`; x.fillRect(Math.random() * 256, Math.random() * 256, 2 + Math.random() * 10, 1 + Math.random() * 3); }
    const g = x.createRadialGradient(128, 128, 4, 128, 128, 120);
    g.addColorStop(0, "rgba(18,16,14,0.95)"); g.addColorStop(0.35, "rgba(30,26,22,0.7)"); g.addColorStop(1, "rgba(40,34,28,0)");
    x.fillStyle = g; x.fillRect(0, 0, 256, 256);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    const plateMat = new THREE.MeshStandardMaterial({ map: tex, metalness: 0.55, roughness: 0.6 });
    mesh(new THREE.BoxGeometry(0.2, 0.004, 0.2), [steel, steel, plateMat, steel, steel, steel], new THREE.Vector3(0, 0.002, 0));
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.5, out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      along(out.clone().multiplyScalar(0.1).setY(0.004), out.clone().multiplyScalar(0.34).setY(0.004), 4 * mm, black, 8);
      mesh(new THREE.CylinderGeometry(9 * mm, 10 * mm, 5 * mm, 12), black, out.clone().multiplyScalar(0.34).setY(0.0025));
    }
    // Igniter leads: two clips at the nozzle, wires dropping to the ground and running ~6 m away to a
    // small controller box. They stay behind after launch, as they do.
    const away = new THREE.Vector3(-0.8, 0, 0.6).normalize();
    const box = away.clone().multiplyScalar(6);
    box.y = this.env.H(box.x, box.z);
    for (const [k, col] of [[-1, 0xc0262b], [1, 0x202226]]) {
      const side = new THREE.Vector3(-away.z, 0, away.x).multiplyScalar(0.006 * k);
      const clip = new THREE.Vector3(0, 0.02, 0).add(side.clone().multiplyScalar(2));
      const pts = [clip, clip.clone().add(away.clone().multiplyScalar(0.05)).setY(0.06), away.clone().multiplyScalar(0.25).add(side).setY(0.008)];
      for (let s = 1; s <= 6; s++) { const p = away.clone().multiplyScalar(0.25 + s * 0.95).add(side).add(new THREE.Vector3(0.05 * Math.sin(s * 1.7 + k), 0, 0.05 * Math.cos(s * 2.3))); p.y = this.env.H(p.x, p.z) + 0.004; pts.push(p); }
      const wire = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 80, 1.2 * mm, 6), new THREE.MeshStandardMaterial({ color: col, roughness: 0.5 }));
      pad.add(wire);
      mesh(new THREE.BoxGeometry(0.012, 0.006, 0.022), new THREE.MeshStandardMaterial({ color: k < 0 ? 0xd23a30 : 0x2a2c30, roughness: 0.4, metalness: 0.4 }), clip);
    }
    mesh(new THREE.BoxGeometry(0.16, 0.07, 0.11), new THREE.MeshStandardMaterial({ color: 0xd8d2c4, roughness: 0.55 }), box.clone().setY(box.y + 0.035), new THREE.Quaternion().setFromAxisAngle(up, Math.atan2(-away.z, away.x)));
    mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.01, 16), new THREE.MeshStandardMaterial({ color: 0xc81e24, roughness: 0.4 }), box.clone().setY(box.y + 0.074));
    pad.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
    this.world.add(pad);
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
    this.flame = fl;
    this.flameMats = [plume.material, core.material];
  }

  // Parachute: 12 in canopy with 8 red/white gores, shroud lines and a shock cord.
  buildChute() {
    const Rc = 0.15, Hc = 0.09, prof = [];
    for (let i = 0; i <= 16; i++) { const a = (i / 16) * (Math.PI / 2); prof.push(new THREE.Vector2(Rc * Math.sin(a) + 1e-4, Hc * Math.cos(a))); }
    const c = document.createElement("canvas"); c.width = 256; c.height = 8;
    const x = c.getContext("2d");
    for (let i = 0; i < 8; i++) { x.fillStyle = i % 2 ? "#f2efe8" : "#d8282e"; x.fillRect(i * 32, 0, 32, 8); }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    this.canopy = new THREE.Mesh(new THREE.LatheGeometry(prof, 48), new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide, roughness: 0.75 }));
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
    const lm = new THREE.LineBasicMaterial({ color: 0xe8e2d4, transparent: true, opacity: 0.85 });
    this.shrouds = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(8 * 2 * 3), 3)), lm);
    this.cord = new THREE.Line(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(12 * 3), 3)), new THREE.LineBasicMaterial({ color: 0xf0c040 }));
    this.shrouds.frustumCulled = this.cord.frustumCulled = false;
    this.world.add(this.shrouds, this.cord);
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
    const q = this.F.has_gyro ? this.toThreeQuat(s.q) : new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    const side = Math.sqrt(Math.max(0, 1 - up.y * up.y));
    const lift = (up.y >= 0 ? this.tailToCg * up.y : this.noseToCg * -up.y) + this.R * side;
    const sd = s.side || [0, 0], land = this.F.ev.landing ?? Infinity;
    const u = Math.min(1, Math.max(0, (s.t - (land - 3)) / 3)), gy = this.landY * u * u * (3 - 2 * u);
    return { q, axis: up, pos: new THREE.Vector3(sd[0], s.aglView + gy + lift * k, -sd[1]) };
  }

  buildTrail() {
    const b = this.F.baro, n = b.t.length;
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
    const c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const sd = FV.trackAt(this.F, b.t[i]);
      pos[3 * i] = sd[0]; pos[3 * i + 1] = b.aglView[i]; pos[3 * i + 2] = -sd[1];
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
    const tail = (t) => { const s = FV.sample(F, t), P = this.pose(s); return { p: P.pos.clone().addScaledVector(P.axis, -this.tailToCg - 6 * mm), a: P.axis, s }; };
    const white = [0.93, 0.93, 0.92], grey = [0.6, 0.6, 0.6], dust = [0.78, 0.66, 0.5];
    // Exhaust during the burn.
    for (let t = 0.0; t < this.tBurn; t += 1 / 1100) {
      const T = tail(t);
      const v = T.a.clone().multiplyScalar(-(9 + rnd() * 6)).add(sph(1.5));
      emit(T.p.clone().add(sph(0.005)), v, t, 55 + rnd() * 30, 0.07, 0.26 + rnd() * 0.1, 0.62, 0.12, [0.88, 0.88, 0.87]);
    }
    // Ground cloud where the exhaust hits the plate, and dust.
    for (let i = 0; i < 360; i++) {
      const t = rnd() * 0.45, a = rnd() * 6.283, sp = 2 + rnd() * 4;
      const isDust = i % 3 === 0;
      emit(new THREE.Vector3(0, 0.04 + rnd() * 0.04, 0), new THREE.Vector3(Math.cos(a) * sp, 0.3 + rnd() * 0.8, Math.sin(a) * sp), t, 6 + rnd() * 6,
        isDust ? 0.06 : 0.08, isDust ? 0.25 : 0.4, isDust ? 0.25 : 0.32, 0.45, isDust ? dust : white);
    }
    // Delay-charge smoke: thin and grey, from burnout to ejection.
    for (let t = this.tBurn; t < this.tEj; t += 1 / 650) {
      const T = tail(t);
      emit(T.p, T.a.clone().multiplyScalar(-1.5).add(sph(0.3)), t, 35 + rnd() * 15, 0.05, 0.17, 0.3, 0.2, grey);
    }
    // Ejection puff from the top of the body tube.
    {
      const s = FV.sample(F, this.tEj), P = this.pose(s), top = P.pos.clone().addScaledVector(P.axis, this.topY);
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
          gl_PointSize = min(size * uPx / -mv.z, 1400.0);
          float grow = (prm.z + prm.w * sqrt(age)) / prm.z;
          vA = prm2.x * clamp(age * 25.0, 0.0, 1.0) * pow(1.0 - age / prm.y, 1.4) * clamp(4.0 / grow, 0.22, 1.0);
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
    this.smoke.renderOrder = 4;
    this.world.add(this.smoke);
  }

  // Sparks spat from the black-powder motor while it burns.
  buildSparks() {
    const F = this.F, mm = 0.001;
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const pos = [], vel = [], prm = [];
    for (let t = 0; t < this.tBurn; t += 1 / 500) {
      const s = FV.sample(F, t), P = this.pose(s), p = P.pos.clone().addScaledVector(P.axis, -this.tailToCg - 8 * mm);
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
    const P = [0, 0.4, 0], V = [0, 0, 0];
    let f = Math.log(14), fv = 0;
    for (let i = 0; i < n; i++) {
      const t = t0 + i * dt, wa = t < coast ? 9 : 5;
      // The operator anticipates: aim where the rocket will be one follower lag ahead (a critically
      // damped follower trails a steady motion by 2/w), so only changes in speed show as lag.
      const tl = Math.min(F.tMax, t + 1.7 / wa);
      const alt = FV.interp(F.baro.t, F.baro.aglView, tl), sd = FV.trackAt(F, tl);
      // Where the operator wants the rocket, and how much height the frame should show.
      const want = [sd[0], alt + 0.3, -sd[1]];
      const dist = Math.hypot(want[0] - C.x, want[1] - C.y, want[2] - C.z);
      let frameH;
      if (t < 0) frameH = 4.5;
      else if (t < coast) frameH = 4.5 + 0.45 * alt;
      else if (t < land + 1) frameH = Math.max(4, 0.05 * dist);
      else { want[0] = L[0]; want[1] = this.landY + 0.3; want[2] = L[1]; frameH = 5; }
      if (t > this.tEj && t < land + 1) want[1] += 0.35; // rocket and chute together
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
      const sd = FV.trackAt(F, t), y = FV.interp(F.baro.t, F.baro.aglView, t);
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
    if (mode !== "ground") mode = "chase";
    this.mode = mode;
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
    this.controls.enabled = !ground;
    this.trail.visible = false;
    this.smokeMat.uniforms.uScale.value = 1;
    this.sparkMat.uniforms.uScale.value = 1;
    this.resetCamera();
  }

  resetCamera() {
    if (this.mode === "ground") return;
    const p = this.rocket.position.clone();
    // Aim a little below the rocket so it rests above the readout panel at the bottom of the view.
    this.controls.target.copy(p).y -= this.REST;
    this.camera.position.copy(p).add(new THREE.Vector3(1.2, 0.28 - this.REST, 1.45));
    this.anchor = p.clone();
    this.zoom = 1;
    this.controls.update();
  }

  // ------------------------------------------------------------ per frame
  update(s, t, noRender) {
    const F = this.F, k = this.k, mm = 0.001;
    const P = this.pose(s, k);
    this.rocket.quaternion.copy(P.q);
    this.rocket.scale.setScalar(k);
    this.rocket.position.copy(P.pos);

    // Flame while burning (axial accel above ~1.5 g between launch and burnout + a little).
    const burning = t >= 0 && t <= this.tBurn + 0.05 && s.axialG > 1.5;
    const thrust = Math.min(1, Math.max(0.15, s.axialG / 10));
    this.flame.visible = burning;
    for (const m of this.flameMats) { m.uniforms.uT.value = t; m.uniforms.uThrust.value = thrust; }
    const flash = t >= 0 && t < 0.12 ? 1 - t / 0.12 : 0;
    this.glowSprite.scale.setScalar(this.R * (2.2 + 2.5 * thrust + 6 * flash));
    this.glow.intensity = burning ? (0.3 * Math.min(1.6, s.axialG / 6) + 0.6 * flash) * k * k : 0;
    this.glow.distance = 25 * k;
    this.glow.position.copy(P.pos).addScaledVector(P.axis, -(this.tailToCg + 0.35) * k);
    // Nozzle ember after burnout.
    this.nozzleMat.emissiveIntensity = t > this.tBurn ? 2.5 * Math.exp(-(t - this.tBurn) / 0.7) : burning ? 2.5 : 0;

    // Nose cone, shock cord and chute.
    this.updateRecovery(t, P, k);

    if (this.mode === "ground") {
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
      if (s.chase) anchor.sub(new THREE.Vector3(s.chase[0], s.chase[2], -s.chase[1]));
      // Under the chute: frame rocket and canopy together (aim higher, step back), until it lands.
      const land = F.ev.landing ?? Infinity;
      const frame = Math.min(1, Math.max(0, (t - this.tEj - 0.2) / 1.2)) * (1 - Math.min(1, Math.max(0, (t - land - 0.5) / 1.5)));
      const fr = frame * frame * (3 - 2 * frame);
      anchor.y += 0.3 * fr * k;
      const zoom = 1 + 0.8 * fr;
      if (!this.anchor) this.anchor = anchor.clone();
      this.camera.position.add(anchor.clone().sub(this.anchor));
      this.controls.target.copy(anchor).y -= this.REST;
      const off = this.camera.position.clone().sub(this.controls.target);
      off.multiplyScalar(zoom / (this.zoom || 1));
      this.camera.position.copy(this.controls.target).add(off);
      this.zoom = zoom;
      this.anchor = anchor;
    }
    if (this.mode !== "ground") this.controls.update();
    this.camera.updateMatrixWorld();
    this.updateShimmer(t, P, k, s);
    this.smokeMat.uniforms.uSunV.value.copy(this.env.sunDir).transformDirection(this.camera.matrixWorldInverse);
    this.env.update(this.camera, t);
    if (!noRender) this.render(false, t);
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
    const sh = this.shimmer, u = sh.uniforms, after = t - this.tBurn;
    const str = t < 0 ? 0 : after < 0 ? Math.min(1, Math.max(0.3, s.axialG / 8)) : Math.max(0, 1 - after / 0.4);
    sh.enabled = str > 0.001;
    if (!sh.enabled) return;
    const cam = this.camera, noz = P.pos.clone().addScaledVector(P.axis, -this.tailToCg * k);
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

  // Nose separation and chute, timed from the measured ejection and landing. Decorative.
  updateRecovery(t, P, k) {
    const sm = (a, b, x) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
    const up = new THREE.Vector3(0, 1, 0);
    const top = P.pos.clone().addScaledVector(P.axis, this.topY * k);
    const dt = t - this.tEj, land = this.F.ev.landing ?? Infinity;
    const attached = dt < 0;
    this.nose.scale.setScalar(k);
    if (attached) {
      this.nose.position.copy(top);
      this.nose.quaternion.copy(P.q);
      this.canopy.visible = this.canopyFlat.visible = this.shrouds.visible = this.cord.visible = false;
      return;
    }
    // Phase 1 (0-0.3 s): the nose flies off along the axis. Phase 2: it drops to hang on the cord,
    // tip down, while the chute pulls out and inflates above.
    const sep = sm(0, 0.3, dt), hang = sm(0.25, 1.0, dt), infl = sm(0.35, 1.0, dt);
    const lying = sm(land + 0.2, land + 1.6, t);
    const cordLen = 0.5 * k;
    const conf = P.pos.clone().addScaledVector(up, cordLen);
    const flyOut = top.clone().addScaledVector(P.axis, 0.45 * k * sep);
    const hangPos = P.pos.clone().addScaledVector(up, cordLen * 0.55).add(new THREE.Vector3(0.05 * k, 0, 0.03 * k));
    const nosePos = flyOut.clone().lerp(hangPos, hang);
    const tipDown = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
    const noseQ = P.q.clone().slerp(tipDown, hang);
    // On the ground: lie beside the rocket.
    const L = this.landXZ, ly = this.landY;
    const groundNose = new THREE.Vector3(L[0] + 0.25 * k, ly + R0(this, k), L[1] - 0.18 * k);
    nosePos.lerp(groundNose, lying);
    noseQ.slerp(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2), lying);
    this.nose.position.copy(nosePos);
    this.nose.quaternion.copy(noseQ);

    // Canopy above the confluence point, breathing a little; flattened on the ground after landing.
    const breathe = 1 + 0.04 * Math.sin(t * 2 * Math.PI * 1.1);
    const rad = Math.max(0.05, infl) * breathe, hgt = Math.max(0.15, infl);
    const canopyBase = conf.clone().addScaledVector(up, 0.2 * k * Math.max(0.3, infl));
    const groundCanopy = new THREE.Vector3(L[0] + 0.55 * k, ly + 0.01, L[1] + 0.4 * k);
    this.canopy.visible = true;
    this.canopy.position.copy(nosePos.clone().lerp(canopyBase, Math.min(1, infl * 1.4))).lerp(groundCanopy, lying);
    this.canopy.scale.set(rad * k * (1 - 0.25 * lying), hgt * k * (1 - 0.75 * lying), rad * k * (1 - 0.45 * lying));
    this.canopy.quaternion.identity();
    const flat = lying > 0.5;
    this.canopy.visible = !flat;
    this.canopyFlat.visible = flat;
    this.canopyFlat.position.set(groundCanopy.x, ly, groundCanopy.z);
    this.canopyFlat.scale.setScalar(k);
    // Shroud lines: rim to confluence.
    const sp = this.shrouds.geometry.attributes.position, cp = conf.clone().lerp(groundCanopy.clone().add(new THREE.Vector3(-0.25 * k, 0, -0.15 * k)), lying);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const rim = flat
        ? new THREE.Vector3(Math.cos(a) * this.Rc * 0.8 * k, 0.01, Math.sin(a) * this.Rc * 0.45 * k).add(this.canopyFlat.position)
        : new THREE.Vector3(Math.cos(a) * this.Rc * this.canopy.scale.x, 0, Math.sin(a) * this.Rc * this.canopy.scale.z).add(this.canopy.position);
      sp.setXYZ(2 * i, rim.x, rim.y, rim.z);
      sp.setXYZ(2 * i + 1, cp.x, cp.y, cp.z);
    }
    sp.needsUpdate = true;
    this.shrouds.visible = infl > 0.05;
    // Shock cord: body top -> nose base -> confluence, with a little sag.
    const cpos = this.cord.geometry.attributes.position, pts = [top, nosePos, infl > 0.05 ? cp : nosePos];
    for (let i = 0; i < 12; i++) {
      const f = (i / 11) * 2, j = Math.min(1, Math.floor(f)), u = f - j;
      const p = pts[j].clone().lerp(pts[j + 1], u);
      p.y -= 0.04 * k * Math.sin(Math.PI * u) * (1 - lying);
      cpos.setXYZ(i, p.x, p.y, p.z);
    }
    cpos.needsUpdate = true;
    this.cord.visible = true;
  }

  // Cinematic scenery on or off (after env.loadCinematic): 4K ground photos, terrain and plants
  // reaching much further, a camera range to match with lighter haze, sun shadows over a wider area
  // from a sharper map, and finer ambient occlusion. Soft shadow edges come from FV.Cinematic, which
  // moves the sun across its disc between samples.
  setCinematicScene(on) {
    if (!!this.cineOn === on) return;
    this.cineOn = on;
    this.env.setCinematic(on);
    this.camera.far = on ? 40000 : 14000;
    this.camera.updateProjectionMatrix();
    for (const m of [this.aoPass.gtaoMaterial, this.aoPass.pdMaterial]) m.uniforms.fvFar.value = this.camera.far;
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
    this.renderer.shadowMap.needsUpdate = true;
    this.version++;
  }

  // Quality level (index into FV.QUALITY). Cheap to change: no scene rebuild.
  setQuality(i) {
    const q = (this.q = FV.QUALITY[(this.qi = Math.max(0, Math.min(FV.QUALITY.length - 1, i)))]);
    this.aoPass.enabled = q.ao;
    this.bloom.enabled = q.bloom;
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
    // Live: the quality level's resolution (supersampled at High) on top of MSAA. Cinematic export:
    // output resolution (it jitters instead).
    const m = this.q.mul;
    this.renderer.setPixelRatio(this.cinematic ? dpr : Math.max(0.5, Math.min(3, m > 1 ? 3 : dpr, dpr * m)));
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

// Height of a lying nose cone's axis above the ground.
function R0(sc, k) { return sc.R * k; }
