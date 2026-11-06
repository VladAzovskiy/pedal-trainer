// Tiny static server for the web/ folder. No dependencies: `node server.js`.
// ES modules do not load from file:// URLs, so the app needs to be served over http.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
