// Building blocks shared by the drill catalogs: tiers, feedback levels, common options, the
// seeded generator, trace builders and metric helpers. Pure: no DOM.

import { valueAt } from './scoring.js';

export const STEP_MS = 20;

/**
 * Accuracy tiers: the allowed error around the target, in percentage points of pedal
 * (±10 means a 30% target accepts 20–40%). Edit MARGINS to retune; tier 1 is the widest.
 */
export const MARGINS = [10, 7, 5, 3, 1];
export const TIERS = Object.fromEntries(
	MARGINS.map((margin, i) => [i + 1, { abs: margin / 100, rel: 0, label: `Tier ${i + 1} · ±${margin}%` }]),
);

export const LEVELS = {
	1: 'Level 1 · live feedback',
	2: 'Level 2 · bar hidden in the hard part',
	3: 'Level 3 · blind, trace shown after',
};

/** Small seeded generator, so tests are repeatable. */
export const mulberry32 = (seed) => () => {
	seed |= 0;
	seed = (seed + 0x6d2b79f5) | 0;
	let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export const between = (rng, a, b) => a + (b - a) * rng();
export const pick = (rng, list) => list[Math.floor(rng() * list.length)];

/** Appends a curve from the last point to `t1`, sampled every STEP_MS: v = f(x), x in 0..1. */
export const curve = (points, t1, f) => {
	const [t0] = points[points.length - 1];
	const steps = Math.max(1, Math.round((t1 - t0) / STEP_MS));
	for (let i = 1; i <= steps; i++) points.push([t0 + ((t1 - t0) * i) / steps, f(i / steps)]);
	return points;
};
export const line = (points, t1, v1) => {
	points.push([t1, v1]);
	return points;
};
export const last = (points) => points[points.length - 1];
export const round3 = (v) => Math.round(v * 1000) / 1000;


// ---- options shared by drills ----------------------------------------------------------------

export const levelOption = {
	key: 'level',
	label: 'Feedback',
	default: 1,
	choices: Object.entries(LEVELS).map(([value, label]) => ({ value: Number(value), label })),
};
export const tierOption = {
	key: 'tier',
	label: 'Accuracy',
	default: 1,
	choices: Object.entries(TIERS).map(([value, t]) => ({ value: Number(value), label: t.label })),
};
export const repsOption = {
	key: 'reps',
	label: 'Reps',
	default: 10,
	choices: [5, 10, 20].map((value) => ({ value, label: `${value} reps` })),
};


export const ms = (key, label, value) => ({ key, label, value, unit: 'ms' });
export const pts = (key, label, value) => ({ key, label, value: Number.isFinite(value) ? value * 100 : value, unit: 'pts' });

export const smooth = (x) => x * x * (3 - 2 * x);

/** Blind rule for release drills: level 2 hides your pedal in the tail (target under 30%), level 3 from onset. */
export const releaseHidden = (rep, t, level) => {
	if (level <= 1 || t < rep.onset) return false;
	if (level >= 3) return true;
	return t >= rep.windows.release[0] && valueAt(rep.points, t) < 0.3;
};

/** Blind rule for exit drills: level 2 hides your inputs once the throttle target is past 30%, level 3 from onset. */
export const exitHidden = (rep, t, level) => {
	if (level <= 1 || t < rep.onset) return false;
	if (level >= 3) return true;
	return t >= rep.windows.exit[0] && valueAt(rep.throttlePoints ?? rep.points, t) > 0.3;
};

/**
 * The recorded inputs of a rep, by channel. Drills are scored with (rep, samples, steerSamples, ch):
 * `samples` is the rep's main pedal (rep.main, brake by default), `ch` has every channel
 * ({ brake, throttle, clutch, steer, shifts }), and shifts are button presses as [{ t }].
 */
export const inputsOf = (rep, samples = [], steerSamples, ch = {}) => ({
	brake: ch.brake ?? ((rep.main ?? 'brake') === 'brake' ? samples : []),
	throttle: ch.throttle ?? (rep.main === 'throttle' ? samples : []),
	clutch: ch.clutch ?? [],
	steer: steerSamples ?? ch.steer ?? [],
	shifts: ch.shifts ?? [],
});

export const pct = (key, label, value) => ({ key, label, value: Number.isFinite(value) ? value * 100 : value, unit: '%' });

/**
 * Real traces imported from telemetry ({ id, name, kind: 'brake'|'throttle', points }), set by
 * the page from localStorage. Drills pick one for the option value 'imported' (any, at random)
 * or 'imported:<id>'.
 */
export const imported = { list: [] };
export const setImported = (list) => {
	imported.list = Array.isArray(list) ? list : [];
};
export const pickImported = (rng, kind, value) => {
	const pool = imported.list.filter((z) => z.kind === kind);
	const id = String(value).split(':')[1];
	return pool.find((z) => z.id === id) ?? (pool.length ? pool[Math.floor(rng() * pool.length)] : null);
};
export const isImportedChoice = (value) => /^imported(:|$)/.test(String(value));

/** Choices for a drill option, with the imported traces of `kind` appended. */
export const importedChoices = (kind) => {
	const pool = imported.list.filter((z) => z.kind === kind);
	if (!pool.length) return [];
	return [{ value: 'imported', label: 'Real traces, mixed' }, ...pool.map((z) => ({ value: `imported:${z.id}`, label: `Real: ${z.name}` }))];
};

/** Variety: a normal set, or the same rep every time (a consistency set, scored on the spread). */
export const varietyOption = {
	key: 'variety',
	label: 'Variety',
	default: 'varied',
	choices: [
		{ value: 'varied', label: 'New rep every time' },
		{ value: 'same', label: 'Same rep every time (consistency)' },
	],
};
