// Service worker da Print Art — app shell em cache, HTML sempre da rede primeiro.
var CACHE = "print-art-v1";
var SHELL = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/api/icon?size=192",
  "/api/icon?size=512",
  "/api/icon?size=maskable",
  "/api/icon?size=180"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) { return cache.addAll(SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        return key === CACHE ? null : caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (event) {
  var url = new URL(event.request.url);
  // Nunca cachear: API própria, Supabase e qualquer origem externa ou não-GET.
  if (event.request.method !== "GET" || url.origin !== self.location.origin ||
      (url.pathname.indexOf("/api/") === 0 && url.pathname !== "/api/icon")) {
    return;
  }
  var isHTML = event.request.mode === "navigate" ||
    url.pathname === "/" || url.pathname === "/index.html";
  if (isHTML) {
    // Network-first: versão nova aparece na hora; cache só como reserva offline.
    event.respondWith(
      fetch(event.request).then(function (res) {
        var copy = res.clone();
        caches.open(CACHE).then(function (cache) { cache.put("/index.html", copy); });
        return res;
      }).catch(function () {
        return caches.match("/index.html");
      })
    );
    return;
  }
  // Ícones e manifesto: cache-first, atualizando em segundo plano.
  event.respondWith(
    caches.match(event.request).then(function (cached) {
      var network = fetch(event.request).then(function (res) {
        var copy = res.clone();
        caches.open(CACHE).then(function (cache) { cache.put(event.request, copy); });
        return res;
      }).catch(function () { return cached; });
      return cached || network;
    })
  );
});
