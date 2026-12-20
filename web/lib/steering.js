// Steering wheel calibration. The wheel is one axis of the wheel base's controller; which raw
// value means "straight" and how far a quarter turn moves it depends on the base's rotation
// setting, so we measure both: centre, then exactly 90° to the right.

const KEY = 'pedalTrainer.steering.v1';

/** @typedef {{ padId: string, axis: number, center: number, per90: number }} TSteering */

/** @returns {TSteering|null} */
export const loadSteering = () => {
	try {
		const parsed = JSON.parse(localStorage.getItem(KEY) ?? 'null');
		return parsed && Number.isFinite(parsed.per90) ? parsed : null;
	} catch {
		return null;
	}
};

export const saveSteering = (steering) => {
	try {
		localStorage.setItem(KEY, JSON.stringify(steering));
	} catch {
		// Storage unavailable: calibration lasts until reload.
	}
};

/** Wheel angle in degrees (right positive) from a raw axis value. */
export const steeringDegrees = (raw, cal) => ((raw - cal.center) / cal.per90) * 90;

/** Steering as a share of the corner lock, either direction: 0 straight, 1 at `lockDeg`. Capped at 1.3. */
export const steeringFraction = (raw, cal, lockDeg) => Math.min(1.3, Math.abs(steeringDegrees(raw, cal)) / lockDeg);

/**
 * Builds a calibration from two snapshots of every axis ([{ padId, axes }]): the wheel centred,
 * and turned 90° right. The axis that moved the most is the wheel. Null if nothing moved.
 */
export const steeringFromSnapshots = (centered, turned) => {
	let best = null;
	for (const pad of centered) {
		const other = turned.find((p) => p.padId === pad.padId);
		if (!other) continue;
		pad.axes.forEach((center, axis) => {
			const per90 = other.axes[axis] - center;
			if (Number.isFinite(per90) && Math.abs(per90) > 0.02 && (!best || Math.abs(per90) > Math.abs(best.per90)))
				best = { padId: pad.padId, axis, center, per90 };
		});
	}
	return best;
};
