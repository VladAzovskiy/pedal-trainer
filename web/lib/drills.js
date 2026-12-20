// Drill catalog: how each drill builds its reps (target traces) and scores them. Pure: no DOM,
// so the tests can run it. Times are ms from the start of a rep, pedal values 0..1.
//
// A rep is { duration, points, onset, reveal, windows, lock?, label, tol }:
//   points   target trace, [t, v] pairs, linear between
//   onset    when the target first asks for pedal
//   reveal   when the target becomes visible (hit drills hide it until onset, so it is a reaction)
//   windows  named [t0, t1] ranges the scoring uses (hold, release)
//   lock     optional lock line: a ceiling trace, crossing it would lock the wheels
//   tol      tolerance band { abs, rel }
//   steerPoints  optional steering target (0 = straight, 1 = the corner's full lock); drills
//                with steering score(rep, brakeSamples, steerSamples)

import {
	bestShift,
	errorAt,
	grid,
	holdMetrics,
	ramp,
	releaseMetrics,
	stepMetrics,
	timeAbove,
	timeToPeak,
	valueAt,
	ZERO,
	GRID_MS as GRID,
	mean,
} from './scoring.js';

const STEP_MS = 20;

/**
 * Accuracy tiers: the allowed error around the target, in percentage points of pedal
 * (±10 means a 30% target accepts 20–40%). Edit MARGINS to retune; tier 1 is the widest.
 */
const MARGINS = [10, 7, 5, 3, 1];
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

const between = (rng, a, b) => a + (b - a) * rng();
const pick = (rng, list) => list[Math.floor(rng() * list.length)];

/** Appends a curve from the last point to `t1`, sampled every STEP_MS: v = f(x), x in 0..1. */
const curve = (points, t1, f) => {
	const [t0] = points[points.length - 1];
	const steps = Math.max(1, Math.round((t1 - t0) / STEP_MS));
	for (let i = 1; i <= steps; i++) points.push([t0 + ((t1 - t0) * i) / steps, f(i / steps)]);
	return points;
};
const line = (points, t1, v1) => {
	points.push([t1, v1]);
	return points;
};
const last = (points) => points[points.length - 1];
const round3 = (v) => Math.round(v * 1000) / 1000;

// ---- release shapes ------------------------------------------------------------------------

/**
 * Release curves from `peak` to zero over `ms`, appended after the last point.
 * trail:    quick drop to half, then an easing tail (what most braking zones look like)
 * linear:   straight line
 * longtail: quick drop to 20%, then a long thin tail (slow corner, deep trail)
 */
export const RELEASE_SHAPES = {
	trail: { label: 'Trail (quick drop, then taper)' },
	linear: { label: 'Linear' },
	longtail: { label: 'Long thin tail' },
};

const addRelease = (points, shape, peak, ms) => {
	const [t0] = last(points);
	if (shape === 'linear') return curve(points, t0 + ms, (x) => peak * (1 - x));
	if (shape === 'longtail') {
		const knee = Math.min(0.2, peak * 0.5);
		curve(points, t0 + ms * 0.15, (x) => peak + (knee - peak) * x);
		return curve(points, t0 + ms, (x) => knee * (1 - x) ** 1.3);
	}
	const half = peak * 0.5;
	curve(points, t0 + ms * 0.2, (x) => peak + (half - peak) * x);
	return curve(points, t0 + ms, (x) => half * (1 - x) ** 1.6);
};

// ---- target pressures ----------------------------------------------------------------------

const RANGES = {
	all: [
		[0.01, 0.1, 0.3],
		[0.1, 0.3, 0.2],
		[0.3, 0.7, 0.2],
		[0.7, 1.0, 0.3],
	],
	low: [
		[0.01, 0.05, 0.5],
		[0.05, 0.2, 0.5],
	],
	high: [[0.5, 1.0, 1]],
};

/** Fixed targets for drilling one pressure over and over, as percentages. */
export const FIXED_TARGETS = [1, 2, 3, 5, 8, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100];

/** A target for a rep: random within a range, or the same every time for "fixed:<percent>". */
export const randomTarget = (rng, range = 'all') => {
	const fixed = /^fixed:(\d+)$/.exec(String(range));
	if (fixed) return Math.min(100, Math.max(1, Number(fixed[1]))) / 100;
	const buckets = RANGES[range] ?? RANGES.all;
	let r = rng() * buckets.reduce((s, b) => s + b[2], 0);
	for (const [lo, hi, weight] of buckets) {
		if ((r -= weight) <= 0) return Math.round(between(rng, lo, hi) * 100) / 100;
	}
	return buckets[0][0];
};

// ---- options shared by drills ----------------------------------------------------------------

const levelOption = {
	key: 'level',
	label: 'Feedback',
	default: 1,
	choices: Object.entries(LEVELS).map(([value, label]) => ({ value: Number(value), label })),
};
const tierOption = {
	key: 'tier',
	label: 'Accuracy',
	default: 1,
	choices: Object.entries(TIERS).map(([value, t]) => ({ value: Number(value), label: t.label })),
};
const repsOption = {
	key: 'reps',
	label: 'Reps',
	default: 10,
	choices: [5, 10, 20].map((value) => ({ value, label: `${value} reps` })),
};
const rangeOption = {
	key: 'range',
	label: 'Pressures',
	default: 'all',
	choices: [
		{ value: 'all', label: 'All, 1–100%' },
		{ value: 'low', label: 'Low, 1–20%' },
		{ value: 'high', label: 'High, 50–100%' },
		...FIXED_TARGETS.map((pct) => ({ value: `fixed:${pct}`, label: `Always ${pct}%` })),
	],
};

/** Blind rule for hit drills: level 2 hides your pedal once you have been in the band, level 3 from onset. */
const hitHidden = (rep, t, level, ctx) => {
	if (level <= 1 || t < rep.onset) return false;
	return level >= 3 || ctx.reachedBand;
};

/** Blind rule for release drills: level 2 hides your pedal in the tail (target under 30%), level 3 from onset. */
const releaseHidden = (rep, t, level) => {
	if (level <= 1 || t < rep.onset) return false;
	if (level >= 3) return true;
	return t >= rep.windows.release[0] && valueAt(rep.points, t) < 0.3;
};

const ms = (key, label, value) => ({ key, label, value, unit: 'ms' });
const pts = (key, label, value) => ({ key, label, value: Number.isFinite(value) ? value * 100 : value, unit: 'pts' });

// ---- A1 hit / A2 hold --------------------------------------------------------------------------

const makeStepRep = (opts, rng, holdMs) => {
	const onset = Math.round(between(rng, 800, 2000));
	const target = randomTarget(rng, opts.range);
	const end = onset + (holdMs ? 800 + holdMs : 1500);
	return {
		duration: end + 300,
		points: [
			[0, 0],
			[onset - 0.001, 0],
			[onset, target],
			[end, target],
			[end + 0.001, 0],
		],
		onset,
		reveal: onset,
		windows: holdMs ? { hit: [onset, end], hold: [onset + 800, end] } : { hit: [onset, end] },
		label: `${Math.round(target * 100)}%`,
		tol: TIERS[opts.tier] ?? TIERS[1],
		// No timing slack on a step: it would count an untouched pedal as on target right after
		// the jump. Hit and Hold are about pressure, so their band stays a plain margin.
		slack: 0,
	};
};

const scoreStep = (rep, samples) => {
	const m = stepMetrics(samples, rep.points, rep.onset, rep.windows.hit[1], rep.tol);
	const speed = ramp(m.settle, 300, 1200);
	// No credit for not overshooting a target you never reached.
	const accuracy = m.settle === null ? 0 : ramp(m.overshoot, m.band, m.band * 4);
	return { m, speed, accuracy };
};

const hit = {
	id: 'hit',
	track: 'A',
	name: 'Hit',
	blurb: 'A target appears: get to it fast and settle inside the band without overshooting.',
	howTo: [
		'Each rep starts once your foot is off the brake. "Get ready" shows for a random 0.8–2 s with the target hidden.',
		'When the white line jumps up, press as fast as you can to that line and stay inside the blue band. The white mark on the right bar is the same target.',
		'Keep the pressure until the line drops back to zero (1.5 s), then release.',
		'The number after each rep is its score out of 100: 70% speed (in the band for 0.2 s within 0.3 s of the target appearing is full marks, 1.2 s or more is zero) and 30% not overshooting.',
		'That score is then scaled by how long you stayed in the band until the line drops: 90% of the time or more keeps it all, 20% or less makes it zero.',
	],
	options: [rangeOption, tierOption, levelOption, repsOption],
	makeRep: (opts, rng) => makeStepRep(opts, rng, 0),
	hidden: hitHidden,
	score(rep, samples) {
		const { m, speed, accuracy } = scoreStep(rep, samples);
		// Getting into the band is not enough: you have to stay there until the target ends.
		const [, end] = rep.windows.hit;
		const stayed = m.settle === null ? 0 : holdMetrics(samples, rep.points, rep.onset + m.settle, end, rep.tol, rep.slack).inBand;
		return {
			// Staying in for 90% of the rest of the target keeps the full score; leaving it scales it down.
			score: Math.round(100 * (0.7 * speed + 0.3 * accuracy) * ramp(stayed, 0.9, 0.2)),
			metrics: [
				ms('reaction', 'Reaction', m.reaction),
				ms('settle', 'Settle time', m.settle),
				pts('overshoot', 'Overshoot', m.overshoot),
				{ key: 'stayed', label: 'Stayed in band', value: stayed * 100, unit: '%' },
			],
		};
	},
};

const hold = {
	id: 'hold',
	track: 'A',
	name: 'Hold',
	blurb: 'Hit the target, then hold it steady for 3 seconds.',
	howTo: [
		'Same start as Hit: foot off, wait for the line, press to it.',
		'Then hold inside the blue band until the line drops to zero (about 3.8 s).',
		'Score: 30% how fast you settle, 70% the share of the hold spent inside the band.',
	],
	options: [rangeOption, tierOption, levelOption, repsOption],
	makeRep: (opts, rng) => makeStepRep(opts, rng, 3000),
	hidden: hitHidden,
	score(rep, samples) {
		const { m, speed } = scoreStep(rep, samples);
		const h = holdMetrics(samples, rep.points, ...rep.windows.hold, rep.tol, rep.slack);
		return {
			score: Math.round(100 * (0.3 * speed + 0.7 * h.inBand)),
			metrics: [
				ms('settle', 'Settle time', m.settle),
				pts('overshoot', 'Overshoot', m.overshoot),
				pts('holdError', 'Hold error', h.meanError),
				pts('wobble', 'Wobble', h.wobble),
				{ key: 'inBand', label: 'Time in band', value: h.inBand * 100, unit: '%' },
			],
		};
	},
};

// ---- B release --------------------------------------------------------------------------------

const RELEASE_TIMES = { short: [1200, 1800], medium: [2000, 3000], long: [3200, 4500] };

const release = {
	id: 'release',
	track: 'B',
	name: 'Release',
	blurb: 'Hit the peak, then follow the release all the way to zero. The tail under 15% is where trail braking lives.',
	howTo: [
		'The whole target is shown from the start; the vertical line is "now" and moves left to right.',
		'When the cursor reaches the jump, press to the peak, then follow the line down as it falls, all the way to zero. Let go only when the line reaches zero.',
		'The shaded strip at the bottom is the trail zone (under 15%).',
		'Score: 20% tracking, 25% error in the trail zone, 30% releasing on time, 25% time actually held in the trail zone. Being up to 0.15 s early or late against the line is not counted as error.',
	],
	options: [
		{
			key: 'shape',
			label: 'Shape',
			default: 'mixed',
			choices: [
				{ value: 'mixed', label: 'Mixed' },
				...Object.entries(RELEASE_SHAPES).map(([value, s]) => ({ value, label: s.label })),
			],
		},
		{
			key: 'length',
			label: 'Release time',
			default: 'medium',
			choices: [
				{ value: 'short', label: 'Short, 1.2–1.8 s' },
				{ value: 'medium', label: 'Medium, 2–3 s' },
				{ value: 'long', label: 'Long, 3.2–4.5 s' },
			],
		},
		tierOption,
		levelOption,
		repsOption,
	],
	makeRep(opts, rng) {
		const shape = opts.shape === 'mixed' || !RELEASE_SHAPES[opts.shape] ? pick(rng, Object.keys(RELEASE_SHAPES)) : opts.shape;
		const [lo, hi] = RELEASE_TIMES[opts.length] ?? RELEASE_TIMES.medium;
		const releaseMs = Math.round(between(rng, lo, hi));
		const peak = Math.round(between(rng, 0.65, 1.0) * 100) / 100;
		const onset = 1200;
		const points = [
			[0, 0],
			[onset - 0.001, 0],
			[onset, peak],
			[onset + 500, peak],
		];
		addRelease(points, shape, peak, releaseMs);
		const releaseEnd = last(points)[0];
		line(points, releaseEnd + 700, 0);
		return {
			duration: releaseEnd + 900,
			points: points.map(([t, v]) => [t, round3(v)]),
			onset,
			reveal: 0,
			windows: { release: [onset + 500, releaseEnd + 700] },
			label: `${Math.round(peak * 100)}% · ${RELEASE_SHAPES[shape].label.split(' (')[0]} · ${(releaseMs / 1000).toFixed(1)} s`,
			tol: TIERS[opts.tier] ?? TIERS[1],
		};
	},
	hidden: releaseHidden,
	score(rep, samples) {
		const r = releaseMetrics(samples, rep.points, ...rep.windows.release);
		// Weighted toward the tail: letting go early is the mistake this drill exists for.
		const held = r.tailTarget ? Math.min(1, r.tailHeld / r.tailTarget) : 1;
		const score =
			0.2 * ramp(r.trackError, 0.02, 0.15) +
			0.25 * ramp(r.tailError, 0.008, 0.06) +
			0.3 * ramp(Math.abs(r.early), 40, 300) +
			0.25 * ramp(held, 1, 0.2);
		return { score: Math.round(100 * score), metrics: releaseMetricList(r) };
	},
};

const releaseMetricList = (r) => [
	pts('trackError', 'Tracking error', r.trackError),
	pts('tailError', 'Tail error (<15%)', r.tailError),
	ms('early', 'Released early by', r.early),
	{ key: 'tailHeld', label: 'Tail held', value: r.tailHeld, unit: 'ms', of: r.tailTarget },
];

// ---- C brake trace --------------------------------------------------------------------------

/**
 * Braking zones as [peak, rise ms, hold ms, peak at end of hold, trail-from, trail ms, release shape].
 * Values get ±10% randomisation per rep.
 */
export const ZONES = {
	hairpin: { label: 'Hairpin after a straight', peak: 0.95, rise: 120, hold: 1200, holdEnd: 0.85, trail: 2000, shape: 'trail' },
	medium: { label: 'Medium-speed corner', peak: 0.75, rise: 150, hold: 600, holdEnd: 0.68, trail: 1500, shape: 'trail' },
	kink: { label: 'Fast kink, light dab', peak: 0.3, rise: 150, hold: 300, holdEnd: 0.28, trail: 600, shape: 'linear' },
	aero: { label: 'Downforce car, slow corner', peak: 1.0, rise: 100, hold: 1000, holdEnd: 0.55, trail: 2400, shape: 'longtail' },
};

const trace = {
	id: 'trace',
	track: 'C',
	name: 'Brake trace',
	blurb: 'Copy a whole braking zone: initial spike, peak, trail and release. Stay under the lock line.',
	howTo: [
		'Like Release: the cursor runs left to right, follow the white line from the spike to zero.',
		'The dashed orange line is where the wheels would lock. Without ABS, 0.1 s over it fails the rep.',
		'Score: tracking, time to reach the peak, trail-zone error, releasing on time and staying under the lock line.',
	],
	options: [
		{
			key: 'zone',
			label: 'Zone',
			default: 'mixed',
			choices: [{ value: 'mixed', label: 'Mixed' }, ...Object.entries(ZONES).map(([value, z]) => ({ value, label: z.label }))],
		},
		{
			key: 'abs',
			label: 'ABS',
			default: 'abs',
			choices: [
				{ value: 'abs', label: 'ABS on: crossing the lock line costs points' },
				{ value: 'noabs', label: 'No ABS: crossing it locks the wheels and fails the rep' },
			],
		},
		tierOption,
		levelOption,
		repsOption,
	],
	makeRep(opts, rng) {
		const key = opts.zone === 'mixed' || !ZONES[opts.zone] ? pick(rng, Object.keys(ZONES)) : opts.zone;
		const z = ZONES[key];
		const k = between(rng, 0.9, 1.1);
		const peak = Math.min(1, round3(z.peak * k));
		const holdEnd = Math.min(peak, round3(z.holdEnd * k));
		const holdMs = Math.round(z.hold * between(rng, 0.85, 1.15));
		const trailMs = Math.round(z.trail * between(rng, 0.85, 1.15));
		const onset = 1200;
		const points = [
			[0, 0],
			[onset, 0],
			[onset + z.rise, peak],
		];
		line(points, onset + z.rise + holdMs, holdEnd);
		const trailStart = last(points)[0];
		addRelease(points, z.shape, holdEnd, trailMs);
		const end = last(points)[0];
		line(points, end + 700, 0);
		const target = points.map(([t, v]) => [t, round3(v)]);
		// Lock line: grip available for braking. It sits well above the target at the start of
		// the zone and closes in as the car slows and turns in, down to 6 points over the target.
		const lock = [];
		for (let t = onset; t <= end; t += 40) {
			const progress = (t - onset) / (end - onset);
			lock.push([t, round3(Math.min(1.05, valueAt(target, t) + 0.06 + 0.1 * (1 - progress)))]);
		}
		return {
			duration: end + 900,
			points: target,
			lock,
			abs: opts.abs !== 'noabs',
			onset,
			reveal: 0,
			windows: { zone: [onset, end + 700], release: [trailStart, end + 700] },
			label: `${z.label} · ${Math.round(peak * 100)}%`,
			tol: TIERS[opts.tier] ?? TIERS[1],
		};
	},
	hidden: releaseHidden,
	score(rep, samples) {
		const [z0, z1] = rep.windows.zone;
		const r = releaseMetrics(samples, rep.points, z0, z1);
		const tail = releaseMetrics(samples, rep.points, ...rep.windows.release);
		const peakMs = timeToPeak(samples, rep.points, z0, z1);
		const overLock = rep.lock ? timeAbove(samples, rep.lock, rep.lock[0][0], last(rep.lock)[0]) : 0;
		const locked = !rep.abs && overLock >= 100;
		// Staying under the lock line and a small tail error mean nothing if the zone was never braked.
		const braked = peakMs === null ? 0 : 1;
		const tracking = ramp(r.trackError, 0.02, 0.15);
		const score =
			0.3 * tracking +
			0.15 * ramp(peakMs, 200, 600) +
			0.25 * braked * ramp(tail.tailError, 0.008, 0.06) +
			0.15 * ramp(Math.abs(tail.early), 50, 400) +
			0.15 * tracking * ramp(overLock, 0, 400);
		return {
			score: locked ? 0 : Math.round(100 * score),
			locked,
			metrics: [
				ms('peakTime', 'Time to peak', peakMs),
				pts('trackError', 'Tracking error', r.trackError),
				pts('tailError', 'Tail error (<15%)', tail.tailError),
				ms('early', 'Released early by', tail.early),
				ms('overLock', 'Over the lock line', overLock),
			],
		};
	},
};

// ---- D entry: brake and steering together ------------------------------------------------------

const ENTRY_TIMES = { short: [1200, 1700], medium: [1800, 2500], long: [2600, 3400] };
const smooth = (x) => x * x * (3 - 2 * x);

/**
 * Friction-circle entry: brake starts at the peak with a straight wheel, then as the angle θ
 * goes 0 → 90° the brake follows peak·cos θ and the steering sin θ, so combined grip use stays
 * at 100% all the way to the apex (no brake, full corner lock).
 */
const entry = {
	id: 'entry',
	track: 'D',
	name: 'Entry',
	needsSteering: true,
	blurb: 'Trade brake for steering: as the brake comes off, the wheel goes on, so you never coast into the corner.',
	howTo: [
		'Two lines: white is the brake target, the dashed cyan line is the steering target (100% = the corner lock you chose, e.g. 90° of wheel). Your brake is red, your steering solid cyan.',
		'The cursor runs left to right. Brake hard in a straight line, then start turning in exactly as the brake starts to come off, and reach full lock as the brake reaches zero.',
		'The circle on the right is the friction circle: up is brake, right is steering. Keep your dot on the arc: inside means unused grip, outside means a slide.',
		'Score: brake and steering tracking, coasting (brake already off while you are still turning in), timing of steering against brake, and grip use.',
	],
	options: [
		{
			key: 'lockDeg',
			label: 'Corner lock',
			default: 90,
			choices: [45, 90, 135, 180].map((value) => ({ value, label: `${value}° of wheel` })),
		},
		{
			key: 'length',
			label: 'Turn-in time',
			default: 'medium',
			choices: [
				{ value: 'short', label: 'Short, 1.2–1.7 s' },
				{ value: 'medium', label: 'Medium, 1.8–2.5 s' },
				{ value: 'long', label: 'Long, 2.6–3.4 s' },
			],
		},
		tierOption,
		levelOption,
		repsOption,
	],
	makeRep(opts, rng) {
		const peak = Math.round(between(rng, 0.7, 1.0) * 100) / 100;
		const [lo, hi] = ENTRY_TIMES[opts.length] ?? ENTRY_TIMES.medium;
		const turnMs = Math.round(between(rng, lo, hi));
		const onset = 1200;
		const entryStart = onset + 120 + Math.round(between(rng, 500, 900));
		const entryEnd = entryStart + turnMs;
		const apexEnd = entryEnd + 600;
		const points = [
			[0, 0],
			[onset, 0],
			[onset + 120, peak],
			[entryStart, peak],
		];
		curve(points, entryEnd, (x) => peak * Math.cos((Math.PI / 2) * smooth(x)));
		line(points, apexEnd, 0);
		const steerPoints = [
			[0, 0],
			[entryStart, 0],
		];
		curve(steerPoints, entryEnd, (x) => Math.sin((Math.PI / 2) * smooth(x)));
		line(steerPoints, apexEnd + 300, 1);
		return {
			duration: apexEnd + 300,
			points: points.map(([t, v]) => [t, round3(v)]),
			steerPoints: steerPoints.map(([t, v]) => [t, round3(v)]),
			peak,
			lockDeg: opts.lockDeg,
			onset,
			reveal: 0,
			windows: { entry: [entryStart, entryEnd], release: [entryStart, apexEnd], scored: [onset, apexEnd] },
			label: `${Math.round(peak * 100)}% · ${opts.lockDeg}° · ${(turnMs / 1000).toFixed(1)} s`,
			tol: TIERS[opts.tier] ?? TIERS[1],
		};
	},
	hidden: releaseHidden,
	score(rep, samples, steerSamples = []) {
		const [s0, s1] = rep.windows.scored;
		const [e0, e1] = rep.windows.entry;
		const apexEnd = rep.windows.release[1];
		const b = grid(samples, rep.points, s0, apexEnd);
		const st = grid(steerSamples, rep.steerPoints, e0, apexEnd);
		const brakeError = mean(b.map((p) => errorAt(rep.points, p.t, p.v)));
		const steerError = mean(st.map((p) => errorAt(rep.steerPoints, p.t, p.v)));

		// Coasting: brake already off while the wheel is still going in (under 90% of the lock you reached).
		const eb = grid(samples, rep.points, e0, apexEnd);
		const maxSteer = Math.max(0, ...st.map((p) => p.v));
		const coasting = eb.filter((p, i) => p.v < 0.02 && st[i] && maxSteer > 0.1 && st[i].v < 0.9 * maxSteer).length * GRID;

		// Timing: how much later (+) or earlier (−) than the target each input moved, and the difference.
		const brakeShift = bestShift(samples, rep.points, e0, e1);
		const steerShift = bestShift(steerSamples, rep.steerPoints, e0, e1);
		const phase = steerShift - brakeShift;

		// Grip use: brake (as a share of the peak) and steering combined, 1 = on the circle.
		const usage = eb.slice(0, Math.round((e1 - e0) / GRID)).map((p, i) => Math.hypot(p.v / rep.peak, st[i]?.v ?? 0));
		const gripError = mean(usage.map((u) => Math.abs(u - 1)));
		const overLimit = usage.filter((u) => u > 1.15).length * GRID;

		const score =
			0.2 * ramp(brakeError, 0.02, 0.15) +
			0.2 * ramp(steerError, 0.03, 0.2) +
			0.2 * ramp(coasting, 30, 400) +
			0.2 * ramp(Math.abs(phase), 40, 400) +
			0.2 * ramp(gripError, 0.06, 0.4);
		return {
			score: Math.round(100 * score),
			metrics: [
				pts('brakeError', 'Brake error', brakeError),
				pts('steerError', 'Steering error', steerError),
				ms('coasting', 'Coasting', coasting),
				ms('phase', 'Steering behind brake by', phase),
				{ key: 'grip', label: 'Grip use', value: mean(usage) * 100, unit: '%' },
				ms('overLimit', 'Over the limit', overLimit),
			],
		};
	},
};

export const DRILLS = [hit, hold, release, trace, entry];
export const drillById = (id) => DRILLS.find((d) => d.id === id);
export const defaultOptions = (drill) => Object.fromEntries(drill.options.map((o) => [o.key, o.default]));

/** Is the pedal at rest (for "release the brake before the next rep")? */
export const isReleased = (v) => v <= Math.max(ZERO, 0.015);
