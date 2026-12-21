# Pedal Trainer

Brake drills for sim racing pedals, starting with the Thrustmaster T-LCM. Plug the pedals
into a Mac (or PC) and train in the browser: no game, no driver, no build step.

## Use it

The app is a static site: everything runs in the browser, and settings, calibration and drill
history are kept in the browser's local storage. It is published to GitHub Pages on every push
to `master` (`.github/workflows/pages.yml`), at `https://vladazovskiy.github.io/pedal-trainer/`
once Pages is turned on (Settings → Pages → Source: GitHub Actions).

Use Chrome or Edge (Safari works for the pedal check and drills, but has no WebHID or WebUSB).
Storage is per site, so calibration done on `localhost` does not carry over to the Pages site.

## Run it locally

```bash
npm start        # http://localhost:8100/  (Node 18+, no dependencies)
npm test         # unit tests (node --test)
```

Any static server works too, for example `python3 -m http.server -d web 8100`. A server is
needed only because ES modules do not load from `file://` URLs. `npm start` also runs the macOS
wheel-base helper described below.

## Step 1: pedal check

The first page answers "does the computer see my pedals, and how fast?":

- **Device**: every controller the browser sees, with a Thrustmaster badge (USB vendor
  `044f`), the measured device update rate, mean interval, worst gap, and our polling rate.
- **Pedals**: assign throttle, brake and clutch to axes (pick from the list or press
  *Assign by pressing* and push the pedal), then *Calibrate*: release the pedal, then press it
  fully 2–3 times. Rest and full-press values are saved in the browser, matched to the
  controller by name. Inverted axes are handled automatically.
- **Live trace**: the last five seconds of every pedal.
- **Raw axes**: every axis before calibration, to see how the T-LCM is laid out.

Browsers hide controllers until one is used, so press a pedal after the page opens. The
update rate is measured from the device's own timestamps, and the browser only reports a new
value when it changes, so move the pedal steadily while reading it.

If the measured rate turns out to be too low for drills (the Gamepad API may cap it), the
next option is reading the pedals over WebHID, which delivers raw USB reports.

## Pedals through a Thrustmaster wheel base (macOS)

If the pedals are plugged into a Thrustmaster base (T300RS, T150, T500) instead of USB, the
base first shows up as a generic "Thrustmaster FFB Wheel" (`044f:b65d`) that reports only
steering and the d-pad. Thrustmaster's Windows driver switches it to its full mode with a
vendor USB request. Two ways to send it:

- **In the browser (experimental)**: *Switch base to full mode* on the pedal check page sends it
  over WebUSB (Chrome/Edge). Chrome does not let pages claim HID interfaces, so it falls back to a
  device-addressed request; whether the base accepts that is not confirmed yet.
- **Local helper (proven)**: `npm start` on macOS builds `tools/tmwheel.c` (needs Xcode command
  line tools) and checks every 2 s for a base in generic mode. Once switched, the base stays in
  full mode until it is unplugged, so the Pages site can be used after that. In full mode a T300RS reports as "Thrustmaster T300RS Racing wheel" (`044f:b66e`) with
16-bit steering and the three pedals as 10-bit axes (Y, Rz, Slider).

`web/hid.html` is a WebHID diagnostics page: parsed descriptor, live raw reports and decoded
fields. *Save dump* downloads `hid-dump.json`.

## Drills

`drills.html` (the *Drills* link at the top). Each drill runs a set of reps and scores each one
0–100; finished sets are saved in the browser for progress tracking.

| Track | Drill | What it scores |
| --- | --- | --- |
| A | Hit | reaction, settle time into the band, overshoot (targets from 1%) |
| A | Hold | settle, hold error, wobble, time in band |
| B | Release | tracking error, tail error under 15%, how early you let go, time held in the tail |
| C | Brake trace | time to peak, tracking, tail, early release, time over the lock line (no-ABS: crossing it fails the rep) |
| D | Entry | brake and steering tracking, coasting (brake off while still turning in), steering timing against the brake, grip use on the friction circle |
| E | Exit | throttle and steering tracking, wheelspin over the traction limit (from your own steering), full throttle on time, grip use |
| E | Roll-on | throttle only: tracking, wheelspin, full throttle on time, lifts on the way up |
| E | Full corner | entry and exit back to back: half the entry score, half the exit score |
| F | Blip | how far the brake moves during throttle blips, brake error, blips done |
| F | Heel and toe | rev match when the drive reconnects, shift delay after the cue, brake tracking and stability; H-pattern (clutch) or paddles (blip only) |

Feedback levels: 1 shows your pedal live; 2 hides it in the hard part (after you reach the band,
or once the release target drops under 30%); 3 is blind and shows the trace only afterwards.
The chart is linear (0–100%), with the current target as a big number above it.

`drills.html?sim` drives the brake with the mouse (hold the button on the chart), for trying the
drills without pedals.

Exit drills have TC on (wheelspin costs points) and TC off (a tighter limit, 0.15 s of wheelspin
fails the rep). The traction limit is the rest of the friction circle, `sqrt(1 − steering²)`, plus
the TC margin, computed from your actual steering.

Heel and toe uses a small engine model (`web/lib/engine.js`): the car's speed follows the braking
curve, a downshift cue appears when the lower gear would turn under 6900 rpm, and the engine
free-revs on the throttle while the clutch is in (H-pattern) or while you blip (paddles). The
mismatch is measured when the clutch bites (under 35%) or when the paddle is pulled. Any button
press on any controller counts as a downshift (Space, ↓ or Q on the keyboard too). The throttle,
and the clutch for H-pattern, must be assigned on the pedal check page.

Every drill but Hit and Hold has a *Variety* option: *Same rep every time* runs a consistency set,
and every set shows the spread of rep scores. The *Progress* tab charts each drill's set scores
with their spread, plus a practice streak. The *Daily routine* card runs the drills back to back
(5–8 reps each, about 10–15 minutes) with each drill's last settings, skipping drills whose pedals
or wheel are not set up. After three sets in a row at 85+ on one setting, the results suggest the
next feedback level, then the next accuracy tier.

*Real traces* imports racingTools recordings: pick a recording folder (`racingTools/recordings/<id>`,
with `session.json` and `frames.bin`) and the braking zones and roll-ons of its fastest complete
lap are added (the whole session when it has no lap data, as with GT7). It also imports a telemetry CSV (time column plus brake and/or throttle; seconds or ms;
0–1, 0–100, 0–255 or 0–65535 detected) and cuts it into braking zones (Brake trace → Zone) and
roll-ons (Roll-on → Shape), kept in the browser.

In `?sim` mode the mouse drives the drill's main pedal; hold A for 60% throttle, S for the clutch,
J / L steer, Space shifts.

The entry drill asks for a one-time wheel calibration (straight, then a quarter turn right),
stored in the browser. Left and right turns both count.

Next: real traces (with steering) for the entry and corner drills. The full plan:
https://claude.ai/artifact/UxPQ8UwVaNCw9ErjBYPogS

## Layout

```
.github/workflows/     tests + GitHub Pages deploy of web/
server.js              local preview server + macOS wheel-base helper
tools/tmwheel.c        macOS wheel-base mode switch (IOKit)
web/index.html         pedal check page
web/app.js             page wiring: assignment, calibration flow, rendering
web/drills.html        drills page
web/drills.js          drill runner: menu, rep loop, results
web/progress.js        progress tab: score charts per drill
web/lib/drills.js      drill catalog A–C, and the full list (tested)
web/lib/drillKit.js    shared tiers, options, trace builders, imported-trace registry
web/lib/cornerDrills.js D entry, E exit, roll-on and full corner (tested)
web/lib/heelToe.js     F blip and heel and toe (tested)
web/lib/engine.js      engine and gearbox model for heel and toe (tested)
web/lib/routine.js     daily routine steps, level-up hints, streak (tested)
web/lib/imported.js    racingTools / CSV import into braking zones and roll-ons (tested)
web/lib/scoring.js     pure scoring metrics (tested)
web/lib/drillView.js   rep chart, pedal bar, friction circle, rev counter
web/lib/history.js     finished sets in localStorage
web/lib/steering.js    wheel calibration and steering angle
web/lib/pedalInput.js  Gamepad API polling and update-rate measurement
web/lib/calibration.js pure calibration math (tested)
web/lib/settings.js    pedal settings in localStorage
web/lib/traceView.js   scrolling canvas trace
web/lib/wheelMode.js   wheel-base mode switch over WebUSB (tested)
web/wheelSwitch.js     wheel-base card on the pedal check page
web/hid.html           WebHID diagnostics
test/                  node --test unit tests
```
