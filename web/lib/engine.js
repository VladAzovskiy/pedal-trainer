// A simple engine and gearbox for heel-and-toe drills. Not a car simulation: the car's speed
// follows a set braking curve (it does not depend on your brake), and the engine only has to
// do one thing right, match the revs of the next gear when the drive is reconnected.
//
// H-pattern: with the clutch in (over 50%) the engine free-revs on the throttle; letting the
//   clutch out again (under 35%) reconnects it. The mismatch is measured at that moment.
// Paddles: there is no clutch. While you blip (throttle over 5%) the drivetrain is unloaded and
//   the engine free-revs; the mismatch is measured when you pull the paddle, which engages the
//   lower gear at once.

export const REDLINE = 8000;
export const IDLE = 1000;
/** Road speed (km/h) at the redline in each gear, index = gear. */
export const GEAR_TOP = [0, 62, 95, 128, 160, 192, 225];
/** A downshift is due once the lower gear would turn under this. */
export const SHIFT_RPM = 6900;

const TAU_UP = 150; // ms: how fast the engine picks up revs on the throttle
const TAU_DOWN = 900; // ms: how fast it falls back off the throttle
const CLUTCH_IN = 0.5;
const CLUTCH_BITE = 0.35;
const BLIP = 0.05;
export const SIM_MS = 5;

export const wheelRpm = (kmh, gear) => (gear >= 1 ? (kmh / GEAR_TOP[gear]) * REDLINE : IDLE);

/** Last sample value at or before t (samples are [{ t, v }] in time order); `state` keeps a cursor. */
const reader = (samples) => {
	let i = 0;
	let v = 0;
	return (t) => {
		while (i < samples.length && samples[i].t <= t) v = samples[i++].v;
		return v;
	};
};

/**
 * Steps the engine from 0 to `until` (ms) for a rep ({ speed, startGear, mode }) and the
 * recorded inputs ({ throttle, clutch, shifts: [{ t }] }).
 * Returns the state at `until` and every downshift: { t, gear, rpm, wheel, mismatch, clutchless }.
 * `trace` (optional) collects { t, rpm, gear } every `traceMs`.
 */
export const simulate = (rep, inputs, until = rep.duration, trace = null, traceMs = 20) => {
	const speed = reader(rep.speed.map(([t, v]) => ({ t, v })));
	const throttle = reader(inputs.throttle ?? []);
	const clutch = reader(inputs.clutch ?? []);
	const presses = (inputs.shifts ?? []).map((s) => s.t).sort((a, b) => a - b);
	const hPattern = rep.mode !== 'paddle';
	let gear = rep.startGear;
	let rpm = wheelRpm(rep.speed[0][1], gear);
	let connected = true;
	let pending = null; // H-pattern: a downshift made with the clutch in, measured when it bites
	let heldAfterShift = false; // paddles: stays engaged after a shift until the blip ends
	let next = 0;
	let nextTrace = 0;
	const shifts = [];
	let kmh = rep.speed[0][1];

	for (let t = 0; t <= until; t += SIM_MS) {
		kmh = speed(t);
		const th = throttle(t);
		const cl = clutch(t);

		if (hPattern) {
			if (connected && cl > CLUTCH_IN) connected = false;
			else if (!connected && cl < CLUTCH_BITE) {
				connected = true;
				if (pending) {
					const wheel = wheelRpm(kmh, gear);
					shifts.push({ ...pending, t, rpm, wheel, mismatch: rpm - wheel });
					pending = null;
				}
			}
		} else if (heldAfterShift) {
			if (th < BLIP) heldAfterShift = false;
			connected = true;
		} else connected = th < BLIP;

		while (next < presses.length && presses[next] <= t) {
			next++;
			if (gear <= 1) continue;
			gear--;
			const wheel = wheelRpm(kmh, gear);
			if (!hPattern) {
				shifts.push({ at: t, t, gear, rpm, wheel, mismatch: rpm - wheel, clutchless: false });
				heldAfterShift = true;
				connected = true;
			} else if (connected) {
				// Into gear without the clutch: the gearbox crunches it in at whatever the revs were.
				shifts.push({ at: t, t, gear, rpm, wheel, mismatch: rpm - wheel, clutchless: true });
			} else pending = { at: t, gear, clutchless: false };
		}

		if (connected) rpm = Math.max(IDLE, wheelRpm(kmh, gear));
		else {
			const free = IDLE + (REDLINE - IDLE) * th;
			const tau = free > rpm ? TAU_UP : TAU_DOWN;
			rpm += (free - rpm) * (1 - Math.exp(-SIM_MS / tau));
		}
		if (trace && t >= nextTrace) {
			trace.push({ t, rpm, gear });
			nextTrace += traceMs;
		}
	}
	return { t: until, rpm, gear, connected, kmh, shifts, pending };
};

/**
 * Speed under a braking curve: decelerates at `decel` km/h per second at 100% brake, plus drag.
 * Returns [t, kmh] every `step` ms from 0 to `duration`.
 */
export const speedCurve = (brake, v0, duration, valueAt, decel = 42, drag = 4, step = 20) => {
	const out = [[0, v0]];
	let v = v0;
	for (let t = step; t <= duration; t += step) {
		v = Math.max(20, v - ((decel * valueAt(brake, t) + drag) * step) / 1000);
		out.push([t, Math.round(v * 100) / 100]);
	}
	return out;
};
