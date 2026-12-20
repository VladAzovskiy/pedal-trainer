// Pure scoring math for drills, shared by the browser and the tests.
//
// Times are milliseconds from the start of a rep, pedal values are 0..1. A target is a
// piecewise-linear list of [t, v] points. The browser reports a pedal only when it changes,
// so a recorded sample holds its value until the next one: metrics resample the recording
// onto a fixed grid with that "last value" rule before measuring anything over time.

export const GRID_MS = 5;
/** Below this the pedal counts as released (0.5%). */
export const ZERO = 0.005;

export const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
/** 1 at `good` or better, 0 at `bad` or worse, linear between. Works for either direction. */
export const ramp = (value, good, bad) => (Number.isFinite(value) ? clamp01((bad - value) / (bad - good)) : 0);

/** Target value at time t (linear between points, flat beyond the ends). */
export const valueAt = (points, t) => {
	if (!points.length) return 0;
	if (t <= points[0][0]) return points[0][1];
	const last = points[points.length - 1];
	if (t >= last[0]) return last[1];
	let lo = 0;
	let hi = points.length - 1;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (points[mid][0] <= t) lo = mid;
		else hi = mid;
	}
	const [t0, v0] = points[lo];
	const [t1, v1] = points[hi];
	return t1 === t0 ? v1 : v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
};

/** Recorded value at time t: the last sample at or before t (0 before the first). */
export const sampleAt = (samples, t) => {
	let lo = 0;
	let hi = samples.length - 1;
	if (hi < 0 || samples[0].t > t) return 0;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (samples[mid].t <= t) lo = mid;
		else hi = mid - 1;
	}
	return samples[lo].v;
};

/** Resamples [t0, t1) onto the grid: [{ t, v, target }]. */
export const grid = (samples, points, t0, t1, dt = GRID_MS) => {
	const out = [];
	let i = 0;
	let current = 0;
	while (i < samples.length && samples[i].t <= t0) current = samples[i++].v;
	for (let t = t0; t < t1; t += dt) {
		while (i < samples.length && samples[i].t <= t) current = samples[i++].v;
		out.push({ t, v: current, target: valueAt(points, t) });
	}
	return out;
};

export const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN);
export const std = (xs) => {
	if (xs.length < 2) return 0;
	const m = mean(xs);
	return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
};

/** The tier's margin around a target: absolute, or relative to the target if that is larger. */
export const toleranceFor = (target, tol) => Math.max(tol.abs, (tol.rel ?? 0) * target);

/**
 * Accepted range for a target: target ± the tier's margin, except that the bottom never goes
 * below half the target, so "no pedal" can't count as on target. The top keeps the full
 * margin, so low targets stay reachable: 1% at ±7% accepts 0.5–8%, 4% at ±10% accepts 2–14%.
 */
export const limitsFor = (target, tol) => {
	if (target <= 0) return { lo: 0, hi: ZERO };
	const margin = toleranceFor(target, tol);
	return { lo: Math.max(target - margin, target * 0.5), hi: target + margin };
};
export const inLimits = (v, target, tol) => {
	const { lo, hi } = limitsFor(target, tol);
	return v >= lo && v <= hi;
};

/**
 * Timing slack: the pedal may be this many ms early or late against the target. On a steep
 * part of a trace a tiny timing error is a big pressure error, so the band widens with the
 * slope instead of being a thin strip.
 */
export const SLACK_MS = 150;
const SLACK_STEP = 10;

/** The allowed range at time t: every target value within ±slack, each with its margin. */
export const bandAt = (points, t, tol, slack = SLACK_MS) => {
	let lo = Infinity;
	let hi = -Infinity;
	for (let d = -slack; d <= slack; d += SLACK_STEP) {
		const limits = limitsFor(valueAt(points, t + d), tol);
		if (limits.lo < lo) lo = limits.lo;
		if (limits.hi > hi) hi = limits.hi;
	}
	return { lo: Math.max(0, lo), hi };
};

/** Pressure error allowing for timing slack: distance to the nearest target value within ±slack. */
export const errorAt = (points, t, v, slack = SLACK_MS) => {
	let best = Infinity;
	for (let d = -slack; d <= slack; d += SLACK_STEP) {
		const e = Math.abs(v - valueAt(points, t + d));
		if (e < best) best = e;
	}
	return best;
};

/**
 * Step response to a target that appears at `onset`.
 * reaction: first movement (a quarter of the target, at least 0.5%).
 * settle: start of the first 200 ms spent inside the band.
 * overshoot: how far past the target the pedal peaked (0..1), within `window` ms.
 */
export const stepMetrics = (samples, points, onset, end, tol, settleHoldMs = 200) => {
	const target = valueAt(points, onset + 1);
	const band = toleranceFor(target, tol);
	const g = grid(samples, points, onset, end);
	const moveAt = Math.max(ZERO, target * 0.25);
	let reaction = null;
	let settle = null;
	let inSince = null;
	let peak = 0;
	for (const p of g) {
		if (reaction === null && p.v >= moveAt) reaction = p.t - onset;
		if (p.v > peak) peak = p.v;
		if (inLimits(p.v, target, tol)) {
			if (inSince === null) inSince = p.t;
			if (settle === null && p.t - inSince >= settleHoldMs) settle = inSince - onset;
		} else inSince = null;
	}
	return { target, band, reaction, settle, overshoot: Math.max(0, peak - target) };
};

/** Error and steadiness inside [t0, t1): mean absolute error, wobble (std dev), share of time in band. */
export const holdMetrics = (samples, points, t0, t1, tol, slack = SLACK_MS) => {
	const g = grid(samples, points, t0, t1);
	if (!g.length) return { meanError: NaN, wobble: NaN, inBand: 0 };
	const errors = g.map((p) => errorAt(points, p.t, p.v, slack));
	const inBand =
		g.filter((p) => {
			const { lo, hi } = bandAt(points, p.t, tol, slack);
			return p.v >= lo && p.v <= hi;
		}).length / g.length;
	return { meanError: mean(errors), wobble: std(g.map((p) => p.v)), inBand };
};

/**
 * Release (trail-braking) metrics over the release window [t0, t1), where the target falls to zero.
 * trackError: mean |error| over the whole window (with timing slack, see errorAt).
 * tailError: mean |error| only where the target is under `tailBelow` (the trail-braking zone).
 * early: ms the pedal reached zero before the target did (negative = late).
 * tailHeld / tailTarget: time spent between 0.5% and `tailBelow`, by the pedal and by the target.
 */
export const releaseMetrics = (samples, points, t0, t1, tailBelow = 0.15) => {
	const g = grid(samples, points, t0, t1);
	const tail = g.filter((p) => p.target < tailBelow && p.target > ZERO);
	const targetZero = g.find((p) => p.target <= ZERO)?.t ?? t1;
	const pedalZero = g.find((p) => p.v <= ZERO)?.t ?? t1;
	const inTail = (v) => v > ZERO && v < tailBelow;
	return {
		trackError: mean(g.map((p) => errorAt(points, p.t, p.v))),
		tailError: tail.length ? mean(tail.map((p) => errorAt(points, p.t, p.v))) : 0,
		early: targetZero - pedalZero,
		tailHeld: g.filter((p) => inTail(p.v)).length * GRID_MS,
		tailTarget: g.filter((p) => inTail(p.target)).length * GRID_MS,
	};
};

/** Time to reach 90% of the target's peak after `onset` (null if never). */
export const timeToPeak = (samples, points, onset, end) => {
	const g = grid(samples, points, onset, end);
	const peak = Math.max(...g.map((p) => p.target));
	const hit = g.find((p) => p.v >= 0.9 * peak);
	return hit ? hit.t - onset : null;
};

/** Time spent above a ceiling (the lock line), in ms. */
export const timeAbove = (samples, ceiling, t0, t1) =>
	grid(samples, ceiling, t0, t1).filter((p) => p.v > p.target).length * GRID_MS;

/**
 * Timing offset: the shift (ms, positive = late) that best lines the recording up with the
 * target over [t0, t1), searched within ±maxShift.
 */
export const bestShift = (samples, points, t0, t1, maxShift = 500, step = 10) => {
	let best = 0;
	let bestError = Infinity;
	for (let shift = -maxShift; shift <= maxShift; shift += step) {
		let sum = 0;
		let n = 0;
		for (let t = t0; t < t1; t += step) {
			sum += Math.abs(sampleAt(samples, t) - valueAt(points, t - shift));
			n++;
		}
		const error = n ? sum / n : Infinity;
		// Prefer the smaller shift on ties, so a flat stretch does not report a made-up lag.
		if (error < bestError - 1e-9 || (Math.abs(error - bestError) <= 1e-9 && Math.abs(shift) < Math.abs(best))) {
			bestError = error;
			best = shift;
		}
	}
	return best;
};
