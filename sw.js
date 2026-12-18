/** ============================================================
 *  sw.js — Service Worker for Offline PWA Support
 * ============================================================ */

const CACHE_NAME = 'pdf-flow-v22';
const ASSETS_TO_CACHE = [
    './',
    './index.html',
    './merge-pdf.html',
    './image-to-pdf.html',
    './signature.html',
    './qr-signature.html',
    './verify-qr.html',
    './split-pdf.html',
    './pdf-to-image.html',
    './organize-pdf.html',
    './watermark-pdf.html',
    './page-number-pdf.html',
    './protect-pdf.html',
    './compress-pdf.html',
    './ocr-pdf.html',
    './rotate-pdf.html',
    './unlock-pdf.html',
    './crop-pdf.html',
    './word-to-pdf.html',
    './excel-to-pdf.html',
    './edit-pdf.html',
    './style.css',
    './signature.css',
    './qr-signature.css',
    './verify-qr.css',
    './theme.js',
    './image-to-pdf.js',
    './signature.js',
    './qr-signature.js',
    './verify-qr.js',
    './split-pdf.js',
    './pdf-to-image.js',
    './organize-pdf.js',
    './watermark-pdf.js',
    './page-number-pdf.js',
    './protect-pdf.js',
    './compress-pdf.js',
    './ocr-pdf.js',
    './unlock-pdf.js',
    './crop-pdf.js',
    './word-to-pdf.js',
    './excel-to-pdf.js',
    './edit-pdf.js',
    './gdrive-config.js',
    './gdrive-picker.js',
    './manifest.json',
    './favicon.svg',
    './favicon-32x32.png',
    './apple-touch-icon.png'
];

self.addEventListener('install', (e) => {
    e.waitUntil(
        caches.open(CACHE_NAME).then((cache) => {
            return cache.addAll(ASSETS_TO_CACHE);
        }).then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys().then((keys) => {
            return Promise.all(
                keys.map((k) => {
                    if (k !== CACHE_NAME) return caches.delete(k);
                })
            );
        }).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (e) => {
    // 1. Bypass Service Worker for non-GET requests (e.g. POST to TrueEdit) or API endpoints
    if (e.request.method !== 'GET' || e.request.url.includes('/api/')) {
        return;
    }

    const reqUrl = new URL(e.request.url);
    const isSameOrigin = reqUrl.origin === self.location.origin;
    const isCodeOrDoc = isSameOrigin && (
        e.request.mode === 'navigate' ||
        /\.(html|js|css|json)$/i.test(reqUrl.pathname) ||
        reqUrl.pathname === '/'
    );

    // 2. Network-First for same-origin HTML/JS/CSS/JSON so updates apply immediately while keeping offline fallback
    if (isCodeOrDoc) {
        e.respondWith(
            fetch(e.request)
                .then((networkResponse) => {
                    if (networkResponse && networkResponse.ok) {
                        const cloned = networkResponse.clone();
                        caches.open(CACHE_NAME).then((cache) => cache.put(e.request, cloned)).catch(() => {});
                    }
                    return networkResponse;
                })
                .catch(() => caches.match(e.request, { ignoreSearch: true }))
        );
        return;
    }

    // 3. Cache-First with network fallback for static images/icons/CDN libraries
    e.respondWith(
        caches.match(e.request, { ignoreSearch: true }).then((cachedResponse) => {
            return cachedResponse || fetch(e.request).catch(() => cachedResponse);
        })
    );
});
