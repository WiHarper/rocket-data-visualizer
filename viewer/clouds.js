// Clouds: fair-weather cumulus with flat bases near 1.5 km, marched through a 3D density field once at
// start-up and kept as pictures, so a live frame only looks them up.
//   dome: the clouds as seen from the pad, over the whole sky (stereographic map, zenith in the middle).
//         The sky shader slides it with the wind and the camera as a layer at CLOUD.mid metres.
//   far:  a second dome for flights that come down far away, or so late that the wind has moved other
//         clouds in: a layer slid by kilometres smears the clouds' sides.
//   top:  the same clouds from straight above, tiling every CLOUD.tile metres, for cameras above them.
// Each picture stores r: sunlight scattered (half scale), g: sky light, a: cover (and in top, b: how high
// the cloud reaches there). The colours come in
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

// How thick the cumulus is at p: hN, height in the layer (0 to 1); c, how deep inside a cloud's outline on the
// map (0 edge, 1 middle); fine: with frayed edges.
FV.CLOUD_DENSITY = `
  float cloudDens(vec3 p, float hN, float c, bool fine) {
    // A roughly level base, hanging lower in lumps a few hundred metres across and rising toward the cloud's
    // edge; a rounded top, higher over the middle.
    float lump = textureLod(uVol, vec3(p.x / 2900.0, 0.31, p.z / 2900.0), 1.0).r * 0.6 + textureLod(uVol, vec3(p.z / 1310.0, 0.67, p.x / 1310.0), 0.0).r * 0.4;
    float low = 0.15 * smoothstep(0.72, 0.4, lump) + 0.07 * (1.0 - c), top = 0.24 + 0.76 * c, h = (hN - low) / (top - low);
    if (h < 0.0 || h > 1.0) return 0.0;
    float shape = smoothstep(0.0, 0.2, h) * (1.0 - h * h * h) * (0.35 + 0.65 * sqrt(c));
    float b = textureLod(uVol, p / 1800.0, 0.0).r;
    float d = shape - (1.0 - b) * (0.62 + 0.2 * h);
    if (d <= 0.0) return 0.0;
    if (fine) { float e = textureLod(uVol, p / 450.0, 0.0).g; d -= (1.0 - e) * 0.3 * (1.0 - smoothstep(0.0, 0.5, d)); }
    return clamp(d * 2.4, 0.0, 1.0);
  }`;

// Marching a line of sight through the cumulus live, from below, inside or above them, for cameras that
// have left the ground (the dome picture only holds up near where it was taken), with the same density as the pictures. The top
// picture tells which columns are empty, so the march can skip them.
// Away from the range the picture is mixed with a turned copy of itself, bent and thinned by region, so the
// tiles don't show.
FV.CLOUD_MARCH = () => {
  const C = FV.CLOUD, f1 = (v) => v.toFixed(1);
  return `
  const float cB = ${f1(C.base)}, cT = ${f1(C.thick)}, cTILE = ${f1(C.tile)};
  // Beyond cFAR metres the filtered picture takes over from the march (FV.CloudView): clouds smaller than its
  // steps would be hit in one frame and missed in the next.
  const float cNEAR = 13000.0, cFAR = 24000.0;
  float cN(vec2 p, float s) { return textureLod(uNoise, p / s, 0.0).r; }
  vec4 cloudAt(vec2 w, float lod) {
    vec2 q = w - vec2(${C.wind.map(f1).join(", ")}) * uT;
    float away = smoothstep(9000.0, 26000.0, length(q));
    vec2 b = q + (away > 0.0 ? away * 15000.0 * (vec2(cN(q, 137000.0), cN(q.yx + 31000.0, 137000.0)) - 0.5) : vec2(0.0));
    vec4 c = textureLod(uTopTex, b / cTILE, lod);
    if (away > 0.0) {
      vec4 c2 = textureLod(uTopTex, mat2(0.485, 0.364, -0.364, 0.485) * b / cTILE * 1.9 + 0.37, lod + 0.2);
      float pick = smoothstep(0.42, 0.58, cN(q, 83000.0)), big = cN(q + 5000.0, 310000.0) * 0.6 + cN(q, 97000.0) * 0.4;
      c = mix(c, mix(c, c2, pick), away);
      // Thick in places, a scatter of small ones in others, none at all elsewhere.
      float ragged = big + 0.22 * (cN(q, 21000.0) - 0.5);
      c.a = mix(c.a, clamp(c.a * 1.15 - (1.0 - smoothstep(0.42, 0.66, ragged)), 0.0, 1.0), away);
    }
    return c;
  }
  ${FV.CLOUD_DENSITY}
  ${FV.CLOUD_FIELD("uNoise", true)}
${FV.CLOUD_INSIDE("uNoise", true, C.cover, C.cover + C.ramp)}
  float cloudThick(vec3 q, vec2 wind, bool fine) {
    float hN = (q.y - cB) / cT;
    if (hN < 0.0 || hN > 1.0) return 0.0;
    vec2 p = q.xz - wind;
    float k = cloudIn(p, uOff);
    return k <= 0.0 ? 0.0 : cloudDens(vec3(p.x, q.y, p.y), hN, k, fine);
  }
  // The stretch of a line of sight inside the layer, with the ground curving away below it: a point s metres
  // along is d.y s + (level distance)^2 / 2R above where it started. x: enters, y: leaves; y < x: never in it.
  vec2 cloudSpan(float y0, vec3 d) {
    vec2 span;
    float k = dot(d.xz, d.xz) / ${(2 * FV.EARTH).toFixed(1)}, hi = cB + cT;
    // First time down to height y, or up to it.
    #define DOWN(Y, none) ((d.y < 0.0 && d.y * d.y > 4.0 * k * (y0 - (Y))) ? 2.0 * (y0 - (Y)) / (-d.y + sqrt(d.y * d.y - 4.0 * k * (y0 - (Y)))) : none)
    #define UP(Y) (2.0 * ((Y) - y0) / max(1e-7, d.y + sqrt(d.y * d.y + 4.0 * k * ((Y) - y0))))
    if (y0 > hi) { float a = DOWN(hi, -1.0); span = a < 0.0 ? vec2(0.0, -1.0) : vec2(a, DOWN(cB, a + 60000.0)); }
    else if (y0 < cB) span = d.y < -0.03 ? vec2(0.0, -1.0) : vec2(UP(cB), UP(hi));
    else span = vec2(0.0, min(UP(hi), DOWN(cB, 1e9)));
    return span;
  }
  // March it. x: sunlight scattered to the eye, y: sky light, z: distance, each times the cover w.
  vec4 cloudMarch(vec3 ro, vec3 d, float s0, float s1, float seed) {
    float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy + seed * 5.588238, vec2(0.06711056, 0.00583715))));
    float s = s0, clear = s0, trans = 1.0, fine = 0.0, cs = dot(d, uSun), k = dot(d.xz, d.xz) / ${(2 * FV.EARTH).toFixed(1)}, L = s1 - s0;
    float ph = mix(0.75 * 0.6975 / pow(1.3025 - 1.1 * cs, 1.5) + 0.35 * 0.9775 / pow(1.0225 + 0.3 * cs, 1.5), 1.0, 0.45);
    vec3 sum = vec3(0.0);
    vec2 wind = vec2(${C.wind.map(f1).join(", ")}) * uT;
    for (int i = 0; i < 120; i++) {
      // Steps in proportion to the distance, longer through clear air; on meeting a cloud, back up and go on
      // in short ones.
      float ds = min(clamp(s * 0.012, 26.0, 420.0), max(26.0, L / 24.0));
      if (i == 0) s += ds * jit;
      if (s > s1) break;
      vec3 q = ro + d * s; q.y += k * s * s;
      // Empty here and for a long step around (a coarse level of the picture spreads each cloud that far)?
      vec4 c = cloudAt(q.xz, log2(max(1.0, 5.0 * ds / ${f1(C.tile / 2048)})));
      if (c.a < 0.004) { clear = s; s += ds * 2.2; fine = 0.0; continue; }
      float dens = cloudThick(q, wind, s < 60000.0);
      if (dens <= 0.004) { clear = s; s += ds; fine = max(0.0, fine - 1.0); continue; }
      if (fine < 0.5) {
        // Just gone in: halve back to where the surface is, or the steps show as ridges along it.
        float a = clear, b = s;
        for (int j = 0; j < 5; j++) { float m = 0.5 * (a + b); vec3 w = ro + d * m; w.y += k * m * m; if (cloudThick(w, wind, s < 60000.0) > 0.004) b = m; else a = m; }
        fine = 6.0; s = b + ds * 0.3 * jit; continue;
      }
      float st = ds * 0.4; s += st;
      // Light from the sun through the cloud above this point.
      float od = 0.0;
      for (int j = 0; j < 3; j++) { float l = j == 0 ? 45.0 : j == 1 ? 150.0 : 420.0; od += cloudThick(q + uSun * l, wind, false) * (j == 0 ? 80.0 : j == 1 ? 170.0 : 360.0); }
      od *= 0.022;
      float h = clamp((q.y - cB) / cT, 0.0, 1.0), beam = exp(-od) + 0.3 * exp(-od * 0.22), a = (1.0 - exp(-dens * 0.022 * st)) * (1.0 - smoothstep(cNEAR, cFAR, s));
      sum += trans * a * vec3(beam * ph * (0.45 + 0.55 * smoothstep(0.0, 0.5, dens + od)), 0.34 + 0.2 * (1.0 - dens) + 0.5 * smoothstep(0.0, 0.7, h), s);
      trans *= 1.0 - a;
      if (trans < 0.02) break;
    }
    return vec4(sum, 1.0 - trans);
  }`;
};

// The thin layers above the cumulus, flat sheets of noise: puffy patches (altocumulus) at 4.6 km, broken
// bands at 6.9 km and cirrus at 9.8 km. Each comes and goes by region. The sky shader draws the ones over
// the camera; the ones below it are sheets in the scene (FV.cloudVeils), from the same code.
FV.VEILS = [4600, 6900, 9800];
FV.VEIL_GLSL = `
  float vFbm(vec2 p, int oct){
    float s = 0.0, a = 0.5; mat2 R = mat2(0.8, -0.6, 0.6, 0.8);
    for (int i = 0; i < 8; i++) { if (i >= oct) break; s += a * texture2D(uNoise, p).r; p = R * p * 2.07 + 0.31; a *= 0.5; }
    return clamp((s / (1.0 - pow(0.5, float(oct))) - 0.5) * 2.8 + 0.5, 0.0, 1.0); // normalised, contrast-stretched
  }
  // Cover (x) and brightness (y) of layer k at p; sun: direction to the sun, level.
  // Each layer lives in ragged patches of every size (a many-octave mask over a couple of hundred
  // kilometres, so most of the sky has none of it), with its own grain inside them.
  // w: how many metres of the layer one pixel covers. Where that is more than the grain, its average is drawn
  // instead: finer than a pixel, it would only flicker.
  vec2 veil(int k, vec2 p, vec2 sun, float w){
    if (k == 0) { // a field of small puffs, thinning to nothing at its edges
      float m = vFbm(p / 173000.0 + vec2(0.23, 0.71), 8), here = smoothstep(0.56, 0.82, m);
      if (here <= 0.0) return vec2(0.0);
      // (Two grains that never line up, and looser in some parts than others: one alone repeats in rows.)
      mat2 R = mat2(0.36, 0.93, -0.93, 0.36); vec2 q = p + sun * 170.0;
      float u = texture2D(uNoise, p / 31000.0 + 0.8).r, g = smoothstep(0.35, 0.65, texture2D(uNoise, p.yx / 19000.0).r);
      float n = mix(vFbm(p / 4300.0, 5), vFbm(R * p / 7100.0 + 0.2, 5), g), lit = n - mix(vFbm(q / 4300.0, 4), vFbm(R * q / 7100.0 + 0.2, 4), g);
      n += 0.5 * (u - 0.5);
      return vec2(mix(pow(smoothstep(0.72 - 0.36 * here, 1.32 - 0.26 * here, n), 1.3), 0.2 * here, smoothstep(40.0, 420.0, w)) * (0.25 + 0.5 * here), clamp(0.88 + lit * 1.4, 0.6, 1.12));
    }
    if (k == 1) { // a thin grey-white sheet, uneven and see-through
      float m = vFbm(p.yx / 261000.0 + vec2(0.62, 0.17), 8), here = smoothstep(0.58, 0.95, m);
      if (here <= 0.0) return vec2(0.0);
      return vec2(here * (0.12 + 0.5 * mix(smoothstep(0.25, 0.95, vFbm(p / 15000.0 + 0.4, 7)), 0.36, smoothstep(700.0, 4000.0, w))), 0.86);
    }
    // Ice streaks in loose bundles, lying one way here and another way there.
    float m = vFbm(p / 337000.0 + vec2(0.05, 0.44), 7), here = smoothstep(0.5, 0.9, m);
    if (here <= 0.0) return vec2(0.0);
    float a = vFbm(mat2(0.94, -0.34, 0.34, 0.94) * p / vec2(52000.0, 11000.0), 8), b = vFbm(mat2(0.64, 0.77, -0.77, 0.64) * p / vec2(43000.0, 10000.0) + 0.3, 8);
    float n = mix(a, b, smoothstep(0.35, 0.65, texture2D(uNoise, p / 210000.0).r)) * (0.55 + 0.45 * vFbm(p / 8000.0, 5));
    return vec2(mix(smoothstep(0.3, 0.95, n), 0.2, smoothstep(700.0, 4000.0, w)) * 0.34 * here, 0.95);
  }`;

// How far inside a cloud's outline a point is (0 outside, 1 well in), q being its place with the wind's drift
// taken off. Near the range this is the field itself. Further out the field is bent by broad swirls, mixed with
// a turned copy of itself and thinned by region, so its 36 km repeat doesn't show from high up. The dome
// picture, the live march and the shadows on the ground all ask this, so they always agree.
// N: the noise's sampler; needs fvCloudField. e0, e1: the field's values at the outline and well inside.
FV.CLOUD_INSIDE = (N, lod0, e0, e1) => {
  const t = (uv) => (lod0 ? `textureLod(${N}, ${uv}, 0.0).r` : `texture2D(${N}, ${uv}).r`), tile = FV.CLOUD.tile.toFixed(1);
  return `float cIn(vec2 q) { return smoothstep(${e0.toFixed(3)}, ${e1.toFixed(3)}, fvCloudField(q)); }
  float cloudIn(vec2 q, vec2 off) {
    float away = smoothstep(9000.0, 26000.0, length(q)), res = 0.0;
    if (away <= 0.0) res = cIn(q + off);
    else {
    vec2 b = q + away * 15000.0 * (vec2(${t("q / 137000.0")}, ${t("(q.yx + 31000.0) / 137000.0")}) - 0.5);
    float big = ${t("(q + 5000.0) / 310000.0")} * 0.6 + ${t("q / 97000.0")} * 0.4 + 0.22 * (${t("q / 21000.0")} - 0.5), thin = away * (1.0 - smoothstep(0.42, 0.66, big));
    if (thin < 1.0) {
    float k = mix(cIn(b + off), cIn(mat2(0.485, 0.364, -0.364, 0.485) * b * 1.9 + 0.37 * ${tile} + off), away * smoothstep(0.42, 0.58, ${t("q / 83000.0")}));
    res = clamp(k * (1.0 + 0.15 * away) - thin, 0.0, 1.0); }
    }
    return res;
  }`;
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
    const target = (n, type = THREE.UnsignedByteType) => {
      const t = new THREE.WebGLRenderTarget(n, n, { depthBuffer: false, type, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
      t.texture.anisotropy = 8;
      return t;
    };
    const max = renderer.capabilities.maxTextureSize;
    // (Half floats for the domes: the tripod's long lens shows 8-bit steps as contour lines.)
    this.dome = target(Math.min(max, 2560), THREE.HalfFloatType);
    this.far = target(Math.min(max, 2560), THREE.HalfFloatType);
    this.farAt = null; // where the second dome is seen from (THREE.Vector2), null: not needed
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
      uniforms: { uVol: { value: this.vol.texture }, uNoise: { value: this.noiseTex }, uSun: { value: new THREE.Vector3() }, uOff: { value: this.offset }, uAt: { value: new THREE.Vector2() }, uTop: { value: 0 } },
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: `precision highp float; precision highp sampler3D;
        uniform sampler3D uVol; uniform sampler2D uNoise; uniform vec3 uSun; uniform vec2 uOff, uAt; uniform float uTop; varying vec2 vUv;
        const float B = ${C.base.toFixed(1)}, T = ${C.thick.toFixed(1)};
        ${FV.CLOUD_FIELD("uNoise", true)}
        ${FV.CLOUD_INSIDE("uNoise", true, C.cover, C.cover + C.ramp)}
        ${FV.CLOUD_DENSITY}
        float density(vec3 p, bool fine) {
          float hN = (p.y - B) / T;
          if (hN < 0.0 || hN > 1.0) return 0.0;
          float c = uTop > 0.5 ? cIn(p.xz + uOff) : cloudIn(p.xz, uOff); // (the top picture is the plain tile)
          return c <= 0.0 ? 0.0 : cloudDens(p, hN, c, fine);
        }
        float hg(float c, float g) { return (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * c, 1.5); }
        void main() {
          vec3 o, d; float t0, t1;
          if (uTop > 0.5) { o = vec3(vUv.x * ${C.tile.toFixed(1)}, B + T, vUv.y * ${C.tile.toFixed(1)}); d = vec3(0.0, -1.0, 0.0); t0 = 0.0; t1 = T; }
          else {
            vec2 q = vUv * 2.0 - 1.0; float r2 = dot(q, q);
            d = vec3(2.0 * q.x, 1.0 - r2, 2.0 * q.y) / (1.0 + r2);
            if (d.y < 0.015) { gl_FragColor = vec4(0.0); return; }
            o = vec3(uAt.x, 0.0, uAt.y); t0 = B / d.y; t1 = (B + T) / d.y;
          }
          const int NS = 150;
          float dt = min(t1 - t0, 9000.0) / float(NS), jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          float cs = dot(d, uSun), ph = mix(0.75 * hg(cs, 0.55) + 0.35 * hg(cs, -0.15), 1.0, 0.45);
          float trans = 1.0, sun = 0.0, amb = 0.0, high = 0.0;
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
            high += trans * a * hN;
            amb += trans * a * (0.34 + 0.2 * (1.0 - s) + 0.5 * smoothstep(0.0, 0.7, hN));
            trans *= 1.0 - a;
            if (trans < 0.01) break;
          }
          float al = 1.0 - trans;
          gl_FragColor = al > 0.004 ? vec4(sun / al * 0.5, amb / al, high / al, al) : vec4(0.35, 0.8, 0.2, 0.0);
        }`,
    });
    const u = this.mat.uniforms;
    u.uSun.value.copy(sunDir);
    for (const [rt, top, at] of [[this.dome, 0, null], [this.top, 1, null], [this.far, 0, this.farAt]]) {
      if (rt === this.far && !at) continue;
      const n = rt.width, K = 6, edge = (i) => Math.floor((i * n) / K); // whole pixels, or gaps show as lines
      rt.scissorTest = true;
      rt.texture.generateMipmaps = false;
      for (let k = 0; k < K * K; k++) {
        if (k === K * K - 1) rt.texture.generateMipmaps = true;
        const i = k % K, j = Math.floor(k / K);
        rt.scissor.set(edge(i), edge(j), edge(i + 1) - edge(i), edge(j + 1) - edge(j));
        u.uTop.value = top;
        if (at) u.uAt.value.copy(at); else u.uAt.value.set(0, 0);
        this.pass(this.mat, rt);
        if (k % 3 === 2) {
          // (Not setTimeout: in a tab that isn't in front it waits a second each time.)
          await new Promise((ok) => { const c = new MessageChannel(); c.port1.onmessage = ok; c.port2.postMessage(0); });
          if (this.job !== job) return; // a newer bake took over
        }
      }
    }
    this.ready = true;
  }

  // Slide the field so no cloud passes between the sun and the pad for the first three minutes after
  // launch, at either time of day, and the sky straight above the pad is open for the first one (the same
  // field the shader uses, on the CPU).
  clearPad(sunDirs) {
    const { values: d, size: N } = this.noiseTex.userData, C = FV.CLOUD;
    const at = (u, v) => { u -= Math.floor(u); v -= Math.floor(v); return d[Math.min(N - 1, Math.floor((1 - v) * N)) * N + Math.floor(u * N)]; };
    const f = (x, z) => 0.38 * at(x / 18000, z / 18000) + 0.42 * at(z / 12000 + 0.31, x / 12000 + 0.31) + 0.2 * at(x / 4000 + 0.67, z / 4000 + 0.67);
    for (let i = 0; i < 4000; i++) {
      const ox = (i * 2389) % C.tile, oz = (i * 6007) % C.tile;
      let ok = true;
      for (const s of sunDirs) {
        const k = (C.base + 300) / Math.max(s.y, 0.12);
        for (let t = -5; t <= 180 && ok; t += 5) ok = f(s.x * k + ox - C.wind[0] * t, s.z * k + oz - C.wind[1] * t) < C.cover - 0.015;
      }
      for (let t = 0; t <= 60 && ok; t += 10) for (const [dx, dz] of [[0, 0], [500, 0], [-500, 0], [0, 500], [0, -500]]) ok = ok && f(dx + ox - C.wind[0] * t, dz + oz - C.wind[1] * t) < C.cover;
      if (ok) { this.offset.set(ox, oz); return; }
    }
  }
};

// The far cumulus: one look-up in the top picture where the line of sight meets the middle of the layer, with the
// graphics card's own filtering over the stretch of it a pixel covers. Same layout as cloudAt.
FV.CLOUD_FAR = () => {
  const C = FV.CLOUD, f1 = (v) => v.toFixed(1);
  return `
  float cF(vec2 p, float s) { return textureLod(uNoise, p / s, 0.0).r; }
  // x: sunlight, y: sky light, z: distance, each times the cover w (as cloudMarch).
  vec4 cloudFar(vec3 ro, vec3 d) {
    float k = dot(d.xz, d.xz) / ${(2 * FV.EARTH).toFixed(1)}, gap = ro.y - ${f1(C.base + 0.35 * C.thick)}, disc = d.y * d.y - 4.0 * k * gap;
    float s = gap > 0.0 ? (d.y < 0.0 && disc > 0.0 ? 2.0 * gap / (-d.y + sqrt(disc)) : 1e7) : -2.0 * gap / max(1e-6, d.y + sqrt(max(0.0, disc)));
    vec2 q = ro.xz + d.xz * s - vec2(${C.wind.map(f1).join(", ")}) * uT;
    float away = smoothstep(9000.0, 26000.0, length(q));
    vec2 b = q + away * 15000.0 * (vec2(cF(q, 137000.0), cF(q.yx + 31000.0, 137000.0)) - 0.5), dx = dFdx(b) / ${f1(C.tile)}, dy = dFdy(b) / ${f1(C.tile)};
    float show = smoothstep(13000.0, 24000.0, s) * (1.0 - smoothstep(150000.0, 300000.0, s));
    if (show <= 0.0) return vec4(0.0);
    mat2 R = mat2(0.485, 0.364, -0.364, 0.485) * 1.9;
    vec4 c = textureGrad(uTopTex, b / ${f1(C.tile)}, dx, dy), c2 = textureGrad(uTopTex, R * b / ${f1(C.tile)} + 0.37, R * dx, R * dy);
    c = mix(c, c2, away * smoothstep(0.42, 0.58, cF(q, 83000.0)));
    float big = cF(q + 5000.0, 310000.0) * 0.6 + cF(q, 97000.0) * 0.4 + 0.22 * (cF(q, 21000.0) - 0.5);
    // (Thinned as a whole further off: taking the edges away from a filtered picture leaves only outlines.)
    float thin = away * (1.0 - smoothstep(0.42, 0.66, big)), a = mix(clamp(c.a * (1.0 + 0.15 * away) - thin, 0.0, 1.0), c.a * (1.0 - smoothstep(0.3, 0.95, thin)), smoothstep(22000.0, 45000.0, s));
    // Seen from low down, clouds hide more of what is behind them than their outline on the map.
    float slope = max(0.03, abs(d.y + 2.0 * k * s));
    a = (1.0 - pow(1.0 - a * 0.97, 1.0 + 0.12 / slope)) * show;
    return vec4(c.r * 2.0 * (gap > 0.0 ? 0.85 : 0.5), c.g * 0.85, s, 1.0) * a;
  }`;
};

// The cumulus as the camera sees them, for cameras off the ground. Once a frame the whole view is marched into
// a small picture (half the resolution or less), which is then laid over the scene in one go, sky and ground
// alike, at the clouds' own distance, so hills and the rocket stand in front of them. Clouds are soft, so the
// picture is also smoothed as it is laid down, which takes out the grain of the march.
FV.CloudView = class {
  constructor(clouds, uniforms) {
    this.clouds = clouds;
    this.rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    const ray = { uInv: { value: new THREE.Matrix4() }, uCam: { value: new THREE.Vector3() } };
    const vs = "uniform mat4 uInv; varying vec3 vRay; varying vec2 vUv; void main(){ vUv = uv; vec4 p = uInv * vec4(position.xy, 0.5, 1.0); vRay = p.xyz / p.w; gl_Position = vec4(position.xy, 0.0, 1.0); }";
    this.march = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: { ...uniforms, ...ray, uTopTex: { value: clouds.top.texture }, uVol: { value: null }, uOff: { value: clouds.offset }, uPx: { value: 0.001 }, uSeed: { value: 0 } },
      vertexShader: vs,
      fragmentShader: `precision highp sampler3D; uniform sampler3D uVol; uniform sampler2D uTopTex, uNoise; uniform vec3 uSun, uCam; uniform vec2 uOff; uniform float uT, uPx, uSeed; varying vec3 vRay; varying vec2 vUv;
        ${FV.CLOUD_MARCH()}
        void main(){
          vec3 d = normalize(vRay); vec2 s = cloudSpan(uCam.y, d);
          s.y = min(s.y, cFAR);
          gl_FragColor = s.y <= s.x ? vec4(0.0) : cloudMarch(uCam, d, s.x, s.y, uSeed);
        }`,
    });
    this.lay = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, depthTest: true,
      uniforms: { ...uniforms, ...ray, uTopTex: { value: clouds.top.texture }, uVol: { value: null }, uOff: { value: clouds.offset }, uTex: { value: this.rt.texture }, uStep: { value: new THREE.Vector2() }, uK: { value: 0 }, uFC: { value: 1 }, uFwd: { value: new THREE.Vector3() }, uHaze: { value: new THREE.Color() }, uFog: { value: 5e-5 } },
      vertexShader: vs,
      fragmentShader: `uniform sampler2D uTex, uTopTex, uNoise; uniform vec2 uStep; uniform vec3 uCam, uFwd, uCloudSun, uCloudAmb, uHaze, uSun; uniform float uK, uFC, uFog, uT; varying vec3 vRay; varying vec2 vUv;
        ${FV.CLOUD_FAR()}
        ${FV.HAZE_GLSL}
        void main(){
          vec4 c = texture2D(uTex, vUv) * 0.2;
          for (int i = 0; i < 4; i++) { float a = float(i) * 1.5708 + 0.46; c += 0.13 * texture2D(uTex, vUv + uStep * 1.1 * vec2(cos(a), sin(a))); }
          for (int i = 0; i < 4; i++) { float a = float(i) * 1.5708 + 1.25; c += 0.07 * texture2D(uTex, vUv + uStep * 2.2 * vec2(cos(a), sin(a))); }
          vec3 d = normalize(vRay);
          vec4 far4 = cloudFar(uCam, d);
          c += (1.0 - min(1.0, c.a)) * far4;
          if (c.a < 0.004) discard;
          float dist = c.z / c.a, y = d.y * dist;
          float f = uFog * fvHazePath(uCam.y, y, dist), reach = mix(60000.0, 650000.0, smoothstep(2000.0, 12000.0, uCam.y));
          vec3 col = mix(uCloudSun * c.x / c.a + uCloudAmb * c.y / c.a, uHaze, 1.0 - exp(-f * f - 0.85 * dist / reach));
          gl_FragColor = vec4(col, min(1.0, c.a) * uK);
          gl_FragDepth = log2(1.0 + max(1.0, dist * dot(d, uFwd))) * uFC * 0.5; // (as the rest of the scene: logarithmic)
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.lay);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 3; this.mesh.visible = false; this.mesh.userData.noShadow = true;
    this.size = new THREE.Vector2();
  }
  // k: how much of them shows (they take over from the dome picture as the camera climbs).
  draw(camera, k, div, seed, haze, fog) {
    this.mesh.visible = k > 0 && !!this.clouds.ready;
    if (!this.mesh.visible) return;
    const r = this.clouds.r, U = this.march.uniforms, V = this.lay.uniforms;
    r.getDrawingBufferSize(this.size);
    const w = Math.max(2, Math.round(this.size.x / div)), h = Math.max(2, Math.round(this.size.y / div));
    if (this.rt.width !== w || this.rt.height !== h) this.rt.setSize(w, h);
    camera.updateMatrixWorld();
    // Rays as directions from the camera (its position taken out, so nothing is lost to rounding 60 km up).
    const m = U.uInv.value.copy(camera.matrixWorld).setPosition(0, 0, 0).multiply(camera.projectionMatrixInverse);
    void m;
    U.uCam.value.copy(camera.position);
    U.uVol.value = this.clouds.vol.texture;
    U.uPx.value = (camera.fov * Math.PI) / 180 / h;
    U.uSeed.value = seed % 64;
    V.uStep.value.set(1 / w, 1 / h);
    V.uK.value = k; V.uFC.value = 2 / (Math.log(camera.far + 1) / Math.LN2);
    camera.getWorldDirection(V.uFwd.value);
    V.uHaze.value.copy(haze); V.uFog.value = fog;
    this.clouds.pass(this.march, this.rt);
  }
};

// The thin layers when the camera is above them.
FV.cloudVeils = function (uniforms) {
  const C = FV.CLOUD, NR = 50, NA = 80, pos = [], idx = [];
  for (let i = 0; i <= NR; i++) { const r = 450000 * Math.pow(i / NR, 2.4); for (let j = 0; j < NA; j++) { const a = (j / NA) * Math.PI * 2; pos.push(Math.cos(a) * r, -(r * r) / (2 * FV.EARTH), Math.sin(a) * r); } }
  for (let i = 0; i < NR; i++) for (let j = 0; j < NA; j++) { const a = i * NA + j, b = i * NA + ((j + 1) % NA), c = a + NA, d = b + NA; idx.push(a, b, c, b, d, c); }
  const g = new THREE.BufferGeometry(), group = new THREE.Group();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const haze = { value: new THREE.Color() }, fog = { value: 5e-5 };
  FV.VEILS.forEach((y, k) => {
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: { ...uniforms, uFade: { value: 0 }, uHaze: haze, uFog: fog },
      vertexShader: `#include <common>
        #include <logdepthbuf_pars_vertex>
        varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: `#include <common>
        #include <logdepthbuf_pars_fragment>
        uniform sampler2D uNoise; uniform vec3 uCloudSun, uCloudAmb, uHaze, uSun; uniform float uT, uFade, uFog, uPx; varying vec3 vW;
        ${FV.HAZE_GLSL}
        ${FV.VEIL_GLSL}
        void main(){
          #include <logdepthbuf_fragment>
          vec2 c = veil(${k}, vW.xz - vec2(${C.wind.map((v) => v.toFixed(1)).join(", ")}) * uT * ${(1 + k * 0.5).toFixed(1)}, normalize(uSun.xz), distance(vW, cameraPosition) * uPx / max(0.004, abs(vW.y - cameraPosition.y) / distance(vW, cameraPosition)));
          vec3 v = vW - cameraPosition; float dist = length(v), f = uFog * fvHazePath(cameraPosition.y, v.y, dist);
          // Edge-on, a sheet is only a line: let it go.
          float a = c.x * (1.0 - smoothstep(280000.0, 440000.0, length(vW.xz))) * smoothstep(0.004, 0.05, abs(v.y) / dist + length(vW.xz) / ${(2 * FV.EARTH).toFixed(1)}) * uFade;
          if (a < 0.004) discard;
          gl_FragColor = vec4(mix((uCloudSun + uCloudAmb) * c.y, uHaze, 1.0 - (1.0 - 0.8 * (1.0 - exp(-dist / 650000.0))) * exp(-f * f)), a);
          #include <colorspace_fragment>
        }`,
    });
    const mesh = new THREE.Mesh(g, m);
    mesh.position.y = y; mesh.frustumCulled = false; mesh.renderOrder = 3.1 + k * 0.1; mesh.visible = false; mesh.userData.noShadow = true;
    group.add(mesh);
  });
  group.userData = { haze, fog };
  return group;
};
