// Scripted drivers for the drill tests.

import { valueAt } from '../web/lib/scoring.js';
import { heelToeShifts } from '../web/lib/heelToe.js';

/** A perfect driver: samples the target every 4 ms, optionally shifted in time and scaled. */
export const follow = (points, duration, { lag = 0, scale = 1, cutoffBelow = 0 } = {}) => {
	const out = [];
	for (let t = 0; t <= duration; t += 4) {
		let v = valueAt(points, t - lag) * scale;
		if (v < cutoffBelow) v = 0;
		out.push({ t, v });
	}
	return out;
};

/** Square pulses: [{ from, to, v }] as samples. */
export const pulses = (list) => {
	const out = [{ t: 0, v: 0 }];
	for (const p of list) out.push({ t: p.from, v: p.v }, { t: p.to, v: 0 });
	return out.sort((a, b) => a.t - b.t);
};

/**
 * Heel and toe done right: for each cue, clutch in, blip, shift, clutch out (H-pattern), or blip
 * and pull the paddle. The blip height is tuned, cue by cue, to the lowest rev mismatch.
 */
export const heelToeDriver = (rep, { brakeLag = 60, delay = 0 } = {}) => {
	const brake = follow(rep.points, rep.duration, { lag: brakeLag });
	const blips = [];
	const clutch = [];
	const shifts = [];
	for (const [i, cue] of rep.cues.entries()) {
		const t = cue.t + delay;
		if (rep.mode === 'paddle') shifts.push({ t: t + 220 });
		else {
			clutch.push({ from: t + 30, to: t + 330, v: 1 });
			shifts.push({ t: t + 150 });
		}
		let best = { level: 0, mismatch: Infinity };
		for (let level = 0.05; level <= 1; level += 0.01) {
			const trial = [...blips, { from: t + 60, to: t + 260, v: level }];
			const result = heelToeShifts(rep, { brake, throttle: pulses(trial), clutch: pulses(clutch), shifts })[i];
			if (result.mismatch !== null && result.mismatch < best.mismatch) best = { level, mismatch: result.mismatch };
		}
		blips.push({ from: t + 60, to: t + 260, v: best.level });
	}
	return { brake, throttle: pulses(blips), clutch: pulses(clutch), shifts, steer: [] };
};

/** Every channel a drill reads, driven perfectly with a reaction lag. */
export const perfectInputs = (rep, lag) => {
	if (rep.cues) return heelToeDriver(rep);
	const main = follow(rep.points, rep.duration, { lag });
	const throttle = rep.throttlePoints ? follow(rep.throttlePoints, rep.duration, { lag }) : rep.main === 'throttle' ? main : [];
	return {
		brake: rep.main === 'throttle' ? [] : main,
		throttle,
		clutch: [],
		steer: rep.steerPoints ? follow(rep.steerPoints, rep.duration, { lag }) : [],
		shifts: [],
	};
};
