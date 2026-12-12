import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
const types = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json',
    '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.ktx2': 'image/ktx2',
    '.wasm': 'application/wasm', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
    '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
    '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
};
/** The simulator's links into training: a section and up to two plain names. */
const DEEP = /^\/(?:practice|learn|scenarios?|routes?|test|drive)(?:\/[A-Za-z0-9-]{1,64}){0,2}\/?$/;
/** Serve only the built public directory; API requests retain their original body and headers. */
export function withStatic(api, directory) {
    const root = resolve(directory);
    return async (req, res) => {
        const raw = (req.url ?? '/').split('?')[0];
        if (raw === '/api' || raw.startsWith('/api/') || raw === '/healthz')
            return api(req, res);
        const fail = (status) => { res.writeHead(status, { 'Cache-Control': 'no-store' }); res.end(); };
        if (req.method !== 'GET' && req.method !== 'HEAD')
            return fail(405);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        let path;
        try {
            path = decodeURIComponent(raw);
        }
        catch {
            return fail(400);
        }
        if (path.includes('\\') || path.includes('\0') || path.split('/').some(p => p.startsWith('.')) || path === '/CNAME')
            return fail(404);
        // Links straight into training (/practice/moving-off, /scenario/brentwood-1, /test/brentwood): the app opens them
        // from /?go=<path> (src/app/deepLink.ts in the simulator), and shows its home screen for any it does not know.
        if (DEEP.test(path)) {
            const query = new URLSearchParams((req.url ?? '').split('?')[1] ?? '');
            query.delete('go');
            const go = new URLSearchParams({ go: path.slice(1).replace(/\/$/, '') });
            res.writeHead(302, { Location: `/?${go}${query.size ? `&${query}` : ''}`, 'Cache-Control': 'no-cache' });
            res.end();
            return;
        }
        const requested = resolve(root, '.' + (path === '/' ? '/index.html' : path));
        if (!requested.startsWith(root + sep))
            return fail(404);
        try {
            // Realpath also prevents a symlink inside the build from exposing server files.
            const [file, realRoot] = await Promise.all([realpath(requested), realpath(root)]);
            if (!file.startsWith(realRoot + sep))
                return fail(404);
            const info = await stat(file);
            if (!info.isFile())
                return fail(404);
            const ext = extname(file).toLowerCase();
            res.setHeader('Content-Type', types[ext] ?? 'application/octet-stream');
            // The route lists and road maps the Driving Practice app reads (public, no credentials): any site may read them.
            if (path.startsWith('/integrations/'))
                res.setHeader('Access-Control-Allow-Origin', '*');
            const hashed = path.startsWith('/assets/') && /-[A-Za-z0-9_-]{8,}\.[^.]+$/.test(path);
            res.setHeader('Cache-Control', ext === '.html' ? 'no-cache' : hashed ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
            const compress = ['.html', '.js', '.css', '.json', '.svg', '.gltf', '.txt', '.xml'].includes(ext);
            if (compress)
                res.setHeader('Vary', 'Accept-Encoding');
            const gzip = compress && (req.headers['accept-encoding'] ?? '').split(',').some(part => {
                const [name, ...params] = part.trim().split(';');
                const quality = params.find(p => p.trim().startsWith('q='));
                return name === 'gzip' && (!quality || Number(quality.trim().slice(2)) > 0);
            });
            if (gzip)
                res.setHeader('Content-Encoding', 'gzip');
            else
                res.setHeader('Content-Length', info.size);
            if (req.method === 'HEAD') {
                res.end();
                return;
            }
            if (gzip)
                await pipeline(createReadStream(file), createGzip(), res);
            else
                await pipeline(createReadStream(file), res);
        }
        catch {
            if (!res.headersSent && !res.destroyed)
                fail(404);
            else
                res.destroy();
        }
    };
}
