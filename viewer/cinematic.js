// Accumulated rendering: each output frame is the average of many sub-renders, each slightly
// different:
//   - sub-pixel camera jitter (tent filter)      -> clean anti-aliasing
//   - time spread over a 180-degree shutter       -> real motion blur (flame, spin, boost)
//   - camera spread over a lens aperture (option) -> depth of field, focused on the rocket
// Sub-renders are summed in linear HDR (before tone mapping) in a float buffer on the GPU. The sun's
// shadow map is drawn once per frame, not per sample, and ambient occlusion, bloom and grading run
// once on the average, so a sample costs one plain scene render.
// Used by cinematic export, and live: a paused view keeps refining for a moment (like a game's TAA).
"use strict";

FV.Cinematic = class {
  constructor(scene) {
    this.sc = scene;
    const r = scene.renderer;
    this.float = r.extensions.has("EXT_float_blend") ? THREE.FloatType : THREE.HalfFloatType;
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quad = (blend) => {
      const m = new THREE.ShaderMaterial({
        uniforms: { tex: { value: null }, w: { value: 1 } }, depthTest: false, depthWrite: false, toneMapped: false,
        vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
        fragmentShader: "uniform sampler2D tex; uniform float w; varying vec2 vUv; void main(){ gl_FragColor = vec4(texture2D(tex, vUv).rgb * w, 1.0); }",
      });
      if (blend) Object.assign(m, { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation, transparent: true });
      const s = new THREE.Scene(), mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m);
      mesh.frustumCulled = false;
      s.add(mesh);
      return { s, m };
    };
    this.add = quad(true);
    this.copy = quad(false);
  }

  ensure(w, h) {
    if (this.w === w && this.h === h) return;
    this.w = w; this.h = h;
    this.one?.dispose(); this.acc?.dispose();
    this.one = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 });
    this.acc = new THREE.WebGLRenderTarget(w, h, { type: this.float, depthBuffer: false });
  }

  begin() {
    const r = this.sc.renderer, size = r.getDrawingBufferSize(new THREE.Vector2());
    this.ensure(size.x, size.y);
    r.setRenderTarget(this.acc);
    r.setClearColor(0x000000, 0);
    r.clear();
    r.setRenderTarget(null);
    this.n = 0;
    r.shadowMap.autoUpdate = false;
    r.shadowMap.needsUpdate = true;
  }

  // One sub-render, number k (1-based Halton index), at flight time t with the shutter spread.
  sample(app, t, k, n, shutter, dof) {
    const sc = this.sc, r = sc.renderer, F = app.F, cam = sc.camera;
    // Soft shadows (cinematic scenery): every 4th sample, move the sun to another point on a disc
    // 0.6 deg across (a little wider than the real sun's 0.53) and redraw its shadow map. The average
    // over the frame then has penumbras that widen with distance from the caster, as real ones do.
    if (sc.cineOn && !sc.steady) {
      const d = sc.env.sunDir, [du, dv] = disc(halton(k, 5), halton(k, 7)), a = 0.0052;
      const u = new THREE.Vector3(0, 1, 0).cross(d).normalize(), v = d.clone().cross(u);
      sc.sun.position.copy(d).addScaledVector(u, du * a).addScaledVector(v, dv * a).normalize().multiplyScalar(260);
      // Sky light: a direction spread evenly over the sky (above 5 degrees), at twice the sky's
      // light on level ground x 0.7, which averages to 0.7 of the sky light on any surface, minus
      // whatever blocks that part of the sky.
      const y = 0.09 + 0.91 * halton(k, 17), ph = 2 * Math.PI * halton(k, 19), s = Math.sqrt(1 - y * y);
      const L = sc.skyLight, c = sc.controls.target;
      L.target.position.set(c.x, Math.max(0, c.y - 20), c.z);
      L.target.updateMatrixWorld();
      L.position.set(s * Math.cos(ph), y, s * Math.sin(ph)).multiplyScalar(260).add(L.target.position);
      L.intensity = 2 * 0.91 * 0.7 * sc.env.skyIrr; // uniform over the 91% of the sky above 5 degrees
      if (sc.smokeDepth) sc.smokeDepth.uSeed.value = k; // a new pattern for the smoke's shadow
      r.shadowMap.needsUpdate = true;
    }
    const ts = Math.max(F.tMin, Math.min(F.tMax, t + shutter * ((k - 1 + halton(k, 7)) / n - 0.5)));
    const s = FV.sample(F, ts);
    if (sc.mode === "chase") s.chase = FV.chaseAt(F, ts, +app.el.chase.value);
    sc.env.cloudSeed = k; // another grain each time: the average has none
    sc.update(s, ts, true);
    sc.env.cloudSeed = 0;
    const pos0 = cam.position.clone(), q0 = cam.quaternion.clone();
    if (dof) {
      // Lens: move the camera over the aperture, keep the rocket in focus.
      const [du, dv] = disc(halton(k, 11), halton(k, 13));
      const focus = cam.position.distanceTo(sc.controls.target), ap = focus * 0.012;
      const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
      cam.position.addScaledVector(right, du * ap).addScaledVector(up, dv * ap);
      cam.lookAt(sc.controls.target);
    }
    // Sub-pixel jitter, tent filter of +/-1 px.
    cam.setViewOffset(this.w, this.h, tent(halton(k, 2)), tent(halton(k, 3)), this.w, this.h);
    r.setRenderTarget(this.one);
    r.render(sc.scene, cam);
    cam.clearViewOffset();
    cam.position.copy(pos0);
    cam.quaternion.copy(q0);
    this.add.m.uniforms.tex.value = this.one.texture;
    r.setRenderTarget(this.acc);
    r.autoClear = false; // add to the sum, don't clear it
    r.render(this.add.s, this.quadCam);
    r.autoClear = true;
    r.setRenderTarget(null);
    this.n++;
  }

  // Show the average: render the unjittered scene for depth (ambient occlusion), replace its colour
  // with the average, then run the post chain to the canvas.
  present(app, t, seed = 0) {
    const sc = this.sc, r = sc.renderer, F = app.F, C = sc.composer;
    const s = FV.sample(F, t);
    if (sc.mode === "chase") s.chase = FV.chaseAt(F, t, +app.el.chase.value);
    sc.update(s, t, true);
    r.setRenderTarget(C.readBuffer);
    r.render(sc.scene, sc.camera);
    this.copy.m.uniforms.tex.value = this.acc.texture;
    this.copy.m.uniforms.w.value = 1 / Math.max(1, this.n);
    r.autoClear = false;
    r.render(this.copy.s, this.quadCam);
    r.autoClear = true;
    r.setRenderTarget(null);
    sc.render(true, seed);
  }

  end() {
    const sc = this.sc;
    sc.renderer.shadowMap.autoUpdate = true;
    sc.sun.position.copy(sc.env.sunDir).multiplyScalar(sc.cineOn ? 260 : 160);
  }

  // Render the 3D view at flight time t into the canvas. dt = flight time between video frames.
  // o = { spp, blur, dof }. onSub(k, n) is called now and then; return true from it to stop.
  async render(app, t, dt, o, onSub) {
    const n = o.spp, shutter = o.blur ? 0.5 * dt : 0;
    this.begin();
    try {
      for (let k = 1; k <= n; k++) {
        this.sample(app, t, k, n, shutter, o.dof);
        if (onSub && k % 8 === 0 && (await onSub(k, n))) break;
      }
      this.present(app, t, t);
    } finally {
      this.end();
    }
  }
};

function halton(i, b) { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; }
function tent(u) { const x = 2 * u; return x < 1 ? Math.sqrt(x) - 1 : 1 - Math.sqrt(2 - x); }
function disc(u, v) { const r = Math.sqrt(u), a = 2 * Math.PI * v; return [r * Math.cos(a), r * Math.sin(a)]; }
