const CACHE_NAME = 'mmg-pwa-shell-v7';
const STATIC_ASSETS = [
    '/',
    '/index.html',
    '/manifest.webmanifest',
    '/auto.html',
    '/auto.webmanifest',
    '/icons/mmg-auto.svg?v=2',
    '/icons/mmg-auto-192.png?v=2',
    '/icons/mmg-auto-512.png?v=2',
    '/icons/mmg-auto-maskable-512.png?v=2',
    '/atelier.html',
    '/atelier.webmanifest',
    '/icons/mmg-icon.svg',
    '/icons/mmg-icon-192.png',
    '/icons/mmg-icon-512.png',
    '/icons/mmg-icon-maskable-512.png',
    '/icons/mmg-atelier.svg?v=2',
    '/icons/mmg-atelier-192.png?v=2',
    '/icons/mmg-atelier-512.png?v=2',
    '/icons/mmg-atelier-maskable-512.png?v=2',
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)).then(() => self.skipWaiting()),
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches
            .keys()
            .then((keys) => Promise.all(keys.filter((key) => key.startsWith('mmg-pwa-shell-') && key !== CACHE_NAME).map((key) => caches.delete(key))))
            .then(() => self.clients.claim()),
    );
});

const isStaticAsset = (url) => {
    return /\.(?:js|css|png|svg|ico|webmanifest|woff2?)$/i.test(url.pathname);
};

self.addEventListener('fetch', (event) => {
    const { request } = event;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;
    if (url.pathname.startsWith('/api') || url.pathname.startsWith('/ws') || url.pathname === '/health') return;

    if (request.mode === 'navigate') {
        const shell = ['/parc-auto', '/parc-auto/'].includes(url.pathname) ? '/auto.html' : ['/atelier', '/atelier/', '/workshop/tasks', '/workshop/tasks/'].includes(url.pathname) ? '/atelier.html' : '/index.html';
        event.respondWith(
            fetch(request, { cache: 'no-store' })
                .then((response) => {
                    if (response.ok) {
                        const copy = response.clone();
                        event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(shell, copy)));
                    }
                    return response;
                })
                .catch(() => caches.match(shell)),
        );
        return;
    }

    if (isStaticAsset(url)) {
        event.respondWith(
            caches.match(request).then(async (cached) => {
                const fresh = fetch(request)
                    .then((response) => {
                        if (response.ok) {
                            const copy = response.clone();
                            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
                        }
                        return response;
                    })
                    .catch(() => null);
                if (cached) {
                    fresh.catch(() => null);
                    return cached;
                }
                return (await fresh) || new Response('', { status: 504, statusText: 'Offline' });
            }),
        );
    }
});
