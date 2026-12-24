# Burnout

## Disclaimer

This repo is vibe-coded -- partially because I thought the final result would be interesting, and partially to see what Claude is capable of in making 3D scenes such as this one. The result is very cool, and I'm going to keep adding new features. I plan to eventually host it on a subdomain on my site for others to upload flight data.

## What it does

Burnout replays a rocket flight in 3D from its sensor log, next to charts of altitude, speed, acceleration, tilt and roll. It opens on a simulated flight of a small H-motor rocket. **Load data** opens your own CSV log or OpenRocket file, which is read in the browser and never uploaded.

It is one HTML page and plain JavaScript. There is no framework and no build step. You can double-click `index.html`, or use the website at <https://burnout.wilsonharper.net/>.

![Boost of the simulated flight](docs/dashboard.jpg)

![A barometer-only flight under its main parachute](docs/dual_deploy.jpg)

![The simulated 200,000 ft flight just after staging](docs/staging.jpg)

## Using it

| To | Do this |
|---|---|
| Play or pause | Space |
| Jump to an event | Click its mark above the timeline |
| Step | ← and →, with Shift for a second at a time |
| Go to launch | Home |
| Change camera | `C`, or the buttons in the bar |
| Turn and zoom the 3D view | Drag and scroll, in the Chase camera |
| Read the charts | Hover over one to see every value at that moment, click to go there |
| Get min, max and mean | Drag across a chart. Click anywhere else to close the box |
| Show the whole flight again | **Zoom out** above the charts, double-click a chart, or `W` |
| Show, hide or reorder charts | **Charts** in the bar. Tick, then drag a row or use the arrows |
| Correct an event's time | **Events** in the bar |
| Mute, full screen, light or dark | `M`, `F`, `T` |

**Cameras**

- **Highlights** (the default) cuts between the other three at the key moments, at normal speed.
- **Chase** follows the rocket. Measured acceleration pushes it around in the frame.
- **Tripod** films from 40 m away, like real launch footage, zoomed to fit the rocket on the pad.
- **Onboard** looks down the body at the fins.
- **Video** shows your own launch video instead of the 3D view. It appears once you load one (see below).

On flights above 2.5 km, Highlights uses the tripod only for liftoff, because the rocket is soon too small to see.

**Charts you can add.** Sideways acceleration and pitch and yaw rate are off at first. Commanded fin angle appears when the log has a column for it (see below).

**Settings** has the rocket (one 2 ft, two 4 ft and a two-stage one, plus any you open from OpenRocket), time of day, theme, 3D quality and **Speed up quiet parts**, which plays the coast and descent faster. Auto quality picks a level for your graphics card and lowers it if playback stutters.

**Links.** `?flight=high&t=110&cam=onboard` opens a flight at a moment. The options are:

- `flight`: `demo`, `stabilized` or `high`
- `cam`: `highlights`, `chase`, `ground` or `onboard`
- `t` (seconds), `speed`, `auto=1`, `chase` (strength), `light=midday`, `rocket=classic|delta|tabs|twostage`
- `win`: the charts' range, as `full`, `boost`, a number of seconds, or `a,b`

## Loading your own data

Drop files anywhere on the page. You need a time column and an altitude or pressure column. Burnout guesses columns and units from the names and the numbers, shows what it found, and lets you change it under **Adjust columns**. Files can be up to 4 GB. The flight is cut to 5 s before launch through 5 s after landing.

**Layouts.** Load the file as your altimeter or its software saved it. Commas, semicolons, tabs or spaces between columns all work, and so do decimal commas, units on their own row or in the cells, clock times, lines of text above the table, and Featherweight Raven exports, where each channel has its own time column. The log has to be text: a spreadsheet or a raw binary download needs exporting as CSV first.

**Units.** If the file doesn't say whether altitude is in metres or feet, Burnout looks at the coast to apogee. A coasting rocket slows at about 9.8 m/s², which is 32 in feet. The flight's notes (under **About**) say when the unit was guessed.

**Barometer-only logs.** A barometer gives height and nothing else, so the 3D view adds a plausible path: a launch 1.5° off vertical, tipping over at apogee, then a slow drift under the parachute. It never shows in the charts or readouts. Acceleration is worked out from the altitude and is rough.

**Drogue and main.** If the log marks them, with `Drogue` and `Main` columns, an events file or a flight state written in words, those times are used, unless the accelerometer shows the parachute was already out (a backup altimeter's charge fires late). Otherwise Burnout looks for a descent that slows by at least 1.7 times and stays slower. If it finds neither, it shows one parachute.

**Fin angle.** A column named like `tab`, `servo`, `canard` or `deflection` becomes the Commanded fin angle chart, and moves the tabs on the **Fins with roll tabs** rocket.

**Two stages.** If the accelerometer shows a second burn on the way up, the flight gets the two-stage rocket. The booster drops when the log says so, in a `Staging` column or a flight state, or else 1.2 s before the second motor lights. You can correct the time under **Events**. After that the booster has no data, so its fall is made up.

**OpenRocket files.** Opening an `.ork` file builds its rocket in 3D: nose shapes, transitions, trapezoidal, elliptical and freeform fins, and any number of stages, each dropped when the simulation drops it. You can fly one of its simulations, or put the rocket on the flight on screen. To see a real flight with your own rocket, drop the `.ork` and the log together. OpenRocket normally saves only summary figures, so run the simulation, choose **File > Save as**, and pick **All simulated data** under **Save options**. Files from OpenRocket 24.12 and 26.11 have been tried. Pods, side boosters and tube fins aren't drawn. A simulation that lands more than 25 km away is drawn closer in, because the modelled ground ends there.

**Launch video.** Drop a video of the launch on the page, alone or with the log. Find the moment the rocket starts to move and press **Liftoff is here**, and it plays in step with the charts, with its own sound (muted when sped up). Where the video has no footage of the flight, the 3D view shows. To frame it, scroll on the video to zoom and drag to choose the part that shows. **Fit** (the whole video) and **Fill** (no bars, cropped) are in **Settings**, and a double-click switches between them. Exports use the same framing. Burnout remembers the liftoff moment and framing for that file, but the video has to be loaded again after a reload. To change it or remove the video, open **Settings**. iPhones often record HEVC, which not every browser plays; an H.264 MP4 works everywhere.

**Files that aren't flights** are refused with the reason: pressure that isn't outside air, a climb or fall no rocket could make, a peak above 1,000 km, or plain noise. Odd flights still load.

The format for a custom logger is in [docs/DATA_FORMAT.md](docs/DATA_FORMAT.md).

## Exporting

**Export** saves an MP4, or a PNG of the moment on screen.

- **Show** is either the **Dashboard** (the whole screen, with charts and readouts) or the **3D view only** (**Video only** with the Video camera).
- **Camera** is the camera that films the 3D part in both cases. It starts on the one you are using.
- **Speed through the quiet parts** appears with the Highlights camera. It plays the coast and descent faster and the key moments at normal speed. With it off, the video runs at the speed set in the bar.
- **Resolution** is 1080p or 4K. Each frame is four renders averaged together, with 3D ground, more plants and finer shadows. On an RTX 5070 laptop a 4K frame of the 3D view takes about 0.4 s, and 1080p about 0.1 s. The first export downloads about 65 MB of extra scenery.
- **Faster export** uses the scenery already on screen and renders each frame once. It skips the download.
- **Save picture** averages 64 renders, unless Faster export is on.

File names end with the name of the log or `.ork` file you loaded.

Every frame is rendered on its own, so a slow computer gives the same video as a fast one. It works in Chrome, Edge, Brave and Firefox, and is faster in the first three.

**Colour.** The same file can look more saturated on some screens. Wide-gamut screens stretch ordinary colours unless the app corrects for it. Browsers usually do, and some video players don't.

## What is measured and what isn't

| Value | Where it comes from |
|---|---|
| Altitude | Barometer, minus the average on the pad |
| Vertical speed | Slope of the altitude over ±0.25 s, or ±0.5 s and wider for slow logs |
| Acceleration | Accelerometer. Without one, from the altitude |
| Tilt and roll | Gyro, added up from the pad. It drifts, and the compass direction is unknown |
| Sideways position | An estimate. With a gyro it is dead reckoning up to ejection, then held. On the simulated flight it gave 56.2 m against a true 63.2 m. Without a gyro it is made up |
| Events | Solid lines are what the flight computer logged. Dashed lines are found in the data |
| Site, weather, smoke, parachutes, sound | Made up, timed from the events |

The launch site is loosely based on FAR in the Mojave. It isn't a map of it.

## Included flights

| Link | Flight |
|---|---|
| <https://burnout.wilsonharper.net/> | Simulated H-motor rocket, 66 mm across and 1.2 m long, flying to 473 m. The IMU logs at 200 Hz, then 50 Hz under the parachute, and the barometer at 50 Hz (`prep/make_synthetic.py`) |
| <https://burnout.wilsonharper.net/?flight=stabilized> | Real roll control test from December 5 |
| <https://burnout.wilsonharper.net/?flight=high> | Simulated two-stage flight to 200,000 ft, peaking at 566 m/s² and Mach 4 (`prep/make_high.py`) |

The last two aren't listed on the page, so people only find them with the link.

To add one, run this and open `?flight=<id>`:

```powershell
node tools/save_flight.js log.csv my_flight --title "My flight"
```

## Running and hosting

Open `index.html`, or run `python tools/serve.py` and go to <http://localhost:8765/>.

The website is hosted on Cloudflare Pages:

1. In Cloudflare, go to **Workers & Pages**, create a **Pages** project and connect this GitHub repository.
2. Set the production branch to `main`, the framework preset to **None**, the build command to `sh build_site.sh` and the output directory to `dist`.
3. After the first deploy, open **Custom domains** and add `burnout.wilsonharper.net`. If the domain's DNS is on Cloudflare, the record is added for you. Otherwise add a CNAME from `burnout` to the project's `pages.dev` address.

Each push to `main` deploys again. `build_site.sh` copies the page, scripts and flights into `dist/` (about 85 MB, no file over Cloudflare's 25 MB limit). `_headers` sets a content security policy that blocks anything from other sites.

## Files

| Path | What's in it |
|---|---|
| `index.html`, `viewer/` | The page |
| `flights/` | Built-in flights. Generated, so don't edit them |
| `vendor/` | three.js, uPlot, mp4-muxer, fonts and Poly Haven photos, all stored here |
| `prep/`, `data/` | Flight simulators, the Python build for the first simulated flight, and its data |
| `tools/` | Local server, flight saver, and scripts that rebuild `vendor/` |
| [`docs/HOW_IT_WORKS.md`](docs/HOW_IT_WORKS.md) | How the code is put together, testing and known problems |

Libraries are MIT. Fonts are OFL. Photos are CC0 from [Poly Haven](https://polyhaven.com).
