// F drills: F1 Blip (hold the brake steady while the right foot rolls onto the throttle) and
// F2 Heel and toe (downshifts under braking, scored as a rev match by the engine model).

import { errorAt, grid, mean, ramp, std, valueAt } from './scoring.js';
import { TIERS, between, curve, inputsOf, last, levelOption, line, ms, pct, pts, repsOption, round3, tierOption } from './drillKit.js';
import { GEAR_TOP, REDLINE, SHIFT_RPM, simulate, speedCurve, wheelRpm } from './engine.js';

const round = (points) => points.map(([t, v]) => [t, round3(v)]);

// ---- F1 blip -----------------------------------------------------------------------------------

const BRAKE_LEVELS = { mid: [0.35, 0.6], high: [0.6, 0.85] };
const BLIP_MS = 220;

const blip = {
	id: 'blip',
	track: 'F',
	name: 'Blip',
	inputs: ['brake', 'throttle'],
	blurb: 'Hold the brake steady while you blip the throttle with the side of your foot. The brake must not move.',
	howTo: [
		'Brake to the white line and hold it there. Each green spike is a blip: roll the right side of your foot onto the throttle, quick and short, without letting the brake move.',
		'This is the first half of heel and toe: the point is brake stability, not the blip itself. A blip counts once the throttle passes 25%.',
		'Score: 40% how far the brake drops during blips, 25% brake error over the whole hold, 35% blips done.',
	],
	options: [
		{
			key: 'brakeLevel',
			label: 'Brake',
			default: 'high',
			choices: [
				{ value: 'mid', label: 'Medium, 35–60%' },
				{ value: 'high', label: 'Hard, 60–85%' },
			],
		},
		{
			key: 'blips',
			label: 'Blips',
			default: 3,
			choices: [1, 2, 3, 4].map((value) => ({ value, label: `${value} blip${value === 1 ? '' : 's'} per rep` })),
		},
		tierOption,
		levelOption,
		repsOption,
	],
	makeRep(opts, rng) {
		const [lo, hi] = BRAKE_LEVELS[opts.brakeLevel] ?? BRAKE_LEVELS.high;
		const target = Math.round(between(rng, lo, hi) * 100) / 100;
		const onset = 1000;
		const n = opts.blips ?? 3;
		const first = onset + 900;
		const blips = [];
		let t = first;
		for (let i = 0; i < n; i++) {
			blips.push([t, t + BLIP_MS]);
			t += Math.round(between(rng, 700, 1100));
		}
		const holdEnd = last(blips)[1] + 600;
		const points = [
			[0, 0],
			[onset, 0],
			[onset + 150, target],
			[holdEnd, target],
			[holdEnd + 300, 0],
		];
		const throttle = [[0, 0]];
		for (const [b0, b1] of blips) {
			line(throttle, b0, 0);
			line(throttle, b0 + 40, 0.5);
			line(throttle, b1 - 60, 0.5);
			line(throttle, b1, 0);
		}
		line(throttle, holdEnd + 600, 0);
		return {
			duration: holdEnd + 600,
			points,
			throttlePoints: throttle,
			blips,
			onset,
			reveal: 0,
			windows: { hold: [onset + 400, holdEnd] },
			label: `${Math.round(target * 100)}% · ${n} blip${n === 1 ? '' : 's'}`,
			tol: TIERS[opts.tier] ?? TIERS[1],
			slack: 0,
		};
	},
	hidden(rep, t, level) {
		if (level <= 1 || t < rep.onset) return false;
		return level >= 3 || t >= rep.blips[0][0] - 300;
	},
	score(rep, samples, steerSamples, ch) {
		const { brake, throttle } = inputsOf(rep, samples, steerSamples, ch);
		const [h0, h1] = rep.windows.hold;
		const hold = grid(brake, rep.points, h0, h1);
		const holdError = mean(hold.map((p) => Math.abs(p.v - p.target)));
		const drops = rep.blips.map(([b0, b1]) => {
			const g = grid(brake, rep.points, b0 - 150, b1 + 250);
			return Math.max(0, ...g.map((p) => Math.abs(p.target - p.v)));
		});
		const done = rep.blips.filter(([b0, b1]) => grid(throttle, rep.throttlePoints, b0 - 150, b1 + 300).some((p) => p.v >= 0.25));
		const drop = mean(drops);
		const blipShare = done.length / rep.blips.length;
		const score = 0.4 * ramp(drop, 0.02, 0.15) + 0.25 * ramp(holdError, 0.015, 0.1) + 0.35 * blipShare;
		return {
			score: Math.round(100 * score),
			metrics: [
				pts('drop', 'Brake moved in blips', drop),
				pts('holdError', 'Brake error', holdError),
				pts('wobble', 'Wobble', std(hold.map((p) => p.v - p.target))),
				{ key: 'blipsDone', label: 'Blips done', value: done.length, of: rep.blips.length, unit: 'count' },
			],
		};
	},
};

// ---- F2 heel and toe ------------------------------------------------------------------------------

const ordinal = (g) => ['', '1st', '2nd', '3rd', '4th', '5th', '6th'][g];

/**
 * A braking zone with `n` downshift cues. The zone's hold is stretched until every cue fits,
 * at least `gap` ms apart and before the trail-off, so the car is never asked to shift early.
 */
export const buildHeelToeRep = (opts, rng) => {
	const n = Math.min(4, Math.max(1, Number(opts.shifts) || 2));
	const mode = opts.mode === 'paddle' ? 'paddle' : 'h';
	const startGear = Math.min(6, 2 + n);
	const v0 = Math.round(GEAR_TOP[startGear] * between(rng, 0.9, 0.95));
	const peak = Math.round(between(rng, 0.75, 0.95) * 100) / 100;
	const gap = mode === 'paddle' ? 700 : 950;
	const onset = 1000;
	let holdMs = 800;
	for (let attempt = 0; attempt < 40; attempt++) {
		const trailMs = 900;
		const holdEnd = onset + 120 + holdMs;
		const trailEnd = holdEnd + trailMs;
		const brake = [
			[0, 0],
			[onset, 0],
			[onset + 120, peak],
			[holdEnd, peak * 0.9],
		];
		curve(brake, trailEnd, (x) => peak * 0.9 * (1 - x) ** 1.4);
		const duration = trailEnd + 900;
		line(brake, duration, 0);
		const speed = speedCurve(brake, v0, duration, valueAt);
		const cues = [];
		let gear = startGear;
		let earliest = onset + 400;
		for (const [t, kmh] of speed) {
			if (cues.length >= n) break;
			if (t >= earliest && wheelRpm(kmh, gear - 1) <= SHIFT_RPM) {
				cues.push({ t, gear: gear - 1, rpm: Math.round(wheelRpm(kmh, gear - 1)) });
				gear--;
				earliest = t + gap;
			}
		}
		if (cues.length === n && last(cues).t <= holdEnd + trailMs * 0.4) {
			return {
				duration,
				points: round(brake),
				speed,
				startGear,
				mode,
				cues,
				peak,
				onset,
				reveal: 0,
				windows: { zone: [onset, trailEnd] },
				label: `${ordinal(startGear)} → ${ordinal(startGear - n)} · ${mode === 'paddle' ? 'paddles' : 'H-pattern'}`,
				tol: TIERS[opts.tier] ?? TIERS[1],
			};
		}
		holdMs += 150;
	}
	throw new Error('heel and toe: could not fit the downshifts');
};

/** Per cue: the downshift that answered it (matched by gear), its rev mismatch and delay. */
export const heelToeShifts = (rep, inputs) => {
	const sim = simulate(rep, inputs);
	return rep.cues.map((cue) => {
		const shift = sim.shifts.find((s) => s.gear === cue.gear);
		if (!shift) return { cue, shift: null, mismatch: null, delay: null };
		return {
			cue,
			shift,
			mismatch: Math.abs(shift.mismatch),
			delay: shift.t - cue.t,
			overrev: shift.wheel > REDLINE,
			clutchless: shift.clutchless,
		};
	});
};

const heeltoe = {
	id: 'heeltoe',
	track: 'F',
	name: 'Heel and toe',
	inputs: ['brake', 'throttle', 'clutch', 'shift'],
	sideView: 'revs',
	blurb: 'Downshift under braking and match the revs: brake steady, blip so the engine is at the lower gear’s rpm when the drive reconnects.',
	howTo: [
		'Brake on the white line. The rev counter on the right shows the engine (bar), the next gear’s rpm (white mark) and a cue when a downshift is due.',
		'H-pattern: clutch in, blip the throttle with the side of your right foot, move the lever one gear down, clutch out. The revs are compared when the clutch bites (under 35%).',
		'Paddles: blip, and pull the downshift paddle while the revs are up. The revs are compared at the moment of the pull.',
		'Any button press on the wheel or shifter counts as one downshift (Space or ↓ on the keyboard too). Only a downshift is modelled, so pull the same paddle each time.',
		'Score: 40% rev match (within 150 rpm is full marks, 1000 rpm off is zero), 20% shifting soon after the cue, 25% brake tracking, 15% the brake holding steady through the shifts.',
	],
	options: [
		{
			key: 'mode',
			label: 'Gearbox',
			default: 'h',
			choices: [
				{ value: 'h', label: 'H-pattern with clutch' },
				{ value: 'paddle', label: 'Paddles, blip only' },
			],
		},
		{
			key: 'shifts',
			label: 'Downshifts',
			default: 2,
			choices: [1, 2, 3].map((value) => ({ value, label: `${value} gear${value === 1 ? '' : 's'} down` })),
		},
		tierOption,
		levelOption,
		repsOption,
	],
	makeRep: buildHeelToeRep,
	/** Pedals that must be up before a rep starts: the clutch only matters with an H-pattern. */
	mustRelease: (rep) => (rep.mode === 'paddle' ? ['brake', 'throttle'] : ['brake', 'throttle', 'clutch']),
	hidden(rep, t, level) {
		if (level <= 1 || t < rep.onset) return false;
		return level >= 3 || t >= rep.cues[0].t;
	},
	/** Engine state for the rev counter at `now`. */
	live: (rep, ch, now) => simulate(rep, ch, now),
	score(rep, samples, steerSamples, ch) {
		const inputs = inputsOf(rep, samples, steerSamples, ch);
		const shifts = heelToeShifts(rep, inputs);
		const [z0, z1] = rep.windows.zone;
		const zone = grid(inputs.brake, rep.points, z0, z1);
		const brakeError = mean(zone.map((p) => errorAt(rep.points, p.t, p.v)));
		const drops = rep.cues.map((cue) => {
			const g = grid(inputs.brake, rep.points, cue.t, Math.min(z1, cue.t + 800));
			return g.length ? Math.max(0, ...g.map((p) => p.target - p.v)) : 0;
		});
		const slow = rep.mode === 'paddle' ? [400, 1200] : [600, 1800];
		const rev = mean(shifts.map((s) => (s.shift && !s.overrev ? ramp(s.mismatch, 150, 1000) : 0)));
		const timing = mean(shifts.map((s) => (s.shift ? ramp(Math.max(s.delay, -2 * s.delay), ...slow) : 0)));
		const braked = zone.some((p) => p.v > 0.2) ? 1 : 0;
		const drop = mean(drops);
		const score = 0.4 * rev + 0.2 * timing + 0.25 * ramp(brakeError, 0.03, 0.15) + 0.15 * braked * ramp(drop, 0.03, 0.2);
		const done = shifts.filter((s) => s.shift);
		return {
			score: Math.round(100 * score),
			shifts,
			metrics: [
				{ key: 'mismatch', label: 'Rev mismatch', value: done.length ? mean(done.map((s) => s.mismatch)) : null, unit: 'rpm' },
				ms('delay', 'Shift after cue', done.length ? mean(done.map((s) => s.delay)) : null),
				{ key: 'shiftsDone', label: 'Downshifts done', value: done.length, of: rep.cues.length, unit: 'count' },
				pts('brakeError', 'Brake error', brakeError),
				pts('drop', 'Brake drop in shifts', drop),
				pct('matched', 'Rev match score', rev),
			],
		};
	},
};

export const HEEL_TOE_DRILLS = [blip, heeltoe];
