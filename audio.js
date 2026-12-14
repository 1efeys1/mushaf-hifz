// Reciter playback engine — one shared <audio> element, one thing plays at a time.
//
// Sources (both verified serving audio/mpeg, deterministic URLs — no per-play API calls):
//  - full ayah: the QDC gapless per-SURAH file (same recording the segment timings below
//      describe, so word-sync is exact): https://download.quranicaudio.com/qdc/…
//      played by seeking to the verse's timestamp_from — this is how quran.com itself
//      plays. Falls back to per-ayah files when the timings API is unreachable:
//      https://cdn.islamic.network/quran/audio/128/ar.alafasy/{globalAyahNumber}.mp3
//      ({N} = 1..6236 counting from 1:1, computed locally from SURAH_META).
//  - single word: Quran.com's legacy word-by-word CDN set (fixed reciter, not Alafasy)
//      https://audio.qurancdn.com/wbw/{sss}_{aaa}_{www}.mp3
//    where www is the word's ordinal among the ayah's REAL words only — end/pause marker
//    positions 404 (verified), which matches how the app already filters words.
(function(window){
  "use strict";

  var AYAH_CDN = "https://cdn.islamic.network/quran/audio/128/ar.alafasy/";
  var WORD_CDN = "https://audio.qurancdn.com/wbw/";
  var TIMINGS_URL = "https://api.quran.com/api/qdc/audio/reciters/7/audio_files?chapter=";
  var LOCAL_TIMINGS_DIR = "data/timings/";
  var LOCAL_SURAH_AUDIO_DIR = "data/audio/surah/";
  var LOCAL_AYAH_AUDIO_DIR = "data/audio/ayah/";
  var LOCAL_WORD_AUDIO_DIR = "data/audio/wbw/";

  function pad3(n){
    return (n < 10 ? "00" : n < 100 ? "0" : "") + n;
  }

  // cumulative ayah count per surah, built once from SURAH_META (surah N's first ayah =
  // offset[N-1] + 1) — the global numbering the Islamic Network CDN keys its files by
  var ayahOffsets = (function(){
    var offsets = [0];
    for (var i = 0; i < SURAH_META.length; i++) offsets.push(offsets[i] + SURAH_META[i][5]);
    return offsets;
  })();

  function globalAyahNumber(surah, ayah){
    return ayahOffsets[surah - 1] + ayah;
  }

  function ayahAudioUrl(surah, ayah){
    return AYAH_CDN + globalAyahNumber(surah, ayah) + ".mp3";
  }

  function localAyahAudioUrl(surah, ayah){
    return LOCAL_AYAH_AUDIO_DIR + globalAyahNumber(surah, ayah) + ".mp3";
  }

  function wordAudioUrl(surah, ayah, wordOrdinal){
    return WORD_CDN + pad3(surah) + "_" + pad3(ayah) + "_" + pad3(wordOrdinal) + ".mp3";
  }

  function localWordAudioUrl(surah, ayah, wordOrdinal){
    return LOCAL_WORD_AUDIO_DIR + pad3(surah) + "_" + pad3(ayah) + "_" + pad3(wordOrdinal) + ".mp3";
  }

  function localSurahAudioUrl(surah){
    return LOCAL_SURAH_AUDIO_DIR + pad3(surah) + ".mp3";
  }

  var el = null; // the shared <audio>, created lazily
  var playToken = 0; // bump on every new play/stop so stale 'ended'/'error' handlers no-op
  var playCallSeq = 0; // guards the async timings lookup in playAyah against a newer tap

  function ensureEl(){
    if (el) return el;
    el = document.createElement("audio");
    el.preload = "auto";
    document.body.appendChild(el);
    return el;
  }

  // ---- verse timings (Quran.com's QDC segments API) ----
  // Alafasy murattal is reciter id 7 there (coincidentally the same number as the legacy
  // v4 recitations id). Each verse carries segments [wordPosition, startMs, endMs],
  // ABSOLUTE in the surah's gapless file whose URL rides along in the same response.
  // Failures are cached as null — never refetched per ayah.
  var timingsCache = Object.create(null); // surah -> {url, verses} | null

  // QDC's surah 82 gapless file (129.88s, Mishary Alafasy) does not match its
  // verse_timings JSON (111.63s, generated from EveryAyah's surah 82 set which is a
  // different reciter). Remapping each verse's [from, to] and proportionally scaling its
  // word segments into the actual Mishary boundaries keeps the real Mishary voice,
  // plays ayah 19 in full, and stays synced with the karaoke cursor.
  var SURAH_82_BOUNDS = [
    0, 5400, 10000, 13420, 16900, 23200, 33920, 38880, 48260, 54100,
    60680, 65800, 71160, 77760, 84420, 89840, 97680, 105860, 115240, 129880
  ];

  function remapSurahTimings(verses, bounds){
    if (verses.length !== bounds.length - 1) return verses;
    return verses.map(function(vt, i){
      var oldFrom = vt.timestamp_from, oldTo = vt.timestamp_to;
      var oldSpan = Math.max(1, oldTo - oldFrom);
      var newFrom = bounds[i], newTo = bounds[i + 1];
      var newSpan = newTo - newFrom;
      var segs = Array.isArray(vt.segments) ? vt.segments.map(function(s){
        var s1 = Math.round(newFrom + ((s[1] - oldFrom) / oldSpan) * newSpan);
        var s2 = Math.round(newFrom + ((s[2] - oldFrom) / oldSpan) * newSpan);
        return [s[0], Math.max(newFrom, s1), Math.min(newTo, s2)];
      }) : vt.segments;
      return {
        verse_key: vt.verse_key,
        timestamp_from: newFrom,
        timestamp_to: newTo,
        duration: newSpan,
        segments: segs
      };
    });
  }

  var offlineManifest = null;

  function getOfflineManifest(){
    if (window.__mushafOfflineManifestPromise){
      return window.__mushafOfflineManifestPromise.then(function(m){
        offlineManifest = m || {};
        return offlineManifest;
      });
    }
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
    return window.__mushafOfflineManifestPromise.then(function(m){
      offlineManifest = m || {};
      return offlineManifest;
    });
  }
  getOfflineManifest();

  function loadTimings(surah){
    if (timingsCache[surah] !== undefined) return Promise.resolve(timingsCache[surah]);
    function parseTimings(j){
      var f = j && j.audio_files && j.audio_files[0];
      var verses = (f && Array.isArray(f.verse_timings) && f.verse_timings.length)
        ? f.verse_timings
        : null;
      if (verses && surah === 82 && verses.length === 19 &&
          verses[18].timestamp_to < 120000){
        verses = remapSurahTimings(verses, SURAH_82_BOUNDS);
      }
      timingsCache[surah] = verses ? { url: f.audio_url, verses: verses } : null;
      return timingsCache[surah];
    }
    function fetchRemoteTimings(){
      return fetch(TIMINGS_URL + surah + "&segments=true")
        .then(function(r){ return r.ok ? r.json() : null; })
        .then(parseTimings)
        .catch(function(){ timingsCache[surah] = null; return null; });
    }
    return getOfflineManifest().then(function(m){
      if (!m.timings) return fetchRemoteTimings();
      return fetch(LOCAL_TIMINGS_DIR + pad3(surah) + ".json")
        .then(function(r){ return r.ok ? r.json() : Promise.reject(); })
        .then(parseTimings)
        .catch(fetchRemoteTimings);
    });
  }

  function playUrl(url, onEnd, onError, fallbackUrl){
    var a = ensureEl();
    playToken++;
    var token = playToken;
    var usedFallback = false;
    gaplessNow = null;
    gaplessSrc = "";
    gaplessReady = false;
    a.pause();
    a.ontimeupdate = null; // a stale gapless watchdog must not double-fire on this play
    a.src = url;
    a.playbackRate = speed;
    a.onended = function(){ if (token === playToken && onEnd) onEnd(); };
    // a load failure surfaces here (404, offline); the caller decides whether it's fatal or
    // just skipped — only a missing onError falls back to advancing like a normal end
    a.onerror = function(){
      if (token !== playToken) return;
      if (!usedFallback && fallbackUrl){
        usedFallback = true;
        a.src = fallbackUrl;
        a.playbackRate = speed;
        var pf = a.play();
        if (pf && pf.catch) pf.catch(function(){});
        return;
      }
      if (onError) onError();
      else if (onEnd) onEnd();
    };
    // play() returns a promise that rejects when a subsequent pause()/src-swap interrupts a
    // still-loading play (the normal case when a new tap cuts the previous one short) —
    // swallow it so it never surfaces as an unhandled rejection
    var p = a.play();
    if (p && p.catch) p.catch(function(){});
    return token;
  }

  // ---- gapless per-surah playback (the sync-exact path) ----
  // The element loads the surah's gapless file once, then each ayah is a seek to the
  // verse's timestamp_from; a timeupdate watchdog ends it at timestamp_to ('ended' only
  // fires at the file's very end, so verse boundaries are ours to enforce). Karaoke reads
  // currentTime directly against the SAME absolute segment times — zero drift possible.
  var gaplessNow = null; // {surah} while the element plays a gapless file
  var gaplessSrc = ""; // the url currently loaded into the element, "" when per-file
  var gaplessReady = false; // true once loadedmetadata passed duration validation for gaplessSrc

  function playGaplessAyah(surah, ayah, timings, onEnd, onError, seamlessNext, chainEntry){
    var a = ensureEl();
    var vt = timings.verses[ayah - 1];
    playToken++;
    var token = playToken;
    gaplessNow = { surah: surah };
    // verse boundaries sit at from−40/to−40, contiguous in the gapless stream. A wider
    // pre-roll used to replay the boundary region — including the first syllable of ayat
    // whose word marks start slightly before their verse_from — audibly doubling every
    // ayah's opening ("al-alladzi…"). −40 still covers the observed early marks.
    var from = Math.max(0, vt.timestamp_from - 40);
    var to = vt.timestamp_to;
    var finished = false;

    // seamless chaining: for a mid-range verse whose successor continues the same stream,
    // the watchdog crossing to−40 does NOT pause/seek/play — the element just rolls
    // through the boundary and the next call re-arms the watchdog (see the seamless entry
    // below). pausing and re-playing the SAME position made mobile Chrome flush and
    // replay its decoded-audio buffer, doubling every ayah's opening even though the
    // event trace looked perfect.
    function finish(){
      if (finished || token !== playToken) return;
      finished = true;
      if (!seamlessNext) a.pause();
      if (onEnd) onEnd();
    }

    // (re)arm the boundary watchdog — 'timeupdate' alone fires only every ~250ms, letting
    // a verse end overshoot into the next verse's opening; the 60ms poll lands it tight
    function arm(){
      var pollIv = setInterval(function(){
        if (token !== playToken || finished){ clearInterval(pollIv); return; }
        if (a.seeking) return;
        if (a.currentTime * 1000 >= to - 40){ clearInterval(pollIv); finish(); }
      }, 60);
      // if the last ayah's timestamp_to sits past the file's actual duration, the time
      // threshold never triggers — 'ended' ensures playback still finishes cleanly
      a.onended = function(){
        if (token !== playToken) return;
        clearInterval(pollIv);
        finish();
      };
      a.ontimeupdate = function(){
        if (token !== playToken || a.seeking) return;
        if (a.currentTime * 1000 >= to - 40){ clearInterval(pollIv); finish(); }
      };
      a.onerror = function(){
        if (token !== playToken) return;
        clearInterval(pollIv);
        gaplessSrc = "";
        gaplessReady = false;
        gaplessNow = null;
        if (onError) onError();
        else if (onEnd) onEnd();
      };
    }

    // the previous verse's watchdog just crossed into this one and left the element
    // rolling right here — re-arm only, no seek, no play, no pause
    if (chainEntry){
      arm();
      return;
    }

    function begin(){
      if (token !== playToken) return;
      // pause & clear old boundary handlers BEFORE seeking so the previous ayah never bleeds
      // while seeking and a stale pre-seek currentTime (e.g. jumping backward from a later
      // ayah) can never falsely trip the new ayah's watchdog before the seek lands.
      a.pause();
      a.ontimeupdate = null;
      a.onended = null;
      a.playbackRate = speed;
      var targetSec = from / 1000;
      var went = false;
      var guard = null;
      function onSeeked(){
        a.removeEventListener("seeked", onSeeked);
        go();
      }
      function go(){
        if (went || token !== playToken) return;
        went = true;
        clearTimeout(guard);
        a.removeEventListener("seeked", onSeeked);
        if (rangeQueue && rangeQueue.paused) return; // pauseRange raced the seek
        arm();
        var p = a.play();
        if (p && p.catch) p.catch(function(){});
      }
      // play only once the seek has actually landed — calling play() on a pending seek
      // lets mobile Chrome render from the OLD position first, replaying the boundary
      // audio before the jump (a safety timeout covers same-position seeks that fire no
      // 'seeked' event; skip the wait when already sitting at targetSec and not ended)
      if (!a.ended && Math.abs(a.currentTime - targetSec) < 0.01){
        go();
      } else {
        guard = setTimeout(go, 350);
        a.addEventListener("seeked", onSeeked);
        a.currentTime = targetSec;
      }
    }

    function onMetadataReady(){
      if (token !== playToken) return;
      // verify the gapless MP3 matches the QDC timings recording (e.g. QDC's surah 82
      // file is a different 129.9s recording while its timings expect 111.6s, causing
      // severe cursor desync and cutting off the last ayah). Fall back to the per-ayah
      // CDN files, which match the QDC segment durations, while keeping timings cached
      // for relative karaoke sync.
      var lastVt = timings.verses[timings.verses.length - 1];
      var expectedSec = lastVt ? lastVt.timestamp_to / 1000 : 0;
      if (isFinite(a.duration) && a.duration > 0 && expectedSec > 0 &&
          Math.abs(a.duration - expectedSec) > 3){
        timings.gaplessBad = true;
        gaplessSrc = "";
        gaplessReady = false;
        gaplessNow = null;
        playUrl(
          offlineManifest && offlineManifest.audioAyah ? localAyahAudioUrl(surah, ayah) : ayahAudioUrl(surah, ayah),
          onEnd, onError, ayahAudioUrl(surah, ayah)
        );
        return;
      }
      gaplessReady = true;
      begin();
    }

    var useLocalSurah = !timings.localMissing && !!(offlineManifest && offlineManifest.audioSurah);
    var targetUrl = useLocalSurah ? localSurahAudioUrl(surah) : timings.url;

    function waitForMeta(){
      a.onended = null;
      a.ontimeupdate = null;
      a.onerror = function(){
        if (token !== playToken) return;
        if (useLocalSurah && !timings.localMissing){
          timings.localMissing = true;
          useLocalSurah = false;
          gaplessSrc = timings.url;
          gaplessReady = false;
          waitForMeta();
          a.src = timings.url;
          return;
        }
        gaplessSrc = "";
        gaplessReady = false;
        gaplessNow = null;
        if (onError) onError();
        else if (onEnd) onEnd();
      };
      a.addEventListener("loadedmetadata", function onMeta(){
        a.removeEventListener("loadedmetadata", onMeta);
        onMetadataReady();
      });
    }

    if (gaplessSrc !== targetUrl){
      gaplessSrc = targetUrl;
      gaplessReady = false;
      waitForMeta();
      a.src = targetUrl;
    } else if (!gaplessReady){
      if (a.readyState >= 1) onMetadataReady();
      else waitForMeta();
    } else if (a.readyState < 1){
      waitForMeta();
    } else {
      begin();
    }
  }

  var speed = 1;
  var rangeQueue = null; // active range playback: {surah, from, to, repeat, ayah, rep, token, paused, errStreak, pending, gapless}

  window.Reciter = {
    // verse timings for a surah (shared with the karaoke feature — one fetch, one cache).
    // Resolves {url, verses} or null; verses[ayah-1] = {timestamp_from, timestamp_to, segments}
    timings: function(surah){ return loadTimings(surah); },

    // truthy {surah} while the shared element is playing that surah's gapless file —
    // karaoke uses ABSOLUTE segment times in that mode, verse_from-relative otherwise
    playingGapless: function(){ return gaplessNow; },

    // full-ayah playback: gapless when timings are reachable, per-ayah file otherwise
    playAyah: function(surah, ayah, onEnd, onError){
      ensureEl(); // keep element initialized synchronously inside user gesture
      rangeQueue = null; // a tap-play always interrupts an active range
      var call = ++playCallSeq;
      function launch(t){
        if (call !== playCallSeq) return; // superseded by a newer play request
        if (t && !t.gaplessBad && t.verses[ayah - 1]) playGaplessAyah(surah, ayah, t, onEnd, onError);
        else playUrl(
          offlineManifest && offlineManifest.audioAyah ? localAyahAudioUrl(surah, ayah) : ayahAudioUrl(surah, ayah),
          onEnd, onError, ayahAudioUrl(surah, ayah)
        );
      }
      if (timingsCache[surah] !== undefined) launch(timingsCache[surah]);
      else loadTimings(surah).then(launch);
    },
    // single-word playback (word-by-word CDN set)
    playWord: function(surah, ayah, wordOrdinal, onEnd, onError){
      rangeQueue = null;
      playCallSeq++; // cancel any in-flight async playAyah timings lookup
      var wUrl = wordAudioUrl(surah, ayah, wordOrdinal);
      return playUrl(
        offlineManifest && offlineManifest.audioWbw ? localWordAudioUrl(surah, ayah, wordOrdinal) : wUrl,
        onEnd, onError, wUrl
      );
    },
    stop: function(){
      rangeQueue = null;
      playCallSeq++;
      playToken++;
      if (el){
        el.pause();
        el.ontimeupdate = null;
        el.onended = null;
        el.onerror = null;
        el.removeAttribute("src");
        el.load();
      }
      gaplessNow = null;
      gaplessSrc = "";
      gaplessReady = false;
    },
    setSpeed: function(rate){
      speed = rate;
      if (el) el.playbackRate = rate;
    },
    getSpeed: function(){ return speed; },

    // ---- range playback: ayahs from..to of one surah, repeated `repeat` times ----
    // mode "ayah": each ayah repeats `repeat` times before moving on (1,1,2,2,…).
    // mode "range": the whole from..to pass repeats (1…N,1…N,…) — `repeat` passes.
    // onProgress(ayah, rep) fires when an ayah starts; rep = per-ayah repetition or
    // the range pass number, per mode. onDone() when the whole range finishes (or is
    // stopped). A failed ayah is skipped, but three failures in a row (offline / CDN
    // down) abort the range via onError instead of burning through it.
    startRange: function(surah, from, to, repeat, mode, onProgress, onDone, onError){
      playCallSeq++;
      playToken++;
      mode = mode === "range" ? "range" : "ayah";
      rangeQueue = { surah: surah, from: from, to: to, repeat: repeat, mode: mode, pass: 1, ayah: from, rep: 1, paused: false, errStreak: 0, pending: true, gapless: null, rolled: false };
      var queue = rangeQueue;

      function step(){
        if (rangeQueue !== queue) return;
        onProgress(queue.ayah, queue.mode === "range" ? queue.pass : queue.rep);
        var vt = queue.gapless && !queue.gapless.gaplessBad && queue.gapless.verses[queue.ayah - 1];
        function advance(){
          if (rangeQueue !== queue) return;
          if (queue.mode === "range"){
            if (queue.ayah < queue.to){ queue.ayah++; }
            else if (queue.pass < queue.repeat){ queue.pass++; queue.ayah = queue.from; }
            else { rangeQueue = null; onDone(); return; }
            queue.rep = 1;
          }
          else if (queue.rep < queue.repeat){ queue.rep++; }
          else if (queue.ayah < queue.to){ queue.ayah++; queue.rep = 1; }
          else { rangeQueue = null; onDone(); return; }
          step();
        }
        function onFail(){
          queue.errStreak++;
          if (queue.errStreak >= 3){ rangeQueue = null; if (onError) onError(); return; }
          advance();
        }
        if (vt){
          // mid-range with no repeat left: the next verse continues the same gapless
          // stream — chain it seamlessly (no pause/seek/play at the boundary, see
          // playGaplessAyah). queue.rolled records that the element is still rolling
          // from the previous verse's seamless finish, so the next call re-arms only.
          // Per-ayah: chain on the ayah's last repetition when a next ayah follows.
          // Range: chain while the pass still has a next ayah; the wrap back to
          // `from` and the final pass are not stream-contiguous — real seek there.
          var chainNext = queue.mode === "range"
            ? queue.ayah < queue.to
            : (queue.rep >= queue.repeat && queue.ayah < queue.to);
          var entry = queue.rolled ? "chain" : undefined;
          playGaplessAyah(queue.surah, queue.ayah, queue.gapless,
            function(){ queue.errStreak = 0; advance(); }, onFail,
            chainNext, entry);
          queue.rolled = chainNext;
        } else {
          // fallback per-file path: warm the next ayah while this one plays
          queue.rolled = false;
          var nextIsRepeat = queue.mode !== "range" && queue.rep < queue.repeat;
          var wrap = queue.mode === "range" && queue.ayah >= queue.to && queue.pass < queue.repeat;
          if (nextIsRepeat || queue.ayah < queue.to || wrap) {
            preload(ayahAudioUrl(surah, nextIsRepeat ? queue.ayah : (queue.ayah < queue.to ? queue.ayah + 1 : queue.from)));
          }
          playUrl(
            offlineManifest && offlineManifest.audioAyah ? localAyahAudioUrl(surah, queue.ayah) : ayahAudioUrl(surah, queue.ayah),
            function(){ queue.errStreak = 0; advance(); }, onFail, ayahAudioUrl(surah, queue.ayah)
          );
        }
      }

      // the queue exists immediately (silent-reveal guards + UI depend on rangeActive),
      // but playback waits for the timings lookup so the very first ayah can be gapless
      queue.restep = step; // replayRangeAyah re-runs the current ayah through this
      loadTimings(surah).then(function(t){
        if (rangeQueue !== queue) return;
        queue.pending = false;
        queue.gapless = t;
        step();
      });
      return queue;
    },
    rangeActive: function(){ return !!rangeQueue; },
    rangePaused: function(){ return !!(rangeQueue && rangeQueue.paused); },
    pauseRange: function(){
      if (rangeQueue && el){ rangeQueue.paused = true; el.pause(); }
    },
    resumeRange: function(){
      if (rangeQueue && rangeQueue.paused){ rangeQueue.paused = false; el.play().catch(function(){}); }
    },
    // restart the range's CURRENT ayah from its top — the "ulangi ayat ini" tap. Works
    // mid-play or while paused; resets the seamless-chain state so the engine re-seeks
    // (a chain entry would just re-arm the watchdog where the element happens to sit).
    replayRangeAyah: function(){
      var q = rangeQueue;
      if (!q || q.pending || !q.restep) return;
      q.rolled = false;
      q.paused = false;
      q.restep();
    },
    stopRange: function(){
      if (!rangeQueue) return;
      rangeQueue = null;
      playCallSeq++;
      playToken++;
      if (el){
        el.pause();
        el.ontimeupdate = null;
        el.onended = null;
        el.onerror = null;
        el.removeAttribute("src");
        el.load();
      }
      gaplessNow = null;
      gaplessSrc = "";
      gaplessReady = false;
    },

    // test/inspection hooks (used by the browser-tool verification, muted so autoplay
    // policies don't block headless play)
    _el: function(){ return ensureEl(); },
    _urls: { ayah: ayahAudioUrl, word: wordAudioUrl, global: globalAyahNumber }
  };

  // prefetch helper — warm the browser's HTTP cache for the next ayah on the fallback
  // per-file path (gapless needs no prefetch: one file serves the whole surah)
  function preload(url){
    var pre = new Audio();
    pre.preload = "auto";
    pre.src = url;
  }
})(window);
