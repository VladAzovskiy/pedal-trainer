// Scrolling pedal trace on a canvas: the last few seconds of each pedal, newest at the right.

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export class TraceView {
	/**
	 * @param {HTMLCanvasElement} canvas
	 * @param {{ key: string, color: string }[]} series colors are CSS custom property names
	 * @param {number} windowMs
	 */
	constructor(canvas, series, windowMs = 5000) {
		this.canvas = canvas;
		this.ctx = canvas.getContext('2d');
		this.series = series;
		this.windowMs = windowMs;
		/** @type {Record<string, { t: number, v: number }[]>} */
		this.points = Object.fromEntries(series.map((s) => [s.key, []]));
	}

	push(key, t, v) {
		const list = this.points[key];
		if (!list) return;
		list.push({ t, v });
		const cutoff = t - this.windowMs - 500;
		let drop = 0;
		while (drop < list.length && list[drop].t < cutoff) drop++;
		if (drop) list.splice(0, drop);
	}

	draw(now = performance.now()) {
		const { canvas, ctx } = this;
		const dpr = window.devicePixelRatio || 1;
		const width = canvas.clientWidth;
		const height = canvas.clientHeight;
		if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
			canvas.width = Math.round(width * dpr);
			canvas.height = Math.round(height * dpr);
		}
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, width, height);

		const pad = 6;
		const plotH = height - pad * 2;
		const y = (v) => pad + (1 - v) * plotH;
		const x = (t) => width - ((now - t) / this.windowMs) * width;

		ctx.strokeStyle = css('--grid');
		ctx.lineWidth = 1;
		ctx.beginPath();
		for (const level of [0, 0.25, 0.5, 0.75, 1]) {
			const yy = Math.round(y(level)) + 0.5;
			ctx.moveTo(0, yy);
			ctx.lineTo(width, yy);
		}
		for (let s = 1; s * 1000 < this.windowMs; s++) {
			const xx = Math.round(width - (s * 1000 * width) / this.windowMs) + 0.5;
			ctx.moveTo(xx, pad);
			ctx.lineTo(xx, height - pad);
		}
		ctx.stroke();

		ctx.lineWidth = 2;
		ctx.lineJoin = 'round';
		for (const { key, color } of this.series) {
			const list = this.points[key];
			if (list.length < 2) continue;
			ctx.strokeStyle = css(color);
			ctx.beginPath();
			list.forEach((p, i) => (i ? ctx.lineTo(x(p.t), y(p.v)) : ctx.moveTo(x(p.t), y(p.v))));
			// Hold the last value up to "now" so a pedal at rest still draws a line.
			const last = list[list.length - 1];
			ctx.lineTo(width, y(last.v));
			ctx.stroke();
		}
	}
}
