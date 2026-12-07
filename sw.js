// Garde l'application en mémoire sur l'iPhone pour qu'elle s'ouvre sans réseau.
// Les données, elles, sont dans IndexedDB (voir app.js) et ne transitent jamais par ici.
const VERSION = "garage-iphone-18";
const FICHIERS = ["./", "app.js", "manifest.json", "icone-180.png", "icone-512.png"];
// Module de lecture du texte (Tesseract.js + français, pdf.js) : rangé à part, il n'est
// retéléchargé que si le module lui-même change, pas à chaque version de l'appli.
const OCR = "garage-ocr-1";
const FICHIERS_OCR = ["tesseract.min.js", "worker.min.js", "fra.traineddata.gz", "pdf.min.js", "pdf.worker.min.js",
  "tesseract-core-simd-lstm.wasm.js", "tesseract-core-lstm.wasm.js", "tesseract-core-relaxedsimd-lstm.wasm.js",
  "jbig2.wasm", "openjpeg.wasm", "qcms_bg.wasm"];

async function precharger(nom, liste) {
  const cache = await caches.open(nom), base = new URL("./", self.registration.scope).pathname;
  for (const f of liste) {
    const cle = new URL(f, self.registration.scope).pathname;
    if (await cache.match(cle)) continue;
    try { const r = await fetch(new Request(f, { cache: "reload" })); if (r.ok) await cache.put(cle, r); } catch { /* réessayé à la prochaine ouverture */ }
  }
  return base;
}

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FICHIERS.map((f) => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((cles) => Promise.all(cles.filter((k) => k !== VERSION && k !== OCR).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
  // Le module de lecture (14 Mo) se met en mémoire en arrière-plan, une seule fois
  precharger(OCR, FICHIERS_OCR);
});

self.addEventListener("message", (e) => { if (e.data === "precharger-ocr") e.waitUntil(precharger(OCR, FICHIERS_OCR)); });

// Réponse immédiate depuis la mémoire, mise à jour en arrière-plan quand le réseau répond.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  const base = new URL("./", self.registration.scope).pathname;
  if (e.request.method !== "GET" || url.origin !== location.origin || !url.pathname.startsWith(base)) return;
  const cle = url.pathname === base + "index.html" ? base : url.pathname;
  // Fichiers du module de lecture : ils ne changent jamais, la mémoire suffit
  if (FICHIERS_OCR.some((f) => url.pathname === base + f)) {
    e.respondWith(caches.open(OCR).then(async (cache) => (await cache.match(cle)) || fetch(e.request).then((r) => {
      if (r.ok) cache.put(cle, r.clone());
      return r;
    })));
    return;
  }
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const enCache = await cache.match(cle);
    const reseau = fetch(e.request, { cache: "no-cache" }).then((r) => {
      if (r.ok) cache.put(cle, r.clone());
      return r;
    }).catch(() => null);
    return enCache || (await reseau) || new Response("Hors ligne", { status: 503 });
  }));
});
