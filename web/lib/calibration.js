// Pure calibration math, shared by the browser and the tests.
//
// A pedal arrives as one Gamepad axis in -1..1. Which end is "released" depends on the
// device and driver, so calibration stores the raw value at rest and at full press and
// maps everything onto 0..1 between them. full < rest (an inverted axis) needs no
// special case: the division flips the sign for us.

export const DEFAULT_DEADZONE = 0.02;

/** @typedef {{ axis: number, rest: number, full: number, deadzone: number }} TPedalCalibration */

/** Calibration used before the user has calibrated: raw -1 is released, raw 1 is fully pressed. */
export const defaultCalibration = (axis) => ({ axis, rest: -1, full: 1, deadzone: DEFAULT_DEADZONE });

export const clamp01 = (value) => (value < 0 ? 0 : value > 1 ? 1 : value);

/**
 * Raw axis value to pedal travel 0..1. The low deadzone swallows sensor noise at rest, and
 * the remaining range is stretched back to 0..1 so a full press still reads exactly 1.
 */
export const normalize = (raw, calibration) => {
	const span = calibration.full - calibration.rest;
	if (!Number.isFinite(raw) || Math.abs(span) < 1e-6) return 0;
	const travel = clamp01((raw - calibration.rest) / span);
	const deadzone = calibration.deadzone ?? 0;
	if (travel <= deadzone) return 0;
	return clamp01((travel - deadzone) / (1 - deadzone));
};

export const mean = (values) => (values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : NaN);

/**
 * Builds a calibration from raw samples taken while the pedal was released and samples taken
 * while it was pressed through its travel. Rest is the average released value; full is the
 * pressed sample furthest from rest. Returns null when the pedal clearly did not move.
 */
export const calibrationFromSamples = (axis, restSamples, pressSamples, deadzone = DEFAULT_DEADZONE) => {
	const rest = mean(restSamples);
	if (!Number.isFinite(rest) || !pressSamples.length) return null;
	let full = rest;
	for (const sample of pressSamples) {
		if (Math.abs(sample - rest) > Math.abs(full - rest)) full = sample;
	}
	if (Math.abs(full - rest) < 0.1) return null;
	return { axis, rest, full, deadzone };
};

/**
 * Picks the axis that moved the most across a series of snapshots (each an array of axis
 * values), so "press the pedal you want to assign" can find it. Returns -1 when nothing moved.
 */
export const mostMovedAxis = (snapshots, minRange = 0.2) => {
	let best = -1;
	let bestRange = minRange;
	const count = Math.max(0, ...snapshots.map((s) => s.length));
	for (let axis = 0; axis < count; axis++) {
		let min = Infinity;
		let max = -Infinity;
		for (const snapshot of snapshots) {
			const value = snapshot[axis];
			if (!Number.isFinite(value)) continue;
			if (value < min) min = value;
			if (value > max) max = value;
		}
		if (max - min > bestRange) {
			bestRange = max - min;
			best = axis;
		}
	}
	return best;
};

/**
 * Update-rate statistics from device timestamps (ms). Counts only distinct timestamps, so
 * polling faster than the device updates does not inflate the rate.
 */
export const rateStats = (timestamps) => {
	const distinct = [];
	for (const t of timestamps) if (!distinct.length || t !== distinct[distinct.length - 1]) distinct.push(t);
	if (distinct.length < 2) return { hz: 0, meanIntervalMs: NaN, maxIntervalMs: NaN };
	const intervals = [];
	for (let i = 1; i < distinct.length; i++) intervals.push(distinct[i] - distinct[i - 1]);
	const meanIntervalMs = mean(intervals);
	return { hz: 1000 / meanIntervalMs, meanIntervalMs, maxIntervalMs: Math.max(...intervals) };
};
