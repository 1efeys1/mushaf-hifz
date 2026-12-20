// Fetches a mushaf page's word/ayah data from api.quran.com and caches it in localStorage.
// Pure network+cache concern — turning the response into what the reader actually renders
// happens in page-layout.js.
//
// Uses the `/api/qdc/verses/by_page/` endpoint with `mushaf=1` (QCF V2, 15-line Madani
// edition — matching the QCF_P*.woff2 fonts and `ayah-page.js`). Unlike `/api/v4/`, which
// ignores `mushaf` and returns V1 page boundaries while tagging words with V2 `page_number`
// (leaving 56 verses across 25 pages stranded on neighbor pages), `/api/qdc/` honors
// `mushaf=1` so every page's verse list and word `page_number` tags match 100% in a single
// request.
(function(window){
  "use strict";

  // Bump this if the requested edition/fields ever change again — old cache entries under a
  // different prefix are simply ignored (and reaped on quota eviction), instead of serving
  // whatever edition or incomplete payload happened to be cached under the same key before.
  // v4: switched from /api/v4/ + partial neighbor-merge (which served incomplete cached pages
  // when stepping to prefetched neighbors) to /api/qdc/?mushaf=1 (complete in one request).
  var CACHE_NAMESPACE = "mushafHifzTranslatedPageCache:";
  var CACHE_PREFIX = CACHE_NAMESPACE + "v4:";
  // The API provider's terms cap how long responses may be cached — 7 days.
  var CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  var API_BASE = "https://api.quran.com/api/qdc/verses/by_page/";
  // code_v2 supplies the QPC V2 glyph codes rendered with the page's QCF font.
  // text_uthmani_tajweed carries inline rule tags (see app.js's tajweed renderer) — removing
  // it silently kills the tajweed toggle.
  var WORD_FIELDS = "text_uthmani,text_uthmani_tajweed,line_number,position,code_v2";
  var VERSE_FIELDS = "verse_key,sajdah_number";
  // translations=33: Kemenag (Indonesian Islamic Affairs Ministry) verse-level translation.
  // On /api/qdc/, word-by-word gloss language requires `word_translation_language=id`
  // (`language=id` alone returns English word glosses).
  var TRANSLATION_RESOURCE_ID = "33";
  var TOTAL_PAGES = 604;

  // Lazy index built from static AYAH_PAGE (ayah-page.js): pageNo -> array of expected
  // "surah:ayah" verse_keys. Used to verify that every cached or fetched page is complete
  // (including first and last verses, which app.js's contiguity check cannot catch).
  var expectedPageKeys = null;

  function getExpectedKeysForPage(pageNo){
    if (expectedPageKeys === null){
      expectedPageKeys = Object.create(null);
      if (typeof AYAH_PAGE !== "undefined" && Array.isArray(AYAH_PAGE)){
        for (var s = 0; s < AYAH_PAGE.length; s++){
          var row = AYAH_PAGE[s];
          for (var a = 0; a < row.length; a++){
            var p = row[a];
            if (!expectedPageKeys[p]) expectedPageKeys[p] = [];
            expectedPageKeys[p].push((s + 1) + ":" + (a + 1));
          }
        }
      }
    }
    return expectedPageKeys[pageNo] || null;
  }

  function isPageComplete(pageNo, verses){
    if (!Array.isArray(verses) || !verses.length) return false;
    var expected = getExpectedKeysForPage(pageNo);
    if (!expected) return true;
    var present = Object.create(null);
    for (var i = 0; i < verses.length; i++){
      var v = verses[i];
      if (!v || !v.verse_key || !Array.isArray(v.words)) continue;
      for (var j = 0; j < v.words.length; j++){
        if (v.words[j].page_number === pageNo){
          present[v.verse_key] = true;
          break;
        }
      }
    }
    for (var k = 0; k < expected.length; k++){
      if (!present[expected[k]]) return false;
    }
    return true;
  }

  function readCache(prefix, pageNo){
    try{
      var raw = localStorage.getItem(prefix + pageNo);
      if (!raw) return null;
      var entry = JSON.parse(raw);
      if (!entry || typeof entry.fetchedAt !== "number" || !isFinite(entry.fetchedAt) || !Array.isArray(entry.verses)){
        localStorage.removeItem(prefix + pageNo);
        return null;
      }
      if (Date.now() - entry.fetchedAt > CACHE_TTL_MS || !isPageComplete(pageNo, entry.verses)){
        localStorage.removeItem(prefix + pageNo);
        return null;
      }
      return entry.verses;
    } catch(e){
      return null;
    }
  }

  // Every entry of this app's own cache, oldest-fetched first. Entries from older cache
  // versions, or entries that are unparseable or past the TTL, are removed here and left out
  // of the result — they can't be served anyway, so they're pure quota waste.
  function listEntriesByAge(){
    var entries = [];
    try{
      var doomed = [];
      for (var i = 0; i < localStorage.length; i++){
        var k = localStorage.key(i);
        if (!k || k.indexOf(CACHE_NAMESPACE) !== 0) continue;
        if (k.indexOf(CACHE_PREFIX) !== 0){
          doomed.push(k);
          continue;
        }
        var fetchedAt = NaN;
        try{ fetchedAt = JSON.parse(localStorage.getItem(k)).fetchedAt; } catch(e){ /* corrupt */ }
        if (typeof fetchedAt !== "number" || !isFinite(fetchedAt) || Date.now() - fetchedAt > CACHE_TTL_MS) doomed.push(k);
        else entries.push({ key: k, fetchedAt: fetchedAt });
      }
      doomed.forEach(function(k){ localStorage.removeItem(k); });
    } catch(e){ /* storage unavailable — nothing to reap */ }
    entries.sort(function(a, b){ return a.fetchedAt - b.fetchedAt; });
    return entries;
  }

  // A page is ~56 KB serialized, so a 5 MB quota holds under a hundred of them — and prefetch
  // means the reader walks through pages faster than they get opened. On a failed write: drop
  // expired/obsolete entries, then evict least-recently-fetched pages one at a time until this
  // one fits. Only this app's own keys are touched, and only after a write has been rejected.
  function writeCache(prefix, pageNo, verses){
    if (!isPageComplete(pageNo, verses)) return;
    var key = prefix + pageNo;
    var payload = JSON.stringify({ fetchedAt: Date.now(), verses: verses });
    try{
      localStorage.setItem(key, payload);
      return;
    } catch(e){ /* most likely quota — make room below */ }
    var live = listEntriesByAge();
    for (var i = 0; i < live.length; i++){
      try{
        localStorage.removeItem(live[i].key);
        localStorage.setItem(key, payload);
        return;
      } catch(e2){ /* still full — evict one more (or storage is unavailable entirely) */ }
    }
  }

  function getISOWeek() {
    const date = new Date();
    const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    // Kamis di minggu yang sama menentukan tahun ISO-nya
    d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return String(Math.ceil((((d - yearStart) / 86400000) + 1) / 7));
  }

  function buildPageUrl(pageNo, apiPage){
    var url = API_BASE + pageNo + "?words=true&word_fields=" + WORD_FIELDS +
      "&fields=" + VERSE_FIELDS + "&translations=" + TRANSLATION_RESOURCE_ID +
      "&language=id&word_translation_language=id&mushaf=1&per_page=all";
    if (apiPage > 1) url += "&page=" + apiPage;
    return url;
  }

  function fetchRawVersesPage(pageNo, apiPage, acc){
    return fetch(buildPageUrl(pageNo, apiPage)).then(function(res){
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    }).then(function(data){
      if (!data || !Array.isArray(data.verses)) throw new Error("unexpected API response shape");
      var combined = acc ? acc.concat(data.verses) : data.verses;
      var nextPage = data.pagination && data.pagination.next_page;
      if (nextPage && nextPage > apiPage){
        return fetchRawVersesPage(pageNo, nextPage, combined);
      }
      return combined;
    });
  }

  function fetchRawVerses(pageNo){
    return fetchRawVersesPage(pageNo, 1, null);
  }

  function neighborPagesOf(pageNo){
    var pages = [];
    if (pageNo > 1) pages.push(pageNo - 1);
    if (pageNo < TOTAL_PAGES) pages.push(pageNo + 1);
    return pages;
  }

  // One network request per page, however many callers ask (e.g. a background prefetch of
  // page N+1 followed immediately by the user stepping to N+1).
  var inFlightFetches = Object.create(null);

  function fetchRawVersesDeduped(pageNo, bypassInFlight){
    if (!bypassInFlight && inFlightFetches[pageNo]) return inFlightFetches[pageNo];
    var promise = fetchRawVerses(pageNo).then(function(verses){
      if (inFlightFetches[pageNo] === promise) delete inFlightFetches[pageNo];
      return verses;
    }).catch(function(err){
      if (inFlightFetches[pageNo] === promise) delete inFlightFetches[pageNo];
      throw err;
    });
    inFlightFetches[pageNo] = promise;
    return promise;
  }

  // Warm N-1/N+1 in the background after page N is ready, so stepping to an adjacent page is
  // instant. Best-effort: failures are ignored and retried if the user actually visits the page.
  function prefetchNeighbors(pageNo, prefix){
    neighborPagesOf(pageNo).forEach(function(n){
      if (readCache(prefix, n)) return;
      fetchRawVersesDeduped(n, false).then(function(verses){
        writeCache(prefix, n, verses);
      }).catch(function(){ /* offline/API hiccup — it'll be fetched when visited */ });
    });
  }

  var LOCAL_PAGES_DIR = "data/pages/";

  function pad3(n){
    return (n < 10 ? "00" : n < 100 ? "0" : "") + n;
  }

  function getOfflineManifest(){
    if (window.__mushafOfflineManifestPromise) return window.__mushafOfflineManifestPromise;
    var h = window.location.hostname || "";
    var p = window.location.protocol || "";
    var isLocal = (p === "file:" || p === "capacitor:" ||
      h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1" ||
      /^192\.168\./.test(h) || /^10\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
      /\.local$/i.test(h));
    if (!isLocal){
      window.__mushafOfflineManifestPromise = Promise.resolve({});
    } else {
      window.__mushafOfflineManifestPromise = fetch("data/offline-manifest.json")
        .then(function(r){ return r.ok ? r.json() : {}; })
        .catch(function(){ return {}; });
    }
    return window.__mushafOfflineManifestPromise;
  }

  function fetchLocalPage(pageNo){
    return getOfflineManifest().then(function(manifest){
      if (!manifest || !manifest.pages) return Promise.reject(new Error("no local pages"));
      return fetch(LOCAL_PAGES_DIR + pad3(pageNo) + ".json").then(function(res){
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      }).then(function(data){
        var verses = Array.isArray(data) ? data : (data && Array.isArray(data.verses) ? data.verses : null);
        if (!verses || !isPageComplete(pageNo, verses)) throw new Error("incomplete local page");
        return verses;
      });
    });
  }

  var TRANSLIT_STATIC_URL = "translit-id.json";
  var TRANSLIT_API = "https://equran.id/api/v2/surat/";
  var translitBundle = null; // { "1": ["...", ...], ... }
  var translitBundlePromise = null;
  var translitMemory = Object.create(null); // surahNo -> { "1": "...", ... }
  var inFlightTranslit = Object.create(null);

  function arrayToAyahMap(arr){
    var map = Object.create(null);
    for (var i = 0; i < arr.length; i++){
      if (typeof arr[i] === "string" && arr[i]) map[i + 1] = arr[i];
    }
    return map;
  }

  function loadTranslitBundle(){
    if (translitBundle) return Promise.resolve(translitBundle);
    if (translitBundlePromise) return translitBundlePromise;
    translitBundlePromise = fetch(TRANSLIT_STATIC_URL).then(function(res){
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    }).then(function(data){
      if (!data || typeof data !== "object") throw new Error("invalid translit-id.json");
      translitBundle = data;
      return data;
    }).catch(function(err){
      translitBundlePromise = null;
      throw err;
    });
    return translitBundlePromise;
  }

  function readTranslitCache(surahNo){
    if (translitMemory[surahNo]) return translitMemory[surahNo];
    if (translitBundle && Array.isArray(translitBundle[String(surahNo)])){
      var map = arrayToAyahMap(translitBundle[String(surahNo)]);
      translitMemory[surahNo] = map;
      return map;
    }
    return null;
  }

  function fetchRemoteTranslit(surahNo){
    return fetch(TRANSLIT_API + surahNo).then(function(res){
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    }).then(function(json){
      var list = json && json.data && Array.isArray(json.data.ayat) ? json.data.ayat : null;
      if (!list) throw new Error("unexpected equran.id response shape");
      var ayat = Object.create(null);
      for (var i = 0; i < list.length; i++){
        var a = list[i];
        if (a && a.nomorAyat && typeof a.teksLatin === "string"){
          ayat[a.nomorAyat] = a.teksLatin.trim();
        }
      }
      translitMemory[surahNo] = ayat;
      return ayat;
    });
  }

  window.QuranApi = {
    // Promise<verses[]> — from local data/pages/NNN.json if bundled/downloaded, else from
    // localStorage cache if fresh and complete, otherwise fetched from api.quran.com and cached.
    // Both view modes share this one fetch. `force` skips the localStorage cache read and
    // refetches/overwrites — used by app.js's verse-gap self-heal if a response is ever incomplete.
    loadPage: function(pageNo, force){
      const params = new URLSearchParams(window.location.search);
      const w = params.get('w') || getISOWeek();
      const prefix = CACHE_PREFIX + w + ":";
      if (!force){
        var cached = readCache(prefix, pageNo);
        if (cached){
          prefetchNeighbors(pageNo, prefix);
          return Promise.resolve(cached);
        }
      }
      return fetchLocalPage(pageNo).catch(function(){
        return fetchRawVersesDeduped(pageNo, !!force).then(function(verses){
          // If a live response is somehow incomplete (transient API glitch), retry once before
          // returning; writeCache also refuses to persist incomplete payloads.
          if (!isPageComplete(pageNo, verses)){
            return fetchRawVersesDeduped(pageNo, true).then(function(retryVerses){
              writeCache(prefix, pageNo, retryVerses);
              prefetchNeighbors(pageNo, prefix);
              return retryVerses;
            }).catch(function(){
              return verses;
            });
          }
          writeCache(prefix, pageNo, verses);
          prefetchNeighbors(pageNo, prefix);
          return verses;
        });
      });
    },

    // Synchronous lookup of already-loaded Indonesian transliteration map for a surah.
    getCachedTranslit: function(surahNo){
      return readTranslitCache(surahNo);
    },

    // Promise<Record<ayahNo, teksLatin>> — Indonesian per-ayah transliteration from bundled
    // static translit-id.json (equran.id dataset), with live equran.id API fallback.
    loadTranslit: function(surahNo){
      var cached = readTranslitCache(surahNo);
      if (cached) return Promise.resolve(cached);
      if (inFlightTranslit[surahNo]) return inFlightTranslit[surahNo];
      var promise = loadTranslitBundle().then(function(bundle){
        var arr = bundle[String(surahNo)];
        if (!Array.isArray(arr)) throw new Error("surah missing in translit-id.json");
        var map = arrayToAyahMap(arr);
        translitMemory[surahNo] = map;
        return map;
      }).catch(function(){
        return fetchRemoteTranslit(surahNo);
      }).then(function(ayat){
        if (inFlightTranslit[surahNo] === promise) delete inFlightTranslit[surahNo];
        return ayat;
      }).catch(function(err){
        if (inFlightTranslit[surahNo] === promise) delete inFlightTranslit[surahNo];
        throw err;
      });
      inFlightTranslit[surahNo] = promise;
      return promise;
    }
  };
})(window);
