// Pedal assignments and calibration, kept in localStorage. Pads are matched by their id
// string, not their index, because the index can change between reconnects.

const KEY = 'pedalTrainer.pedals.v1';

export const PEDALS = [
	{ key: 'throttle', label: 'Throttle', color: '--throttle' },
	{ key: 'brake', label: 'Brake', color: '--brake' },
	{ key: 'clutch', label: 'Clutch', color: '--clutch' },
];

/** @typedef {{ padId: string, axis: number, rest: number, full: number, deadzone: number }} TPedalSetting */

/** @returns {Record<string, TPedalSetting>} */
export const loadSettings = () => {
	try {
		const parsed = JSON.parse(localStorage.getItem(KEY) ?? '{}');
		return parsed && typeof parsed === 'object' ? parsed : {};
	} catch {
		return {};
	}
};

export const saveSettings = (settings) => {
	try {
		localStorage.setItem(KEY, JSON.stringify(settings));
	} catch {
		// Storage unavailable (private window): settings last until reload.
	}
};
