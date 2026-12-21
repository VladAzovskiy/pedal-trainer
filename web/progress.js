// Progress view: per drill, every finished set's score over time, with best, recent average,
// consistency and a practice streak.

import { loadHistory } from './lib/history.js';
import { LEVELS } from './lib/drills.js';
import { streak } from './lib/routine.js';

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const el = (tag, props = {}, children = []) => {
	const node = Object.assign(document.createElement(tag), props);
	for (const child of [].concat(children)) node.append(child);
	return node;
};
const avg = (xs) => (xs.length ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length) : null);
const fmtDate = (iso) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

const stat = (label, value) => el('div', {}, [el('dt', { textContent: label }), el('dd', { textContent: value ?? '–' })]);

/** Score per set as a line with dots, 0–100, with a hover tooltip. */
const drawChart = (canvas, tip, sessions) => {
	const ctx = canvas.getContext('2d');
	const dpr = window.devicePixelRatio || 1;
	const width = canvas.clientWidth;
	const height = canvas.clientHeight;
	canvas.width = Math.round(width * dpr);
	canvas.height = Math.round(height * dpr);
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	const box = { x0: 36, x1: width - 12, y0: 10, y1: height - 22 };
	const n = sessions.length;
	const X = (i) => (n === 1 ? (box.x0 + box.x1) / 2 : box.x0 + (i / (n - 1)) * (box.x1 - box.x0));
	const Y = (v) => box.y1 - (v / 100) * (box.y1 - box.y0);

	ctx.font = '11px -apple-system, sans-serif';
	ctx.textAlign = 'right';
	ctx.textBaseline = 'middle';
	for (const v of [0, 50, 100]) {
		ctx.strokeStyle = css('--grid');
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.moveTo(box.x0, Math.round(Y(v)) + 0.5);
		ctx.lineTo(box.x1, Math.round(Y(v)) + 0.5);
		ctx.stroke();
		ctx.fillStyle = css('--muted');
		ctx.fillText(String(v), box.x0 - 6, Y(v));
	}
	ctx.textAlign = 'left';
	ctx.textBaseline = 'top';
	ctx.fillText(fmtDate(sessions[0].date), box.x0, box.y1 + 6);
	if (n > 1) {
		ctx.textAlign = 'right';
		ctx.fillText(fmtDate(sessions[n - 1].date), box.x1, box.y1 + 6);
	}

	// Spread between reps as a faint band around each set's score.
	ctx.fillStyle = css('--band');
	for (const [i, s] of sessions.entries()) {
		if (!s.spread) continue;
		ctx.fillRect(X(i) - 2, Y(Math.min(100, s.score + s.spread)), 4, Y(Math.max(0, s.score - s.spread)) - Y(Math.min(100, s.score + s.spread)));
	}
	ctx.strokeStyle = css('--accent');
	ctx.lineWidth = 2;
	ctx.lineJoin = 'round';
	ctx.beginPath();
	sessions.forEach((s, i) => (i ? ctx.lineTo(X(i), Y(s.score)) : ctx.moveTo(X(i), Y(s.score))));
	ctx.stroke();
	for (const [i, s] of sessions.entries()) {
		ctx.fillStyle = css('--card');
		ctx.beginPath();
		ctx.arc(X(i), Y(s.score), 6, 0, Math.PI * 2);
		ctx.fill();
		ctx.fillStyle = css('--accent');
		ctx.beginPath();
		ctx.arc(X(i), Y(s.score), 4, 0, Math.PI * 2);
		ctx.fill();
	}

	canvas.onpointermove = (e) => {
		const rect = canvas.getBoundingClientRect();
		const x = e.clientX - rect.left;
		let best = 0;
		for (let i = 1; i < n; i++) if (Math.abs(X(i) - x) < Math.abs(X(best) - x)) best = i;
		const s = sessions[best];
		tip.hidden = false;
		tip.textContent = `${fmtDate(s.date)} · ${s.score}${s.spread ? ` ±${s.spread}` : ''} · ${LEVELS[s.opts?.level] ?? ''}${s.consistency ? ' · consistency set' : ''}`;
		tip.style.left = `${Math.min(rect.width - 260, Math.max(0, X(best) - 120))}px`;
		tip.style.top = `${Y(s.score) - 34}px`;
	};
	canvas.onpointerleave = () => {
		tip.hidden = true;
	};
};

export const renderProgress = (container, drills, tracks) => {
	const history = loadHistory();
	const week = Date.now() - 7 * 864e5;
	container.replaceChildren(
		el('article', { className: 'card' }, [
			el('dl', { className: 'stats' }, [
				stat('Sets', String(history.length)),
				stat('This week', String(history.filter((s) => Date.parse(s.date) >= week).length)),
				stat('Streak', `${streak(history)} day${streak(history) === 1 ? '' : 's'}`),
				stat('Drills tried', String(new Set(history.map((s) => s.drill)).size)),
			]),
		]),
	);
	if (!history.length) {
		container.append(el('p', { className: 'hint', textContent: 'No finished sets yet. Every set you finish shows up here.' }));
		return;
	}
	const charts = [];
	for (const [track, title] of Object.entries(tracks)) {
		const tried = drills.filter((d) => d.track === track && history.some((s) => s.drill === d.id));
		if (!tried.length) continue;
		container.append(el('h2', { className: 'track-title', textContent: `${track}. ${title}` }));
		for (const drill of tried) {
			const sessions = history.filter((s) => s.drill === drill.id);
			const scores = sessions.map((s) => s.score);
			const recent = scores.slice(-5);
			const spreads = sessions.slice(-5).map((s) => s.spread).filter(Number.isFinite);
			const canvas = el('canvas', { className: 'progress-canvas' });
			const tip = el('div', { className: 'chart-tip', hidden: true });
			container.append(
				el('article', { className: 'card drill-card' }, [
					el('div', { className: 'drill-head' }, [el('h3', { textContent: drill.name }), el('span', { className: 'hint small', textContent: `${sessions.length} set${sessions.length === 1 ? '' : 's'}` })]),
					el('dl', { className: 'stats' }, [
						stat('Last', String(scores[scores.length - 1])),
						stat('Best', String(Math.max(...scores))),
						stat('Last 5 avg', String(avg(recent))),
						stat('Spread, last 5', spreads.length ? `±${avg(spreads)}` : null),
					]),
					el('div', { className: 'chart-wrap' }, [canvas, tip]),
				]),
			);
			charts.push([canvas, tip, sessions]);
		}
	}
	requestAnimationFrame(() => charts.forEach(([canvas, tip, sessions]) => drawChart(canvas, tip, sessions)));
};
