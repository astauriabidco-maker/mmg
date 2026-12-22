import { readFileSync } from 'node:fs';
import path from 'node:path';

export const atelierEntry = pathname => ['/atelier', '/atelier/', '/workshop/tasks', '/workshop/tasks/'].includes(pathname);
export function atelierHtml(html) {
    if (!html.includes('/manifest.webmanifest')) throw new Error('MMG manifest link missing');
    return html.replace('href="/manifest.webmanifest"', 'href="/atelier.webmanifest"')
        .replace('href="/icons/mmg-icon.svg"', 'href="/icons/mmg-atelier.svg?v=2"')
        .replace('href="/icons/mmg-icon-192.png"', 'href="/icons/mmg-atelier-192.png?v=2"')
        .replace('<title>MMG Opérations</title>', '<title>MMG Atelier</title>')
        .replace('name="apple-mobile-web-app-title" content="MMG"', 'name="apple-mobile-web-app-title" content="MMG Atelier"');
}
export function atelierPwa() {
    const manifest = () => readFileSync(new URL('./atelier.webmanifest', import.meta.url), 'utf8');
    const autoEntry = pathname => ['/parc-auto', '/parc-auto/'].includes(pathname);
    const autoHtml = html => html
        .replace('href="/manifest.webmanifest"', 'href="/auto.webmanifest"')
        .replace('<title>MMG Opérations</title>', '<title>MMG Auto</title>')
        .replace('href="/icons/mmg-icon.svg"', 'href="/icons/mmg-auto.svg?v=2"')
        .replace('href="/icons/mmg-icon-192.png"', 'href="/icons/mmg-auto-192.png?v=2"')
        .replace('name="apple-mobile-web-app-title" content="MMG"', 'name="apple-mobile-web-app-title" content="MMG Auto"');
    return {
        name: 'mmg-atelier-pwa', enforce: 'post',
        generateBundle: { order: 'post', handler(_options, bundle) {
            const index = bundle['index.html'];
            if (!index || index.type !== 'asset') throw new Error('MMG HTML shell missing');
            this.emitFile({ type: 'asset', fileName: 'atelier.html', source: atelierHtml(String(index.source)) });
            this.emitFile({ type: 'asset', fileName: 'atelier.webmanifest', source: manifest() });
            this.emitFile({ type: 'asset', fileName: 'auto.html', source: autoHtml(String(index.source)) });
        } },
        configureServer(server) {
            server.middlewares.use(async (req, res, next) => {
                try {
                    const pathname = new URL(req.url, 'http://localhost').pathname;
                    if (pathname === '/atelier.webmanifest') {
                        res.setHeader('Content-Type', 'application/manifest+json');
                        res.setHeader('Cache-Control', 'no-cache'); res.end(manifest()); return;
                    }
                    if (!atelierEntry(pathname) && !autoEntry(pathname)) return next();
                    const html = (autoEntry(pathname) ? autoHtml : atelierHtml)(readFileSync(path.join(server.config.root, 'index.html'), 'utf8'));
                    res.setHeader('Content-Type', 'text/html'); res.setHeader('Cache-Control', 'no-cache');
                    res.end(await server.transformIndexHtml('/index.html', html));
                } catch (error) { next(error); }
            });
        },
        configurePreviewServer(server) {
            server.middlewares.use((req, _res, next) => {
                const pathname = new URL(req.url, 'http://localhost').pathname;
                if (atelierEntry(pathname)) req.url = '/atelier.html';
                if (autoEntry(pathname)) req.url = '/auto.html';
                next();
            });
        },
    };
}
