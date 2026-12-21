// Corner drills: D entry (brake and steering), E exit (throttle and steering), E roll-on
// (throttle only) and E full corner (entry, apex and exit back to back). Pure: no DOM.
//
// Brake, throttle and steering share one grip budget, drawn as a friction circle: up is brake
// (as a share of the zone's peak), down is throttle, right is steering (share of the corner's
// full lock). On the arc is 100% grip: inside is unused grip, outside is a slide or wheelspin.

import { bestShift, errorAt, grid, mean, ramp, sampleAt, timeAbove, valueAt, GRID_MS as GRID } from './scoring.js';
import {
	TIERS,
	between,
	curve,
	exitHidden,
	inputsOf,
	last,
	levelOption,
	line,
	ms,
	pct,
	pts,
	releaseHidden,
	repsOption,
	round3,
	smooth,
	tierOption,
	isImportedChoice,
	pickImported,
} from './drillKit.js';

const quarter = (x) => (Math.PI / 2) * smooth(x);
const round = (points) => points.map(([t, v]) => [t, round3(v)]);

const lockOption = {
	key: 'lockDeg',
	label: 'Corner lock',
	default: 90,
	choices: [45, 90, 135, 180].map((value) => ({ value, label: `${value}° of wheel` })),
};
const tcOption = {
	key: 'tc',
	label: 'Traction control',
	default: 'tc',
	choices: [
		{ value: 'tc', label: 'TC on: wheelspin costs points' },
		{ value: 'notc', label: 'TC off: tighter grip, 0.15 s of wheelspin fails the rep' },
	],
};
const timeOption = (label, times) => ({
	key: 'length',
	label,
	default: 'medium',
	choices: Object.entries(times).map(([value, [lo, hi]]) => ({
		value,
		label: `${value[0].toUpperCase()}${value.slice(1)}, ${(lo / 1000).toFixed(1)}–${(hi / 1000).toFixed(1)} s`,
	})),
});

/** Grip margin over the friction circle before the rear wheels spin. TC catches more of it. */
const TC_MARGIN = { tc: 0.12, notc: 0.05 };
const SPIN_FAIL_MS = 150;

// ---- shared scoring --------------------------------------------------------------------------

/**
 * Entry half: brake falling as steering rises, scored over the turn-in [e0, e1] and up to `end`.
 * The brake error is measured from `s0` (the initial spike), the rest from e0.
 */
export const entryParts = (rep, brake, steer, s0, e0, e1, end) => {
	const b = grid(brake, rep.points, s0, end);
	const st = grid(steer, rep.steerPoints, e0, end);
	const brakeError = mean(b.map((p) => errorAt(rep.points, p.t, p.v)));
	const steerError = mean(st.map((p) => errorAt(rep.steerPoints, p.t, p.v)));

	// Coasting: brake already off while the wheel is still going in (under 90% of the lock you reached).
	const eb = grid(brake, rep.points, e0, end);
	const maxSteer = Math.max(0, ...st.map((p) => p.v));
	const coasting = eb.filter((p, i) => p.v < 0.02 && st[i] && maxSteer > 0.1 && st[i].v < 0.9 * maxSteer).length * GRID;

	// Timing: how much later (+) or earlier (−) than the target each input moved, and the difference.
	const brakeShift = bestShift(brake, rep.points, e0, e1);
	const steerShift = bestShift(steer, rep.steerPoints, e0, e1);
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
		score,
		brakeError,
		steerError,
		coasting,
		phase,
		grip: mean(usage),
		overLimit,
	};
};

/**
 * Traction limit for the throttle: what the rear tyres can take with the wheel where it is.
 * sqrt(1 − steering²) is the rest of the friction circle, plus the TC margin. Your own steering
 * is used up to `until` (so unwinding early really does free up traction), the target after it.
 */
export const tractionCeiling = (rep, steer, until = Infinity) => {
	const out = [];
	const [from, to] = rep.windows.traction;
	for (let t = from; t <= to; t += 20) {
		const s = t <= until ? sampleAt(steer, t) : valueAt(rep.steerPoints, t);
		out.push([t, round3(Math.min(1.1, Math.sqrt(1 - Math.min(1, s) ** 2) + rep.margin))]);
	}
	return out;
};

/** First time at or after t0 the trace reaches `level` (target points or samples), or null. */
const firstReach = (list, t0, t1, level, isTarget) => {
	for (let t = t0; t < t1; t += GRID) {
		const v = isTarget ? valueAt(list, t) : sampleAt(list, t);
		if (v >= level) return t;
	}
	return null;
};

/** Exit half: throttle rising as steering unwinds over [x0, x1], scored up to `end`. */
export const exitParts = (rep, throttle, steer, x0, x1, end) => {
	const target = rep.throttlePoints ?? rep.points;
	const th = grid(throttle, target, x0, end);
	const st = grid(steer, rep.steerPoints, x0, end);
	const throttleError = mean(th.map((p) => errorAt(target, p.t, p.v)));
	const steerError = mean(st.map((p) => errorAt(rep.steerPoints, p.t, p.v)));

	const ceiling = tractionCeiling(rep, steer);
	const [c0, c1] = rep.windows.traction;
	const spin = timeAbove(throttle, ceiling, c0, c1);
	const used = Math.max(0, ...th.map((p) => p.v)) > 0.3 ? 1 : 0;

	const targetFull = firstReach(target, x0, end, 0.95, true);
	const full = firstReach(throttle, x0, end + 1000, 0.95, false);
	const late = full === null ? null : Math.max(0, full - targetFull);

	const usage = th.slice(0, Math.round((x1 - x0) / GRID)).map((p, i) => Math.hypot(p.v, st[i]?.v ?? 0));
	const gripError = mean(usage.map((u) => Math.abs(u - 1)));

	const score =
		0.25 * ramp(throttleError, 0.02, 0.15) +
		0.2 * ramp(steerError, 0.03, 0.2) +
		0.25 * used * ramp(spin, 0, 400) +
		0.15 * ramp(late, 100, 800) +
		0.15 * ramp(gripError, 0.06, 0.4);
	return { score, throttleError, steerError, spin, late, grip: mean(usage), spun: rep.tc === 'notc' && spin >= SPIN_FAIL_MS };
};

// ---- D entry ---------------------------------------------------------------------------------

const ENTRY_TIMES = { short: [1200, 1700], medium: [1800, 2500], long: [2600, 3400] };

/** Brake from `peak` to zero (cos) while steering goes to full lock (sin), from the last point to t1. */
const turnIn = (brake, steerPoints, peak, t1) => {
	curve(brake, t1, (x) => peak * Math.cos(quarter(x)));
	curve(steerPoints, t1, (x) => Math.sin(quarter(x)));
};
/** Throttle from zero to full (sin) while steering unwinds (cos), from the last point to t1. */
const unwind = (throttle, steerPoints, t1) => {
	curve(throttle, t1, (x) => Math.sin(quarter(x)));
	curve(steerPoints, t1, (x) => Math.cos(quarter(x)));
};

/**
 * Friction-circle entry: brake starts at the peak with a straight wheel, then as the angle θ
 * goes 0 → 90° the brake follows peak·cos θ and the steering sin θ, so combined grip use stays
 * at 100% all the way to the apex (no brake, full corner lock).
 */
const entry = {
	id: 'entry',
	track: 'D',
	name: 'Entry',
	inputs: ['brake', 'steer'],
	needsSteering: true,
	blurb: 'Trade brake for steering: as the brake comes off, the wheel goes on, so you never coast into the corner.',
	howTo: [
		'Two lines: white is the brake target, the dashed cyan line is the steering target (100% = the corner lock you chose, e.g. 90° of wheel). Your brake is red, your steering solid cyan.',
		'The cursor runs left to right. Brake hard in a straight line, then start turning in exactly as the brake starts to come off, and reach full lock as the brake reaches zero.',
		'The circle on the right is the friction circle: up is brake, right is steering. Keep your dot on the arc: inside means unused grip, outside means a slide.',
		'Score: brake and steering tracking, coasting (brake already off while you are still turning in), timing of steering against brake, and grip use.',
	],
	options: [lockOption, timeOption('Turn-in time', ENTRY_TIMES), tierOption, levelOption, repsOption],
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
		const steerPoints = [
			[0, 0],
			[entryStart, 0],
		];
		turnIn(points, steerPoints, peak, entryEnd);
		line(points, apexEnd, 0);
		line(steerPoints, apexEnd + 300, 1);
		return {
			duration: apexEnd + 300,
			points: round(points),
			steerPoints: round(steerPoints),
			peak,
			lockDeg: opts.lockDeg,
			onset,
			reveal: 0,
			windows: { entry: [entryStart, entryEnd], release: [entryStart, apexEnd], scored: [onset, apexEnd] },
			circle: { from: entryStart, to: apexEnd },
			label: `${Math.round(peak * 100)}% · ${opts.lockDeg}° · ${(turnMs / 1000).toFixed(1)} s`,
			tol: TIERS[opts.tier] ?? TIERS[1],
		};
	},
	hidden: releaseHidden,
	score(rep, samples, steerSamples, ch) {
		const { brake, steer } = inputsOf(rep, samples, steerSamples, ch);
		const [s0] = rep.windows.scored;
		const [e0, e1] = rep.windows.entry;
		const e = entryParts(rep, brake, steer, s0, e0, e1, rep.windows.release[1]);
		return {
			score: Math.round(100 * e.score),
			metrics: [
				pts('brakeError', 'Brake error', e.brakeError),
				pts('steerError', 'Steering error', e.steerError),
				ms('coasting', 'Coasting', e.coasting),
				ms('phase', 'Steering behind brake by', e.phase),
				pct('grip', 'Grip use', e.grip),
				ms('overLimit', 'Over the limit', e.overLimit),
			],
		};
	},
};

// ---- E exit ----------------------------------------------------------------------------------

const EXIT_TIMES = { short: [800, 1200], medium: [1300, 2000], long: [2100, 3000] };

const exitMetrics = (x) => [
	pts('throttleError', 'Throttle error', x.throttleError),
	pts('steerError', 'Steering error', x.steerError),
	ms('spin', 'Wheelspin', x.spin),
	ms('late', 'Full throttle late by', x.late),
	pct('grip', 'Grip use', x.grip),
];

/**
 * Exit: the other half of the friction circle. At the apex the wheel is at full lock with no
 * throttle; then as θ goes 0 → 90° the throttle follows sin θ and the steering cos θ.
 */
const exit = {
	id: 'exit',
	track: 'E',
	name: 'Exit',
	main: 'throttle',
	inputs: ['throttle', 'steer'],
	needsSteering: true,
	blurb: 'Unwind the wheel as the throttle goes down. The straighter the wheel, the more throttle the tyres take.',
	howTo: [
		'Each rep starts at the apex: turn the wheel to full lock (the dashed cyan line at 100%) and keep off the throttle.',
		'When the cursor reaches the rise, unwind the steering and squeeze the throttle (green) so both follow their lines: full throttle exactly as the wheel comes straight.',
		'The dashed orange line is the traction limit. It comes from your own steering: the more lock, the less throttle the rear tyres take. Throttle over it is wheelspin. With TC off the limit is tighter and 0.15 s of wheelspin fails the rep.',
		'The circle on the right is the friction circle: down is throttle, right is steering. Keep your dot on the arc.',
		'Score: throttle and steering tracking, wheelspin, how late you reach full throttle, and grip use.',
	],
	options: [lockOption, timeOption('Exit time', EXIT_TIMES), tcOption, tierOption, levelOption, repsOption],
	makeRep(opts, rng) {
		const [lo, hi] = EXIT_TIMES[opts.length] ?? EXIT_TIMES.medium;
		const exitMs = Math.round(between(rng, lo, hi));
		const onset = 1200;
		const exitStart = onset + Math.round(between(rng, 0, 400));
		const exitEnd = exitStart + exitMs;
		const end = exitEnd + 600;
		const throttle = [
			[0, 0],
			[exitStart, 0],
		];
		const steerPoints = [
			[0, 1],
			[exitStart, 1],
		];
		unwind(throttle, steerPoints, exitEnd);
		line(throttle, end, 1);
		line(steerPoints, end, 0);
		return {
			main: 'throttle',
			duration: end + 300,
			points: round(throttle),
			throttlePoints: round(throttle),
			steerPoints: round(steerPoints),
			lockDeg: opts.lockDeg,
			tc: opts.tc,
			margin: TC_MARGIN[opts.tc] ?? TC_MARGIN.tc,
			lockLabel: 'traction limit',
			onset: exitStart,
			reveal: 0,
			windows: { exit: [exitStart, exitEnd], traction: [onset - 600, end], scored: [exitStart, end] },
			circle: { from: exitStart, to: end },
			label: `${opts.lockDeg}° · ${(exitMs / 1000).toFixed(1)} s · ${opts.tc === 'notc' ? 'TC off' : 'TC on'}`,
			tol: TIERS[opts.tier] ?? TIERS[1],
		};
	},
	hidden: exitHidden,
	/** The traction limit to draw live: your steering so far, the target after `now`. */
	ceiling: (rep, ch, now) => tractionCeiling(rep, ch.steer, now),
	score(rep, samples, steerSamples, ch) {
		const { throttle, steer } = inputsOf(rep, samples, steerSamples, ch);
		const [x0, x1] = rep.windows.exit;
		const x = exitParts(rep, throttle, steer, x0, x1, rep.windows.scored[1]);
		return { score: x.spun ? 0 : Math.round(100 * x.score), failed: x.spun ? 'Wheelspin!' : null, metrics: exitMetrics(x) };
	},
};

// ---- E roll-on (throttle only) ------------------------------------------------------------------

const ROLL_TIMES = { short: [700, 1100], medium: [1200, 1800], long: [1900, 2800] };

export const ROLL_SHAPES = {
	linear: { label: 'Linear' },
	progressive: { label: 'Progressive (gentle, then faster)' },
	squeeze: { label: 'Squeeze, pause, then floor it' },
};

/** Traction limit for a roll-on: tight at the apex (slow, wheel still turned), opening up as the car straightens. */
const rollLimit = (target, onset, end, rollStart, rollMs, tc) => {
	const margin = TC_MARGIN[tc] ?? TC_MARGIN.tc;
	const lock = [];
	for (let t = onset; t <= end; t += 40) {
		const progress = Math.min(1, Math.max(0, (t - rollStart) / rollMs));
		lock.push([t, round3(Math.min(1.1, valueAt(target, t) + margin * (0.6 + 0.8 * progress)))]);
	}
	return lock;
};

/** A real roll-on (imported from telemetry) as a Roll-on rep. */
const importedRollRep = (zone, opts) => {
	const onset = 1200;
	const points = [[0, 0], ...zone.points.map(([t, v]) => [onset + t, v])];
	const rollStart = (points.findLast(([, v]) => v < 0.15) ?? points[1])[0];
	const rollEnd = (points.find(([t, v]) => t > rollStart && v >= 0.95) ?? last(points))[0];
	const end = last(points)[0] + 300;
	line(points, end, last(points)[1]);
	return {
		main: 'throttle',
		duration: end + 300,
		points,
		lock: rollLimit(points, onset, end, rollStart, Math.max(200, rollEnd - rollStart), opts.tc),
		lockLabel: 'traction limit',
		tc: opts.tc,
		onset,
		reveal: 0,
		windows: { exit: [rollStart, rollEnd], scored: [onset, end] },
		label: zone.name,
		tol: TIERS[opts.tier] ?? TIERS[1],
	};
};

const rollon = {
	id: 'rollon',
	track: 'E',
	name: 'Roll-on',
	main: 'throttle',
	inputs: ['throttle'],
	blurb: 'Throttle only: from maintenance throttle at the apex to flat out, smoothly and without lifting. Release drills in reverse.',
	howTo: [
		'The green line is the throttle target. It starts with a little maintenance throttle at the apex, then rolls on to 100%.',
		'Follow it without going over the dashed orange traction limit (wheelspin) and without lifting on the way up.',
		'Score: 35% tracking, 25% wheelspin, 20% reaching full throttle on time, 20% smoothness (no lifts).',
	],
	options: [
		{
			key: 'shape',
			label: 'Shape',
			default: 'mixed',
			choices: [{ value: 'mixed', label: 'Mixed' }, ...Object.entries(ROLL_SHAPES).map(([value, s]) => ({ value, label: s.label }))],
		},
		timeOption('Roll-on time', ROLL_TIMES),
		tcOption,
		tierOption,
		levelOption,
		repsOption,
	],
	makeRep(opts, rng) {
		const real = isImportedChoice(opts.shape) ? pickImported(rng, 'throttle', opts.shape) : null;
		if (real) return importedRollRep(real, opts);
		const keys = Object.keys(ROLL_SHAPES);
		const shape = ROLL_SHAPES[opts.shape] ? opts.shape : keys[Math.floor(rng() * keys.length)];
		const [lo, hi] = ROLL_TIMES[opts.length] ?? ROLL_TIMES.medium;
		const rollMs = Math.round(between(rng, lo, hi));
		const maintain = Math.round(between(rng, 0.08, 0.2) * 100) / 100;
		const onset = 1200;
		const rollStart = onset + 500;
		const points = [
			[0, 0],
			[onset - 150, 0],
			[onset, maintain],
			[rollStart, maintain],
		];
		if (shape === 'linear') curve(points, rollStart + rollMs, (x) => maintain + (1 - maintain) * x);
		else if (shape === 'progressive') curve(points, rollStart + rollMs, (x) => maintain + (1 - maintain) * x ** 1.8);
		else {
			const mid = Math.max(maintain + 0.15, 0.4);
			curve(points, rollStart + rollMs * 0.35, (x) => maintain + (mid - maintain) * smooth(x));
			line(points, rollStart + rollMs * 0.6, mid);
			curve(points, rollStart + rollMs, (x) => mid + (1 - mid) * smooth(x));
		}
		const rollEnd = last(points)[0];
		const end = rollEnd + 600;
		line(points, end, 1);
		const target = round(points);
		const lock = rollLimit(target, onset, end, rollStart, rollMs, opts.tc);
		return {
			main: 'throttle',
			duration: end + 300,
			points: target,
			lock,
			lockLabel: 'traction limit',
			tc: opts.tc,
			onset,
			reveal: 0,
			windows: { exit: [rollStart, rollEnd], scored: [onset, end] },
			label: `${ROLL_SHAPES[shape].label.split(' (')[0].split(',')[0]} · ${(rollMs / 1000).toFixed(1)} s · ${opts.tc === 'notc' ? 'TC off' : 'TC on'}`,
			tol: TIERS[opts.tier] ?? TIERS[1],
		};
	},
	hidden: exitHidden,
	score(rep, samples, steerSamples, ch) {
		const { throttle } = inputsOf(rep, samples, steerSamples, ch);
		const [s0, s1] = rep.windows.scored;
		const [x0, x1] = rep.windows.exit;
		const g = grid(throttle, rep.points, s0, s1);
		const trackError = mean(g.map((p) => errorAt(rep.points, p.t, p.v)));
		const spin = timeAbove(throttle, rep.lock, rep.lock[0][0], last(rep.lock)[0]);
		const used = Math.max(0, ...g.map((p) => p.v)) > 0.3 ? 1 : 0;
		// Lifts: every bit the pedal came back up while the target was still rising.
		const roll = grid(throttle, rep.points, x0, x1);
		let lifted = 0;
		for (let i = 1; i < roll.length; i++) lifted += Math.max(0, roll[i - 1].v - roll[i].v);
		const full = firstReach(throttle, x0, s1 + 1000, 0.95, false);
		const targetFull = firstReach(rep.points, x0, s1, 0.95, true);
		const late = full === null ? null : Math.max(0, full - targetFull);
		const spun = rep.tc === 'notc' && spin >= SPIN_FAIL_MS;
		const score =
			0.35 * ramp(trackError, 0.02, 0.15) +
			0.25 * used * ramp(spin, 0, 400) +
			0.2 * ramp(late, 100, 800) +
			0.2 * used * ramp(lifted, 0.02, 0.2);
		return {
			score: spun ? 0 : Math.round(100 * score),
			failed: spun ? 'Wheelspin!' : null,
			metrics: [
				pts('trackError', 'Tracking error', trackError),
				ms('spin', 'Wheelspin', spin),
				ms('late', 'Full throttle late by', late),
				pts('lifted', 'Lifted by', lifted),
			],
		};
	},
};

// ---- E full corner ---------------------------------------------------------------------------

/** Entry (D), a short apex at full lock, then exit (E), as one rep. */
const corner = {
	id: 'corner',
	track: 'E',
	name: 'Full corner',
	inputs: ['brake', 'throttle', 'steer'],
	needsSteering: true,
	blurb: 'Entry and exit back to back: brake into the apex while turning in, then unwind onto the throttle.',
	howTo: [
		'White is the brake target, green the throttle target, dashed cyan the steering. Your brake is red, throttle green, steering solid cyan.',
		'Brake hard in a straight line, trade brake for steering into the apex (as in Entry), hold the lock briefly with both pedals off, then trade steering for throttle out of the corner (as in Exit).',
		'The friction circle shows both halves: brake up, throttle down, steering right.',
		'Score: half the entry score (tracking, coasting, timing, grip), half the exit score (tracking, wheelspin, full throttle on time, grip).',
	],
	options: [lockOption, tcOption, tierOption, levelOption, repsOption],
	makeRep(opts, rng) {
		const peak = Math.round(between(rng, 0.7, 1.0) * 100) / 100;
		const turnMs = Math.round(between(rng, ...ENTRY_TIMES.medium));
		const exitMs = Math.round(between(rng, ...EXIT_TIMES.medium));
		const onset = 1200;
		const entryStart = onset + 120 + Math.round(between(rng, 400, 700));
		const entryEnd = entryStart + turnMs;
		const exitStart = entryEnd + Math.round(between(rng, 300, 600));
		const exitEnd = exitStart + exitMs;
		const end = exitEnd + 500;
		const brake = [
			[0, 0],
			[onset, 0],
			[onset + 120, peak],
			[entryStart, peak],
		];
		const steerPoints = [
			[0, 0],
			[entryStart, 0],
		];
		turnIn(brake, steerPoints, peak, entryEnd);
		line(brake, end, 0);
		line(steerPoints, exitStart, 1);
		const throttle = [
			[0, 0],
			[exitStart, 0],
		];
		unwind(throttle, steerPoints, exitEnd);
		line(throttle, end, 1);
		line(steerPoints, end, 0);
		return {
			duration: end + 300,
			points: round(brake),
			throttlePoints: round(throttle),
			steerPoints: round(steerPoints),
			peak,
			lockDeg: opts.lockDeg,
			tc: opts.tc,
			margin: TC_MARGIN[opts.tc] ?? TC_MARGIN.tc,
			lockLabel: 'traction limit',
			onset,
			reveal: 0,
			windows: {
				entry: [entryStart, entryEnd],
				release: [entryStart, exitStart],
				exit: [exitStart, exitEnd],
				traction: [entryEnd, end],
				scored: [onset, end],
			},
			circle: { from: entryStart, to: end },
			label: `${Math.round(peak * 100)}% · ${opts.lockDeg}° · ${opts.tc === 'notc' ? 'TC off' : 'TC on'}`,
			tol: TIERS[opts.tier] ?? TIERS[1],
		};
	},
	hidden(rep, t, level) {
		if (level <= 1 || t < rep.onset) return false;
		if (level >= 3) return true;
		// Level 2: hidden from the moment the brake target drops under 30% until the throttle is past 70%.
		return t >= rep.windows.entry[0] && valueAt(rep.points, t) < 0.3 && valueAt(rep.throttlePoints, t) < 0.7;
	},
	ceiling: (rep, ch, now) => tractionCeiling(rep, ch.steer, now),
	score(rep, samples, steerSamples, ch) {
		const { brake, throttle, steer } = inputsOf(rep, samples, steerSamples, ch);
		const [e0, e1] = rep.windows.entry;
		const [x0, x1] = rep.windows.exit;
		const e = entryParts(rep, brake, steer, rep.onset, e0, e1, x0);
		const x = exitParts(rep, throttle, steer, x0, x1, rep.windows.scored[1]);
		return {
			score: x.spun ? 0 : Math.round(100 * (0.5 * e.score + 0.5 * x.score)),
			failed: x.spun ? 'Wheelspin!' : null,
			metrics: [
				pts('brakeError', 'Brake error', e.brakeError),
				ms('coasting', 'Coasting', e.coasting),
				ms('phase', 'Steering behind brake by', e.phase),
				pct('entryGrip', 'Grip use, entry', e.grip),
				pts('throttleError', 'Throttle error', x.throttleError),
				pts('steerError', 'Steering error, exit', x.steerError),
				ms('spin', 'Wheelspin', x.spin),
				ms('late', 'Full throttle late by', x.late),
				pct('exitGrip', 'Grip use, exit', x.grip),
			],
		};
	},
};

export const CORNER_DRILLS = [entry, exit, rollon, corner];
