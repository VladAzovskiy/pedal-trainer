import test from 'node:test';
import assert from 'node:assert/strict';

import { bestShift, grid, holdMetrics, releaseMetrics, sampleAt, stepMetrics, timeAbove, timeToPeak, valueAt } from '../web/lib/scoring.js';
import { DRILLS, defaultOptions, drillById, mulberry32, randomTarget } from '../web/lib/drills.js';

const close = (actual, expected, eps = 1e-6) => assert.ok(Math.abs(actual - expected) < eps, `${actual} ≉ ${expected}`);

/** A perfect driver: samples the target every 4 ms, optionally shifted in time and scaled. */
const follow = (points, duration, { lag = 0, scale = 1, cutoffBelow = 0 } = {}) => {
	const out = [];
	for (let t = 0; t <= duration; t += 4) {
		let v = valueAt(points, t - lag) * scale;
		if (v < cutoffBelow) v = 0;
		out.push({ t, v });
	}
	return out;
};

test('valueAt interpolates and clamps', () => {
	const pts = [
		[0, 0],
		[100, 1],
		[200, 0.5],
	];
	close(valueAt(pts, -5), 0);
	close(valueAt(pts, 50), 0.5);
	close(valueAt(pts, 150), 0.75);
	close(valueAt(pts, 999), 0.5);
});

test('sampleAt holds the last sample', () => {
	const s = [
		{ t: 10, v: 0.2 },
		{ t: 20, v: 0.4 },
	];
	assert.equal(sampleAt(s, 5), 0);
	assert.equal(sampleAt(s, 10), 0.2);
	assert.equal(sampleAt(s, 19), 0.2);
	assert.equal(sampleAt(s, 500), 0.4);
	assert.equal(grid(s, [[0, 0]], 0, 30, 10).map((p) => p.v).join(), '0,0.2,0.4');
});

test('step metrics: reaction, settle and overshoot', () => {
	const points = [
		[0, 0],
		[999, 0],
		[1000, 0.5],
		[3000, 0.5],
	];
	// Pedal starts moving 200 ms after onset, overshoots to 60% at 300 ms, sits at 50% from 400 ms.
	const samples = [
		{ t: 1200, v: 0.3 },
		{ t: 1300, v: 0.6 },
		{ t: 1400, v: 0.5 },
	];
	const m = stepMetrics(samples, points, 1000, 3000, { abs: 0.01, rel: 0.05 });
	assert.equal(m.reaction, 200);
	assert.equal(m.settle, 400);
	close(m.overshoot, 0.1);
	close(m.band, 0.025);
});

test('step metrics: never settling leaves settle null', () => {
	const points = [
		[0, 0.02],
		[1000, 0.02],
	];
	const m = stepMetrics([{ t: 0, v: 0.1 }], points, 0, 1000, { abs: 0.005, rel: 0.03 });
	assert.equal(m.settle, null);
});

test('hold metrics: steady pedal in band scores full time in band', () => {
	const points = [
		[0, 0.3],
		[1000, 0.3],
	];
	const h = holdMetrics([{ t: 0, v: 0.305 }], points, 0, 1000, { abs: 0.01, rel: 0.05 });
	close(h.inBand, 1);
	close(h.meanError, 0.005);
	close(h.wobble, 0);
});

test('release metrics catch an early release', () => {
	const points = [
		[0, 0.8],
		[2000, 0],
		[2500, 0],
	];
	const perfect = releaseMetrics(follow(points, 2500), points, 0, 2500);
	assert.ok(Math.abs(perfect.early) <= 10, `perfect early ${perfect.early}`);
	assert.ok(perfect.tailError < 0.005);

	// Lets go completely once the target falls under 12%: the classic "I thought I was trailing".
	const dropped = releaseMetrics(follow(points, 2500, { cutoffBelow: 0.12 }), points, 0, 2500);
	assert.ok(dropped.early > 250, `early ${dropped.early}`);
	assert.ok(dropped.tailError > 0.01, `tail ${dropped.tailError}`);
	assert.ok(dropped.tailHeld < perfect.tailHeld / 2);
});

test('timeToPeak and timeAbove', () => {
	const points = [
		[0, 0],
		[100, 1],
		[1000, 1],
	];
	const s = follow(points, 1000, { lag: 50 });
	close(timeToPeak(s, points, 0, 1000), 140, 10);
	const ceiling = [
		[0, 0.5],
		[1000, 0.5],
	];
	assert.ok(timeAbove([{ t: 200, v: 0.6 }, { t: 400, v: 0.4 }], ceiling, 0, 1000) === 200);
});

test('random targets stay in range and reach 1%', () => {
	const rng = mulberry32(7);
	const lows = Array.from({ length: 500 }, () => randomTarget(rng, 'low'));
	assert.ok(lows.every((v) => v >= 0.01 && v <= 0.2));
	assert.ok(lows.some((v) => v <= 0.02));
	const all = Array.from({ length: 500 }, () => randomTarget(rng, 'all'));
	assert.ok(all.every((v) => v >= 0.01 && v <= 1));
});

for (const drill of DRILLS) {
	test(`${drill.id}: a perfect run scores high, doing nothing scores low`, () => {
		const rng = mulberry32(42);
		const opts = defaultOptions(drill);
		for (let i = 0; i < 20; i++) {
			const rep = drill.makeRep(opts, rng);
			assert.ok(rep.duration > rep.onset);
			assert.ok(rep.points.every(([t, v], j) => v >= 0 && v <= 1 && (j === 0 || t >= rep.points[j - 1][0])));
			// Hit drills are reactions (~150 ms); traces are shown ahead, so a good driver anticipates them.
			const lag = rep.reveal >= rep.onset ? 150 : 60;
			const steer = rep.steerPoints ? follow(rep.steerPoints, rep.duration, { lag }) : undefined;
			const good = drill.score(rep, follow(rep.points, rep.duration, { lag }), steer);
			const idle = drill.score(rep, [], rep.steerPoints ? [] : undefined);
			assert.ok(good.score >= 70, `${drill.id} good ${good.score} ${JSON.stringify(good.metrics)}`);
			assert.ok(idle.score <= 35, `${drill.id} idle ${idle.score}`);
			assert.ok(good.metrics.length >= 3);
		}
	});
}

test('trace without ABS fails a rep that crosses the lock line', () => {
	const drill = drillById('trace');
	const rep = drill.makeRep({ ...defaultOptions(drill), abs: 'noabs', zone: 'medium' }, mulberry32(3));
	const stomp = follow(rep.points, rep.duration).map((s) => ({ t: s.t, v: s.v > 0 ? 1 : 0 }));
	const result = drill.score(rep, stomp);
	assert.equal(result.locked, true);
	assert.equal(result.score, 0);
});

test('release: letting go under 12% scores well below a full trail', () => {
	const drill = drillById('release');
	const rng = mulberry32(11);
	for (let i = 0; i < 10; i++) {
		const rep = drill.makeRep(defaultOptions(drill), rng);
		const full = drill.score(rep, follow(rep.points, rep.duration, { lag: 60 }));
		const early = drill.score(
			rep,
			follow(rep.points, rep.duration, { lag: 60 }).map((s) => ({ t: s.t, v: s.t > rep.onset + 600 && s.v < 0.12 ? 0 : s.v })),
		);
		assert.ok(early.score <= 55, `early ${early.score}`);
		assert.ok(full.score - early.score >= 30, `full ${full.score} early ${early.score}`);
	}
});

test('hit: settling, then dropping out of the band, does not score full marks', () => {
	const drill = drillById('hit');
	const rep = drill.makeRep({ ...defaultOptions(drill), range: 'low' }, mulberry32(5));
	const target = valueAt(rep.points, rep.onset + 1);
	// In the band 200 ms after onset, held for 300 ms, then released for the rest of the target.
	const samples = [
		{ t: rep.onset + 200, v: target },
		{ t: rep.onset + 500, v: 0 },
	];
	const result = drill.score(rep, samples);
	assert.ok(result.score <= 40, `score ${result.score}`);
	assert.ok(result.metrics.find((m) => m.key === 'stayed').value < 40); // 300 ms of 1300, plus the timing slack at the end
});

test('bestShift finds a known lag', () => {
	const points = [
		[0, 0],
		[1000, 1],
		[2000, 0],
	];
	assert.equal(bestShift(follow(points, 2000, { lag: 120 }), points, 200, 1800), 120);
	assert.equal(bestShift(follow(points, 2000, { lag: -80 }), points, 200, 1800), -80);
});

test('entry: releasing the brake, then turning in late, is caught as coasting', () => {
	const drill = drillById('entry');
	const rng = mulberry32(9);
	for (let i = 0; i < 5; i++) {
		const rep = drill.makeRep(defaultOptions(drill), rng);
		const [e0] = rep.windows.entry;
		const good = drill.score(rep, follow(rep.points, rep.duration, { lag: 60 }), follow(rep.steerPoints, rep.duration, { lag: 60 }));
		// Brake off fast and early, steering 400 ms late: the classic coast into the corner.
		const brake = follow(rep.points, rep.duration, { lag: 60 }).map((s) => ({ t: s.t, v: s.t > e0 + 300 ? 0 : s.v }));
		const steer = follow(rep.steerPoints, rep.duration, { lag: 400 });
		const bad = drill.score(rep, brake, steer);
		const metric = (r, key) => r.metrics.find((m) => m.key === key).value;
		assert.ok(good.score >= 80, `good ${good.score} ${JSON.stringify(good.metrics)}`);
		assert.ok(bad.score <= 45, `bad ${bad.score} ${JSON.stringify(bad.metrics)}`);
		assert.ok(metric(bad, 'coasting') > 300, `coasting ${metric(bad, 'coasting')}`);
		assert.ok(metric(bad, 'phase') > 200, `phase ${metric(bad, 'phase')}`);
		assert.ok(Math.abs(metric(good, 'phase')) <= 20);
		close(metric(good, 'grip'), 100, 8);
	}
});

test('fixed pressures give the same target every rep', () => {
	const drill = drillById('hold');
	const rng = mulberry32(1);
	for (let i = 0; i < 10; i++) {
		const rep = drill.makeRep({ ...defaultOptions(drill), range: 'fixed:8' }, rng);
		close(valueAt(rep.points, rep.onset + 1), 0.08);
	}
	close(randomTarget(rng, 'fixed:100'), 1);
});

test('a 1% target is reachable: the band keeps its margin above the target', () => {
	const drill = drillById('hit');
	const rep = drill.makeRep({ ...defaultOptions(drill), range: 'fixed:1', tier: 2 }, mulberry32(2));
	// 2.5% then 1.2%: inside ±7% above, and above half the target below.
	const result = drill.score(rep, [
		{ t: rep.onset + 300, v: 0.025 },
		{ t: rep.onset + 600, v: 0.012 },
	]);
	assert.ok(result.score >= 90, `score ${result.score}`);
	// An untouched pedal still never counts.
	assert.equal(drill.score(rep, []).score, 0);
});
