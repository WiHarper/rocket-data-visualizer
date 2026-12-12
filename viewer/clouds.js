// Clouds: fair-weather cumulus with flat bases near 1.5 km, marched through a 3D density field once at
// start-up and kept as pictures, so a live frame only looks them up.
//   dome: the clouds as seen from the pad, over the whole sky (stereographic map, zenith in the middle).
//         The sky shader slides it with the wind and the camera as a layer at CLOUD.mid metres.
//   top:  the same clouds from straight above, tiling every CLOUD.tile metres, for cameras above them.
// Each picture stores r: sunlight scattered (half scale), g: sky light, a: cover. The colours come in
// when it is drawn, so both times of day share the code but not the picture (the sun moves).
// Where clouds are is decided by one 2D field (fvCloudField), also used for their shadows on the ground
// in cinematic, so shade and cloud belong together.
"use strict";

// Earth's radius, and haze that thins with height: the distance a line of sight covers, counted as if all
// of it were through ground-level haze. Patched into three's fog, so looking down from 60 km the ground
// is clear, while along the ground nothing changes.
FV.EARTH = 6371000;
FV.HAZE_GLSL = `float fvHazePath(float y0, float dy, float dist) {
  const float HS = 1300.0;
  float a = max(y0, 0.0), b = max(y0 + dy, 0.0), k = b - a;
  return dist * (abs(k) < 1.0 ? exp(-a / HS) : HS * (exp(-a / HS) - exp(-b / HS)) / k);
}`;
(() => {
  const C = THREE.ShaderChunk, line = "vFogDepth = - mvPosition.z;";
  if (!C.fog_vertex.includes(line)) console.warn("haze: three's fog changed");
  C.fog_pars_vertex = C.fog_pars_vertex.replace("varying float vFogDepth;", `varying float vFogDepth;\n${FV.HAZE_GLSL}`);
  C.fog_vertex = C.fog_vertex.replace(line, "vFogDepth = fvHazePath( cameraPosition.y, dot( mvPosition.xyz, viewMatrix[ 1 ].xyz ), - mvPosition.z );");
})();

FV.CLOUD = { base: 1500, thick: 1300, mid: 2000, tile: 36000, wind: [7, 2.5], cover: 0.535, ramp: 0.15 };
// N: the grey noise texture's sampler. All periods divide CLOUD.tile, so the field tiles.
// lod0: always the full-size noise, for the march (a pixel's neighbours can be kilometres away there).
FV.CLOUD_FIELD = (N, lod0) => {
  const t = (uv) => (lod0 ? `textureLod(${N}, ${uv}, 0.0).r` : `texture2D(${N}, ${uv}).r`);
  return `float fvCloudField(vec2 q) { return 0.38 * ${t("q / 18000.0")} + 0.42 * ${t("q.yx / 12000.0 + 0.31")} + 0.2 * ${t("q / 4000.0 + 0.67")}; }`;
};

FV.Clouds = class {
  constructor(renderer, noiseTex) {
    this.r = renderer;
    this.noiseTex = noiseTex;
    this.offset = new THREE.Vector2();
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.sc = new THREE.Scene();
    this.sc.add(this.quad);
    const target = (n) => {
      const t = new THREE.WebGLRenderTarget(n, n, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
      t.texture.anisotropy = 4;
      return t;
    };
    const max = renderer.capabilities.maxTextureSize;
    this.dome = target(Math.min(max, 3072));
    this.top = target(Math.min(max, 2048));
    this.top.texture.wrapS = this.top.texture.wrapT = THREE.RepeatWrapping;
  }

  pass(mat, rt, layer = 0) {
    const r = this.r, old = r.getRenderTarget(), ac = r.autoClear;
    this.quad.material = mat;
    r.autoClear = false;
    r.setRenderTarget(rt, layer);
    r.render(this.sc, this.cam);
    r.setRenderTarget(old);
    r.autoClear = ac;
  }

  // Tiling 3D noise: r, billowy Perlin-Worley for the cloud's bulges; g, fine Worley for frayed edges.
  buildNoise() {
    if (this.vol) return;
    const N = 96;
    this.vol = new THREE.WebGL3DRenderTarget(N, N, N, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    const t = this.vol.texture;
    t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
    const m = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false, uniforms: { uZ: { value: 0 } },
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: `precision highp float; varying vec2 vUv; uniform float uZ;
        vec3 h3(vec3 p) { uvec3 q = uvec3(ivec3(p) + 4096) * uvec3(1597334673u, 3812015801u, 2798796415u); uint n = q.x ^ q.y ^ q.z; return vec3(uvec3(n, n * 16807u, n * 48271u) & 0xffffffu) / 16777215.0; }
        float worley(vec3 p, float f) {
          p *= f; vec3 c = floor(p), w = fract(p); float d = 9.0;
          for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++) {
            vec3 o = vec3(x, y, z), e = o + h3(mod(c + o, f)) - w; d = min(d, dot(e, e));
          }
          return 1.0 - sqrt(d);
        }
        float perlin(vec3 p, float f) {
          p *= f; vec3 c = floor(p), w = fract(p), u = w * w * w * (w * (w * 6.0 - 15.0) + 10.0);
          #define G(o) dot(normalize(h3(mod(c + o, f)) * 2.0 - 1.0), w - o)
          return mix(mix(mix(G(vec3(0,0,0)), G(vec3(1,0,0)), u.x), mix(G(vec3(0,1,0)), G(vec3(1,1,0)), u.x), u.y),
                     mix(mix(G(vec3(0,0,1)), G(vec3(1,0,1)), u.x), mix(G(vec3(0,1,1)), G(vec3(1,1,1)), u.x), u.y), u.z);
        }
        void main() {
          vec3 p = vec3(vUv, uZ);
          float pe = 0.5 + 0.7 * (perlin(p, 4.0) + 0.5 * perlin(p, 8.0) + 0.25 * perlin(p, 16.0));
          float wo = worley(p, 4.0) * 0.6 + worley(p, 8.0) * 0.27 + worley(p, 16.0) * 0.13;
          float b = clamp((pe - (1.0 - wo) * 0.6) / (1.0 - (1.0 - wo) * 0.6), 0.0, 1.0);
          float d = worley(p, 6.0) * 0.55 + worley(p, 12.0) * 0.3 + worley(p, 24.0) * 0.15;
          gl_FragColor = vec4(clamp(mix(wo, b, 0.45), 0.0, 1.0), clamp(d, 0.0, 1.0), 0.0, 1.0);
        }`,
    });
    for (let k = 0; k < N; k++) { m.uniforms.uZ.value = (k + 0.5) / N; this.pass(m, this.vol, k); }
    m.dispose();
  }

  // Draw both pictures for a sun direction, in tiles, handing the page back its time between them.
  async bake(sunDir) {
    this.buildNoise();
    const job = (this.job = {}), C = FV.CLOUD;
    this.mat ||= new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: { uVol: { value: this.vol.texture }, uNoise: { value: this.noiseTex }, uSun: { value: new THREE.Vector3() }, uOff: { value: this.offset }, uTop: { value: 0 } },
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: `precision highp float; precision highp sampler3D;
        uniform sampler3D uVol; uniform sampler2D uNoise; uniform vec3 uSun; uniform vec2 uOff; uniform float uTop; varying vec2 vUv;
        const float B = ${C.base.toFixed(1)}, T = ${C.thick.toFixed(1)};
        ${FV.CLOUD_FIELD("uNoise", true)}
        float density(vec3 p, bool fine) {
          float hN = (p.y - B) / T;
          if (hN < 0.0 || hN > 1.0) return 0.0;
          float c = smoothstep(${C.cover.toFixed(3)}, ${(C.cover + C.ramp).toFixed(3)}, fvCloudField(p.xz + uOff));
          if (c <= 0.0) return 0.0;
          // Flat base, rounded top: a cloud's middle reaches higher than its edge.
          float top = 0.22 + 0.78 * c, h = hN / top;
          if (h > 1.0) return 0.0;
          float shape = smoothstep(0.0, 0.06, h) * (1.0 - h * h * h) * (0.35 + 0.65 * sqrt(c));
          float b = textureLod(uVol, p / 1800.0, 0.0).r;
          float d = shape - (1.0 - b) * (0.62 + 0.2 * h);
          if (d <= 0.0) return 0.0;
          if (fine) { float e = textureLod(uVol, p / 450.0, 0.0).g; d -= (1.0 - e) * 0.3 * (1.0 - smoothstep(0.0, 0.5, d)); }
          return clamp(d * 2.4, 0.0, 1.0);
        }
        float hg(float c, float g) { return (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * c, 1.5); }
        void main() {
          vec3 o, d; float t0, t1;
          if (uTop > 0.5) { o = vec3(vUv.x * ${C.tile.toFixed(1)}, B + T, vUv.y * ${C.tile.toFixed(1)}); d = vec3(0.0, -1.0, 0.0); t0 = 0.0; t1 = T; }
          else {
            vec2 q = vUv * 2.0 - 1.0; float r2 = dot(q, q);
            d = vec3(2.0 * q.x, 1.0 - r2, 2.0 * q.y) / (1.0 + r2);
            if (d.y < 0.015) { gl_FragColor = vec4(0.0); return; }
            o = vec3(0.0); t0 = B / d.y; t1 = (B + T) / d.y;
          }
          const int NS = 72;
          float dt = min(t1 - t0, 9000.0) / float(NS), jit = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
          float cs = dot(d, uSun), ph = mix(0.75 * hg(cs, 0.55) + 0.35 * hg(cs, -0.15), 1.0, 0.45);
          float trans = 1.0, sun = 0.0, amb = 0.0;
          for (int i = 0; i < NS; i++) {
            vec3 p = o + d * (t0 + (float(i) + jit) * dt);
            float s = density(p, true);
            if (s <= 0.002) continue;
            // Light from the sun through the cloud above this point: five steps, each longer than the last.
            float od = 0.0, L = 45.0, l = 25.0;
            for (int k = 0; k < 5; k++) { od += density(p + uSun * l, k < 2) * L; l += L; L *= 1.75; }
            od *= 0.022;
            // Beer's law, plus a share of light scattered many times, which keeps deep parts from going black.
            float beam = exp(-od) + 0.32 * exp(-od * 0.22), hN = clamp((p.y - B) / T, 0.0, 1.0);
            float a = 1.0 - exp(-s * 0.022 * dt);
            sun += trans * a * beam * ph * (0.55 + 0.45 * smoothstep(0.0, 0.35, s + od));
            amb += trans * a * (0.42 + 0.58 * smoothstep(0.0, 0.7, hN));
            trans *= 1.0 - a;
            if (trans < 0.01) break;
          }
          float al = 1.0 - trans;
          gl_FragColor = al > 0.004 ? vec4(sun / al * 0.5, amb / al, 0.0, al) : vec4(0.35, 0.8, 0.0, 0.0);
        }`,
    });
    const u = this.mat.uniforms;
    u.uSun.value.copy(sunDir);
    for (const [rt, top] of [[this.dome, 0], [this.top, 1]]) {
      const n = rt.width, K = 6, s = n / K;
      rt.scissorTest = true;
      rt.texture.generateMipmaps = false;
      for (let k = 0; k < K * K; k++) {
        if (k === K * K - 1) rt.texture.generateMipmaps = true;
        rt.scissor.set((k % K) * s, Math.floor(k / K) * s, s, s);
        u.uTop.value = top;
        this.pass(this.mat, rt);
        if (k % 3 === 2) {
          await new Promise((ok) => setTimeout(ok, 0));
          if (this.job !== job) return; // a newer bake took over
        }
      }
    }
    this.ready = true;
  }

  // Slide the field so no cloud passes between the sun and the pad for the first three minutes after
  // launch, at either time of day (the same field the shader uses, on the CPU).
  clearPad(sunDirs) {
    const c = this.noiseTex.image, N = c.width, d = c.getContext("2d").getImageData(0, 0, N, N).data, C = FV.CLOUD;
    // (The texture is flipped: v = 0 is the bottom row of the canvas.)
    const at = (u, v) => { u -= Math.floor(u); v -= Math.floor(v); return d[(Math.min(N - 1, Math.floor((1 - v) * N)) * N + Math.floor(u * N)) * 4] / 255; };
    const f = (x, z) => 0.38 * at(x / 18000, z / 18000) + 0.42 * at(z / 12000 + 0.31, x / 12000 + 0.31) + 0.2 * at(x / 4000 + 0.67, z / 4000 + 0.67);
    for (let i = 0; i < 4000; i++) {
      const ox = (i * 2389) % C.tile, oz = (i * 6007) % C.tile;
      let ok = true;
      for (const s of sunDirs) {
        const k = (C.base + 300) / Math.max(s.y, 0.12);
        for (let t = -5; t <= 180 && ok; t += 5) ok = f(s.x * k + ox - C.wind[0] * t, s.z * k + oz - C.wind[1] * t) < C.cover - 0.015;
      }
      if (ok) { this.offset.set(ox, oz); return; }
    }
  }
};

// The clouds from above: a layer at CLOUD.mid metres that curves with the Earth, for cameras that have
// climbed past it. The tiled picture is thinned by a much larger pattern so the tiles don't show.
FV.cloudDeck = function (clouds, uniforms) {
  const C = FV.CLOUD, NR = 60, NA = 96, pos = [], idx = [];
  for (let i = 0; i <= NR; i++) { const r = 300000 * Math.pow(i / NR, 2.5); for (let j = 0; j < NA; j++) { const a = (j / NA) * Math.PI * 2; pos.push(Math.cos(a) * r, -(r * r) / (2 * FV.EARTH), Math.sin(a) * r); } }
  for (let i = 0; i < NR; i++) for (let j = 0; j < NA; j++) { const a = i * NA + j, b = i * NA + ((j + 1) % NA), c = a + NA, d = b + NA; idx.push(a, b, c, b, d, c); }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { ...uniforms, uTopTex: { value: clouds.top.texture }, uOff: { value: clouds.offset }, uFade: { value: 0 }, uHaze: { value: new THREE.Color() }, uFog: { value: 5e-5 } },
    vertexShader: `#include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `#include <common>
      #include <logdepthbuf_pars_fragment>
      uniform sampler2D uTopTex, uNoise; uniform vec3 uCloudSun, uCloudAmb, uHaze; uniform vec2 uOff; uniform float uT, uFade, uFog; varying vec3 vW;
      ${FV.HAZE_GLSL}
      void main(){
        #include <logdepthbuf_fragment>
        vec2 q = vW.xz - vec2(${C.wind.map((v) => v.toFixed(1)).join(", ")}) * uT;
        vec4 c = texture2D(uTopTex, q / ${C.tile.toFixed(1)});
        float big = texture2D(uNoise, q / 210000.0 + 0.13).r * 0.7 + texture2D(uNoise, q / 64000.0).r * 0.3, r = length(vW.xz);
        float a = c.a * mix(1.0, smoothstep(0.4, 0.62, big), smoothstep(12000.0, 40000.0, r)) * (1.0 - smoothstep(180000.0, 290000.0, r)) * uFade;
        if (a < 0.004) discard;
        vec3 col = uCloudSun * c.r * 2.0 + uCloudAmb * c.g;
        vec3 v = vW - cameraPosition; float f = uFog * fvHazePath(cameraPosition.y, v.y, length(v));
        gl_FragColor = vec4(mix(col, uHaze, 1.0 - exp(-f * f)), a);
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.position.y = C.mid;
  mesh.frustumCulled = false; mesh.renderOrder = 3; mesh.visible = false;
  mesh.userData.noShadow = true;
  return mesh;
};
