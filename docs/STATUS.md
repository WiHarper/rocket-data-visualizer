# Status and notes (2026-12-09)

Where the viewer stands, how the 3D side is put together, how to test it, and what's next.
Nothing in the repo is committed yet (only the initial commit exists).

## Ground rules (from the start of the project)

- **Horizontal position is an estimate.** There is no GPS. Since 2026-12-09 the rocket moves
  sideways along an IMU dead-reckoning estimate (launch to ejection, then held), at the user's
  request and without an on-screen label; the README says it is an estimate and how good it is.
  Vertical position is always the measured baro altitude. Without a gyro (L1), vertical only.
- Flame, smoke, nose separation, chute, wind and shimmer are **decoration timed from measured
  events** (burnout, ejection shock, landing). The README says so.
- Offline single page: classic `<script>` tags, works from `file://`, no build step.
- Use KiCad's Python (`C:\Program Files\KiCad\10.0\bin\python.exe`) for scripts. The flight computer's
  KiCad project folder is read-only.

## How the 3D view works (map of the code)

| File | What it does |
|---|---|
| `viewer/core.js` | Data prep. `computeTrack` / `trackAt`: sideways estimate (IMU dead reckoning to the ejection shock, then held). `baro.aglView` is the altitude used only for 3D placement: 0 on the pad, a Gaussian-weighted local quadratic fit in flight (σ 0.12 s around the boost, 0.45 s elsewhere), pinned to the ground after landing. Chase-camera offsets (`computeChase`, log-compressed). |
| `viewer/env.js` | Scenery: height field, photo-textured ground (`patch()` injects GLSL into `MeshStandardMaterial`), rocks, creosote (leaf cards), grass, Joshua trees, launch site props, sky photo and image-based lighting, `PRESETS` (Midday, Golden hour). Instances are split into cells (`chunked`) so camera and shadow passes cull them. |
| `viewer/scene.js` | Renderer (logarithmic depth buffer), sun light and shadows, post chain (`buildPost`: RenderPass → GTAO → bloom → heat shimmer → grade → OutputPass), rocket, flame, smoke and sparks particles, chute, cameras (chase, follow, ground tripod, wide, free). |
| `viewer/cinematic.js` | Accumulated rendering: jitter, shutter and lens samples summed in linear HDR; shadows once per frame; post once on the average. Used for cinematic export and for the paused view refining itself. |
| `viewer/export.js` | PNG, MP4 (WebCodecs + mp4-muxer) and GIF; export views (dashboard, 3D chase, 3D ground) with the optional corner readout. |
| `vendor/polyhaven.js` | Poly Haven textures and skies (CC0) as data URLs. Built by `tools/make_assets.py`, which also measures each sky's sun and paints it out. |
| `vendor/three-post.js` | three.js post-processing add-ons, from the same r187 package. Built by `tools/vendor.py --post`. GTAO is patched to read the logarithmic depth buffer: it gets view distance directly from it. Converting back to perspective depth loses precision and stripes the AO. |

## Testing

- **Use the Claude app's browser pane or your own Chrome**, with the dev server
  (`python -m http.server 8765`). Since the photo-real scene, headless Chrome with SwiftShader (CPU)
  can't finish even one frame in minutes.
- Handy checks in the page console: `app.render()`, `new FV.Cinematic(app.scene).render(app, t, 1/30, {spp: 16, blur: true})`,
  and `document.getElementById("c3d").toDataURL()` to grab frames.
- Jitter check used for the tripod fix: project the rocket to the screen at 60 fps and take the RMS
  of the second difference of its screen y (thousandths of frame height). It's now 0.02 in the coast
  and 0.01 under the chute on the synthetic flight (it was 5.2 and 2.3).
- After editing JS, the browser may serve the old file: `fetch(src, {cache: "reload"})` each
  changed script, then reload.

## Performance notes

- Pane (AMD Radeon 860M iGPU, small preview, 816x979 px): about 16 ms per live frame in chase view (denser plants since the first measurement of 10 ms), 6 ms in the tripod view; cinematic
  64 samples took 0.33 s (1.5 s before the rewrite, with a lighter scene).
- RTX 5070 laptop (user's Chrome): whole synthetic flight as a 4K cinematic dashboard at 64 samples took
  about 2 minutes at 1×, about 8 minutes with auto slow-mo.

## Telephoto pitfalls (ground camera zooms to 1-3 degrees)

Anything that repeats or is low resolution shows up through the long lens: the 8-bit sky JPEG (now a
smoothed half-float map plus procedural clouds), tiling photo textures (now faded to average colour past
~150 m), projection seams on slopes (now blended triplanar), and sparse instancing (now procedural scrub).
Test with a forced long lens: override `app.scene.groundCamAt` to return a fixed position, aim and fov.

## Known issues and loose ends

- `docs/` screenshots predate the photo-real scene.
- Ground camera: the zoom takes about a second to tighten after burnout, so the rocket is small
  for a moment (an operator-like lag; `wf` in `buildGroundCam`).
- Heat shimmer has only been checked at the pane's small size.
- The landed nose cone and rocket lie at fixed offsets beside the pad; the crumpled chute too.
- Chrome may ask once to allow multiple downloads when exporting several views.

## Sideways estimate validation

`python tools/synthetic_truth.py` writes `data/synthetic/truth_track.csv` (the simulator's true path).
In the page console, compare it with `FV.trackAt(app.F, t)` after a best-fit rotation (the bearing is
unknown). Result on 2026-12-09: 67.0 m estimated against 70.6 m true at ejection, path within 3.7 m.

## Ideas not done yet

1. **Data overlay for full-frame views:** thin altitude, speed and roll-rate graphs along the bottom
   edge, so the 3D video also shows what was measured. (Recommended next.)
2. **Flight comparison:** a second flight drawn faintly on every chart, lined up at launch.
3. **Scale cues:** a person at the pad with the launch controller.
4. **Sensor-health strip:** gaps, clipped samples and gyro saturation marked on the timeline.
5. **Prep script parity:** `prep/build.py` lacks the importer's p/q/r gyro names, separate ejection and
   chute opening, touchdown-jolt landing, fin tab column and 5 s trim. (`tools/save_flight.js` uses
   the browser importer, so saved flights don't need it.)
