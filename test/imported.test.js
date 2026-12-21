import test from 'node:test';
import assert from 'node:assert/strict';

import { brakeZones, parseCsv, rollOns, tracesFromRows } from '../web/lib/imported.js';
import { defaultOptions, drillById, mulberry32, setImported } from '../web/lib/drills.js';
import { levelUpHint, streak } from '../web/lib/routine.js';
import { follow } from './drivers.js';

/** Two laps at 60 Hz: a braking zone to 92% and a roll-on from 12% to flat out each. */
const lapCsv = () => {
	const rows = ['Time (s);Throttle %;Brake %'];
	for (let i = 0; i < 1200; i++) {
		const t = i / 60;
		const ph = t % 10;
		let b = 0;
		let th = 0;
		if (ph < 2) th = 1;
		else if (ph < 2.15) b = ((ph - 2) / 0.15) * 0.92;
		else if (ph < 3) b = 0.92 - (ph - 2.15) * 0.1;
		else if (ph < 4.8) b = 0.83 * (1 - (ph - 3) / 1.8) ** 1.5;
		else if (ph < 5.3) th = 0.12;
		else if (ph < 6.8) th = 0.12 + (0.88 * (ph - 5.3)) / 1.5;
		else th = 1;
		rows.push(`${t.toFixed(4)};${(th * 100).toFixed(1)};${(b * 100).toFixed(1)}`);
	}
	return rows.join('\n');
};

test('telemetry CSV: seconds and percentages are detected', () => {
	const rows = parseCsv(lapCsv());
	assert.equal(rows.length, 1200);
	assert.ok(Math.abs(rows[60].t - 1000) < 1);
	assert.ok(Math.max(...rows.map((r) => r.brake)) <= 1 && Math.max(...rows.map((r) => r.brake)) > 0.9);
	assert.throws(() => parseCsv('a,b\n1,2\n3,4'), /time column/);
});

test('telemetry CSV: braking zones and roll-ons are cut out', () => {
	const rows = parseCsv(lapCsv());
	const zones = brakeZones(rows);
	assert.equal(zones.length, 2);
	assert.ok(Math.abs(zones[0].peak - 0.92) < 0.02);
	assert.equal(zones[0].points[zones[0].points.length - 1][1], 0);
	assert.equal(rollOns(rows).length, 2);
	assert.equal(tracesFromRows(rows, 'lap').length, 4);
});

test('imported traces drive the Brake trace and Roll-on drills', () => {
	setImported(tracesFromRows(parseCsv(lapCsv()), 'lap'));
	for (const [id, key] of [
		['trace', 'zone'],
		['rollon', 'shape'],
	]) {
		const drill = drillById(id);
		const rep = drill.makeRep({ ...defaultOptions(drill), [key]: 'imported' }, mulberry32(1));
		assert.match(rep.label, /^lap · /);
		const good = drill.score(rep, follow(rep.points, rep.duration, { lag: 60 }));
		const idle = drill.score(rep, []);
		assert.ok(good.score >= 75, `${id} good ${good.score} ${JSON.stringify(good.metrics)}`);
		assert.ok(idle.score <= 35, `${id} idle ${idle.score}`);
	}
	setImported([]);
});

test('level-up hint after three sets at 85+, and the practice streak', () => {
	const opts = { level: 1, tier: 2 };
	const sets = (scores) => scores.map((score) => ({ score, opts }));
	assert.equal(levelUpHint({}, opts, sets([90, 80, 90])), null);
	assert.match(levelUpHint({}, opts, sets([90, 88, 86])), /feedback level 2/);
	assert.match(levelUpHint({}, { level: 3, tier: 2 }, sets([90, 88, 86]).map((s) => ({ ...s, opts: { level: 3, tier: 2 } }))), /tier 3/);
	const day = (n) => new Date(2026, 11, 21 - n, 12).toISOString();
	assert.equal(streak([{ date: day(0) }, { date: day(1) }, { date: day(3) }], new Date(2026, 11, 21, 18)), 2);
});
