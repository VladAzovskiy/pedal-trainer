// Real pedal traces imported from telemetry: braking zones for the Brake trace drill and
// throttle roll-ons for the Roll-on drill, cut out of a recording and kept in localStorage.
//
// Accepted: racingTools recordings (a recording folder: session.json + frames.bin; the zones of
// its fastest lap are used), and CSV (or tab / semicolon separated) with a time column and brake and/or throttle
// columns, as exported by most telemetry tools. Columns are found by name: time / t / ms /
// timestamp, brake, throttle / gas / accel. Time in seconds or milliseconds and pedals as 0–1,
// 0–100, 0–255 or 0–65535 are detected from the data.

const KEY = 'pedalTrainer.imported.v1';
const MAX = 200;
const STEP = 20;

const read = () => {
	try {
		const list = JSON.parse(localStorage.getItem(KEY) ?? '[]');
		return Array.isArray(list) ? list : [];
	} catch {
		return [];
	}
};
const write = (list) => {
	try {
		localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX)));
	} catch {
		// Storage full or unavailable: imports last until reload.
	}
};

/** @returns {{ id: string, name: string, kind: 'brake'|'throttle', points: [number, number][] }[]} */
export const loadImported = () => read();
export const removeImported = (id) => write(read().filter((z) => z.id !== id));
export const saveImported = (zones) => write([...read(), ...zones]);

/** Scale of a pedal column from its largest value: 0–1, 0–100, 0–255 or 0–65535. */
const scaleOf = (max) => (max <= 1.5 ? 1 : max <= 100.5 ? 100 : max <= 255.5 ? 255 : 65535);

/** Parses a telemetry CSV into { t (ms), brake, throttle } rows. Throws with a readable message. */
export const parseCsv = (text) => {
	const lines = text.split(/\r?\n/).filter((l) => l.trim());
	if (lines.length < 3) throw new Error('The file has no data rows.');
	const sep = [',', ';', '\t'].sort((a, b) => lines[0].split(b).length - lines[0].split(a).length)[0];
	const header = lines[0].split(sep).map((h) => h.trim().replace(/^"|"$/g, '').toLowerCase());
	const col = (re) => header.findIndex((h) => re.test(h));
	const ti = col(/^(t|time|timestamp|ms|millis|seconds?|elapsed)\b/);
	const bi = col(/brake/);
	const gi = col(/throttle|gas|accel/);
	if (ti < 0) throw new Error('No time column found (time, t, ms or timestamp).');
	if (bi < 0 && gi < 0) throw new Error('No brake or throttle column found.');
	const rows = lines.slice(1).map((l) => l.split(sep).map((c) => Number(c.trim().replace(/^"|"$/g, ''))));
	const good = rows.filter((r) => Number.isFinite(r[ti]));
	const times = good.map((r) => r[ti]);
	const gaps = times.slice(1).map((t, i) => t - times[i]).filter((d) => d > 0).sort((a, b) => a - b);
	const median = gaps[Math.floor(gaps.length / 2)] ?? 1;
	const toMs = /ms|millis/.test(header[ti]) || median >= 1 ? 1 : 1000;
	const scale = (i) => (i < 0 ? 1 : scaleOf(Math.max(...good.map((r) => r[i]).filter(Number.isFinite))));
	const bs = scale(bi);
	const gs = scale(gi);
	const t0 = times[0];
	return good.map((r) => ({
		t: (r[ti] - t0) * toMs,
		brake: bi < 0 ? null : Math.max(0, Math.min(1, (r[bi] || 0) / bs)),
		throttle: gi < 0 ? null : Math.max(0, Math.min(1, (r[gi] || 0) / gs)),
	}));
};

/** Value of `key` at time t, linear between rows. */
const at = (rows, key, t) => {
	let lo = 0;
	let hi = rows.length - 1;
	if (t <= rows[0].t) return rows[0][key];
	if (t >= rows[hi].t) return rows[hi][key];
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (rows[mid].t <= t) lo = mid;
		else hi = mid;
	}
	const a = rows[lo];
	const b = rows[hi];
	return b.t === a.t ? b[key] : a[key] + ((b[key] - a[key]) * (t - a.t)) / (b.t - a.t);
};

/** Resampled every 20 ms from t0, times relative to t0. Values under `floor` count as zero. */
const resample = (rows, key, t0, t1, floor = 0) => {
	const out = [];
	for (let t = t0; t <= t1; t += STEP) {
		const v = at(rows, key, t);
		out.push([Math.round(t - t0), v < floor ? 0 : Math.round(v * 1000) / 1000]);
	}
	return out;
};

/** Braking zones: brake over 5% until it has been under 2% for 150 ms, 0.4–8 s long, peak 15%+. */
export const brakeZones = (rows) => {
	const zones = [];
	let start = null;
	let quietSince = null;
	for (const r of rows) {
		if (start === null) {
			if (r.brake > 0.05) start = r.t;
			continue;
		}
		if (r.brake < 0.02) quietSince ??= r.t;
		else quietSince = null;
		if (quietSince !== null && r.t - quietSince >= 150) {
			const end = quietSince;
			const len = end - start;
			const peak = Math.max(...rows.filter((x) => x.t >= start && x.t <= end).map((x) => x.brake));
			if (len >= 400 && len <= 8000 && peak >= 0.15) zones.push({ start, end, peak });
			start = null;
			quietSince = null;
		}
	}
	return zones.map((z) => ({ kind: 'brake', peak: z.peak, points: resample(rows, 'brake', z.start - 100, z.end + 100, 0.02) }));
};

/** Roll-ons: throttle from under 15% to 95%+ within 6 s. */
export const rollOns = (rows) => {
	const out = [];
	let low = null;
	for (const r of rows) {
		if (r.throttle < 0.15) low = r.t;
		else if (low !== null && r.throttle >= 0.95) {
			if (r.t - low >= 300 && r.t - low <= 6000) out.push({ kind: 'throttle', points: resample(rows, 'throttle', low - 200, r.t + 400) });
			low = null;
		}
	}
	return out;
};

/** Cuts a recording into named traces ready to save. */
export const tracesFromRows = (rows, name) => {
	const zones = rows.some((r) => r.brake !== null) ? brakeZones(rows) : [];
	const rolls = rows.some((r) => r.throttle !== null) ? rollOns(rows) : [];
	const stamp = Date.now().toString(36);
	return [
		...zones.slice(0, 40).map((z, i) => ({ id: `${stamp}-b${i}`, name: `${name} · zone ${i + 1} · ${Math.round(z.peak * 100)}%`, kind: 'brake', points: z.points })),
		...rolls.slice(0, 40).map((z, i) => ({ id: `${stamp}-t${i}`, name: `${name} · roll-on ${i + 1}`, kind: 'throttle', points: z.points })),
	];
};

// ---- racingTools recordings -----------------------------------------------------------------

const HEADER_SIZE = 24;
const TYPES = {
	u8: [1, (v, o) => v.getUint8(o)],
	i8: [1, (v, o) => v.getInt8(o)],
	u16: [2, (v, o) => v.getUint16(o, true)],
	i16: [2, (v, o) => v.getInt16(o, true)],
	u32: [4, (v, o) => v.getUint32(o, true)],
	f32: [4, (v, o) => v.getFloat32(o, true)],
};

/**
 * Decodes a racingTools frames.bin (24-byte "RTLG" header, then fixed-stride little-endian
 * records laid out by session.json's channel list) into rows { t, brake, throttle, lap, lapMs }.
 */
export const parseRacingTools = (manifest, buffer) => {
	const view = new DataView(buffer);
	const magic = String.fromCharCode(...new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength)));
	if (magic !== 'RTLG') throw new Error('frames.bin is not a racingTools recording');
	const stride = view.getUint16(6, true);
	const fields = {};
	let offset = 0;
	for (const c of manifest.channels ?? []) {
		const type = TYPES[c.type];
		if (!type) throw new Error(`unknown channel type ${c.type}`);
		fields[c.key] = { offset, read: type[1], scale: c.scale ?? 1 };
		offset += type[0];
	}
	if (offset !== stride) throw new Error('session.json does not match frames.bin');
	if (!fields.tRel || (!fields.brake && !fields.throttle)) throw new Error('the recording has no pedal channels');
	const n = Math.floor((buffer.byteLength - HEADER_SIZE) / stride);
	const get = (key, at) => (fields[key] ? fields[key].read(view, at + fields[key].offset) / fields[key].scale : null);
	const rows = [];
	for (let i = 0; i < n; i++) {
		const at = HEADER_SIZE + i * stride;
		rows.push({
			t: get('tRel', at),
			brake: get('brake', at),
			throttle: get('throttle', at),
			lap: fields.lapIndex ? get('lapIndex', at) : 0,
			lapMs: fields.lapMs ? get('lapMs', at) : null,
		});
	}
	return rows;
};

/** The rows of the fastest complete lap (a lap with a lap before and after it), or all rows. */
export const fastestLap = (rows) => {
	const laps = new Map();
	for (const r of rows) {
		const lap = laps.get(r.lap) ?? { from: r.t, to: r.t, ms: 0 };
		lap.to = r.t;
		lap.ms = Math.max(lap.ms, r.lapMs ?? 0);
		laps.set(r.lap, lap);
	}
	const ids = [...laps.keys()].sort((a, b) => a - b);
	const complete = ids.slice(1, -1).filter((id) => laps.get(id).ms > 20000);
	if (!complete.length) return { rows, lap: null };
	const best = complete.reduce((a, b) => (laps.get(b).ms < laps.get(a).ms ? b : a));
	return { rows: rows.filter((r) => r.lap === best), lap: best, ms: laps.get(best).ms };
};

const lapTime = (ms) => `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}`;

/** A short name for a recording: source, track and date ("AC ks_brands_hatch / indy · Oct 29"). */
const recordingName = (m) => {
	const date = m.startedAt ? new Date(m.startedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
	return [m.source?.toUpperCase(), m.track, date].filter(Boolean).join(' ');
};

/** Traces from one racingTools recording: the zones and roll-ons of its fastest lap. */
export const racingToolsTraces = (manifest, buffer) => {
	const best = fastestLap(parseRacingTools(manifest, buffer));
	const name = `${recordingName(manifest)}${best.lap === null ? '' : ` · lap ${lapTime(best.ms)}`}`;
	return tracesFromRows(best.rows, name);
};

/** Groups picked files into recordings (session.json + frames.bin in the same folder). */
const recordingsIn = (files) => {
	const dirs = new Map();
	for (const file of files) {
		const path = file.webkitRelativePath || file.name;
		const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
		const entry = dirs.get(dir) ?? {};
		if (/session\.json$/.test(file.name)) entry.manifest = file;
		if (/frames\.bin$/.test(file.name)) entry.frames = file;
		dirs.set(dir, entry);
	}
	return [...dirs.entries()].filter(([, e]) => e.manifest && e.frames);
};

/** Reads files picked by the user and saves every trace found. Returns { added, errors }. */
export const importTraceFiles = async (files) => {
	const added = [];
	const errors = [];
	for (const [dir, rec] of recordingsIn(files)) {
		try {
			const traces = racingToolsTraces(JSON.parse(await rec.manifest.text()), await rec.frames.arrayBuffer());
			if (!traces.length) throw new Error('no braking zones or roll-ons found');
			added.push(...traces);
		} catch (e) {
			errors.push(`${dir || 'recording'}: ${e.message}`);
		}
	}
	for (const file of files.filter((f) => /\.(csv|tsv|txt)$/i.test(f.name))) {
		try {
			const rows = parseCsv(await file.text());
			const traces = tracesFromRows(rows, file.name.replace(/\.[^.]+$/, ''));
			if (!traces.length) throw new Error('no braking zones or roll-ons found');
			added.push(...traces);
		} catch (e) {
			errors.push(`${file.name}: ${e.message}`);
		}
	}
	saveImported(added);
	return { added, errors };
};
