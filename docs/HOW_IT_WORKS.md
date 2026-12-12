# How Burnout works

Notes for working on the code. The README covers using it.

## The files

Plain scripts, loaded in this order by `index.html`. Everything hangs off one global, `FV`.

| File | What it does |
|---|---|
| `core.js` | Flight model: lookups, events, the estimated path, camera cuts, the timeline |
| `clouds.js` | Clouds, and haze that thins with height |
| `env.js` | Terrain, sky, plants and the launch site |
| `outskirts.js` | Houses, cars and landmarks past the site |
| `scene.js` | Renderer, the hand-built rockets, smoke, parachutes and cameras |
| `stack.js` | Rockets built from a description: the two-stage one and OpenRocket designs. Also the dropped booster |
| `charts.js`, `hud.js` | Charts, and the readouts over the 3D view |
| `cinematic.js` | Many renders averaged into one frame, for Cinematic and for the paused view |
| `export.js` | PNG and MP4 |
| `import.js`, `ork.js`, `loadui.js` | Reading logs, reading OpenRocket files, and the Load data window |
| `sound.js` | All sound is synthesized here |
| `app.js` | Connects the buttons, quality levels and playback |

## Reading a log

`import.js` goes from CSV to a flight in three steps: `readFiles` streams the file into columns, `guess` picks columns and units, and `build` works out the flight.

- Launch is 3 g held for 50 ms, or the start of the climb if there is no accelerometer. A log that starts in the air is wound back to the ground from its first readings.
- Single readings far off both neighbours are dropped. How far depends on the log's own noise.
- Apogee is the highest reading. On barometer-only logs it is the top of a smoothed curve, because an ejection charge can push the pressure reading above the real peak.
- `checkFlight` refuses logs that break basic physics: a climb at more than 150 g, a fall faster than free fall, or altitude that travels more than eight times its peak.
- `findMain` fits two straight lines to the descent to find where a main parachute opened.
- A second burn is another 3 g push, held for 0.4 s, between burnout and apogee.

`tools/save_flight.js` uses the same code, so a saved flight matches the uploaded one. `prep/build.py` is older and lacks most of the above.

## The 3D view

- The renderer uses a logarithmic depth buffer, so a bolt 1 cm away and the horizon hundreds of kilometres away both sort correctly. `polygonOffset` has no effect with it. Lift overlapping surfaces apart instead.
- Terrain is modelled out to 25 km. A curved disc in the same material continues it for 1,200 km.
- Nothing should switch on or off at a set height, because it shows as a pop. Fade it, or leave it on.
- Things laid on the ground must use `env.meshY` (the drawn mesh), not `env.H` (the height function). They differ on slopes far out.
- The site's layout depends on the order of calls to `env.rnd()`. New scenery should save and restore `env.seed`, as `buildOutskirts` does.
- Shaders are compiled behind the loading screen by `scene.warm()`. A shader first used in flight would freeze playback for a moment.

**Clouds.** Cumulus clouds come from one density field. At start-up it is drawn into two pictures: the whole sky as seen from the pad, and the same clouds from above. Near the ground, the sky shader only looks up the first picture. From 400 m up, the clouds within 24 km are marched live into a half-size picture that is laid over the scene once, for sky and ground alike. Further ones come from the second picture, filtered, because clouds smaller than the march's steps would flicker. All of these, and the shadows on the ground, take the layout from one function (`cloudIn`), so they agree. Three thin layers sit above, at 4.6, 6.9 and 9.8 km.

**Auto quality** times a few frames to pick a level. While playing it steps down below 40 fps, or when more than 7% of the time goes to stutters in two of three windows. It steps up only after timing a frame to see if the next level fits.

## Video

Frames are drawn at fixed time steps, encoded with WebCodecs as H.264 and packed with mp4-muxer. The encoder runs at constant quality, because some hardware encoders fall far short of a requested bitrate. The colour description in the file is always BT.709, limited range. Some browsers report the colour format of the canvas instead, which makes players show the wrong colours.

## Testing

- `python tools/serve.py` serves the page without caching.
- In the console, `app.seek(5)`, `app.scene.setMode("onboard")` and `app.render()` draw any moment.
- `python tools/synthetic_truth.py` writes the simulated flight's true path, to check the sideways estimate.
- The flights worth checking after a change are `synthetic`, `stabilized`, `high`, and a barometer-only CSV.

## Known problems

- The white rockets look overexposed in close shots at golden hour.
- Commanded fin angle has only been tested with made-up data.
- A flight that lands in the hills stands on the ground there, but its logged height is measured from the pad, so the last part of the descent is stretched or squeezed to fit.
- Only one staging event is handled. A three-stage design drops everything below the top stage at once.

## Ideas

- Altitude and speed graphs drawn over the 3D-only video.
- Two flights on the same charts.
- Three stages and side boosters.
