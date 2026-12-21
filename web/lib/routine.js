// Daily routine: a 10–15 minute warm-up that strings the drills together at your current
// settings, and the level-up hints shown after a set. Pure: no DOM.

/** The routine's steps, in order: pressure first, then release, trace, corner, heel and toe. */
export const ROUTINE = [
	{ drill: 'hit', reps: 5 },
	{ drill: 'hold', reps: 5 },
	{ drill: 'release', reps: 8 },
	{ drill: 'trace', reps: 5 },
	{ drill: 'entry', reps: 5 },
	{ drill: 'rollon', reps: 5 },
	{ drill: 'exit', reps: 5 },
	{ drill: 'corner', reps: 5 },
	{ drill: 'blip', reps: 5 },
	{ drill: 'heeltoe', reps: 5 },
];

const PASS = 85;
const RUN = 3;

/**
 * After three sets in a row at 85+ with the same feedback level and accuracy, suggest the next
 * step: less feedback first (level 2 unlocks blind practice), then a tighter tier.
 */
export const levelUpHint = (drill, opts, sessions) => {
	const same = sessions.filter((s) => s.opts?.level === opts.level && s.opts?.tier === opts.tier);
	const recent = same.slice(-RUN);
	if (recent.length < RUN || recent.some((s) => s.score < PASS)) return null;
	if (opts.level < 3) return `Three sets in a row at ${PASS}+ on this setting. Ready for feedback level ${opts.level + 1}.`;
	if (opts.tier !== undefined && opts.tier < 5) return `Three sets in a row at ${PASS}+ blind. Ready for accuracy tier ${opts.tier + 1}.`;
	return `Three sets in a row at ${PASS}+ blind on the tightest tier. Try a consistency set (same rep every time).`;
};

/** Daily practice streak: consecutive local days, up to today (or yesterday), with a finished set. */
export const streak = (sessions, today = new Date()) => {
	const day = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
	const days = new Set(sessions.map((s) => day(new Date(s.date))));
	const d = new Date(today.getFullYear(), today.getMonth(), today.getDate());
	if (!days.has(day(d))) d.setDate(d.getDate() - 1);
	let n = 0;
	while (days.has(day(d))) {
		n++;
		d.setDate(d.getDate() - 1);
	}
	return n;
};
