// Draws one rep on a canvas: the target trace with its tolerance band, the lock line, your
// pedal trace up to "now", a cursor, and a vertical pedal bar on the right.
//
// The vertical scale is linear: 0% at the bottom, 100% at the top.

import { bandAt, sampleAt, SLACK_MS, valueAt } from './scoring.js';

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const LEVELS = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
const TAIL = 0.15;
const BAR_W = 56;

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
 * Friction circle for entry drills: up is brake (as a share of the rep's peak), right is
 * steering (share of the corner lock). The arc is 100% grip; the target runs along it.
 */
export const drawFrictionCircle = (canvas, { rep, samples, steerSamples, now, hidden, current, currentSteer, showAll }) => {
	const ctx = canvas.getContext('2d');
	const dpr = window.devicePixelRatio || 1;
	const size = canvas.clientWidth;
	if (canvas.width !== Math.round(size * dpr)) {
		canvas.width = Math.round(size * dpr);
		canvas.height = Math.round(size * dpr);
	}
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, size, size);
	const pad = 28;
	const r = size - pad * 2;
	const ox = pad;
	const oy = size - pad;
	const P = (steer, brake) => [ox + steer * r, oy - (brake / rep.peak) * r];

	ctx.strokeStyle = css('--grid');
	ctx.lineWidth = 1;
	ctx.beginPath();
	ctx.moveTo(ox, pad - 8);
	ctx.lineTo(ox, oy);
	ctx.lineTo(size - pad + 8, oy);
	ctx.stroke();
	ctx.fillStyle = css('--muted');
	ctx.font = '11px -apple-system, sans-serif';
	ctx.textAlign = 'left';
	ctx.textBaseline = 'bottom';
	ctx.fillText('brake', ox + 4, pad - 8);
	ctx.textAlign = 'right';
	ctx.textBaseline = 'top';
	ctx.fillText('steering', size - pad + 8, oy + 6);

	// 100% grip arc, with a band for over the limit.
	ctx.strokeStyle = css('--band');
	ctx.lineWidth = 14;
	ctx.beginPath();
	ctx.arc(ox, oy, r, -Math.PI / 2, 0);
	ctx.stroke();
	ctx.strokeStyle = css('--target');
	ctx.lineWidth = 1.5;
	ctx.beginPath();
	ctx.arc(ox, oy, r, -Math.PI / 2, 0);
	ctx.stroke();

	const [e0] = rep.windows.entry;
	const end = Math.min(now, rep.windows.release[1]);
	if (steerSamples && end > e0) {
		ctx.strokeStyle = css('--brake');
		ctx.lineWidth = 2;
		ctx.beginPath();
		let started = false;
		for (let t = e0; t <= end; t += 10) {
			if (!showAll && hidden(t)) {
				started = false;
				continue;
			}
			const [x, y] = P(sampleAt(steerSamples, t), sampleAt(samples, t));
			if (started) ctx.lineTo(x, y);
			else ctx.moveTo(x, y);
			started = true;
		}
		ctx.stroke();
	}

	if (!showAll && now <= rep.duration) {
		const [tx, ty] = P(valueAt(rep.steerPoints, now), valueAt(rep.points, now));
		ctx.fillStyle = css('--target');
		ctx.beginPath();
		ctx.arc(tx, ty, 5, 0, Math.PI * 2);
		ctx.fill();
		if (!hidden(now) && current !== null && currentSteer !== null) {
			const [x, y] = P(currentSteer, current);
			ctx.fillStyle = css('--brake');
			ctx.beginPath();
			ctx.arc(x, y, 6, 0, Math.PI * 2);
			ctx.fill();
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
	draw({ rep, samples, steerSamples, now, hidden, current, currentSteer, showAll, overlay }) {
		const { ctx } = this;
		const { width, height, plot } = this.size();
		ctx.clearRect(0, 0, width, height);
		const X = (t) => plot.x0 + (t / rep.duration) * (plot.x1 - plot.x0);
		const Y = (v) => plot.y1 - yScale(v) * (plot.y1 - plot.y0);

		// Grid and the trail-braking zone.
		ctx.fillStyle = css('--tail');
		ctx.fillRect(plot.x0, Y(TAIL), plot.x1 - plot.x0, plot.y1 - Y(TAIL));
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
		ctx.fillText('trail zone', plot.x0 + 6, Y(TAIL) + 9);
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

			if (rep.lock) {
				ctx.save();
				ctx.setLineDash([6, 4]);
				ctx.strokeStyle = css('--warn');
				ctx.lineWidth = 1.5;
				ctx.beginPath();
				rep.lock.forEach(([t, v], i) => (i ? ctx.lineTo(X(t), Y(v)) : ctx.moveTo(X(t), Y(v))));
				ctx.stroke();
				ctx.restore();
				ctx.fillStyle = css('--warn');
				ctx.textAlign = 'left';
				ctx.textBaseline = 'bottom';
				ctx.fillText('lock line', X(rep.lock[0][0]) + 4, Y(rep.lock[0][1]) - 2);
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

		// Your pedal, skipping hidden stretches.
		ctx.strokeStyle = css('--brake');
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
			ctx.fillText('Your pedal', width - this.box.right, plot.y0 - 34);
			ctx.fillStyle = css('--brake');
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
			ctx.fillStyle = css('--brake');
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
