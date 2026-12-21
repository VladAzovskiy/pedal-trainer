import test from 'node:test';
import assert from 'node:assert/strict';

import { defaultOptions, drillById, mulberry32 } from '../web/lib/drills.js';
import { heelToeShifts } from '../web/lib/heelToe.js';
import { simulate, wheelRpm } from '../web/lib/engine.js';
import { follow, heelToeDriver, perfectInputs, pulses } from './drivers.js';

const metric = (r, key) => r.metrics.find((m) => m.key === key).value;
const run = (drill, rep, ch) => drill.score(rep, rep.main === 'throttle' ? ch.throttle : ch.brake, ch.steer, ch);

test('exit: flooring the throttle at the apex is wheelspin, TC off fails the rep', () => {
	const drill = drillById('exit');
	for (const tc of ['tc', 'notc']) {
		const rep = drill.makeRep({ ...defaultOptions(drill), tc }, mulberry32(4));
		const ch = perfectInputs(rep, 60);
		const good = run(drill, rep, ch);
		const floored = run(drill, rep, { ...ch, throttle: [{ t: rep.windows.exit[0], v: 1 }] });
		assert.ok(good.score >= 80, `good ${good.score}`);
		assert.ok(metric(floored, 'spin') > 300, `spin ${metric(floored, 'spin')}`);
		assert.ok(floored.score <= 55, `floored ${floored.score}`);
		if (tc === 'notc') assert.equal(floored.failed, 'Wheelspin!');
	}
});

test('exit: the traction limit follows your own steering', () => {
	const drill = drillById('exit');
	const rep = drill.makeRep(defaultOptions(drill), mulberry32(8));
	const [x0] = rep.windows.exit;
	// Throttle on schedule, but the wheel left at full lock: the tyres cannot take it.
	const ch = perfectInputs(rep, 60);
	const stuck = run(drill, rep, { ...ch, steer: [{ t: 0, v: 1 }] });
	assert.ok(metric(stuck, 'spin') > 400, `spin ${metric(stuck, 'spin')}`);
	assert.ok(drill.ceiling(rep, { steer: [{ t: 0, v: 1 }] }, Infinity).find(([t]) => t > x0 + 500)[1] < 0.2);
});

test('roll-on: lifting halfway costs smoothness', () => {
	const drill = drillById('rollon');
	const rep = drill.makeRep({ ...defaultOptions(drill), shape: 'linear' }, mulberry32(2));
	const [x0, x1] = rep.windows.exit;
	const smooth = follow(rep.points, rep.duration, { lag: 60 });
	const lift = smooth.map((s) => ({ t: s.t, v: s.t > (x0 + x1) / 2 && s.t < (x0 + x1) / 2 + 250 ? s.v * 0.5 : s.v }));
	const a = drill.score(rep, smooth);
	const b = drill.score(rep, lift);
	assert.ok(metric(b, 'lifted') > 15, `lifted ${metric(b, 'lifted')}`);
	assert.ok(a.score - b.score >= 15, `smooth ${a.score} lift ${b.score}`);
});

test('corner: coasting at the apex and a late throttle both show up', () => {
	const drill = drillById('corner');
	const rep = drill.makeRep(defaultOptions(drill), mulberry32(6));
	const ch = perfectInputs(rep, 60);
	const good = run(drill, rep, ch);
	const late = run(drill, rep, { ...ch, throttle: follow(rep.throttlePoints, rep.duration, { lag: 700 }) });
	assert.ok(good.score >= 80, `good ${good.score}`);
	assert.ok(metric(late, 'late') >= 500, `late ${metric(late, 'late')}`);
	assert.ok(good.score - late.score >= 10, `good ${good.score} late ${late.score}`);
});

test('engine: free revs rise on the throttle and fall off it, and reconnect to the wheels', () => {
	const rep = { duration: 2000, speed: [[0, 100]], startGear: 4, mode: 'h' };
	const geared = simulate(rep, {}, 500);
	assert.equal(Math.round(geared.rpm), Math.round(wheelRpm(100, 4)));
	const clutch = pulses([{ from: 100, to: 1500, v: 1 }]);
	const revving = simulate(rep, { clutch, throttle: pulses([{ from: 100, to: 1000, v: 1 }]) }, 900);
	assert.ok(revving.rpm > 7500, `rpm ${revving.rpm}`);
	const falling = simulate(rep, { clutch, throttle: pulses([{ from: 100, to: 1000, v: 1 }]) }, 1400);
	assert.ok(falling.rpm < revving.rpm - 1500, `rpm ${falling.rpm}`);
	const back = simulate(rep, { clutch }, 1600);
	assert.ok(back.connected);
	assert.equal(Math.round(back.rpm), Math.round(wheelRpm(100, 4)));
});

for (const mode of ['h', 'paddle']) {
	test(`heel and toe (${mode}): a tuned blip matches the revs, no blip does not`, () => {
		const drill = drillById('heeltoe');
		const rng = mulberry32(13);
		for (let i = 0; i < 4; i++) {
			const rep = drill.makeRep({ ...defaultOptions(drill), mode, shifts: 1 + (i % 3) }, rng);
			assert.equal(rep.cues.length, 1 + (i % 3));
			const good = heelToeDriver(rep);
			const shifts = heelToeShifts(rep, good);
			assert.ok(shifts.every((s) => s.mismatch !== null && s.mismatch < 250), JSON.stringify(shifts.map((s) => s.mismatch)));
			const noBlip = { ...good, throttle: [] };
			const r = run(drill, rep, good);
			const bad = run(drill, rep, noBlip);
			assert.ok(r.score >= 85, `good ${r.score} ${JSON.stringify(r.metrics)}`);
			assert.ok(metric(bad, 'mismatch') > 900, `no blip mismatch ${metric(bad, 'mismatch')}`);
			assert.ok(r.score - bad.score >= 25, `good ${r.score} bad ${bad.score}`);
		}
	});
}

test('heel and toe: a missed downshift scores zero for that shift', () => {
	const drill = drillById('heeltoe');
	const rep = drill.makeRep({ ...defaultOptions(drill), shifts: 2 }, mulberry32(21));
	const good = heelToeDriver(rep);
	const one = { ...good, shifts: good.shifts.slice(0, 1) };
	const r = run(drill, rep, one);
	assert.equal(metric(r, 'shiftsDone'), 1);
	assert.ok(r.score < run(drill, rep, good).score - 20);
});

test('blip: the brake dropping during a blip is caught', () => {
	const drill = drillById('blip');
	const rep = drill.makeRep(defaultOptions(drill), mulberry32(3));
	const ch = perfectInputs(rep, 60);
	const sag = ch.brake.map((s) => ({ t: s.t, v: rep.blips.some(([b0, b1]) => s.t >= b0 && s.t <= b1 + 100) ? s.v - 0.15 : s.v }));
	const good = run(drill, rep, ch);
	const bad = run(drill, rep, { ...ch, brake: sag });
	assert.ok(good.score >= 90, `good ${good.score}`);
	assert.ok(metric(bad, 'drop') >= 14, `drop ${metric(bad, 'drop')}`);
	assert.ok(good.score - bad.score >= 30, `good ${good.score} bad ${bad.score}`);
	assert.equal(metric(run(drill, rep, { ...ch, throttle: [] }), 'blipsDone'), 0);
});
