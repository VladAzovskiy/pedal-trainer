// Draws one rep on a canvas: the target trace with its tolerance band, the lock line, your
// pedal trace up to "now", a cursor, and a vertical pedal bar on the right.
//
// The vertical scale is linear: 0% at the bottom, 100% at the top.

import { bandAt, sampleAt, SLACK_MS, valueAt } from './scoring.js';
import { REDLINE, wheelRpm } from './engine.js';

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const LEVELS = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
const TAIL = 0.15;
const BAR_W = 56;
const mainColor = (rep) => css(rep.main === 'throttle' ? '--throttle' : '--brake');
const ORDINAL = ['', '1st', '2nd', '3rd', '4th', '5th', '6th'];

export const yScale = (v) => Math.max(0, Math.min(1.05, v));
export const yInverse = (s) => Math.max(0, Math.min(1, s));

/** 7% as "7%", low values with a decimal ("1.5%"). */
export const formatPct = (v) => `${(v * 100).toFixed(v < 0.1 && v > 0 ? 1 : 0)}%`;

/** A recorded trace as a step line up to `until`, skipping hidden stretches. */
const drawTrace = (ctx, samples, until, color, X, Y, isHidden) => {
	ctx.strokeStyle = color;
	ctx.lineWidth = 2.5;
	ctx.lineJoin = 'round';
	ctx.beginPath();
	let pen = false;
	let prev = 0;
	const to = (t, v) => {
		if (isHidden(t)) {
			pen = false;
			return;
		}
		if (!pen) ctx.moveTo(X(t), Y(prev));
		ctx.lineTo(X(t), Y(v));
		pen = true;
	};
	for (const s of samples) {
		if (s.t > until) break;
		to(s.t, prev);
		to(s.t, s.v);
		prev = s.v;
	}
	to(until, prev);
	ctx.stroke();
};

/**
 * Friction circle: up is brake (as a share of the rep's peak), down is throttle, right is
 * steering (share of the corner lock). The arc is 100% grip; the target runs along it.
 * Entry drills show the top quarter, exit drills the bottom one, the full corner both.
 */
export const drawFrictionCircle = (canvas, { rep, samples, steerSamples, throttleSamples, now, hidden, current, currentSteer, currentThrottle, showAll }) => {
	const ctx = canvas.getContext('2d');
	const dpr = window.devicePixelRatio || 1;
	const size = canvas.clientWidth;
	if (canvas.width !== Math.round(size * dpr)) {
		canvas.width = Math.round(size * dpr);
		canvas.height = Math.round(size * dpr);
	}
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, size, size);
	const throttleMain = rep.main === 'throttle';
	const up = !throttleMain;
	const down = throttleMain || Boolean(rep.throttlePoints);
	const pad = 28;
	const r = up && down ? (size - pad * 2) / 2 : size - pad * 2;
	const ox = pad;
	const oy = up ? pad + r : pad;
	const brakeOf = (t) => (up ? sampleAt(samples, t) / rep.peak : 0);
	const throttleOf = (t) => sampleAt(throttleMain ? samples : (throttleSamples ?? []), t);
	const P = (steer, brake, throttle) => [ox + steer * r, oy - (brake - throttle) * r];

	ctx.strokeStyle = css('--grid');
	ctx.lineWidth = 1;
	ctx.beginPath();
	ctx.moveTo(ox, up ? pad - 8 : oy);
	ctx.lineTo(ox, down ? oy + r + 8 : oy);
	ctx.moveTo(ox, oy);
	ctx.lineTo(size - pad + 8, oy);
	ctx.stroke();
	ctx.fillStyle = css('--muted');
	ctx.font = '11px -apple-system, sans-serif';
	ctx.textAlign = 'left';
	if (up) {
		ctx.textBaseline = 'bottom';
		ctx.fillText('brake', ox + 4, pad - 8);
	}
	if (down) {
		ctx.textBaseline = 'top';
		ctx.fillText('throttle', ox + 4, oy + r + 8);
	}
	ctx.textAlign = 'right';
	ctx.textBaseline = up && down ? 'bottom' : up ? 'top' : 'bottom';
	ctx.fillText('steering', size - pad + 8, up && !down ? oy + 6 : oy - 4);

	// 100% grip arc, with a band for over the limit.
	const arcs = [];
	if (up) arcs.push([-Math.PI / 2, 0]);
	if (down) arcs.push([0, Math.PI / 2]);
	for (const [a0, a1] of arcs) {
		ctx.strokeStyle = css('--band');
		ctx.lineWidth = 14;
		ctx.beginPath();
		ctx.arc(ox, oy, r, a0, a1);
		ctx.stroke();
		ctx.strokeStyle = css('--target');
		ctx.lineWidth = 1.5;
		ctx.beginPath();
		ctx.arc(ox, oy, r, a0, a1);
		ctx.stroke();
	}

	const { from, to } = rep.circle;
	const end = Math.min(now, to);
	if (steerSamples && end > from) {
		ctx.strokeStyle = mainColor(rep);
		ctx.lineWidth = 2;
		ctx.beginPath();
		let started = false;
		for (let t = from; t <= end; t += 10) {
			if (!showAll && hidden(t)) {
				started = false;
				continue;
			}
			const [x, y] = P(sampleAt(steerSamples, t), brakeOf(t), throttleOf(t));
			if (started) ctx.lineTo(x, y);
			else ctx.moveTo(x, y);
			started = true;
		}
		ctx.stroke();
	}

	if (!showAll && now <= rep.duration) {
		const targetBrake = up ? valueAt(rep.points, now) / rep.peak : 0;
		const targetThrottle = down ? valueAt(throttleMain ? rep.points : rep.throttlePoints, now) : 0;
		const [tx, ty] = P(valueAt(rep.steerPoints, now), targetBrake, targetThrottle);
		ctx.fillStyle = css('--target');
		ctx.beginPath();
		ctx.arc(tx, ty, 5, 0, Math.PI * 2);
		ctx.fill();
		if (!hidden(now) && current !== null && currentSteer !== null) {
			const brake = up ? current / rep.peak : 0;
			const throttle = throttleMain ? current : (currentThrottle ?? 0);
			const [x, y] = P(currentSteer, brake, throttle);
			ctx.fillStyle = mainColor(rep);
			ctx.beginPath();
			ctx.arc(x, y, 6, 0, Math.PI * 2);
			ctx.fill();
		}
	}
};

/**
 * Rev counter for heel and toe: the gear, the engine's rpm as a bar, a white mark at the rpm
 * the next gear needs right now, and the downshift cue. While reviewing, every shift's mismatch.
 */
export const drawRevCounter = (canvas, { rep, now, engine, showAll, hidden, result }) => {
	const ctx = canvas.getContext('2d');
	const dpr = window.devicePixelRatio || 1;
	const size = canvas.clientWidth;
	if (canvas.width !== Math.round(size * dpr)) {
		canvas.width = Math.round(size * dpr);
		canvas.height = Math.round(size * dpr);
	}
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, size, size);
	if (!engine) return;
	const pad = 18;
	const barY = 112;
	const barH = 26;
	const X = (rpm) => pad + (Math.min(rpm, REDLINE * 1.05) / (REDLINE * 1.05)) * (size - pad * 2);

	ctx.fillStyle = css('--muted');
	ctx.font = '12px -apple-system, sans-serif';
	ctx.textAlign = 'left';
	ctx.textBaseline = 'top';
	ctx.fillText('Gear', pad, pad);
	ctx.textAlign = 'right';
	ctx.fillText(`${Math.round(engine.kmh)} km/h`, size - pad, pad);
	ctx.fillStyle = css('--text');
	ctx.font = '700 44px -apple-system, sans-serif';
	ctx.textAlign = 'left';
	ctx.fillText(String(engine.gear), pad, pad + 14);

	// Bar: 0 to just past the redline, the red zone from the redline.
	ctx.fillStyle = css('--bg');
	ctx.fillRect(pad, barY, size - pad * 2, barH);
	ctx.fillStyle = 'rgba(255, 77, 94, 0.25)';
	ctx.fillRect(X(REDLINE), barY, X(REDLINE * 1.05) - X(REDLINE), barH);
	const blind = !showAll && hidden(now);
	if (!blind) {
		ctx.fillStyle = engine.connected ? css('--muted') : css('--throttle');
		ctx.fillRect(pad, barY + 4, X(engine.rpm) - pad, barH - 8);
	}
	ctx.fillStyle = css('--muted');
	ctx.font = '11px -apple-system, sans-serif';
	ctx.textAlign = 'center';
	for (let k = 0; k <= 8; k += 2) ctx.fillText(String(k), X(k * 1000), barY + barH + 4);
	ctx.fillText('rpm × 1000', size / 2, barY + barH + 18);

	const done = engine.shifts.length;
	const cue = rep.cues[done];
	if (!showAll && cue && now >= cue.t - 400 && engine.gear > cue.gear) {
		const need = wheelRpm(engine.kmh, cue.gear);
		ctx.strokeStyle = css('--target');
		ctx.lineWidth = 3;
		ctx.beginPath();
		ctx.moveTo(X(need), barY - 6);
		ctx.lineTo(X(need), barY + barH + 2);
		ctx.stroke();
		if (now >= cue.t) {
			ctx.fillStyle = css('--warn');
			ctx.font = '700 20px -apple-system, sans-serif';
			ctx.textAlign = 'right';
			ctx.fillText(`Downshift to ${ORDINAL[cue.gear]}`, size - pad, pad + 26);
		}
	}
	if (!blind) {
		ctx.fillStyle = css('--text');
		ctx.font = '600 14px -apple-system, sans-serif';
		ctx.textAlign = 'left';
		ctx.fillText(`${Math.round(engine.rpm)} rpm${engine.connected ? '' : ' · free'}`, pad, barY - 22);
	}

	// Each shift's result: while running, the last one; when reviewing, all of them.
	const list = showAll && result?.shifts ? result.shifts : [];
	ctx.font = '13px -apple-system, sans-serif';
	ctx.textAlign = 'left';
	let y = barY + barH + 40;
	for (const s of list) {
		const text = s.shift
			? `${ORDINAL[s.cue.gear]}: ${Math.round(s.mismatch)} rpm ${s.shift.mismatch > 0 ? 'over' : 'under'} · ${s.delay >= 0 ? '+' : ''}${Math.round(s.delay)} ms${s.shift.clutchless ? ' · no clutch' : ''}${s.overrev ? ' · over-rev' : ''}`
			: `${ORDINAL[s.cue.gear]}: missed`;
		ctx.fillStyle = s.shift && s.mismatch < 400 ? css('--text') : css('--warn');
		ctx.fillText(text, pad, y);
		y += 18;
	}
	if (!showAll && done) {
		const last = engine.shifts[done - 1];
		if (now - last.t < 1500) {
			ctx.fillStyle = Math.abs(last.mismatch) < 400 ? css('--throttle') : css('--warn');
			ctx.font = '600 14px -apple-system, sans-serif';
			ctx.fillText(`${Math.round(Math.abs(last.mismatch))} rpm ${last.mismatch > 0 ? 'over' : 'under'}`, pad, y);
		}
	}
};

export class DrillView {
	/** @param {HTMLCanvasElement} canvas */
	constructor(canvas) {
		this.canvas = canvas;
		this.ctx = canvas.getContext('2d');
		this.box = { left: 44, top: 56, right: 12, bottom: 24 };
	}

	size() {
		const { canvas, ctx } = this;
		const dpr = window.devicePixelRatio || 1;
		const width = canvas.clientWidth;
		const height = canvas.clientHeight;
		if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
			canvas.width = Math.round(width * dpr);
			canvas.height = Math.round(height * dpr);
		}
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		const plot = {
			x0: this.box.left,
			x1: width - this.box.right - BAR_W - 16,
			y0: this.box.top,
			y1: height - this.box.bottom,
		};
		return { width, height, plot };
	}

	/** Pedal value (0..1) for a mouse y position on the canvas, for the mouse simulator. */
	valueAtY(clientY) {
		const rect = this.canvas.getBoundingClientRect();
		const { plot } = this.size();
		const y = clientY - rect.top;
		return yInverse((plot.y1 - y) / (plot.y1 - plot.y0));
	}

	/**
	 * @param {object} s
	 * @param {object} s.rep
	 * @param {{t:number,v:number}[]} s.samples
	 * @param {number} s.now        rep time of the cursor (ms), or the rep duration when reviewing
	 * @param {(t:number) => boolean} s.hidden whether your pedal is hidden at time t
	 * @param {number|null} s.current current pedal value for the bar
	 * @param {boolean} s.showAll   reviewing: show everything regardless of reveal and blind rules
	 * @param {string} [s.overlay]  big text in the middle (score, "Release the brake")
	 */
	draw({ rep, samples, steerSamples, throttleSamples, clutchSamples, ceiling, now, hidden, current, currentSteer, showAll, overlay }) {
		const { ctx } = this;
		const { width, height, plot } = this.size();
		ctx.clearRect(0, 0, width, height);
		const X = (t) => plot.x0 + (t / rep.duration) * (plot.x1 - plot.x0);
		const Y = (v) => plot.y1 - yScale(v) * (plot.y1 - plot.y0);

		// Grid and the trail-braking zone.
		const brakeMain = rep.main !== 'throttle';
		if (brakeMain) {
			ctx.fillStyle = css('--tail');
			ctx.fillRect(plot.x0, Y(TAIL), plot.x1 - plot.x0, plot.y1 - Y(TAIL));
		}
		ctx.font = '11px -apple-system, sans-serif';
		ctx.textAlign = 'right';
		ctx.textBaseline = 'middle';
		ctx.strokeStyle = css('--grid');
		ctx.lineWidth = 1;
		for (const level of LEVELS) {
			const y = Math.round(Y(level)) + 0.5;
			ctx.beginPath();
			ctx.moveTo(plot.x0, y);
			ctx.lineTo(plot.x1, y);
			ctx.stroke();
			ctx.fillStyle = css('--muted');
			ctx.fillText(`${Math.round(level * 100)}%`, plot.x0 - 6, y);
		}
		ctx.textAlign = 'left';
		if (brakeMain) ctx.fillText('trail zone', plot.x0 + 6, Y(TAIL) + 9);
		ctx.textAlign = 'center';
		ctx.textBaseline = 'top';
		for (let s = 1; s * 1000 < rep.duration; s++) ctx.fillText(`${s}s`, X(s * 1000), plot.y1 + 6);

		const visibleFrom = showAll ? 0 : rep.reveal;
		const targetVisible = showAll || now >= rep.reveal;
		const tEnd = rep.duration;

		// Tolerance band and target.
		if (targetVisible) {
			// Band as thin slices, only where the target asks for pedal (at zero it would just be noise).
			ctx.fillStyle = css('--band');
			const step = 10;
			for (let t = visibleFrom; t < tEnd; t += step) {
				// Drawn wherever the band allows any pressure, so the timing slack shows on both
				// sides of a jump (before a rise as well as after it).
				const { lo, hi } = bandAt(rep.points, t + step / 2, rep.tol, rep.slack ?? SLACK_MS);
				if (hi <= 0.006) continue;
				const top = Y(hi);
				ctx.fillRect(X(t), top, X(t + step) - X(t) + 0.5, Y(lo) - top);
			}

			const lock = ceiling ?? rep.lock;
			if (lock) {
				ctx.save();
				ctx.setLineDash([6, 4]);
				ctx.strokeStyle = css('--warn');
				ctx.lineWidth = 1.5;
				ctx.beginPath();
				lock.forEach(([t, v], i) => (i ? ctx.lineTo(X(t), Y(v)) : ctx.moveTo(X(t), Y(v))));
				ctx.stroke();
				ctx.restore();
				ctx.fillStyle = css('--warn');
				ctx.textAlign = 'left';
				ctx.textBaseline = 'bottom';
				const labelAt = lock.find(([, v]) => v < 1) ?? lock[0];
				ctx.fillText(rep.lockLabel ?? 'lock line', X(labelAt[0]) + 4, Y(labelAt[1]) - 2);
			}

			ctx.strokeStyle = css('--target');
			ctx.lineWidth = 2;
			ctx.beginPath();
			let started = false;
			for (const [t, v] of rep.points) {
				if (t < visibleFrom) continue;
				if (!started) {
					ctx.moveTo(X(visibleFrom), Y(valueAt(rep.points, visibleFrom)));
					started = true;
				}
				ctx.lineTo(X(t), Y(v));
			}
			ctx.lineTo(X(tEnd), Y(valueAt(rep.points, tEnd)));
			ctx.stroke();
		}

		// Downshift cues (heel and toe).
		if (rep.cues) {
			ctx.save();
			ctx.setLineDash([3, 4]);
			ctx.strokeStyle = css('--warn');
			ctx.fillStyle = css('--warn');
			ctx.lineWidth = 1;
			ctx.textAlign = 'center';
			ctx.textBaseline = 'bottom';
			for (const cue of rep.cues) {
				ctx.beginPath();
				ctx.moveTo(Math.round(X(cue.t)) + 0.5, plot.y0);
				ctx.lineTo(Math.round(X(cue.t)) + 0.5, plot.y1);
				ctx.stroke();
				ctx.fillText(`↓ ${ORDINAL[cue.gear]}`, X(cue.t), plot.y0 - 2);
			}
			ctx.restore();
		}

		// Throttle as a second pedal (blips, full corner): target dashed, yours solid, both green.
		if (rep.main !== 'throttle' && (rep.throttlePoints || rep.cues)) {
			const color = css('--throttle');
			if (targetVisible && rep.throttlePoints) {
				ctx.save();
				ctx.setLineDash([7, 5]);
				ctx.strokeStyle = color;
				ctx.lineWidth = 2;
				ctx.beginPath();
				rep.throttlePoints.forEach(([t, v], i) => (i ? ctx.lineTo(X(t), Y(v)) : ctx.moveTo(X(t), Y(v))));
				ctx.stroke();
				ctx.restore();
			}
			drawTrace(ctx, throttleSamples ?? [], Math.min(now, rep.duration), color, X, Y, (t) => !showAll && hidden(t));
		}
		if (rep.cues && rep.mode !== 'paddle') {
			drawTrace(ctx, clutchSamples ?? [], Math.min(now, rep.duration), css('--clutch'), X, Y, (t) => !showAll && hidden(t));
		}

		// Your pedal, skipping hidden stretches.
		ctx.strokeStyle = mainColor(rep);
		ctx.lineWidth = 2.5;
		ctx.lineJoin = 'round';
		ctx.beginPath();
		let pen = false;
		let prev = 0;
		const until = Math.min(now, tEnd);
		const drawTo = (t, v) => {
			if (!showAll && hidden(t)) {
				pen = false;
				return;
			}
			if (!pen) ctx.moveTo(X(t), Y(prev));
			ctx.lineTo(X(t), Y(v));
			pen = true;
		};
		for (const s of samples) {
			if (s.t > until) break;
			drawTo(s.t, prev);
			drawTo(s.t, s.v);
			prev = s.v;
		}
		drawTo(until, prev);
		ctx.stroke();

		// Steering (entry drills): target dashed, yours solid, on the same 0–100% scale
		// where 100% is the corner's full lock.
		if (rep.steerPoints) {
			const steerColor = css('--steer');
			if (targetVisible) {
				ctx.save();
				ctx.setLineDash([7, 5]);
				ctx.strokeStyle = steerColor;
				ctx.lineWidth = 2;
				ctx.beginPath();
				rep.steerPoints.forEach(([t, v], i) => (i ? ctx.lineTo(X(t), Y(v)) : ctx.moveTo(X(t), Y(v))));
				ctx.lineTo(X(tEnd), Y(valueAt(rep.steerPoints, tEnd)));
				ctx.stroke();
				ctx.restore();
			}
			drawTrace(ctx, steerSamples ?? [], until, steerColor, X, Y, (t) => !showAll && hidden(t));
		}

		if (!showAll && now <= tEnd) {
			ctx.strokeStyle = css('--muted');
			ctx.lineWidth = 1;
			ctx.beginPath();
			ctx.moveTo(Math.round(X(now)) + 0.5, plot.y0);
			ctx.lineTo(Math.round(X(now)) + 0.5, plot.y1);
			ctx.stroke();
		}

		this.drawBar({ plot, Y, width, rep, now, current, hide: !showAll && hidden(now), targetVisible });

		// The target as a number, above the chart. While reviewing, the rep's peak target.
		const shownTarget = showAll
			? Math.max(...rep.points.map(([, v]) => v))
			: targetVisible
				? valueAt(rep.points, Math.min(now, rep.duration))
				: null;
		ctx.textAlign = 'left';
		ctx.textBaseline = 'alphabetic';
		ctx.fillStyle = css('--muted');
		ctx.font = '13px -apple-system, sans-serif';
		ctx.fillText(showAll ? 'Peak target' : 'Target', plot.x0, plot.y0 - 34);
		ctx.fillStyle = css('--text');
		ctx.font = '700 30px -apple-system, sans-serif';
		ctx.fillText(shownTarget === null ? '–' : formatPct(shownTarget), plot.x0, plot.y0 - 8);
		if (current !== null && !(!showAll && hidden(now))) {
			ctx.textAlign = 'right';
			ctx.fillStyle = css('--muted');
			ctx.font = '13px -apple-system, sans-serif';
			ctx.fillText(rep.main === 'throttle' ? 'Your throttle' : 'Your brake', width - this.box.right, plot.y0 - 34);
			ctx.fillStyle = mainColor(rep);
			ctx.font = '700 30px -apple-system, sans-serif';
			ctx.fillText(formatPct(current), width - this.box.right, plot.y0 - 8);
			if (currentSteer !== null && currentSteer !== undefined) {
				const x = width - this.box.right - 130;
				ctx.fillStyle = css('--muted');
				ctx.font = '13px -apple-system, sans-serif';
				ctx.fillText('Steering (of lock)', x, plot.y0 - 34);
				ctx.fillStyle = css('--steer');
				ctx.font = '700 30px -apple-system, sans-serif';
				ctx.fillText(formatPct(currentSteer), x, plot.y0 - 8);
			}
		}

		if (overlay) {
			ctx.fillStyle = css('--overlay');
			ctx.fillRect(plot.x0, plot.y0, plot.x1 - plot.x0, plot.y1 - plot.y0);
			ctx.fillStyle = css('--text');
			ctx.font = '600 28px -apple-system, sans-serif';
			ctx.textAlign = 'center';
			ctx.textBaseline = 'middle';
			ctx.fillText(overlay, (plot.x0 + plot.x1) / 2, (plot.y0 + plot.y1) / 2);
		}
	}

	drawBar({ plot, Y, width, rep, now, current, hide, targetVisible }) {
		const { ctx } = this;
		const x0 = width - this.box.right - BAR_W;
		ctx.fillStyle = css('--bg');
		ctx.fillRect(x0, plot.y0, BAR_W, plot.y1 - plot.y0);
		const target = valueAt(rep.points, Math.min(now, rep.duration));
		if (targetVisible && target > 0) {
			const { lo, hi } = bandAt(rep.points, Math.min(now, rep.duration), rep.tol, rep.slack ?? SLACK_MS);
			ctx.fillStyle = css('--band');
			ctx.fillRect(x0, Y(hi), BAR_W, Y(lo) - Y(hi));
		}
		if (hide) {
			ctx.fillStyle = css('--muted');
			ctx.font = '600 22px -apple-system, sans-serif';
			ctx.textAlign = 'center';
			ctx.textBaseline = 'middle';
			ctx.fillText('?', x0 + BAR_W / 2, (plot.y0 + plot.y1) / 2);
		} else if (current !== null) {
			ctx.fillStyle = mainColor(rep);
			ctx.fillRect(x0 + 10, Y(current), BAR_W - 20, plot.y1 - Y(current));
			ctx.fillStyle = css('--text');
			ctx.font = '600 13px -apple-system, sans-serif';
			ctx.textAlign = 'center';
			ctx.textBaseline = 'top';
			ctx.fillText(`${(current * 100).toFixed(current < 0.1 ? 1 : 0)}%`, x0 + BAR_W / 2, plot.y1 + 6);
		}
		if (targetVisible && target > 0) {
			ctx.strokeStyle = css('--target');
			ctx.lineWidth = 2;
			ctx.beginPath();
			ctx.moveTo(x0, Math.round(Y(target)) + 0.5);
			ctx.lineTo(x0 + BAR_W, Math.round(Y(target)) + 0.5);
			ctx.stroke();
		}
	}
}
