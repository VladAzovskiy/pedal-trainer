// Tiny static server for the web/ folder. No dependencies: `node server.js`.
// ES modules do not load from file:// URLs, so the app needs to be served over http.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'web');
const port = Number(process.env.PORT) || 8100;
const types = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
};

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url ?? '/', 'http://localhost');
	// Diagnostics: hid.html posts what the wheel base reports, for offline analysis.
	if (req.method === 'POST' && url.pathname === '/api/hid-dump') {
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const dir = path.join(path.dirname(root), 'diagnostics');
		await fs.mkdir(dir, { recursive: true });
		await fs.writeFile(path.join(dir, 'hid-dump.json'), Buffer.concat(chunks));
		res.writeHead(204).end();
		return;
	}
	const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
	const file = path.resolve(root, relative);
	if (file !== root && !file.startsWith(root + path.sep)) {
		res.writeHead(403).end();
		return;
	}
	try {
		const body = await fs.readFile(file);
		res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
		res.end(body);
	} catch {
		res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
	}
});

// localhost only: the Gamepad API needs a secure context, and localhost counts as one.
server.listen(port, '127.0.0.1', () => console.log(`Pedal Trainer on http://localhost:${port}/`));

// Thrustmaster wheel bases (T300RS, T150, T500) boot in a generic "FFB Wheel" mode (044f:b65d)
// that reports only steering and the d-pad; the pedals connected to the base are missing.
// Thrustmaster's driver switches the base to its full mode with a vendor USB request, which
// browsers cannot send. On macOS we do it here with tools/tmwheel, every couple of seconds so a
// replugged base is switched too.
if (process.platform === 'darwin') {
	const tools = path.join(path.dirname(root), 'tools');
	const bin = path.join(tools, 'tmwheel');
	const run = () =>
		execFile(bin, ['auto'], (err, stdout, stderr) => {
			const out = (stdout + stderr).trim();
			if (out) console.log(`[wheel] ${out}`);
		});
	const start = () => setInterval(run, 2000).unref();
	if (existsSync(bin)) start();
	else
		execFile('clang', ['-framework', 'IOKit', '-framework', 'CoreFoundation', '-o', bin, path.join(tools, 'tmwheel.c')], (err) => {
			if (err) console.log('[wheel] could not build tools/tmwheel (install Xcode command line tools); wheel bases will stay in generic mode');
			else start();
		});
}
