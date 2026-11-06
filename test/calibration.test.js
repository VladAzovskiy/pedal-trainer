import test from 'node:test';
import assert from 'node:assert/strict';

import {
	calibrationFromSamples,
	defaultCalibration,
	mostMovedAxis,
	normalize,
	rateStats,
} from '../web/lib/calibration.js';

const close = (actual, expected, eps = 1e-9) => assert.ok(Math.abs(actual - expected) < eps, `${actual} ≉ ${expected}`);

test('default calibration maps -1..1 onto 0..1', () => {
	const cal = { ...defaultCalibration(2), deadzone: 0 };
	close(normalize(-1, cal), 0);
	close(normalize(0, cal), 0.5);
	close(normalize(1, cal), 1);
});

test('inverted axis (full < rest) still reads 0 at rest and 1 at full press', () => {
	const cal = { axis: 0, rest: 0.9, full: -0.7, deadzone: 0 };
	close(normalize(0.9, cal), 0);
	close(normalize(-0.7, cal), 1);
	close(normalize(0.1, cal), 0.5);
});

test('values beyond the calibrated range are clamped', () => {
	const cal = { axis: 0, rest: -0.8, full: 0.8, deadzone: 0 };
	assert.equal(normalize(-1, cal), 0);
	assert.equal(normalize(1, cal), 1);
});

test('deadzone swallows noise at rest and the rest of travel is rescaled to reach 1', () => {
	const cal = { axis: 0, rest: 0, full: 1, deadzone: 0.05 };
	assert.equal(normalize(0.04, cal), 0);
	close(normalize(1, cal), 1);
	close(normalize(0.525, cal), 0.5);
});

test('bad input reads as released', () => {
	assert.equal(normalize(NaN, defaultCalibration(0)), 0);
	assert.equal(normalize(0.5, { axis: 0, rest: 0.3, full: 0.3, deadzone: 0 }), 0);
});

test('calibrationFromSamples uses mean rest and the furthest pressed sample', () => {
	const cal = calibrationFromSamples(1, [-0.98, -1, -0.99], [-0.5, 0.2, 0.97, 0.6], 0.03);
	assert.equal(cal.axis, 1);
	close(cal.rest, -0.99);
	assert.equal(cal.full, 0.97);
	assert.equal(cal.deadzone, 0.03);
});

test('calibrationFromSamples handles a pedal that moves towards -1', () => {
	const cal = calibrationFromSamples(0, [0.95, 0.95], [0.2, -0.9, -0.4]);
	assert.equal(cal.full, -0.9);
});

test('calibrationFromSamples refuses when the pedal did not move', () => {
	assert.equal(calibrationFromSamples(0, [-1, -1], [-0.98, -0.97]), null);
	assert.equal(calibrationFromSamples(0, [], [0.5]), null);
	assert.equal(calibrationFromSamples(0, [-1], []), null);
});

test('mostMovedAxis finds the pressed pedal and ignores noise', () => {
	const snapshots = [
		[-1, 0.01, -1],
		[-1, -0.01, -0.2],
		[-0.98, 0.02, 0.9],
	];
	assert.equal(mostMovedAxis(snapshots), 2);
	assert.equal(mostMovedAxis([[0, 0], [0.05, -0.05]]), -1);
	assert.equal(mostMovedAxis([]), -1);
});

test('rateStats counts distinct device timestamps only', () => {
	const stats = rateStats([0, 0, 4, 4, 4, 8, 12, 12, 16]);
	close(stats.hz, 250);
	close(stats.meanIntervalMs, 4);
	assert.equal(stats.maxIntervalMs, 4);
	assert.equal(rateStats([5, 5]).hz, 0);
});
