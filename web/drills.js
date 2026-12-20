// Drills page: pick a drill, run a set of reps, see the results.
//
// A set runs as a loop of three phases per rep:
//   release  wait until the brake has been released for a moment
//   rep      the target plays; every pedal sample is recorded with its time from rep start
//   review   the finished rep is shown in full with its score, then the next rep starts

import { defaultCalibration, normalize } from './lib/calibration.js';
import { DRILLS, LEVELS, defaultOptions, drillById, isReleased } from './lib/drills.js';
import { DrillView } from './lib/drillView.js';
import { addSession, loadDrillOptions, saveDrillOptions, sessionsFor } from './lib/history.js';
import { PedalInput } from './lib/pedalInput.js';
import { inLimits, valueAt } from './lib/scoring.js';
import { loadSettings } from './lib/settings.js';
import { loadSteering, saveSteering, steeringFraction, steeringFromSnapshots } from './lib/steering.js';
import { drawFrictionCircle } from './lib/drillView.js';

const RELEASE_HOLD_MS = 400;
const REVIEW_MS = 1600;

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, children = []) => {
	const node = Object.assign(document.createElement(tag), props);
	for (const child of [].concat(children)) node.append(child);
	return node;
};

const TRACKS = {
	A: 'Pressure control',
	B: 'Release: your trail-braking fix',
	C: 'Brake trace',
	D: 'Entry: brake and steering together',
};

// ---- brake source: the real pedal, or the mouse with ?sim ------------------------------------

const simMode = new URLSearchParams(location.search).has('sim');
const input = new PedalInput();
const settings = loadSettings();
const listeners = new Set();
let simValue = 0;
let simSteer = 0;
let steering = loadSteering();

const brakePadIndex = () => {
	const setting = settings.brake;
	if (!setting) return -1;
	const pad = input.pads().find((p) => p.id === setting.padId);
	return pad ? pad.index : -1;
};
const brakeCalibration = () =>
	settings.brake.rest === undefined ? defaultCalibration(settings.brake.axis) : settings.brake;

const currentBrake = () => {
	if (simMode) return simValue;
	const index = brakePadIndex();
	if (index < 0) return null;
	const raw = input.pad(index)?.axes[settings.brake.axis];
	return raw === undefined ? null : normalize(raw, brakeCalibration());
};

const steeringPadIndex = () => {
	if (!steering) return -1;
	const pad = input.pads().find((p) => p.id === steering.padId);
	return pad ? pad.index : -1;
};

/** Steering as a share of the corner lock (0 straight, 1 full lock), or null without a calibrated wheel. */
const currentSteer = (lockDeg) => {
	if (simMode) return simSteer;
	const index = steeringPadIndex();
	if (index < 0) return null;
	const raw = input.pad(index)?.axes[steering.axis];
	return raw === undefined ? null : steeringFraction(raw, steering, lockDeg);
};

const emit = () => {
	for (const listener of listeners) listener();
};

if (simMode) {
	// Exposed for automated checks: window.__sim(0.4) presses the brake to 40%,
	// window.__simSteer(0.5) turns the wheel to half the corner lock.
	window.__sim = (v) => {
		simValue = Math.max(0, Math.min(1, v));
	};
	window.__simSteer = (v) => {
		simSteer = Math.max(0, Math.min(1.3, v));
	};
	window.__run = () => run;
	setInterval(emit, 4);
} else {
	input.onSample(({ padIndex }) => {
		if (padIndex === brakePadIndex() || padIndex === steeringPadIndex()) emit();
	});
	input.start();
}

// ---- wheel calibration ------------------------------------------------------------------------

const snapshot = () => input.pads().map((p) => ({ padId: p.id, axes: p.axes.slice() }));
let calibrating = null;

const calibrateWheel = (then) => {
	calibrating = { step: 0, centered: null, then };
	$('wheel-cal').hidden = false;
	$('wheel-step').textContent = 'Wheel calibration, step 1 of 2: hold the wheel dead straight, then click Next.';
};

$('wheel-next').addEventListener('click', () => {
	if (!calibrating) return;
	if (simMode) {
		steering = { padId: 'sim', axis: 0, center: 0, per90: 0.2 };
	} else if (calibrating.step === 0) {
		calibrating.centered = snapshot();
		calibrating.step = 1;
		$('wheel-step').textContent =
			'Step 2 of 2: turn the wheel exactly a quarter turn (90°) to the right, hold it there, and click Next.';
		return;
	} else {
		const result = steeringFromSnapshots(calibrating.centered, snapshot());
		if (!result) {
			$('wheel-step').textContent = 'The wheel did not seem to move. Step 1 of 2: hold it straight, then click Next.';
			calibrating.step = 0;
			return;
		}
		steering = result;
		saveSteering(result);
	}
	const then = calibrating.then;
	calibrating = null;
	$('wheel-cal').hidden = true;
	renderMenu();
	then?.();
});
$('wheel-cancel').addEventListener('click', () => {
	calibrating = null;
	$('wheel-cal').hidden = true;
});

// ---- menu -------------------------------------------------------------------------------------

const savedOptions = loadDrillOptions();
const optionsFor = (drill) => ({ ...defaultOptions(drill), ...(savedOptions[drill.id] ?? {}) });

const summary = (drill) => {
	const sessions = sessionsFor(drill.id);
	if (!sessions.length) return 'Not tried yet';
	const best = Math.max(...sessions.map((s) => s.score));
	const lastSession = sessions[sessions.length - 1];
	return `Last ${lastSession.score} · best ${best} · ${sessions.length} set${sessions.length === 1 ? '' : 's'}`;
};

const howToBlock = (drill) =>
	el('details', { className: 'howto' }, [
		el('summary', { textContent: 'How it works' }),
		el('ul', {}, drill.howTo.map((line) => el('li', { textContent: line }))),
		el('p', {
			className: 'hint small',
			textContent:
				'Chart: time runs left to right, height is brake pressure (0–100%, linear). The big number above the chart is the target right now. White line = target, blue band = allowed error, red = your pedal, bar on the right = your pedal now.',
		}),
	]);

const renderMenu = () => {
	const list = $('drill-list');
	list.replaceChildren();
	for (const [track, title] of Object.entries(TRACKS)) {
		list.append(el('h2', { className: 'track-title', textContent: `${track}. ${title}` }));
		for (const drill of DRILLS.filter((d) => d.track === track)) {
			const opts = optionsFor(drill);
			const selects = drill.options.map((option) => {
				const select = el(
					'select',
					{ ariaLabel: option.label },
					option.choices.map((c) => el('option', { value: String(c.value), textContent: c.label })),
				);
				select.value = String(opts[option.key]);
				select.addEventListener('change', () => {
					const choice = option.choices.find((c) => String(c.value) === select.value);
					opts[option.key] = choice.value;
					savedOptions[drill.id] = { ...opts };
					saveDrillOptions(savedOptions);
				});
				return el('label', { className: 'opt' }, [el('span', { textContent: option.label }), select]);
			});
			const start = el('button', { className: 'primary', textContent: 'Start' });
			start.addEventListener('click', () =>
				drill.needsSteering && !steering && !simMode
					? calibrateWheel(() => startSet(drill, { ...opts }))
					: startSet(drill, { ...opts }),
			);
			const actions = [start];
			if (drill.needsSteering) {
				const cal = el('button', { textContent: steering ? 'Recalibrate wheel' : 'Calibrate wheel' });
				cal.addEventListener('click', () => calibrateWheel());
				actions.unshift(cal);
			}
			list.append(
				el('article', { className: 'card drill-card' }, [
					el('div', { className: 'drill-head' }, [
						el('h3', { textContent: drill.name }),
						el('span', { className: 'hint small', textContent: summary(drill) }),
					]),
					el('p', { className: 'hint', textContent: drill.blurb }),
					howToBlock(drill),
					el('div', { className: 'opts' }, selects),
					el('div', { className: 'drill-actions' }, actions),
				]),
			);
		}
	}
};

const show = (id) => {
	for (const section of ['menu', 'run', 'results']) $(section).hidden = section !== id;
};

// ---- running a set ----------------------------------------------------------------------------

const view = new DrillView($('drill-canvas'));
const resultView = new DrillView($('res-canvas'));
/** The set in progress, or null. */
let run = null;

const startSet = (drill, opts) => {
	run = {
		drill,
		opts,
		index: 0,
		results: [],
		phase: 'release',
		releasedSince: null,
		rep: drill.makeRep(opts, Math.random),
		samples: [],
		steerSamples: [],
		repStart: 0,
		ctx: { reachedBand: false },
		reviewUntil: 0,
		lastScore: null,
	};
	$('run-title').textContent = `${drill.track}. ${drill.name}`;
	$('run-sub').textContent = drill.options
		.filter((o) => o.key !== 'reps')
		.map((o) => o.choices.find((c) => c.value === opts[o.key])?.label)
		.join(' · ');
	$('run-metrics').replaceChildren();
	$('run-howto').replaceChildren(howToBlock(drill));
	$('circle-canvas').hidden = !drill.needsSteering;
	show('run');
	requestAnimationFrame(frame);
};

const record = (list, t, v) => {
	if (v === null) return;
	const last = list[list.length - 1];
	if (!last || last.v !== v) list.push({ t, v });
};

listeners.add(() => {
	if (!run || run.phase !== 'rep') return;
	const t = performance.now() - run.repStart;
	record(run.samples, t, currentBrake());
	if (run.drill.needsSteering) record(run.steerSamples, t, currentSteer(run.rep.lockDeg));
});

const hiddenAt = (t) => run.drill.hidden(run.rep, t, run.opts.level, run.ctx);

const finishRep = () => {
	const result = run.drill.score(run.rep, run.samples, run.steerSamples);
	run.results.push({ rep: run.rep, samples: run.samples, steerSamples: run.steerSamples, ...result });
	run.lastScore = result;
	run.phase = 'review';
	run.reviewUntil = performance.now() + REVIEW_MS;
	renderMetrics($('run-metrics'), result.metrics);
};

const nextRep = () => {
	run.index++;
	if (run.index >= run.opts.reps) return finishSet();
	run.rep = run.drill.makeRep(run.opts, Math.random);
	run.samples = [];
	run.steerSamples = [];
	run.ctx = { reachedBand: false };
	run.phase = 'release';
	run.releasedSince = null;
};

const frame = (now) => {
	if (!run) return;
	const current = currentBrake();
	let repTime = 0;
	let overlay;

	if (run.phase === 'release') {
		if (current !== null && isReleased(current)) {
			run.releasedSince ??= now;
			if (now - run.releasedSince >= RELEASE_HOLD_MS) {
				run.phase = 'rep';
				run.repStart = now;
				run.samples = [{ t: 0, v: current }];
				run.steerSamples = [];
			}
		} else {
			run.releasedSince = null;
			overlay = current === null ? 'Brake not found' : 'Release the brake';
		}
	}
	if (run.phase === 'rep') {
		repTime = now - run.repStart;
		const target = valueAt(run.rep.points, repTime);
		if (repTime >= run.rep.onset && current !== null && inLimits(current, target, run.rep.tol))
			run.ctx.reachedBand = true;
		if (repTime < run.rep.onset && run.rep.reveal >= run.rep.onset) overlay = 'Get ready';
		if (repTime >= run.rep.duration) finishRep();
	}
	if (run.phase === 'review') {
		const r = run.lastScore;
		overlay = r.locked ? 'Locked up!' : `${r.score}`;
		if (now >= run.reviewUntil) nextRep();
		if (!run) return;
	}

	const reviewing = run.phase === 'review';
	const shown = reviewing ? run.results[run.results.length - 1] : null;
	const state = {
		rep: shown ? shown.rep : run.rep,
		samples: shown ? shown.samples : run.phase === 'rep' ? run.samples : [],
		steerSamples: shown ? shown.steerSamples : run.phase === 'rep' ? run.steerSamples : [],
		now: reviewing ? Infinity : repTime,
		hidden: hiddenAt,
		current,
		currentSteer: run.drill.needsSteering ? currentSteer(run.rep.lockDeg) : null,
		showAll: reviewing,
		overlay,
	};
	view.draw(state);
	if (run.drill.needsSteering) drawFrictionCircle($('circle-canvas'), state);
	$('run-count').textContent = `Rep ${Math.min(run.index + 1, run.opts.reps)} / ${run.opts.reps} · ${run.rep.label}`;
	requestAnimationFrame(frame);
};

const stopSet = () => {
	if (!run) return;
	if (run.results.length) finishSet();
	else {
		run = null;
		renderMenu();
		show('menu');
	}
};

// ---- results ----------------------------------------------------------------------------------

const fmtMetric = (m) => {
	if (m.value === null || !Number.isFinite(m.value)) return '–';
	if (m.unit === 'ms' && m.of !== undefined) return `${(m.value / 1000).toFixed(2)} of ${(m.of / 1000).toFixed(2)} s`;
	if (m.unit === 'ms') return `${Math.round(m.value)} ms`;
	if (m.unit === 'pts') return `${m.value.toFixed(1)} pts`;
	if (m.unit === '%') return `${Math.round(m.value)}%`;
	return String(m.value);
};

const renderMetrics = (container, metrics) => {
	container.replaceChildren(
		...metrics.map((m) => el('div', { className: 'metric' }, [el('small', { textContent: m.label }), el('span', { textContent: fmtMetric(m) })])),
	);
};

/** Averages each metric across reps, ignoring reps where it could not be measured. */
const averageMetrics = (results) =>
	results[0].metrics.map((first) => {
		const values = results.map((r) => r.metrics.find((m) => m.key === first.key)).filter((m) => m && Number.isFinite(m.value));
		const avg = (key) => values.reduce((s, m) => s + (m[key] ?? 0), 0) / values.length;
		return {
			...first,
			value: values.length ? avg('value') : null,
			of: first.of !== undefined && values.length ? avg('of') : undefined,
		};
	});

let shownSet = null;

const showRep = (i) => {
	const r = shownSet.results[i];
	const state = {
		rep: r.rep,
		samples: r.samples,
		steerSamples: r.steerSamples,
		now: Infinity,
		hidden: () => false,
		current: null,
		currentSteer: null,
		showAll: true,
	};
	resultView.draw(state);
	$('res-circle').hidden = !shownSet.drill.needsSteering;
	if (shownSet.drill.needsSteering) drawFrictionCircle($('res-circle'), state);
	for (const [j, row] of [...$('res-reps').children].entries()) row.classList.toggle('active', i === j);
};

const finishSet = () => {
	const set = run;
	run = null;
	shownSet = set;
	const score = Math.round(set.results.reduce((s, r) => s + r.score, 0) / set.results.length);
	addSession({
		drill: set.drill.id,
		date: new Date().toISOString(),
		opts: set.opts,
		score,
		reps: set.results.map((r) => ({
			label: r.rep.label,
			score: r.score,
			metrics: Object.fromEntries(r.metrics.map((m) => [m.key, m.value])),
		})),
	});
	$('res-title').textContent = `${set.drill.track}. ${set.drill.name}`;
	$('res-sub').textContent = `${set.results.length} reps · ${LEVELS[set.opts.level]} · ${summary(set.drill)}`;
	$('res-score').textContent = String(score);
	renderMetrics($('res-metrics'), averageMetrics(set.results));
	$('res-reps').replaceChildren(
		...set.results.map((r, i) => {
			const row = el('button', { className: 'rep-row' }, [
				el('span', { textContent: `${i + 1}` }),
				el('span', { textContent: r.rep.label }),
				el('strong', { textContent: r.locked ? 'locked' : String(r.score) }),
			]);
			row.addEventListener('click', () => showRep(i));
			return row;
		}),
	);
	show('results');
	showRep(set.results.reduce((worst, r, i, all) => (r.score < all[worst].score ? i : worst), 0));
};

$('run-stop').addEventListener('click', stopSet);
$('res-again').addEventListener('click', () => startSet(shownSet.drill, shownSet.opts));
$('res-back').addEventListener('click', () => {
	renderMenu();
	show('menu');
});
document.addEventListener('keydown', (e) => {
	if (e.key === 'Escape') stopSet();
});
window.addEventListener('resize', () => {
	if (shownSet && !$('results').hidden) showRep([...$('res-reps').children].findIndex((r) => r.classList.contains('active')));
});

// ---- mouse simulator ----------------------------------------------------------------------------

if (simMode) {
	$('sim-note').hidden = false;
	const canvas = $('drill-canvas');
	let down = false;
	canvas.addEventListener('pointerdown', (e) => {
		down = true;
		canvas.setPointerCapture(e.pointerId);
		window.__sim(view.valueAtY(e.clientY));
	});
	canvas.addEventListener('pointermove', (e) => down && window.__sim(view.valueAtY(e.clientY)));
	canvas.addEventListener('pointerup', () => {
		down = false;
		window.__sim(0);
	});
} else if (!settings.brake) {
	$('no-brake').hidden = false;
}

renderMenu();
show('menu');
