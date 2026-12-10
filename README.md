# TinyFC flight viewer

## Disclaimer

This repo is vibe-coded -- partially because I thought the final result would be interesting, and partially to see what Claude is capable of in making 3D scenes such as this one. The result is very cool, and I'm going to keep adding new features. I plan to eventually host it on a subdomain on my site for others to upload flight data.

## Introduction

An offline viewer for rocket flight logs from TinyFC (and the old L1 flight computer). It shows a 3D rocket on an altitude axis, oriented by the gyro-integrated attitude, with linked charts, dials, the flight-logic state and pyro decisions on one timeline. It exports MP4 (1080p, or 4K in cinematic mode), GIF or PNG for write-ups, as the full dashboard or as full-frame 3D from the chase or ground camera.

- One HTML page and plain JavaScript; no build step, no framework, no server needed.
- A Python prep step (numpy only) turns a flight folder of CSVs into `flights/<name>.js`, and checks the events against expected values.

> The screenshots below predate the photo-real scene (Poly Haven sky and ground, ground camera); they still show the charts and HUD correctly. To refresh them, export cinematic PNGs and replace the files in `docs/`.

![Boost close-up of the synthetic TinyFC flight: 960 Hz IMU, gyro-integrated tilt and spin](docs/synthetic_boost.png)

![Chase camera on the synthetic flight: pad, thrust, after burnout, chute opening, descent](docs/chase_camera_synthetic.png)

![L1 flight around the ejection shock: 20 Hz samples, the 4 g clip, and the flight logic's "would have fired" marker](docs/l1_ejection.png)

## Run it

1. **Rebuild the bundles,** only after changing data:

   ```powershell
   .\build_all.bat
   ```

   `build_all.bat regen` also re-imports the L1 log and regenerates the synthetic flight. Both scripts use KiCad's Python (`C:\Program Files\KiCad\10.0\bin\python.exe`).
2. **Open `index.html`** in Chrome or Edge (double-click). It works from `file://`.
   - Optional server: `python -m http.server 8765`, then open <http://localhost:8765/>.

**Views are linkable:** `index.html?flight=synthetic&t=0.9&win=boost&cam=wide&speed=0.1&auto=0`.
- `win` is `full`, `20`, `4`, `1`, `boost` or `a,b`.
- `cam` is `chase` (default), `follow`, `ground`, `wide` or `free`; `chase=2` sets the Chase strength.
- `light` is `midday` (default) or `golden`.

**Controls:**

| Action | Control |
|---|---|
| Play or pause | Space or ▶ |
| Step | ← / → (one IMU sample, or 50 ms at 20 Hz). Add Shift for 1 s. |
| Seek | Drag the scrubber, or click on a chart |
| Zoom the charts | Drag on any chart (all charts follow). Double-click to reset. |
| Chart window | Whole flight, Follow 20/4/1 s, or Boost close-up (shows the 960 Hz detail versus 20 Hz) |
| Camera | **Chase (accel)** (default): true scale, and measured acceleration moves the rocket within the frame; drag to orbit. **Follow**: the same, with the rocket fixed in the frame. **Ground (tripod)**: like real launch footage, from a tripod 40 m from the pad at eye height; an operator pans to follow the rocket, zooms out for the boost and in for the coast, apogee and descent, with a little hand-held wobble (`cam=ground`). **Wide**: whole flight, rocket enlarged, with the factor shown. **Free**. |
| Chase strength | 0.5× to 3× (Chase camera only) |
| Speed | 0.05× to 10×. **Auto slow-mo** plays the boost at 0.1×, ejection at 0.15×, apogee and landing at 0.4×, and the descent at 4×. |

## Export

The page re-lays itself out at the output size (1920 × 1080, or 3840 × 2160 for cinematic 4K). It renders each frame at a fixed time step and composites the 3D view, charts and HUD canvases. Nothing is screen-recorded, so frames are exact and the export doesn't depend on your screen size.

| Button | Output |
|---|---|
| **Views** | Tick any of **Dashboard** (the whole layout: 3D view, charts and readouts), **3D chase** and **3D ground** (the 3D view alone, full frame, with that camera). PNG, MP4 and GIF export one file per ticked view, one after another, with `_3d_chase` / `_3d_ground` in the file name. **Readout** adds time, altitude and vertical speed in the corner of full-frame views. Chrome may ask once whether the page may download several files. |
| **PNG frame** | The current moment, at 1080p (or 4K with Cinematic) |
| **MP4** | H.264 through the browser's WebCodecs encoder and `mp4-muxer`, at 30 or 60 fps, 1080p (or 4K with Cinematic). Chrome or Edge only. Encoded at constant quality (quantizer 18 at 1080p, 20 at 4K), so file size follows the content; where the browser does not support that it falls back to a constant 16–60 Mbit/s. (A plain bitrate target is only a ceiling to some hardware encoders: an RTX 5070 delivered 3.3 Mbit/s for a 24 Mbit/s request, which looked like a badly compressed web video.) |
| **Cinematic** | Offline, very high quality, for PNG, MP4 and GIF. Each frame averages 16, 64 or 256 renders, summed in linear HDR. Between them the camera jitters by a sub-pixel (anti-aliasing), time moves across a 180° shutter (motion blur), and optionally the camera moves over a lens aperture focused on the rocket (depth of field). Shadows are drawn once per frame, and ambient occlusion, bloom and the grade run once on the average, so each extra sample costs one plain scene render. Output is 1080p or 4K. Measured: the whole synthetic flight as a 4K dashboard at 64 samples took about 2 minutes on an RTX 5070 laptop at 1× speed, and about 8 minutes with auto slow-mo (about 0.26 s a frame). Full-frame 3D views render more 3D pixels, so expect them to take longer. Make sure the browser is on the discrete GPU (Windows Settings → System → Display → Graphics). |
| **GIF (800 px)** | Up to 20 fps, through `gifenc`. Keep GIFs short: the Boost range at 1× is a good size. |

**Range** is one of: Whole flight, Launch to apogee, Boost, Apogee and ejection, or the current chart zoom. The video uses the current speed and auto slow-mo settings; the line next to the buttons shows how long the video will be.

## Input format (what the TinyFC decoder should write)

Write one folder per flight under `data/`. All values are in SI units.

- **`t_s`** is seconds on one monotonic clock, shared by every file in the folder. Write it with ≥ 6 decimals. Any starting point works: the viewer shows T± from launch.
- **Missing samples are missing rows.** Never interpolate or fill gaps; the viewer shows the real sample times.
- **Empty cells** mean "no value".

### `imu.csv` (required)

```
t_s,ax,ay,az,gx,gy,gz
61.284566,1.0345,-0.4210,9.8402,0.00731,-0.00470,0.00312
```

| Column | Meaning |
|---|---|
| `ax ay az` | Specific force in m/s² (what an accelerometer reads: +9.8 along "up" at rest) |
| `gx gy gz` | Angular rate in rad/s. Omit these three columns when there is no gyro. |

- **Rocket body frame:** +z points to the nose, and x and y are radial, right-handed. **The decoder applies the board-to-rocket axis mapping** from the flight header, so the viewer never needs to know how the board was mounted.
- **Rates:** TinyFC writes its 2 s pre-trigger ring at 120 Hz (means of 8 samples), then 960 Hz. Write the rows exactly like that, with no resampling.

### `baro.csv` (required)

```
t_s,pressure_pa,temp_c
```

or, for an absolute pressure altitude:

```
t_s,alt_m[,temp_c]
```

- **Altitude from pressure:** the build uses the ISA formula, `alt_m = 44330.77 * (1 - (p / 101325) ** 0.190263)`.
- **Ground reference:** the mean altitude from T−5 s to T−0.2 s (TinyFC has 2 s of pad data). Set `ground_alt_m` in `meta.json` to override it.

### `status.csv` (optional, TinyFC status record, 10 Hz)

```
t_s,state,alt_agl_m,batt_v,cont
```

- **`state`:** 0 INIT, 1 PAD, 2 BOOST, 3 COAST, 4 DESCENT, 5 LANDED, 6 SAFE.
- **`alt_agl_m`:** the flight logic's own smoothed AGL.
- **`batt_v` and `cont`** are optional.

### `events.csv` (optional, every flight-logic event as logged)

```
t_s,event,value,gate_driven
61.300,launch,,
69.070,apogee,,
69.070,pyro,50,0
```

- **`event`** is one of: `pad_ready, launch, burnout, apogee, landed, safe, pyro, pyro_retry, gap, reset`.
- **`value`** is the pulse length in ms for pyro events, or the length in seconds for `gap`.
- **`gate_driven`** is 1 if the gate was actually driven, and 0 for "would have fired" (`PYRO_ENABLED` = 0).

### `meta.json` (optional)

All keys are optional:

```json
{
  "id": "flight3", "title": "Flight 3, Cosmic Cargo C6-5", "subtitle": "...",
  "notes": ["..."],
  "rocket": {"diameter_mm": 24.8, "length_mm": 424, "nose_mm": 73, "payload_mm": 81, "coupler_mm": 10,
             "fins": 3, "fin_root_mm": 70, "fin_tip_mm": 35, "fin_span_mm": 45, "fin_sweep_mm": 35},
  "accel_clip_mps2": null, "vz_window_s": 0.25, "ground_alt_m": null,
  "expected": {"apogee_agl_m": [230, 240], "launch_t": [61.2, 61.4]}
}
```

- **`rocket`:** the shape the 3D model is built from. It defaults to the Estes Cosmic Cargo proportions; the fin shape is approximate.
- **`expected`:** windows that `build.py` checks and prints as PASS/FAIL. The viewer shows the count at the bottom right; hover over it for details. The keys are:
  - data checks: `launch_t, burnout_t, apogee_t, apogee_agl_m, shock_t, shock_mps2, landing_t, ground_alt_m, descent_rate_mps`;
  - flight-logic checks: `fl_launch_t, fl_burnout_t, fl_apogee_t, fl_pyro_t, fl_landed_t`.

## What is measured and what is derived

The on-screen labels are kept short; this table is the reference for what each value is.

**Rendering.** Lighting comes from a real sky photograph (image-based lighting). Its sun was measured, painted out of the photo, and is drawn as a real light with an 8k shadow map over the pad area, at the photo's measured sun-to-sky balance. The scene renders in linear HDR with 4× MSAA on top of 2× supersampling, then runs ambient occlusion (GTAO), bloom, a light grade (vignette, grain), neutral tone mapping and a final dither, so smooth gradients like the sky don't band in 8-bit output or video. The visible sky is the photo averaged into a smooth half-float map (the 8-bit JPEG showed blocks and bands through a long lens). Photo textures fade to their average colour with distance, and distant slopes get procedural relief, so nothing repeats visibly when zoomed in. When playback is paused and nothing changes, the view keeps refining for about a second (jittered sub-renders averaged, as in cinematic export), then stops drawing.

**Scenery.** The 3D view is set in a generic high desert in the spirit of FAR in the Mojave (`viewer/env.js`): photo-textured ground (blended at two scales so it doesn't visibly tile), stony patches, a cracked dry lakebed, 3D mountain ranges with photo rock, creosote bushes built from leaf cards (detailed to 450 m, simpler to 3.5 km, then drawn into the ground shader as scattered dark scrub that stays crisp at any zoom), dry grass, Joshua trees and boulders, scattered cumulus and thin cirrus (procedural, so they stay sharp through the ground camera's long lens), and a club-launch site (pads with rods and a rail, a bunker with a blast wall, canopies, crew-cab pickups (built in code: arch cut-outs, six-spoke wheels with tread, rounded crowned roof, desert dust fading up the body), cones, a windsock, a tower and a power line). The **Light** menu switches between midday and golden hour. It is decoration from a fixed seed, not a map of any real site. Sideways motion is an IMU estimate (see "Horizontal position" below). Its 3D altitude is the baro altitude held at 0 on the pad and, in flight, smoothed by a local quadratic fit with Gaussian weights (σ 0.12 s around the boost, 0.45 s elsewhere). That keeps the real position, speed and acceleration with no lag, and removes the ±0.3 m baro noise that otherwise makes the rocket jitter, especially through the ground camera's long lens. Charts and readouts show the raw baro.

**Rocket effects are decoration timed from measured events.** Heat shimmer ripples the image behind the flame while the motor burns. After landing the chute lies crumpled on the ground. The smoke trail drifts, shears and spreads in the made-up wind over 10–20 s. The flame (with shock diamonds and sparks) shows while axial acceleration says the motor is burning, and its length follows thrust. Smoke is emitted along the rocket's path through the burn, then a thin delay-charge trail until the ejection shock, then an ejection puff. It drifts with a fixed, made-up 3 m/s wind. At the measured ejection shock the nose cone comes off and a chute inflates on a shock cord; at landing they settle on the ground. Nothing measures the chute or the wind.

**Depth.** The view spans 1 cm (the rocket up close) to about 10 km (the ranges), so the renderer uses a logarithmic depth buffer. With a normal one, scrub and props blinked out during the ascent.

| Quantity | Source |
|---|---|
| **Altitude** | Barometer, as pressure altitude minus the pad mean |
| **Vertical speed** | *Derived:* the slope of a straight-line fit to baro AGL over ±0.25 s (±0.5 s for the 20 Hz L1 log) |
| **Acceleration** | IMU: axial (body z) and total magnitude. The L1 log clips at ±4 g; red dashed lines mark the clip. |
| **Attitude** | *Derived:* the gyro is integrated as quaternions from the pad attitude (gravity averaged over T−2 to T−0.2 s), after removing the gyro bias measured over the same window. **Roll about the rocket axis and heading are relative, not absolute, and drift over time.** There is no magnetometer. |
| **Chase camera motion** | *Effect, not position.* The IMU is rotated into the world frame by the gyro attitude, and the pad reading (gravity plus bias) is subtracted. The result drives two damped springs: a 1 Hz one for thrust and drag, and a 4 Hz one so short shocks (ejection, chute opening, landing) snap. The input is averaged over 1/60 s, which keeps a shock's velocity change but cancels motor vibration. The output is compressed logarithmically, never capped: the flight's largest offset (any direction) maps to the frame edge (0.24 m up, 0.22 m down, 0.28 m sideways), and smaller kicks still show, so the ignition spike, the sustained burn and burnout all look different. It is never integrated into a position, so it can't drift. **Without a gyro** (L1), the axial reading is assumed vertical: vertical only, faded out after apogee. |
| **Horizontal position** | **Not measured** (no GPS, no magnetometer). **Estimated** for flights with a gyro, by dead reckoning: the IMU reading is rotated to the world frame by the gyro attitude, the pad reading (gravity plus bias) is subtracted, and the result is integrated twice from first motion to the ejection shock. After that the chute swings and the estimate would only drift, so the position is held and the rocket descends vertically from there. The compass direction is unknown (no magnetometer): the path is right relative to the pad, but its bearing in the scene is arbitrary. On the synthetic flight, checked against the simulator's true path (`tools/synthetic_truth.py`): 67.0 m sideways at ejection against 70.6 m true, path shape within 3.7 m throughout once the bearing is matched; the same integration done vertically ends 2.1 m from the baro altitude. The real flight drifted another 10 m under the chute, which the viewer doesn't show. No on-screen label marks it as an estimate (the user's choice). Without a gyro (L1) the rocket stays on the vertical axis. The decorative wind blows back along the path, since a rocket weathercocks into the wind. |
| **Events** | **Flight logic** (solid lines): what the board decided. **Data** (dashed lines): launch and burnout from the accel, the baro peak, the largest shock after apogee (usually ejection), and touchdown from the baro. |

## The included flights

- **`l1`** (`data/l1`): the old flight computer's L1 flight (March 2026), imported by `prep/import_l1.py`.
  - The log's clock resets 3 times; the importer uses the last segment, which holds the flight.
  - It drops the 1567.78 m baro glitch on the first row after the reset.
  - It maps Accel_Y to body z, and ignores the GPS columns on purpose.
  - It runs the TinyFC flight logic on the log through the prebuilt `firmware\test\build\replay.exe` in the TinyFC project. The replay's results become `status.csv` and `events.csv`; its pyro events are marked "would have fired".
- **`synthetic`** (`data/synthetic`): **not real data.** `prep/make_synthetic.py` simulates a Cosmic Cargo on a C6-5 so the gyro and attitude features can be built before TinyFC flies:
  - flight: a 6-DOF ascent with weathercocking into wind and fin-cant roll; ejection 1 s after apogee; a damped swing under the chute; it lands and falls over;
  - sensors: 960 Hz IMU and 100 Hz baro modelled with their noise, bias and quantisation, plus motor vibration;
  - flight logic: the real TinyFC flight logic, through `replay.exe`.

  With the same seed it produces the same files. The gyro-integrated tilt matches the simulation truth to within 1°.

### Validation against the known L1 events

`build.py` output, 14/14 checks pass:

| Event | Known | Viewer (data) | Flight logic (replay) |
|---|---|---|---|
| Launch | about 929.8 s | 929.777 s | 929.78 s |
| Burnout | about 931.4 s | 931.452 s | 931.45 s |
| Apogee | 514.5 m AGL at 940.3–940.4 s | 514.6 m at 940.343 s | 941.15 s (pyro: would have fired, 50 ms) |
| Ejection shock | −35.8 m/s² at 943.7 s | −35.84 m/s² at 943.723 s | no state change |
| Landing | about 974 s | 973.70 s (baro reaches the ground) | 979.51 s (LANDED rule) |
| Ground | about 126.9 m | 126.87 m | |
| Descent rate | about 16 m/s | 16.1 m/s | |

## Files

Status, a code map for the 3D view, testing tips and the idea backlog are in [`docs/STATUS.md`](docs/STATUS.md).

| Path | Contents |
|---|---|
| `index.html`, `viewer/` | The page:<br>`core.js`: data, lookups, timeline<br>`scene.js`: 3D view<br>`charts.js`: uPlot charts<br>`hud.js`: dials and header<br>`export.js`: export<br>`app.js`: wiring |
| `vendor/` | three.js r187 with OrbitControls, uPlot 1.6.32, mp4-muxer 5.2.2 and gifenc 1.0.3, all MIT-licensed (licences included). `tools/vendor.py` rewrites the ES modules as classic scripts, because Chrome won't load modules from `file://`. To update: `npm pack three uplot mp4-muxer gifenc`, extract each package, then `python tools/vendor.py <dir>`. `three-post.js` holds three.js's post-processing add-ons (`python tools/vendor.py --post <extracted three dir>`); its GTAO is patched to read the logarithmic depth buffer. |
| `vendor/fonts.css` | Geist Mono and Roboto (SIL OFL 1.1; licences and the source `.woff2` files in `vendor/fonts/`), the fonts of wilsonharper.net, so the viewer and its exports match the site. Embedded as data URLs, because Chrome won't load font files from `file://`. Rebuild with `python tools/make_fonts.py`. The UI colours also come from the site's dark theme: background `#1c1c1d`, cards `#212529`, dividers `#424246`, accent `#2698ba`. |
| `vendor/polyhaven.js` | Poly Haven photos (CC0, polyhaven.com): ground textures `gravelly_sand`, `dry_ground_rocks`, `dry_ground_01`, rock `dry_riverbed_rock`, skies `kloofendal_43d_clear_puresky` (Midday) and `qwantani_late_afternoon_puresky` (Golden hour). Embedded as data URLs, because WebGL can't read image files from `file://`. Rebuild with `python tools/make_assets.py <folder with the downloaded *_2k.jpg and *_4k.hdr>`, which resizes the textures and measures and removes the sun from each sky. |
| `prep/` | `build.py` (CSV folder → bundle, with validation), `import_l1.py`, `make_synthetic.py` |
| `data/` | Flight folders in the format above |
| `flights/` | Generated bundles: base64-packed arrays with times relative to launch. Don't edit them; run `build_all.bat`. |
