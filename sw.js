// Service worker for Mushaf Hifz - what makes the app installable and lets it open offline.
//
// Cache-keying trick: this script is registered as sw.js?v=<app-version> (see pwa.js, which
// reads the same app-version meta build/make-www.* stamps into index.html). The version travels
// with the script URL, so it is read back here and used as the cache name: every deploy gets
// its own cache and activate() drops the previous one. Nothing has to be stamped into this file.
//
// Deliberately NOT precached:
//   - api.quran.com: quran-api.js already keeps its own 7-day localStorage cache, and the
//     provider's terms cap how long responses may be kept - a second, unbounded copy here would
//     quietly outlive that window.
//   - the audio CDNs and Google Fonts: large, and every one of them already degrades gracefully.
//   - fonts/qcf/*: the per-page QCF glyph fonts are fetched on demand by qcf-font.js, cached by
//     this worker's own runtime handler on first use, and there are 604 of them.
// Cross-origin requests are passed straight through untouched.

"use strict";

var VERSION = new URL(self.location.href).searchParams.get("v") || "dev";
var CACHE = "mushaf-hifz-" + VERSION;

// App shell. Asset URLs carry the same ?v= the page requests them under, so these entries are
// exact cache hits for the page's own subresource requests (not a separate copy). The icons and
// index.html are requested WITHOUT a query by the manifest and the navigation, so they stay
// bare here too.
var PRECACHE = [
  "./",
  "./index.html",
  "./manifest.json?v=" + VERSION,
  "./pwa.js?v=" + VERSION,
  "./style.css?v=" + VERSION,
  "./fonts.css?v=" + VERSION,
  "./surah-meta.js?v=" + VERSION,
  "./ayah-page.js?v=" + VERSION,
  "./quran-api.js?v=" + VERSION,
  "./page-layout.js?v=" + VERSION,
  "./qcf-font.js?v=" + VERSION,
  "./audio.js?v=" + VERSION,
  "./waqaf-ibtida.js?v=" + VERSION,
  "./app.js?v=" + VERSION,
  "./sinkron.js?v=" + VERSION,
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png",
  "./icons/favicon-32.png"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      // Added one at a time, not via cache.addAll: addAll rejects as a whole if ANY entry
      // 404s, which would fail the install and cost the app its offline support over one
      // missing optional file. Each failure is non-fatal here.
      return Promise.all(PRECACHE.map(function (url) {
        return cache.add(new Request(url, { cache: "reload" })).catch(function () {});
      }));
    }).then(function () {
      // Take over straight away rather than waiting for every tab to close - the cache name is
      // version-scoped, so a new worker's cache is independent of the one it replaces.
      return self.skipWaiting();
    })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        // same-origin caches from older builds; anything else (other apps on this origin) is
        // left alone
        if (key !== CACHE && key.indexOf("mushaf-hifz-") === 0) return caches.delete(key);
        return null;
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

// Fills the cache from a network response without disturbing the one being handed to the page
// (a Response body can only be read once, hence the clone).
function putInCache(request, response) {
  if (!response || response.status !== 200 || response.type === "opaque") return response;
  var copy = response.clone();
  caches.open(CACHE).then(function (cache) { cache.put(request, copy); }).catch(function () {});
  return response;
}

self.addEventListener("fetch", function (event) {
  var request = event.request;
  if (request.method !== "GET") return;

  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // API / audio / Firebase / Google Fonts

  // app.js's "Periksa pembaruan" fetches index.html with cache:"no-store" precisely to see what
  // the SERVER is serving. Serving that from the cache would make it always answer "already the
  // latest version" and quietly break the update button - so hand it to the network untouched.
  if (request.cache === "no-store") return;

  // Navigations: network-first, so a fresh deploy always wins and index.html is never stuck
  // behind a stale cache; the cached shell is the offline fallback.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).then(function (response) {
        // Refresh the shell copy so the offline fallback is the build the user last loaded.
        caches.open(CACHE).then(function (cache) {
          cache.put("./index.html", response.clone());
        }).catch(function () {});
        return response;
      }).catch(function () {
        return caches.match(request).then(function (exact) {
          return exact || caches.match("./index.html").then(function (shell) {
            return shell || caches.match("./");
          });
        });
      })
    );
    return;
  }

  // Static assets: cache-first, then a revalidate in the background. Cache-first is safe here
  // because every deploy bumps the ?v= on each asset URL (a new build asks for URLs this cache
  // has never seen), and it is what makes a cold start offline instant. The background refresh
  // is for un-versioned files (the per-page QCF fonts in fonts/qcf/) and for local dev.
  event.respondWith(
    caches.match(request).then(function (cached) {
      var network = fetch(request).then(function (response) {
        return putInCache(request, response);
      }).catch(function () {
        return cached; // offline: keep serving the cached copy, or undefined -> a real net error
      });
      return cached || network;
    })
  );
});