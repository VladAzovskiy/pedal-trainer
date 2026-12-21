// Drills page: pick a drill, run a set of reps, see the results.
//
// A set runs as a loop of three phases per rep:
//   release  wait until the brake has been released for a moment
//   rep      the target plays; every pedal sample is recorded with its time from rep start
//   review   the finished rep is shown in full with its score, then the next rep starts

import { defaultCalibration, normalize } from './lib/calibration.js';
import { DRILLS, LEVELS, defaultOptions, drillById, importedChoices, isReleased, mulberry32, setImported } from './lib/drills.js';
import { DrillView, drawFrictionCircle, drawRevCounter } from './lib/drillView.js';
import { addSession, loadDrillOptions, saveDrillOptions, sessionsFor } from './lib/history.js';
import { PedalInput } from './lib/pedalInput.js';
import { inLimits, std, valueAt } from './lib/scoring.js';
import { loadSettings } from './lib/settings.js';
import { loadSteering, saveSteering, steeringFraction, steeringFromSnapshots } from './lib/steering.js';
import { renderProgress } from './progress.js';
import { importTraceFiles, loadImported, removeImported } from './lib/imported.js';
import { levelUpHint, ROUTINE } from './lib/routine.js';

setImported(loadImported());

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
	E: 'Exit and full corner: throttle and steering',
	F: 'Heel and toe',
};
const PEDAL_LABEL = { brake: 'Brake', throttle: 'Throttle', clutch: 'Clutch' };
const PEDAL_KEYS = ['brake', 'throttle', 'clutch'];

// ---- brake source: the real pedal, or the mouse with ?sim ------------------------------------

const simMode = new URLSearchParams(location.search).has('sim');
const input = new PedalInput();
const settings = loadSettings();
const listeners = new Set();
/** Mouse-simulated values: the mouse drives the rep's main pedal, the keyboard the others. */
const sim = { main: 0, brake: 0, throttle: 0, clutch: 0, steer: 0 };
let steering = loadSteering();

const padIndexOf = (padId) => {
	const pad = input.pads().find((p) => p.id === padId);
	return pad ? pad.index : -1;
};
const calibrationOf = (key) => (settings[key].rest === undefined ? defaultCalibration(settings[key].axis) : settings[key]);

/** A pedal's value 0..1, or null if it is not assigned or its controller is not connected. */
const currentPedal = (key, main = 'brake') => {
	if (simMode) return key === main ? sim.main : sim[key];
	if (!settings[key]) return null;
	const index = padIndexOf(settings[key].padId);
	if (index < 0) return null;
	const raw = input.pad(index)?.axes[settings[key].axis];
	return raw === undefined ? null : normalize(raw, calibrationOf(key));
};

const steeringPadIndex = () => (steering ? padIndexOf(steering.padId) : -1);

/** Steering as a share of the corner lock (0 straight, 1 full lock), or null without a calibrated wheel. */
const currentSteer = (lockDeg) => {
	if (simMode) return sim.steer;
	const index = steeringPadIndex();
	if (index < 0) return null;
	const raw = input.pad(index)?.axes[steering.axis];
	return raw === undefined ? null : steeringFraction(raw, steering, lockDeg);
};

const emit = () => {
	for (const listener of listeners) listener();
};

/** Shift presses: any new button press on any controller, or Space / ↓ / Q on the keyboard. */
const shiftListeners = new Set();
const shift = () => {
	for (const listener of shiftListeners) listener();
};
const buttonsDown = new Map();
const watchButtons = () => {
	for (const pad of input.pads()) {
		const gp = input.pad(pad.index);
		if (!gp) continue;
		const before = buttonsDown.get(pad.index) ?? [];
		const now = gp.buttons.map((b) => b.pressed);
		if (now.some((down, i) => down && !before[i])) shift();
		buttonsDown.set(pad.index, now);
	}
};
document.addEventListener('keydown', (e) => {
	if (e.repeat) return;
	if (e.code === 'Space' || e.code === 'ArrowDown' || e.code === 'KeyQ') {
		if (run?.phase === 'rep') e.preventDefault();
		shift();
	}
});

if (simMode) {
	// Exposed for automated checks: window.__sim(0.4) presses the rep's main pedal to 40%,
	// __simSteer(0.5) turns the wheel to half the corner lock, __simThrottle / __simClutch set
	// the other pedals. Keyboard: hold A for 60% throttle, S for the clutch, J / L steer.
	window.__sim = (v) => {
		sim.main = Math.max(0, Math.min(1, v));
	};
	window.__simSteer = (v) => {
		sim.steer = Math.max(0, Math.min(1.3, v));
	};
	window.__simThrottle = (v) => {
		sim.throttle = Math.max(0, Math.min(1, v));
	};
	window.__simClutch = (v) => {
		sim.clutch = Math.max(0, Math.min(1, v));
	};
	window.__shift = shift;
	window.__run = () => run;
	const keys = { KeyA: ['throttle', 0.6], KeyS: ['clutch', 1] };
	document.addEventListener('keydown', (e) => {
		if (keys[e.code]) sim[keys[e.code][0]] = keys[e.code][1];
		if (e.code === 'KeyJ') sim.steer = Math.max(0, sim.steer - 0.1);
		if (e.code === 'KeyL') sim.steer = Math.min(1.3, sim.steer + 0.1);
	});
	document.addEventListener('keyup', (e) => {
		if (keys[e.code]) sim[keys[e.code][0]] = 0;
	});
	setInterval(emit, 4);
} else {
	input.onSample(() => {
		watchButtons();
		emit();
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

/** Pedals a drill needs that are not assigned on the pedal check page. */
const pedalsFor = (drill, opts) => {
	const inputs = (drill.inputs ?? ['brake']).filter((k) => PEDAL_KEYS.includes(k));
	return drill.id === 'heeltoe' && opts.mode === 'paddle' ? inputs.filter((k) => k !== 'clutch') : inputs;
};
const missingPedals = (drill, opts) => (simMode ? [] : pedalsFor(drill, opts).filter((k) => !settings[k]));

const howToBlock = (drill) =>
	el('details', { className: 'howto' }, [
		el('summary', { textContent: 'How it works' }),
		el('ul', {}, drill.howTo.map((line) => el('li', { textContent: line }))),
		el('p', {
			className: 'hint small',
			textContent:
				drill.main === 'throttle'
					? 'Chart: time runs left to right, height is throttle (0–100%, linear). The big number above the chart is the target right now. White line = target, blue band = allowed error, green = your throttle, bar on the right = your throttle now.'
					: 'Chart: time runs left to right, height is pedal travel (0–100%, linear). The big number above the chart is the target right now. White line = brake target, blue band = allowed error, red = your brake, bar on the right = your brake now.',
		}),
	]);

/** An option's choices, with imported real traces added to the zone (brake) and shape (throttle) lists. */
const choicesOf = (drill, option) => {
	if (drill.id === 'trace' && option.key === 'zone') return [...option.choices, ...importedChoices('brake')];
	if (drill.id === 'rollon' && option.key === 'shape') return [...option.choices, ...importedChoices('throttle')];
	return option.choices;
};

// ---- daily routine ------------------------------------------------------------------------------

const ROUTINE_KEY = '__routine';
/** The routine in progress: { steps: [{ drill, reps }], index, done: [{ drill, score, reps }] }, or null. */
let routine = null;

/** Why a routine step cannot run right now, or null. */
const stepProblem = (drill) => {
	const missing = missingPedals(drill, optionsFor(drill));
	if (missing.length) return `needs the ${missing.map((k) => PEDAL_LABEL[k].toLowerCase()).join(' and ')}`;
	if (drill.needsSteering && !steering && !simMode) return 'needs the wheel calibrated';
	return null;
};

const routineCard = () => {
	const skipped = new Set(savedOptions[ROUTINE_KEY]?.skip ?? []);
	const rows = ROUTINE.map((step) => {
		const drill = drillById(step.drill);
		const problem = stepProblem(drill);
		const box = el('input', { type: 'checkbox', checked: !skipped.has(step.drill) && !problem, disabled: Boolean(problem) });
		box.addEventListener('change', () => {
			if (box.checked) skipped.delete(step.drill);
			else skipped.add(step.drill);
			savedOptions[ROUTINE_KEY] = { skip: [...skipped] };
			saveDrillOptions(savedOptions);
		});
		return el('label', { className: `routine-step${problem ? ' off' : ''}` }, [
			box,
			el('span', { textContent: `${drill.track}. ${drill.name} · ${step.reps} reps` }),
			problem ? el('small', { className: 'hint', textContent: ` (${problem})` }) : '',
		]);
	});
	const start = el('button', { className: 'primary', textContent: 'Start routine' });
	start.addEventListener('click', () => {
		const steps = ROUTINE.filter((step) => !skipped.has(step.drill) && !stepProblem(drillById(step.drill)));
		if (!steps.length) return;
		routine = { steps, index: 0, done: [] };
		startRoutineStep();
	});
	return el('article', { className: 'card drill-card routine-card' }, [
		el('div', { className: 'drill-head' }, [el('h3', { textContent: 'Daily routine' }), el('span', { className: 'hint small', textContent: 'about 10–15 minutes' })]),
		el('p', {
			className: 'hint',
			textContent: 'A warm-up that runs the drills back to back, each with the settings you last chose for it. Untick what you want to skip.',
		}),
		el('div', { className: 'routine-steps' }, rows),
		el('div', { className: 'drill-actions' }, [start]),
	]);
};

const startRoutineStep = () => {
	const step = routine.steps[routine.index];
	const drill = drillById(step.drill);
	startSet(drill, { ...optionsFor(drill), reps: step.reps });
};

const nextRoutineStep = () => {
	if (!routine) return;
	if (routine.index < routine.steps.length) startRoutineStep();
};

/** The results page's routine controls: next drill, or the routine's summary once it is done. */
const renderRoutineBar = () => {
	const next = $('res-next');
	const box = $('res-routine');
	if (!routine) {
		next.hidden = true;
		box.hidden = true;
		return;
	}
	const upcoming = routine.steps[routine.index];
	next.hidden = !upcoming;
	if (upcoming) next.textContent = `Next: ${drillById(upcoming.drill).name} (${routine.index + 1} / ${routine.steps.length})`;
	box.hidden = Boolean(upcoming);
	if (!upcoming) {
		const total = Math.round(routine.done.reduce((s, d) => s + d.score, 0) / routine.done.length);
		box.replaceChildren(
			el('h3', { textContent: `Routine done · average ${total}` }),
			el(
				'div',
				{ className: 'rep-list' },
				routine.done.map((d) =>
					el('div', { className: 'rep-row' }, [
						el('span', { textContent: d.drill.track }),
						el('span', { textContent: `${d.drill.name} · ${d.reps} reps` }),
						el('strong', { textContent: String(d.score) }),
					]),
				),
			),
		);
		routine = null;
	}
};

// ---- imported traces ------------------------------------------------------------------------------

const importCard = () => {
	const traces = loadImported();
	const file = el('input', { type: 'file', accept: '.csv,.tsv,.txt', multiple: true, hidden: true });
	const folder = el('input', { type: 'file', multiple: true, hidden: true });
	folder.webkitdirectory = true;
	const pickBtn = el('button', { textContent: 'Import CSV' });
	pickBtn.addEventListener('click', () => file.click());
	const folderBtn = el('button', { textContent: 'Import racingTools recording' });
	folderBtn.addEventListener('click', () => folder.click());
	const onPick = async (input) => {
		$('import-status').textContent = 'Reading…';
		const { added, errors } = await importTraceFiles([...input.files]);
		setImported(loadImported());
		renderMenu();
		const msg = [
			added.length ? `Added ${added.filter((z) => z.kind === 'brake').length} braking zones and ${added.filter((z) => z.kind === 'throttle').length} roll-ons.` : '',
			...errors,
		]
			.filter(Boolean)
			.join(' ');
		$('import-status').textContent = msg || 'Nothing found to import.';
	};
	file.addEventListener('change', () => onPick(file));
	folder.addEventListener('change', () => onPick(folder));
	const list = el(
		'ul',
		{ className: 'import-list' },
		traces.map((z) => {
			const del = el('button', { className: 'ghost small-btn', textContent: 'Remove' });
			del.addEventListener('click', () => {
				removeImported(z.id);
				setImported(loadImported());
				renderMenu();
			});
			return el('li', {}, [el('span', { textContent: `${z.kind === 'brake' ? 'Brake' : 'Throttle'} · ${z.name}` }), del]);
		}),
	);
	return el('article', { className: 'card drill-card' }, [
		el('div', { className: 'drill-head' }, [
			el('h3', { textContent: 'Real traces' }),
			el('span', { className: 'hint small', textContent: `${traces.length} imported` }),
		]),
		el('p', {
			className: 'hint',
			textContent:
				'Pick a racingTools recording folder (session.json and frames.bin, in racingTools/recordings): the braking zones of its fastest lap are added. Or import a telemetry CSV with a time column and brake and/or throttle columns. Zones show up under Brake trace → Zone, roll-ons under Roll-on → Shape.',
		}),
		el('details', { className: 'howto' }, [
			el('summary', { textContent: `Imported traces (${traces.length})` }),
			traces.length ? list : el('p', { className: 'hint small', textContent: 'None yet.' }),
		]),
		el('div', { className: 'drill-actions' }, [folderBtn, pickBtn, file, folder]),
		el('p', { id: 'import-status', className: 'hint small' }),
	]);
};

const renderMenu = () => {
	const list = $('drill-list');
	list.replaceChildren(routineCard(), importCard());
	for (const [track, title] of Object.entries(TRACKS)) {
		list.append(el('h2', { className: 'track-title', textContent: `${track}. ${title}` }));
		for (const drill of DRILLS.filter((d) => d.track === track)) {
			const opts = optionsFor(drill);
			const selects = drill.options.map((option) => {
				const choices = choicesOf(drill, option);
				const select = el(
					'select',
					{ ariaLabel: option.label },
					choices.map((c) => el('option', { value: String(c.value), textContent: c.label })),
				);
				select.value = String(opts[option.key]);
				select.addEventListener('change', () => {
					const choice = choices.find((c) => String(c.value) === select.value);
					opts[option.key] = choice.value;
					savedOptions[drill.id] = { ...opts };
					saveDrillOptions(savedOptions);
				});
				return el('label', { className: 'opt' }, [el('span', { textContent: option.label }), select]);
			});
			const start = el('button', { className: 'primary', textContent: 'Start' });
			const problem = el('p', { className: 'hint small warn', hidden: true });
			start.addEventListener('click', () => {
				const missing = missingPedals(drill, opts);
				if (missing.length) {
					problem.hidden = false;
					problem.textContent = `Needs the ${missing.map((k) => PEDAL_LABEL[k].toLowerCase()).join(' and ')} assigned and calibrated on the pedal check page.`;
					return;
				}
				problem.hidden = true;
				if (drill.needsSteering && !steering && !simMode) calibrateWheel(() => startSet(drill, { ...opts }));
				else startSet(drill, { ...opts });
			});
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
					problem,
				]),
			);
		}
	}
};

const show = (id) => {
	for (const section of ['menu', 'run', 'results', 'progress']) $(section).hidden = section !== id;
	$('tab-drills').classList.toggle('active', id !== 'progress');
	$('tab-progress').classList.toggle('active', id === 'progress');
};

// ---- running a set ----------------------------------------------------------------------------

const view = new DrillView($('drill-canvas'));
const resultView = new DrillView($('res-canvas'));
/** The set in progress, or null. */
let run = null;

const emptyChannels = () => ({ brake: [], throttle: [], clutch: [], steer: [], shifts: [] });
const mainOf = (drill) => drill.main ?? 'brake';
/** Same rep every time (a consistency set) when the set's variety option asks for it. */
const makeRep = (set) => set.drill.makeRep(set.opts, set.seed === null ? Math.random : mulberry32(set.seed));

const startSet = (drill, opts) => {
	run = {
		drill,
		opts,
		seed: opts.variety === 'same' ? Math.floor(Math.random() * 2 ** 31) : null,
		index: 0,
		results: [],
		phase: 'release',
		releasedSince: null,
		rep: null,
		ch: emptyChannels(),
		repStart: 0,
		ctx: { reachedBand: false },
		reviewUntil: 0,
		lastScore: null,
	};
	run.rep = makeRep(run);
	$('run-title').textContent = `${drill.track}. ${drill.name}`;
	$('run-sub').textContent = [
		routine ? `Daily routine ${routine.index + 1} / ${routine.steps.length}` : null,
		...drill.options.filter((o) => o.key !== 'reps').map((o) => o.choices.find((c) => c.value === opts[o.key])?.label),
	]
		.filter(Boolean)
		.join(' · ');
	$('run-metrics').replaceChildren();
	$('run-howto').replaceChildren(howToBlock(drill));
	$('circle-canvas').hidden = !hasSide(drill);
	show('run');
	requestAnimationFrame(frame);
};

const hasSide = (drill) => Boolean(drill.needsSteering || drill.sideView);
const drawSide = (canvas, drill, state) => {
	if (drill.sideView === 'revs') drawRevCounter(canvas, state);
	else if (drill.needsSteering) drawFrictionCircle(canvas, state);
};

const record = (list, t, v) => {
	if (v === null) return;
	const last = list[list.length - 1];
	if (!last || last.v !== v) list.push({ t, v });
};

listeners.add(() => {
	if (!run || run.phase !== 'rep') return;
	const t = performance.now() - run.repStart;
	const main = mainOf(run.drill);
	for (const key of pedalsFor(run.drill, run.opts)) record(run.ch[key], t, currentPedal(key, main));
	if (run.drill.needsSteering) record(run.ch.steer, t, currentSteer(run.rep.lockDeg));
});
shiftListeners.add(() => {
	if (run?.phase === 'rep') run.ch.shifts.push({ t: performance.now() - run.repStart });
});

const hiddenAt = (t) => run.drill.hidden(run.rep, t, run.opts.level, run.ctx);

const scoreRep = (drill, rep, ch) => drill.score(rep, ch[mainOf(drill)], ch.steer, ch);

const finishRep = () => {
	const result = scoreRep(run.drill, run.rep, run.ch);
	run.results.push({ rep: run.rep, ch: run.ch, ...result });
	run.lastScore = result;
	run.phase = 'review';
	run.reviewUntil = performance.now() + REVIEW_MS;
	renderMetrics($('run-metrics'), result.metrics);
};

const nextRep = () => {
	run.index++;
	if (run.index >= run.opts.reps) return finishSet();
	run.rep = makeRep(run);
	run.ch = emptyChannels();
	run.ctx = { reachedBand: false };
	run.phase = 'release';
	run.releasedSince = null;
};

/** Everything the chart and side view need to draw a rep at `now`. */
const viewState = (drill, rep, ch, now, extra) => {
	const main = mainOf(drill);
	return {
		rep,
		samples: ch[main],
		steerSamples: ch.steer,
		throttleSamples: main === 'throttle' ? undefined : ch.throttle,
		clutchSamples: ch.clutch,
		ceiling: drill.ceiling?.(rep, ch, now),
		engine: drill.live?.(rep, ch, Math.min(now, rep.duration)),
		now,
		...extra,
	};
};

const frame = (now) => {
	if (!run) return;
	const main = mainOf(run.drill);
	const current = currentPedal(main, main);
	let repTime = 0;
	let overlay;

	if (run.phase === 'release') {
		const keys = run.drill.mustRelease?.(run.rep) ?? pedalsFor(run.drill, run.opts);
		const values = keys.map((k) => [k, currentPedal(k, main)]);
		const lost = values.find(([, v]) => v === null);
		if (!lost && values.every(([, v]) => isReleased(v))) {
			run.releasedSince ??= now;
			if (now - run.releasedSince >= RELEASE_HOLD_MS) {
				run.phase = 'rep';
				run.repStart = now;
				run.ch = emptyChannels();
				for (const [k, v] of values) run.ch[k].push({ t: 0, v });
			}
		} else {
			run.releasedSince = null;
			overlay = lost ? `${PEDAL_LABEL[lost[0]]} not found` : keys.length > 1 ? 'Release the pedals' : `Release the ${main}`;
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
		overlay = r.locked ? 'Locked up!' : (r.failed ?? `${r.score}`);
		if (now >= run.reviewUntil) nextRep();
		if (!run) return;
	}

	const reviewing = run.phase === 'review';
	const shown = reviewing ? run.results[run.results.length - 1] : null;
	const state = viewState(
		run.drill,
		shown ? shown.rep : run.rep,
		shown ? shown.ch : run.phase === 'rep' ? run.ch : emptyChannels(),
		reviewing ? Infinity : repTime,
		{
			hidden: hiddenAt,
			current,
			currentSteer: run.drill.needsSteering ? currentSteer(run.rep.lockDeg) : null,
			currentThrottle: main !== 'throttle' ? currentPedal('throttle', main) : null,
			showAll: reviewing,
			overlay,
			result: shown,
		},
	);
	view.draw(state);
	if (hasSide(run.drill)) drawSide($('circle-canvas'), run.drill, state);
	$('run-count').textContent = `Rep ${Math.min(run.index + 1, run.opts.reps)} / ${run.opts.reps} · ${run.rep.label}`;
	requestAnimationFrame(frame);
};

const stopSet = () => {
	if (!run) return;
	if (run.results.length) finishSet();
	else {
		run = null;
		routine = null;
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
	if (m.unit === 'rpm') return `${Math.round(m.value)} rpm`;
	if (m.unit === 'count') return `${Math.round(m.value * 10) / 10} of ${Math.round(m.of * 10) / 10}`;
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
	const state = viewState(shownSet.drill, r.rep, r.ch, Infinity, {
		hidden: () => false,
		current: null,
		currentSteer: null,
		showAll: true,
		result: r,
	});
	resultView.draw(state);
	$('res-circle').hidden = !hasSide(shownSet.drill);
	if (hasSide(shownSet.drill)) drawSide($('res-circle'), shownSet.drill, state);
	for (const [j, row] of [...$('res-reps').children].entries()) row.classList.toggle('active', i === j);
};

const finishSet = () => {
	const set = run;
	run = null;
	shownSet = set;
	const score = Math.round(set.results.reduce((s, r) => s + r.score, 0) / set.results.length);
	const spread = Math.round(std(set.results.map((r) => r.score)));
	addSession({
		drill: set.drill.id,
		date: new Date().toISOString(),
		opts: set.opts,
		score,
		spread,
		consistency: set.seed !== null,
		reps: set.results.map((r) => ({
			label: r.rep.label,
			score: r.score,
			metrics: Object.fromEntries(r.metrics.map((m) => [m.key, m.value])),
		})),
	});
	$('res-title').textContent = `${set.drill.track}. ${set.drill.name}`;
	$('res-sub').textContent = `${set.results.length} reps · ${LEVELS[set.opts.level]} · ${summary(set.drill)}`;
	$('res-score').textContent = String(score);
	$('res-spread').textContent =
		set.results.length > 1
			? `Spread ±${spread} between reps${set.seed !== null ? ' (same rep every time)' : ''}`
			: '';
	const hint = levelUpHint(set.drill, set.opts, sessionsFor(set.drill.id));
	$('res-hint').hidden = !hint;
	$('res-hint').textContent = hint ?? '';
	if (routine) {
		routine.done.push({ drill: set.drill, score, reps: set.results.length });
		routine.index++;
	}
	renderRoutineBar();
	renderMetrics($('res-metrics'), averageMetrics(set.results));
	$('res-reps').replaceChildren(
		...set.results.map((r, i) => {
			const row = el('button', { className: 'rep-row' }, [
				el('span', { textContent: `${i + 1}` }),
				el('span', { textContent: r.rep.label }),
				el('strong', { textContent: r.locked ? 'locked' : r.failed ? 'failed' : String(r.score) }),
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
	routine = null;
	renderMenu();
	show('menu');
});
$('res-next').addEventListener('click', () => nextRoutineStep());
$('tab-drills').addEventListener('click', () => {
	if (run) return;
	renderMenu();
	show('menu');
});
$('tab-progress').addEventListener('click', () => {
	if (run) return;
	routine = null;
	renderProgress($('progress-list'), DRILLS, TRACKS);
	show('progress');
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
} else if (!settings.brake && !settings.throttle) {
	$('no-brake').hidden = false;
}

renderMenu();
show('menu');
