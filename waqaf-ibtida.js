// Fetches per-page Waqaf & Ibtida' (stop & restart) markers from the private
// Cloudflare Worker and caches each page in localStorage (7-day TTL).
//
// Attribution (QUA Dataset License 1.0, Section 8a):
// Timing source: QUD Technologies - Qur'anic Universal Audio (https://qud.dev)
(function (window) {
  "use strict";

  var WORKER_BASE = "https://mushaf-hifz-waqaf-worker.harun-coder.workers.dev/waqaf";
  var metaVerEl = typeof document !== "undefined" && document.querySelector('meta[name="app-version"]');
  var APP_VERSION = ((metaVerEl && metaVerEl.getAttribute("content")) || "v3").trim();
  var CACHE_NAMESPACE = "mushafHifzWaqafIbtidaCache:";
  var CACHE_PREFIX = CACHE_NAMESPACE + APP_VERSION + ":";
  var CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  var TOTAL_PAGES = 604;

  // Drop old cache versions whenever app-version changes once on boot.
  try {
    var legacyKeys = [];
    for (var li = 0; li < localStorage.length; li++) {
      var lk = localStorage.key(li);
      if (lk && lk.indexOf(CACHE_NAMESPACE) === 0 && lk.indexOf(CACHE_PREFIX) !== 0) {
        legacyKeys.push(lk);
      }
    }
    legacyKeys.forEach(function (k) { localStorage.removeItem(k); });
  } catch (e) { /* storage unavailable */ }

  var memCache = Object.create(null);
  var inFlight = Object.create(null);

  function readStorage(pageNo) {
    try {
      var raw = localStorage.getItem(CACHE_PREFIX + pageNo);
      if (!raw) return null;
      var entry = JSON.parse(raw);
      if (!entry || typeof entry.fetchedAt !== "number" || !entry.data || typeof entry.data !== "object") {
        localStorage.removeItem(CACHE_PREFIX + pageNo);
        return null;
      }
      if (Date.now() - entry.fetchedAt > CACHE_TTL_MS) {
        localStorage.removeItem(CACHE_PREFIX + pageNo);
        return null;
      }
      return entry.data;
    } catch (e) {
      return null;
    }
  }

  function writeStorage(pageNo, data) {
    try {
      localStorage.setItem(CACHE_PREFIX + pageNo, JSON.stringify({
        fetchedAt: Date.now(),
        data: data
      }));
    } catch (e) {
      // Storage quota full or unavailable — memory cache still works for this session.
    }
  }

  function getCachedPage(pageNo) {
    pageNo = +pageNo;
    if (!pageNo || pageNo < 1 || pageNo > TOTAL_PAGES) return null;
    if (memCache[pageNo]) return memCache[pageNo];
    var stored = readStorage(pageNo);
    if (stored) {
      memCache[pageNo] = stored;
      return stored;
    }
    return null;
  }

  function loadPage(pageNo) {
    pageNo = +pageNo;
    if (!pageNo || pageNo < 1 || pageNo > TOTAL_PAGES) {
      return Promise.resolve({ page: pageNo, reciters: {}, ayahs: {} });
    }
    var cached = getCachedPage(pageNo);
    if (cached) return Promise.resolve(cached);
    if (inFlight[pageNo]) return inFlight[pageNo];

    var url = WORKER_BASE + "?page=" + pageNo + "&v=" + encodeURIComponent(APP_VERSION);
    var p = fetch(url, { mode: "cors" })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (json) {
        var data = {
          page: pageNo,
          reciters: (json && json.reciters && typeof json.reciters === "object") ? json.reciters : {},
          ayahs: (json && json.ayahs && typeof json.ayahs === "object") ? json.ayahs : {}
        };
        memCache[pageNo] = data;
        writeStorage(pageNo, data);
        return data;
      })
      .finally(function () {
        delete inFlight[pageNo];
      });

    inFlight[pageNo] = p;
    return p;
  }

  function prefetchPage(pageNo) {
    pageNo = +pageNo;
    if (!pageNo || pageNo < 1 || pageNo > TOTAL_PAGES) return;
    if (getCachedPage(pageNo) || inFlight[pageNo]) return;
    loadPage(pageNo).catch(function () {});
  }

  function clearCache() {
    memCache = Object.create(null);
    try {
      var doomed = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf(CACHE_PREFIX) === 0) doomed.push(k);
      }
      doomed.forEach(function (k) { localStorage.removeItem(k); });
    } catch (e) { /* ignore */ }
  }

  window.WaqafIbtida = {
    loadPage: loadPage,
    getCachedPage: getCachedPage,
    prefetchPage: prefetchPage,
    clearCache: clearCache,
    ATTRIBUTION: "QUD Technologies - Qur'anic Universal Audio",
    ATTRIBUTION_URL: "https://qud.dev",
    LICENSE_NAME: "QUA Dataset License 1.0",
    LICENSE_URL: "https://github.com/QUD-Technologies/quranic-universal-audio/blob/main/LICENSE"
  };
})(window);
