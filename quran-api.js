// Fetches a mushaf page's word/ayah data from api.quran.com and caches it in localStorage.
// Pure network+cache concern — turning the response into what the reader actually renders
// happens in page-layout.js.
//
// Requests the 16-line Madani edition (this app's target — see NOTES.md for the 15-line/
// 16-line distinction). Quirk confirmed by direct testing, not documented anywhere: which
// edition's line_number values come back has nothing to do with the `mushaf` query param —
// it flips on whether `code_v2` is in word_fields. Its value IS used now (the "QCF V2"
// choice renders these QPC glyph codes with the page's QCF font, in both view modes), but it
// also doubles as the edition switch — removing it silently reverts to the 15-line edition.
(function(window){
  "use strict";

  // Bump this if the requested edition/fields ever change again — old cache entries under a
  // different prefix are simply ignored (and age out via each browser's own storage limits),
  // instead of serving whatever edition happened to be cached under the same key before.
  // v3: entries written before the neighbor-merge fix below are missing recovered verses on
  // ~30 pages and must not be served. Single namespace now: both view modes read this same
  // translated response (the mushaf layout needs word.translation for its optional per-word
  // glosses, and sharing means switching view modes never refetches).
  var CACHE_PREFIX = "mushafHifzTranslatedPageCache:v3:";
  // The API provider's terms cap how long responses may be cached — 7 days.
  var CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  var API_BASE = "https://api.quran.com/api/v4/verses/by_page/";
  // code_v2 must stay in word_fields — see file header (it both supplies the glyph codes and
  // pins every fetch to the same 16-line page boundaries: buildPageLines and
  // buildAyahBlocks both filter words by page_number, and 15-line vs 16-line editions don't
  // share page breaks). text_uthmani_tajweed carries inline rule tags (see app.js's tajweed
  // renderer) — same caveat: removing it silently kills the tajweed toggle.
  var WORD_FIELDS = "text_uthmani,text_uthmani_tajweed,line_number,position,code_v2";
  var VERSE_FIELDS = "verse_key,sajdah_number";
  // translations=33: Kemenag (Indonesian Islamic Affairs Ministry) verse-level translation —
  // the standard/default Indonesian option among api.quran.com's resources. language=id: word-
  // by-word gloss language (word_translation_language does NOT do this, confirmed by testing).
  var TRANSLATION_RESOURCE_ID = "33";
  var TOTAL_PAGES = 604;

  // Returns { verses, partial } or null. `partial` marks an entry written by a neighbor's
  // prefetch: it was merged one-way only, so it may be missing a verse its own (two-sided) load
  // would have recovered. loadPage still serves it immediately — that instant start is the
  // whole point of prefetching — but schedules the full load behind it to complete the entry.
  function readCacheEntry(prefix, pageNo){
    try{
      var raw = localStorage.getItem(prefix + pageNo);
      if (!raw) return null;
      var entry = JSON.parse(raw);
      if (!entry || typeof entry.fetchedAt !== "number" || !Array.isArray(entry.verses)) return null;
      if (Date.now() - entry.fetchedAt > CACHE_TTL_MS){
        localStorage.removeItem(prefix + pageNo);
        return null;
      }
      return { verses: entry.verses, partial: entry.partial === true };
    } catch(e){
      return null;
    }
  }

  function readCache(prefix, pageNo){
    var entry = readCacheEntry(prefix, pageNo);
    return entry ? entry.verses : null;
  }

  // Every entry of this app's own cache, oldest-fetched first. Entries that are unparseable or
  // past the TTL are removed here and left out of the result — they can't be served anyway, so
  // they're pure quota waste (and would otherwise linger until that exact key happened to be
  // read again, which for a stale week prefix is never).
  function listEntriesByAge(){
    var entries = [];
    try{
      var doomed = [];
      for (var i = 0; i < localStorage.length; i++){
        var k = localStorage.key(i);
        // CACHE_PREFIX ends at the "v3:" namespace boundary, so this matches every week key
        // under it (key shape: CACHE_PREFIX + <iso-week> + ":" + <page>).
        if (!k || k.indexOf(CACHE_PREFIX) !== 0) continue;
        var fetchedAt = NaN;
        try{ fetchedAt = JSON.parse(localStorage.getItem(k)).fetchedAt; } catch(e){ /* corrupt */ }
        if (typeof fetchedAt !== "number" || Date.now() - fetchedAt > CACHE_TTL_MS) doomed.push(k);
        else entries.push({ key: k, fetchedAt: fetchedAt });
      }
      doomed.forEach(function(k){ localStorage.removeItem(k); });
    } catch(e){ /* storage unavailable — nothing to reap */ }
    entries.sort(function(a, b){ return a.fetchedAt - b.fetchedAt; });
    return entries;
  }

  // A page is ~56 KB serialized, so a 5 MB quota holds under a hundred of them — and prefetch
  // means the reader now walks through pages three times as fast as they get opened. Left alone,
  // the quota would fill, and every later write would fail silently (that's the old behavior,
  // just reached much sooner). So on a failed write: drop the expired entries, then evict
  // least-recently-fetched pages one at a time until this one fits. Only this app's own keys are
  // touched, and only after a write has already been rejected — never as a routine cleanup that
  // could throw away a page the reader is still on (that page is also in app.js's in-memory
  // cache, so even an eviction it *is* part of costs a refetch, not a broken render).
  function writeCache(prefix, pageNo, verses, partial){
    var key = prefix + pageNo;
    var payload = JSON.stringify({ fetchedAt: Date.now(), verses: verses, partial: partial === true });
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

  function fetchRawVerses(pageNo){
    //const params = new URLSearchParams(window.location.search);
    //const w = params.get('w') || getISOWeek();
    //console.log("Parameter minggu: " + w);
    var url = API_BASE + pageNo + "?words=true&word_fields=" + WORD_FIELDS +
      "&fields=" + VERSE_FIELDS + "&translations=" + TRANSLATION_RESOURCE_ID + "&language=id" +
      "&mushaf=2&per_page=all";
    return fetch(url).then(function(res){
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    }).then(function(data){
      if (!data || !Array.isArray(data.verses)) throw new Error("unexpected API response shape");
      return data.verses;
    });
  }

  // `verses/by_page/<N>`'s verse list is out of sync with its own words' page tags in two
  // mirrored ways (same root cause: the verse→page index and the per-word page_number tags
  // are separate datasets that occasionally disagree). Forward (confirmed on page 564,
  // Al-Qalam 68:16): the verse is absent from by_page/N's own list but present in
  // by_page/N+1's, its words still correctly tagged page_number:N. Backward (confirmed on
  // pages 596→597, Ash-Sharh 94:3-8 — surfaced as "surah 94 only shows 2 ayat"): the verse
  // IS listed under by_page/N, but all its words are tagged page_number:N+1 and by_page/N+1's
  // list doesn't contain it — page N filters its words out and page N+1 never receives the
  // verse object, so those ayat render nowhere, in either view mode. A one-time sweep of all
  // 604 pages with these exact fetch params found 13 forward and 43 backward cases, every
  // one recoverable from a neighbor page's list. So a page load fetches BOTH neighbors in
  // parallel and pulls in any listed-elsewhere verse whose words belong to the page being
  // loaded — cheap since it only costs extra requests on a first, uncached load, and a
  // failed neighbor must never break the page actually being loaded.
  //
  // Opening page N therefore (a) pulls in missing verses from N-1/N+1 and (b) keeps the
  // neighbor response it just received, writing it to cache under the neighbor's own key when
  // that key is missing or stale. The reader stepping to N±1 then gets it instantly, at zero
  // extra requests.
  //
  // What's written for a neighbor is NOT the bare response: it's merged one-way with page N's
  // own verse list (the "donor"), pulling in any donor verse whose words are tagged with the
  // neighbor's page — exactly the backward case, seen from the other side. That costs nothing
  // (page N's data is already in hand) and matters a lot: a bare response could be missing a
  // verse *including the page's first one*, and the gap self-heal in app.js exempts a page's
  // first verse (it may legitimately continue the previous page), so such a hole would never be
  // repaired and the verse would render nowhere. With the back-merge the neighbor's cached copy
  // is at least as complete as what its own load would have produced.
  //
  // Every part of this is best-effort: a failed neighbor fetch or a full storage quota is
  // swallowed and never delays or fails the page the user actually opened.
  function verseReadingOrder(a, b){
    var ac = a.verse_key.indexOf(":"), bc = b.verse_key.indexOf(":");
    var as = +a.verse_key.slice(0, ac), bs = +b.verse_key.slice(0, bc);
    if (as !== bs) return as - bs;
    return (+a.verse_key.slice(ac + 1)) - (+b.verse_key.slice(bc + 1));
  }

  // Yields baseVerses plus every donor verse whose words belong to pageNo, still in reading
  // order. The renderer lays lines/blocks out in list order and by_page's own lists already
  // come in reading order, so merged-in verses must be sorted into place or they'd render as a
  // stray line/block at the page bottom (sorting is skipped when nothing was merged).
  function mergeVersesForPage(pageNo, baseVerses, donorLists){
    var seenKeys = Object.create(null);
    baseVerses.forEach(function(v){ seenKeys[v.verse_key] = true; });
    var merged = baseVerses.slice();
    donorLists.forEach(function(list){
      if (!list) return;
      list.forEach(function(v){
        if (seenKeys[v.verse_key]) return;
        if (v.words.some(function(w){ return w.page_number === pageNo; })){
          merged.push(v);
          seenKeys[v.verse_key] = true;
        }
      });
    });
    if (merged.length !== baseVerses.length) merged.sort(verseReadingOrder);
    return merged;
  }

  function neighborPagesOf(pageNo){
    var pages = [];
    if (pageNo > 1) pages.push(pageNo - 1);
    if (pageNo < TOTAL_PAGES) pages.push(pageNo + 1);
    return pages;
  }

  // One network request per page, however many callers ask. The races that matter: the prefetch
  // of a neighbor vs. the real load of that same neighbor a moment later (tapping "next page"
  // fast), and the gap self-heal's refetch of the page the reader is already on.
  var inFlightFetches = Object.create(null);

  function fetchRawVersesDeduped(pageNo){
    if (inFlightFetches[pageNo]) return inFlightFetches[pageNo];
    var promise = fetchRawVerses(pageNo).then(function(verses){
      delete inFlightFetches[pageNo];
      return verses;
    }).catch(function(err){
      delete inFlightFetches[pageNo];
      throw err;
    });
    inFlightFetches[pageNo] = promise;
    return promise;
  }

  // The two-sided load of page N: its own verses, both neighbors, the merge, and every cache
  // write that falls out of having all three in hand. Used for the real load of an uncached page
  // (no `ownVerses` — N is fetched) and, behind the scenes, to complete a `partial` neighbor
  // entry (ownVerses = what's already stored, so the page itself is never requested twice).
  function loadPageFresh(pageNo, prefix, ownVerses){
    var mainPromise = ownVerses ? Promise.resolve(ownVerses)
      // A prefetch already running for this very page IS the request we need — reuse it.
      : (inFlightFetches[pageNo] || fetchRawVersesDeduped(pageNo));
    var neighborResults = neighborPagesOf(pageNo).map(function(n){
      // A cached neighbor is used AS-IS and never refetched: it was stored merged already, so it
      // is at worst equal to (and normally a superset of) the raw response that would come back
      // now — and overwriting it with raw would throw away its own recoveries. A `partial` one
      // is still worth more than raw for the same reason, and its own load will complete it.
      var cached = readCache(prefix, n);
      if (cached) return Promise.resolve({ page: n, verses: cached, fromCache: true });
      return fetchRawVersesDeduped(n).then(function(verses){
        return { page: n, verses: verses, fromCache: false };
      }).catch(function(){ return null; });
    });

    return Promise.all([mainPromise].concat(neighborResults)).then(function(results){
      var verses = results[0];
      var neighbors = results.slice(1);
      var merged = mergeVersesForPage(pageNo, verses, neighbors.map(function(r){
        return r ? r.verses : null;
      }));
      // "Complete" means every neighbor this page has was actually available — the same quality
      // a plain uncached load produces. A neighbor that failed to fetch leaves that side
      // unmerged, so the entry stays `partial` and gets another chance on a later open (which is
      // what keeps a first-verse hole — invisible to app.js's gap self-heal — repairable).
      var complete = neighbors.every(function(r){ return !!r; });
      writeCache(prefix, pageNo, merged, !complete);
      // Back-merge the page the reader is on into each freshly fetched neighbor (see header) —
      // a cached neighbor keeps its own copy untouched. These copies are marked `partial`: the
      // back-merge only sees page N, not the neighbor's other side (a full load merges both).
      neighbors.forEach(function(r){
        if (!r || r.fromCache) return;
        writeCache(prefix, r.page, mergeVersesForPage(r.page, r.verses, [merged]), true);
      });
      return merged;
    });
  }

  // Warm N-1/N+1 in the background after page N is already on screen — the path taken when N
  // itself came from cache, so loadPageFresh never ran and never fetched them. `donorVerses` is
  // N's own (cached, merged) payload, used for the same one-sided back-merge as above; the
  // entries it writes are `partial` for the same reason.
  function prefetchNeighbors(pageNo, prefix, donorVerses){
    neighborPagesOf(pageNo).forEach(function(n){
      // "Check first": only download what this device doesn't already have and hasn't expired.
      if (readCache(prefix, n)) return;
      fetchRawVersesDeduped(n).then(function(verses){
        writeCache(prefix, n, mergeVersesForPage(n, verses, [donorVerses]), true);
      }).catch(function(){ /* offline/API hiccup — it'll be fetched when visited */ });
    });
  }

  // Bring a `partial` entry up to full quality without delaying the render: the caller already
  // handed the cached verses to the reader, so this re-runs the two-sided merge on them and
  // quietly replaces the stored entry. The neighbor requests it needs are the very ones
  // prefetchNeighbors just started (and deduped), so a page reached this way still costs one
  // request per page. No once-per-session guard is needed: a successful run clears the `partial`
  // flag, and a failed one (a neighbor genuinely unavailable) costs exactly the retry that
  // prefetchNeighbors was already doing to fill the gap. Never rejects.
  function completePartialEntry(pageNo, prefix, ownVerses){
    loadPageFresh(pageNo, prefix, ownVerses).catch(function(){ /* stays partial */ });
  }

  window.QuranApi = {
    // Promise<verses[]> — from cache if fresh, otherwise fetched and cached. Both view modes
    // share this one fetch. `force` skips the cache read and refetches/overwrites — used by
    // app.js's verse-gap self-heal when a response (live or cached) is missing a verse it
    // should contain.
    loadPage: function(pageNo, force){
      const params = new URLSearchParams(window.location.search);
      const w = params.get('w') || getISOWeek();
      //console.log("Parameter minggu: " + w);
      const prefix = CACHE_PREFIX + w + ":";
      if (!force){
        var entry = readCacheEntry(prefix, pageNo);
        if (entry){
          // Opening N also downloads+stores N-1/N+1 if they're missing — kicked off after the
          // cached page is returned, so the reader never waits on the neighbors.
          prefetchNeighbors(pageNo, prefix, entry.verses);
          // An entry written by the neighbor prefetch (one-sided merge) is served as-is right
          // now and completed in the background.
          if (entry.partial) completePartialEntry(pageNo, prefix, entry.verses);
          return Promise.resolve(entry.verses);
        }
      }
      // `force` (app.js's gap self-heal) goes through the same path: it re-fetches this page and
      // both neighbors, overwriting the cache entries with what comes back.
      return loadPageFresh(pageNo, prefix);
    }
  };
})(window);
