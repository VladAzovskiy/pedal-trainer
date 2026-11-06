import { calibrationFromSamples, DEFAULT_DEADZONE, defaultCalibration, mostMovedAxis, normalize } from './lib/calibration.js';
import { isThrustmaster, PedalInput } from './lib/pedalInput.js';
import { loadSettings, PEDALS, saveSettings } from './lib/settings.js';
import { TraceView } from './lib/traceView.js';

const REST_CAPTURE_MS = 1500;
const PRESS_CAPTURE_MS = 5000;
const ASSIGN_CAPTURE_MS = 3000;

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, children = []) => {
	const node = Object.assign(document.createElement(tag), props);
	for (const child of [].concat(children)) node.append(child);
	return node;
};

const input = new PedalInput();
let settings = loadSettings();
/** Running calibration or assignment, so only one runs at a time and Cancel can stop it. */
let task = null;
let padSignature = '';

const trace = new TraceView(
	$('trace'),
	PEDALS.map((p) => ({ key: p.key, color: p.color })),
);

// ---- pedal resolution -------------------------------------------------------------------

/** Current gamepad index for a saved pedal, matched by the pad's id string. */
const padIndexFor = (setting) => {
	if (!setting) return -1;
	const pad = input.pads().find((p) => p.id === setting.padId);
	return pad ? pad.index : -1;
};

const calibrationOf = (setting) =>
	setting.rest === undefined ? defaultCalibration(setting.axis) : setting;

const pedalValue = (key) => {
	const setting = settings[key];
	const index = padIndexFor(setting);
	if (index < 0) return null;
	const raw = input.pad(index)?.axes[setting.axis];
	if (raw === undefined) return null;
	return { raw, value: normalize(raw, calibrationOf(setting)) };
};

const updatePrimaryPad = () => {
	const index = padIndexFor(settings.brake) >= 0 ? padIndexFor(settings.brake) : padIndexFor(Object.values(settings)[0]);
	input.setPrimaryPad(index >= 0 ? index : 0);
};

const assign = (key, padIndex, axis) => {
	const pad = input.pads().find((p) => p.index === padIndex);
	if (!pad) {
		delete settings[key];
	} else {
		const previous = settings[key];
		const same = previous && previous.padId === pad.id && previous.axis === axis;
		// A new axis starts uncalibrated; re-selecting the same one keeps its calibration.
		settings[key] = same ? previous : { padId: pad.id, axis };
	}
	saveSettings(settings);
	updatePrimaryPad();
	renderPedalRows();
};

// ---- pedal rows ---------------------------------------------------------------------------

const rowRefs = {};

const axisOptions = () => {
	const options = [el('option', { value: '', textContent: 'Not assigned' })];
	for (const pad of input.pads()) {
		pad.axes.forEach((_, axis) => {
			options.push(
				el('option', { value: `${pad.index}:${axis}`, textContent: `Controller ${pad.index + 1} · axis ${axis}` }),
			);
		});
	}
	return options;
};

const renderPedalRows = () => {
	const container = $('pedal-rows');
	container.replaceChildren();
	for (const pedal of PEDALS) {
		const setting = settings[pedal.key];
		const padIndex = padIndexFor(setting);

		const select = el('select', { ariaLabel: `${pedal.label} axis` }, axisOptions());
		select.value = padIndex >= 0 ? `${padIndex}:${setting.axis}` : '';
		select.addEventListener('change', () => {
			if (!select.value) return assign(pedal.key, -1, 0);
			const [pi, axis] = select.value.split(':').map(Number);
			assign(pedal.key, pi, axis);
		});

		const assignButton = el('button', { textContent: 'Assign by pressing' });
		assignButton.addEventListener('click', () => runAssign(pedal));

		const calibrateButton = el('button', { textContent: 'Calibrate', disabled: padIndex < 0 });
		calibrateButton.addEventListener('click', () => runCalibration(pedal));

		const status = el('span', {
			textContent:
				padIndex < 0
					? setting
						? 'controller not connected'
						: ''
					: setting.rest === undefined
						? 'not calibrated'
						: `calibrated ${setting.rest.toFixed(2)} → ${setting.full.toFixed(2)}`,
		});
		const raw = el('span', { className: 'raw' });

		const fill = el('div', { className: 'pedal-fill' });
		fill.style.setProperty('--fill', `var(${pedal.color})`);
		const value = el('div', { className: 'pedal-value', textContent: '–' });

		container.append(
			el('div', { className: 'pedal-row' }, [
				el('div', { className: 'pedal-label', textContent: pedal.label }),
				el('div', { className: 'pedal-bar' }, fill),
				value,
				el('div', { className: 'pedal-controls' }, [select, assignButton, calibrateButton, status, raw]),
			]),
		);
		rowRefs[pedal.key] = { fill, value, raw };
	}
};

// ---- guided tasks -------------------------------------------------------------------------

const showTask = (text, progress) => {
	$('calibration').hidden = false;
	$('cal-step').textContent = text;
	$('cal-bar').style.width = `${Math.round(progress * 100)}%`;
};

const endTask = (message) => {
	task = null;
	if (message) {
		showTask(message, 1);
		$('cal-cancel').textContent = 'Close';
	} else {
		$('calibration').hidden = true;
	}
};

/** Runs `onFrame(elapsed)` every animation frame for `ms`, unless the task is cancelled. */
const phase = (token, ms, onFrame) =>
	new Promise((resolve) => {
		const start = performance.now();
		const step = () => {
			if (task !== token) return resolve(false);
			const elapsed = performance.now() - start;
			onFrame(Math.min(elapsed, ms));
			if (elapsed >= ms) return resolve(true);
			requestAnimationFrame(step);
		};
		step();
	});

const runAssign = async (pedal) => {
	const token = {};
	task = token;
	$('cal-cancel').textContent = 'Cancel';
	const slots = [];
	const snapshots = [];
	const done = await phase(token, ASSIGN_CAPTURE_MS, (elapsed) => {
		showTask(`Press the ${pedal.label.toLowerCase()} pedal a few times…`, elapsed / ASSIGN_CAPTURE_MS);
		const snapshot = [];
		slots.length = 0;
		for (const pad of input.pads()) {
			pad.axes.forEach((value, axis) => {
				slots.push({ padIndex: pad.index, axis });
				snapshot.push(value);
			});
		}
		snapshots.push(snapshot);
	});
	if (!done) return;
	const best = mostMovedAxis(snapshots);
	if (best < 0) return endTask('No pedal moved. Check it is plugged in and try again.');
	const slot = slots[best];
	assign(pedal.key, slot.padIndex, slot.axis);
	endTask(`${pedal.label} → controller ${slot.padIndex + 1}, axis ${slot.axis}. Now calibrate it.`);
};

const runCalibration = async (pedal) => {
	const setting = settings[pedal.key];
	const padIndex = padIndexFor(setting);
	if (padIndex < 0) return;
	const token = {};
	task = token;
	$('cal-cancel').textContent = 'Cancel';
	const readRaw = () => input.pad(padIndex)?.axes[setting.axis];

	const restSamples = [];
	let ok = await phase(token, REST_CAPTURE_MS, (elapsed) => {
		showTask(`Take your foot off the ${pedal.label.toLowerCase()}…`, elapsed / REST_CAPTURE_MS);
		const raw = readRaw();
		if (Number.isFinite(raw)) restSamples.push(raw);
	});
	if (!ok) return;

	const pressSamples = [];
	ok = await phase(token, PRESS_CAPTURE_MS, (elapsed) => {
		const left = Math.ceil((PRESS_CAPTURE_MS - elapsed) / 1000);
		showTask(`Now press it all the way down, as hard as you ever would, 2–3 times (${left}s)`, elapsed / PRESS_CAPTURE_MS);
		const raw = readRaw();
		if (Number.isFinite(raw)) pressSamples.push(raw);
	});
	if (!ok) return;

	const result = calibrationFromSamples(setting.axis, restSamples, pressSamples, setting.deadzone ?? DEFAULT_DEADZONE);
	if (!result) return endTask(`The ${pedal.label.toLowerCase()} barely moved. Try again, pressing fully.`);
	settings[pedal.key] = { ...setting, ...result };
	saveSettings(settings);
	renderPedalRows();
	endTask(`${pedal.label} calibrated. Rest ${result.rest.toFixed(3)}, full ${result.full.toFixed(3)}.`);
};

$('cal-cancel').addEventListener('click', () => endTask());

// ---- device + raw axes --------------------------------------------------------------------

const rawRefs = [];

const renderDevices = () => {
	const pads = input.pads();
	$('no-pads').hidden = pads.length > 0;
	$('pad-list').replaceChildren(
		...pads.map((pad) =>
			el('li', {}, [
				el('span', { textContent: `${pad.index + 1}. ${pad.id}` }),
				...(isThrustmaster(pad.id) ? [el('span', { className: 'badge', textContent: 'Thrustmaster' })] : []),
				el('div', { className: 'hint small', textContent: `${pad.axes.length} axes, ${pad.buttons} buttons` }),
			]),
		),
	);

	rawRefs.length = 0;
	$('raw-axes').replaceChildren(
		...pads.map((pad) =>
			el('div', { className: 'raw-pad' }, [
				el('h3', { textContent: `Controller ${pad.index + 1}` }),
				...pad.axes.map((_, axis) => {
					const dot = el('div', { className: 'raw-dot' });
					const value = el('span', { textContent: '0.000' });
					rawRefs.push({ padIndex: pad.index, axis, dot, value });
					return el('div', { className: 'raw-axis' }, [
						el('span', { textContent: `axis ${axis}` }),
						el('div', { className: 'raw-track' }, dot),
						value,
					]);
				}),
			]),
		),
	);
};

const refreshIfPadsChanged = () => {
	const signature = input
		.pads()
		.map((p) => `${p.index}:${p.id}:${p.axes.length}`)
		.join('|');
	if (signature === padSignature) return;
	padSignature = signature;
	renderDevices();
	renderPedalRows();
	updatePrimaryPad();
};

// ---- loops --------------------------------------------------------------------------------

input.onSample(({ t, padIndex, axes }) => {
	for (const pedal of PEDALS) {
		const setting = settings[pedal.key];
		if (!setting || padIndexFor(setting) !== padIndex) continue;
		const raw = axes[setting.axis];
		if (raw !== undefined) trace.push(pedal.key, t, normalize(raw, calibrationOf(setting)));
	}
});

const fmt = (value, digits, unit) => (Number.isFinite(value) && value > 0 ? `${value.toFixed(digits)} ${unit}` : '–');

let lastStats = 0;
const frame = (now) => {
	refreshIfPadsChanged();

	for (const pedal of PEDALS) {
		const refs = rowRefs[pedal.key];
		if (!refs) continue;
		const reading = pedalValue(pedal.key);
		refs.fill.style.width = reading ? `${(reading.value * 100).toFixed(1)}%` : '0';
		refs.value.textContent = reading ? `${Math.round(reading.value * 100)}%` : '–';
		refs.raw.textContent = reading ? `raw ${reading.raw.toFixed(3)}` : '';
	}

	for (const ref of rawRefs) {
		const raw = input.pad(ref.padIndex)?.axes[ref.axis] ?? 0;
		ref.dot.style.left = `${((raw + 1) / 2) * 100}%`;
		ref.value.textContent = raw.toFixed(3);
	}

	trace.draw(now);

	if (now - lastStats > 250) {
		lastStats = now;
		const { device, pollHz } = input.stats();
		$('stat-hz').textContent = fmt(device.hz, 0, 'Hz');
		$('stat-mean').textContent = fmt(device.meanIntervalMs, 1, 'ms');
		$('stat-max').textContent = fmt(device.maxIntervalMs, 1, 'ms');
		$('stat-poll').textContent = fmt(pollHz, 0, 'Hz');
	}

	requestAnimationFrame(frame);
};

$('legend').replaceChildren(
	...PEDALS.map((p) => {
		const span = el('span', { textContent: p.label });
		span.style.setProperty('--swatch', `var(${p.color})`);
		return span;
	}),
);

if (!input.supported) {
	$('no-support').hidden = false;
	$('no-pads').hidden = true;
}
window.addEventListener('gamepadconnected', refreshIfPadsChanged);
window.addEventListener('gamepaddisconnected', refreshIfPadsChanged);
input.start();
renderDevices();
renderPedalRows();
requestAnimationFrame(frame);
