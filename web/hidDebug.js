// WebHID diagnostics: shows what the wheel base actually reports, below the Gamepad API.
// Lists the parsed report descriptor, live raw input reports (changed bytes highlighted),
// each field decoded from the descriptor, and per-byte min/max seen. "Save dump" downloads it
// all as hid-dump.json.

const $ = (id) => document.getElementById(id);
const THRUSTMASTER = 0x044f;
const hex = (n, w = 4) => n.toString(16).padStart(w, '0');

let device = null;
const last = new Map(); // reportId -> Uint8Array
const ranges = new Map(); // reportId -> { min: number[], max: number[] }
const log = []; // recent reports for the dump
let fieldsByReport = new Map();

if (!('hid' in navigator)) $('no-hid').hidden = false;

$('connect').onclick = () => connect([{ vendorId: THRUSTMASTER }]);
$('connect-any').onclick = () => connect([]);
$('dump').onclick = sendDump;

navigator.hid?.getDevices().then((devices) => {
	const tm = devices.find((d) => d.vendorId === THRUSTMASTER);
	if (tm) open(tm);
});

async function connect(filters) {
	const [picked] = await navigator.hid.requestDevice({ filters });
	if (picked) await open(picked);
}

async function open(d) {
	if (device) device.removeEventListener('inputreport', onReport);
	device = d;
	if (!device.opened) await device.open();
	device.addEventListener('inputreport', onReport);
	$('status').textContent = `${device.productName} ${hex(device.vendorId)}:${hex(device.productId)}`;
	fieldsByReport = layoutFields(device.collections);
	$('desc').textContent = describe(device);
}

/** Walks the parsed descriptor and assigns each input field its bit offset within its report. */
function layoutFields(collections) {
	const out = new Map();
	const walk = (cols) => {
		for (const c of cols) {
			for (const r of c.inputReports ?? []) {
				const fields = out.get(r.reportId) ?? [];
				let bit = fields.bitEnd ?? 0;
				for (const item of r.items) {
					for (let i = 0; i < item.reportCount; i++) {
						const usage = item.isRange
							? item.usageMinimum + i
							: (item.usages?.[Math.min(i, item.usages.length - 1)] ?? 0);
						fields.push({ bit, size: item.reportSize, usage, min: item.logicalMinimum, max: item.logicalMaximum, constant: item.isConstant });
						bit += item.reportSize;
					}
				}
				fields.bitEnd = bit;
				out.set(r.reportId, fields);
			}
			walk(c.children ?? []);
		}
	};
	walk(collections);
	return out;
}

const usageName = (u) => {
	const page = u >>> 16, id = u & 0xffff;
	const desktop = { 0x30: 'X', 0x31: 'Y', 0x32: 'Z', 0x33: 'Rx', 0x34: 'Ry', 0x35: 'Rz', 0x36: 'Slider', 0x37: 'Dial', 0x39: 'Hat' };
	if (page === 0x01) return desktop[id] ?? `Desktop 0x${hex(id, 2)}`;
	if (page === 0x09) return `Button ${id}`;
	if (page === 0x02) return { 0xbb: 'Throttle', 0xc4: 'Accelerator', 0xc5: 'Brake', 0xc8: 'Steering', 0xba: 'Rudder' }[id] ?? `Sim 0x${hex(id, 2)}`;
	return `page 0x${hex(page)} usage 0x${hex(id)}`;
};

function describe(d) {
	const lines = [`${d.productName}  vendor ${hex(d.vendorId)} product ${hex(d.productId)}`];
	const walk = (cols, depth) => {
		for (const c of cols) {
			lines.push(`${'  '.repeat(depth)}collection page 0x${hex(c.usagePage)} usage 0x${hex(c.usage)} type ${c.type}`);
			for (const kind of ['inputReports', 'outputReports', 'featureReports']) {
				for (const r of c[kind] ?? []) {
					lines.push(`${'  '.repeat(depth + 1)}${kind} id ${r.reportId}`);
					for (const it of r.items) {
						const usages = it.isRange
							? `${usageName(it.usageMinimum)}..${usageName(it.usageMaximum)}`
							: (it.usages ?? []).map(usageName).join(', ');
						lines.push(`${'  '.repeat(depth + 2)}${it.reportCount}x${it.reportSize}b [${it.logicalMinimum}..${it.logicalMaximum}] ${it.isConstant ? 'const' : usages}`);
					}
				}
			}
			walk(c.children ?? [], depth + 1);
		}
	};
	walk(d.collections, 1);
	return lines.join('\n');
}

const readBits = (bytes, bit, size) => {
	let v = 0;
	for (let i = 0; i < size; i++) {
		const b = bit + i;
		if ((bytes[b >> 3] >> (b & 7)) & 1) v += 2 ** i;
	}
	return v;
};

let pending = false;
function onReport(e) {
	const bytes = new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength);
	const copy = bytes.slice();
	const prev = last.get(e.reportId);
	last.set(e.reportId, copy);
	let r = ranges.get(e.reportId);
	if (!r) ranges.set(e.reportId, (r = { min: Array.from(copy), max: Array.from(copy) }));
	copy.forEach((b, i) => { r.min[i] = Math.min(r.min[i] ?? b, b); r.max[i] = Math.max(r.max[i] ?? b, b); });
	if (!prev || prev.some((b, i) => b !== copy[i])) {
		log.push({ t: Math.round(e.timeStamp), id: e.reportId, hex: Array.from(copy, (b) => hex(b, 2)).join(' ') });
		if (log.length > 3000) log.shift();
	}
	if (!pending) { pending = true; requestAnimationFrame(render); }
}

function render() {
	pending = false;
	const live = [];
	const fields = [];
	for (const [id, bytes] of last) {
		const r = ranges.get(id);
		const cells = Array.from(bytes, (b, i) => {
			const moved = r.min[i] !== r.max[i];
			return `<span class="${moved ? 'chg' : ''}" title="byte ${i} min ${r.min[i]} max ${r.max[i]}">${hex(b, 2)}</span>`;
		});
		live.push(`id ${id}: ${cells.join(' ')}`);
		const moved = Array.from(bytes.keys()).filter((i) => r.min[i] !== r.max[i]).map((i) => `b${i} ${r.min[i]}..${r.max[i]}`);
		live.push(`   moved: ${moved.join(', ') || 'none'}`);
		for (const f of fieldsByReport.get(id) ?? []) {
			if (f.constant) continue;
			fields.push(`id ${id} bit ${String(f.bit).padStart(3)} ${String(f.size).padStart(2)}b ${usageName(f.usage).padEnd(12)} = ${readBits(bytes, f.bit, f.size)}`);
		}
	}
	$('live').innerHTML = live.join('\n');
	$('fields').textContent = fields.join('\n') || 'no descriptor fields';
}

async function sendDump() {
	const dump = {
		when: new Date().toISOString(),
		userAgent: navigator.userAgent,
		device: device && { name: device.productName, vendorId: device.vendorId, productId: device.productId },
		descriptor: device ? describe(device) : null,
		collections: device ? plain(device.collections) : null,
		ranges: Object.fromEntries(ranges),
		reports: log,
		otherDevices: (await navigator.hid.getDevices()).map((d) => `${d.productName} ${hex(d.vendorId)}:${hex(d.productId)}`),
		gamepads: Array.from(navigator.getGamepads()).filter(Boolean).map((p) => ({ id: p.id, mapping: p.mapping, axes: Array.from(p.axes), buttons: p.buttons.length })),
	};
	const url = URL.createObjectURL(new Blob([JSON.stringify(dump, null, 1)], { type: 'application/json' }));
	const a = Object.assign(document.createElement('a'), { href: url, download: 'hid-dump.json' });
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
	$('status').textContent = 'Dump saved ✓';
}

/** WebHID descriptor objects are not JSON-serializable; copy their getters into plain data. */
function plain(v) {
	if (Array.isArray(v)) return v.map(plain);
	if (v && typeof v === 'object') {
		const o = {};
		for (let p = v; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
			for (const k of Object.getOwnPropertyNames(p)) {
				if (k === 'constructor' || k in o) continue;
				const x = v[k];
				if (typeof x !== 'function') o[k] = plain(x);
			}
		}
		return o;
	}
	return v;
}
