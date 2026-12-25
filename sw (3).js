// Finance app service worker (v6) — offline-first.
// 1) INSTALL is tiny and fast (only the app files) so the worker always activates, even on a weak network.
// 2) The Firebase SDK files (from gstatic) are saved in the background (page asks for it) and also
//    whenever the page loads them while this worker is active.
// 3) Opening the app: asks the server for max ~1.2 s, otherwise shows the saved copy.
const CACHE_NAME = "finance-app-v6";
const APP_FILES = ["./", "./index.html", "./manifest.json", "./icon-192.png", "./icon-512.png"];
const FIREBASE_ENTRY = [
    "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js",
    "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js",
    "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js"
];

function withTimeout(promise, ms) {
    return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
}

async function precacheModule(cache, url, seen) {
    if (seen.has(url) || seen.size > 80) return;
    seen.add(url);
    try {
        let res = await cache.match(url);
        if (!res) {
            res = await withTimeout(fetch(url, { mode: "cors" }), 40000);
            if (!res.ok) return;
            await cache.put(url, res.clone());
        }
        const text = await res.clone().text();
        const re = /(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;
        let m;
        while ((m = re.exec(text))) await precacheModule(cache, new URL(m[1], url).href, seen);
    } catch (e) { /* best effort */ }
}

async function precacheFirebase() {
    const cache = await caches.open(CACHE_NAME);
    const seen = new Set();
    for (const url of FIREBASE_ENTRY) await precacheModule(cache, url, seen);
}

self.addEventListener("install", (event) => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE_NAME);
        for (const file of APP_FILES) {
            try { await withTimeout(cache.add(new Request(file, { cache: "reload" })), 20000); }
            catch (error) { console.warn("Cache செய்ய முடியவில்லை:", file, error); }
        }
        await self.skipWaiting();     // never wait for the big Firebase files
    })());
});

self.addEventListener("activate", (event) => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter(k => k.startsWith("finance-app-") && k !== CACHE_NAME).map(k => caches.delete(k)));
        await self.clients.claim();
    })());
});

// The page asks: "save everything for offline now"
self.addEventListener("message", (event) => {
    if (event.data && event.data.type === "PRECACHE_NOW") {
        event.waitUntil((async () => {
            const cache = await caches.open(CACHE_NAME);
            for (const file of APP_FILES) { try { if (!(await cache.match(file))) await cache.add(new Request(file, { cache: "reload" })); } catch (e) {} }
            await precacheFirebase();
        })());
    }
});

async function notifyUpdated() {
    const clients = await self.clients.matchAll({ type: "window" });
    clients.forEach(c => c.postMessage({ type: "APP_UPDATED" }));
}

const OFFLINE_HTML = '<!doctype html><html lang="ta"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ஆஃப்லைன்</title></head>' +
    '<body style="font-family:sans-serif;text-align:center;padding:40px 20px;"><h2>📴 இணையம் இல்லை</h2>' +
    '<p>இந்த போனில் ஆப் இன்னும் சேமிக்கப்படவில்லை. ஒரு முறை இணையத்துடன் ஆப்பை திறந்து, 1 நிமிடம் காத்திருங்கள்; அதன் பிறகு ஆஃப்லைனிலும் திறக்கும்.</p>' +
    '<button onclick="location.reload()" style="padding:12px 24px;font-size:16px;border:0;border-radius:10px;background:#2563eb;color:#fff;">மீண்டும் முயற்சி</button></body></html>';

self.addEventListener("fetch", (event) => {
    const request = event.request;
    if (request.method !== "GET") return;
    const url = new URL(request.url);

    // Firebase SDK files: cache first (so the app starts offline), saved on first use.
    if (url.hostname === "www.gstatic.com" && url.pathname.startsWith("/firebasejs/")) {
        event.respondWith((async () => {
            const cached = await caches.match(request);
            if (cached) return cached;
            const res = await fetch(request);
            if (res.ok) { const c = await caches.open(CACHE_NAME); await c.put(request, res.clone()); }
            return res;
        })());
        return;
    }

    if (url.origin !== self.location.origin) return;   // Firestore data, login etc. untouched

    // Opening the app
    if (request.mode === "navigate") {
        event.respondWith((async () => {
            const cache = await caches.open(CACHE_NAME);
            const cached = (await cache.match(request, { ignoreSearch: true })) ||
                           (await cache.match("./index.html")) || (await cache.match("./"));

            const net = fetch(request, { cache: "no-cache" }).then(async (res) => {
                if (res && res.ok) {
                    const oldText = cached ? await cached.clone().text() : null;
                    const newText = await res.clone().text();
                    await cache.put("./index.html", res.clone());
                    await cache.put(request, res.clone());
                    if (oldText !== null && oldText !== newText) await notifyUpdated();
                }
                return res;
            }).catch(() => null);

            if (!cached) {
                const fresh = await net;
                return fresh || new Response(OFFLINE_HTML, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
            }
            const quick = await Promise.race([net, new Promise(r => setTimeout(() => r(null), 1200))]);
            event.waitUntil(net);
            return (quick && quick.ok) ? quick : cached;
        })());
        return;
    }

    // Other files of this app: cache first
    event.respondWith((async () => {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        try {
            const res = await fetch(request);
            if (res.ok) { const c = await caches.open(CACHE_NAME); await c.put(request, res.clone()); }
            return res;
        } catch {
            return new Response("Offline-ல் இந்தக் கோப்பு கிடைக்கவில்லை.", { status: 503 });
        }
    })());
});
