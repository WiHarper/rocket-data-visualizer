# Burnout

## Disclaimer

This repo is vibe-coded -- partially because I thought the final result would be interesting, and partially to see what Claude is capable of in making 3D scenes such as this one. The result is very cool, and I'm going to keep adding new features. I plan to eventually host it on a subdomain on my site for others to upload flight data.

## Introduction

**Burnout** is a viewer for model rocket flight logs. It shows a 3D rocket on an altitude axis, oriented by the gyro-integrated attitude, with linked charts (including roll), a readout strip, the flight-logic state and pyro decisions on one timeline, and sound driven by the data. It exports MP4 (1080p, or 4K in cinematic mode) or PNG for write-ups, as the full dashboard, as full-frame 3D from the chase, tripod or onboard camera, or as a highlight reel. The page opens on a synthetic flight; **Load data** shows your own log. "Burnout" is the program's name, shown as a fixed wordmark at the top left; the flight's name sits beside it (a loaded log's file name, tidied: `flight_03.csv` becomes "flight 03") and is used in the tab title and export file names.

- One HTML page and plain JavaScript; no build step, no framework, no server needed. The same files run from `file://` and as the website at <https://burnout.wilsonharper.net/> (Cloudflare Pages, see "Hosting").
- **Load data** shows your own log in the browser: CSV files are read in the page and never uploaded (see "Loading your own data").
- A Python prep step (numpy only) turns a flight folder of CSVs into `flights/<name>.js` for the built-in flights, and checks the events against expected values.

> The screenshots below predate the photo-real scene (Poly Haven sky and ground, ground camera); they still show the charts and HUD correctly. To refresh them, export cinematic PNGs and replace the files in `docs/`.

![Boost close-up of the synthetic flight: 960 Hz IMU, gyro-integrated tilt and spin](docs/synthetic_boost.png)

![Chase camera on the synthetic flight: pad, thrust, after burnout, chute opening, descent](docs/chase_camera_synthetic.png)


## Run it

1. **Rebuild the bundles,** only after changing data:

   ```powershell
   .\build_all.bat
   ```

   `build_all.bat regen` also regenerates the synthetic flight data. Both scripts use KiCad's Python (`C:\Program Files\KiCad\10.0\bin\python.exe`).
2. **Open `index.html`** in Chrome or Edge (double-click). It works from `file://`.
   - Optional server: `python tools/serve.py`, then open <http://localhost:8765/>. It tells the browser not to reuse old copies of the files; with a plain `python -m http.server` a browser can keep a stale script after an edit and fail to start (a hard refresh, Ctrl+F5, fixes that).

**Views are linkable:** `index.html?flight=synthetic&t=0.9&win=boost&cam=ground&speed=0.1&auto=1`. Links are written by hand (there is no copy-link button); your own loaded data can't be linked, since it stays in the browser.
- `flight` is `synthetic` (the default) or `stabilized` (the Dec 5 roll control test). Saved flights aren't listed on the page; only a link opens them. To save another: `node tools/save_flight.js <log.csv> <id> --title "..." --rocket tabs` (optionally `--events times.json`, hand-set event times as the Events panel stores them). It runs the same importer as Load data and writes `flights/<id>.js`.
- `win` is `full`, `20`, `4`, `1`, `boost` or `a,b`.
- `cam` is `highlights` (default), `chase`, `ground` (tripod) or `onboard`; `chase=2` sets the Chase strength.
- `rocket` is `classic`, `delta` or `tabs` (only when it differs from the flight's own).
- `auto=1` turns on Auto slow-mo (off by default).
- `light` is `golden` (default) or `midday`.

**Layout.** The viewer is one full-window app: the 3D view and charts, and one control bar at the bottom. The Burnout wordmark (the site's icon and the name in blue), the flight's name, **Load data** and the clock sit over the top of the 3D view, with the running maximum altitude, speed and acceleration below the name; a strip along the bottom of the 3D view shows altitude, vertical speed, tilt, axial acceleration and spin, each with a bar in its chart colour. These overlays stay dark in both themes. The stage fills the window: in a landscape window it widens (the 3D view gets 60% of the extra width), and in a tall window (narrower than 5:4) the 3D view sits above the charts. Exports always use the fixed 16:9 layout. The canvases follow pinch-zoom: they re-render at the zoomed resolution (up to 4 device pixels per CSS pixel; the 3D view up to 3), so text and lines stay sharp instead of being stretched.

**Light and dark.** Settings → Theme is System (the default, following the OS), Light or Dark; `T` switches between light and dark. The choice is remembered. The charts, panels and bar switch; the 3D scene and the overlays on it stay the same in both, and in light mode the chart lines are darkened so they read on white. Exports use the current theme for the charts.

**Controls.** The bar has play, the scrubber with clickable event marks (Launch, Burnout, Apogee, Ejection, Landing; a label that would overlap its neighbour shows on hover), the speed toggle (0.25x to 5x), the camera toggle (Highlights / Chase / Tripod / Onboard), then the mute button (a speaker), Events, Export, Settings, About, `?` (keys) and fullscreen. **Settings** holds Auto slow-mo, Chase strength, Rocket, Time of day (Golden hour by default, or Midday), Theme and 3D quality; **Events** the event times (below); **Export** the export options; **Help** (or `?`) the keys; **About** the notes for the current flight and the credits. In fullscreen (`F`) the stage takes the whole screen and the bar floats over it, fading after 2.5 s without mouse movement.

| Action | Control |
|---|---|
| Play or pause | Space or ▶ |
| Jump to an event | Click its mark above the scrubber |
| Camera | `C` cycles Highlights / Chase / Tripod / Onboard |
| Whole flight on the charts | `W` |
| Fullscreen | `F` |
| Light or dark | `T` |
| Step | ← / → (one IMU sample, or 50 ms at 20 Hz). Add Shift for 1 s. |
| Seek | Drag the scrubber, or click on a chart |
| Values | Hover over any chart: each chart shows a dot on its lines and their values at that moment (the nearest logged sample); the hovered one also shows the time. |
| Range stats | Drag across any chart: the stretch stays highlighted on every chart, and a box where you let go lists the min, max and mean of every line over it, and its duration. **Zoom to this** zooms all charts to it; ×, Esc or a double-click closes it. |
| Chart window | **Zoom to this** in the range box; double-click or `W` for the whole flight. A link can also set `win=boost` (the boost close-up, showing the 960 Hz detail versus 20 Hz) or a follow window such as `win=4`. |
| Camera | **Highlights** (default): cuts between the other three at the key moments, in real time (pad in chase, liftoff from the tripod, the boost onboard, the coast in chase, apogee from the tripod, the ejection in chase, a few seconds onboard under the chute, the descent from the tripod, the landing in chase); Auto slow-mo and the speed toggle work with it as with any camera. A dashboard export with it cuts the same way. **Chase**: true scale, and measured acceleration moves the rocket within the frame; drag to orbit, scroll to zoom. **Tripod**: like real launch footage, from a tripod 40 m from the pad at eye height; an operator pans to follow the rocket, zooms out for the boost and in for the coast, apogee and descent, with a little hand-held wobble (`cam=ground`). **Onboard**: a camera pod on the avionics bay, between two fins' lines, looking aft down the body to the fins and tabs; it moves with the IMU data, also after separation (`cam=onboard`). |
| Rocket | Settings → Rocket: three airframes, **Trapezoid fins** about 2 ft tall on a rod pad, the other two about 4 ft (54 mm) on a half-again bigger pad with a 2.4 m 1515 rail, rail buttons, a motor retainer and an aluminium nose tip; fins 1.5 cm thick on the 4 ft rockets (9 mm on the 2 ft one), airfoil-shaped (rounded leading edge, thickest 40% back, tapered trailing edge), weathered paint, with fillets; open tubes with bulkheads and eyebolts inside, seen at separation: **Trapezoid fins** (white and blue), **Clipped delta fins** (navy and silver) and **Fins with roll tabs** (white and blue; fins a rectangle with a triangular leading edge, a white tab set into each trailing edge, turning with the log's commanded tab angle; at 0° without one). The avionics ride in the upper section under the nose: after separation that section follows the data and the booster hangs below it on the shock cord. |
| Event times | **Events**: the detected time of launch, burnout, apogee, ejection, chute open and landing, and a box for each to type your own (seconds after launch). Your times replace the detected ones everywhere: marks, charts, sound, the animation, slow-mo and export ranges. A new launch time moves T0. × resets one, **Reset all** all of them. Remembered per flight in the browser. |
| Chase strength | 0.5× to 3× (Chase camera only) |
| Speed | 0.25x to 5x (a link can set any speed, e.g. `speed=0.1`). **Auto slow-mo** (off by default, in Settings) plays the boost at 0.1×, ejection at 0.15×, apogee and landing at 0.4×, and the descent at 4×. |
| Quality | **Auto** (default), High, Medium or Low, for the live 3D view only; exports always render at High. High renders at up to 2× the screen resolution with ambient occlusion and an 8k shadow map; Medium at screen resolution without ambient occlusion and a 4k shadow map; Low, for integrated graphics, at 0.5–0.7× screen resolution with 0–2× MSAA, no bloom, a 1–2k shadow map, no grass and no plant shadows (and at the lowest step, no distant scrub). Auto times a few frames once the scenery is loaded (and again after a window resize) to pick a start level, then, while playing, steps down when frames drop under 40 fps or when more than 7% of the time is lost to hitches in two of three 1.5 s windows (one hitch alone is forgiven), and up while they keep pace with the display and a timed frame shows the next level would fit. If a step down doesn't help (the limit is the CPU or the display, not the 3D), it undoes it and stops adjusting. All shaders are compiled behind the loading screen, so nothing stalls the first time it appears in flight. If everything is very slow in one browser, check that its graphics acceleration is on. The choice is remembered in the browser. |

**Phones** get a notice instead of the viewer (it needs a large screen and a desktop GPU), with a "Try anyway" button. The notice stops the page before the 3D scenery downloads.

## Export

The page re-lays itself out at the output size (1920 × 1080, or 3840 × 2160 for cinematic 4K). It renders each frame at a fixed time step and composites the 3D view, charts and HUD canvases. Nothing is screen-recorded, so frames are exact and the export doesn't depend on your screen size.

| Button | Output |
|---|---|
| **Shot** | Any of **Dashboard** (the whole layout: 3D view, charts and readouts), **3D chase**, **3D tripod** and **3D onboard** (the 3D view alone, full frame, with that camera; `_3d_chase` / `_3d_tripod` / `_3d_onboard` in the file name), each toggled on or off (at least one stays on). One export makes one file per shot, one after another; Chrome may ask once to allow multiple downloads. For the 3D shots, a checkbox adds time, altitude and vertical speed in the corner. |
| **Highlight reel** | One MP4 of the whole flight, full frame, cutting between the cameras: the pad (chase), liftoff from the tripod at 0.2×, the boost onboard at 0.3×, the coast in chase, apogee from the tripod, the ejection in chase at 0.3×, the first seconds under the chute onboard, the descent from the tripod sped up to about 4 s, and the landing in chase. Uses Frame rate, Sound and Quality; the sound is heard from the tripod in its shots. About 30–40 s of video. |
| **PNG frame** | The current moment, at 1080p (or 4K with Cinematic) |
| **MP4** | H.264 through the browser's WebCodecs encoder and `mp4-muxer`, at 30 or 60 fps, 1080p (or 4K with Cinematic), with sound (see "Sound"; **Sound** unticked for a silent video). Encoded at constant quality (quantizer 18 at 1080p, 20 at 4K), so file size follows the content; where the browser does not support that it falls back to a constant 16–60 Mbit/s. (A plain bitrate target is only a ceiling to some hardware encoders: an RTX 5070 delivered 3.3 Mbit/s for a 24 Mbit/s request, which looked like a badly compressed web video.) |
| **Quality** | **Standard** renders like the live view (at the top quality level), 1080p. **Cinematic** is offline and much slower, and renders a heavier scene that is never shown live, loaded on the first cinematic export (about 65 MB, `vendor/hd/`): 4K ground and rock photos; 3D ground near the camera (parallax occlusion mapping from Poly Haven height maps, with pebbles shading each other towards the sun) plus real pebbles and small weeds around the pad and tripod; terrain reaching 25 km with 40% less haze; about three times the bushes, grass, rocks and Joshua trees; cloud shadows drifting across the desert (placed so the pad stays in sun); sky light with real shadows (each sample lights the scene from another part of the sky with its own shadow map, which replaces 70% of the image-based light, so everything gets soft, grounded shading); soft sun shadows over 200 m from a 12k map; the smoke casting soft, see-through shadows (each sample keeps a random share of each puff in the shadow pass, in proportion to its opacity); the motor flame casting shadows at ignition; finer ambient occlusion; and faint sun shafts. **Samples**: each frame averages 16 (default) or 64 renders, with the camera jittered by a sub-pixel between them; 64 is cleaner and four times slower. No motion blur or depth of field. Output is 1080p or 4K. Make sure the browser is on the discrete GPU (Windows Settings → System → Display → Graphics). |

MP4 is written the same way in every browser: the encoder is asked for Annex B H.264, the MP4 header (avcC) is built from the stream's SPS/PPS (or the encoder's description, where Firefox puts them), and B-frames (Firefox's software encoder always uses them) are stored with composition offsets, the reorder depth measured by a short probe encode first. Checked in Chrome and in Firefox 162 (headless). The soundtrack is rendered offline (an `OfflineAudioContext` stepped once per video frame, so it follows slow-mo and the camera) and encoded as Opus, 48 kHz stereo, 160 kbit/s; Opus in MP4 plays in browsers, VLC and most editors, though not in older QuickTime. Without WebCodecs audio encoding the video is silent.

**Range** is one of: Whole flight, Launch to apogee, Boost, Apogee and ejection, or the current chart zoom. The video uses the current speed and auto slow-mo settings; the line next to the buttons shows how long the video will be.

## Sound

Synthesized in the page with Web Audio (no sound files), on by default after the first click or key press; the speaker button in the bar or `M` mutes it (remembered; exports keep their own Sound setting). A quiet wind plays all the time. While playing: a motor roar and rumble while the accelerometer says the motor burns, loud and bright with the measured axial thrust; an ignition burst at launch; an air rush that grows with vertical speed and wobbles at the measured spin rate; a black-powder charge (crack, boom, the tube ringing, an echo) when the flight logic fires a pyro channel, played at the visible ejection when the two are within a second of each other, and carrying further than the other sounds; a pop and thump at the ejection shock; chute flutter on the way down; a thud at landing. Every flight-logic state change gives the same short piezo beep, and after landing a recovery beeper repeats every 2 s of flight time. Event sounds fire only when playback crosses them, not on a seek; a hidden tab is silent.

From the **Tripod** camera, sound travels: everything from the rocket arrives distance / 343 m/s late (about 0.1 s at the pad, nearly a second at apogee), quieter and duller with range. MP4 exports carry the same sound (see "Export").

## Loading your own data

**Load your data** (in the header, or drop files anywhere on the page) opens a dialog that reads CSV files in the browser; nothing is uploaded. It accepts one combined log or separate files, with any delimiter (comma, semicolon, tab), preamble lines and comments before the header, and quoted fields. Logs of any size up to 4 GB are read as a stream (never held as text), and the flight is cut to 5 s before launch through 5 s after landing. It guesses which columns are time, accelerometer, gyro, altitude or pressure, fin tab angle (`tab`, `servo`, `canard`, `deflection`; degrees or radians: the commanded roll-control angle, shown on the roll chart and driving the tab rocket's tabs), flight state and events from common spellings (`Time_ms`, `Accel X (g)`, `gyro_z`, `Altitude (ft)`, `pressure_hpa`, ...), and the units from the header or the data:

| Quantity | Units | Guessed from |
|---|---|---|
| Time | s, ms, µs | the header, else the unit that gives a sensible sample interval and log length |
| Acceleration | g, m/s² | the header, else the typical magnitude (about 1 → g, about 9.8 → m/s²) |
| Gyro | deg/s, rad/s | the header, else the size of the rates |
| Altitude | m, ft | the header |
| Pressure | Pa, hPa/mbar, kPa, psi, inHg | the header, else the magnitude; converted with the ISA formula |

The dialog shows a short summary of what it found (time, altitude, acceleration, gyro) and a **Show flight** button; **Adjust columns** opens every guess as a menu, for the cases it got wrong. The rocket axis is the accelerometer axis that carried the boost (its sign makes the thrust positive), remapped right-handed to body z; it can be set by hand. A single accelerometer column is taken as the rocket axis. Without an accelerometer, acceleration is derived from the altitude (rough, and noted as such). The build is `prep/build.py` ported to JavaScript (`viewer/import.js`): same launch rule, ground reference, vertical speed fit, event detection and gyro attitude; on both included flights it reproduces the Python statistics to rounding error. On top of that it handles logger clock resets (keeps the segment with the flight), drops single-sample altitude glitches, and keeps only 5 s before launch through 5 s after landing (after the touchdown jolt, when it finds one). Anything unusual it did (a clock reset, a skipped reading, the rocket axis it picked) is listed briefly under About → This flight. Tested on the raw L1 `FLIGHT.CSV` and on variants of the synthetic flight (semicolon log in g/ft/deg/s with rotated axes, altitude-only tab-separated file, single-axis accelerometer with a separate hPa pressure file); real logs from other altimeters haven't been tested.

For an exact match, write the format below.

## Input format (an example format for a logger)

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
- **Rates:** the example logger writes its 2 s pre-trigger ring at 120 Hz (means of 8 samples), then 960 Hz. Write the rows exactly like that, with no resampling.

### `baro.csv` (required)

```
t_s,pressure_pa,temp_c
```

or, for an absolute pressure altitude:

```
t_s,alt_m[,temp_c]
```

- **Altitude from pressure:** the build uses the ISA formula, `alt_m = 44330.77 * (1 - (p / 101325) ** 0.190263)`.
- **Ground reference:** the mean altitude from T−5 s to T−0.2 s (the example logger keeps 2 s of pad data). Set `ground_alt_m` in `meta.json` to override it.

### `status.csv` (optional, a flight computer status record, 10 Hz)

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

- **`rocket`:** the shape the 3D model is built from. It defaults to a generic model rocket: 24.8 mm tube, 405 mm long, a blue ogive nose and band, a white body with a blue joint ring and pinstripe, four blue swept fins, and text-free details (spiral tube seams, an arrow sticker, a warning triangle, shear-pin screws, static ports, a switch-access tag).
- **`expected`:** windows that `build.py` checks and prints as PASS/FAIL. The viewer shows the count at the bottom right; hover over it for details. The keys are:
  - data checks: `launch_t, burnout_t, apogee_t, apogee_agl_m, shock_t, shock_mps2, landing_t, ground_alt_m, descent_rate_mps`;
  - flight-logic checks: `fl_launch_t, fl_burnout_t, fl_apogee_t, fl_pyro_t, fl_landed_t`.

## What is measured and what is derived

The on-screen labels are kept short; this table is the reference for what each value is.

**Grass.** Short, sparse tufts on the graded yard and around it, and tall, dense stands of dry grass in patches from the edge of the site out to 1.6 km. High draws all of it, Medium about a third, Low none. The texture has its own mipmaps that keep the blades' coverage, so it doesn't thin out with distance.

**Props** carry weathering in their shader (object space, no UVs): dust fading up from the ground, grime streaks washing down, mottling, scratches on metal, and roughness that varies with all of it. The cones have reflective collars and dirty bases; the windsock is faded, stitched nylon with a frayed tail; the blast pads are scorched, cracked concrete with expansion joints. On the onboard camera the rocket's paint relief is turned off (at that grazing angle it broke into wobbly lines).

**Rendering.** Lighting comes from a real sky photograph (image-based lighting). Its sun was measured, painted out of the photo, and is drawn as a real light with an 8k shadow map over the pad area, at the photo's measured sun-to-sky balance. The scene renders in linear HDR with 4× MSAA on top of 2× supersampling, then runs ambient occlusion (GTAO), bloom, a light grade (vignette, grain), neutral tone mapping and a final dither, so smooth gradients like the sky don't band in 8-bit output or video. The visible sky is the photo averaged into a smooth half-float map (the 8-bit JPEG showed blocks and bands through a long lens). Photo textures fade to their average colour with distance, and distant slopes get procedural relief, so nothing repeats visibly when zoomed in. When playback is paused and nothing changes, the view keeps refining for about a second (jittered sub-renders averaged, as in cinematic export), then stops drawing. The exhaust trail hangs in the sky for a minute or more, drifting and spreading downwind; near the nozzle the flame lights it orange, and thick parts are darker on the side away from the sun. Landing kicks up a little dust. Bushes and grass sway in the same wind as the windsock. The tripod camera exposes like a camera on auto: a little brighter while it frames mostly ground, darker while it frames sky. The pad is a round steel blast deflector, sooty from earlier launches, on the hub of a 30 cm tripod; the rocket stands on it (drawn 30 cm higher until it is 2 m up; the measured altitude is unchanged), with the launch rod in a clamp, and igniter leads run across the plate, over its rim and along the ground to the controller box. The chase camera can't go below 30 cm above the ground. The parachute has billowing gores, stitched seams, a scalloped hem pulled in at the shroud lines, a spill hole and a little ripple; its lines and the shock cord are real 3D cords. The power line runs in straight stretches with an angle pole every kilometre or so.

**Scenery.** The 3D view is set in a generic high desert in the spirit of FAR in the Mojave (`viewer/env.js`): photo-textured ground (blended at two scales so it doesn't visibly tile), stony patches, a cracked dry lakebed, 3D mountain ranges with photo rock, dense small creosote bushes built from leaf cards (detailed to 450 m, simpler to 3.5 km, then drawn into the ground shader as scattered dark scrub that stays crisp at any zoom), dry grass, Joshua trees and boulders, scattered cumulus and thin cirrus (procedural, so they stay sharp through the ground camera's long lens), and a range laid out loosely like FAR's: a big graded square of bare dirt around the pads, dirt roads, a row of office trailers, containers, a Quonset hangar and a block building along the main road, a walled compound of trailers, and on the square other launchers (two rails on tripod stands, three small rod pads, an 8 m rail on a trailer, a horizontal static test stand, round concrete blast pads, a launch tower), a bunker with a blast wall, canopies, crew-cab pickups (built in code: arch cut-outs, six-spoke wheels with tread, rounded crowned roof, desert dust fading up the body), cones, a windsock, a tower and a power line). Settings → Time of day switches between golden hour (the default) and midday. It is decoration from a fixed seed, not a map of any real site. Sideways motion is an IMU estimate (see "Horizontal position" below). Its 3D altitude is the baro altitude held at 0 on the pad and, in flight, smoothed by a local quadratic fit with Gaussian weights (σ 0.12 s around the boost, 0.45 s elsewhere). That keeps the real position, speed and acceleration with no lag, and removes the ±0.3 m baro noise that otherwise makes the rocket jitter, especially through the ground camera's long lens. Charts and readouts show the raw baro.

**Rocket effects are decoration timed from measured events.** Heat shimmer ripples the image behind the flame while the motor burns. After landing the chute lies crumpled on the ground. The smoke trail drifts, shears and spreads in the made-up wind over 10–20 s. The flame (with shock diamonds and sparks) shows while axial acceleration says the motor is burning, and its length follows thrust. Smoke is emitted along the rocket's path through the burn, then a thin delay-charge trail until the ejection shock, then an ejection puff. It drifts with a fixed, made-up 3 m/s wind. At the measured ejection the rocket splits at the coupler: the upper section (nose and avionics bay) keeps following the data, the booster is pushed off aft and then hangs below it on the shock cord, and a chute inflates above; at landing they settle on the ground. Nothing measures the chute or the wind.

**Depth.** The view spans 1 cm (the rocket up close) to about 10 km (the ranges), so the renderer uses a logarithmic depth buffer. With a normal one, scrub and props blinked out during the ascent.

| Quantity | Source |
|---|---|
| **Altitude** | Barometer, as pressure altitude minus the pad mean |
| **Vertical speed** | *Derived:* the slope of a straight-line fit to baro AGL over ±0.25 s (±0.5 s for the 20 Hz L1 log) |
| **Acceleration** | IMU: axial (body z) and total magnitude. The L1 log clips at ±4 g; red dashed lines mark the clip. |
| **Attitude** | *Derived:* the gyro is integrated as quaternions from the pad attitude (gravity averaged over T−2 to T−0.2 s), after removing the gyro bias measured over the same window. **Roll about the rocket axis and heading are relative, not absolute, and drift over time.** There is no magnetometer. |
| **Chase camera motion** | *Effect, not position.* The IMU is rotated into the world frame by the gyro attitude, and the pad reading (gravity plus bias) is subtracted. The result drives two damped springs: a 1 Hz one for thrust and drag, and a 4 Hz one so short shocks (ejection, chute opening, landing) snap. The input is averaged over 1/60 s, which keeps a shock's velocity change but cancels motor vibration. The output is compressed logarithmically, never capped: the flight's largest offset (any direction) maps to the frame edge (0.24 m up, 0.22 m down, 0.28 m sideways), and smaller kicks still show, so the ignition spike, the sustained burn and burnout all look different. It is never integrated into a position, so it can't drift. **Without a gyro** (L1), the axial reading is assumed vertical: vertical only, faded out after apogee. |
| **Horizontal position** | **Not measured** (no GPS, no magnetometer). **Estimated** for flights with a gyro, by dead reckoning: the IMU reading is rotated to the world frame by the gyro attitude, the pad reading (gravity plus bias) is subtracted, and the result is integrated twice from first motion to the ejection shock. After that the chute swings and the estimate would only drift, so the position is held and the rocket descends vertically from there. The compass direction is unknown (no magnetometer): the path is right relative to the pad, but its bearing in the scene is arbitrary. On the synthetic flight, checked against the simulator's true path (`tools/synthetic_truth.py`): 67.0 m sideways at ejection against 70.6 m true, path shape within 3.7 m throughout once the bearing is matched; the same integration done vertically ends 2.1 m from the baro altitude. The real flight drifted another 10 m under the chute, which the viewer doesn't show. No on-screen label marks it as an estimate (the user's choice). Without a gyro (L1) the rocket stays on the vertical axis. The decorative wind blows back along the path, since a rocket weathercocks into the wind. |
| **Events** | **Flight logic** (solid lines): what the board decided. **Data** (dashed lines): launch and burnout from the accel, the baro peak, the largest pull against the rocket's axis after apogee (the ejection, or the chute opening), and touchdown (the landing jolt in the accel if there is one near where the baro settles, else the baro). For logs you load: when the ejection charge fired noticeably before the chute caught (a very short spike, tens of ms, at least 6 g, at least 0.15 s before that pull), the two are separate events, **Ejection** and **Chute open**: the nose pops at the charge, the chute trails as a closed streamer on its lines and inflates with the opening jolt, and the sound has a bang, then a fabric snap and whump. The Python build (`prep/build.py`) doesn't split them yet. |

## The included flights

- **`l1`** (`data/l1`): the old flight computer's L1 flight (March 2026), imported by `prep/import_l1.py`. Kept as test data for `prep/build.py` (the validation below); the viewer no longer lists it.
  - The log's clock resets 3 times; the importer uses the last segment, which holds the flight.
  - It drops the 1567.78 m baro glitch on the first row after the reset.
  - It maps Accel_Y to body z, and ignores the GPS columns on purpose.
  - It runs the flight logic on the log through the prebuilt `firmware\test\build\replay.exe` in the flight computer's project. The replay's results become `status.csv` and `events.csv`; its pyro events are marked "would have fired".
- **`stabilized`** (`flights/stabilized.js`): the Dec 5 roll control test ("AFS Flight 2"), saved with `tools/save_flight.js` from its raw sensor CSV, drawn with the roll-tab rocket. Ejection charge at T+8.99 s, chute open at T+9.89 s, landing at T+40.15 s. Open it with `?flight=stabilized`.
- **`synthetic`** (`data/synthetic`): **not real data.** `prep/make_synthetic.py` simulates a Cosmic Cargo on a C6-5 so the gyro and attitude features can be built before real flights:
  - flight: a 6-DOF ascent with weathercocking into wind and fin-cant roll; ejection 1 s after apogee; a damped swing under the chute; it lands and falls over;
  - sensors: 960 Hz IMU and 100 Hz baro modelled with their noise, bias and quantisation, plus motor vibration;
  - flight logic: the flight computer's own flight logic, through `replay.exe`.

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
| `index.html`, `viewer/` | The page:<br>`theme.js`, `loading.js`, `gate.js`: run before the rest loads (theme, loading bar, phone notice)<br>`core.js`: data, lookups, timeline, theme palettes<br>`scene.js`: 3D view and quality levels<br>`charts.js`: uPlot charts<br>`hud.js`: overlays on the 3D view<br>`sound.js`: sound<br>`export.js`: export<br>`import.js`: CSV reading and the in-browser flight build<br>`loadui.js`: Load data dialog<br>`app.js`: wiring |
| `favicon.ico`, `og.jpg` | Tab icon (the same as wilsonharper.net), and the link-preview image (1200 × 630, a dashboard frame of the synthetic flight) |
| `_headers`, `build_site.sh` | Website: Cloudflare Pages headers, and the script that copies the site files into `dist/` |
| `vendor/` | three.js r187 with OrbitControls, uPlot 1.6.32, and mp4-muxer 5.2.2, all MIT-licensed (licences included). `tools/vendor.py` rewrites the ES modules as classic scripts, because Chrome won't load modules from `file://`. To update: `npm pack three uplot mp4-muxer`, extract each package, then `python tools/vendor.py <dir>`. `three-post.js` holds three.js's post-processing add-ons (`python tools/vendor.py --post <extracted three dir>`); its GTAO is patched to read the logarithmic depth buffer. uPlot is patched (by `vendor.py`) to take its canvas pixel ratio from the page, for sharp charts under pinch-zoom. |
| `vendor/fonts.css` | Geist Mono and Roboto (SIL OFL 1.1; the UI, chart and HUD labels use Roboto, and the numbers Geist Mono; licences and the source `.woff2` files in `vendor/fonts/`), the fonts of wilsonharper.net, so the viewer and its exports match the site. Embedded as data URLs, because Chrome won't load font files from `file://`. Rebuild with `python tools/make_fonts.py`. The UI colours also come from the site's dark theme: background `#1c1c1d`, cards `#212529`, dividers `#424246`, accent `#2698ba`. |
| `vendor/polyhaven.js` | Poly Haven photos (CC0, polyhaven.com): ground textures `gravelly_sand`, `dry_ground_rocks`, `dry_ground_01`, rock `dry_riverbed_rock`, skies `kloofendal_43d_clear_puresky` (Midday) and `qwantani_late_afternoon_puresky` (Golden hour). Embedded as data URLs, because WebGL can't read image files from `file://`. Rebuild with `python tools/make_assets.py <folder with the downloaded *_2k.jpg and *_4k.hdr>`, which resizes the textures and measures and removes the sun from each sky. |
| `vendor/hd/` | The 4K versions of the same four Poly Haven textures (CC0), one script per texture (each under Cloudflare's 25 MiB file limit), loaded only for cinematic export. Rebuild with `python tools/make_hd_assets.py <folder with the downloaded *_4k.jpg>`. `disp.js` holds their height maps (2K), for the 3D ground: `python tools/make_hd_assets.py --disp <folder with the *_disp_4k.jpg>`. |
| `prep/` | `build.py` (CSV folder → bundle, with validation), `import_l1.py`, `make_synthetic.py` |
| `data/` | Flight folders in the format above |
| `flights/` | Generated bundles: base64-packed arrays with times relative to launch. Don't edit them; run `build_all.bat`. |

## Hosting

The website is the same files, published by Cloudflare Pages from this GitHub repo:

- **Build command:** `sh build_site.sh`. It copies only what the site needs (`index.html`, `favicon.ico`, `og.jpg`, `_headers`, `viewer/`, `flights/`, `vendor/` scripts and licences) into `dist/`, about 19 MB. `data/`, `prep/`, `tools/` and `docs/` are not published. Nothing is compiled.
- **Build output directory:** `dist`. **Framework preset:** None.
- **Custom domain:** `burnout.wilsonharper.net` (Pages → Custom domains).
- **`_headers`:** a content security policy (scripts only from the site itself; images, fonts and video also from `data:`/`blob:`), `nosniff`, a strict referrer policy, no camera/microphone/location; `vendor/` cached for a day and `flights/` for an hour, both revalidated in the background.
- **Try the built site locally:** run `sh build_site.sh` (Git Bash), then `python -m http.server 8766 --directory dist`. That server doesn't send the `_headers` headers.

Every push to `main` redeploys. Each built-in flight is a separate file loaded when picked; the synthetic flight (9.9 MB) opens by default.
