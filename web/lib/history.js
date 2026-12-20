// Finished drill sets, kept in localStorage for progress tracking. Only scores and metrics are
// kept, not the traces, so years of sessions still fit.

const KEY = 'pedalTrainer.history.v1';
const OPTIONS_KEY = 'pedalTrainer.drillOptions.v1';
const MAX_SESSIONS = 2000;

const read = (key, fallback) => {
	try {
		const parsed = JSON.parse(localStorage.getItem(key) ?? 'null');
		return parsed ?? fallback;
	} catch {
		return fallback;
	}
};
const write = (key, value) => {
	try {
		localStorage.setItem(key, JSON.stringify(value));
	} catch {
		// Storage unavailable (private window): history lasts until reload.
	}
};

/** @returns {{ drill: string, date: string, opts: object, score: number, reps: { label: string, score: number, metrics: Record<string, number> }[] }[]} */
export const loadHistory = () => {
	const list = read(KEY, []);
	return Array.isArray(list) ? list : [];
};

export const addSession = (session) => {
	const list = loadHistory();
	list.push(session);
	write(KEY, list.slice(-MAX_SESSIONS));
};

export const sessionsFor = (drillId) => loadHistory().filter((s) => s.drill === drillId);

export const loadDrillOptions = () => read(OPTIONS_KEY, {});
export const saveDrillOptions = (all) => write(OPTIONS_KEY, all);
