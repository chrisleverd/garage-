// Garde l'application en mémoire sur l'iPhone pour qu'elle s'ouvre sans réseau.
// Les données, elles, sont dans IndexedDB (voir app.js) et ne transitent jamais par ici.
const VERSION = "garage-iphone-14";
const FICHIERS = ["./", "app.js", "manifest.json", "icone-180.png", "icone-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FICHIERS.map((f) => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((cles) => Promise.all(cles.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Réponse immédiate depuis la mémoire, mise à jour en arrière-plan quand le PC répond.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  const base = new URL("./", self.registration.scope).pathname;
  if (e.request.method !== "GET" || url.origin !== location.origin || !url.pathname.startsWith(base)) return;
  const cle = url.pathname === base + "index.html" ? base : url.pathname;
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const enCache = await cache.match(cle);
    const reseau = fetch(e.request, { cache: "no-cache" }).then((r) => {
      if (r.ok) cache.put(cle, r.clone());
      return r;
    }).catch(() => null);
    return enCache || (await reseau) || new Response("Hors ligne", { status: 503 });
  }));
});
