# Pedal Trainer

Brake drills for sim racing pedals, starting with the Thrustmaster T-LCM. Plug the pedals
into a Mac (or PC) and train in the browser: no game, no driver, no build step.

## Run it

Requires Node.js 18+ and Chrome, Edge or Safari.

```bash
npm start        # http://localhost:8100/
npm test         # unit tests (node --test)
```

The small server only exists because ES modules do not load from `file://` URLs. It has no
dependencies and listens on localhost only.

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

## Plan

1. Pedal check: live readout, sample rate, calibration ← *this step*
2. Target pressure drill: random targets, scored on reaction time, overshoot and hold stability
3. Trace drill: follow a real brake trace (built-in, or a braking zone imported from a
   racingTools recording) scored on error over time
4. Progress history: sessions stored locally and charted over time

## Layout

```
server.js              static server for web/
web/index.html         pedal check page
web/app.js             page wiring: assignment, calibration flow, rendering
web/lib/pedalInput.js  Gamepad API polling and update-rate measurement
web/lib/calibration.js pure calibration math (tested)
web/lib/settings.js    pedal settings in localStorage
web/lib/traceView.js   scrolling canvas trace
test/                  node --test unit tests
```
