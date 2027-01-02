(function () {
  "use strict";

  var TOTAL_PAGES = 604;
  var TOTAL_SURAHS = 114;
  var SURAH_BATCH_PAGES = 3;
  var AR_DIGITS = ["٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩"];
  var BASMALAH = "بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ";

  function toArabicDigits(n) {
    return String(n).split("").map(function (d) {
      return /\d/.test(d) ? AR_DIGITS[+d] : d;
    }).join("");
  }

  // true wherever the sidebar renders as a fixed overlay instead of in-flow layout — matches
  // the CSS breakpoints in style.css (portrait mobile, or extreme landscape like a phone
  // rotated sideways, which is often *wider* than the portrait breakpoint so needs its own
  // check here too).
  function isOverlaySidebarMode() {
    return window.innerWidth <= 760 || (window.innerWidth > window.innerHeight && window.innerHeight <= 500);
  }

  // ---------------- state ----------------
  var currentPage = 0;
  var currentSurah = 1;
  var pageCursor = Object.create(null);      // pageNumber -> how many words (in reading order) are revealed
  var surahCursor = Object.create(null);     // surahNumber -> how many words (in reading order) are revealed in Per Surah mode
  var pageWordCountCache = Object.create(null);
  var pageWordAyahCache = Object.create(null); // pageNumber -> [[surah,ayah], ...] parallel to word reading order
  var surahViewState = Object.create(null);    // surahNumber -> { surahNo, startPage, endPage, loadedUpToPage, blocks, wordAyahList, wordOrdinals, loadingPromise, done }
  var surahLazyObserver = null;

  // Persist reading position (active page/surah, LRU map of recent reveal cursors, and
  // Bacaan focusRange) across reloads and app restarts.
  var READING_STATE_KEY = "mushafHifzReadingState";
  var MAX_SAVED_CURSORS = 25;
  var cursorHistory = [];
  var surahCursorHistory = [];

  function recordCursorPage(pageNo) {
    if (!(pageNo >= 1 && pageNo <= TOTAL_PAGES)) return;
    var idx = cursorHistory.indexOf(pageNo);
    if (idx !== -1) cursorHistory.splice(idx, 1);
    if ((pageCursor[pageNo] || 0) > 0) {
      cursorHistory.push(pageNo);
      while (cursorHistory.length > MAX_SAVED_CURSORS) cursorHistory.shift();
    }
  }

  function recordCursorSurah(surahNo) {
    if (!(surahNo >= 1 && surahNo <= TOTAL_SURAHS)) return;
    var idx = surahCursorHistory.indexOf(surahNo);
    if (idx !== -1) surahCursorHistory.splice(idx, 1);
    if ((surahCursor[surahNo] || 0) > 0) {
      surahCursorHistory.push(surahNo);
      while (surahCursorHistory.length > MAX_SAVED_CURSORS) surahCursorHistory.shift();
    }
  }

  function saveReadingState() {
    var hasValidPage = currentPage >= 1 && currentPage <= TOTAL_PAGES;
    var hasValidSurah = currentSurah >= 1 && currentSurah <= TOTAL_SURAHS;
    if (!hasValidPage && !hasValidSurah) return;
    if (hasValidPage) recordCursorPage(currentPage);
    if (hasValidSurah) recordCursorSurah(currentSurah);
    var cursors = Object.create(null);
    for (var i = 0; i < cursorHistory.length; i++) {
      var p = cursorHistory[i];
      var c = pageCursor[p] || 0;
      if (c > 0) cursors[p] = c;
    }
    var surahCursors = Object.create(null);
    for (var j = 0; j < surahCursorHistory.length; j++) {
      var s = surahCursorHistory[j];
      var sc = surahCursor[s] || 0;
      if (sc > 0) surahCursors[s] = sc;
    }
    var focus = null;
    if (typeof focusRange !== "undefined" && focusRange) {
      if (typeof viewMode !== "undefined" && viewMode === "surah") {
        if (focusRange.mode === "surah" && focusRange.surah === currentSurah) {
          focus = { mode: "surah", surah: focusRange.surah, page: currentPage, start: focusRange.start, end: focusRange.end };
        }
      } else if (focusRange.mode !== "surah" && focusRange.page === currentPage) {
        focus = { mode: "page", page: focusRange.page, start: focusRange.start, end: focusRange.end };
      }
    }
    try {
      localStorage.setItem(READING_STATE_KEY, JSON.stringify({
        page: hasValidPage ? currentPage : 1,
        surah: hasValidSurah ? currentSurah : 1,
        cursors: cursors,
        surahCursors: surahCursors,
        focus: focus
      }));
    } catch (e) { /* storage unavailable or full — state just won't persist */ }
  }

  function loadReadingState() {
    var startPage = 1;
    var startSurah = 1;
    try {
      var raw = localStorage.getItem(READING_STATE_KEY);
      if (!raw) { currentSurah = startSurah; return startPage; }
      var saved = JSON.parse(raw);
      if (!saved || typeof saved !== "object") { currentSurah = startSurah; return startPage; }
      if (Number.isInteger(saved.page) && saved.page >= 1 && saved.page <= TOTAL_PAGES) {
        startPage = saved.page;
      }
      if (Number.isInteger(saved.surah) && saved.surah >= 1 && saved.surah <= TOTAL_SURAHS) {
        startSurah = saved.surah;
      }
      if (saved.cursors && typeof saved.cursors === "object") {
        Object.keys(saved.cursors).forEach(function (k) {
          var p = parseInt(k, 10);
          var c = saved.cursors[k];
          if (Number.isInteger(p) && p >= 1 && p <= TOTAL_PAGES && Number.isInteger(c) && c > 0) {
            pageCursor[p] = c;
            recordCursorPage(p);
          }
        });
      }
      if (saved.surahCursors && typeof saved.surahCursors === "object") {
        Object.keys(saved.surahCursors).forEach(function (k) {
          var s = parseInt(k, 10);
          var sc = saved.surahCursors[k];
          if (Number.isInteger(s) && s >= 1 && s <= TOTAL_SURAHS && Number.isInteger(sc) && sc > 0) {
            surahCursor[s] = sc;
            recordCursorSurah(s);
          }
        });
      }
      if (saved.focus && Number.isInteger(saved.focus.start) && Number.isInteger(saved.focus.end) &&
        saved.focus.start >= 0 && saved.focus.end >= 0) {
        if (saved.focus.mode === "surah" && saved.focus.surah === startSurah) {
          focusRange = { mode: "surah", surah: saved.focus.surah, page: startPage, start: saved.focus.start, end: saved.focus.end };
        } else if (saved.focus.mode !== "surah" && saved.focus.page === startPage) {
          focusRange = { mode: "page", page: saved.focus.page, start: saved.focus.start, end: saved.focus.end };
        }
      }
    } catch (e) { /* corrupt/unavailable storage — start from page 1 */ }
    currentSurah = startSurah;
    return startPage;
  }

  var reader = document.getElementById("reader");
  var shell = document.getElementById("shell");

  // ---------------- hint words: always keep an ayah's first N words visible as a memorization
  // cue, independent of the reveal cursor. A user preference, so it persists across sessions
  // the same way bookmarks do — not something re-picked every time the app opens. ----------------
  var HINT_WORDS_KEY = "mushafHifzHintWords";
  var HINT_WORDS_MAX = 5;

  function loadHintWordCount() {
    try {
      var n = parseInt(localStorage.getItem(HINT_WORDS_KEY), 10);
      return Number.isInteger(n) && n >= 0 && n <= HINT_WORDS_MAX ? n : 0;
    } catch (e) {
      return 0;
    }
  }

  var hintWordCount = loadHintWordCount();

  function setHintWordCount(n) {
    hintWordCount = Math.max(0, Math.min(HINT_WORDS_MAX, n));
    try { localStorage.setItem(HINT_WORDS_KEY, String(hintWordCount)); } catch (e) { /* storage unavailable — just won't persist */ }
    rerenderCurrentView(true); // mode-aware — hint words apply in mushaf, ayah, and surah views
  }

  // ---------------- view mode: "mushaf" (printed page, reveal-to-memorize) vs "ayah" (per-ayah
  // study view with word/ayah translations, no reveal cursor or pinch-zoom) — a device
  // preference like hint words, not re-picked every session. ----------------
  var VIEW_MODE_KEY = "mushafHifzViewMode";
  var AYAH_FONT_SCALE_KEY = "mushafHifzAyahFontScale";
  var TRANSLATION_FONT_SCALE_KEY = "mushafHifzTranslationFontScale";
  var ARABIC_FONT_KEY = "mushafHifzArabicFont";
  var ARABIC_FONT_MERGED_KEY = "mushafHifzArabicFontMerged";
  var LEGACY_QCF_KEY = "mushafHifzQcfFont";
  var IMMERSIVE_KEY = "mushafHifzImmersive";
  var AYAH_FONT_SCALE_MIN = 0.5, AYAH_FONT_SCALE_MAX = 2.5, AYAH_FONT_SCALE_STEP = 0.01;

  // Arabic Qur'an font choices. The four Unicode families are embedded in fonts.css
  // (offline-safe); the "qcf" choice resolves to the per-page glyph font at render time (see
  // qcf-font.js). Each maps to the CSS font-family used for everything the glyph codes DON'T
  // cover — the reader text renders via the --ayah-font custom property, so switching is
  // instant and re-fits.
  var QCF_FONT_VALUE = "qcf";
  var ARABIC_FONTS = {
    qcf: "Uthman Hafs",
    uthman: "Uthman Hafs",
    amiri: "Amiri Quran",
    scheherazade: "Scheherazade New",
    lateef: "Lateef"
  };
  var DEFAULT_ARABIC_FONT = "qcf";

  // ---------------- page-specific QCF glyph fonts (Mushaf view only) ----------------
  // The "qcf" font choice paints the API's code_v2 glyph codes with the font built for that
  // exact page (see qcf-font.js) — that's what gives the printed-mushaf look, since a page's
  // glyphs are positioned for its own line layout. In that choice the Unicode family is only
  // the fallback for what the glyph codes don't carry: the Mushaf view's surah banners,
  // Basmalah and ayah numbers, plus the whole Per Ayat view. Tajweed coloring needs the
  // Unicode text the API's inline rule tags describe, which the glyph codes don't carry, so the
  // Tajwid setting is disabled while this font is chosen (see tajweedOn / .row-tajweed).

  // The font choice USED to be split: a Unicode dropdown plus a separate "Font mushaf (per
  // halaman)" checkbox. Collapsing it into one dropdown means an old install that stored a
  // Unicode family with the QCF flag still on (the old default) must keep its printed-mushaf
  // look — migrate that combination to the "QCF V2" glyph choice once. The marker key makes the
  // migration one-shot, so
  // a font picked in the new UI is never rewritten.
  function legacyFontMergeDone() {
    try { return localStorage.getItem(ARABIC_FONT_MERGED_KEY) === "1"; } catch (e) { return true; }
  }

  function markLegacyFontMergeDone() {
    try { localStorage.setItem(ARABIC_FONT_MERGED_KEY, "1"); } catch (e) { /* just won't persist */ }
  }

  function loadViewMode() {
    try {
      var v = localStorage.getItem(VIEW_MODE_KEY);
      if (v === "ayah" || v === "surah") return v;
      return "mushaf";
    } catch (e) {
      return "mushaf";
    }
  }

  function isSurahMode() {
    return viewMode === "surah";
  }

  function isAyahStyleView() {
    return viewMode === "ayah" || viewMode === "surah";
  }

  function loadAyahFontScale() {
    try {
      var n = parseFloat(localStorage.getItem(AYAH_FONT_SCALE_KEY));
      return n >= AYAH_FONT_SCALE_MIN && n <= AYAH_FONT_SCALE_MAX ? n : 1;
    } catch (e) {
      return 1;
    }
  }

  function loadTranslationFontScale() {
    try {
      var n = parseFloat(localStorage.getItem(TRANSLATION_FONT_SCALE_KEY));
      return n >= AYAH_FONT_SCALE_MIN && n <= AYAH_FONT_SCALE_MAX ? n : 1;
    } catch (e) {
      return 1;
    }
  }

  function loadArabicFont() {
    var stored;
    try {
      stored = localStorage.getItem(ARABIC_FONT_KEY);
      // one-shot migration of the old "Unicode family + separate Font-mushaf checkbox" scheme
      if (!legacyFontMergeDone()) {
        // the QCF checkbox defaulted ON, so a missing value means it was on
        var legacyQcfOn = localStorage.getItem(LEGACY_QCF_KEY) !== "off";
        if (legacyQcfOn) {
          markLegacyFontMergeDone();
          try { localStorage.setItem(ARABIC_FONT_KEY, QCF_FONT_VALUE); } catch (e2) { /* just won't persist */ }
          return QCF_FONT_VALUE;
        }
        markLegacyFontMergeDone();
      }
    } catch (e) {
      return DEFAULT_ARABIC_FONT;
    }
    return stored && ARABIC_FONTS[stored] ? stored : DEFAULT_ARABIC_FONT;
  }

  var viewMode = loadViewMode();
  var ayahFontScale = loadAyahFontScale();
  var translationFontScale = loadTranslationFontScale();
  var arabicFont = loadArabicFont();

  // syncs the toolbar/body to the current viewMode/ayahFontScale without changing either —
  // called after wiring the settings panel, and from the setters below.
  function applyViewModeUI() {
    document.body.classList.toggle("ayah-mode", isAyahStyleView());
    document.body.classList.toggle("surah-mode", isSurahMode());
    // the printed mushaf has no full-ayah translation, so the translation-only settings
    // (Terjemahan toggle, Terjemahan size) are inert there — this class greys them out and
    // blocks interaction (see .row-translation in style.css)
    document.body.classList.toggle("mushaf-mode", viewMode === "mushaf");
    var m = document.getElementById("viewByMushaf"),
      a = document.getElementById("viewByAyat"),
      s = document.getElementById("viewBySurah");
    if (m) m.classList.toggle("active", viewMode === "mushaf");
    if (a) a.classList.toggle("active", viewMode === "ayah");
    if (s) s.classList.toggle("active", viewMode === "surah");
    var prefixEl = document.getElementById("pageJumpPrefix");
    var totalEl = document.getElementById("pageJumpTotal");
    var inputEl = document.getElementById("pageInput");
    var prevBtn = document.getElementById("prevPage");
    var nextBtn = document.getElementById("nextPage");
    if (isSurahMode()) {
      if (prefixEl) prefixEl.textContent = "Surah";
      if (totalEl) totalEl.textContent = "/ " + TOTAL_SURAHS;
      if (inputEl) {
        inputEl.max = String(TOTAL_SURAHS);
        inputEl.value = String(currentSurah || 1);
      }
      if (prevBtn) prevBtn.title = "Surah Sebelumnya";
      if (nextBtn) nextBtn.title = "Surah Berikutnya";
    } else {
      if (prefixEl) prefixEl.textContent = "Halaman";
      if (totalEl) totalEl.textContent = "/ " + TOTAL_PAGES;
      if (inputEl) {
        inputEl.max = String(TOTAL_PAGES);
        inputEl.value = String(currentPage || 1);
      }
      if (prevBtn) prevBtn.title = "Hal. Sebelumnya";
      if (nextBtn) nextBtn.title = "Hal. Berikutnya";
    }
    if (typeof syncPinchWheelListener === "function") syncPinchWheelListener();
  }

  var NAV_PANEL_MODE_KEY = "mushafHifzNavPanelMode";
  function loadNavPanelMode() {
    try {
      return localStorage.getItem(NAV_PANEL_MODE_KEY) === "multicek" ? "multicek" : "multitab";
    } catch (e) {
      return "multitab";
    }
  }
  var navPanelMode = loadNavPanelMode();

  function applyNavPanelModeUI() {
    var mt = document.getElementById("navPanelMultiTab");
    var mc = document.getElementById("navPanelMultiCek");
    if (mt && mc) {
      mt.classList.toggle("active", navPanelMode === "multitab");
      mc.classList.toggle("active", navPanelMode === "multicek");
    }
    if (typeof applySidebarModeUI === "function") applySidebarModeUI();
  }

  function setNavPanelMode(mode) {
    navPanelMode = mode === "multicek" ? "multicek" : "multitab";
    try { localStorage.setItem(NAV_PANEL_MODE_KEY, navPanelMode); } catch (e) {}
    applyNavPanelModeUI();
  }

  // ---------------- immersive ("Layar penuh") mode ----------------
  // Hides the top bar / audio bar / bottom reveal rail so only the mushaf is on screen. The
  // rail slides back in when the reader scrolls to the very BOTTOM of the page (see
  // wireImmersiveRail) — that's the deliberate exit: scrolling up to the end of the page is a
  // natural "I'm done reading" gesture, whereas tapping anywhere to reveal would fight the
  // word/reveal taps the app is built around. The ✕ beside the previous-page button is the
  // persistent escape hatch (turning the setting off from the panel is also possible whenever
  // the rail is showing).
  //
  // NOTE: this is a CSS-level "no app chrome" mode, NOT the Fullscreen API. We deliberately do
  // NOT call requestFullscreen(): it isn't supported in iPhone Safari, and inside the Capacitor
  // WebView there is no browser chrome to hide in the first place — so the API would add a
  // permission-ish surprise on desktop while doing nothing useful on the primary targets.
  function loadImmersive() {
    try { return localStorage.getItem(IMMERSIVE_KEY) === "on"; } catch (e) { return false; }
  }

  var immersive = loadImmersive();

  function applyImmersiveUI() {
    document.body.classList.toggle("immersive", immersive);
    var cb = document.getElementById("immersiveToggle");
    if (cb) cb.checked = immersive;
    if (!immersive) document.body.classList.remove("show-rail");
    // the bars appear/disappear, which changes the reader's bottom padding and the page's
    // available height — re-measure the fixed-bar vars and re-fit the mushaf lines.
    syncFixedBarOffsets();
    fitLinesToWidth();
    updateImmersiveRail();
  }

  function setImmersive(on) {
    immersive = !!on;
    try { localStorage.setItem(IMMERSIVE_KEY, immersive ? "on" : "off"); } catch (e) { /* just won't persist */ }
    applyImmersiveUI();
  }

  // Shows/hides the reveal rail depending on how close the reader is to the END OF THE PAGE
  // CONTENT. Deliberately measured against the mushaf element's own position relative to the
  // reader viewport, NOT against scrollHeight: showing the rail adds bottom padding (so the
  // last line isn't covered), which would grow scrollHeight and make a scrollHeight-based test
  // immediately flip back — an oscillation between shown/hidden. A content-relative test is
  // invariant to that padding (padding sits below the content, so the content doesn't move).
  // A page that doesn't overflow at all (short pages, e.g. 1-2) counts as "at the end", which
  // is also the only way its rail — and the ✕ exit — can ever be reached.
  var IMMERSIVE_END_SLACK = 24; // px — "within this much of the end, or already past it"

  var immersiveRailRaf = 0;

  function updateImmersiveRail() {
    if (!immersive) return;
    if (!readerScroll || !mushafPageEl) return;
    var readerBox = readerScroll.getBoundingClientRect();
    var pageBox = mushafPageEl.getBoundingClientRect();
    var atEnd = pageBox.bottom <= readerBox.bottom + IMMERSIVE_END_SLACK;
    document.body.classList.toggle("show-rail", atEnd);
  }

  function scheduleImmersiveRailUpdate() {
    if (!immersive || immersiveRailRaf) return;
    immersiveRailRaf = requestAnimationFrame(function () {
      immersiveRailRaf = 0;
      updateImmersiveRail();
    });
  }

  function applyAyahFontScale() {
    document.documentElement.style.setProperty("--ayah-font-scale", ayahFontScale.toFixed(2));
    var slider = document.getElementById("arabicSizeSlider");
    if (slider) slider.value = String(ayahFontScale);
    var label = document.getElementById("fontSizeLabel");
    if (label) label.textContent = Math.round(ayahFontScale * 100) + "%";
  }

  function applyTranslationFontScale() {
    document.documentElement.style.setProperty("--translation-font-scale", translationFontScale.toFixed(2));
    var slider = document.getElementById("translationSizeSlider");
    if (slider) slider.value = String(translationFontScale);
    var label = document.getElementById("translationSizeLabel");
    if (label) label.textContent = Math.round(translationFontScale * 100) + "%";
  }

  function applyArabicFont() {
    document.documentElement.style.setProperty("--ayah-font", "'" + ARABIC_FONTS[arabicFont] + "'");
    var sel = document.getElementById("arabicFontSelect");
    if (sel) sel.value = arabicFont;
    // the QCF V2 glyph font has no tajweed rule markup to color, so choosing it disables the
    // Tajwid setting outright — this class greys out its row and gates the body.tajweed-on
    // class (see tajweedOn and .row-tajweed in style.css)
    document.body.classList.toggle("qcf-font", arabicFont === QCF_FONT_VALUE);
  }

  function setArabicFont(value) {
    if (!ARABIC_FONTS[value]) return;
    arabicFont = value;
    try { localStorage.setItem(ARABIC_FONT_KEY, arabicFont); } catch (e) { /* storage unavailable — just won't persist */ }
    applyArabicFont();
    applyContentPrefsUI(); // font choice changes whether Tajwid is in effect — resync its row
    var rerender = function () { rerenderCurrentView(true); };
    if (value === QCF_FONT_VALUE) {
      // the glyph font lives per page and is loaded by the renderer itself, so nothing to
      // pre-load here — renderWhenFontReady shows its loading state until it arrives
      rerender();
      return;
    }
    // Unicode families: glyph widths differ per family, so the mushaf line fitting must be
    // re-measured; wait for the font face to be ready before measuring, then re-render so the
    // page scale and reveal cursor are recomputed on the new metrics.
    var family = ARABIC_FONTS[arabicFont];
    if (document.fonts && document.fonts.load) {
      document.fonts.load("16px '" + family + "'", "\u0628").then(rerender, rerender);
    } else {
      rerender();
    }
  }

  // Tajweed is a stored user preference, but it can't take effect under the QCF V2 glyph font:
  // the glyph codes carry no rule markup (see the font comment above), so the printed-mushaf
  // choice simply wins. The preference is KEPT (not rewritten) so switching back to a Unicode
  // family restores the reader's tajweed choice untouched.
  function tajweedOn() {
    return contentPrefs.tajweed && arabicFont !== QCF_FONT_VALUE;
  }

  // True only when the chosen font is the glyph font AND Tajwid isn't actually in effect — the
  // combination where code_v2 glyphs are the right thing to paint. Both view modes read the
  // same mushaf fetch, so both carry code_v2 and both paint it with the page font; Tajwid needs
  // the Unicode rule text the glyph codes don't carry, so it falls back to the Unicode family.
  function qcfFontActive() {
    return arabicFont === QCF_FONT_VALUE && !tajweedOn();
  }

  // code_v2 carries the SAME segments as text_uthmani's own space split (a waqf-split "word ۖ"
  // entry is word + mark, a plain word is one segment), but the page font encodes those segments
  // in FOUR different shapes across the mushaf — a full sweep of all 604 pages found exactly
  // these, so map by shape instead of assuming one:
  //   1) spaced marker:  "۞ وَلَقَدْ" -> "ﱳ ﱴ"   — a real space glyph separates the two
  //      segments (3 code points, 2 segments): split on " ".
  //   2) one glyph per segment: "جِنَّةٌۢ ۗ" -> "ﱇﱈ" — concatenated, one code point each:
  //      split per code point.
  //   3) packed glyph:   "بِٱلْعَذَابِ ۚ" -> "ﱂ"   — the font folds the word AND its waqf into
  //      ONE glyph (fewer glyphs than segments): pad the tail with empty strings so the rendered
  //      span count (and the shared reveal grid) still matches the segments — an empty span
  //      draws nothing, and the glyph already carries the mark.
  //   4) split word:     "يَسْجُدُونَ ۩" -> "ﳌﳍﳎ"  — the font splits the word across MORE glyphs
  //      than it has segments; the extra glyphs belong to the leading word, so merge the first
  //      (extra + 1) glyphs into one part and keep the trailing marks as single glyphs.
  // Anything that still doesn't line up returns null, so the caller renders Unicode/tajweed
  // rather than splitting mid-cluster into broken glyphs.
  function qcfSegments(code, segCount) {
    if (typeof code !== "string" || !code) return null;
    function mergeLeading(parts) {
      var extra = parts.length - segCount;
      var out = [parts.slice(0, extra + 1).join("")];
      for (var i = extra + 1; i < parts.length; i++) out.push(parts[i]);
      return out;
    }
    // Shapes 1 & 3: code uses a space glyph as the segment separator
    if (code.indexOf(" ") !== -1) {
      var parts = code.split(" ");
      if (!parts.every(function (p) { return p.length; })) return null;
      if (parts.length === segCount) return parts;
      if (parts.length < segCount) { while (parts.length < segCount) parts.push(""); return parts; }
      return mergeLeading(parts);
    }
    // Shapes 2 & 4: glyphs are concatenated (one code point per glyph)
    var cps = Array.from(code);
    if (cps.length === segCount) return cps;
    if (cps.length < segCount) { while (cps.length < segCount) cps.push(""); return cps; }
    return mergeLeading(cps);
  }

  function setViewMode(mode) {
    mode = (mode === "ayah" || mode === "surah") ? mode : "mushaf";
    if (mode === viewMode) return;
    var prevMode = viewMode;
    var targetSurah = currentSurah || 1;
    var targetPage = currentPage || 1;
    if (mode === "surah" && prevMode !== "surah") {
      var curOnPage = (typeof getCurrentAyahOnPage === "function") ? getCurrentAyahOnPage(currentPage) : null;
      if (curOnPage && curOnPage.surah) {
        targetSurah = curOnPage.surah;
      } else {
        var surahs = pageSurahNumbers(currentPage);
        if (surahs.length) targetSurah = surahs[0];
      }
      currentSurah = targetSurah;
    } else if (prevMode === "surah" && mode !== "surah") {
      var activePair = getActiveAyahPair();
      if (activePair && typeof AYAH_PAGE !== "undefined" && AYAH_PAGE[activePair[0] - 1]) {
        targetPage = AYAH_PAGE[activePair[0] - 1][activePair[1] - 1] || SURAH_META[currentSurah - 1][6];
      } else if (SURAH_META[currentSurah - 1]) {
        targetPage = SURAH_META[currentSurah - 1][6];
      }
    }
    viewMode = mode;
    focusRange = null;
    focusAfterNav = null;
    try { localStorage.setItem(VIEW_MODE_KEY, viewMode); } catch (e) { /* storage unavailable — just won't persist */ }
    applyViewModeUI();
    resetPageZoom(); // the modes share one page element — never carry mushaf-mode zoom into ayah/surah views
    if (viewMode === "surah") renderSurah(currentSurah);
    else renderPage(targetPage);
  }

  function setAyahFontScale(n) {
    ayahFontScale = Math.max(AYAH_FONT_SCALE_MIN, Math.min(AYAH_FONT_SCALE_MAX, Math.round(n * 10) / 10));
    try { localStorage.setItem(AYAH_FONT_SCALE_KEY, String(ayahFontScale)); } catch (e) { /* storage unavailable — just won't persist */ }
    applyAyahFontScale();
    fitLinesToWidth();
  }

  function setTranslationFontScale(n) {
    translationFontScale = Math.max(AYAH_FONT_SCALE_MIN, Math.min(AYAH_FONT_SCALE_MAX, Math.round(n * 10) / 10));
    try { localStorage.setItem(TRANSLATION_FONT_SCALE_KEY, String(translationFontScale)); } catch (e) { /* storage unavailable — just won't persist */ }
    applyTranslationFontScale();
  }

  // ---------------- content prefs: what's visible on the page ----------------
  // All render-time visibility toggles (arabic words, translations, word glosses, tajweed
  // colors) are pure body classes — switching one never re-renders, so the reveal cursor is
  // never disturbed. hide-arabic only has any effect in the ayah view (.aw-ar only exists
  // there); the printed mushaf without Arabic would be pointless, so it ignores it. Tajweed is
  // the one pref whose body class also depends on the font choice (see tajweedOn).
  var CONTENT_PREFS_KEY = "mushafHifzContentPrefs";
  var LEGACY_TAJWEED_KEY = "mushafHifzTajweed"; // pre-settings-panel single toggle — migrated once

  function loadContentPrefs() {
    var prefs = { arabic: true, translit: true, translation: true, wordGloss: true, tajweed: false, waqafIbtida: false };
    try {
      var raw = localStorage.getItem(CONTENT_PREFS_KEY);
      if (raw) {
        var p = JSON.parse(raw);
        if (p && typeof p === "object") {
          ["arabic", "translit", "translation", "wordGloss", "tajweed", "waqafIbtida"].forEach(function (k) {
            if (typeof p[k] === "boolean") prefs[k] = p[k];
          });
        }
      } else {
        var legacy = localStorage.getItem(LEGACY_TAJWEED_KEY);
        if (legacy !== null) prefs.tajweed = legacy === "on";
      }
    } catch (e) { /* storage unavailable — defaults */ }
    return prefs;
  }

  var contentPrefs = loadContentPrefs();

  function saveContentPrefs() {
    try { localStorage.setItem(CONTENT_PREFS_KEY, JSON.stringify(contentPrefs)); } catch (e) { /* just won't persist */ }
  }

  function applyContentPrefsUI() {
    document.body.classList.toggle("tajweed-on", tajweedOn());
    document.body.classList.toggle("waqaf-ibtida-on", !!contentPrefs.waqafIbtida);
    document.body.classList.toggle("hide-arabic", !contentPrefs.arabic);
    document.body.classList.toggle("hide-translit", !contentPrefs.translit);
    document.body.classList.toggle("hide-translation", !contentPrefs.translation);
    document.body.classList.toggle("hide-word-gloss", !contentPrefs.wordGloss);
    var ids = { contentTranslit: "translit", contentTranslation: "translation", contentWordGloss: "wordGloss", contentTajweed: "tajweed", contentWaqafIbtida: "waqafIbtida" };
    Object.keys(ids).forEach(function (id) {
      var cb = document.getElementById(id);
      if (cb) cb.checked = contentPrefs[ids[id]];
    });
  }

  function setContentPref(key, on) {
    if (!(key in contentPrefs)) return;
    var wasGlyphMode = qcfFontActive();
    // Tajwid is offered in the panel but inert under the QCF V2 glyph font (see tajweedOn),
    // and its row is greyed out then — so it can't actually be flipped there; guard anyway.
    if (key === "tajweed" && arabicFont === QCF_FONT_VALUE) return;
    contentPrefs[key] = !!on;
    saveContentPrefs();
    applyContentPrefsUI();
    // Tajwid text and QCF glyph codes are mutually exclusive (the glyphs carry no rule
    // markup): flipping Tajwid with the glyph font chosen must repaint with the other text
    // source, in either view mode. Other prefs are pure CSS toggles — never re-render, so the
    // reveal cursor is undisturbed.
    if (key === "tajweed" && wasGlyphMode !== qcfFontActive()) rerenderCurrentView(true);
    else if (key === "wordGloss") fitLinesToWidth();
    else if (key === "translit" && contentPrefs.translit && isAyahStyleView()) {
      if (isSurahMode()) ensureSurahTranslit(currentSurah);
      else ensurePageTranslit(currentPage);
    }
    else if (key === "waqafIbtida" && contentPrefs.waqafIbtida) {
      if (isSurahMode()) ensureSurahWaqafIbtida(currentSurah);
      else ensurePageWaqafIbtida(currentPage);
    }
  }

  // ---------------- kegiatan: "hafalan" (default) vs "bacaan" ----------------
  // A device preference like viewMode/hintWords — persisted, not re-picked every session.
  // In Hafalan everything behaves as before: words start hidden (blurred) and the reveal
  // cursor uncovers them in order.
  // In Bacaan the words are ALWAYS visible (no blur — see body.activity-bacaan in style.css)
  // and the SAME reveal cursor is reused as a moving FOCUS pointer: Lanjut steps to the next
  // word, Lanjut 1 Ayat to the next ayah, "Lanjut 1 baris" (the extra #lineBtn) to the next
  // mushaf line. The solid focus ring sits on exactly the element the cursor currently rests on
  // (the last revealed span, derived from the cursor depth below), so no extra per-word state is
  // kept — pageCursor stays the single source of truth in both views and modes.
  var KEGIATAN_KEY = "mushafHifzKegiatan";

  function loadKegiatan() {
    try { return localStorage.getItem(KEGIATAN_KEY) === "bacaan" ? "bacaan" : "hafalan"; } catch (e) { return "hafalan"; }
  }

  var kegiatanMode = loadKegiatan();

  function applyKegiatanUI() {
    document.body.classList.toggle("activity-bacaan", kegiatanMode === "bacaan");
    var h = document.getElementById("kegiatanHafalan"), b = document.getElementById("kegiatanBacaan");
    if (h) h.checked = kegiatanMode !== "bacaan";
    if (b) b.checked = kegiatanMode === "bacaan";
  }

  function setKegiatan(mode) {
    mode = mode === "bacaan" ? "bacaan" : "hafalan";
    if (mode === kegiatanMode) return;
    kegiatanMode = mode;
    try { localStorage.setItem(KEGIATAN_KEY, kegiatanMode); } catch (e) { /* just won't persist */ }
    applyKegiatanUI();
    // re-render: the solid focus ring (and, going back to Hafalan, the blur) is painted from
    // the cursor at render time, so a plain class swap isn't enough
    rerenderCurrentView(true);
  }

  var TINGKATAN_SEMBUNYI_KEY = "tingkatanSembunyi";

  function normalizeKeterlihatan(val) {
    if (val === "sembunyi50") return 5;
    if (val === "sembunyi25") return 3;
    if (val === "sembunyi00" || val === null || val === undefined || val === "") return 0;
    var n = Number(val);
    if (!isFinite(n)) return 0;
    return Math.max(0, Math.min(10, Math.round(n)));
  }

  function loadTingkatanSembunyi() {
    try { return normalizeKeterlihatan(localStorage.getItem(TINGKATAN_SEMBUNYI_KEY)); } catch (e) { return 0; }
  }

  var keterlihatanLevel = loadTingkatanSembunyi();

  var KETERLIHATAN_ALPHA = [0, 0.2, 0.2, 0.2, 0.2, 0.2, 0.3, 0.4, 0.5, 0.6, 1];

  function applyTingkatanSembunyiUI() {
    var alpha = KETERLIHATAN_ALPHA[keterlihatanLevel] || 0;
    var blurPx = Math.max(0, 6 - keterlihatanLevel) + "px";
    document.documentElement.style.setProperty("--blur-level", String(alpha));
    document.documentElement.style.setProperty("--blur-radius", blurPx);
    var slider = document.getElementById("keterlihatanSlider");
    if (slider) slider.value = String(keterlihatanLevel);
    var label = document.getElementById("keterlihatanLabel");
    if (label) label.textContent = String(keterlihatanLevel);
  }

  function setKeterlihatan(val) {
    var next = normalizeKeterlihatan(val);
    if (next === keterlihatanLevel) return;
    keterlihatanLevel = next;
    try { localStorage.setItem(TINGKATAN_SEMBUNYI_KEY, String(keterlihatanLevel)); } catch (e) { /* just won't persist */ }
    applyTingkatanSembunyiUI();
  }

  // The focus highlight lives on the page's text spans found by data-idx: .word in the Mushaf
  // view and .aw-ar in the Per Ayat view. Glosses and ayah badges are separate elements and
  // deliberately don't carry it — the focus is on the recitation text. A *range* (not a single
  // word) is what lets "Lanjut 1 baris" light a whole line and "Lanjut 1 Ayat" a whole ayah,
  // while the shared reveal cursor (pageCursor) is kept parked just past the range's end so
  // switching back to Hafalan leaves the page revealed up to the focus.
  var focusRange = null;      // { page, start, end } inclusive word indices on that page, or null
  var focusAfterNav = null;   // { kind: "word"|"line"|"ayah", edge: "start"|"end" } — applied after the next page render

  function clearBacaanFocus() {
    var container = document.getElementById("mushafPage");
    if (!container) return;
    container.querySelectorAll(".focus-word").forEach(function (el) { el.classList.remove("focus-word"); });
  }

  // the focus only ever refers to the page it was placed on — a manual page change (page input,
  // swipe, sidebar) drops it instead of lighting up whatever shares those indices on the new page
  function normalizedFocus() {
    if (!focusRange) return null;
    if (isSurahMode()) {
      if (focusRange.mode !== "surah" || focusRange.surah !== currentSurah) focusRange = null;
    } else {
      if (focusRange.mode === "surah" || focusRange.page !== currentPage) focusRange = null;
    }
    return focusRange;
  }

  // a page/surah turned by a focus step starts with no focusRange — resolve the pending intent (set
  // by moveFocus/focusNext* before the advance/retreat) into a concrete range on the new unit
  function resolveFocusAfterNav() {
    if (!focusAfterNav) return null;
    var kind = focusAfterNav.kind, edge = focusAfterNav.edge, shouldPlay = !!focusAfterNav.play;
    focusAfterNav = null;
    var container = document.getElementById("mushafPage");
    var list = getActiveWordAyahList();
    if (!list.length) return null;
    var makeRange = function (start, end) {
      return isSurahMode()
        ? { mode: "surah", surah: currentSurah, page: currentPage, start: start, end: end }
        : { mode: "page", page: currentPage, start: start, end: end };
    };
    if (kind === "line") {
      var lines = container.querySelectorAll(".mushaf-line");
      if (lines.length) {
        var line = edge === "end" ? lines[lines.length - 1] : lines[0];
        var ws = line.querySelectorAll(".word[data-idx]");
        if (ws.length) {
          focusRange = makeRange(+ws[0].dataset.idx, +ws[ws.length - 1].dataset.idx);
          return { resolved: true };
        }
      }
      kind = "word"; // Per Ayat / Per Surah views have no lines — fall back to a single word
    }
    if (kind === "ayah") {
      var pair = edge === "end" ? list[list.length - 1] : list[0];
      var lo = -1, hi = -1;
      for (var i = 0; i < list.length; i++) {
        if (list[i][0] === pair[0] && list[i][1] === pair[1]) { if (lo < 0) lo = i; hi = i; }
      }
      if (lo >= 0) {
        focusRange = makeRange(lo, hi);
        return { resolved: true, playKind: shouldPlay ? "ayah" : null, pair: pair };
      }
    }
    var at = edge === "end" ? list.length - 1 : 0;
    focusRange = makeRange(at, at);
    return { resolved: true, playKind: shouldPlay ? "word" : null, idx: at };
  }

  function applyBacaanFocus() {
    clearBacaanFocus();
    if (kegiatanMode !== "bacaan") return;
    var container = document.getElementById("mushafPage");
    if (!container) return;
    var navResult = resolveFocusAfterNav();
    if (!normalizedFocus()) return; // no focus yet (or a stale one from another page/surah)
    var lo = Math.min(focusRange.start, focusRange.end);
    var hi = Math.max(focusRange.start, focusRange.end);
    setActiveCursor(hi + 1); // keep the reveal cursor parked past the focused range
    // one pass over the text spans — .word (mushaf) and .aw-ar (ayah/surah view) both carry
    // data-idx, so the same test covers any view without branching on viewMode
    container.querySelectorAll(".word[data-idx], .aw-ar[data-idx]").forEach(function (el) {
      var idx = +el.dataset.idx;
      if (idx >= lo && idx <= hi) el.classList.add("focus-word");
    });
    if (navResult && navResult.resolved) {
      saveReadingState();
      scrollToActiveWord(container, currentPage, false);
      if (navResult.playKind === "ayah") playAyahPair(navResult.pair);
      else if (navResult.playKind === "word") playWordAtIndex(currentPage, navResult.idx);
    }
  }

  // place the focus on an inclusive word range and update in-place
  function setFocusRange(start, end) {
    var total = countActiveWords();
    if (!total) return;
    if (start < 0) start = 0;
    if (end > total - 1) end = total - 1;
    if (end < start) end = start;
    focusRange = isSurahMode()
      ? { mode: "surah", surah: currentSurah, page: currentPage, start: start, end: end }
      : { mode: "page", page: currentPage, start: start, end: end };
    setActiveCursor(end + 1);
    updatePageRevealInPlace(false);
  }

  // focus the WHOLE ayah a word index belongs to (used by the ayah-badge tap and "Lanjut 1 Ayat")
  function focusAyahAt(idx, shouldPlay) {
    var list = getActiveWordAyahList();
    var pair = list[idx];
    if (!pair) return;
    var lo = -1, hi = -1;
    for (var i = 0; i < list.length; i++) {
      if (list[i][0] === pair[0] && list[i][1] === pair[1]) { if (lo < 0) lo = i; hi = i; }
    }
    if (lo >= 0) {
      setFocusRange(lo, hi);
      if (shouldPlay) playAyahPair(pair);
    }
  }

  // "Lanjut 1 Ayat": focus the next whole ayah (or the first ayah when nothing is focused)
  function focusNextAyah() {
    var list = getActiveWordAyahList();
    if (!list.length) return;
    var f = normalizedFocus();
    if (!f) { focusAyahAt(0, true); return; }
    if (f.end >= list.length - 1) {
      if (isSurahMode()) {
        var st = surahViewState[currentSurah];
        if (st && !st.done) {
          var nextTargetIdx = f.end + 1;
          loadNextSurahBatchAndAppend(currentSurah).then(function () {
            if (isSurahMode() && currentSurah === st.surahNo) focusAyahAt(nextTargetIdx, true);
          });
          return;
        }
        if (currentSurah >= TOTAL_SURAHS) return;
        focusAfterNav = { kind: "ayah", edge: "start", play: true };
        advanceToNextSurah();
        return;
      }
      if (currentPage >= TOTAL_PAGES) return;
      focusAfterNav = { kind: "ayah", edge: "start", play: true };
      advanceToNextPage();
      return;
    }
    focusAyahAt(f.end + 1, true);
  }

  // "Lanjut 1 baris": focus the whole mushaf line after the focused one (or the page's first
  // line). Lines are the .mushaf-line elements, so wrapping/fit is already applied to them.
  function focusNextLine() {
    var container = document.getElementById("mushafPage");
    var lines = container.querySelectorAll(".mushaf-line");
    if (!lines.length) { moveFocus(1); return; } // ayah/surah view has no lines — fall back to one word
    var f = normalizedFocus();
    var target = null;
    if (!f) {
      target = lines[0];
    } else {
      var curWord = container.querySelector('.word[data-idx="' + f.start + '"]');
      var curLine = curWord ? curWord.closest(".mushaf-line") : null;
      var i = 0;
      for (; i < lines.length; i++) { if (lines[i] === curLine) break; }
      if (i >= lines.length) target = lines[0];
      else if (i + 1 < lines.length) target = lines[i + 1];
      else {
        if (currentPage >= TOTAL_PAGES) return;
        focusAfterNav = { kind: "line", edge: "start" };
        advanceToNextPage();
        return;
      } // last line — onto the next page
    }
    var ws = target.querySelectorAll(".word[data-idx]");
    if (!ws.length) { moveFocus(1); return; }
    setFocusRange(+ws[0].dataset.idx, +ws[ws.length - 1].dataset.idx);
  }

  // "Lanjut" / Space / the ⎵ buttons in Bacaan — move the focus one word past (or one word back)
  function moveFocus(delta) {
    var total = countActiveWords();
    if (!total) return;
    var f = normalizedFocus();
    if (!f) {
      if (delta > 0) {
        setFocusRange(0, 0);
        playWordAtIndex(currentPage, 0);
      } else {
        if (isSurahMode()) {
          if (currentSurah <= 1) return;
          focusAfterNav = { kind: "word", edge: "end" };
          retreatToPreviousSurah();
          return;
        }
        if (currentPage <= 1) return;
        focusAfterNav = { kind: "word", edge: "end" };
        retreatToPreviousPage();
      }
      return;
    }
    if (delta > 0) {
      if (f.end >= total - 1) {
        if (isSurahMode()) {
          var st = surahViewState[currentSurah];
          if (st && !st.done) {
            var nextWordIdx = f.end + 1;
            loadNextSurahBatchAndAppend(currentSurah).then(function () {
              if (isSurahMode() && currentSurah === st.surahNo && countActiveWords() > nextWordIdx) {
                setFocusRange(nextWordIdx, nextWordIdx);
                playWordAtIndex(currentPage, nextWordIdx);
              }
            });
            return;
          }
          if (currentSurah >= TOTAL_SURAHS) return;
          focusAfterNav = { kind: "word", edge: "start", play: true };
          advanceToNextSurah();
          return;
        }
        if (currentPage >= TOTAL_PAGES) return;
        focusAfterNav = { kind: "word", edge: "start", play: true };
        advanceToNextPage();
        return;
      }
      var nextIdx = f.end + 1;
      setFocusRange(nextIdx, nextIdx);
      playWordAtIndex(currentPage, nextIdx);
      return;
    }
    if (f.start <= 0) {
      if (isSurahMode()) {
        if (currentSurah <= 1) return;
        focusAfterNav = { kind: "word", edge: "end" };
        retreatToPreviousSurah();
        return;
      }
      if (currentPage <= 1) return;
      focusAfterNav = { kind: "word", edge: "end" };
      retreatToPreviousPage();
      return;
    }
    setFocusRange(f.start - 1, f.start - 1);
  }

  // ---------------- audio playback (issue #10) ----------------
  // All playback goes through the Reciter engine (audio.js — Alafasy per-ayah on the Islamic
  // Network CDN, per-word on Quran.com's word-by-word set). tap-to-play is a preference: a
  // single-word reveal (word tap / Space / ⎵) plays that word, a whole-ayah reveal (⏭ 1 Ayat
  // or the ayah-number badge) plays the full ayah; Backspace never plays (it hides).
  var AUDIO_PREFS_KEY = "mushafHifzAudioPrefs";
  var RANGE_REPEAT_MAX = 10;

  function loadAudioPrefs() {
    var prefs = { tapPlay: true, syncReveal: true, autoScroll: true, surah: 1, from: 1, to: 7, repeat: 1, repeatMode: "ayah", speed: 1 };
    var migrated = false;
    try {
      var raw = JSON.parse(localStorage.getItem(AUDIO_PREFS_KEY));
      if (raw && typeof raw === "object") {
        if (typeof raw.tapPlay === "boolean") prefs.tapPlay = raw.tapPlay;
        if (typeof raw.syncReveal === "boolean") prefs.syncReveal = raw.syncReveal;
        if (typeof raw.autoScroll === "boolean") prefs.autoScroll = raw.autoScroll;
        if (raw.repeatMode === "range") prefs.repeatMode = "range";
        if (Number.isInteger(raw.surah) && raw.surah >= 1 && raw.surah <= 114) prefs.surah = raw.surah;
        if (Number.isInteger(raw.from) && raw.from >= 1) prefs.from = raw.from;
        if (Number.isInteger(raw.to) && raw.to >= 1) prefs.to = raw.to;
        if (Number.isInteger(raw.repeat) && raw.repeat >= 1 && raw.repeat <= RANGE_REPEAT_MAX) prefs.repeat = raw.repeat;
        if (raw.speed >= 0.5 && raw.speed <= 2) prefs.speed = raw.speed;
        // the follow-along toggles now default ON — flip stored OFFs once for prefs
        // saved before that default existed (raw.v2Defaults absent); the flag then
        // rides along in every save so later manual toggles keep sticking
        if (!raw.v2Defaults) {
          prefs.tapPlay = prefs.syncReveal = prefs.autoScroll = true;
          migrated = true;
        }
        prefs.v2Defaults = true;
      }
    } catch (e) { /* storage unavailable — defaults */ }
    if (migrated) { try { localStorage.setItem(AUDIO_PREFS_KEY, JSON.stringify(prefs)); } catch (e) { /* just won't persist */ } }
    return prefs;
  }

  var audioPrefs = loadAudioPrefs();

  function saveAudioPrefs() {
    try { localStorage.setItem(AUDIO_PREFS_KEY, JSON.stringify(audioPrefs)); } catch (e) { /* just won't persist */ }
  }

  function applyTapPlayUI() {
    var cb = document.getElementById("tapPlayToggle");
    if (cb) cb.checked = audioPrefs.tapPlay;
  }

  function playWordAtIndex(pageNo, idx) {
    // while a range playback is running the element belongs to it — revealing words stays
    // SILENT so the user can test themselves word-by-word alongside the playback
    if (!audioPrefs.tapPlay || Reciter.rangeActive()) return;
    var pair = isSurahMode() ? getActiveWordAyahList()[idx] : getPageWordAyahList(pageNo)[idx];
    var ordinal = isSurahMode() ? getActiveWordOrdinals()[idx] : getPageWordOrdinals(pageNo)[idx];
    if (!pair || !ordinal) return;
    setPlayingAyah(null); // a word tap cuts any running tap-ayah playback — no ayah to light
    Reciter.playWord(pair[0], pair[1], ordinal, null, function () {
      showAudioNotice("Gagal memuat audio kata");
    });
  }

  function playAyahPair(pair) {
    if (!audioPrefs.tapPlay || Reciter.rangeActive() || !pair) return;
    setPlayingAyah(pair);
    Reciter.playAyah(pair[0], pair[1], function () { setPlayingAyah(null); }, function () {
      setPlayingAyah(null);
      showAudioNotice("Gagal memuat audio");
    });
  }

  // ---------- playing-ayah highlight ----------
  // [surah, ayah] of the ayah whose audio is sounding (tap-ayah or range), null when idle.
  // Kept as state because every reveal re-renders the page — applyPlayingHighlight re-lights
  // the spans after each innerHTML swap.
  var playingAyah = null;

  function setPlayingAyah(pair) {
    playingAyah = pair;
    applyPlayingHighlight();
    if (pair) beginKaraoke(pair);
    else stopKaraoke();
  }

  function applyPlayingHighlight() {
    var container = document.getElementById("mushafPage");
    if (!container) return;
    container.querySelectorAll(".playing").forEach(function (el) { el.classList.remove("playing"); });
    if (!playingAyah) return;
    var surah = playingAyah[0], ayah = playingAyah[1];
    // ayah view: whole-ayat blocks exist in the DOM — light the block itself
    var block = container.querySelector('.ayah-block[data-surah="' + surah + '"][data-ayah="' + ayah + '"]');
    if (block) { block.classList.add("playing"); return; }
    // mushaf view: no per-ayah wrapper, so light every span whose data-idx falls inside the
    // ayah's word range on this page (the list is index-parallel to data-idx)
    var list = getPageWordAyahList(currentPage);
    var lo = -1, hi = -1;
    for (var i = 0; i < list.length; i++) {
      if (list[i][0] === surah && list[i][1] === ayah) {
        if (lo < 0) lo = i;
        hi = i;
      }
    }
    if (lo < 0) return; // ayah isn't on this page — nothing to light
    container.querySelectorAll(".word, .wgloss, .num, .sajda-tag").forEach(function (el) {
      var idx = +el.dataset.idx;
      if (idx >= lo && idx <= hi) el.classList.add("playing");
    });
  }

  // user stabilo/note markers survive re-renders the same way the playing highlight does:
  // stripped and re-applied wholesale after every render (and after each popup change).
  // Ayah mode paints whole elements (.ayah-words / .ayah-translation); mushaf mode has no
  // per-ayah wrapper, so it resolves the ayah's word range — same trick as above. Notes in
  // ayah mode are baked into the render itself (see renderAyahPageContent); mushaf mode
  // only gets a small marker on the ayah's .num badge.
  function applyAyahDecorations() {
    var container = document.getElementById("mushafPage");
    if (!container) return;
    container.querySelectorAll(".hl-1, .hl-2, .hl-3, .hl-4").forEach(function (el) {
      el.classList.remove("hl-1", "hl-2", "hl-3", "hl-4");
    });
    container.querySelectorAll(".note-marker").forEach(function (el) { el.remove(); });
    var seen = {};
    Object.keys(highlights).concat(Object.keys(notes)).forEach(function (key) {
      if (seen[key]) return;
      seen[key] = true;
      var parts = key.split(":");
      var surah = +parts[0], ayah = +parts[1];
      var h = highlights[key] || {};
      var block = container.querySelector('.ayah-block[data-surah="' + surah + '"][data-ayah="' + ayah + '"]');
      if (block) { // ayah view
        if (h.ar) {
          var words = block.querySelector(".ayah-words");
          if (words) words.classList.add("hl-" + h.ar);
        }
        if (h.tr) {
          var tr = block.querySelector(".ayah-translation");
          if (tr) tr.classList.add("hl-" + h.tr);
        }
        return; // note text is rendered inline — no badge marker needed
      }
      var list = getPageWordAyahList(currentPage); // mushaf view
      var lo = -1, hi = -1;
      for (var i = 0; i < list.length; i++) {
        if (list[i][0] === surah && list[i][1] === ayah) {
          if (lo < 0) lo = i;
          hi = i;
        }
      }
      if (lo < 0) return; // ayah isn't on this page
      container.querySelectorAll(".word, .wgloss, .num, .sajda-tag").forEach(function (el) {
        var idx = +el.dataset.idx;
        if (idx < lo || idx > hi) return;
        // "ar" lights the Arabic row (word/num/sajda), "tr" lights the Indonesian glosses
        if (h.ar && !el.classList.contains("wgloss")) el.classList.add("hl-" + h.ar);
        if (h.tr && el.classList.contains("wgloss")) el.classList.add("hl-" + h.tr);
      });
      if (notes[key]) {
        // a real element, not a ::after, so tapping it opens the note directly — no
        // long-press needed (the badge itself still reveals/plays on tap)
        var num = container.querySelector('.num[data-idx="' + hi + '"]');
        if (num) {
          var marker = document.createElement("span");
          marker.className = "note-marker";
          marker.textContent = "📝";
          marker.title = "Lihat catatan";
          marker.addEventListener("click", function (e) {
            e.stopPropagation();
            showNoteSheet(surah, ayah);
          });
          num.appendChild(marker);
        }
      }
    });
    // drag-selected word ranges ride on top of whole-ayah stabilo: "ar" recolors the
    // arabic words, "tr" their glosses. A side left null has no opinion — whatever the
    // whole-ayah pass painted there stays (arti-only and arab-only selections coexist)
    wordHighlights.forEach(function (entry) {
      var list = null; // mushaf mode resolves ayahs through the page-wide idx list
      container.querySelectorAll(".word, .wgloss, .aw-gloss").forEach(function (el) {
        if (el.dataset.w === undefined) return;
        var block = el.closest(".ayah-block");
        var pair = block
          ? [+block.dataset.surah, +block.dataset.ayah]
          : (list || (list = getPageWordAyahList(currentPage)))[+el.dataset.idx];
        if (!pair || pair[0] !== entry.s || pair[1] !== entry.a) return;
        var w = +el.dataset.w;
        if (w < entry.w1 || w > entry.w2) return;
        var color = (el.classList.contains("wgloss") || el.classList.contains("aw-gloss")) ? entry.tr : entry.ar;
        if (color) {
          el.classList.remove("hl-1", "hl-2", "hl-3", "hl-4");
          el.classList.add("hl-" + color);
        }
      });
    });
    // arti-only ranges over the ayah's full translation (selected by dragging the
    // translation text itself) — ayah view only, that text doesn't exist in mushaf mode.
    // They paint their own words, so a whole-ayah tr color still shows through around them.
    trHighlights.forEach(function (entry) {
      var block = container.querySelector('.ayah-block[data-surah="' + entry.s + '"][data-ayah="' + entry.a + '"]');
      if (!block) return;
      block.querySelectorAll(".tr-word").forEach(function (el) {
        var t = +el.dataset.t;
        if (t < entry.t1 || t > entry.t2) return;
        el.classList.remove("hl-1", "hl-2", "hl-3", "hl-4");
        el.classList.add("hl-" + entry.c);
      });
    });
  }

  // one place for "a page just rendered" playback bookkeeping: re-light the playing
  // ayah, restart its karaoke state (so playback survives page advances mid-ayah — the
  // reveal catches up in one batch once the page's data lands), and keep following it
  function afterPageRender() {
    applyPlayingHighlight();
    applyAyahDecorations();
    applyBacaanFocus();
    if (typeof recordCurrentAyahHistory === "function") recordCurrentAyahHistory();
    // a freshly rendered page has a new scroll extent, so re-evaluate the immersive rail's
    // bottom-of-page trigger (a short page that fits the screen must show the rail right away)
    updateImmersiveRail();
    if (playingAyah) {
      beginKaraoke(playingAyah);
      if (Reciter.rangeActive() && audioPrefs.autoScroll) scrollPlayingAyahIntoView();
    }
  }

  // follow-the-recitation: bring a newly-started range ayah into view. With auto-scroll
  // ON it centers on every ayah change (the mobile/zoomed reading-along mode); OFF keeps
  // the original conservative behavior — only when the ayah is off-screen, so the user's
  // own scrolling is never yanked
  function scrollPlayingAyahIntoView() {
    var el = document.querySelector("#mushafPage .playing");
    if (!el) return;
    if (audioPrefs.autoScroll) {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    var r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight) {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }

  // transient inline notice in the always-visible bar head (the panel itself may be closed)
  var audioNoticeTimer = null;
  function showAudioNotice(msg) {
    var title = document.querySelector(".ab-title");
    if (!title) return;
    title.textContent = "⚠ " + msg;
    clearTimeout(audioNoticeTimer);
    audioNoticeTimer = setTimeout(function () {
      title.textContent = "🔊 Mishary Rashid Alafasy";
    }, 4000);
  }

  // ---------- karaoke highlight & reveal ("fokus kata & buka kata otomatis mengikuti bacaan") ----------
  // While an ayah plays, two independent things run off QDC word segments:
  //  1) Active-word highlight (.karaoke-word) + auto-scroll line-follow — works in ALL
  //     3 view modes (Mushaf, Per Ayat, Per Surah) and BOTH activities (Bacaan & Hafalan),
  //     even when words are already revealed or on repeat passes.
  //  2) Progressive word reveal (.revealed + cursor advance) — runs only when
  //     audioPrefs.syncReveal is ON and the cursor has not yet passed that word.
  var karaoke = null; // active ayah's karaoke state, see beginKaraoke
  var karaokeRafId = 0;

  function clearKaraokeHighlight() {
    var container = document.getElementById("mushafPage");
    if (!container) return;
    container.querySelectorAll(".karaoke-word").forEach(function (el) {
      el.classList.remove("karaoke-word");
    });
  }

  function stopKaraokeLoop() {
    if (karaokeRafId) {
      cancelAnimationFrame(karaokeRafId);
      karaokeRafId = 0;
    }
  }

  function stopKaraoke() {
    stopKaraokeLoop();
    clearKaraokeHighlight();
    karaoke = null;
  }

  function startKaraokeLoop() {
    if (karaokeRafId) return;
    function step() {
      karaokeRafId = 0;
      if (!karaoke) return;
      var el = Reciter._el();
      tickKaraoke(el);
      if (karaoke && el && !el.paused && !el.ended) {
        karaokeRafId = requestAnimationFrame(step);
      }
    }
    karaokeRafId = requestAnimationFrame(step);
  }

  function beginKaraoke(pair) {
    stopKaraoke();
    var list = getActiveWordAyahList();
    var ords = getActiveWordOrdinals();
    var lo = -1, hi = -1;
    for (var i = 0; i < list.length; i++) {
      if (list[i][0] === pair[0] && list[i][1] === pair[1]) { if (lo < 0) lo = i; hi = i; }
    }
    if (lo < 0) return; // playing ayah isn't on the open page/surah — nothing to highlight/reveal into

    // mushaf mode renders one API word as several spans (waqf splits share the ordinal),
    // so revealing ordinal o must run the cursor through that ordinal's LAST span
    var ordinalEndIdx = [];
    var maxOrdinal = 0;
    for (var w = lo; w <= hi; w++) {
      ordinalEndIdx[ords[w]] = w;
      if (ords[w] > maxOrdinal) maxOrdinal = ords[w];
    }
    // words the cursor already reaches shouldn't re-reveal — start past them
    var cursor = getActiveCursor();
    var applied = 0;
    for (var o = 1; o <= maxOrdinal; o++) {
      if (ordinalEndIdx[o] !== undefined && ordinalEndIdx[o] < cursor) applied = o;
    }

    // group the ayah's spans by ordinal once: ayah/surah views render ONE span per word entry
    // (whose data-idx is only the entry's FIRST segment), so the tick operates by ordinal group.
    // wordSpansByOrdinal holds only .word/.aw-ar spans for the .karaoke-word underline so ayah
    // badges (.num) and sajda tags keep their own clean styling.
    var spansByOrdinal = [];
    var wordSpansByOrdinal = [];
    var container = document.getElementById("mushafPage");
    if (container) {
      container.querySelectorAll(".word, .num, .sajda-tag").forEach(function (el) {
        var idx = +el.dataset.idx;
        if (idx < lo || idx > hi) return;
        var ord = ords[idx];
        if (!ord) return;
        (spansByOrdinal[ord] = spansByOrdinal[ord] || []).push(el);
        if (el.classList.contains("word") || el.classList.contains("aw-ar")) {
          (wordSpansByOrdinal[ord] = wordSpansByOrdinal[ord] || []).push(el);
        }
      });
    }

    wireKaraokeTick();
    var state = {
      surah: pair[0],
      ayah: pair[1],
      page: currentPage,
      mode: viewMode,
      ordinalEndIdx: ordinalEndIdx,
      spansByOrdinal: spansByOrdinal,
      wordSpansByOrdinal: wordSpansByOrdinal,
      maxOrdinal: maxOrdinal,
      applied: applied,
      activeOrd: 0,
      starts: null,
      segments: null,
      verseFrom: 0
    };
    karaoke = state;
    Reciter.timings(pair[0]).then(function (timings) {
      if (karaoke !== state) return; // playback moved on while fetching
      var vt = timings && timings.verses[pair[1] - 1];
      if (!vt || !vt.segments) return;
      state.verseFrom = vt.timestamp_from || 0;
      var cleanSegs = sanitizeKaraokeSegments(vt);
      // keep sanitized segments for accurate active-word tracking (preserving genuine
      // waqaf-ibtida repeats), while deduplicating first-utterance starts for reveal
      var seen = Object.create(null);
      state.starts = [];
      state.segments = cleanSegs;
      for (var i = 0; i < cleanSegs.length; i++) {
        var seg = cleanSegs[i];
        if (seen[seg.ord]) continue;
        seen[seg.ord] = true;
        state.starts.push(seg.start);
      }
      var audioEl = Reciter._el();
      tickKaraoke(audioEl);
      if (audioEl && !audioEl.paused && !audioEl.ended) startKaraokeLoop();
    });
  }

  function sanitizeKaraokeSegments(vt) {
    if (!vt || !Array.isArray(vt.segments)) return [];
    var verseFrom = vt.timestamp_from || 0;
    var verseTo = vt.timestamp_to || 0;
    var raw = [];
    for (var i = 0; i < vt.segments.length; i++) {
      var seg = vt.segments[i];
      if (!Array.isArray(seg) || seg.length < 2) continue;
      var pos = seg[0], s1 = seg[1], s2 = seg.length >= 3 ? seg[2] : seg[1];
      if (!pos || pos < 1) continue;
      raw.push({ ord: pos, start: s1, end: s2 });
    }
    if (!raw.length) return raw;

    // Fix small negative alignment shifts where QDC places seg[0] before verse timestamp_from
    // (e.g. Surah 53 where word 1 finishes before timestamp_from and gets skipped on play).
    if (verseFrom > 0 && raw[0].start < verseFrom) {
      var shift = verseFrom - raw[0].start;
      if (shift > 0 && shift < 1500) {
        for (var j = 0; j < raw.length; j++) {
          raw[j].start += shift;
          raw[j].end += shift;
          if (verseTo > verseFrom && raw[j].end > verseTo) raw[j].end = verseTo;
        }
      }
    }

    // Filter 1-2 segment forced-alignment glitches (e.g. 53:26 jumping 13->4->14 and 16->4->17)
    // while keeping genuine waqaf-ibtida repeats (e.g. 9->6->7->8->9->10 or 8->7->8->9).
    var clean = [];
    var idx = 0;
    while (idx < raw.length) {
      var cur = raw[idx];
      if (clean.length > 0) {
        var prevOrd = clean[clean.length - 1].ord;
        var glitchLen = 0;
        for (var k = 1; k <= 2 && idx + k < raw.length; k++) {
          var nextOrd = raw[idx + k].ord;
          if (k === 1 && cur.ord === prevOrd - 1 && nextOrd === prevOrd) continue;
          if (nextOrd >= prevOrd && nextOrd <= prevOrd + 2) {
            var allOut = true;
            for (var m = idx; m < idx + k; m++) {
              if (raw[m].ord >= prevOrd && raw[m].ord <= nextOrd) {
                allOut = false;
                break;
              }
            }
            if (allOut) { glitchLen = k; break; }
          }
        }
        if (glitchLen > 0) {
          var bridgeStart = raw[idx].start;
          var bridgeEnd = raw[idx + glitchLen - 1].end;
          if (raw[idx + glitchLen].ord === prevOrd + 2) {
            if (glitchLen === 2 &&
                (raw[idx].end - raw[idx].start) < (raw[idx + 1].end - raw[idx + 1].start)) {
              // Two glitch segments bridging 1 missing word (e.g. 53:23 12->23->10->14):
              // the shorter first segment is the tail/ghunnah of prevOrd (مِنْ), while the
              // second segment carries the missing word prevOrd + 1 (سُلْطَانٍ).
              clean[clean.length - 1].end = Math.max(clean[clean.length - 1].end, raw[idx].end);
              clean.push({ ord: prevOrd + 1, start: raw[idx + 1].start, end: raw[idx + 1].end });
            } else {
              clean.push({ ord: prevOrd + 1, start: bridgeStart, end: bridgeEnd });
            }
          } else {
            clean[clean.length - 1].end = Math.max(clean[clean.length - 1].end, bridgeEnd);
          }
          idx += glitchLen;
          continue;
        }
      }
      clean.push(cur);
      idx++;
    }

    // Drop trailing backward jumps at the very end of an ayah (e.g. 2:197 29->1, 5:1 22->2)
    while (clean.length >= 2 && clean[clean.length - 1].ord < clean[clean.length - 2].ord) {
      var tail = clean.pop();
      clean[clean.length - 1].end = Math.max(clean[clean.length - 1].end, tail.end);
    }

    // Drop any remaining stray mid-ayah backward jump that doesn't continue forward
    // (e.g. 5:52 23->12->26, 7:156 21->3->26), while keeping genuine repeats (cur->cur+1).
    var finalSegs = [];
    for (var f = 0; f < clean.length; f++) {
      var segItem = clean[f];
      if (finalSegs.length > 0 && f + 1 < clean.length) {
        var pOrd = finalSegs[finalSegs.length - 1].ord;
        var nOrd = clean[f + 1].ord;
        if (segItem.ord < pOrd && nOrd !== segItem.ord + 1 && nOrd !== segItem.ord) {
          finalSegs[finalSegs.length - 1].end = Math.max(finalSegs[finalSegs.length - 1].end, segItem.end);
          continue;
        }
      }
      finalSegs.push(segItem);
    }

    // Enforce monotonic timestamps so tickKaraoke's sorted scan never stalls (12 ayahs in QDC)
    for (var t = 0; t < finalSegs.length; t++) {
      if (t > 0 && finalSegs[t].start < finalSegs[t - 1].start) {
        finalSegs[t].start = finalSegs[t - 1].start;
      }
      if (finalSegs[t].end < finalSegs[t].start) {
        finalSegs[t].end = finalSegs[t].start;
      }
    }
    return finalSegs;
  }

  function tickKaraoke(audioEl) {
    if (!karaoke || !karaoke.segments || !audioEl) return;
    if (karaoke.mode !== viewMode) return;
    if (isSurahMode() ? karaoke.surah !== currentSurah : karaoke.page !== currentPage) return;
    // resolve gapless vs per-ayah dynamically so a late fallback (e.g. mismatched
    // gapless duration detected on loadedmetadata) stays synced with the cursor
    var g = Reciter.playingGapless();
    var t = audioEl.currentTime * 1000 + (g && g.surah === karaoke.surah ? 0 : karaoke.verseFrom);

    // 1) Active word highlight (.karaoke-word) + comfort-band auto-scroll
    var activeOrd = 0;
    var segs = karaoke.segments;
    for (var s = 0; s < segs.length; s++) {
      if (segs[s].start <= t) activeOrd = segs[s].ord;
      else break;
    }
    if (activeOrd > karaoke.maxOrdinal) activeOrd = karaoke.maxOrdinal;
    if (activeOrd !== karaoke.activeOrd) {
      if (karaoke.activeOrd) {
        (karaoke.wordSpansByOrdinal[karaoke.activeOrd] || []).forEach(function (el) {
          el.classList.remove("karaoke-word");
        });
      }
      var activeSpan = null;
      if (activeOrd) {
        (karaoke.wordSpansByOrdinal[activeOrd] || []).forEach(function (el) {
          el.classList.add("karaoke-word");
          activeSpan = el;
        });
      }
      karaoke.activeOrd = activeOrd;
      if (audioPrefs.autoScroll && activeSpan) {
        var anchor = activeSpan.closest(".mushaf-line") || activeSpan.closest(".ayah-word") || activeSpan;
        var ar = anchor.getBoundingClientRect();
        if (ar.top < innerHeight * 0.15 || ar.bottom > innerHeight * 0.85) {
          anchor.scrollIntoView({ block: "center", behavior: "smooth" });
        }
      }
    }

    // 2) Progressive word reveal (only when syncReveal is ON)
    if (!audioPrefs.syncReveal || !karaoke.starts) return;
    var target = 0;
    while (target < karaoke.starts.length && karaoke.starts[target] <= t) target++;
    if (target <= karaoke.applied) return;
    var newMax = Math.min(target, karaoke.maxOrdinal);
    var endIdx = karaoke.ordinalEndIdx[newMax];
    if (endIdx === undefined) return;
    var cursor = getActiveCursor();
    if (cursor >= endIdx + 1) { karaoke.applied = newMax; return; } // already revealed past this word
    for (var o = karaoke.applied + 1; o <= newMax; o++) {
      (karaoke.spansByOrdinal[o] || []).forEach(function (el) {
        el.classList.add("revealed");
      });
    }
    karaoke.applied = newMax;
    setActiveCursor(endIdx + 1);
    saveReadingState();
  }

  var karaokeTickWired = false;
  function wireKaraokeTick() {
    if (karaokeTickWired) return;
    karaokeTickWired = true;
    var audioEl = Reciter._el();
    audioEl.addEventListener("timeupdate", function () { tickKaraoke(audioEl); });
    audioEl.addEventListener("seeked", function () { tickKaraoke(audioEl); });
    audioEl.addEventListener("play", function () { if (karaoke) startKaraokeLoop(); });
    audioEl.addEventListener("playing", function () { if (karaoke) startKaraokeLoop(); });
    audioEl.addEventListener("pause", function () { stopKaraokeLoop(); });
    audioEl.addEventListener("ended", function () { stopKaraokeLoop(); });
  }

  // ordinal of each page word WITHIN its own ayah (1-indexed, real words only — exactly the
  // numbering the word-audio CDN uses), parallel to getPageWordAyahList. Sourced from the
  // API's own position field: a run's startWord + entry index (mushaf) or the block's
  // startWord + entry index (ayah view). Segments of a waqf-split entry share its ordinal.
  var pageWordOrdinalCache = Object.create(null);

  function getPageWordOrdinals(pageNo) {
    if (pageWordOrdinalCache[pageNo]) return pageWordOrdinalCache[pageNo];
    var ords = [];
    if (pageLinesCache[pageNo]) {
      pageLinesCache[pageNo].forEach(function (line) {
        if (line[0] !== "t") return;
        line[1].forEach(function (run) {
          for (var wi = 0; wi < run[3].length; wi++) {
            for (var si = 0; si < run[3][wi].split(" ").length; si++) ords.push(run[2] + wi);
          }
        });
      });
    } else if (pageAyahBlocksCache[pageNo]) {
      pageAyahBlocksCache[pageNo].forEach(function (block) {
        if (block[0] !== "ayah") return;
        // per-segment expansion matching the lines branch (see getPageWordAyahList)
        block[4].forEach(function (pair, wi) {
          for (var si = 0; si < pair[0].split(" ").length; si++) ords.push(block[6] + wi);
        });
      });
    }
    if (ords.length) pageWordOrdinalCache[pageNo] = ords;
    return ords;
  }

  function wireAudioBar() {
    var bar = document.getElementById("audioBar");
    document.getElementById("audioBarToggle").addEventListener("click", function () {
      bar.classList.toggle("open");
      // fields follow the current reading position each time the panel is opened (unless a
      // range is already playing — don't yank the controls out from under it)
      if (bar.classList.contains("open") && !Reciter.rangeActive()) syncRangeToReadingPosition();
      syncFixedBarOffsets(); // the expanded panel changes what the reader must pad for
    });
    var cb = document.getElementById("tapPlayToggle");
    cb.addEventListener("change", function (e) {
      audioPrefs.tapPlay = e.target.checked;
      saveAudioPrefs();
      if (!audioPrefs.tapPlay) {
        Reciter.stop();
        setPlayingAyah(null);
      }
    });
    var sync = document.getElementById("syncRevealToggle");
    sync.checked = audioPrefs.syncReveal;
    sync.addEventListener("change", function (e) {
      audioPrefs.syncReveal = e.target.checked;
      saveAudioPrefs();
      // turning reveal on mid-playback catches up from the current audio position
      if (audioPrefs.syncReveal && playingAyah) {
        if (karaoke) tickKaraoke(Reciter._el());
        else beginKaraoke(playingAyah);
      }
    });
    var scroll = document.getElementById("autoScrollToggle");
    scroll.checked = audioPrefs.autoScroll;
    scroll.addEventListener("change", function (e) {
      audioPrefs.autoScroll = e.target.checked;
      saveAudioPrefs();
    });
    applyTapPlayUI();
    wireRangeControls();
  }

  // point the range fields at what's currently open: the active ayah (focus in Bacaan mode,
  // or the last revealed word at cursor - 1 when cursor > 0, or the page's first ayah when
  // nothing is revealed yet) through the last ayah of that same surah on this page —
  // "play what I'm reading", not a stale persisted page or the next ayah past a revealed ayah
  function syncRangeToReadingPosition() {
    var ayahList = getActiveWordAyahList();
    if (!ayahList.length) return;
    var idx = 0;
    var focus = kegiatanMode === "bacaan" ? normalizedFocus() : null;
    if (focus) {
      idx = Math.min(Math.min(focus.start, focus.end), ayahList.length - 1);
    } else {
      var cursor = getActiveCursor();
      idx = cursor > 0 ? Math.min(cursor - 1, ayahList.length - 1) : 0;
    }
    var pair = ayahList[idx];
    var surah = pair[0], from = pair[1], to = from;
    if (isSurahMode()) {
      to = SURAH_META[surah - 1] ? SURAH_META[surah - 1][5] : from;
    } else {
      for (var i = ayahList.length - 1; i >= 0; i--) {
        if (ayahList[i][0] === surah) { to = ayahList[i][1]; break; }
      }
    }
    audioPrefs.surah = surah;
    audioPrefs.from = from;
    audioPrefs.to = to;
    saveAudioPrefs();
    refreshRangeControls();
  }

  function rangeStatus(text) {
    document.getElementById("rangeStatus").textContent = text;
  }

  // reassigned by wireRangeControls once the controls exist — syncRangeToReadingPosition
  // calls it through this indirection
  var refreshRangeControls = function () { };
  // true between a ▶ click and its (possibly navigation-delayed) start — suppresses the
  // updateStatus field re-sync so it can't rewrite the range the user just asked for
  var rangeStartPending = false;
  // one-shot page guard for manual #rangeSurah picks: prevents updateStatus from overwriting
  // the chosen surah back to the page's first surah on multi-surah pages (upstream issue #38)
  var suppressRangeSyncForPage = 0;

  function wireRangeControls() {
    var surahSel = document.getElementById("rangeSurah");
    var fromInput = document.getElementById("rangeFrom");
    var toInput = document.getElementById("rangeTo");
    var repeatSel = document.getElementById("rangeRepeat");
    var repeatModeSel = document.getElementById("rangeRepeatMode");
    var speedSel = document.getElementById("rangeSpeed");

    SURAH_META.forEach(function (s) {
      var opt = document.createElement("option");
      opt.value = String(s[0]);
      opt.textContent = s[0] + ". " + s[2];
      surahSel.appendChild(opt);
    });
    for (var r = 1; r <= RANGE_REPEAT_MAX; r++) {
      repeatSel.appendChild(new Option(String(r), String(r)));
    }
    repeatModeSel.appendChild(new Option("per ayat", "ayah"));
    repeatModeSel.appendChild(new Option("rentang", "range"));
    [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].forEach(function (sp) {
      speedSel.appendChild(new Option(String(sp) + "×", String(sp)));
    });

    // clamp helper — from/to must stay within the chosen surah's ayah count, from <= to
    function clampRange() {
      var count = SURAH_META[audioPrefs.surah - 1][5];
      audioPrefs.from = Math.min(Math.max(1, audioPrefs.from), count);
      audioPrefs.to = Math.min(Math.max(audioPrefs.from, audioPrefs.to), count);
      fromInput.max = String(count);
      toInput.max = String(count);
      fromInput.value = String(audioPrefs.from);
      toInput.value = String(audioPrefs.to);
    }

    surahSel.addEventListener("change", function () {
      audioPrefs.surah = parseInt(surahSel.value, 10) || 1;
      // a fresh surah pick means the whole surah, not a clamped leftover from the last one
      audioPrefs.from = 1;
      audioPrefs.to = SURAH_META[audioPrefs.surah - 1][5];
      clampRange();
      saveAudioPrefs();
      // the reader follows the pick — the panel and the page must tell the same story
      // (guarded: never yank the page out from under a running range, and never overwrite
      // the picked surah back to the page's first surah on multi-surah pages)
      if (!Reciter.rangeActive()) {
        if (isSurahMode()) {
          if (audioPrefs.surah !== currentSurah) {
            suppressRangeSyncForPage = SURAH_META[audioPrefs.surah - 1][6];
            goToSurah(audioPrefs.surah);
          }
        } else {
          var targetPage = SURAH_META[audioPrefs.surah - 1][6];
          if (targetPage !== currentPage) {
            suppressRangeSyncForPage = targetPage;
            goToPage(targetPage);
          }
        }
      }
    });
    fromInput.addEventListener("change", function () {
      audioPrefs.from = parseInt(fromInput.value, 10) || 1;
      clampRange();
      saveAudioPrefs();
    });
    toInput.addEventListener("change", function () {
      audioPrefs.to = parseInt(toInput.value, 10) || audioPrefs.from;
      clampRange();
      saveAudioPrefs();
    });
    repeatSel.addEventListener("change", function () {
      audioPrefs.repeat = parseInt(repeatSel.value, 10) || 1;
      saveAudioPrefs();
    });
    repeatModeSel.addEventListener("change", function () {
      audioPrefs.repeatMode = repeatModeSel.value === "range" ? "range" : "ayah";
      saveAudioPrefs();
    });
    speedSel.addEventListener("change", function () {
      audioPrefs.speed = parseFloat(speedSel.value) || 1;
      Reciter.setSpeed(audioPrefs.speed);
      saveAudioPrefs();
    });

    refreshRangeControls = function () {
      surahSel.value = String(audioPrefs.surah);
      repeatSel.value = String(audioPrefs.repeat);
      repeatModeSel.value = audioPrefs.repeatMode;
      speedSel.value = String(audioPrefs.speed);
      clampRange();
    };
    refreshRangeControls();
    Reciter.setSpeed(audioPrefs.speed);

    document.getElementById("rangePlay").addEventListener("click", function () {
      // gapless playback can take a second or two before the first sound — an impatient
      // second ▶ used to spawn a fresh queue that re-seeked the shared element to the
      // ayah's start, so the opening audibly played twice. ▶ is idempotent now: running
      // range = no-op, paused range = resume. Stop first to restart.
      if (Reciter.rangeActive()) {
        if (Reciter.rangePaused()) Reciter.resumeRange();
        return;
      }
      // capture the fields NOW: the navigation below re-renders, whose updateStatus would
      // otherwise re-sync audioPrefs to the reading position AFTER the user set them but
      // BEFORE start() consumes them — the range used to silently become something else
      // (set 6-11, heard 8-14)
      var surah = audioPrefs.surah, from = audioPrefs.from, to = audioPrefs.to, repeat = audioPrefs.repeat, mode = audioPrefs.repeatMode;
      rangeStartPending = true;
      function start() {
        rangeStartPending = false;
        Reciter.startRange(surah, from, to, repeat, mode,
          function (ayah, rep) {
            setPlayingAyah([surah, ayah]);
            if (audioPrefs.autoScroll) {
              if (isSurahMode()) {
                if (surah !== currentSurah) {
                  goToSurah(surah);
                }
                ensureSurahLoadedUpToAyah(surah, ayah).then(function () {
                  if (isSurahMode() && currentSurah === surah) {
                    applyPlayingHighlight();
                    beginKaraoke([surah, ayah]);
                    scrollPlayingAyahIntoView();
                  }
                });
              } else {
                // the recitation crossing onto another page takes the reader along — the
                // render chain (afterPageRender) picks up highlight, karaoke and centering
                var page = ayahJumpAvailable ? AYAH_PAGE[surah - 1][ayah - 1] : 0;
                if (page && page !== currentPage) goToPage(page);
                else scrollPlayingAyahIntoView();
              }
            }
            rangeStatus(surah + ":" + ayah + (mode === "range" ? " · putaran " : " · ulangan ") + rep + "/" + repeat);
          },
          function () {
            setPlayingAyah(null);
            rangeStatus("selesai");
          },
          function () {
            setPlayingAyah(null);
            rangeStatus("audio gagal — berhenti");
            showAudioNotice("Gagal memuat audio");
          });
      }
      if (isSurahMode()) {
        if (surah !== currentSurah) goToSurah(surah);
        ensureSurahLoadedUpToAyah(surah, from).then(function () {
          if (isSurahMode() && currentSurah === surah) start();
          else rangeStartPending = false;
        }).catch(function () { rangeStartPending = false; });
        return;
      }
      // a range whose first ayah isn't on the open page would play invisibly (highlight,
      // karaoke and scroll-follow all key off the CURRENT page) — take the reader there
      // first and start once the page data is in, so the very first ayah syncs too
      var startPage = ayahJumpAvailable ? AYAH_PAGE[surah - 1][from - 1] : 0;
      if (startPage && startPage !== currentPage) {
        goToPage(startPage);
        loadPageLines(startPage).then(function () {
          if (currentPage === startPage) start();
          else rangeStartPending = false; // user navigated elsewhere — un-suppress the re-sync
        }).catch(function () { rangeStartPending = false; });
      } else {
        start();
      }
    });
    document.getElementById("rangePause").addEventListener("click", function () {
      if (Reciter.rangePaused()) { Reciter.resumeRange(); rangeStatus("lanjut…"); }
      else if (Reciter.rangeActive()) { Reciter.pauseRange(); rangeStatus("jeda"); }
    });
    document.getElementById("rangeReplay").addEventListener("click", function () {
      // Mamah-mode: paused mid-ayah, wants to hear that ayah again from the top —
      // re-seeks to the current ayah's start and plays (also fine mid-play)
      if (!Reciter.rangeActive()) return;
      Reciter.replayRangeAyah();
      rangeStatus("mengulang ayat ini…");
    });
    document.getElementById("rangeStop").addEventListener("click", function () {
      Reciter.stop();
      setPlayingAyah(null);
      rangeStatus("");
    });
  }

  // ---------------- tajweed markup parsing (data → colored spans) ----------------
  // Only classes we have a color for become spans (see .tj rules in style.css); anything else
  // the API might introduce (custom-*) keeps its text, uncolored.
  var TAJWEED_RULES = {
    ham_wasl: 1, slnt: 1, laam_shamsiyah: 1,
    madda_normal: 1, madda_permissible: 1, madda_necessary: 1,
    madda_obligatory_monfasel: 1, madda_obligatory_mottasel: 1,
    qalaqah: 1, ikhafa: 1, ikhafa_shafawi: 1, idgham_shafawi: 1,
    idgham_ghunnah: 1, idgham_wo_ghunnah: 1, iqlab: 1, ghunnah: 1
  };

  function escapeHtml(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  // Sisipkan soft hyphen (&shy;) sesuai kaidah pemenggalan kata bahasa Indonesia (EYD/PUEBI)
  // dan <wbr> setelah tanda "/" agar terjemahan per kata mematah dengan benar saat dibatasi lebar kata Arab.
  function hyphenateIndonesianWord(word) {
    if (!word || word.length <= 4) return word;
    var lower = word.toLowerCase();
    var vowels = "aeiou";
    var units = [];
    var i = 0;
    while (i < word.length) {
      var two = lower.slice(i, i + 2);
      if (two === "kh" || two === "ng" || two === "ny" || two === "sy") {
        units.push({ text: word.slice(i, i + 2), type: "C", start: i, end: i + 2 });
        i += 2;
      } else if (two === "ai" || two === "au" || two === "ei" || two === "oi") {
        units.push({ text: word.slice(i, i + 2), type: "V", start: i, end: i + 2 });
        i += 2;
      } else {
        var ch = lower.charAt(i);
        var type = vowels.indexOf(ch) !== -1 ? "V" : "C";
        units.push({ text: word.slice(i, i + 1), type: type, start: i, end: i + 1 });
        i += 1;
      }
    }
    if (units.length < 3) return word;

    var breakPoints = [];
    var onsetClusters = { pr: 1, tr: 1, kr: 1, gr: 1, br: 1, dr: 1, fr: 1, pl: 1, kl: 1, gl: 1, bl: 1, fl: 1, st: 1, sp: 1, sk: 1 };
    var u = 0;
    while (u < units.length - 1) {
      if (units[u].type === "V") {
        if (units[u + 1].type === "V") {
          breakPoints.push(units[u + 1].start);
          u += 1;
          continue;
        }
        var cStart = u + 1;
        var cEnd = cStart;
        while (cEnd < units.length && units[cEnd].type === "C") cEnd++;
        var cCount = cEnd - cStart;
        if (cEnd < units.length) {
          if (cCount === 1) {
            breakPoints.push(units[cStart].start);
          } else if (cCount === 2) {
            breakPoints.push(units[cStart + 1].start);
          } else if (cCount >= 3) {
            var lastTwo = (units[cEnd - 2].text + units[cEnd - 1].text).toLowerCase();
            if (onsetClusters[lastTwo] && cEnd - 2 > cStart) {
              breakPoints.push(units[cEnd - 2].start);
            } else {
              breakPoints.push(units[cStart + 1].start);
            }
          }
          u = cEnd;
          continue;
        }
      }
      u += 1;
    }

    var valid = [];
    for (var b = 0; b < breakPoints.length; b++) {
      var pos = breakPoints[b];
      if (pos >= 2 && (word.length - pos) >= 2) valid.push(pos);
    }
    if (!valid.length) return word;

    var out = "";
    var prev = 0;
    for (var v = 0; v < valid.length; v++) {
      out += word.slice(prev, valid[v]) + "\u00AD";
      prev = valid[v];
    }
    return out + word.slice(prev);
  }

  function formatWordGlossHtml(text) {
    if (!text) return "";
    var escaped = escapeHtml(text);
    return escaped.replace(/&(?:amp|lt|gt);|[A-Za-zÀ-ÖØ-öø-ÿ]+|\//g, function (tok) {
      if (tok === "/") return "/<wbr>";
      if (tok.charAt(0) === "&") return tok;
      return hyphenateIndonesianWord(tok);
    });
  }

  // Tag syntax as the live API sends it (attribute unquoted); "tajweed" is the tag name the
  // newer documented API uses — accept both so a provider-side rename doesn't strip colors.
  var TAJWEED_TAG = /<(rule|tajweed) class=([\w-]+)>|<\/(rule|tajweed)>/g;

  function tajweedToHtml(str) {
    var out = "";
    var stack = []; // emitted class names (null entries = uncolored depth, keeps nesting balanced)
    var pos = 0;
    var m;
    TAJWEED_TAG.lastIndex = 0;
    while ((m = TAJWEED_TAG.exec(str))) {
      if (m.index > pos) out += escapeHtml(str.slice(pos, m.index));
      pos = m.index + m[0].length;
      if (m[3]) {
        if (stack.length && stack.pop()) out += "</span>";
      } else if (TAJWEED_RULES[m[2]]) {
        out += '<span class="tj ' + m[2] + '">';
        stack.push(m[2]);
      } else {
        stack.push(null);
      }
    }
    if (pos < str.length) out += escapeHtml(str.slice(pos));
    while (stack.length) { if (stack.pop()) out += "</span>"; }
    return out;
  }

  // One API word entry can span multiple rendered word segments: a trailing waqf mark is
  // separated by a space in text_uthmani but ZWNJ-joined in the tajweed text. Split the
  // tajweed string at top level (outside tags — the tag syntax itself contains spaces) on
  // spaces/ZWNJ and return per-segment HTML only when the counts line up with the plain
  // segments; null otherwise, so the caller renders the plain text for that entry (a handful
  // of words per page at most, imperceptible).
  function tajweedSegments(tj, segCount) {
    if (!tj) return null;
    var parts = [];
    var depth = 0;
    var cur = "";
    for (var i = 0; i < tj.length; i++) {
      var ch = tj.charAt(i);
      if (ch === "<") {
        var close = tj.indexOf(">", i);
        if (close === -1) return null; // malformed — let the caller fall back
        var tag = tj.slice(i, close + 1);
        i = close;
        if (/^<(rule|tajweed) class=[\w-]+>$/.test(tag)) {
          depth++;
          cur += tag;
        } else if (/^<\/(rule|tajweed)>$/.test(tag)) {
          depth = Math.max(0, depth - 1);
          cur += tag;
        }
        // any other tag is dropped — only tajweedToHtml's own whitelisted spans ever enter HTML
        continue;
      }
      if (depth === 0 && (ch === " " || ch === "\u200c")) {
        parts.push(cur);
        cur = "";
        continue;
      }
      cur += ch;
    }
    parts.push(cur);
    if (parts.length !== segCount) return null;
    return parts.map(tajweedToHtml);
  }

  // ---------------- page data integrity: verse-gap self-heal ----------------
  // The by_page endpoint occasionally drops a verse from a response (see NOTES — the 13-gap
  // scan; GitHub issue #18 was a cached instance of exactly this, missing 69:25 for up to 7
  // days). The lookahead merge only recovers verses that appear in page N+1's list; a verse
  // dropped everywhere is unrecoverable at fetch time and gets cached. So after every load
  // (fresh OR cached), walk the page's verse list in reading order and check it's
  // contiguous: same surah = ayah+1, surah change only from a surah's last ayah to the next
  // surah's ayah 1. The page's FIRST verse is exempt (it may legitimately continue the
  // previous page mid-stream). One forced refetch on a detected gap; if the API itself is
  // currently missing the verse, the retry's response is accepted as-is.
  function versesHaveGap(verses) {
    var seen = Object.create(null);
    var list = [];
    verses.forEach(function (v) {
      var colon = v.verse_key.indexOf(":");
      var pair = [+v.verse_key.slice(0, colon), +v.verse_key.slice(colon + 1)];
      var key = pair[0] + ":" + pair[1];
      if (!seen[key]) { seen[key] = 1; list.push(pair); }
    });
    list.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    for (var i = 1; i < list.length; i++) {
      var prev = list[i - 1], cur = list[i];
      if (prev[0] === cur[0]) {
        if (cur[1] !== prev[1] + 1) return true;
      } else if (cur[0] !== prev[0] + 1 || cur[1] !== 1 || prev[1] !== SURAH_META[prev[0] - 1][5]) {
        return true;
      }
    }
    return false;
  }

  function loadPageWithHeal(pageNo, loader) {
    return loader(pageNo).then(function (verses) {
      if (!versesHaveGap(verses)) return verses;
      return loader(pageNo, true).catch(function () { return verses; });
    });
  }

  // ---------------- live page data: fetched from api.quran.com per page, cached ----------------
  // pageNo -> line array (see page-layout.js), populated once a page finishes loading. Every
  // helper below reads from here instead of a bundled global — the whole mushaf isn't in memory
  // at once, only pages actually visited.
  var pageLinesCache = Object.create(null);
  var pageLoadPromises = Object.create(null); // pageNo -> in-flight promise, dedupes concurrent loads

  function loadPageLines(pageNo) {
    if (pageLinesCache[pageNo]) return Promise.resolve(pageLinesCache[pageNo]);
    if (pageLoadPromises[pageNo]) return pageLoadPromises[pageNo];
    var promise = loadPageWithHeal(pageNo, QuranApi.loadPage).then(function (verses) {
      var lines = PageLayout.buildPageLines(pageNo, verses, SURAH_META);
      pageLinesCache[pageNo] = lines;
      delete pageLoadPromises[pageNo];
      return lines;
    }).catch(function (err) {
      delete pageLoadPromises[pageNo];
      throw err;
    });
    pageLoadPromises[pageNo] = promise;
    return promise;
  }

  // Same page, grouped by ayah with translations — for the "ayah" view mode. Shares the same
  // underlying fetch/cache as loadPageLines (both views read the translated response), so
  // switching modes mid-page is instant; only the transform differs.
  var pageAyahBlocksCache = Object.create(null);
  var pageAyahBlockLoadPromises = Object.create(null);

  function loadPageAyahBlocks(pageNo) {
    if (pageAyahBlocksCache[pageNo]) return Promise.resolve(pageAyahBlocksCache[pageNo]);
    if (pageAyahBlockLoadPromises[pageNo]) return pageAyahBlockLoadPromises[pageNo];
    var promise = loadPageWithHeal(pageNo, QuranApi.loadPage).then(function (verses) {
      var blocks = PageLayout.buildAyahBlocks(pageNo, verses, SURAH_META);
      pageAyahBlocksCache[pageNo] = blocks;
      delete pageAyahBlockLoadPromises[pageNo];
      return blocks;
    }).catch(function (err) {
      delete pageAyahBlockLoadPromises[pageNo];
      throw err;
    });
    pageAyahBlockLoadPromises[pageNo] = promise;
    return promise;
  }

  // ---------------- page helpers ----------------
  // Both the mushaf-mode and ayah-mode fetches return the same underlying words for a given
  // page in the same reading order (translations/word_fields are additive — they don't change
  // which verses/words come back or their order), so one reveal cursor works across both view
  // modes and this can source its word list from whichever of the two page caches happens to
  // already be loaded, preferring pageLinesCache since it was the original.
  function getPageWordAyahList(pageNo) {
    if (pageWordAyahCache[pageNo]) return pageWordAyahCache[pageNo];
    var list = [];
    if (pageLinesCache[pageNo]) {
      pageLinesCache[pageNo].forEach(function (line) {
        if (line[0] === "t") {
          line[1].forEach(function (run) {
            var surah = run[0], ayah = run[1];
            run[3].forEach(function (wordEntry) {
              for (var i = 0; i < wordEntry.split(" ").length; i++) list.push([surah, ayah]);
            });
          });
        }
      });
    } else if (pageAyahBlocksCache[pageNo]) {
      pageAyahBlocksCache[pageNo].forEach(function (block) {
        if (block[0] !== "ayah") return;
        // per-SEGMENT expansion, exactly like the lines branch above — the two branches
        // must produce IDENTICAL lists: the reveal cursor and data-idx are page-wide and
        // shared across view modes, and a page first loaded in ayah view used to build a
        // shorter (per-entry) list that silently misaligned everything after a mode switch
        block[4].forEach(function (pair) {
          for (var i = 0; i < pair[0].split(" ").length; i++) list.push([block[1], block[2]]);
        });
      });
    } else {
      return []; // neither loaded yet — caller should retry after its load resolves
    }
    pageWordAyahCache[pageNo] = list;
    return list;
  }

  function countPageWords(pageNo) {
    if (pageWordCountCache[pageNo] !== undefined) return pageWordCountCache[pageNo];
    var total = getPageWordAyahList(pageNo).length;
    if (total) pageWordCountCache[pageNo] = total; // don't cache 0 from a not-yet-loaded page
    return total;
  }

  function pageSurahNumbers(pageNo) {
    var nums = [];
    if (pageLinesCache[pageNo]) {
      pageLinesCache[pageNo].forEach(function (line) {
        if (line[0] === "h") {
          if (nums.indexOf(line[1]) === -1) nums.push(line[1]);
        } else if (line[0] === "t") {
          line[1].forEach(function (run) {
            if (nums.indexOf(run[0]) === -1) nums.push(run[0]);
          });
        }
      });
    } else if (pageAyahBlocksCache[pageNo]) {
      pageAyahBlocksCache[pageNo].forEach(function (block) {
        if ((block[0] === "h" || block[0] === "ayah") && nums.indexOf(block[1]) === -1) {
          nums.push(block[1]);
        }
      });
    }
    return nums;
  }

  // ---------------- active unit helpers (Mushaf/Per Ayat page vs Per Surah) ----------------
  function getSurahPageBounds(surahNo) {
    if (typeof AYAH_PAGE !== "undefined" && AYAH_PAGE[surahNo - 1] && AYAH_PAGE[surahNo - 1].length) {
      var row = AYAH_PAGE[surahNo - 1];
      return { startPage: row[0], endPage: row[row.length - 1] };
    }
    var meta = SURAH_META[surahNo - 1];
    var start = meta ? meta[6] : 1;
    var nextMeta = SURAH_META[surahNo];
    var end = nextMeta ? Math.max(start, nextMeta[6]) : TOTAL_PAGES;
    return { startPage: start, endPage: end };
  }

  function ayahPageOrCurrent(surah, ayah) {
    if (typeof AYAH_PAGE !== "undefined" && AYAH_PAGE[surah - 1] && AYAH_PAGE[surah - 1][ayah - 1]) {
      return AYAH_PAGE[surah - 1][ayah - 1];
    }
    return currentPage || 1;
  }

  function getActiveWordAyahList() {
    if (isSurahMode()) {
      var st = surahViewState[currentSurah];
      return st ? st.wordAyahList : [];
    }
    return getPageWordAyahList(currentPage);
  }

  function getActiveWordOrdinals() {
    if (isSurahMode()) {
      var st = surahViewState[currentSurah];
      return st ? st.wordOrdinals : [];
    }
    return getPageWordOrdinals(currentPage);
  }

  function countActiveWords() {
    return isSurahMode() ? getActiveWordAyahList().length : countPageWords(currentPage);
  }

  function getActiveCursor() {
    return isSurahMode() ? (surahCursor[currentSurah] || 0) : (pageCursor[currentPage] || 0);
  }

  function setActiveCursor(val) {
    if (isSurahMode()) surahCursor[currentSurah] = val;
    else pageCursor[currentPage] = val;
  }

  function getActiveAyahPair() {
    var list = getActiveWordAyahList();
    if (!list.length) return null;
    var idx = 0;
    if (kegiatanMode === "bacaan") {
      var f = normalizedFocus();
      if (f) idx = Math.min(Math.min(f.start, f.end), list.length - 1);
    } else {
      var cur = getActiveCursor();
      if (cur > 0) idx = Math.min(cur - 1, list.length - 1);
    }
    return list[idx] || null;
  }

  function rerenderCurrentView(skipScrollReset, skipScrollToView) {
    if (isSurahMode()) renderSurah(currentSurah, skipScrollReset, skipScrollToView);
    else if (currentPage >= 1 && currentPage <= TOTAL_PAGES) renderPage(currentPage, skipScrollReset, skipScrollToView);
  }

  function getSurahState(surahNo) {
    if (!surahViewState[surahNo]) {
      var bounds = getSurahPageBounds(surahNo);
      surahViewState[surahNo] = {
        surahNo: surahNo,
        startPage: bounds.startPage,
        endPage: bounds.endPage,
        loadedUpToPage: bounds.startPage - 1,
        blocks: [],
        wordAyahList: [],
        wordOrdinals: [],
        loadingPromise: null,
        done: false
      };
    }
    return surahViewState[surahNo];
  }

  // Fetch pages [fromPage..toPage] with bounded concurrency (4) so long surahs load fast
  // without hammering the API, then merge into the surah's accumulated ayah blocks.
  function loadSurahPagesUpTo(surahNo, targetEndPage) {
    var st = getSurahState(surahNo);
    var cappedTarget = Math.min(st.endPage, targetEndPage);
    if (st.loadedUpToPage >= cappedTarget) {
      return Promise.resolve({ mergedLastAyah: null, appendedBlocks: [] });
    }
    if (st.loadingPromise) {
      return st.loadingPromise.then(function () {
        if (st.loadedUpToPage >= cappedTarget) return { mergedLastAyah: null, appendedBlocks: [] };
        return loadSurahPagesUpTo(surahNo, cappedTarget);
      });
    }

    var fromPage = st.loadedUpToPage + 1;
    var pagesToLoad = [];
    for (var p = fromPage; p <= cappedTarget; p++) pagesToLoad.push(p);

    var useQcf = qcfFontActive() && !!window.QcfFont;
    var results = new Array(pagesToLoad.length);
    var cursorIdx = 0;
    var concurrency = Math.min(4, pagesToLoad.length);

    function worker() {
      if (cursorIdx >= pagesToLoad.length) return Promise.resolve();
      var myIdx = cursorIdx++;
      var pageNo = pagesToLoad[myIdx];
      var fontP = (useQcf && !window.QcfFont.isLoaded(pageNo))
        ? window.QcfFont.load(pageNo).catch(function () { return null; })
        : Promise.resolve();
      return Promise.all([loadPageWithHeal(pageNo, QuranApi.loadPage), fontP]).then(function (pair) {
        results[myIdx] = { pageNo: pageNo, verses: pair[0] };
        return worker();
      });
    }

    var workers = [];
    for (var w = 0; w < concurrency; w++) workers.push(worker());

    var promise = Promise.all(workers).then(function () {
      var isFirstBatch = st.blocks.length === 0;
      var newBlocks = PageLayout.buildSurahAyahBlocks(surahNo, results, SURAH_META, isFirstBatch);
      var mergedLastAyah = null;
      var appendedBlocks = [];

      newBlocks.forEach(function (blk) {
        if (blk[0] === "ayah" && st.blocks.length > 0) {
          var prev = st.blocks[st.blocks.length - 1];
          if (prev[0] === "ayah" && prev[1] === blk[1] && prev[2] === blk[2]) {
            var baseStartIdx = st.wordAyahList.length;
            var addedWords = blk[4];
            for (var i = 0; i < addedWords.length; i++) {
              prev[4].push(addedWords[i]);
              var segs = addedWords[i][0].split(" ").length;
              var ord = prev[6] + prev[4].length - 1;
              for (var s = 0; s < segs; s++) {
                st.wordAyahList.push([prev[1], prev[2]]);
                st.wordOrdinals.push(ord);
              }
            }
            if (!prev[5] && blk[5]) prev[5] = blk[5];
            if (blk[3]) prev[3] = true;
            // Compute the starting wordIndex of the merged ayah block
            var totalSegsInPrev = 0;
            for (var pi = 0; pi < prev[4].length; pi++) totalSegsInPrev += prev[4][pi][0].split(" ").length;
            mergedLastAyah = { block: prev, startWordIdx: st.wordAyahList.length - totalSegsInPrev };
            return;
          }
        }
        var blockStartIdx = st.wordAyahList.length;
        st.blocks.push(blk);
        if (blk[0] === "ayah") {
          blk[4].forEach(function (pair, wi) {
            var segs = pair[0].split(" ").length;
            var ord = blk[6] + wi;
            for (var s = 0; s < segs; s++) {
              st.wordAyahList.push([blk[1], blk[2]]);
              st.wordOrdinals.push(ord);
            }
          });
        }
        appendedBlocks.push({ block: blk, startWordIdx: blockStartIdx });
      });

      st.loadedUpToPage = cappedTarget;
      st.done = st.loadedUpToPage >= st.endPage;
      st.loadingPromise = null;
      return { mergedLastAyah: mergedLastAyah, appendedBlocks: appendedBlocks };
    }).catch(function (err) {
      st.loadingPromise = null;
      throw err;
    });

    st.loadingPromise = promise;
    return promise;
  }

  // ---------------- sidebar ----------------
  // transliteration folding — strips separators (incl. alquran.cloud's curly apostrophes,
  // "Al-A’raf"), collapses doubled vowels ("Al-A'raaf" → "alaraf") and merges e→i, o→u
  // ("Yaseen" → "yasin"). Both the dataset string and the query fold, so the aggressive
  // normalization stays symmetric and safe.
  function foldLatin(s) {
    return s.toLowerCase().replace(/[\s\-\u2018\u2019']/g, "")
      .replace(/([aeiou])\1+/g, "$1").replace(/e/g, "i").replace(/o/g, "u");
  }

  function renderSidebar() {
    var container = document.getElementById("surahList");
    container.innerHTML = "";
    SURAH_META.forEach(function (s) {
      var number = s[0], nameAr = s[1].replace(/^سُورَةُ\s+/, ""), nameEn = s[2], nameTranslation = s[3], isMeccan = s[4], ayahCount = s[5], firstPage = s[6];
      var item = document.createElement("div");
      item.className = "surah-item";
      item.dataset.number = number;
      item.dataset.search = (number + " " + s[1] + " " + nameEn + " " + nameTranslation).toLowerCase();
      // pre-folded matching form — see foldLatin
      item.dataset.searchAlt = foldLatin(item.dataset.search);
      // folded LATIN NAME ONLY (no number/Arabic prefix) — the exact-match rank below
      // compares against this, since alt still starts with "7سورة…"
      item.dataset.searchName = foldLatin(nameEn);
      item.innerHTML =
        '<div class="surah-num">' + number + '</div>' +
        '<div class="surah-info">' +
        '<div class="name-ar">' + nameAr + '</div>' +
        '<div class="name-lat">' +
        '<span>' + nameEn + '</span>' +
        '<span class="badge">' + (isMeccan ? "Makkiyah" : "Madaniyah") + '</span>' +
        '</div>' +
        '</div>' +
        '<button class="surah-go" type="button" title="Langsung ke ayat 1">Go</button>';
      item.addEventListener("click", function () {
        // a row tap only PINS the ayah-jump target — navigation is Go (ayat 1) or ➔ (typed
        // ayat), so the sidebar stays open for the ayat to be chosen
        ayahJumpPinned = number;
        refreshAyahJumpTarget();
      });
      // Go = straight to ayat 1 with the full jump treatment (reveal-through + scroll +
      // flash)
      item.querySelector(".surah-go").addEventListener("click", function (ev) {
        ev.stopPropagation();
        ayahJumpPinned = null;
        goToAyah(number, 1, firstPage);
        if (isOverlaySidebarMode()) shell.classList.add("collapsed");
      });
      container.appendChild(item);
    });
  }

  document.getElementById("surahSearch").addEventListener("input", function (e) {
    var q = e.target.value.trim().toLowerCase();
    var qFold = foldLatin(q);
    // trailing-letter variants — the dataset's "al-baqara"/"al-kahf"-style names vs the
    // "baqarah"/"kahfi" spellings users actually type
    var variants = [qFold];
    if (/[hi]$/.test(qFold) && qFold.length > 2) variants.push(qFold.slice(0, -1));
    var hits = [], exacts = [];
    document.querySelectorAll("#surahList .surah-item").forEach(function (el) {
      var alt = el.dataset.searchAlt;
      var hit = el.dataset.search.indexOf(q) !== -1 ||
        (qFold && alt.indexOf(qFold) !== -1) ||
        variants.slice(1).some(function (v) { return alt.indexOf(v) !== -1; });
      if (!hit) { el.style.display = "none"; return; }
      hits.push(el);
      // "annas" must land on An-Nas, not the substring-earlier An-Nasr — an exact folded
      // name match outranks substring ones whenever any exist
      if (variants.indexOf(el.dataset.searchName) !== -1) exacts.push(el);
    });
    var winners = exacts.length ? exacts : hits;
    document.querySelectorAll("#surahList .surah-item").forEach(function (el) { el.style.display = "none"; });
    winners.forEach(function (el) { el.style.display = "flex"; });
    ayahJumpPinned = null; // typing re-filters — the pin gives way to the match again
    if (navPanelMode === "multicek" && typeof renderMultiCekList === "function") {
      renderMultiCekList();
    }
    refreshAyahJumpTarget();
  });

  // ---------------- jump to a specific ayah (the sidebar's "Ayat ke-" row) ----------------
  // The jump target is the FIRST surah surviving the search filter (so "baqara" + 100
  // = Al-Baqarah:100); with an empty search it's the surah open on the current page (the
  // .active list item — works in both view modes, unlike the page caches). A filter that
  // matches nothing deliberately yields NO target: silently retargeting to the active
  // surah would jump somewhere the user didn't ask for. The static AYAH_PAGE table
  // (ayah-page.js, generated by build/build_ayah_page.js) resolves surah:ayah → page; the
  // jump itself follows goToBookmark's reveal-through semantics and adds a scroll-to +
  // brief gold flash on the target ayah.
  var ayahJumpAvailable = typeof AYAH_PAGE !== "undefined";
  if (!ayahJumpAvailable) document.getElementById("ayahJumpRow").style.display = "none";
  var ayahJumpPinned = null; // surah picked by tapping its row — overrides filter/active

  function ayahJumpTargetSurah() {
    if (ayahJumpPinned) return ayahJumpPinned;
    var listSel = navPanelMode === "multicek" ? "#multiCekList .surah-item" : "#surahList .surah-item";
    // empty search → the surah open on the page (not "first list item": an unfiltered
    // list always starts at Al-Fatihah, which made the label show 1. Al-Faatihah while
    // reading Al-A'raaf — exactly the stale-target report)
    var q = document.getElementById("surahSearch").value.trim();
    if (!q) {
      var active = document.querySelector("#surahList .surah-item.active");
      return active ? +active.dataset.number : null;
    }
    var first = null;
    document.querySelectorAll(listSel).forEach(function (el) {
      if (el.style.display !== "none" && first === null) first = +el.dataset.number;
    });
    return first; // null when the filter matches nothing — no silent wrong target
  }

  function refreshAyahJumpTarget() {
    if (!ayahJumpAvailable) return;
    var s = ayahJumpTargetSurah();
    document.getElementById("ayahJumpTarget").textContent =
      s ? SURAH_META[s - 1][0] + ". " + SURAH_META[s - 1][2] : "";
  }

  function jumpToTypedAyah() {
    if (!ayahJumpAvailable) return;
    var s = ayahJumpTargetSurah();
    var a = parseInt(document.getElementById("ayahJumpInput").value, 10);
    if (!s || !a || a < 1) return;
    if (a > SURAH_META[s - 1][5]) a = SURAH_META[s - 1][5]; // clamp to the surah's last ayah
    ayahJumpPinned = null; // the jump consumed the pin
    goToAyah(s, a, AYAH_PAGE[s - 1][a - 1]);
  }

  document.getElementById("ayahJumpBtn").addEventListener("click", jumpToTypedAyah);
  document.getElementById("ayahJumpInput").addEventListener("keydown", function (e) {
    if (e.key === "Enter") jumpToTypedAyah();
  });

  function goToAyah(surah, ayah, page) {
    if (isSurahMode()) {
      goToSurahAyah(surah, ayah);
      if (isOverlaySidebarMode()) shell.classList.add("collapsed");
      return;
    }
    goToPage(page);
    loadPageLines(page).then(function () {
      if (currentPage !== page) return; // user navigated elsewhere before this resolved
      var ayahList = getPageWordAyahList(page);
      var lastIdx = -1;
      for (var i = 0; i < ayahList.length; i++) {
        if (ayahList[i][0] === surah && ayahList[i][1] === ayah) lastIdx = i;
      }
      if (lastIdx === -1) return;
      pageCursor[page] = lastIdx + 1;
      renderPage(page, true);
      flashAyah(surah, ayah);
    });
    if (isOverlaySidebarMode()) shell.classList.add("collapsed");
  }

  // gold wash on the target ayah's spans (mushaf mode) or block (ayah mode) + center it —
  // same span-finding logic as applyPlayingHighlight
  function flashAyah(surah, ayah) {
    var container = document.getElementById("mushafPage");
    var block = container.querySelector('.ayah-block[data-surah="' + surah + '"][data-ayah="' + ayah + '"]');
    var first = null;
    if (block) {
      block.classList.add("flash");
      first = block;
    } else {
      var list = getPageWordAyahList(currentPage);
      var lo = -1, hi = -1;
      for (var i = 0; i < list.length; i++) {
        if (list[i][0] === surah && list[i][1] === ayah) { if (lo < 0) lo = i; hi = i; }
      }
      container.querySelectorAll(".word, .num, .sajda-tag").forEach(function (el) {
        var idx = +el.dataset.idx;
        if (idx >= lo && idx <= hi) { el.classList.add("flash"); if (!first) first = el; }
      });
    }
    if (first) first.scrollIntoView({ block: "center" });
    setTimeout(function () {
      container.querySelectorAll(".flash").forEach(function (el) { el.classList.remove("flash"); });
    }, 1600);
  }

  function highlightActiveSurah(surahNumber) {
    document.querySelectorAll(".surah-item").forEach(function (el) {
      el.classList.toggle("active", +el.dataset.number === surahNumber);
    });
    refreshAyahJumpTarget(); // empty-search target follows the open page
  }

  // ---------------- sidebar modes: Multi-Tab (Surah / Markah / Riwayat / Catatan) & Multi-Cek ----------------
  var activeSidebarTab = "surah";
  var activeNoteFilter = "all"; // "all" | "ayah" | "word"
  var MULTI_CEK_SORT_KEY = "mushafHifzMultiCekSort";
  var MULTI_CEK_SURAH_DIR_KEY = "mushafHifzMultiCekSurahDir";
  var MULTI_CEK_TIME_DIR_KEY = "mushafHifzMultiCekTimeDir";
  var multiCekSort = (function () {
    try {
      return localStorage.getItem(MULTI_CEK_SORT_KEY) === "time" ? "time" : "surah";
    } catch (e) {
      return "surah";
    }
  })();
  var multiCekSurahDir = (function () {
    try {
      return localStorage.getItem(MULTI_CEK_SURAH_DIR_KEY) === "desc" ? "desc" : "asc";
    } catch (e) {
      return "asc";
    }
  })();
  var multiCekTimeDir = (function () {
    try {
      return localStorage.getItem(MULTI_CEK_TIME_DIR_KEY) === "asc" ? "asc" : "desc";
    } catch (e) {
      return "desc";
    }
  })();

  function applyMultiCekSortUI() {
    var surahBtn = document.getElementById("sortSurahBtn");
    var timeBtn = document.getElementById("sortTimeBtn");
    if (surahBtn) {
      surahBtn.classList.toggle("active", multiCekSort === "surah");
      var sArrow = surahBtn.querySelector(".sort-arrow");
      var sText = surahBtn.querySelector(".sort-text");
      if (sArrow) sArrow.textContent = multiCekSurahDir === "desc" ? "↓" : "↑";
      if (sText) sText.textContent = multiCekSurahDir === "desc" ? "Z-A" : "A-Z";
      surahBtn.title = multiCekSurahDir === "desc" ? "Urut surat: 114–1 (klik untuk 1–114)" : "Urut surat: 1–114 (klik untuk 114–1)";
    }
    if (timeBtn) {
      timeBtn.classList.toggle("active", multiCekSort === "time");
      var tArrow = timeBtn.querySelector(".sort-arrow");
      if (tArrow) tArrow.textContent = multiCekTimeDir === "desc" ? "↓" : "↑";
      timeBtn.title = multiCekTimeDir === "desc" ? "Urut waktu: terbaru dulu (klik untuk terlama dulu)" : "Urut waktu: terlama dulu (klik untuk terbaru dulu)";
    }
  }

  document.getElementById("tabSurah").addEventListener("click", function () { switchSidebarTab("surah"); });
  document.getElementById("tabBookmarks").addEventListener("click", function () { switchSidebarTab("bookmarks"); });
  document.getElementById("tabHistory").addEventListener("click", function () { switchSidebarTab("history"); });
  document.getElementById("tabNotes").addEventListener("click", function () { switchSidebarTab("notes"); });

  document.getElementById("markahSearch").addEventListener("input", function () { renderBookmarkList(); });
  document.getElementById("historySearch").addEventListener("input", function () { renderHistoryList(); });
  document.getElementById("noteSearch").addEventListener("input", function () { renderNoteList(); });
  document.querySelectorAll("#noteFilterChips .filter-chip").forEach(function (btn) {
    btn.addEventListener("click", function () {
      activeNoteFilter = btn.dataset.filter || "all";
      document.querySelectorAll("#noteFilterChips .filter-chip").forEach(function (b) {
        b.classList.toggle("active", b === btn);
      });
      renderNoteList();
    });
  });

  ["chkFilterMarkah", "chkFilterRiwayat", "chkFilterCatatan"].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener("change", function () { renderMultiCekList(); });
  });

  document.querySelectorAll("#multiCekSort .sort-icon-btn").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var target = btn.dataset.sort === "time" ? "time" : "surah";
      if (multiCekSort === target) {
        if (target === "surah") {
          multiCekSurahDir = multiCekSurahDir === "asc" ? "desc" : "asc";
          try { localStorage.setItem(MULTI_CEK_SURAH_DIR_KEY, multiCekSurahDir); } catch (e) {}
        } else {
          multiCekTimeDir = multiCekTimeDir === "asc" ? "desc" : "asc";
          try { localStorage.setItem(MULTI_CEK_TIME_DIR_KEY, multiCekTimeDir); } catch (e) {}
        }
      } else {
        multiCekSort = target;
        try { localStorage.setItem(MULTI_CEK_SORT_KEY, multiCekSort); } catch (e) {}
      }
      applyMultiCekSortUI();
      renderMultiCekList();
    });
  });
  applyMultiCekSortUI();

  function applySidebarModeUI() {
    var isMultiCek = navPanelMode === "multicek";
    var tabsEl = document.getElementById("sidebarTabs");
    var cekFiltersEl = document.getElementById("multiCekFilters");
    var surahSearchEl = document.getElementById("surahSearch");
    var surahListEl = document.getElementById("surahList");
    var multiCekListEl = document.getElementById("multiCekList");

    if (tabsEl) tabsEl.style.display = isMultiCek ? "none" : "flex";
    if (cekFiltersEl) cekFiltersEl.style.display = isMultiCek ? "flex" : "none";

    if (isMultiCek) {
      surahSearchEl.style.display = "";
      surahSearchEl.placeholder = "Cari surah, markah, catatan…";
      document.getElementById("ayahJumpRow").style.display = ayahJumpAvailable ? "" : "none";
      document.getElementById("markahSearch").style.display = "none";
      document.getElementById("historySearch").style.display = "none";
      document.getElementById("noteSearch").style.display = "none";
      document.getElementById("noteFilterChips").style.display = "none";
      surahListEl.style.display = "none";
      document.getElementById("bookmarkList").style.display = "none";
      document.getElementById("historyList").style.display = "none";
      document.getElementById("noteList").style.display = "none";
      multiCekListEl.style.display = "block";
      renderMultiCekList();
    } else {
      surahSearchEl.placeholder = "Cari surah… (nama, nomor)";
      multiCekListEl.style.display = "none";
      switchSidebarTab(activeSidebarTab);
    }
  }

  function switchSidebarTab(tab) {
    activeSidebarTab = tab;
    if (navPanelMode === "multicek") return;
    var isSurah = tab === "surah";
    var isBm = tab === "bookmarks";
    var isHist = tab === "history";
    var isNote = tab === "notes";

    document.getElementById("tabSurah").classList.toggle("active", isSurah);
    document.getElementById("tabBookmarks").classList.toggle("active", isBm);
    document.getElementById("tabHistory").classList.toggle("active", isHist);
    document.getElementById("tabNotes").classList.toggle("active", isNote);

    document.getElementById("surahSearch").style.display = isSurah ? "" : "none";
    document.getElementById("ayahJumpRow").style.display = isSurah && ayahJumpAvailable ? "" : "none";
    document.getElementById("markahSearch").style.display = isBm ? "" : "none";
    document.getElementById("historySearch").style.display = isHist ? "" : "none";
    document.getElementById("noteSearch").style.display = isNote ? "" : "none";
    document.getElementById("noteFilterChips").style.display = isNote ? "flex" : "none";

    document.getElementById("surahList").style.display = isSurah ? "" : "none";
    document.getElementById("bookmarkList").style.display = isBm ? "block" : "none";
    document.getElementById("historyList").style.display = isHist ? "block" : "none";
    document.getElementById("noteList").style.display = isNote ? "block" : "none";
  }

  // ---------------- bookmarks — per-ayah, saved to this device/browser only, via localStorage ----------------
  var BOOKMARKS_KEY = "mushafHifzBookmarks";
  var V_1_1 = "v1.1";

  function loadBookmarks() {
    try {
      let bookmarksKey = BOOKMARKS_KEY + "-" + V_1_1;
      let raw = localStorage.getItem(bookmarksKey);
      var arr;
      if (raw) {
        arr = loadBookmarksV_1_1(raw);
      } else {
        arr = JSON.parse(localStorage.getItem(BOOKMARKS_KEY) || "[]");
      }
      if (!Array.isArray(arr)) return [];
      return arr.filter(function (b) {
        return b && Number.isInteger(b.surah) && Number.isInteger(b.ayah) && Number.isInteger(b.page) &&
          b.surah >= 1 && b.surah <= 114 && b.page >= 1 && b.page <= TOTAL_PAGES;
      });
    } catch (e) {
      return [];
    }
  }

  function loadBookmarksV_1_1(raw) {
    let localBookMarks = JSON.parse(raw);
    return localBookMarks.arr;
  }

  function saveBookmarks() {
    let updatedData = {};
    updatedData.arr = bookmarks;
    updatedData.lastUpdated = Date.now();
    let bookmarksKey = BOOKMARKS_KEY + "-" + V_1_1;
    try { localStorage.setItem(bookmarksKey, JSON.stringify(updatedData)); } catch (e) { /* storage unavailable (private mode/full) — bookmark just won't persist */ }
    window.sinkron_saveSettingsToCloud(bookmarksKey, updatedData);
  }

  var bookmarks = loadBookmarks();

  async function startBookmarkCloudSync(userId) {
    let bookmarksKey = BOOKMARKS_KEY + "-" + V_1_1;
    window.sinkron_startSettingCloudSync(userId, bookmarksKey, loadBookmarksFromCloud);
  }

  window.app_startBookmarkCloudSync = startBookmarkCloudSync;

  async function loadBookmarksFromCloud(cloudBookmarks) {
    let arr = cloudBookmarks.arr;
    if (!Array.isArray(arr)) return [];
    arr.filter(function (b) {
      return b && Number.isInteger(b.surah) && Number.isInteger(b.ayah) && Number.isInteger(b.page) &&
        b.surah >= 1 && b.surah <= 114 && b.page >= 1 && b.page <= TOTAL_PAGES;
    });
    bookmarks = arr;
    renderBookmarkList();
  }

  function findBookmarkIndex(surah, ayah) {
    for (var i = 0; i < bookmarks.length; i++) {
      if (bookmarks[i].surah === surah && bookmarks[i].ayah === ayah) return i;
    }
    return -1;
  }

  function isBookmarked(surah, ayah) { return findBookmarkIndex(surah, ayah) !== -1; }

  function toggleBookmark(surah, ayah, page) {
    var idx = findBookmarkIndex(surah, ayah);
    if (idx === -1) bookmarks.push({ surah: surah, ayah: ayah, page: page, ts: Date.now() });
    else bookmarks.splice(idx, 1);
    bookmarks.sort(function (a, b) { return a.surah - b.surah || a.ayah - b.ayah; });
    saveBookmarks();
    renderBookmarkList();
  }

  // jump to a bookmarked ayah and reveal the page up through it (not hidden/blurred) —
  // same linear reveal-cursor the rest of the app uses, just pre-positioned past this ayah.
  function goToBookmark(bm) {
    if (isSurahMode()) {
      goToSurahAyah(bm.surah, bm.ayah);
      if (isOverlaySidebarMode()) shell.classList.add("collapsed");
      return;
    }
    goToPage(bm.page);
    loadPageLines(bm.page).then(function () {
      if (currentPage !== bm.page) return; // user navigated elsewhere before this resolved
      var ayahList = getPageWordAyahList(bm.page);
      var lastIdx = -1;
      for (var i = 0; i < ayahList.length; i++) {
        if (ayahList[i][0] === bm.surah && ayahList[i][1] === bm.ayah) lastIdx = i;
      }
      if (lastIdx !== -1) {
        pageCursor[bm.page] = lastIdx + 1;
        renderPage(bm.page, true);
      }
    });
    if (isOverlaySidebarMode()) shell.classList.add("collapsed");
  }

  function renderBookmarkList() {
    var countEl = document.getElementById("bookmarkCount");
    if (countEl) countEl.textContent = bookmarks.length ? bookmarks.length : "";
    var container = document.getElementById("bookmarkList");
    if (!container) return;
    if (!bookmarks.length) {
      container.innerHTML = '<div class="bookmark-empty">Belum ada ayat ditandai.<br>Tahan sebuah kata untuk menandai ayatnya.</div>';
      if (navPanelMode === "multicek") renderMultiCekList();
      return;
    }
    var q = (document.getElementById("markahSearch") && document.getElementById("markahSearch").value || "").trim().toLowerCase();
    var qFold = foldLatin(q);
    var filtered = bookmarks.filter(function (bm) {
      if (!q) return true;
      var meta = SURAH_META[bm.surah - 1];
      var hay = (meta[1] + " " + meta[2] + " ayat " + bm.ayah + " hal " + bm.page).toLowerCase();
      return hay.indexOf(q) !== -1 || (qFold && foldLatin(meta[2]).indexOf(qFold) !== -1);
    });
    if (!filtered.length) {
      container.innerHTML = '<div class="bookmark-empty">Tidak ada markah yang cocok.</div>';
      if (navPanelMode === "multicek") renderMultiCekList();
      return;
    }
    container.innerHTML = "";
    var lastSurah = -1;
    filtered.forEach(function (bm) {
      if (bm.surah !== lastSurah) {
        lastSurah = bm.surah;
        var gh = document.createElement("div");
        gh.className = "panel-group-head";
        gh.innerHTML = '<span><span class="pgh-ar">' + SURAH_META[bm.surah - 1][1].replace(/^سُورَةُ\s+/, "") + '</span><span class="pgh-lat">' + SURAH_META[bm.surah - 1][2] + '</span></span>';
        container.appendChild(gh);
      }
      var item = document.createElement("div");
      item.className = "bookmark-item";
      item.innerHTML =
        '<div class="bm-ayah">' + bm.ayah + '</div>' +
        '<div class="bm-info">' +
        '<div class="bm-meta">Ayat ' + bm.ayah + ' · Halaman ' + bm.page + '</div>' +
        '</div>' +
        '<button class="bm-remove" type="button" title="Hapus markah">✕</button>';
      item.addEventListener("click", function (e) {
        if (e.target.closest(".bm-remove")) return;
        goToBookmark(bm);
      });
      item.querySelector(".bm-remove").addEventListener("click", function (e) {
        e.stopPropagation();
        toggleBookmark(bm.surah, bm.ayah, bm.page);
      });
      container.appendChild(item);
    });
    if (navPanelMode === "multicek") renderMultiCekList();
  }

  // ---------------- reading history ("Riwayat") — max 10, < 5 min replaces previous ----------------
  var READING_HISTORY_KEY = "mushafHifzHistory";
  var HISTORY_MAX = 10;
  var HISTORY_DEDUP_MS = 5 * 60 * 1000;

  function loadReadingHistory() {
    try {
      var arr = JSON.parse(localStorage.getItem(READING_HISTORY_KEY) || "[]");
      if (!Array.isArray(arr)) return [];
      return arr.filter(function (h) {
        return h && Number.isInteger(h.surah) && Number.isInteger(h.ayah) && Number.isInteger(h.page) &&
          typeof h.ts === "number" && h.surah >= 1 && h.surah <= 114 && h.page >= 1 && h.page <= TOTAL_PAGES;
      }).slice(0, HISTORY_MAX);
    } catch (e) {
      return [];
    }
  }

  function saveReadingHistory() {
    try { localStorage.setItem(READING_HISTORY_KEY, JSON.stringify(readingHistory)); } catch (e) {}
  }

  var readingHistory = loadReadingHistory();
  var lastRecordedAyahKey = readingHistory.length ? (readingHistory[0].surah + ":" + readingHistory[0].ayah) : null;

  function getCurrentAyahOnPage(pageNo) {
    var list = getPageWordAyahList(pageNo);
    if (!list || !list.length) return null;
    var idx = 0;
    if (kegiatanMode === "bacaan") {
      var focus = typeof normalizedFocus === "function" ? normalizedFocus() : null;
      if (focus && focus.page === pageNo) idx = Math.min(focus.start, list.length - 1);
    } else {
      var cur = pageCursor[pageNo] || 0;
      idx = cur > 0 ? Math.min(cur - 1, list.length - 1) : 0;
    }
    var pair = list[idx];
    return pair ? { surah: pair[0], ayah: pair[1], page: pageNo } : null;
  }

  function recordCurrentAyahHistory() {
    var cur = getCurrentAyahOnPage(currentPage);
    if (!cur) return;
    var key = cur.surah + ":" + cur.ayah;
    if (key === lastRecordedAyahKey) return;
    lastRecordedAyahKey = key;

    var now = Date.now();
    if (readingHistory.length > 0 && (now - readingHistory[0].ts) < HISTORY_DEDUP_MS) {
      readingHistory.shift();
    }
    readingHistory.unshift({ surah: cur.surah, ayah: cur.ayah, page: cur.page, ts: now });
    if (readingHistory.length > HISTORY_MAX) readingHistory.length = HISTORY_MAX;
    saveReadingHistory();
    renderHistoryList();
  }

  function removeHistoryEntry(index) {
    if (index < 0 || index >= readingHistory.length) return;
    readingHistory.splice(index, 1);
    saveReadingHistory();
    renderHistoryList();
  }

  function formatRelativeTime(ts) {
    var diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
    if (diffMin < 1) return "Baru saja";
    if (diffMin < 60) return diffMin + " menit lalu";
    var diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return diffHr + " jam lalu";
    var diffDay = Math.floor(diffHr / 24);
    return diffDay + " hari lalu";
  }

  function renderHistoryList() {
    var countEl = document.getElementById("historyCount");
    if (countEl) countEl.textContent = readingHistory.length ? readingHistory.length : "";
    var container = document.getElementById("historyList");
    if (!container) return;
    if (!readingHistory.length) {
      container.innerHTML = '<div class="bookmark-empty">Belum ada riwayat bacaan.<br>Riwayat tercatat otomatis saat berpindah ayat.</div>';
      if (navPanelMode === "multicek") renderMultiCekList();
      return;
    }
    var q = (document.getElementById("historySearch") && document.getElementById("historySearch").value || "").trim().toLowerCase();
    var qFold = foldLatin(q);
    var filtered = [];
    readingHistory.forEach(function (h, idx) {
      var meta = SURAH_META[h.surah - 1];
      var hay = (meta[1] + " " + meta[2] + " ayat " + h.ayah + " hal " + h.page).toLowerCase();
      if (!q || hay.indexOf(q) !== -1 || (qFold && foldLatin(meta[2]).indexOf(qFold) !== -1)) {
        filtered.push({ h: h, idx: idx });
      }
    });
    if (!filtered.length) {
      container.innerHTML = '<div class="bookmark-empty">Tidak ada riwayat yang cocok.</div>';
      if (navPanelMode === "multicek") renderMultiCekList();
      return;
    }
    container.innerHTML = "";
    filtered.forEach(function (entry) {
      var h = entry.h;
      var item = document.createElement("div");
      item.className = "bookmark-item";
      item.innerHTML =
        '<div class="bm-ayah">' + h.ayah + '</div>' +
        '<div class="bm-info">' +
        '<div class="bm-surah">' + SURAH_META[h.surah - 1][1].replace(/^سُورَةُ\s+/, "") + ' <span class="bm-lat">' + SURAH_META[h.surah - 1][2] + '</span></div>' +
        '<div class="bm-meta">Ayat ' + h.ayah + ' · Halaman ' + h.page + ' · ' + formatRelativeTime(h.ts) + '</div>' +
        '</div>' +
        '<button class="bm-remove" type="button" title="Hapus riwayat">✕</button>';
      item.addEventListener("click", function (e) {
        if (e.target.closest(".bm-remove")) return;
        goToAyah(h.surah, h.ayah, h.page);
      });
      item.querySelector(".bm-remove").addEventListener("click", function (e) {
        e.stopPropagation();
        removeHistoryEntry(entry.idx);
      });
      container.appendChild(item);
    });
    if (navPanelMode === "multicek") renderMultiCekList();
  }

  // ---------------- notes list ("Catatan") — whole-ayah & word-range notes ----------------
  var NOTE_TIMES_KEY = "mushafHifzNoteTimes";
  var noteTimes = (function () {
    try {
      var obj = JSON.parse(localStorage.getItem(NOTE_TIMES_KEY) || "{}");
      return (obj && typeof obj === "object" && !Array.isArray(obj)) ? obj : {};
    } catch (e) {
      return {};
    }
  })();
  function saveNoteTimes() {
    try { localStorage.setItem(NOTE_TIMES_KEY, JSON.stringify(noteTimes)); } catch (e) {}
  }

  function collectAllNoteEntries() {
    var entries = [];
    Object.keys(notes).forEach(function (key) {
      var p = key.split(":");
      entries.push({ s: +p[0], a: +p[1], w1: null, w2: null, text: notes[key], ts: typeof noteTimes[key] === "number" ? noteTimes[key] : 0 });
    });
    Object.keys(wordNotes).forEach(function (key) {
      var p = key.split(":");
      var r = p[2].split("-");
      entries.push({ s: +p[0], a: +p[1], w1: +r[0], w2: +r[1], text: wordNotes[key], ts: typeof noteTimes[key] === "number" ? noteTimes[key] : 0 });
    });
    entries.sort(function (x, y) { return x.s - y.s || x.a - y.a || (x.w1 || 0) - (y.w1 || 0); });
    return entries;
  }

  function renderNoteList() {
    var entries = collectAllNoteEntries();
    var countEl = document.getElementById("noteCount");
    if (countEl) countEl.textContent = entries.length || "";
    var container = document.getElementById("noteList");
    if (!container) return;
    if (!entries.length) {
      container.innerHTML = '<div class="bookmark-empty">Belum ada catatan.<br>Tahan sebuah kata/ayat, lalu pilih 📝 Catatan.</div>';
      if (navPanelMode === "multicek") renderMultiCekList();
      return;
    }
    var q = (document.getElementById("noteSearch") && document.getElementById("noteSearch").value || "").trim().toLowerCase();
    var qFold = foldLatin(q);
    var filtered = entries.filter(function (entry) {
      if (activeNoteFilter === "ayah" && entry.w1 !== null) return false;
      if (activeNoteFilter === "word" && entry.w1 === null) return false;
      if (!q) return true;
      var meta = SURAH_META[entry.s - 1];
      var hay = (meta[1] + " " + meta[2] + " ayat " + entry.a + " " + entry.text).toLowerCase();
      return hay.indexOf(q) !== -1 || (qFold && foldLatin(meta[2]).indexOf(qFold) !== -1);
    });
    if (!filtered.length) {
      container.innerHTML = '<div class="bookmark-empty">Tidak ada catatan yang cocok.</div>';
      if (navPanelMode === "multicek") renderMultiCekList();
      return;
    }
    container.innerHTML = "";
    var lastSurah = -1;
    filtered.forEach(function (entry) {
      var page = AYAH_PAGE[entry.s - 1][entry.a - 1];
      if (entry.s !== lastSurah) {
        lastSurah = entry.s;
        var gh = document.createElement("div");
        gh.className = "panel-group-head";
        gh.innerHTML = '<span><span class="pgh-ar">' + SURAH_META[entry.s - 1][1].replace(/^سُورَةُ\s+/, "") + '</span><span class="pgh-lat">' + SURAH_META[entry.s - 1][2] + '</span></span>';
        container.appendChild(gh);
      }
      var item = document.createElement("div");
      item.className = "bookmark-item note-item";
      item.innerHTML =
        '<div class="bm-ayah">' + entry.a + '</div>' +
        '<div class="bm-info">' +
        '<div class="note-preview">' + escapeHtml(entry.text) + '</div>' +
        '<div class="bm-meta">Ayat ' + entry.a +
        (entry.w1 !== null ? ' · kata ' + entry.w1 + '-' + entry.w2 : '') +
        ' · Halaman ' + page + '</div>' +
        '</div>' +
        '<div class="bm-actions">' +
        '<button class="bm-edit" type="button" title="Edit catatan">✎</button>' +
        '<button class="bm-remove" type="button" title="Hapus catatan">✕</button>' +
        '</div>';
      item.addEventListener("click", function (e) {
        if (e.target.closest(".bm-remove") || e.target.closest(".bm-edit")) return;
        goToAyah(entry.s, entry.a, page);
      });
      item.querySelector(".bm-edit").addEventListener("click", function (e) {
        e.stopPropagation();
        if (entry.w1 !== null) showNoteSheet(entry.s, entry.a, { w1: entry.w1, w2: entry.w2 });
        else showNoteSheet(entry.s, entry.a);
      });
      item.querySelector(".bm-remove").addEventListener("click", function (e) {
        e.stopPropagation();
        if (entry.w1 !== null) setWordNote(entry.s, entry.a, entry.w1, entry.w2, null);
        else setNote(entry.s, entry.a, null);
        rerenderCurrentView(true);
      });
      container.appendChild(item);
    });
    if (navPanelMode === "multicek") renderMultiCekList();
  }

  // ---------------- Multi-Cek unified panel (1 panel tanpa title, pencarian + 3 checkbox) ----------------
  function renderMultiCekList() {
    var container = document.getElementById("multiCekList");
    if (!container) return;

    var chkBm = document.getElementById("chkFilterMarkah");
    var chkHist = document.getElementById("chkFilterRiwayat");
    var chkNote = document.getElementById("chkFilterCatatan");
    var showBm = !!(chkBm && chkBm.checked);
    var showHist = !!(chkHist && chkHist.checked);
    var showNote = !!(chkNote && chkNote.checked);
    var anyChecked = showBm || showHist || showNote;

    var q = (document.getElementById("surahSearch").value || "").trim().toLowerCase();
    var qFold = foldLatin(q);
    var variants = [qFold];
    if (/[hi]$/.test(qFold) && qFold.length > 2) variants.push(qFold.slice(0, -1));

    var bySurah = Object.create(null);
    var lastTsBySurah = Object.create(null);
    function bumpSurahTs(surahNum, ts) {
      if (ts > (lastTsBySurah[surahNum] || 0)) lastTsBySurah[surahNum] = ts;
    }

    if (showBm) {
      bookmarks.forEach(function (bm) {
        var ts = typeof bm.ts === "number" ? bm.ts : 0;
        bumpSurahTs(bm.surah, ts);
        (bySurah[bm.surah] = bySurah[bm.surah] || []).push({
          type: "markah",
          label: "Markah",
          surah: bm.surah,
          ayah: bm.ayah,
          page: bm.page,
          ts: ts,
          meta: "Ayat " + bm.ayah + " · Hal. " + bm.page + (ts ? " · " + formatRelativeTime(ts) : ""),
          text: ""
        });
      });
    }
    if (showHist) {
      readingHistory.forEach(function (h, idx) {
        var ts = typeof h.ts === "number" ? h.ts : 0;
        bumpSurahTs(h.surah, ts);
        (bySurah[h.surah] = bySurah[h.surah] || []).push({
          type: "riwayat",
          label: "Riwayat",
          surah: h.surah,
          ayah: h.ayah,
          page: h.page,
          histIdx: idx,
          ts: ts,
          meta: "Ayat " + h.ayah + " · Hal. " + h.page + " · " + formatRelativeTime(ts),
          text: ""
        });
      });
    }
    if (showNote) {
      collectAllNoteEntries().forEach(function (n) {
        var page = AYAH_PAGE[n.s - 1][n.a - 1];
        var ts = typeof n.ts === "number" ? n.ts : 0;
        bumpSurahTs(n.s, ts);
        (bySurah[n.s] = bySurah[n.s] || []).push({
          type: "catatan",
          label: "Catatan",
          surah: n.s,
          ayah: n.a,
          page: page,
          w1: n.w1,
          w2: n.w2,
          ts: ts,
          meta: "Ayat " + n.a + (n.w1 !== null ? " (Kata " + n.w1 + "–" + n.w2 + ")" : "") + " · Hal. " + page + (ts ? " · " + formatRelativeTime(ts) : ""),
          text: n.text
        });
      });
    }

    // Saat tidak ada checkbox dicentang tapi urut waktu aktif, ambil waktu terbaru dari semua sumber
    if (multiCekSort === "time" && !anyChecked) {
      bookmarks.forEach(function (bm) {
        if (typeof bm.ts === "number") bumpSurahTs(bm.surah, bm.ts);
      });
      readingHistory.forEach(function (h) {
        if (typeof h.ts === "number") bumpSurahTs(h.surah, h.ts);
      });
      collectAllNoteEntries().forEach(function (n) {
        if (typeof n.ts === "number") bumpSurahTs(n.s, n.ts);
      });
    }

    var activeSurahEl = document.querySelector("#surahList .surah-item.active");
    var activeSurahNum = activeSurahEl ? +activeSurahEl.dataset.number : null;

    container.innerHTML = "";
    var renderedCount = 0;

    var orderedSurahs = SURAH_META.slice();
    if (multiCekSort === "time") {
      orderedSurahs.sort(function (a, b) {
        var ta = lastTsBySurah[a[0]] || 0;
        var tb = lastTsBySurah[b[0]] || 0;
        if (tb !== ta) return multiCekTimeDir === "desc" ? (tb - ta) : (ta - tb);
        return a[0] - b[0];
      });
    } else if (multiCekSurahDir === "desc") {
      orderedSurahs.reverse();
    }

    orderedSurahs.forEach(function (s) {
      var number = s[0], ar = s[1], lat = s[2], ayahs = s[5], firstPage = s[6];
      var children = bySurah[number] || [];

      // Jika salah satu cekbox dicek, sembunyikan surat yang tidak punya item sesuai pilihan
      if (anyChecked && children.length === 0) return;

      var searchRaw = (number + " " + ar + " " + lat).toLowerCase();
      var searchAlt = foldLatin(lat);
      var surahMatch = !q || searchRaw.indexOf(q) !== -1 ||
        (qFold && searchAlt.indexOf(qFold) !== -1) ||
        variants.slice(1).some(function (v) { return searchAlt.indexOf(v) !== -1; });

      var visibleChildren = children.slice();
      if (q && !surahMatch) {
        visibleChildren = visibleChildren.filter(function (c) {
          return (c.label + " " + c.meta + " " + c.text).toLowerCase().indexOf(q) !== -1;
        });
        if (visibleChildren.length === 0) return;
      }
      if (multiCekSort === "time" && visibleChildren.length > 1) {
        visibleChildren.sort(function (a, b) {
          return multiCekTimeDir === "desc"
            ? ((b.ts || 0) - (a.ts || 0))
            : ((a.ts || 0) - (b.ts || 0));
        });
      }

      renderedCount++;
      var group = document.createElement("div");
      group.className = "multi-cek-group";

      var isMeccan = s[4];
      var row = document.createElement("div");
      row.className = "surah-item" + (number === activeSurahNum ? " active" : "");
      row.dataset.number = number;
      row.innerHTML =
        '<div class="surah-num">' + number + '</div>' +
        '<div class="surah-info">' +
        '<div class="name-ar">' + ar.replace(/^سُورَةُ\s+/, "") + '</div>' +
        '<div class="name-lat">' +
        '<span>' + lat + '</span>' +
        '<span class="badge">' + (isMeccan ? "Makkiyah" : "Madaniyah") + '</span>' +
        '</div>' +
        '</div>' +
        '<button class="surah-go" type="button" title="Langsung ke ayat 1">Go</button>';
      row.addEventListener("click", function () {
        ayahJumpPinned = number;
        refreshAyahJumpTarget();
      });
      row.querySelector(".surah-go").addEventListener("click", function (ev) {
        ev.stopPropagation();
        ayahJumpPinned = null;
        goToAyah(number, 1, firstPage);
      });
      group.appendChild(row);

      if (anyChecked && visibleChildren.length > 0) {
        var childWrap = document.createElement("div");
        childWrap.className = "multi-cek-children";
        visibleChildren.forEach(function (c) {
          var card = document.createElement("div");
          card.className = "multi-cek-child";
          var icon = c.type === "markah" ? "🔖" : (c.type === "riwayat" ? "🕒" : "📝");
          var removeTitle = c.type === "markah" ? "Hapus markah" : (c.type === "riwayat" ? "Hapus riwayat" : "Hapus catatan");
          card.innerHTML =
            '<div class="mcc-head">' +
            '<span class="mcc-title"><span>' + icon + '</span><span class="mcc-badge">' + c.label + '</span><span class="mcc-meta">· ' + c.meta + '</span></span>' +
            '<div class="bm-actions">' +
            (c.type === "catatan" ? '<button class="bm-edit" type="button" title="Edit catatan">✎</button>' : '') +
            '<button class="bm-remove" type="button" title="' + removeTitle + '">✕</button>' +
            '</div>' +
            '</div>' +
            (c.text ? '<div class="mcc-text">' + escapeHtml(c.text) + '</div>' : '');
          card.addEventListener("click", function (e) {
            if (e.target.closest(".bm-remove") || e.target.closest(".bm-edit")) return;
            if (c.type === "markah") goToBookmark({ surah: c.surah, ayah: c.ayah, page: c.page });
            else goToAyah(c.surah, c.ayah, c.page);
          });
          var editBtn = card.querySelector(".bm-edit");
          if (editBtn) {
            editBtn.addEventListener("click", function (e) {
              e.stopPropagation();
              if (c.w1 !== null) showNoteSheet(c.surah, c.ayah, { w1: c.w1, w2: c.w2 });
              else showNoteSheet(c.surah, c.ayah);
            });
          }
          card.querySelector(".bm-remove").addEventListener("click", function (e) {
            e.stopPropagation();
            if (c.type === "markah") {
              toggleBookmark(c.surah, c.ayah, c.page);
            } else if (c.type === "riwayat") {
              removeHistoryEntry(c.histIdx);
            } else {
              if (c.w1 !== null) setWordNote(c.surah, c.ayah, c.w1, c.w2, null);
              else setNote(c.surah, c.ayah, null);
              rerenderCurrentView(true);
            }
          });
          childWrap.appendChild(card);
        });
        group.appendChild(childWrap);
      }

      container.appendChild(group);
    });

    if (renderedCount === 0) {
      container.innerHTML = '<div class="bookmark-empty">' +
        (anyChecked ? 'Belum ada data untuk pilihan cekbox yang aktif.' : 'Tidak ada surat yang cocok.') +
        '</div>';
    }
  }

  // ---------------- per-ayah annotations: stabilo highlights + notes (localStorage only) ----------------
  // Keyed "surah:ayah" → { ar: 1..4, tr: 1..4 } for highlights (color class indexes into
  // .hl-1..hl-4 in style.css; missing/null = no stabilo on that side), plain string for notes.
  var HIGHLIGHTS_KEY = "mushafHifzHighlights";
  var NOTES_KEY = "mushafHifzNotes";
  var HIGHLIGHT_COLORS = 4;
  // must match the .hl-1..hl-4 backgrounds in style.css (kuning, hijau, biru, pink)
  var HL_SWATCHES = ["#F7D64A", "#8FD98F", "#7EC8F2", "#F5A8D0"];

  function ayahKey(surah, ayah) { return surah + ":" + ayah; }

  function loadAnnotationMap(key, isValidValue) {
    try {
      var obj = JSON.parse(localStorage.getItem(key) || "{}");
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
      var out = {};
      for (var k in obj) {
        var parts = k.split(":");
        if (parts.length !== 2) continue;
        var s = +parts[0], a = +parts[1];
        if (!Number.isInteger(s) || s < 1 || s > 114 || !Number.isInteger(a) || a < 1 || a > 286) continue;
        if (isValidValue(obj[k])) out[k] = obj[k];
      }
      return out;
    } catch (e) {
      return {};
    }
  }

  function validHighlightColor(v) {
    return v == null || (Number.isInteger(v) && v >= 1 && v <= HIGHLIGHT_COLORS);
  }

  var highlights = loadAnnotationMap(HIGHLIGHTS_KEY, function (v) {
    return v && typeof v === "object" && validHighlightColor(v.ar) && validHighlightColor(v.tr);
  });

  var notes = loadAnnotationMap(NOTES_KEY, function (v) {
    return typeof v === "string" && v.length > 0 && v.length <= 2000;
  });

  function saveHighlights() {
    try { localStorage.setItem(HIGHLIGHTS_KEY, JSON.stringify(highlights)); } catch (e) { /* storage unavailable (private mode/full) — just won't persist */ }
  }

  function saveNotes() {
    try { localStorage.setItem(NOTES_KEY, JSON.stringify(notes)); } catch (e) { /* storage unavailable — just won't persist */ }
  }

  function setHighlight(surah, ayah, target, color) { // target "ar"|"tr"; color 1..4, or null to clear that side
    var key = ayahKey(surah, ayah);
    var h = highlights[key] || {};
    h[target] = color;
    if (!h.ar && !h.tr) delete highlights[key]; // fully-cleaned entries don't linger
    else highlights[key] = h;
    saveHighlights();
    applyAyahDecorations();
  }

  function getNoteText(surah, ayah) { return notes[ayahKey(surah, ayah)] || ""; }

  function setNote(surah, ayah, text) {
    var key = ayahKey(surah, ayah);
    var t = (text || "").trim();
    if (t) {
      notes[key] = t;
      noteTimes[key] = Date.now();
    } else {
      delete notes[key];
      delete noteTimes[key];
    }
    saveNotes();
    saveNoteTimes();
    renderNoteList(); // keep the sidebar Catatan sub-tab in sync from every mutation path
  }

  // ---------------- partial-ayah word highlights (long-press + drag) ----------------
  var WORD_HL_KEY = "mushafHifzWordHighlights"; // [{s, a, w1, w2, ar, tr}] — w = ordinal within the ayah

  function loadWordHighlights() {
    try {
      var arr = JSON.parse(localStorage.getItem(WORD_HL_KEY) || "[]");
      if (!Array.isArray(arr)) return [];
      return arr.filter(function (e) {
        return e && Number.isInteger(e.s) && e.s >= 1 && e.s <= 114 &&
          Number.isInteger(e.a) && e.a >= 1 && e.a <= 286 &&
          Number.isInteger(e.w1) && Number.isInteger(e.w2) && e.w1 >= 0 && e.w1 <= e.w2 &&
          validHighlightColor(e.ar) && validHighlightColor(e.tr) && validHighlightColor(e.c);
      }).map(function (e) {
        // legacy single-color entries lit the whole cell — carry them over as ar+tr
        var ar = e.ar != null ? e.ar : e.c;
        var tr = e.tr != null ? e.tr : e.c;
        return { s: e.s, a: e.a, w1: e.w1, w2: e.w2, ar: ar != null ? ar : null, tr: tr != null ? tr : null };
      });
    } catch (e) {
      return [];
    }
  }

  var wordHighlights = loadWordHighlights();

  function saveWordHighlights() {
    try { localStorage.setItem(WORD_HL_KEY, JSON.stringify(wordHighlights)); } catch (e) { /* storage unavailable — just won't persist */ }
  }

  // set (or clear, color=null) one side ("ar" lights the arabic words, "tr" their glosses)
  // of a word-ordinal range. An exact-range match is mutated so the same range can carry
  // arab and arti colors from separate selections; on partial overlap only the incoming
  // side is taken over — the other side was selected independently and survives untouched.
  function setWordHighlight(surah, ayah, w1, w2, target, color) {
    var exact = null;
    wordHighlights = wordHighlights.filter(function (e) {
      if (e.s !== surah || e.a !== ayah || e.w1 > w2 || e.w2 < w1) return true;
      if (e.w1 === w1 && e.w2 === w2) { exact = e; return true; }
      e[target] = null; // partially overlapped on this side — the new range takes it over
      return !!(e.ar || e.tr); // fully-cleaned entries don't linger
    });
    if (color && !exact) {
      exact = { s: surah, a: ayah, w1: w1, w2: w2, ar: null, tr: null };
      wordHighlights.push(exact);
    }
    if (exact) {
      exact[target] = color;
      if (!exact.ar && !exact.tr) {
        wordHighlights = wordHighlights.filter(function (e) { return e !== exact; });
      }
    }
    wordHighlights.sort(function (x, y) { return x.s - y.s || x.a - y.a || x.w1 - y.w1; });
    saveWordHighlights();
    applyAyahDecorations();
  }

  // ---------------- arti-only highlights over the full-ayah translation ----------------
  var TR_HL_KEY = "mushafHifzTrHighlights"; // [{s, a, t1, t2, c}] — t = word index within the ayah's translation text

  function loadTrHighlights() {
    try {
      var arr = JSON.parse(localStorage.getItem(TR_HL_KEY) || "[]");
      if (!Array.isArray(arr)) return [];
      return arr.filter(function (e) {
        return e && Number.isInteger(e.s) && e.s >= 1 && e.s <= 114 &&
          Number.isInteger(e.a) && e.a >= 1 && e.a <= 286 &&
          Number.isInteger(e.t1) && Number.isInteger(e.t2) && e.t1 >= 0 && e.t1 <= e.t2 &&
          Number.isInteger(e.c) && e.c >= 1 && e.c <= HIGHLIGHT_COLORS;
      });
    } catch (e) {
      return [];
    }
  }

  var trHighlights = loadTrHighlights();

  function saveTrHighlights() {
    try { localStorage.setItem(TR_HL_KEY, JSON.stringify(trHighlights)); } catch (e) { /* storage unavailable — just won't persist */ }
  }

  function exactTrEntry(r) {
    for (var i = 0; i < trHighlights.length; i++) {
      var e = trHighlights[i];
      if (e.s === r.s && e.a === r.a && e.t1 === r.t1 && e.t2 === r.t2) return e;
    }
    return null;
  }

  // set (or clear, color=null) the stabilo over a word range of the ayah's translation.
  // One color per range (the text is all "arti" — no per-side split); partial overlaps
  // are replaced by the incoming range, like same-side word ranges.
  function setTrHighlight(surah, ayah, t1, t2, color) {
    var exact = null;
    trHighlights = trHighlights.filter(function (e) {
      if (e.s !== surah || e.a !== ayah || e.t1 > t2 || e.t2 < t1) return true;
      if (e.t1 === t1 && e.t2 === t2) { exact = e; return true; }
      return false; // partial overlap — absorbed by the incoming range
    });
    if (color && !exact) {
      exact = { s: surah, a: ayah, t1: t1, t2: t2, c: color };
      trHighlights.push(exact);
    }
    if (exact) exact.c = color;
    if (exact && !exact.c) trHighlights = trHighlights.filter(function (e) { return e !== exact; });
    trHighlights.sort(function (x, y) { return x.s - y.s || x.a - y.a || x.t1 - y.t1; });
    saveTrHighlights();
    applyAyahDecorations();
  }

  // ---------------- word-range notes ("catatan kata") ----------------
  var WORD_NOTES_KEY = "mushafHifzWordNotes"; // "s:a:w1-w2" → text

  function loadWordNotes() {
    try {
      var obj = JSON.parse(localStorage.getItem(WORD_NOTES_KEY) || "{}");
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
      var out = {};
      for (var k in obj) {
        var p = k.split(":");
        if (p.length !== 3) continue;
        var range = p[2].split("-");
        var s = +p[0], a = +p[1], w1 = +range[0], w2 = +range[1];
        if (!Number.isInteger(s) || s < 1 || s > 114 || !Number.isInteger(a) || a < 1 || a > 286 ||
          !Number.isInteger(w1) || !Number.isInteger(w2) || w1 < 0 || w1 > w2) continue;
        if (typeof obj[k] === "string" && obj[k].length > 0 && obj[k].length <= 2000) out[k] = obj[k];
      }
      return out;
    } catch (e) {
      return {};
    }
  }

  var wordNotes = loadWordNotes();

  function saveWordNotes() {
    try { localStorage.setItem(WORD_NOTES_KEY, JSON.stringify(wordNotes)); } catch (e) { /* storage unavailable — just won't persist */ }
  }

  function wordNoteKey(surah, ayah, w1, w2) { return surah + ":" + ayah + ":" + w1 + "-" + w2; }

  function getWordNoteText(surah, ayah, w1, w2) { return wordNotes[wordNoteKey(surah, ayah, w1, w2)] || ""; }

  function setWordNote(surah, ayah, w1, w2, text) {
    var key = wordNoteKey(surah, ayah, w1, w2);
    var t = (text || "").trim();
    if (t) {
      wordNotes[key] = t;
      noteTimes[key] = Date.now();
    } else {
      delete wordNotes[key];
      delete noteTimes[key];
    }
    saveWordNotes();
    saveNoteTimes();
    renderNoteList(); // keep the sidebar Catatan sub-tab in sync from every mutation path
  }

  function wordNotesFor(surah, ayah) {
    var out = [];
    for (var k in wordNotes) {
      var p = k.split(":");
      if (+p[0] !== surah || +p[1] !== ayah) continue;
      var r = p[2].split("-");
      out.push({ w1: +r[0], w2: +r[1], text: wordNotes[k] });
    }
    out.sort(function (x, y) { return x.w1 - y.w1; });
    return out;
  }

  // ---------------- long-press a word/translation → ayah actions: markah, stabilo, catatan ----------------
  var LONG_PRESS_MS = 500;
  var LONG_PRESS_MOVE_TOLERANCE = 10; // px — cancel if the finger drifts (scrolling instead)
  var suppressNextWordClick = false; // set once a long-press/drag fires, so its trailing click doesn't also select/reveal
  var suppressClickTimer = null;

  function armSuppressNextWordClick() {
    suppressNextWordClick = true;
    clearTimeout(suppressClickTimer);
    suppressClickTimer = null;
  }

  function releaseSuppressNextWordClickSoon() {
    if (!suppressNextWordClick) return;
    clearTimeout(suppressClickTimer);
    suppressClickTimer = setTimeout(function () {
      suppressNextWordClick = false;
      suppressClickTimer = null;
    }, 80);
  }

  function consumeSuppressedWordClick() {
    if (!suppressNextWordClick) return false;
    suppressNextWordClick = false;
    clearTimeout(suppressClickTimer);
    suppressClickTimer = null;
    return true;
  }

  // A new primary tap always starts with pointerdown; clear any leftover suppression from an
  // earlier gesture (e.g. long-press on translation or drag across words) before its click fires.
  document.addEventListener("pointerdown", function (e) {
    if (e.isPrimary !== false && suppressNextWordClick) {
      suppressNextWordClick = false;
      clearTimeout(suppressClickTimer);
      suppressClickTimer = null;
    }
  }, true);

  var ayahPopupEl = null;

  // shared swatch-row sync: currentOf(target) returns that side's applied color (or null)
  function syncHlRows(popupEl, currentOf) {
    popupEl.querySelectorAll(".ap-hl-row").forEach(function (row) {
      var current = currentOf(row.dataset.hlTarget);
      row.querySelectorAll(".ap-swatch").forEach(function (b) {
        b.classList.toggle("on", +b.dataset.color === (current || 0));
      });
      row.querySelector(".ap-off").classList.toggle("on", !current);
    });
  }

  function syncAyahPopupState() {
    if (!ayahPopupEl || !ayahPopupEl.__target) return;
    var t = ayahPopupEl.__target;
    var h = highlights[ayahKey(t.surah, t.ayah)] || {};
    syncHlRows(ayahPopupEl, function (target) { return h[target]; });
    ayahPopupEl.querySelector(".ap-bm").textContent =
      isBookmarked(t.surah, t.ayah) ? "🔖 Hapus markah ayat ini" : "🔖 Tandai ayat ini";
    ayahPopupEl.querySelector(".ap-note").textContent =
      getNoteText(t.surah, t.ayah) ? "📝 Edit catatan" : "📝 Tambah catatan";
  }

  // pick(colorOrNull) fully owns toggle/apply/sync for its popup — the row is just chrome;
  // target ("ar"|"tr") only tags the row so the shared swatch-sync knows which side it is
  function buildHlRow(label, target, pick) {
    var row = document.createElement("div");
    row.className = "ap-hl-row";
    row.dataset.hlTarget = target;
    var lab = document.createElement("span");
    lab.className = "ap-hl-label";
    lab.textContent = label;
    row.appendChild(lab);
    var wrap = document.createElement("div");
    wrap.className = "ap-swatches";
    for (var c = 1; c <= HIGHLIGHT_COLORS; c++) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "ap-swatch";
      b.dataset.color = c;
      b.style.background = HL_SWATCHES[c - 1];
      b.title = "Stabilo " + label;
      b.addEventListener("click", function () { pick(+this.dataset.color); });
      wrap.appendChild(b);
    }
    var off = document.createElement("button");
    off.type = "button";
    off.className = "ap-off";
    off.textContent = "✕";
    off.title = "Hapus stabilo " + label;
    off.addEventListener("click", function () { pick(null); });
    wrap.appendChild(off);
    row.appendChild(wrap);
    return row;
  }

  function ensureAyahPopup() {
    if (ayahPopupEl) return ayahPopupEl;
    ayahPopupEl = document.createElement("div");
    ayahPopupEl.className = "ayah-popup";
    var bm = document.createElement("button");
    bm.type = "button";
    bm.className = "ap-wide ap-bm";
    bm.addEventListener("click", function () {
      var t = ayahPopupEl.__target;
      if (t) toggleBookmark(t.surah, t.ayah, ayahPageOrCurrent(t.surah, t.ayah));
      hideAyahPopup();
    });
    var note = document.createElement("button");
    note.type = "button";
    note.className = "ap-wide ap-note";
    note.addEventListener("click", function () {
      var t = ayahPopupEl.__target;
      hideAyahPopup();
      if (t) showNoteSheet(t.surah, t.ayah);
    });
    function pickSide(target) {
      return function (color) {
        var t = ayahPopupEl.__target;
        if (!t) return;
        var h = highlights[ayahKey(t.surah, t.ayah)] || {};
        // tapping the color already applied turns it off (toggle, like the ✕ does)
        setHighlight(t.surah, t.ayah, target, color !== null && h[target] === color ? null : color);
        syncAyahPopupState();
      };
    }
    ayahPopupEl.appendChild(bm);
    ayahPopupEl.appendChild(buildHlRow("Arab", "ar", pickSide("ar")));
    ayahPopupEl.appendChild(buildHlRow("Arti", "tr", pickSide("tr")));
    ayahPopupEl.appendChild(note);
    document.body.appendChild(ayahPopupEl);
    document.addEventListener("pointerdown", function (e) {
      if (ayahPopupEl.classList.contains("open") && !ayahPopupEl.contains(e.target)) hideAyahPopup();
    });
    window.addEventListener("scroll", hideAyahPopup, { capture: true, passive: true });
    return ayahPopupEl;
  }

  function hideAyahPopup() {
    if (ayahPopupEl) ayahPopupEl.classList.remove("open");
  }

  function showAyahPopup(x, y, surah, ayah) {
    var popup = ensureAyahPopup();
    popup.__target = { surah: surah, ayah: ayah };
    syncAyahPopupState();
    popup.classList.add("open");
    popup.style.left = "0px";
    popup.style.top = "0px";
    var rect = popup.getBoundingClientRect();
    var left = Math.min(Math.max(8, x - rect.width / 2), window.innerWidth - rect.width - 8);
    var top = Math.min(Math.max(8, y - rect.height - 14), window.innerHeight - rect.height - 8);
    popup.style.left = left + "px";
    popup.style.top = top + "px";
  }

  // fixedAyahPair lets a caller that already knows which [surah,ayah] an element belongs to
  // (the ayah-mode view — see renderAyahPageContent) skip the data-idx lookup below, which
  // only resolves against pageWordAyahCache/pageLinesCache (the mushaf-mode line layout).
  function isCurrentWordIdx(idx) {
    if (typeof idx !== "number" || isNaN(idx)) return false;
    if (kegiatanMode === "bacaan") {
      var f = normalizedFocus();
      return !!f && idx >= Math.min(f.start, f.end) && idx <= Math.max(f.start, f.end);
    }
    var cur = getActiveCursor();
    return cur > 0 && idx === cur - 1;
  }

  function isCurrentAyah(ayahPair) {
    if (!ayahPair) return false;
    var list = getActiveWordAyahList();
    if (!list.length) return false;
    var activeIdx = -1;
    if (kegiatanMode === "bacaan") {
      var f = normalizedFocus();
      if (f) activeIdx = Math.min(f.start, f.end);
    } else {
      var cur = getActiveCursor();
      if (cur > 0) activeIdx = cur - 1;
    }
    var activePair = activeIdx >= 0 ? list[activeIdx] : null;
    return !!activePair && activePair[0] === ayahPair[0] && activePair[1] === ayahPair[1];
  }

  // Shared coordination flags between word-selection drag and hold-to-turn page-curl.
  var pageTurnActive = false;
  var cancelPageTurnHold = null;
  var cancelActiveWordPress = null;

  // Find the nearest .tr-word inside a translation container when the pointer lands on
  // inter-word whitespace or a footnote superscript (.tr-fn).
  function nearestTrWordIn(container, x, y) {
    var words = container.querySelectorAll(".tr-word");
    var best = null;
    var bestScore = Infinity;
    for (var i = 0; i < words.length; i++) {
      var r = words[i].getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      var dy = y < r.top ? r.top - y : (y > r.bottom ? y - r.bottom : 0);
      var dx = x < r.left ? r.left - x : (x > r.right ? x - r.right : 0);
      // Strongly prefer words on the same visual line as the pointer
      var score = dy * 1000 + dx;
      if (score < bestScore) {
        bestScore = score;
        best = words[i];
      }
    }
    return best;
  }

  // Tap, hold, or drag on a word (or translation in Per Ayat / Per Surah mode):
  // - On the CURRENT word/ayah: tap or hold-and-release opens the ayah popup; horizontal drag
  //   (or hold + drag) selects a word/arti range for partial-ayah stabilo.
  // - On ANY word/translation in Per Ayat & Per Surah mode: immediate horizontal swipe directly
  //   selects the swiped words with no delay and without needing focus first; plain tap still
  //   runs the normal click handler (focus/play/reveal).
  function wireLongPressAyahActions(el, fixedAyahPair) {
    var DRAG_START_TOLERANCE = 8;
    var timer = null;
    var active = null;

    function cleanupActive() {
      clearTimeout(timer);
      timer = null;
      if (!active) return;
      active = null;
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onCancel);
    }

    function beginSelection(state, x, y, fallbackPopup, fromDrag) {
      if (state.isTrEl) {
        var trWord = state.pressTarget && state.pressTarget.closest ? state.pressTarget.closest(".tr-word") : null;
        if (!trWord) trWord = nearestTrWordIn(el, state.startX, state.startY);
        if (trWord) { beginTrSelection(trWord, state.ayahPair, state.startX, state.startY, fromDrag); return true; }
      } else {
        var wordEl = el.classList.contains("word") ? el : el.querySelector(".word");
        if (wordEl) { beginWordSelection(wordEl, state.ayahPair, state.startX, state.startY, fromDrag); return true; }
      }
      if (fallbackPopup) showAyahPopup(x, y, state.ayahPair[0], state.ayahPair[1]);
      return false;
    }

    function onMove(e) {
      if (!active || e.pointerId !== active.pid) return;
      if (pageTurnActive) { cleanupActive(); return; }
      var dx = e.clientX - active.startX;
      var dy = e.clientY - active.startY;
      if (Math.abs(dx) <= DRAG_START_TOLERANCE && Math.abs(dy) <= DRAG_START_TOLERANCE) return;
      if (Math.abs(dy) > Math.abs(dx)) {
        cleanupActive(); // vertical scroll — yield to browser panning
        return;
      }
      var state = active;
      cleanupActive();
      if (cancelPageTurnHold) cancelPageTurnHold();
      armSuppressNextWordClick();
      if (beginSelection(state, e.clientX, e.clientY, false, true) && wordSel) {
        wordSelMove(e);
      } else {
        releaseSuppressNextWordClickSoon();
      }
    }

    function onUp(e) {
      if (!active || e.pointerId !== active.pid) return;
      var state = active;
      cleanupActive();
      if (!state.isCurrent) return; // plain tap on non-focused word/translation → keep normal click behavior
      armSuppressNextWordClick();
      releaseSuppressNextWordClickSoon();
      if (!state.hadOpenPopup) {
        showAyahPopup(e.clientX, e.clientY, state.ayahPair[0], state.ayahPair[1]);
      }
    }

    function onCancel(e) {
      if (!active || e.pointerId !== active.pid) return;
      cleanupActive();
      releaseSuppressNextWordClickSoon();
    }

    el.addEventListener("pointerdown", function (e) {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      var isTrEl = el.classList.contains("ayah-translation");
      var idxEl = isTrEl ? null : (el.dataset.idx !== undefined ? el : el.querySelector("[data-idx]"));
      var wordIdx = idxEl ? +idxEl.dataset.idx : NaN;
      var isCurrent = isTrEl ? isCurrentAyah(fixedAyahPair) : isCurrentWordIdx(wordIdx);
      var allowDirectSwipe = isAyahStyleView();
      if (!isCurrent && !allowDirectSwipe) return;
      var ayahPair = fixedAyahPair || getPageWordAyahList(currentPage)[wordIdx];
      if (!ayahPair) return;
      cleanupActive();
      var hadOpenPopup = !!(
        (ayahPopupEl && ayahPopupEl.classList.contains("open")) ||
        (wordPopupEl && wordPopupEl.classList.contains("open"))
      );
      active = {
        pid: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        isTrEl: isTrEl,
        isCurrent: isCurrent,
        ayahPair: ayahPair,
        pressTarget: e.target,
        hadOpenPopup: hadOpenPopup
      };
      cancelActiveWordPress = cleanupActive;
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      document.addEventListener("pointercancel", onCancel);
      if (isCurrent) {
        timer = setTimeout(function () {
          if (!active) return;
          var state = active;
          cleanupActive();
          armSuppressNextWordClick();
          beginSelection(state, state.startX, state.startY, true, false);
        }, LONG_PRESS_MS);
      }
    });
  }

  // ---------------- drag-to-select a word range (partial-ayah stabilo) ----------------
  // After the 500ms hold fires, finger moves extend a selection across word cells (tinted
  // .wsel) via elementFromPoint — document-level listeners because touch pointers are
  // implicitly captured by the origin word.
  var wordSel = null; // word: { kind:"word", s, a, originIdx, originW, curIdx, curW, … } · tr: { kind:"tr", s, a, blockEl, origin, cur, … }
  // pointerup (which ends a selection) fires BEFORE its trailing touchend, so the swipe
  // handler can't rely on wordSel alone — keep blocking page turns for a short window
  // after every selection ends too
  var SWIPE_LOCK_AFTER_SELECTION_MS = 2000;
  var swipeLockedUntil = 0;

  function swipeLocked() { return !!wordSel || Date.now() < swipeLockedUntil; }

  function wordElAtPoint(x, y) {
    var hit = document.elementFromPoint(x, y);
    if (!hit || !hit.closest) return null;
    if (hit.classList.contains("wgloss")) return hit;
    var w = hit.closest(".word, .ayah-word");
    if (!w) return null;
    if (w.classList.contains("ayah-word")) return w.querySelector(".word");
    return w.classList.contains("word") ? w : null;
  }

  function trWordAtPoint(x, y) {
    var hit = document.elementFromPoint(x, y);
    return hit && hit.closest ? hit.closest(".tr-word") : null;
  }

  function wordSelAyahOf(el) {
    var block = el.closest(".ayah-block");
    if (block) return [+block.dataset.surah, +block.dataset.ayah];
    return getPageWordAyahList(currentPage)[+el.dataset.idx] || null;
  }

  function tintWordSelection() {
    var container = document.getElementById("mushafPage");
    container.querySelectorAll(".wsel").forEach(function (el) { el.classList.remove("wsel"); });
    if (!wordSel) return;
    if (wordSel.kind === "tr") { // arti selection — a word range of the ayah's translation
      var tlo = Math.min(wordSel.origin, wordSel.cur);
      var thi = Math.max(wordSel.origin, wordSel.cur);
      wordSel.blockEl.querySelectorAll(".tr-word").forEach(function (el) {
        var t = +el.dataset.t;
        if (t >= tlo && t <= thi) el.classList.add("wsel");
      });
      return;
    }
    // arabic selection — only the arabic spans tint, never the glosses under them
    var lo = Math.min(wordSel.originIdx, wordSel.curIdx);
    var hi = Math.max(wordSel.originIdx, wordSel.curIdx);
    var scope = wordSel.blockEl || container;
    var list = null; // mushaf mode resolves ayahs through the page-wide idx list
    scope.querySelectorAll(".word").forEach(function (el) {
      var idx = +el.dataset.idx;
      if (idx < lo || idx > hi) return;
      var block = wordSel.blockEl || el.closest(".ayah-block");
      var pair = block ? [+block.dataset.surah, +block.dataset.ayah]
        : (list || (list = getPageWordAyahList(currentPage)))[idx];
      if (pair && pair[0] === wordSel.s && pair[1] === wordSel.a) el.classList.add("wsel");
    });
  }

  // Prevent native horizontal line scroll from hijacking an active stabilo drag on touchscreens.
  function wordSelTouchMove(e) {
    if (wordSel && e.touches.length === 1) e.preventDefault();
  }

  function attachWordSelListeners() {
    document.addEventListener("pointermove", wordSelMove);
    document.addEventListener("pointerup", wordSelEnd);
    document.addEventListener("pointercancel", wordSelCancel);
    document.addEventListener("touchmove", wordSelTouchMove, { passive: false });
  }

  function beginWordSelection(wordEl, ayahPair, startX, startY, fromDrag) {
    wordSel = {
      kind: "word", s: ayahPair[0], a: ayahPair[1],
      blockEl: wordEl.closest(".ayah-block"),
      originIdx: +wordEl.dataset.idx, originW: +wordEl.dataset.w,
      curIdx: +wordEl.dataset.idx, curW: +wordEl.dataset.w,
      lastX: startX, lastY: startY, anchorX: startX,
      dragged: !!fromDrag
    };
    tintWordSelection();
    attachWordSelListeners();
  }

  // arti selection over the ayah's full translation ("t" = word index within that text)
  function beginTrSelection(trWordEl, ayahPair, startX, startY, fromDrag) {
    wordSel = {
      kind: "tr", s: ayahPair[0], a: ayahPair[1], blockEl: trWordEl.closest(".ayah-block"),
      origin: +trWordEl.dataset.t, cur: +trWordEl.dataset.t,
      lastX: startX, lastY: startY, anchorX: startX,
      dragged: !!fromDrag
    };
    tintWordSelection();
    attachWordSelListeners();
  }

  function detachWordSel() {
    document.removeEventListener("pointermove", wordSelMove);
    document.removeEventListener("pointerup", wordSelEnd);
    document.removeEventListener("pointercancel", wordSelCancel);
    document.removeEventListener("touchmove", wordSelTouchMove);
  }

  function wordSelMove(e) {
    if (!wordSel) return;
    wordSel.lastX = e.clientX;
    wordSel.lastY = e.clientY;
    if (wordSel.kind === "tr") {
      var tw = trWordAtPoint(e.clientX, e.clientY);
      if (tw && tw.closest(".ayah-block") === wordSel.blockEl) {
        if (+tw.dataset.t !== wordSel.cur) {
          wordSel.cur = +tw.dataset.t;
          tintWordSelection();
        }
        wordSel.anchorX = e.clientX;
        return;
      }
      var tdx = e.clientX - wordSel.anchorX;
      if (!tdx) return;
      var tNext = wordSel.cur + (tdx > 0 ? 1 : -1);
      var tCell = wordSel.blockEl.querySelector('.tr-word[data-t="' + tNext + '"]');
      if (!tCell) return;
      if (Math.abs(tdx) < Math.max(12, tCell.getBoundingClientRect().width)) return;
      wordSel.cur = tNext;
      wordSel.anchorX = e.clientX;
      tintWordSelection();
      return;
    }
    var w = wordElAtPoint(e.clientX, e.clientY);
    if (w) {
      var pair = wordSelAyahOf(w);
      if (pair && pair[0] === wordSel.s && pair[1] === wordSel.a) {
        if (+w.dataset.idx !== wordSel.curIdx) {
          wordSel.curIdx = +w.dataset.idx;
          wordSel.curW = +w.dataset.w;
          tintWordSelection();
        }
        wordSel.anchorX = e.clientX;
        return;
      }
    }
    // the finger left the selectable words — extend by drag direction across line breaks
    var dx = e.clientX - wordSel.anchorX;
    if (!dx) return;
    var target = wordSel.curIdx + (dx < 0 ? 1 : -1);
    var cell = document.querySelector('.word[data-idx="' + target + '"]');
    if (!cell) return;
    var pair = wordSelAyahOf(cell);
    if (!pair || pair[0] !== wordSel.s || pair[1] !== wordSel.a) return; // ayah boundary
    var need = Math.max(12, cell.getBoundingClientRect().width);
    if (Math.abs(dx) < need) return;
    wordSel.curIdx = target;
    wordSel.curW = +cell.dataset.w;
    wordSel.anchorX = e.clientX;
    tintWordSelection();
  }

  // Silently cancel a freshly-armed (undragged) word selection when the user keeps holding
  // past 1 second to enter hold-and-drag page-turn mode.
  function abortWordSelectionSilently() {
    if (!wordSel) return;
    wordSel = null;
    detachWordSel();
    tintWordSelection();
  }

  // a vertical drag scrolls (touch-action:pan-y) and the browser reclaims the pointer —
  // land the selection softly at what was already picked instead of throwing it away
  function wordSelCancel() {
    if (!wordSel) return;
    var sel = wordSel;
    wordSel = null;
    swipeLockedUntil = Date.now() + SWIPE_LOCK_AFTER_SELECTION_MS;
    detachWordSel();
    tintWordSelection();
    releaseSuppressNextWordClickSoon();
    if (sel.kind === "tr") {
      if (sel.cur !== sel.origin) {
        showWordPopup(sel.lastX, sel.lastY, sel.s, sel.a, Math.min(sel.origin, sel.cur), Math.max(sel.origin, sel.cur), "tr");
      }
      return;
    }
    if (sel.curIdx !== sel.originIdx) {
      showWordPopup(sel.lastX, sel.lastY, sel.s, sel.a, Math.min(sel.originW, sel.curW), Math.max(sel.originW, sel.curW), "word");
    }
  }

  function wordSelEnd(e) {
    if (!wordSel) return;
    var sel = wordSel;
    wordSel = null;
    swipeLockedUntil = Date.now() + SWIPE_LOCK_AFTER_SELECTION_MS;
    detachWordSel();
    tintWordSelection();
    releaseSuppressNextWordClickSoon();
    if (sel.kind === "tr") {
      if (sel.cur !== sel.origin || sel.dragged) showWordPopup(e.clientX, e.clientY, sel.s, sel.a, Math.min(sel.origin, sel.cur), Math.max(sel.origin, sel.cur), "tr");
      else showAyahPopup(e.clientX, e.clientY, sel.s, sel.a); // held but never dragged
      return;
    }
    if (sel.curIdx === sel.originIdx && !sel.dragged) { // held but never dragged — the full-ayah popup
      showAyahPopup(e.clientX, e.clientY, sel.s, sel.a);
      return;
    }
    showWordPopup(e.clientX, e.clientY, sel.s, sel.a, Math.min(sel.originW, sel.curW), Math.max(sel.originW, sel.curW), "word");
  }

  // ---------------- selection popup (shown when a drag-selection releases) ----------------
  // Same chrome as the whole-ayah popup, but only the dragged text's row is shown —
  // "word" selections color the arabic words, "tr" selections a word range of the
  // ayah's full translation — and the note button writes a word-range note (arabic only).
  var wordPopupEl = null;

  function exactWordEntry(r) {
    for (var i = 0; i < wordHighlights.length; i++) {
      var e = wordHighlights[i];
      if (e.s === r.s && e.a === r.a && e.w1 === r.w1 && e.w2 === r.w2) return e;
    }
    return null;
  }

  function syncWordPopupState() {
    if (!wordPopupEl || !wordPopupEl.__range) return;
    var r = wordPopupEl.__range;
    var e = r.tr ? null : exactWordEntry(r);
    var te = r.tr ? exactTrEntry(r) : null;
    syncHlRows(wordPopupEl, function (target) {
      if (r.tr) return target === "tr" ? (te ? te.c : null) : null;
      return e ? e[target] : null;
    });
    wordPopupEl.querySelector(".ap-bm").textContent =
      isBookmarked(r.s, r.a) ? "🔖 Hapus markah ayat ini" : "🔖 Tandai ayat ini";
    if (!r.tr) wordPopupEl.querySelector(".ap-note").textContent =
      getWordNoteText(r.s, r.a, r.w1, r.w2) ? "📝 Edit catatan kata ini" : "📝 Catat kata terpilih";
  }

  function ensureWordPopup() {
    if (wordPopupEl) return wordPopupEl;
    wordPopupEl = document.createElement("div");
    wordPopupEl.className = "ayah-popup word-popup";
    var title = document.createElement("div");
    title.className = "whl-title";
    var bm = document.createElement("button");
    bm.type = "button";
    bm.className = "ap-wide ap-bm";
    bm.addEventListener("click", function () {
      var r = wordPopupEl.__range;
      if (r) toggleBookmark(r.s, r.a, ayahPageOrCurrent(r.s, r.a));
      hideWordPopup();
    });
    var note = document.createElement("button");
    note.type = "button";
    note.className = "ap-wide ap-note";
    note.addEventListener("click", function () {
      var r = wordPopupEl.__range;
      hideWordPopup();
      if (r && !r.tr) showNoteSheet(r.s, r.a, { w1: r.w1, w2: r.w2 });
    });
    function pickSide(target) {
      return function (color) {
        var r = wordPopupEl.__range;
        if (!r) return;
        if (r.tr) { // arti selection — a single color over the translation range
          if (target !== "tr") return;
          var te = exactTrEntry(r);
          setTrHighlight(r.s, r.a, r.t1, r.t2, color !== null && te && te.c === color ? null : color);
        } else {
          var e = exactWordEntry(r);
          setWordHighlight(r.s, r.a, r.w1, r.w2, target, color !== null && e && e[target] === color ? null : color);
        }
        syncWordPopupState();
      };
    }
    wordPopupEl.appendChild(title);
    wordPopupEl.appendChild(bm);
    wordPopupEl.appendChild(buildHlRow("Arab", "ar", pickSide("ar")));
    wordPopupEl.appendChild(buildHlRow("Arti", "tr", pickSide("tr")));
    wordPopupEl.appendChild(note);
    document.body.appendChild(wordPopupEl);
    document.addEventListener("pointerdown", function (e) {
      if (wordPopupEl.classList.contains("open") && !wordPopupEl.contains(e.target)) hideWordPopup();
    });
    window.addEventListener("scroll", hideWordPopup, { capture: true, passive: true });
    return wordPopupEl;
  }

  function hideWordPopup() {
    if (wordPopupEl) wordPopupEl.classList.remove("open");
  }

  function showWordPopup(x, y, surah, ayah, r1, r2, kind) {
    kind = kind || "word";
    var popup = ensureWordPopup();
    popup.__range = kind === "tr"
      ? { s: surah, a: ayah, t1: r1, t2: r2, tr: true }
      : { s: surah, a: ayah, w1: r1, w2: r2 };
    // arabic and arti are selected from their own text, so the popup offers only the row
    // for what was dragged; word-range notes exist for arabic selections only
    popup.querySelector('.ap-hl-row[data-hl-target="ar"]').style.display = kind === "word" ? "" : "none";
    popup.querySelector('.ap-hl-row[data-hl-target="tr"]').style.display = kind === "tr" ? "" : "none";
    popup.querySelector(".ap-note").style.display = kind === "word" ? "" : "none";
    popup.querySelector(".whl-title").textContent =
      (r2 - r1 + 1) + " kata " + (kind === "tr" ? "arti" : "Arab") + " terpilih · " + SURAH_META[surah - 1][2] + " " + surah + ":" + ayah;
    syncWordPopupState();
    popup.classList.add("open");
    popup.style.left = "0px";
    popup.style.top = "0px";
    var rect = popup.getBoundingClientRect();
    var left = Math.min(Math.max(8, x - rect.width / 2), window.innerWidth - rect.width - 8);
    var top = Math.min(Math.max(8, y - rect.height - 14), window.innerHeight - rect.height - 8);
    popup.style.left = left + "px";
    popup.style.top = top + "px";
  }

  // ---------------- note editor sheet ----------------
  var noteSheetEl = null;

  function ensureNoteSheet() {
    if (noteSheetEl) return noteSheetEl;
    noteSheetEl = document.createElement("div");
    noteSheetEl.className = "note-sheet";
    var card = document.createElement("div");
    card.className = "note-card";
    card.innerHTML =
      '<div class="note-title"></div>' +
      '<textarea class="note-input" rows="4" placeholder="Tulis catatan untuk ayat ini…"></textarea>' +
      '<div class="note-actions">' +
      '<button type="button" class="note-delete">Hapus</button>' +
      '<button type="button" class="note-cancel">Batal</button>' +
      '<button type="button" class="note-save">Simpan</button>' +
      '</div>';
    noteSheetEl.appendChild(card);
    noteSheetEl.querySelector(".note-cancel").addEventListener("click", hideNoteSheet);
    noteSheetEl.querySelector(".note-save").addEventListener("click", function () {
      var t = noteSheetEl.__target;
      if (t) {
        var value = noteSheetEl.querySelector(".note-input").value;
        if (t.range) setWordNote(t.surah, t.ayah, t.range.w1, t.range.w2, value);
        else setNote(t.surah, t.ayah, value);
        rerenderCurrentView(true); // the note markup is baked into the ayah/surah view render
      }
      hideNoteSheet();
    });
    noteSheetEl.querySelector(".note-delete").addEventListener("click", function () {
      var t = noteSheetEl.__target;
      if (t) {
        if (t.range) setWordNote(t.surah, t.ayah, t.range.w1, t.range.w2, null);
        else setNote(t.surah, t.ayah, null);
        rerenderCurrentView(true);
      }
      hideNoteSheet();
    });
    noteSheetEl.addEventListener("pointerdown", function (e) {
      if (e.target === noteSheetEl) hideNoteSheet(); // tap the dim backdrop to dismiss
    });
    document.body.appendChild(noteSheetEl);
    return noteSheetEl;
  }

  function hideNoteSheet() {
    if (noteSheetEl) noteSheetEl.classList.remove("open");
  }

  // ---------------- transliteration guide sheet (SKB 1987 / Kemenag RI) ----------------
  var translitGuideSheetEl = null;

  function ensureTranslitGuideSheet() {
    if (translitGuideSheetEl) return translitGuideSheetEl;
    translitGuideSheetEl = document.createElement("div");
    translitGuideSheetEl.className = "tg-sheet";
    translitGuideSheetEl.setAttribute("role", "dialog");
    translitGuideSheetEl.setAttribute("aria-modal", "true");
    translitGuideSheetEl.setAttribute("aria-label", "Panduan Transliterasi Arab–Latin");
    translitGuideSheetEl.innerHTML =
      '<div class="tg-card">' +
      '<div class="tg-header">' +
      '<div class="tg-title">Panduan Transliterasi Arab–Latin</div>' +
      '<button type="button" class="tg-close" aria-label="Tutup">&times;</button>' +
      '</div>' +
      '<div class="tg-body">' +
      '<div class="tg-section">' +
      '<h4>Ringkasan Cepat</h4>' +
      '<ul class="tg-quick">' +
      '<li>Titik bawah: <code>ḥ</code> (ح), <code>ṣ</code> (ص), <code>ḍ</code> (ض), <code>ṭ</code> (ط), <code>ẓ</code> (ظ)</li>' +
      '<li>Titik atas: <code>ṡ</code> (ث / ts), <code>ż</code> (ذ / dz)</li>' +
      '<li>Vokal panjang (mad): <code>ā</code>, <code>ī</code>, <code>ū</code></li>' +
      '<li>Lainnya: <code>‘</code> (ع), <code>’</code> (ء), <code>sy</code> (ش), <code>g</code> (غ)</li>' +
      '<li>Tanda kurung di akhir ayat seperti <code>(i)</code>, <code>(a)</code>, <code>(u)</code> adalah harakat yang dibaca mati saat waqaf.</li>' +
      '</ul>' +
      '</div>' +
      '<div class="tg-section">' +
      '<h4>Huruf Konsonan</h4>' +
      '<table class="tg-table">' +
      '<thead><tr><th>Arab</th><th>Nama</th><th>Latin</th><th>Catatan</th></tr></thead>' +
      '<tbody>' +
      '<tr><td class="tg-ar">ا</td><td>Alif</td><td class="tg-lat">—</td><td>Tidak dilambangkan</td></tr>' +
      '<tr><td class="tg-ar">ب</td><td>Ba</td><td class="tg-lat"><code>b</code></td><td></td></tr>' +
      '<tr><td class="tg-ar">ت</td><td>Ta</td><td class="tg-lat"><code>t</code></td><td></td></tr>' +
      '<tr><td class="tg-ar">ث</td><td>Ṡa</td><td class="tg-lat"><code>ṡ</code></td><td>Titik atas (ts)</td></tr>' +
      '<tr><td class="tg-ar">ج</td><td>Jim</td><td class="tg-lat"><code>j</code></td><td></td></tr>' +
      '<tr><td class="tg-ar">ح</td><td>Ḥa</td><td class="tg-lat"><code>ḥ</code></td><td>Titik bawah</td></tr>' +
      '<tr><td class="tg-ar">خ</td><td>Kha</td><td class="tg-lat"><code>kh</code></td><td></td></tr>' +
      '<tr><td class="tg-ar">د</td><td>Dal</td><td class="tg-lat"><code>d</code></td><td></td></tr>' +
      '<tr><td class="tg-ar">ذ</td><td>Żal</td><td class="tg-lat"><code>ż</code></td><td>Titik atas (dz)</td></tr>' +
      '<tr><td class="tg-ar">ر</td><td>Ra</td><td class="tg-lat"><code>r</code></td><td></td></tr>' +
      '<tr><td class="tg-ar">ز</td><td>Zai</td><td class="tg-lat"><code>z</code></td><td></td></tr>' +
      '<tr><td class="tg-ar">س</td><td>Sin</td><td class="tg-lat"><code>s</code></td><td></td></tr>' +
      '<tr><td class="tg-ar">ش</td><td>Syin</td><td class="tg-lat"><code>sy</code></td><td></td></tr>' +
      '<tr><td class="tg-ar">ص</td><td>Ṣad</td><td class="tg-lat"><code>ṣ</code></td><td>Titik bawah</td></tr>' +
      '<tr><td class="tg-ar">ض</td><td>Ḍad</td><td class="tg-lat"><code>ḍ</code></td><td>Titik bawah</td></tr>' +
      '<tr><td class="tg-ar">ط</td><td>Ṭa</td><td class="tg-lat"><code>ṭ</code></td><td>Titik bawah</td></tr>' +
      '<tr><td class="tg-ar">ظ</td><td>Ẓa</td><td class="tg-lat"><code>ẓ</code></td><td>Titik bawah</td></tr>' +
      '<tr><td class="tg-ar">ع</td><td>‘Ain</td><td class="tg-lat"><code>‘</code></td><td>Apostrof terbalik</td></tr>' +
      '<tr><td class="tg-ar">غ</td><td>Gain</td><td class="tg-lat"><code>g</code></td><td>Sebagian gaya memakai gh</td></tr>' +
      '<tr><td class="tg-ar">ف</td><td>Fa</td><td class="tg-lat"><code>f</code></td><td></td></tr>' +
      '<tr><td class="tg-ar">ق</td><td>Qaf</td><td class="tg-lat"><code>q</code></td><td></td></tr>' +
      '<tr><td class="tg-ar">ك</td><td>Kaf</td><td class="tg-lat"><code>k</code></td><td></td></tr>' +
      '<tr><td class="tg-ar">ل</td><td>Lam</td><td class="tg-lat"><code>l</code></td><td></td></tr>' +
      '<tr><td class="tg-ar">م</td><td>Mim</td><td class="tg-lat"><code>m</code></td><td></td></tr>' +
      '<tr><td class="tg-ar">ن</td><td>Nun</td><td class="tg-lat"><code>n</code></td><td></td></tr>' +
      '<tr><td class="tg-ar">و</td><td>Wau</td><td class="tg-lat"><code>w</code></td><td></td></tr>' +
      '<tr><td class="tg-ar">هـ</td><td>Ha</td><td class="tg-lat"><code>h</code></td><td></td></tr>' +
      '<tr><td class="tg-ar">ء</td><td>Hamzah</td><td class="tg-lat"><code>’</code></td><td>Awal kata sering tidak ditulis</td></tr>' +
      '<tr><td class="tg-ar">ي</td><td>Ya</td><td class="tg-lat"><code>y</code></td><td></td></tr>' +
      '</tbody>' +
      '</table>' +
      '</div>' +
      '<div class="tg-section">' +
      '<h4>Vokal &amp; Diftong</h4>' +
      '<table class="tg-table">' +
      '<thead><tr><th>Tanda</th><th>Jenis</th><th>Latin</th><th>Contoh</th></tr></thead>' +
      '<tbody>' +
      '<tr><td class="tg-ar">ـَ</td><td>Fatḥah</td><td class="tg-lat"><code>a</code></td><td>kataba</td></tr>' +
      '<tr><td class="tg-ar">ـِ</td><td>Kasrah</td><td class="tg-lat"><code>i</code></td><td>‘alima</td></tr>' +
      '<tr><td class="tg-ar">ـُ</td><td>Ḍammah</td><td class="tg-lat"><code>u</code></td><td>kutiba</td></tr>' +
      '<tr><td class="tg-ar">ـَا / ـَى</td><td>Mad panjang</td><td class="tg-lat"><code>ā</code></td><td>qāla</td></tr>' +
      '<tr><td class="tg-ar">ـِي</td><td>Mad panjang</td><td class="tg-lat"><code>ī</code></td><td>raḥīm</td></tr>' +
      '<tr><td class="tg-ar">ـُو</td><td>Mad panjang</td><td class="tg-lat"><code>ū</code></td><td>yaqūl</td></tr>' +
      '<tr><td class="tg-ar">ـَوْ</td><td>Diftong</td><td class="tg-lat"><code>au</code></td><td>yaum</td></tr>' +
      '<tr><td class="tg-ar">ـَيْ</td><td>Diftong</td><td class="tg-lat"><code>ai</code></td><td>gair, ilaihim</td></tr>' +
      '</tbody>' +
      '</table>' +
      '</div>' +
      '<div class="tg-section">' +
      '<h4>Aturan Khusus</h4>' +
      '<ul class="tg-notes">' +
      '<li><strong>Tasydid (<span class="tg-ar-inline" dir="rtl" lang="ar">&#x0640;&#x0651;</span>):</strong> huruf digandakan, mis. <em>ar-raḥmān</em>, <em>iyyāka</em>, <em>aḍ-ḍāllīn</em>.</li>' +
      '<li><strong>Ta marbūṭah (ة):</strong> <code>t</code> saat dibaca sambung (<em>ni‘matullāh</em>), <code>h</code> saat waqaf (<em>raḥmah</em>).</li>' +
      '<li><strong>Alif lam (ال):</strong> Qamariyah ditulis <code>al-</code> (<em>al-ḥamdu</em>); Syamsiyah melebur ke huruf berikutnya (<em>ar-raḥmān</em>, <em>an-nās</em>).</li>' +
      '<li><strong>Wasal &amp; waqaf:</strong> harakat terakhir dalam kurung seperti <em>raḥīm(i)</em> tetap dibaca mati bila berhenti di akhir ayat.</li>' +
      '</ul>' +
      '</div>' +
      '<div class="tg-credit">Acuan: Pedoman Transliterasi Arab–Latin SKB Menag &amp; Mendikbud RI No. 158/1987 dan No. 0543b/U/1987 (data: equran.id).</div>' +
      '</div>' +
      '</div>';
    translitGuideSheetEl.querySelector(".tg-close").addEventListener("click", hideTranslitGuide);
    translitGuideSheetEl.addEventListener("pointerdown", function (e) {
      if (e.target === translitGuideSheetEl) hideTranslitGuide();
    });
    document.body.appendChild(translitGuideSheetEl);
    return translitGuideSheetEl;
  }

  function hideTranslitGuide() {
    if (translitGuideSheetEl) translitGuideSheetEl.classList.remove("open");
  }

  function showTranslitGuide() {
    var sheet = ensureTranslitGuideSheet();
    sheet.classList.add("open");
  }

  var waqafIbtidaGuideSheetEl = null;

  function ensureWaqafIbtidaGuideSheet() {
    if (waqafIbtidaGuideSheetEl) return waqafIbtidaGuideSheetEl;
    waqafIbtidaGuideSheetEl = document.createElement("div");
    waqafIbtidaGuideSheetEl.className = "tg-sheet";
    waqafIbtidaGuideSheetEl.setAttribute("role", "dialog");
    waqafIbtidaGuideSheetEl.setAttribute("aria-modal", "true");
    waqafIbtidaGuideSheetEl.setAttribute("aria-label", "Panduan Waqaf dan Ibtida'");
    waqafIbtidaGuideSheetEl.innerHTML =
      '<div class="tg-card">' +
      '<div class="tg-header">' +
      '<span>Panduan Waqaf &amp; Ibtida\'</span>' +
      '<button type="button" class="tg-close" aria-label="Tutup">&times;</button>' +
      '</div>' +
      '<div class="tg-body">' +
      '<div class="tg-section">' +
      '<h4>Cara Membaca Tanda</h4>' +
      '<ul class="tg-notes">' +
      '<li><span class="wi-legend-chip stop"><svg viewBox="0 0 14 14" width="12" height="12" aria-hidden="true"><circle cx="7" cy="7" r="5.1" fill="#fde047" stroke="#2563eb" stroke-width="1.4"/></svg> Lingkaran kuning-biru</span> di atas-kiri kata menandai <strong>titik Waqaf (berhenti)</strong> di tengah ayat ketika napas tidak cukup melanjutkan hingga tanda waqaf/akhir ayat.</li>' +
      '<li><span class="wi-legend-chip"><svg viewBox="0 0 12 12" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M6.3 2.1A4.1 4.1 0 1 1 2.2 6.8h1.5a2.6 2.6 0 1 0 2.6-3.2V5L3.3 2.8 6.3.6v1.5z"/></svg> Ikon mulai ulang</span> di atas-kanan kata menandai <strong>titik Ibtida\' (mengulang)</strong>: setelah berhenti di tanda lingkaran, mulai kembali bacaan dari kata ini agar keutuhan makna ayat tetap terjaga.</li>' +
      '<li><span class="wi-legend-chip"><svg viewBox="0 0 26 14" width="22" height="12" aria-hidden="true"><circle cx="6.5" cy="7" r="4.8" fill="#fde047" stroke="#2563eb" stroke-width="1.4"/><path fill="#5eead4" d="M19.3 3.1A4.1 4.1 0 1 1 15.2 7.8h1.5a2.6 2.6 0 1 0 2.6-3.2V6l-3-2.2 3-2.2v1.5z"/></svg> Berhenti kiri &amp; ulang kanan</span> berarti berhenti pada kata tersebut lalu mengulang dari <strong>kata itu sendiri</strong> (atau kata itu menjadi titik berhenti sekaligus titik awal ulang).</li>' +
      '<li>Hanya titik <strong>berhenti &amp; mengulang (Ibtida\')</strong> yang ditampilkan agar tata letak 15 baris Mushaf tetap bersih dan tidak bentrok dengan garis fokus.</li>' +
      '</ul>' +
      '</div>' +
      '<div class="tg-section">' +
      '<h4>Sumber Data &amp; Qari Rujukan</h4>' +
      '<ul class="tg-notes">' +
      '<li>Prioritas utama mengikuti <strong>Mishary Rashid Alafasy</strong> (selaras dengan audio karaoke aplikasi), dilengkapi konsensus 5 qari riwayat Hafs: <strong>Al-Husary (Murattal &amp; Mujawwad)</strong>, <strong>Al-Minshawi</strong>, <strong>Abdul Basit</strong>, dan <strong>Abdullah Basfar</strong>.</li>' +
      '<li>Arahkan/tahan pada kata bertanda untuk melihat qari rujukan dan nomor kata tempat mengulang.</li>' +
      '</ul>' +
      '</div>' +
      '<div class="tg-credit">Sumber waktu bacaan: <a href="https://qud.dev" target="_blank" rel="noopener">QUD Technologies - Qur\'anic Universal Audio</a> di bawah <a href="https://github.com/QUD-Technologies/quranic-universal-audio/blob/main/LICENSE" target="_blank" rel="noopener">QUA Dataset License 1.0</a>. Fitur ini tersedia gratis tanpa batasan.</div>' +
      '</div>' +
      '</div>';
    waqafIbtidaGuideSheetEl.querySelector(".tg-close").addEventListener("click", hideWaqafIbtidaGuide);
    waqafIbtidaGuideSheetEl.addEventListener("pointerdown", function (e) {
      if (e.target === waqafIbtidaGuideSheetEl) hideWaqafIbtidaGuide();
    });
    document.body.appendChild(waqafIbtidaGuideSheetEl);
    return waqafIbtidaGuideSheetEl;
  }

  function hideWaqafIbtidaGuide() {
    if (waqafIbtidaGuideSheetEl) waqafIbtidaGuideSheetEl.classList.remove("open");
  }

  function showWaqafIbtidaGuide() {
    var sheet = ensureWaqafIbtidaGuideSheet();
    sheet.classList.add("open");
  }

  var printSheetEl = null;
  var printMode = "trace";
  var printGuideLines = true;

  function applyPrintBodyClasses(active) {
    document.body.classList.remove("print-mode-normal", "print-mode-trace", "print-mode-imla", "print-guide-lines");
    if (!active) return;
    document.body.classList.add("print-mode-" + printMode);
    if (printGuideLines) document.body.classList.add("print-guide-lines");
    var container = document.getElementById("mushafPage");
    if (container && printMode === "imla") {
      var hintLimit = Math.max(1, hintWordCount || 0);
      container.querySelectorAll(".word[data-w], .aw-ar[data-w]").forEach(function (el) {
        el.classList.toggle("print-hint", (+el.dataset.w) <= hintLimit);
      });
    }
  }

  function formatPrintMetaText(surahsOnPage) {
    if (isSurahMode()) {
      var m = SURAH_META[currentSurah - 1];
      return (m ? m[2] + " · " : "") + "Surah " + currentSurah + " / " + TOTAL_SURAHS;
    }
    var list = (surahsOnPage && surahsOnPage.length) ? surahsOnPage : pageSurahNumbers(currentPage);
    var names = list.map(function (n) { return SURAH_META[n - 1][2]; }).join(" · ");
    return (names ? names + " · " : "") + "Halaman " + currentPage + " / " + TOTAL_PAGES;
  }

  function ensurePrintSheet() {
    if (printSheetEl) return printSheetEl;
    printSheetEl = document.createElement("div");
    printSheetEl.className = "print-sheet";
    printSheetEl.setAttribute("role", "dialog");
    printSheetEl.setAttribute("aria-modal", "true");
    printSheetEl.setAttribute("aria-label", "Cetak Halaman / Latihan Menulis");
    printSheetEl.innerHTML =
      '<div class="print-card">' +
      '<div class="print-card-header">' +
      '<div class="print-card-title">Cetak Halaman / Latihan Menulis</div>' +
      '<button type="button" class="print-card-close" aria-label="Tutup">&times;</button>' +
      '</div>' +
      '<div class="print-card-body">' +
      '<div class="print-meta" id="printMetaInfo"></div>' +
      '<label class="print-opt"><input type="radio" name="printMode" value="trace" checked>' +
      '<span><span class="print-opt-title">Jiplak (Tracing)</span><span class="print-opt-desc">Huruf dicetak samar agar mudah ditebalkan dengan pena/pensil</span></span></label>' +
      '<label class="print-opt"><input type="radio" name="printMode" value="normal">' +
      '<span><span class="print-opt-title">Mushaf / Ayat Normal</span><span class="print-opt-desc">Teks tampil jelas dan utuh (tanpa blur hafalan)</span></span></label>' +
      '<label class="print-opt"><input type="radio" name="printMode" value="imla">' +
      '<span><span class="print-opt-title">Tes Hafalan (Hint / Imla\')</span><span class="print-opt-desc">Hanya kata pertama tiap ayat yang tampil, sisanya garis kosong</span></span></label>' +
      '<label class="print-check"><input type="checkbox" id="printGuideCheck" checked><span>Sertakan garis bantu tulis</span></label>' +
      '<div class="print-actions">' +
      '<button type="button" class="chip" id="printCancelBtn">Batal</button>' +
      '<button type="button" class="print-go" id="printConfirmBtn">Cetak / Simpan PDF</button>' +
      '</div>' +
      '</div>' +
      '</div>';
    printSheetEl.querySelector(".print-card-close").addEventListener("click", hidePrintSheet);
    printSheetEl.querySelector("#printCancelBtn").addEventListener("click", hidePrintSheet);
    printSheetEl.addEventListener("pointerdown", function (e) {
      if (e.target === printSheetEl) hidePrintSheet();
    });
    printSheetEl.querySelectorAll('input[name="printMode"]').forEach(function (r) {
      r.addEventListener("change", function (e) {
        if (e.target.checked) printMode = e.target.value;
      });
    });
    printSheetEl.querySelector("#printGuideCheck").addEventListener("change", function (e) {
      printGuideLines = !!e.target.checked;
    });
    printSheetEl.querySelector("#printConfirmBtn").addEventListener("click", function () {
      hidePrintSheet();
      updatePrintPageHeader();
      applyPrintBodyClasses(true);
      setTimeout(function () { window.print(); }, 60);
    });
    document.body.appendChild(printSheetEl);
    return printSheetEl;
  }

  function hidePrintSheet() {
    if (printSheetEl) printSheetEl.classList.remove("open");
  }

  function showPrintSheet() {
    var sheet = ensurePrintSheet();
    var metaEl = sheet.querySelector("#printMetaInfo");
    if (metaEl) metaEl.textContent = formatPrintMetaText();
    sheet.classList.add("open");
  }

  function updatePrintPageHeader(surahsOnPage) {
    var headerEl = document.getElementById("printPageHeader");
    if (!headerEl) return;
    var list = isSurahMode()
      ? [currentSurah]
      : ((surahsOnPage && surahsOnPage.length) ? surahsOnPage : pageSurahNumbers(currentPage));
    var surahText = list.map(function (n) {
      var m = SURAH_META[n - 1];
      return '<span class="print-ph-item" dir="ltr"><span>' + escapeHtml(m[2]) + '</span><span class="print-ph-ar" dir="rtl">' + escapeHtml(m[1]) + '</span></span>';
    }).join('<span aria-hidden="true">·</span>');
    var unitLabel = isSurahMode()
      ? ("Surah " + currentSurah + " / " + TOTAL_SURAHS)
      : ("Halaman " + currentPage + " / " + TOTAL_PAGES);
    headerEl.innerHTML =
      '<div class="print-ph-surah">' + (surahText || "Mushaf Hifz") + '</div>' +
      '<div class="print-ph-page">' + unitLabel + '</div>';
  }

  window.addEventListener("beforeprint", function () {
    updatePrintPageHeader();
    if (!document.body.classList.contains("print-mode-normal") &&
        !document.body.classList.contains("print-mode-trace") &&
        !document.body.classList.contains("print-mode-imla")) {
      applyPrintBodyClasses(true);
    }
  });
  window.addEventListener("afterprint", function () {
    applyPrintBodyClasses(false);
  });

  // range ({w1,w2}) targets a word-range note ("catatan kata") instead of the whole ayah
  function showNoteSheet(surah, ayah, range) {
    var sheet = ensureNoteSheet();
    sheet.__target = { surah: surah, ayah: ayah, range: range || null };
    sheet.querySelector(".note-title").textContent =
      SURAH_META[surah - 1][2] + " · Ayat " + ayah + (range ? " · kata " + range.w1 + "-" + range.w2 : "");
    var input = sheet.querySelector(".note-input");
    input.value = range ? getWordNoteText(surah, ayah, range.w1, range.w2) : getNoteText(surah, ayah);
    sheet.classList.add("open");
    input.focus();
  }

  // ---------------- reader shell ----------------
  var readerScroll = null; // the element that actually scrolls (set in buildReaderShell)

  function buildReaderShell() {
    // .reveal-controls is a sibling of .reader-scroll (position:fixed, see style.css) so it
    // stays put while .reader-scroll scrolls/zooms/pans underneath it. All other controls
    // (view mode, content toggles, sizes, hint words) live in the right settings panel.
    reader.innerHTML =
      '<div class="reader-scroll" id="readerScroll">' +
      '<div class="page-curl-stage" id="pageCurlStage">' +
      '<div class="page-curl-under" id="pageCurlUnder" aria-hidden="true">' +
      '<span class="page-curl-badge" id="pageCurlBadge"></span>' +
      '</div>' +
      '<div class="print-page-header" id="printPageHeader" aria-hidden="true"></div>' +
      '<div class="mushaf-page" id="mushafPage"></div>' +
      '<div class="page-curl-roll" id="pageCurlRoll" aria-hidden="true"></div>' +
      '</div>' +
      '</div>' +
      '<div class="reveal-controls">' +
      '<button id="spaceBtnL" class="step minor" title="Lanjut">ف</button>' +
      '<button id="nextPage" class="minor" title="Hal. Berikutnya">‹«</button>' +
      '<button id="revealAll" class="minor" title="Tampilkan semua">📖</button>' +
      '<button id="ayahBtn" class="minor" title="Lanjut 1 Ayat">(١) ⏮</button>' +
      // Bacaan activity only — moves the focus to the next mushaf line (see kegiatanMode).
      // Hidden in Hafalan, where the reveal cursor advances word-by-word instead.
      '<button id="lineBtn" class="minor" title="Lanjut 1 baris">↵</button>' +
      '<button id="spaceBtn" class="step" title="Lanjut">(افتح)</button>' +
      '<button id="backspaceBtn" class="minor" title="Ulangi">⌫</button>' +
      '<button id="hideAll" class="minor" title="Ulang Semua">↺</button>' +
      '<button id="prevPage" class="minor" title="Hal. Sebelumnya">»›</button>' +
      // immersive-mode exit — sits at the inline end, right beside the previous-page button
      // (see style.css: it's display:none outside .immersive, so it costs nothing in normal
      // mode). Icon ⤢ = "shrink back to windowed".
      '<button id="immersiveExit" class="minor" title="Keluar layar penuh">⤢</button>' +
      '<button id="spaceBtnR" class="step minor" title="Lanjut">ف</button>' +
      '</div>';
    readerScroll = document.getElementById("readerScroll");
    mushafPageEl = document.getElementById("mushafPage");
    wirePinchZoom(readerScroll);
    wireSwipeNavigation(readerScroll);

    document.getElementById("revealAll").addEventListener("click", function () {
      setActiveCursor(countActiveWords());
      updatePageRevealInPlace(true);
    });
    document.getElementById("hideAll").addEventListener("click", function () {
      setActiveCursor(0);
      updatePageRevealInPlace(true);
    });
    document.getElementById("spaceBtn").addEventListener("click", function () { if (kegiatanMode === "bacaan") moveFocus(1); else moveCursor(1); });
    document.getElementById("spaceBtnL").addEventListener("click", function () { if (kegiatanMode === "bacaan") moveFocus(1); else moveCursor(1); });
    document.getElementById("spaceBtnR").addEventListener("click", function () { if (kegiatanMode === "bacaan") moveFocus(1); else moveCursor(1); });
    document.getElementById("backspaceBtn").addEventListener("click", function () { if (kegiatanMode === "bacaan") moveFocus(-1); else moveCursor(-1); });
    document.getElementById("ayahBtn").addEventListener("click", function () { if (kegiatanMode === "bacaan") focusNextAyah(); else revealNextAyah(); });
    // "Lanjut 1 baris" — Bacaan only (hidden in Hafalan by CSS). advanceToNextPage() is the
    // shared "continue onto the next page" path used by Lanjut, so focus stays continuous.
    document.getElementById("lineBtn").addEventListener("click", function () {
      if (kegiatanMode === "bacaan") focusNextLine();
    });
    document.getElementById("prevPage").addEventListener("click", function () {
      if (isSurahMode()) goToSurah(currentSurah - 1);
      else goToPage(currentPage - 1);
    });
    document.getElementById("nextPage").addEventListener("click", function () {
      if (isSurahMode()) goToSurah(currentSurah + 1);
      else goToPage(currentPage + 1);
    });
    document.getElementById("immersiveExit").addEventListener("click", function () { setImmersive(false); });

    // the rail's bottom-of-page trigger (immersive mode only — updateImmersiveRail no-ops
    // otherwise). Passive: it only reads scrollTop, never prevents the scroll.
    readerScroll.addEventListener("scroll", scheduleImmersiveRailUpdate, { passive: true });

    syncFixedBarOffsets();
  }

  // ---------------- settings panel (right edge) ----------------

  // The Android app is a thin Capacitor webview over this same hosted page, and its HTTP
  // cache can keep serving a stale build long after GitHub Pages has the new one. This
  // fetches the deployed index.html under a unique query (bypasses both the local cache
  // and the CDN edge), compares the app-version meta stamped by build/make-www.js, and
  // on a mismatch reloads under a fresh ?v= URL — which also pulls the freshly-stamped
  // asset URLs, so nothing stale survives the reload.
  function checkForUpdate() {
    var btn = document.getElementById("checkUpdate");
    var status = document.getElementById("updateStatus");
    var meta = document.querySelector('meta[name="app-version"]');
    var local = meta ? meta.content : "";
    btn.disabled = true;
    status.textContent = "Memeriksa…";
    fetch("index.html?cb=" + Date.now(), { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.text(); })
      .then(function (text) {
        var m = text.match(/<meta\s+name="app-version"\s+content="([^"]*)"/);
        var remote = m ? m[1] : "";
        if (remote && remote !== local) {
          status.textContent = "Versi baru ditemukan — memuat…";
          location.replace("?v=" + encodeURIComponent(remote));
        } else {
          status.textContent = remote ? "Sudah versi terbaru ✓" : "Server tidak melaporkan versi";
          btn.disabled = false;
        }
      })
      .catch(function () {
        status.textContent = "Gagal memeriksa — periksa koneksi";
        btn.disabled = false;
      });
  }

  function wireSettingsPanel() {
    document.getElementById("viewByMushaf").addEventListener("click", function () { setViewMode("mushaf"); });
    document.getElementById("viewByAyat").addEventListener("click", function () { setViewMode("ayah"); });
    var viewBySurahBtn = document.getElementById("viewBySurah");
    if (viewBySurahBtn) viewBySurahBtn.addEventListener("click", function () { setViewMode("surah"); });
    document.getElementById("navPanelMultiTab").addEventListener("click", function () { setNavPanelMode("multitab"); });
    document.getElementById("navPanelMultiCek").addEventListener("click", function () { setNavPanelMode("multicek"); });
    document.getElementById("immersiveToggle").addEventListener("change", function (e) { setImmersive(e.target.checked); });
    document.getElementById("checkUpdate").addEventListener("click", checkForUpdate);

    document.getElementById("contentTranslit").addEventListener("change", function (e) { setContentPref("translit", e.target.checked); });
    document.getElementById("translitGuideBtn").addEventListener("click", showTranslitGuide);
    var printBtn = document.getElementById("printPageBtn");
    if (printBtn) printBtn.addEventListener("click", showPrintSheet);
    document.getElementById("contentTranslation").addEventListener("change", function (e) { setContentPref("translation", e.target.checked); });
    document.getElementById("contentWordGloss").addEventListener("change", function (e) { setContentPref("wordGloss", e.target.checked); });
    document.getElementById("contentTajweed").addEventListener("change", function (e) { setContentPref("tajweed", e.target.checked); });
    var wiCb = document.getElementById("contentWaqafIbtida");
    if (wiCb) wiCb.addEventListener("change", function (e) { setContentPref("waqafIbtida", e.target.checked); });
    var wiGuideBtn = document.getElementById("waqafIbtidaGuideBtn");
    if (wiGuideBtn) wiGuideBtn.addEventListener("click", showWaqafIbtidaGuide);

    document.getElementById("kegiatanHafalan").addEventListener("change", function (e) {
      if (e.target.checked) setKegiatan("hafalan");
    });
    document.getElementById("kegiatanBacaan").addEventListener("change", function (e) {
      if (e.target.checked) setKegiatan("bacaan");
    });

    document.getElementById("keterlihatanSlider").addEventListener("input", function (e) {
      setKeterlihatan(parseInt(e.target.value, 10));
    });

    document.getElementById("arabicSizeSlider").addEventListener("input", function (e) {
      setAyahFontScale(parseFloat(e.target.value));
    });
    document.getElementById("translationSizeSlider").addEventListener("input", function (e) {
      setTranslationFontScale(parseFloat(e.target.value));
    });

    var arabicFontSelect = document.getElementById("arabicFontSelect");
    arabicFontSelect.value = arabicFont;
    arabicFontSelect.addEventListener("change", function () {
      setArabicFont(arabicFontSelect.value);
    });

    var hintWordSelect = document.getElementById("hintWordSelect");
    hintWordSelect.value = String(hintWordCount);
    hintWordSelect.addEventListener("change", function () {
      setHintWordCount(parseInt(hintWordSelect.value, 10) || 0);
    });

    var settingsPanel = document.getElementById("settingsPanel");
    document.getElementById("toggleSettings").addEventListener("click", function () {
      settingsPanel.classList.toggle("open");
    });
    document.getElementById("settingsClose").addEventListener("click", function () {
      settingsPanel.classList.remove("open");
    });

    applyViewModeUI();
    applyNavPanelModeUI();
    applyAyahFontScale();
    applyTranslationFontScale();
    applyArabicFont();
    applyContentPrefsUI();
    applyKegiatanUI();
    applyTingkatanSembunyiUI();
    applyImmersiveUI();
    wireSettingProfiles();
  }

  // ---------------- setting profiles (all settings except bookmarks, notes, highlights) ----------------
  var SETTING_PROFILES_KEY = "mushafHifzSettingProfiles";

  function loadSettingProfilesStore() {
    try {
      var raw = JSON.parse(localStorage.getItem(SETTING_PROFILES_KEY));
      if (raw && typeof raw === "object" && raw.profiles && typeof raw.profiles === "object") {
        return { active: typeof raw.active === "string" ? raw.active : "", profiles: raw.profiles };
      }
    } catch (e) { /* corrupt/unavailable */ }
    return { active: "", profiles: Object.create(null) };
  }

  function saveSettingProfilesStore(store) {
    try {
      localStorage.setItem(SETTING_PROFILES_KEY, JSON.stringify(store));
    } catch (e) { /* storage unavailable or full */ }
  }

  function captureCurrentSettings() {
    return {
      viewMode: viewMode,
      navPanelMode: navPanelMode,
      immersive: !!immersive,
      kegiatanMode: kegiatanMode,
      keterlihatan: keterlihatanLevel,
      contentPrefs: {
        translit: !!contentPrefs.translit,
        translation: !!contentPrefs.translation,
        wordGloss: !!contentPrefs.wordGloss,
        tajweed: !!contentPrefs.tajweed
      },
      arabicFont: arabicFont,
      ayahFontScale: ayahFontScale,
      translationFontScale: translationFontScale,
      hintWordCount: hintWordCount,
      audioPrefs: {
        tapPlay: !!audioPrefs.tapPlay,
        syncReveal: !!audioPrefs.syncReveal,
        autoScroll: !!audioPrefs.autoScroll,
        repeat: audioPrefs.repeat,
        repeatMode: audioPrefs.repeatMode,
        speed: audioPrefs.speed
      }
    };
  }

  function applySettingsSnapshot(snap) {
    if (!snap || typeof snap !== "object") return;

    if (snap.viewMode === "mushaf" || snap.viewMode === "ayah" || snap.viewMode === "surah") {
      viewMode = snap.viewMode;
      try { localStorage.setItem(VIEW_MODE_KEY, viewMode); } catch (e) {}
      resetPageZoom();
    }
    if (snap.navPanelMode === "multitab" || snap.navPanelMode === "multicek") {
      navPanelMode = snap.navPanelMode;
      try { localStorage.setItem(NAV_PANEL_MODE_KEY, navPanelMode); } catch (e) {}
      applyNavPanelModeUI();
    }
    if (typeof snap.immersive === "boolean") {
      immersive = snap.immersive;
      try { localStorage.setItem(IMMERSIVE_KEY, immersive ? "1" : "0"); } catch (e) {}
    }
    if (snap.kegiatanMode === "hafalan" || snap.kegiatanMode === "bacaan") {
      kegiatanMode = snap.kegiatanMode;
      try { localStorage.setItem(KEGIATAN_KEY, kegiatanMode); } catch (e) {}
      if (kegiatanMode !== "bacaan") { focusRange = null; focusAfterNav = null; clearBacaanFocus(); }
    }
    if (typeof snap.keterlihatan === "number" || typeof snap.tingkatanSembunyiMode === "string") {
      var rawK = (typeof snap.keterlihatan === "number") ? snap.keterlihatan : snap.tingkatanSembunyiMode;
      keterlihatanLevel = normalizeKeterlihatan(rawK);
      try { localStorage.setItem(TINGKATAN_SEMBUNYI_KEY, String(keterlihatanLevel)); } catch (e) {}
    }
    if (snap.contentPrefs && typeof snap.contentPrefs === "object") {
      if (typeof snap.contentPrefs.translit === "boolean") contentPrefs.translit = snap.contentPrefs.translit;
      if (typeof snap.contentPrefs.translation === "boolean") contentPrefs.translation = snap.contentPrefs.translation;
      if (typeof snap.contentPrefs.wordGloss === "boolean") contentPrefs.wordGloss = snap.contentPrefs.wordGloss;
      if (typeof snap.contentPrefs.tajweed === "boolean") contentPrefs.tajweed = snap.contentPrefs.tajweed;
      try { localStorage.setItem(CONTENT_PREFS_KEY, JSON.stringify(contentPrefs)); } catch (e) {}
    }
    if (typeof snap.arabicFont === "string" && ARABIC_FONTS[snap.arabicFont]) {
      arabicFont = snap.arabicFont;
      try { localStorage.setItem(ARABIC_FONT_KEY, arabicFont); } catch (e) {}
    }
    if (typeof snap.ayahFontScale === "number" && isFinite(snap.ayahFontScale)) {
      ayahFontScale = Math.max(AYAH_FONT_SCALE_MIN, Math.min(AYAH_FONT_SCALE_MAX, Math.round(snap.ayahFontScale * 100) / 100));
      try { localStorage.setItem(AYAH_FONT_SCALE_KEY, String(ayahFontScale)); } catch (e) {}
    }
    if (typeof snap.translationFontScale === "number" && isFinite(snap.translationFontScale)) {
      translationFontScale = Math.max(AYAH_FONT_SCALE_MIN, Math.min(AYAH_FONT_SCALE_MAX, Math.round(snap.translationFontScale * 100) / 100));
      try { localStorage.setItem(TRANSLATION_FONT_SCALE_KEY, String(translationFontScale)); } catch (e) {}
    }
    if (Number.isInteger(snap.hintWordCount)) {
      hintWordCount = Math.max(0, Math.min(HINT_WORDS_MAX, snap.hintWordCount));
      try { localStorage.setItem(HINT_WORDS_KEY, String(hintWordCount)); } catch (e) {}
    }
    if (snap.audioPrefs && typeof snap.audioPrefs === "object") {
      if (typeof snap.audioPrefs.tapPlay === "boolean") audioPrefs.tapPlay = snap.audioPrefs.tapPlay;
      if (typeof snap.audioPrefs.syncReveal === "boolean") audioPrefs.syncReveal = snap.audioPrefs.syncReveal;
      if (typeof snap.audioPrefs.autoScroll === "boolean") audioPrefs.autoScroll = snap.audioPrefs.autoScroll;
      if (Number.isInteger(snap.audioPrefs.repeat) && snap.audioPrefs.repeat >= 1 && snap.audioPrefs.repeat <= RANGE_REPEAT_MAX) {
        audioPrefs.repeat = snap.audioPrefs.repeat;
      }
      if (snap.audioPrefs.repeatMode === "ayah" || snap.audioPrefs.repeatMode === "range") {
        audioPrefs.repeatMode = snap.audioPrefs.repeatMode;
      }
      if (typeof snap.audioPrefs.speed === "number" && snap.audioPrefs.speed >= 0.5 && snap.audioPrefs.speed <= 2) {
        audioPrefs.speed = snap.audioPrefs.speed;
      }
      saveAudioPrefs();
      Reciter.setSpeed(audioPrefs.speed);
    }

    // Sync all settings controls & body classes, then repaint the current page once.
    applyViewModeUI();
    applyImmersiveUI();
    applyKegiatanUI();
    applyTingkatanSembunyiUI();
    applyContentPrefsUI();
    applyArabicFont();
    applyAyahFontScale();
    applyTranslationFontScale();
    applyTapPlayUI();
    refreshRangeControls();
    var afSel = document.getElementById("arabicFontSelect");
    if (afSel) afSel.value = arabicFont;
    var hwSel = document.getElementById("hintWordSelect");
    if (hwSel) hwSel.value = String(hintWordCount);
    rerenderCurrentView(true, true);
  }

  function wireSettingProfiles() {
    var selectEl = document.getElementById("profileSelect");
    var nameInput = document.getElementById("profileNameInput");
    var saveBtn = document.getElementById("profileSave");
    var deleteBtn = document.getElementById("profileDelete");
    var statusEl = document.getElementById("profileStatus");
    if (!selectEl || !nameInput || !saveBtn || !deleteBtn) return;

    var store = loadSettingProfilesStore();
    var statusTimer = null;

    function showProfileStatus(msg) {
      if (!statusEl) return;
      statusEl.textContent = msg;
      clearTimeout(statusTimer);
      if (msg) statusTimer = setTimeout(function () { statusEl.textContent = ""; }, 3000);
    }

    function renderProfileOptions() {
      var names = Object.keys(store.profiles).sort(function (a, b) { return a.localeCompare(b, "id"); });
      selectEl.innerHTML = '<option value="">— Pilih profil —</option>';
      names.forEach(function (name) {
        var opt = document.createElement("option");
        opt.value = name;
        opt.textContent = name;
        selectEl.appendChild(opt);
      });
      if (store.active && store.profiles[store.active]) {
        selectEl.value = store.active;
      } else {
        selectEl.value = "";
      }
      deleteBtn.disabled = !selectEl.value;
    }

    function saveProfile() {
      var name = (nameInput.value || "").trim() || selectEl.value;
      if (!name) {
        showProfileStatus("Isi nama profil terlebih dahulu");
        nameInput.focus();
        return;
      }
      var isUpdate = !!store.profiles[name];
      store.profiles[name] = captureCurrentSettings();
      store.active = name;
      saveSettingProfilesStore(store);
      renderProfileOptions();
      nameInput.value = name;
      showProfileStatus(isUpdate ? 'Profil "' + name + '" diperbarui ✓' : 'Profil "' + name + '" disimpan ✓');
    }

    selectEl.addEventListener("change", function () {
      var name = selectEl.value;
      deleteBtn.disabled = !name;
      if (!name || !store.profiles[name]) return;
      store.active = name;
      saveSettingProfilesStore(store);
      nameInput.value = name;
      applySettingsSnapshot(store.profiles[name]);
      showProfileStatus('Profil "' + name + '" diterapkan ✓');
    });

    saveBtn.addEventListener("click", saveProfile);
    nameInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); saveProfile(); }
    });

    deleteBtn.addEventListener("click", function () {
      var name = selectEl.value;
      if (!name || !store.profiles[name]) return;
      delete store.profiles[name];
      if (store.active === name) store.active = "";
      saveSettingProfilesStore(store);
      renderProfileOptions();
      if (nameInput.value.trim() === name) nameInput.value = "";
      showProfileStatus('Profil "' + name + '" dihapus');
    });

    renderProfileOptions();
    if (store.active && store.profiles[store.active]) nameInput.value = store.active;
  }

  // Measures the actual rendered height of the app header and the fixed footer bar, and
  // publishes them as CSS vars so .reader-scroll can pad itself by exactly that much (see
  // style.css) — heights vary by breakpoint, so this is measured rather than hardcoded. The
  // +buffer is breathing room between the fixed bar and the page content.
  function syncFixedBarOffsets() {
    var headerEl = document.querySelector("header.topbar");
    var footerEl = document.querySelector(".reveal-controls");
    var audioBarEl = document.querySelector(".audio-bar");
    if (!headerEl || !footerEl) return;
    document.documentElement.style.setProperty("--header-h", headerEl.offsetHeight + "px");
    // the audio bar docks flush on top of the reveal footer (its own height excluded), while
    // the reader's bottom padding must clear BOTH bars plus breathing room
    document.documentElement.style.setProperty("--reveal-h", footerEl.offsetHeight + "px");
    var bottomH = footerEl.offsetHeight + (audioBarEl ? audioBarEl.offsetHeight : 0);
    document.documentElement.style.setProperty("--footer-h", (bottomH + 16) + "px");
  }

  function loadPageDataForView(pageNo) {
    return viewMode === "ayah" ? loadPageAyahBlocks(pageNo) : loadPageLines(pageNo);
  }

  function moveCursor(delta) {
    var total = countActiveWords();
    if (!total) return; // still loading — don't skip past it
    var cur = getActiveCursor();
    var next = cur + delta;
    if (next > total) {
      if (isSurahMode()) {
        var st = surahViewState[currentSurah];
        if (st && !st.done) {
          loadNextSurahBatchAndAppend(currentSurah).then(function () {
            if (isSurahMode() && currentSurah === st.surahNo && countActiveWords() >= next) {
              setActiveCursor(next);
              playWordAtIndex(currentPage, next - 1);
              updatePageRevealInPlace(false);
            }
          });
          return;
        }
        advanceToNextSurah();
        return;
      }
      advanceToNextPage();
      return;
    }
    if (next < 0) {
      if (isSurahMode()) {
        retreatToPreviousSurah();
        return;
      }
      retreatToPreviousPage();
      return;
    }
    if (next === cur) return;
    setActiveCursor(next);
    if (delta > 0) playWordAtIndex(currentPage, next - 1); // revealing a word aloud
    updatePageRevealInPlace(false);
  }

  function advanceToNextSurah() {
    if (currentSurah >= TOTAL_SURAHS) return;
    var target = currentSurah + 1;
    goToSurah(target);
    if (kegiatanMode === "bacaan") return;
    var bounds = getSurahPageBounds(target);
    loadSurahPagesUpTo(target, bounds.startPage + SURAH_BATCH_PAGES - 1).then(function () {
      if (!isSurahMode() || currentSurah !== target) return;
      var total = countActiveWords();
      surahCursor[target] = Math.min(1, total);
      if (surahCursor[target] > 0) playWordAtIndex(currentPage, 0);
      updatePageRevealInPlace(false);
    });
  }

  function retreatToPreviousSurah() {
    if (currentSurah <= 1) return;
    var target = currentSurah - 1;
    goToSurah(target);
    if (kegiatanMode === "bacaan") return;
    var bounds = getSurahPageBounds(target);
    loadSurahPagesUpTo(target, bounds.endPage).then(function () {
      if (!isSurahMode() || currentSurah !== target) return;
      surahCursor[target] = Math.max(0, countActiveWords() - 1);
      renderSurah(target, true, false);
    });
  }

  // "Lanjut" past the last word of a page lands on the next page with its first word already
  // revealed — advancing by one word always means exactly that, never a dead click that just
  // changes page with nothing revealed.
  function advanceToNextPage() {
    if (currentPage >= TOTAL_PAGES) return;
    var target = currentPage + 1;
    goToPage(target);
    if (kegiatanMode === "bacaan") return; // afterPageRender → applyBacaanFocus resolves focus & audio
    loadPageDataForView(target).then(function () {
      if (currentPage !== target) return; // user navigated elsewhere before this resolved
      var total = countPageWords(target);
      pageCursor[target] = Math.min(1, total);
      if (pageCursor[target] > 0) playWordAtIndex(target, 0);
      updatePageRevealInPlace(false);
    });
  }

  // "Balik" before the first word of a page lands on the previous page fully revealed except
  // its last word — mirrors advanceToNextPage so retreating by one word is symmetric.
  function retreatToPreviousPage() {
    if (currentPage <= 1) return;
    var target = currentPage - 1;
    goToPage(target);
    if (kegiatanMode === "bacaan") return; // afterPageRender → applyBacaanFocus resolves focus
    loadPageDataForView(target).then(function () {
      if (currentPage !== target) return;
      pageCursor[target] = Math.max(0, countPageWords(target) - 1);
      updatePageRevealInPlace(false);
    });
  }

  // reveal the rest of whichever ayah comes next, in one go, instead of one word at a time
  function revealNextAyah() {
    var total = countActiveWords();
    if (!total) return; // still loading — don't skip past it
    var cur = getActiveCursor();
    if (cur >= total) {
      if (isSurahMode()) {
        var st = surahViewState[currentSurah];
        if (st && !st.done) {
          loadNextSurahBatchAndAppend(currentSurah).then(function () {
            if (isSurahMode() && currentSurah === st.surahNo) revealNextAyah();
          });
          return;
        }
        advanceToNextSurahRevealFirstAyah();
        return;
      }
      advanceToNextPageRevealFirstAyah();
      return;
    }
    var ayahList = getActiveWordAyahList();
    var targetSurah = ayahList[cur][0], targetAyah = ayahList[cur][1];
    var next = cur;
    while (next < total && ayahList[next][0] === targetSurah && ayahList[next][1] === targetAyah) {
      next++;
    }
    setActiveCursor(next);
    playAyahPair([targetSurah, targetAyah]); // whole-ayah reveal plays the whole ayah
    updatePageRevealInPlace(false);
  }

  function advanceToNextSurahRevealFirstAyah() {
    if (currentSurah >= TOTAL_SURAHS) return;
    var target = currentSurah + 1;
    goToSurah(target);
    var bounds = getSurahPageBounds(target);
    loadSurahPagesUpTo(target, bounds.startPage + SURAH_BATCH_PAGES - 1).then(function () {
      if (!isSurahMode() || currentSurah !== target) return;
      surahCursor[target] = 0;
      revealNextAyah();
    });
  }

  function advanceToNextPageRevealFirstAyah() {
    if (currentPage >= TOTAL_PAGES) return;
    var target = currentPage + 1;
    goToPage(target);
    loadPageDataForView(target).then(function () {
      if (currentPage !== target) return;
      pageCursor[target] = 0;
      revealNextAyah(); // currentPage is now target — reveals its first ayah
    });
  }

  // ---------------- page rendering ----------------
  // Entry point — synchronous fast path if the page is already loaded (e.g. re-rendering the
  // same page after a reveal-cursor change), otherwise shows a loading state and renders once
  // the fetch (or cache read) resolves. currentPage is set immediately either way, so a stale
  // response for a page the user has since navigated away from is detected and dropped.
  function pageLoadingHTML() {
    return '<div class="page-loading"><div class="ar">جَارٍ التَحْمِيل…</div><span>Memuat halaman…</span></div>';
  }

  function showPageLoadError(pageNo) {
    document.getElementById("mushafPage").innerHTML =
      '<div class="page-loading">' +
      '<div>Gagal memuat halaman. Cek koneksi internet.</div>' +
      '<button id="retryPageLoad" type="button">Coba lagi</button>' +
      '</div>';
    document.getElementById("retryPageLoad").addEventListener("click", function () { renderPage(pageNo, true); });
  }

  function prefetchPage(pageNo, mode) {
    if (!(pageNo >= 1 && pageNo <= TOTAL_PAGES)) return;
    if (mode === "ayah") {
      if (!pageAyahBlocksCache[pageNo]) loadPageAyahBlocks(pageNo).catch(function () {});
    } else {
      if (!pageLinesCache[pageNo]) loadPageLines(pageNo).catch(function () {});
    }
    if (qcfFontActive() && window.QcfFont && !window.QcfFont.isLoaded(pageNo)) {
      window.QcfFont.load(pageNo).catch(function () {});
    }
  }

  function renderPage(pageNo, skipScrollReset, skipScrollToView) {
    if (!(pageNo >= 1 && pageNo <= TOTAL_PAGES)) return;
    var isSamePage = currentPage === pageNo;
    if (isSamePage) {
      // Re-rendering the page the reader is ALREADY on (a word tap, a focus/kejar step, a
      // Tajwid flip) must never yank the scroll back to the top first — the reader sees a
      // jarring "jump up, then glide down". Reset-to-top is for arriving on a NEW page (the
      // branch below); a same-page repaint keeps the scroll where it is and lets the
      // re-centre at the end of renderPageContent move it, smoothly and only if needed.
      renderSinglePage(pageNo, true, skipScrollToView, false);
      return;
    }
    renderSinglePage(pageNo, skipScrollReset, skipScrollToView, true);
  }

  function renderSinglePage(pageNo, skipScrollReset, skipScrollToView, shouldPrefetch) {
    if (!(pageNo >= 1 && pageNo <= TOTAL_PAGES)) return;
    currentPage = pageNo;
    saveReadingState();
    var mode = viewMode;
    var token = ++qcfRenderToken; // invalidate any in-flight page/font load from a previous render

    document.getElementById("pageInput").value = pageNo;
    document.getElementById("prevPage").disabled = pageNo <= 1;
    document.getElementById("nextPage").disabled = pageNo >= TOTAL_PAGES;

    function finishPrefetch() {
      if (!shouldPrefetch || token !== qcfRenderToken) return;
      prefetchPage(pageNo + 1, mode);
      prefetchPage(pageNo - 1, mode);
    }

    if (mode === "ayah") {
      var cachedBlocks = pageAyahBlocksCache[pageNo];
      if (cachedBlocks) {
        renderWhenFontReady(pageNo, token, function () {
          renderAyahPageContent(pageNo, cachedBlocks, skipScrollReset, skipScrollToView);
          finishPrefetch();
        });
        return;
      }
      document.getElementById("mushafPage").innerHTML = pageLoadingHTML();
      if (qcfFontActive() && window.QcfFont && !window.QcfFont.isLoaded(pageNo)) {
        window.QcfFont.load(pageNo).catch(function () {});
      }
      loadPageAyahBlocks(pageNo).then(function (blocks) {
        if (token !== qcfRenderToken || currentPage !== pageNo || viewMode !== mode) return;
        renderWhenFontReady(pageNo, token, function () {
          renderAyahPageContent(pageNo, blocks, skipScrollReset, skipScrollToView);
          finishPrefetch();
        });
      }).catch(function (err) {
        console.error(err);
        if (token !== qcfRenderToken || currentPage !== pageNo || viewMode !== mode) return;
        showPageLoadError(pageNo);
      });
      return;
    }

    var cached = pageLinesCache[pageNo];
    if (cached) {
      renderWhenFontReady(pageNo, token, function () {
        renderPageContent(pageNo, cached, skipScrollReset, skipScrollToView);
        finishPrefetch();
      });
      return;
    }

    document.getElementById("mushafPage").innerHTML = pageLoadingHTML();
    if (qcfFontActive() && window.QcfFont && !window.QcfFont.isLoaded(pageNo)) {
      window.QcfFont.load(pageNo).catch(function () {});
    }
    loadPageLines(pageNo).then(function (lines) {
      if (token !== qcfRenderToken || currentPage !== pageNo || viewMode !== mode) return;
      renderWhenFontReady(pageNo, token, function () {
        renderPageContent(pageNo, lines, skipScrollReset, skipScrollToView);
        finishPrefetch();
      });
    }).catch(function (err) {
      console.error(err);
      if (token !== qcfRenderToken || currentPage !== pageNo || viewMode !== mode) return;
      showPageLoadError(pageNo);
    });
  }

  // The page font must be READY before its glyph spans paint, or the first frame shows the
  // Private Use Area codes as blank/notdef boxes. So: if the glyph font is active, load the
  // page's font first, then render with it; if the load fails (offline with no local file) fall
  // back to the plain Unicode text — a readable page beats an empty one. Both view modes use the
  // same helper (they read the same page's glyphs); qcfPageFamily is set here for the renderers
  // via module state, cleared on every non-glyph render.
  var qcfPageFamily = null; // family name to paint with, or null to use Unicode text
  var qcfRenderToken = 0;    // bumps each render so a stale font load can't paint an old page

  function renderWhenFontReady(pageNo, token, doRender) {
    if (!qcfFontActive() || !window.QcfFont) {
      qcfPageFamily = null;
      doRender();
      return;
    }
    // already loaded (a re-render, or returning to a page whose font was fetched) — paint now,
    // no await, so the reveal cursor stays instant and there's no flash of a stale page.
    if (window.QcfFont.isLoaded(pageNo)) {
      qcfPageFamily = window.QcfFont.familyFor(pageNo);
      doRender();
      return;
    }
    // first paint of a new page: show the loading state while its glyph font arrives, so the
    // reader never sees Unicode text flash into glyph text (skip if already showing loading).
    var container = document.getElementById("mushafPage");
    if (!container.querySelector(".page-loading")) container.innerHTML = pageLoadingHTML();
    window.QcfFont.load(pageNo).then(function (family) {
      if (token !== qcfRenderToken || currentPage !== pageNo) return;
      qcfPageFamily = family;
      doRender();
    }).catch(function () {
      if (token !== qcfRenderToken || currentPage !== pageNo) return;
      qcfPageFamily = null; // font unavailable — Unicode fallback
      doRender();
    });
  }

  function renderPageContent(pageNo, linesOnPage, skipScrollReset, skipScrollToView) {
    var container = document.getElementById("mushafPage");
    var cursor = pageCursor[pageNo] || 0;
    var wordIndex = 0;
    container.setAttribute("data-page", pageNo);
    // the page font only styles the word GLYPHS (.word spans) — surah banners, Basmalah,
    // ayah-number circles and glosses keep their own Unicode fonts (see style.css .qcf-mode)
    var useQcf = !!qcfPageFamily;
    container.classList.toggle("qcf-mode", useQcf);
    if (useQcf) container.style.setProperty("--qcf-page-font", "'" + qcfPageFamily + "'");
    var html = '<div class="ayat-flow">';

    linesOnPage.forEach(function (line) {
      if (line[0] === "h") {
        var surahNumber = line[1], title = line[2];
        var meta = SURAH_META[surahNumber - 1];
        html += '<div class="surah-banner">' +
          '<div class="name">' + title + '</div>' +
          '<div class="name-lat">' + meta[2] + '</div>' +
          '<div class="meta">' +
          '<span class="badge">' + (meta[4] ? "Makkiyah" : "Madaniyah") + '</span>' +
          ' &nbsp;•&nbsp; ' + meta[5] + ' ayat' +
          '</div>' +
          '</div>';
      } else if (line[0] === "b") {
        html += '<div class="basmalah">' + BASMALAH + '</div>';
      } else { // "t" — a real mushaf line
        html += '<div class="mushaf-line-wrap"><div class="mushaf-line">';
        line[1].forEach(function (run) {
          var surah = run[0], ayah = run[1], startWord = run[2], wordEntries = run[3], endsAyah = run[4], isSajdaAyah = run[5], tajweedEntries = run[6], glossEntries = run[7], codeEntries = run[8];
          for (var wi = 0; wi < wordEntries.length; wi++) {
            var segs = wordEntries[wi].split(" ");
            var tjParts = tajweedSegments(tajweedEntries ? tajweedEntries[wi] : null, segs.length);
            // page-font glyphs for this word entry, split to match the Unicode segments; null
            // when QCF is inactive or the shape doesn't line up, so we render Unicode instead
            var codeSegs = qcfPageFamily ? qcfSegments(codeEntries ? codeEntries[wi] : null, segs.length) : null;
            // Most word entries are a single segment; the split ones carry an extra paragraph
            // mark — a trailing waqf sign ("فَضْلًا ۖ", mark LAST) or a leading rub-el-hizb
            // ("۞ وَلَقَدْ", mark FIRST). The real word is the segment that actually holds an
            // Arabic LETTER; the mark is the other one. Detect it by content instead of assuming
            // a fixed position, so the gloss lands on the word and the lifted-mark styling on
            // the mark — either arrangement. (Fallback to the last segment if none looks like a
            // word, which preserves the old "word is first, mark is second" behavior.)
            var wordSeg = segs.length - 1;
            for (var k = 0; k < segs.length; k++) {
              if (/[\u0621-\u064A\u0671-\u06D3]/.test(segs[k])) { wordSeg = k; break; }
            }
            var markerSeg = segs.length > 1 ? (wordSeg === 0 ? 1 : 0) : -1;
            var gloss = glossEntries ? glossEntries[wi] : null;
            for (var si = 0; si < segs.length; si++) {
              var isLastOfAyah = endsAyah && wi === wordEntries.length - 1 && si === segs.length - 1;
              var isHintWord = hintWordCount > 0 && (startWord + wi) <= hintWordCount;
              var revealed = wordIndex < cursor || isHintWord;
              var segHtml = codeSegs ? codeSegs[si] : (tjParts ? tjParts[si] : segs[si]);
              // each word is a two-row cell: the Arabic (blurred/revealed by the cursor) over
              // its Indonesian gloss (always visible — a study aid, never tested — see
              // body.hide-word-gloss in style.css for the toggle). The lifted-mark class only
              // goes on a span that actually has content — a padded QCF segment is empty (the
              // font packed the word and its waqf into one glyph) and must not lift into a gap.
              html += '<span class="word-cell">' +
                '<span class="word' + ((si === markerSeg && segHtml) ? " waqaf" : "") + (revealed ? " revealed" : "") + (isHintWord ? " hint" : "") + '" data-idx="' + wordIndex + '" data-w="' + (startWord + wi) + '"' + (si === wordSeg ? ' data-surah="' + surah + '" data-ayah="' + ayah + '"' : "") + '>' + segHtml + '</span>' +
                (gloss && si === wordSeg ? '<span class="wgloss" data-idx="' + wordIndex + '" data-w="' + (startWord + wi) + '">' + formatWordGlossHtml(gloss) + '</span>' : "") +
                '</span>';
              if (isLastOfAyah) {
                // Independent of the word span above (CSS filter can't be un-blurred by a
                // descendant, so this has to be a sibling, not nested inside it): with hint
                // words on, show which ayah is coming even before the reveal cursor reaches its
                // last word, not just the hinted first few words with no way to tell which ayah
                // they belong to. data-idx matches the last word so tapping the number still
                // advances the cursor the same as tapping the word.
                var numRevealed = wordIndex < cursor || hintWordCount > 0;
                html += '<span class="word-cell num-cell">' +
                  '<span class="num-slot"><span class="num' + (numRevealed ? " revealed" : "") + '" data-idx="' + wordIndex + '">' + toArabicDigits(ayah) + '</span></span>' +
                  '<span class="wgloss num-gloss" data-idx="' + wordIndex + '">(' + ayah + ')</span>' +
                  '</span>';
                if (isSajdaAyah) html += '<span class="sajda-tag' + (numRevealed ? " revealed" : "") + '" data-idx="' + wordIndex + '">سجدة</span>';
              }
              wordIndex++;
            }
          }
        });
        html += '</div></div>';
      }
    });

    html += '</div><div class="page-number">— <span class="pn-ar" dir="rtl">' + toArabicDigits(pageNo) + '</span> —</div>';
    container.innerHTML = html;

    container.querySelectorAll(".mushaf-line").forEach(function (line) {
      line.addEventListener("scroll", function () { updateLineScrollIndicator(line); }, { passive: true });
      wireLineHorizontalDrag(line);
    });

    container.querySelectorAll(".word, .wgloss, .num, .sajda-tag").forEach(function (el) {
      el.addEventListener("click", function () {
        if (consumeSuppressedWordClick()) return;
        var idx = +el.dataset.idx;
        var isWord = el.classList.contains("word") || (el.classList.contains("wgloss") && !el.classList.contains("num-gloss"));
        // Bacaan: tapping jumps the focus to the tapped word, or to the whole ayah on the
        // ayah badge, and plays the corresponding audio when tapPlay is enabled
        if (kegiatanMode === "bacaan") {
          if (isWord) {
            setFocusRange(idx, idx);
            playWordAtIndex(currentPage, idx);
          } else {
            focusAyahAt(idx, true); // tap the ayah badge → whole ayah into focus + play ayah
          }
          return;
        }
        pageCursor[currentPage] = idx + 1;
        if (isWord) playWordAtIndex(currentPage, idx);
        else playAyahPair(getPageWordAyahList(currentPage)[idx]); // num/sajda = whole-ayah reveal
        updatePageRevealInPlace(false);
      });
      if (el.classList.contains("word") || (el.classList.contains("wgloss") && !el.classList.contains("num-gloss"))) wireLongPressAyahActions(el);
    });

    document.getElementById("pageInput").value = pageNo;
    document.getElementById("prevPage").disabled = pageNo <= 1;
    document.getElementById("nextPage").disabled = pageNo >= TOTAL_PAGES;

    var surahsOnPage = pageSurahNumbers(pageNo);
    if (surahsOnPage.length) highlightActiveSurah(surahsOnPage[0]);

    updateStatus(surahsOnPage);
    fitLinesToWidth();
    if (!skipScrollReset) {
      resetPageZoom();
      if (readerScroll) readerScroll.scrollTop = 0;
    }

    scrollToActiveWord(container, pageNo, skipScrollToView);
    afterPageRender(); // after the scroll reset, so centering on the playing ayah wins
    ensurePageWaqafIbtida(pageNo);
  }

  function scrollToActiveWord(container, pageNo, skipScrollToView) {
    if (skipScrollToView || (playingAyah && Reciter.rangeActive() && audioPrefs.autoScroll)) return;
    // Re-centre on the word the reader is "at". In Hafalan that's the last word uncovered by
    // the reveal cursor (ignoring hint words so opening a page/surah with cursor===0 stays at the
    // top). In Bacaan EVERY word is revealed, so centre only on the active focus word.
    var cursor = isSurahMode() ? getActiveCursor() : (pageCursor[pageNo] || 0);
    var anchor = null;
    if (kegiatanMode === "bacaan") {
      var focus = normalizedFocus();
      if (focus) anchor = container.querySelector('.word[data-idx="' + Math.min(focus.start, focus.end) + '"]');
    } else if (cursor > 0) {
      anchor = container.querySelector('.word[data-idx="' + (cursor - 1) + '"]');
      if (!anchor) {
        var allrev = container.querySelectorAll(".word.revealed:not(.hint)");
        if (allrev.length) anchor = allrev[allrev.length - 1];
      }
    }
    if (anchor) anchor.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  // Update reveal/focus classes on the already-rendered page/surah without rebuilding #mushafPage's
  // innerHTML, re-wiring listeners, or re-running fitLinesToWidth(). Falls back to a full
  // render if the DOM doesn't hold the active page/surah yet (e.g. still loading).
  function updatePageRevealInPlace(skipScrollToView) {
    var container = document.getElementById("mushafPage");
    var isCurrentDom = isSurahMode()
      ? (container && +container.getAttribute("data-surah") === currentSurah)
      : (container && +container.getAttribute("data-page") === currentPage);
    if (!isCurrentDom || container.querySelector(".page-loading")) {
      rerenderCurrentView(true, skipScrollToView);
      return;
    }
    var cursor = getActiveCursor();
    container.querySelectorAll(".word[data-idx]").forEach(function (el) {
      var idx = +el.dataset.idx;
      el.classList.toggle("revealed", idx < cursor || el.classList.contains("hint"));
    });
    container.querySelectorAll(".num[data-idx], .sajda-tag[data-idx]").forEach(function (el) {
      var idx = +el.dataset.idx;
      el.classList.toggle("revealed", idx < cursor || hintWordCount > 0);
    });
    applyBacaanFocus();
    saveReadingState();
    scrollToActiveWord(container, currentPage, skipScrollToView);
  }

  // "ayah" view mode — word-by-word + full-ayah Indonesian translation, continuous reading
  // order (no mushaf line_number layout). The same reveal cursor/hint words from mushaf mode
  // still hide/reveal the Arabic here (word-for-word, same page-wide index — both fetches
  // return words in the same order, see getPageWordAyahList) so memorization testing still
  // works; the translations stay visible throughout as a study aid rather than also hiding,
  // which is the whole point of this view. Only pinch-zoom stays mushaf-only (see setViewMode).
  // the kemenag translation carries footnote refs as <sup foot_note="…">N</sup> markup.
  // Swap them for sentinel chars before tokenizing so they survive the word split and
  // escaping, then render each as a small superscript after its word. Footnote markers
  // aren't selection targets — only the .tr-word spans join an arti selection range.
  function translationToHtml(text) {
    var ti = 0;
    return text
      .replace(/<sup\b[^>]*>([\s\S]*?)<\/sup>/gi, "\u0001$1\u0002")
      .replace(/<[^>]*>/g, "") // any other stray markup — show the words, not the tags
      .split(/\s+/).filter(Boolean)
      .map(function (tok) {
        var fn = tok.match(/\u0001([^\u0002]*)\u0002/);
        var clean = tok.replace(/\u0001[^\u0002]*\u0002/g, "");
        var out = clean
          ? '<span class="tr-word" data-t="' + (ti++) + '">' + escapeHtml(clean) + '</span>'
          : "";
        if (fn) out += '<sup class="tr-fn">' + escapeHtml(fn[1]) + '</sup>';
        return out;
      }).join(" ");
  }

  function ensurePageTranslit(pageNo, surahs) {
    if (!contentPrefs.translit || viewMode !== "ayah") return;
    if (!window.QuranApi || !window.QuranApi.loadTranslit) return;
    var container = document.getElementById("mushafPage");
    if (!container) return;
    var list = Array.isArray(surahs) ? surahs.slice() : [];
    if (!list.length) {
      container.querySelectorAll(".ayah-translit[data-surah]").forEach(function (el) {
        var s = +el.dataset.surah;
        if (s && list.indexOf(s) === -1) list.push(s);
      });
    }
    list.forEach(function (surah) {
      window.QuranApi.loadTranslit(surah).then(function (map) {
        if (!map) return;
        var cur = document.getElementById("mushafPage");
        if (!cur || +cur.getAttribute("data-page") !== pageNo) return;
        cur.querySelectorAll('.ayah-translit[data-surah="' + surah + '"]').forEach(function (el) {
          var ayah = el.dataset.ayah;
          var txt = map[ayah];
          if (txt) {
            el.textContent = txt;
            el.hidden = false;
          }
        });
      }).catch(function () { /* offline without local translit or API hiccup — keep hidden */ });
    });
  }

  var WAQAF_RECITER_RANK = { ma: 6, hm: 5, ms: 4, hj: 3, ab: 2, bf: 1 };

  function waqafEventScore(ev) {
    var codes = ev[2] || [];
    var hasMishary = false;
    var best = 0;
    for (var i = 0; i < codes.length; i++) {
      if (codes[i] === "ma") hasMishary = true;
      var r = WAQAF_RECITER_RANK[codes[i]] || 0;
      if (r > best) best = r;
    }
    return (hasMishary ? 1000 : 0) + codes.length * 100 + best;
  }

  // Pick a non-overlapping set of [stopW, startW, codes] per ayah so every restart marker
  // pairs cleanly 1-to-1 with a single pause marker (preferring highest reciter consensus).
  function selectCleanIbtidaEvents(rawEvents) {
    if (!rawEvents || rawEvents.length <= 1) return rawEvents || [];
    var ranked = rawEvents.slice().sort(function (a, b) {
      var diff = waqafEventScore(b) - waqafEventScore(a);
      if (diff !== 0) return diff;
      return (a[0] - b[0]) || (a[1] - b[1]);
    });
    var picked = [];
    for (var i = 0; i < ranked.length; i++) {
      var cand = ranked[i];
      var cStop = cand[0], cStart = cand[1];
      var overlaps = false;
      for (var j = 0; j < picked.length; j++) {
        var pStop = picked[j][0], pStart = picked[j][1];
        if (cStart <= pStop && pStart <= cStop) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) picked.push(cand);
    }
    picked.sort(function (a, b) { return a[1] - b[1]; });
    return picked;
  }

  var qdcIbtidaCache = Object.create(null); // surahNo -> { "surah:ayah": [[stopW, startW, ["ma"]]] }

  function extractQdcSurahIbtida(surahNo, timings) {
    if (qdcIbtidaCache[surahNo]) return qdcIbtidaCache[surahNo];
    var map = Object.create(null);
    if (!timings || !Array.isArray(timings.verses)) {
      qdcIbtidaCache[surahNo] = map;
      return map;
    }
    for (var v = 0; v < timings.verses.length; v++) {
      var vt = timings.verses[v];
      var segs = sanitizeKaraokeSegments(vt);
      if (segs.length < 2) continue;
      var maxOrd = 0;
      for (var m = 0; m < segs.length; m++) {
        if (segs[m].ord > maxOrd) maxOrd = segs[m].ord;
      }
      var events = [];
      for (var i = 1; i < segs.length; i++) {
        var prev = segs[i - 1], cur = segs[i];
        if (cur.ord < prev.ord) {
          // Genuine multi-word ibtida repeat: next segment continues forward from cur.ord
          if (i + 1 < segs.length && segs[i + 1].ord === cur.ord + 1) {
            events.push([prev.ord, cur.ord, ["ma"]]);
          }
        } else if (cur.ord === prev.ord) {
          // Same-word stop+restart only when not the last word and separated by a real pause
          if (cur.ord < maxOrd && (cur.start - prev.end) >= 200) {
            events.push([prev.ord, cur.ord, ["ma"]]);
          }
        }
      }
      if (events.length) {
        var ref = vt.verse_key || (surahNo + ":" + (v + 1));
        map[ref] = events;
      }
    }
    qdcIbtidaCache[surahNo] = map;
    return map;
  }

  function applyWaqafIbtidaToDom(container, data) {
    if (!container) return;
    var ayahs = (data && data.ayahs) ? data.ayahs : Object.create(null);
    var reciterNames = Object.assign({ ma: "Mishary Rashid Alafasy" }, (data && data.reciters) || {});
    var cleanCache = Object.create(null);
    var nodes = container.querySelectorAll(".word[data-surah][data-ayah][data-w]");
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var surahNo = +el.dataset.surah;
      var ref = el.dataset.surah + ":" + el.dataset.ayah;
      var qdcMap = qdcIbtidaCache[surahNo];
      var qdcEvents = qdcMap && qdcMap[ref];
      var rawEvents = (qdcEvents && qdcEvents.length) ? qdcEvents : ayahs[ref];

      // Clear any stale markers on this word when re-applying (e.g. after live QDC timings arrive)
      if (el.dataset.wiApplied) {
        el.classList.remove("ibtida-range", "ibtida-start", "ibtida-stop");
        el.removeAttribute("title");
        delete el.dataset.wiApplied;
      }
      if (!rawEvents || !rawEvents.length) continue;
      var events = cleanCache[ref] || (cleanCache[ref] = selectCleanIbtidaEvents(rawEvents));
      var w = +el.dataset.w;
      if (!w) continue;

      var inRange = false, isStart = false, isStop = false;
      var tips = [];
      for (var j = 0; j < events.length; j++) {
        var ev = events[j];
        var stopW = ev[0], startW = ev[1], codes = ev[2] || [];
        if (w >= startW && w <= stopW) {
          inRange = true;
          if (w === startW) isStart = true;
          if (w === stopW) {
            isStop = true;
            var names = codes.map(function (c) { return reciterNames[c] || c; }).join(", ");
            tips.push("Waqaf di kata #" + stopW + " → ulang (Ibtida') dari kata #" + startW + (names ? " (" + names + ")" : ""));
          } else if (w === startW) {
            tips.push("Mulai ulang (Ibtida') di sini setelah berhenti pada kata #" + stopW);
          }
        }
      }
      if (inRange) el.classList.add("ibtida-range");
      if (isStart) el.classList.add("ibtida-start");
      if (isStop) el.classList.add("ibtida-stop");
      if (tips.length) el.setAttribute("title", tips.join(" | "));
      if (inRange || isStart || isStop) el.dataset.wiApplied = "1";
    }
  }

  function ensureQdcIbtidaForSurahs(surahList, onReady) {
    if (!window.Reciter || !Reciter.timings || !surahList || !surahList.length) return;
    surahList.forEach(function (sNo) {
      if (qdcIbtidaCache[sNo]) return;
      Reciter.timings(sNo).then(function (timings) {
        if (!timings) return;
        var map = extractQdcSurahIbtida(sNo, timings);
        if (Object.keys(map).length && typeof onReady === "function") onReady();
      }).catch(function () { /* offline — keep Worker consensus */ });
    });
  }

  function ensurePageWaqafIbtida(pageNo) {
    if (!contentPrefs.waqafIbtida) return;
    if (!window.WaqafIbtida || !window.WaqafIbtida.loadPage) return;
    var container = document.getElementById("mushafPage");
    if (!container || +container.getAttribute("data-page") !== pageNo) return;

    var latestData = window.WaqafIbtida.getCachedPage ? window.WaqafIbtida.getCachedPage(pageNo) : null;
    var surahs = pageSurahNumbers(pageNo);

    function reapply() {
      var cur = document.getElementById("mushafPage");
      if (!cur || +cur.getAttribute("data-page") !== pageNo) return;
      applyWaqafIbtidaToDom(cur, latestData);
    }

    ensureQdcIbtidaForSurahs(surahs, reapply);

    if (latestData) {
      applyWaqafIbtidaToDom(container, latestData);
      if (pageNo < TOTAL_PAGES && window.WaqafIbtida.prefetchPage) window.WaqafIbtida.prefetchPage(pageNo + 1);
      return;
    }

    window.WaqafIbtida.loadPage(pageNo).then(function (data) {
      latestData = data;
      reapply();
      if (pageNo < TOTAL_PAGES && window.WaqafIbtida.prefetchPage) window.WaqafIbtida.prefetchPage(pageNo + 1);
    }).catch(function () { /* offline or worker unavailable — keep page readable */ });
  }

  function renderAyahPageContent(pageNo, blocks, skipScrollReset, skipScrollToView) {
    var container = document.getElementById("mushafPage");
    var cursor = pageCursor[pageNo] || 0;
    var wordIndex = 0;
    container.setAttribute("data-page", pageNo);
    // the page glyph font is the SAME one the Mushaf view uses (both modes read this page's
    // code_v2): set it and .qcf-mode here too, so the word glyphs paint in the printed style
    // while surah banners, the Basmalah, ayah badges, glosses and the translation keep their
    // own Unicode fonts (see style.css .qcf-mode)
    var useQcf = !!qcfPageFamily;
    container.classList.toggle("qcf-mode", useQcf);
    if (useQcf) container.style.setProperty("--qcf-page-font", "'" + qcfPageFamily + "'");
    var html = '<div class="ayah-flow">';
    var surahsOnPage = [];

    function noteSurah(n) { if (surahsOnPage.indexOf(n) === -1) surahsOnPage.push(n); }

    blocks.forEach(function (block) {
      if (block[0] === "h") {
        var surahNumber = block[1], title = block[2];
        var meta = SURAH_META[surahNumber - 1];
        noteSurah(surahNumber);
        html += '<div class="surah-banner">' +
          '<div class="name">' + title + '</div>' +
          '<div class="name-lat">' + meta[2] + '</div>' +
          '<div class="meta">' +
          '<span class="badge">' + (meta[4] ? "Makkiyah" : "Madaniyah") + '</span>' +
          ' &nbsp;•&nbsp; ' + meta[5] + ' ayat' +
          '</div>' +
          '</div>';
      } else if (block[0] === "b") {
        html += '<div class="basmalah">' + BASMALAH + '</div>';
      } else { // "ayah"
        var surah = block[1], ayah = block[2], isSajdaAyah = block[3], words = block[4], ayahTranslation = block[5], startWord = block[6];
        noteSurah(surah);
        var ayahWordCount = 0;
        words.forEach(function (pair) { ayahWordCount += pair[0].split(" ").length; });
        var ayahLastIdx = wordIndex + ayahWordCount - 1;
        html += '<div class="ayah-block" data-surah="' + surah + '" data-ayah="' + ayah + '">' +
          '<div class="ayah-head"><span class="ayah-num-lat" data-idx="' + ayahLastIdx + '">' + ayah + '</span></div>' +
          '<div class="ayah-words">';
        words.forEach(function (pair, wi) {
          var isHintWord = hintWordCount > 0 && (startWord + wi) <= hintWordCount;
          var revealed = wordIndex < cursor || isHintWord;
          var isLastWord = wi === words.length - 1;
          // whole-entry tajweed here (one span per word entry in this view — no per-segment
          // alignment needed, unlike mushaf mode's space-split rendering). data-idx still
          // advances per SEGMENT though (waqf-split entries count multiple), so the shared
          // page-wide cursor/word lists line up exactly with mushaf mode's numbering
          var arHtml = pair[2] ? tajweedToHtml(pair[2]) : pair[0];
          // glyph font: paint the raw code_v2 (one span per word entry here — no per-segment
          // split needed, unlike mushaf mode) instead of the Unicode word; qcfPageFamily is
          // null under Tajwid, so tajweedToHtml above still owns that path
          if (useQcf && pair[3]) arHtml = pair[3];
          if (isLastWord) html += '<div class="ayah-tail">';
          html += '<div class="ayah-word">' +
            '<span class="word aw-ar' + (revealed ? " revealed" : "") + (isHintWord ? " hint" : "") + '" data-idx="' + wordIndex + '" data-w="' + (startWord + wi) + '" data-surah="' + surah + '" data-ayah="' + ayah + '">' + arHtml + '</span>' +
            (pair[1] ? '<span class="aw-gloss" data-idx="' + wordIndex + '" data-w="' + (startWord + wi) + '">' + escapeHtml(pair[1]) + '</span>' : "") +
            '</div>';
          wordIndex += pair[0].split(" ").length;
        });
        var numRevealed = wordIndex - 1 < cursor || hintWordCount > 0;
        var cachedTranslit = (window.QuranApi && window.QuranApi.getCachedTranslit) ? window.QuranApi.getCachedTranslit(surah) : null;
        var translitText = (cachedTranslit && cachedTranslit[ayah]) ? cachedTranslit[ayah] : "";
        html += '<span class="num' + (numRevealed ? " revealed" : "") + '" data-idx="' + (wordIndex - 1) + '">' + toArabicDigits(ayah) + '</span>' +
          (isSajdaAyah ? '<span class="sajda-tag' + (numRevealed ? " revealed" : "") + '" data-idx="' + (wordIndex - 1) + '">سجدة</span>' : "") +
          (words.length ? '</div>' : '') +
          '</div>' +
          '<div class="ayah-translit" data-surah="' + surah + '" data-ayah="' + ayah + '"' + (translitText ? '' : ' hidden') + '>' + (translitText ? escapeHtml(translitText) : '') + '</div>' +
          (ayahTranslation ? '<div class="ayah-translation">' + translationToHtml(ayahTranslation) + '</div>' : "") +
          (getNoteText(surah, ayah) ? '<div class="ayah-note">📝 ' + escapeHtml(getNoteText(surah, ayah)) + '</div>' : "") +
          wordNotesFor(surah, ayah).map(function (wn) {
            var quote = "";
            words.forEach(function (pair, wi) {
              var ord = startWord + wi;
              if (ord >= wn.w1 && ord <= wn.w2) quote += (quote ? " " : "") + pair[0];
            });
            return '<div class="ayah-note word-note" data-w1="' + wn.w1 + '" data-w2="' + wn.w2 + '">📝 ' +
              '<span class="wn-quote">' + quote + '</span> — ' + escapeHtml(wn.text) + '</div>';
          }).join("") +
          '</div>';
      }
    });

    html += '</div><div class="page-number">— <span class="pn-ar" dir="rtl">' + toArabicDigits(pageNo) + '</span> —</div>';
    container.innerHTML = html;

    container.querySelectorAll(".word, .num, .ayah-num-lat, .sajda-tag").forEach(function (el) {
      el.addEventListener("click", function () {
        if (consumeSuppressedWordClick()) return;
        var idx = +el.dataset.idx;
        // Bacaan: tap jumps focus and plays word/ayah audio (same as Mushaf mode)
        if (kegiatanMode === "bacaan") {
          if (el.classList.contains("word")) {
            setFocusRange(idx, idx);
            playWordAtIndex(currentPage, idx);
          } else {
            focusAyahAt(idx, true); // ayah badge → whole ayah into focus + play ayah
          }
          return;
        }
        pageCursor[currentPage] = idx + 1;
        if (el.classList.contains("word")) playWordAtIndex(currentPage, idx);
        else playAyahPair(getPageWordAyahList(currentPage)[idx]);
        updatePageRevealInPlace(false);
      });
    });
    container.querySelectorAll(".ayah-block").forEach(function (block) {
      var ayahPair = [+block.dataset.surah, +block.dataset.ayah];
      block.querySelectorAll(".ayah-word").forEach(function (wordEl) {
        wireLongPressAyahActions(wordEl, ayahPair);
      });
      // the full-ayah translation is exactly what a reader wants to stabilo — make it a
      // long-press target too (tapping it does nothing, unlike words)
      block.querySelectorAll(".ayah-translation").forEach(function (trEl) {
        wireLongPressAyahActions(trEl, ayahPair);
      });
      // visible note boxes open straight into the editor on tap — whole-ayah and word-range
      block.querySelectorAll(".ayah-note").forEach(function (noteEl) {
        if (noteEl.classList.contains("word-note")) {
          noteEl.addEventListener("click", function () {
            showNoteSheet(ayahPair[0], ayahPair[1], { w1: +noteEl.dataset.w1, w2: +noteEl.dataset.w2 });
          });
        } else {
          noteEl.addEventListener("click", function () { showNoteSheet(ayahPair[0], ayahPair[1]); });
        }
      });
    });

    document.getElementById("pageInput").value = pageNo;
    document.getElementById("prevPage").disabled = pageNo <= 1;
    document.getElementById("nextPage").disabled = pageNo >= TOTAL_PAGES;

    if (surahsOnPage.length) highlightActiveSurah(surahsOnPage[0]);
    updateStatus(surahsOnPage);
    if (!skipScrollReset) {
      resetPageZoom();
      if (readerScroll) readerScroll.scrollTop = 0;
    }
    scrollToActiveWord(container, pageNo, skipScrollToView);
    afterPageRender(); // after the scroll reset, so centering on the playing ayah wins
    ensurePageTranslit(pageNo, surahsOnPage);
    ensurePageWaqafIbtida(pageNo);
  }

  function updateStatus(surahsOnPage) {
    var html = (surahsOnPage || pageSurahNumbers(currentPage)).map(function (n) {
      var m = SURAH_META[n - 1];
      var arName = m[1].replace(/^سُورَةُ\s+/, "");
      return '<span class="ss-ar">' + arName + '</span> <span class="ss-lat">' + m[2] + '</span>';
    }).join('<span class="ss-sep"> · </span>');
    document.getElementById("surahStatus").innerHTML = html;
    updatePrintPageHeader(surahsOnPage);
    syncFixedBarOffsets(); // toolbar can wrap to a second line depending on the text above
    // keep the audio panel's range fields pointing at what's open — they used to sync only
    // on panel-open, so an already-open panel went stale after navigation and ▶ played the
    // previous surah's range. Suppressed while a ▶ start is pending its page navigation.
    if (suppressRangeSyncForPage === currentPage) {
      suppressRangeSyncForPage = 0;
    } else {
      suppressRangeSyncForPage = 0;
      if (!rangeStartPending &&
        document.getElementById("audioBar").classList.contains("open") && !Reciter.rangeActive()) {
        syncRangeToReadingPosition();
      }
    }
  }

  // ---------------- keep each mushaf line on one visual row ----------------
  function fitLinesToWidth() {
    var flow = document.querySelector(".ayat-flow");
    if (!flow) return;
    document.documentElement.style.setProperty("--page-scale", "1");
    var lines = flow.querySelectorAll(".mushaf-line");
    if (!lines.length) return;
    var minScale = 1;
    var containerWidth = flow.clientWidth;
    lines.forEach(function (line) {
      var needed = line.scrollWidth;
      if (needed > containerWidth) {
        var scale = containerWidth / needed;
        if (scale < minScale) minScale = scale;
      }
    });
    if (minScale < 1) {
      // don't shrink text into illegibility on a very dense page — past this floor,
      // that one exceptional line just scrolls horizontally on its own (see .mushaf-line CSS)
      // instead of dragging every other line on the page down with it.
      var floor = 0.62;
      // extra safety margin below the exact fit ratio — Arabic glyph shaping doesn't scale
      // perfectly linearly with font-size, so a couple of lines can end up a few px over
      // the exact ratio; they'd just gain their own tiny horizontal scroll (see CSS) but
      // it's nicer to avoid that in the common case.
      document.documentElement.style.setProperty("--page-scale", Math.max(floor, minScale * 0.95).toFixed(3));
    }
    updateAllLineScrollIndicators();
  }

  function updateLineScrollIndicator(line) {
    var wrap = line.parentElement;
    if (!wrap || !wrap.classList.contains("mushaf-line-wrap")) return;
    if (line.scrollWidth <= line.clientWidth + 1) {
      line.classList.remove("is-scrollable");
      wrap.classList.remove("can-scroll-left", "can-scroll-right");
      return;
    }
    line.classList.add("is-scrollable");
    var lr = line.getBoundingClientRect();
    var first = line.firstElementChild;
    var last = line.lastElementChild;
    if (!first || !last) {
      wrap.classList.remove("can-scroll-left", "can-scroll-right");
      return;
    }
    // .mushaf-line is RTL: firstElementChild sits on the right, lastElementChild on the left.
    // Show ‹ on the left when the left edge is clipped, and › on the right when the right edge is clipped.
    wrap.classList.toggle("can-scroll-right", first.getBoundingClientRect().right > lr.right + 2);
    wrap.classList.toggle("can-scroll-left", last.getBoundingClientRect().left < lr.left - 2);
  }

  function updateAllLineScrollIndicators() {
    var flow = document.querySelector(".ayat-flow");
    if (!flow) return;
    flow.querySelectorAll(".mushaf-line").forEach(updateLineScrollIndicator);
  }

  // Immediate horizontal drag-to-scroll on overflowing mushaf lines (desktop mouse;
  // touchscreens scroll natively via touch-action: pan-x pan-y without holding).
  function wireLineHorizontalDrag(line) {
    var dragging = false, moved = false, startX = 0, startScroll = 0, pid = null;

    function onMove(e) {
      if (!dragging || e.pointerId !== pid) return;
      var dx = e.clientX - startX;
      if (!moved && Math.abs(dx) < 5) return;
      moved = true;
      line.scrollLeft = startScroll - dx;
      updateLineScrollIndicator(line);
    }

    function onEnd(e) {
      if (!dragging || e.pointerId !== pid) return;
      dragging = false;
      pid = null;
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onEnd);
      document.removeEventListener("pointercancel", onEnd);
      if (moved) { armSuppressNextWordClick(); releaseSuppressNextWordClickSoon(); }
    }

    line.addEventListener("pointerdown", function (e) {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      if (line.scrollWidth <= line.clientWidth + 1) return;
      dragging = true;
      moved = false;
      pid = e.pointerId;
      startX = e.clientX;
      startScroll = line.scrollLeft;
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onEnd);
      document.addEventListener("pointercancel", onEnd);
    });
  }

  // ---------------- Per Surah view mode (1 surah = 1 halaman, lazy-loaded per batch) ----------------
  function disconnectSurahObserver() {
    if (surahLazyObserver) {
      surahLazyObserver.disconnect();
      surahLazyObserver = null;
    }
  }

  function ensureSurahTranslit(surahNo) {
    if (!contentPrefs.translit || !isSurahMode()) return;
    if (!window.QuranApi || !window.QuranApi.loadTranslit) return;
    window.QuranApi.loadTranslit(surahNo).then(function (map) {
      if (!map) return;
      var cur = document.getElementById("mushafPage");
      if (!cur || !isSurahMode() || +cur.getAttribute("data-surah") !== surahNo) return;
      cur.querySelectorAll('.ayah-translit[data-surah="' + surahNo + '"]').forEach(function (el) {
        if (!el.hidden && el.textContent) return;
        var txt = map[el.dataset.ayah];
        if (txt) {
          el.textContent = txt;
          el.hidden = false;
        }
      });
    }).catch(function () { /* offline without local translit — keep hidden */ });
  }

  function ensureSurahWaqafIbtida(surahNo) {
    if (!contentPrefs.waqafIbtida || !isSurahMode()) return;
    if (!window.WaqafIbtida || !window.WaqafIbtida.loadPage) return;
    var cur = document.getElementById("mushafPage");
    if (!cur || !isSurahMode() || +cur.getAttribute("data-surah") !== surahNo) return;
    var st = getSurahState(surahNo);
    var pages = [];
    if (st && Array.isArray(st.loadedPages) && st.loadedPages.length) {
      pages = st.loadedPages.slice();
    } else if (st && st.startPage) {
      pages = [st.startPage];
    }
    var mergedAyahs = Object.create(null);
    var mergedReciters = Object.create(null);

    function mergeAndApply(data) {
      if (data && data.ayahs) Object.assign(mergedAyahs, data.ayahs);
      if (data && data.reciters) Object.assign(mergedReciters, data.reciters);
      var box = document.getElementById("mushafPage");
      if (!box || !isSurahMode() || +box.getAttribute("data-surah") !== surahNo) return;
      applyWaqafIbtidaToDom(box, { ayahs: mergedAyahs, reciters: mergedReciters });
    }

    ensureQdcIbtidaForSurahs([surahNo], function () { mergeAndApply(null); });

    pages.forEach(function (pNo) {
      var cached = window.WaqafIbtida.getCachedPage ? window.WaqafIbtida.getCachedPage(pNo) : null;
      if (cached) {
        mergeAndApply(cached);
        return;
      }
      window.WaqafIbtida.loadPage(pNo).then(function (data) {
        mergeAndApply(data);
      }).catch(function () { /* offline or worker unavailable */ });
    });
  }

  function buildSurahBlockHtml(block, startWordIdx, cursor, useQcf) {
    if (block[0] === "h") {
      var surahNumber = block[1], title = block[2];
      var meta = SURAH_META[surahNumber - 1];
      return '<div class="surah-banner">' +
        '<div class="name">' + title + '</div>' +
        '<div class="name-lat">' + meta[2] + '</div>' +
        '<div class="meta">' +
        '<span class="badge">' + (meta[4] ? "Makkiyah" : "Madaniyah") + '</span>' +
        ' &nbsp;•&nbsp; ' + meta[5] + ' ayat' +
        '</div>' +
        '</div>';
    }
    if (block[0] === "b") {
      return '<div class="basmalah">' + BASMALAH + '</div>';
    }
    var surah = block[1], ayah = block[2], isSajdaAyah = block[3], words = block[4], ayahTranslation = block[5], startWord = block[6];
    var wordIndex = startWordIdx;
    var ayahWordCount = 0;
    words.forEach(function (pair) { ayahWordCount += pair[0].split(" ").length; });
    var ayahLastIdx = wordIndex + ayahWordCount - 1;
    var html = '<div class="ayah-block" data-surah="' + surah + '" data-ayah="' + ayah + '">' +
      '<div class="ayah-head"><span class="ayah-num-lat" data-idx="' + ayahLastIdx + '">' + ayah + '</span></div>' +
      '<div class="ayah-words">';
    words.forEach(function (pair, wi) {
      var isHintWord = hintWordCount > 0 && (startWord + wi) <= hintWordCount;
      var revealed = wordIndex < cursor || isHintWord;
      var isLastWord = wi === words.length - 1;
      var arHtml = pair[2] ? tajweedToHtml(pair[2]) : pair[0];
      var wordPageNo = pair[4];
      var fontStyle = "";
      if (useQcf && pair[3] && wordPageNo && window.QcfFont && window.QcfFont.isLoaded(wordPageNo)) {
        arHtml = pair[3];
        fontStyle = ' style="font-family:\'' + window.QcfFont.familyFor(wordPageNo) + '\', serif"';
      } else if (useQcf) {
        fontStyle = ' style="font-family:var(--ayah-font), serif"';
      }
      if (isLastWord) html += '<div class="ayah-tail">';
      html += '<div class="ayah-word">' +
        '<span class="word aw-ar' + (revealed ? " revealed" : "") + (isHintWord ? " hint" : "") + '" data-idx="' + wordIndex + '" data-w="' + (startWord + wi) + '" data-surah="' + surah + '" data-ayah="' + ayah + '"' + fontStyle + '>' + arHtml + '</span>' +
        (pair[1] ? '<span class="aw-gloss" data-idx="' + wordIndex + '" data-w="' + (startWord + wi) + '">' + escapeHtml(pair[1]) + '</span>' : "") +
        '</div>';
      wordIndex += pair[0].split(" ").length;
    });
    var numRevealed = wordIndex - 1 < cursor || hintWordCount > 0;
    var cachedTranslit = (window.QuranApi && window.QuranApi.getCachedTranslit) ? window.QuranApi.getCachedTranslit(surah) : null;
    var translitText = (cachedTranslit && cachedTranslit[ayah]) ? cachedTranslit[ayah] : "";
    html += '<span class="num' + (numRevealed ? " revealed" : "") + '" data-idx="' + (wordIndex - 1) + '">' + toArabicDigits(ayah) + '</span>' +
      (isSajdaAyah ? '<span class="sajda-tag' + (numRevealed ? " revealed" : "") + '" data-idx="' + (wordIndex - 1) + '">سجدة</span>' : "") +
      (words.length ? '</div>' : '') +
      '</div>' +
      '<div class="ayah-translit" data-surah="' + surah + '" data-ayah="' + ayah + '"' + (translitText ? '' : ' hidden') + '>' + (translitText ? escapeHtml(translitText) : '') + '</div>' +
      (ayahTranslation ? '<div class="ayah-translation">' + translationToHtml(ayahTranslation) + '</div>' : "") +
      (getNoteText(surah, ayah) ? '<div class="ayah-note">📝 ' + escapeHtml(getNoteText(surah, ayah)) + '</div>' : "") +
      wordNotesFor(surah, ayah).map(function (wn) {
        var quote = "";
        words.forEach(function (pair, wi) {
          var ord = startWord + wi;
          if (ord >= wn.w1 && ord <= wn.w2) quote += (quote ? " " : "") + pair[0];
        });
        return '<div class="ayah-note word-note" data-w1="' + wn.w1 + '" data-w2="' + wn.w2 + '">📝 ' +
          '<span class="wn-quote">' + quote + '</span> — ' + escapeHtml(wn.text) + '</div>';
      }).join("") +
      '</div>';
    return html;
  }

  function wireSurahBlockElement(blockEl) {
    if (!blockEl || !blockEl.classList.contains("ayah-block")) return;
    var ayahPair = [+blockEl.dataset.surah, +blockEl.dataset.ayah];
    blockEl.querySelectorAll(".word, .num, .ayah-num-lat, .sajda-tag").forEach(function (el) {
      el.addEventListener("click", function () {
        if (consumeSuppressedWordClick()) return;
        var idx = +el.dataset.idx;
        if (kegiatanMode === "bacaan") {
          if (el.classList.contains("word")) {
            setFocusRange(idx, idx);
            playWordAtIndex(currentPage, idx);
          } else {
            focusAyahAt(idx, true);
          }
          return;
        }
        setActiveCursor(idx + 1);
        if (el.classList.contains("word")) playWordAtIndex(currentPage, idx);
        else playAyahPair(getActiveWordAyahList()[idx]);
        updatePageRevealInPlace(false);
      });
    });
    blockEl.querySelectorAll(".ayah-word").forEach(function (wordEl) {
      wireLongPressAyahActions(wordEl, ayahPair);
    });
    blockEl.querySelectorAll(".ayah-translation").forEach(function (trEl) {
      wireLongPressAyahActions(trEl, ayahPair);
    });
    blockEl.querySelectorAll(".ayah-note").forEach(function (noteEl) {
      if (noteEl.classList.contains("word-note")) {
        noteEl.addEventListener("click", function () {
          showNoteSheet(ayahPair[0], ayahPair[1], { w1: +noteEl.dataset.w1, w2: +noteEl.dataset.w2 });
        });
      } else {
        noteEl.addEventListener("click", function () { showNoteSheet(ayahPair[0], ayahPair[1]); });
      }
    });
  }

  function countLoadedAyahsInSurah(st) {
    var count = 0;
    for (var i = 0; i < st.blocks.length; i++) {
      if (st.blocks[i][0] === "ayah") count++;
    }
    return count;
  }

  function buildSurahFooterHtml(surahNo, st) {
    var meta = SURAH_META[surahNo - 1];
    var totalAyahs = meta ? meta[5] : 0;
    if (!st.done) {
      var loadedAyahs = countLoadedAyahsInSurah(st);
      return '<button type="button" class="surah-load-more" id="surahLoadMore">Muat ayat berikutnya… (' + loadedAyahs + ' / ' + totalAyahs + ' ayat)</button>';
    }
    var prevMeta = surahNo > 1 ? SURAH_META[surahNo - 2] : null;
    var nextMeta = surahNo < TOTAL_SURAHS ? SURAH_META[surahNo] : null;
    return '<div class="page-number">— <span class="pn-ar" dir="rtl">' + (meta ? meta[1] : ("Surah " + surahNo)) + '</span> · <span dir="ltr">' + totalAyahs + ' ayat</span> —</div>' +
      '<div class="surah-footer-nav">' +
      '<button type="button" class="surah-footer-btn" id="surahFooterNext"' + (nextMeta ? '' : ' disabled') + '>' +
      (nextMeta ? '‹ Surah ' + (surahNo + 1) + ': ' + escapeHtml(nextMeta[2]) : 'Surah Terakhir') +
      '</button>' +
      '<button type="button" class="surah-footer-btn" id="surahFooterPrev"' + (prevMeta ? '' : ' disabled') + '>' +
      (prevMeta ? 'Surah ' + (surahNo - 1) + ': ' + escapeHtml(prevMeta[2]) + ' ›' : 'Surah Pertama') +
      '</button>' +
      '</div>';
  }

  function wireSurahFooter(container, surahNo, st) {
    disconnectSurahObserver();
    var loadBtn = container.querySelector("#surahLoadMore");
    if (loadBtn && !st.done) {
      loadBtn.addEventListener("click", function () {
        loadNextSurahBatchAndAppend(surahNo);
      });
      if (typeof IntersectionObserver !== "undefined") {
        surahLazyObserver = new IntersectionObserver(function (entries) {
          for (var i = 0; i < entries.length; i++) {
            if (entries[i].isIntersecting) {
              loadNextSurahBatchAndAppend(surahNo);
              break;
            }
          }
        }, { root: readerScroll || null, rootMargin: "900px 0px" });
        surahLazyObserver.observe(loadBtn);
      }
      return;
    }
    var prevBtn = container.querySelector("#surahFooterPrev");
    var nextBtn = container.querySelector("#surahFooterNext");
    if (prevBtn) prevBtn.addEventListener("click", function () { if (surahNo > 1) goToSurah(surahNo - 1); });
    if (nextBtn) nextBtn.addEventListener("click", function () { if (surahNo < TOTAL_SURAHS) goToSurah(surahNo + 1); });
  }

  function applySurahBatchToDom(surahNo, delta) {
    var container = document.getElementById("mushafPage");
    if (!container || !isSurahMode() || +container.getAttribute("data-surah") !== surahNo) return;
    var flow = container.querySelector(".ayah-flow");
    if (!flow) return;
    var st = getSurahState(surahNo);
    var cursor = surahCursor[surahNo] || 0;
    var useQcf = qcfFontActive() && !!window.QcfFont;

    if (delta.mergedLastAyah) {
      var mBlock = delta.mergedLastAyah.block;
      var oldEl = flow.querySelector('.ayah-block[data-surah="' + mBlock[1] + '"][data-ayah="' + mBlock[2] + '"]');
      if (oldEl) {
        var tmp = document.createElement("div");
        tmp.innerHTML = buildSurahBlockHtml(mBlock, delta.mergedLastAyah.startWordIdx, cursor, useQcf);
        var freshEl = tmp.firstElementChild;
        if (freshEl) {
          oldEl.parentNode.replaceChild(freshEl, oldEl);
          wireSurahBlockElement(freshEl);
        }
      }
    }

    if (delta.appendedBlocks && delta.appendedBlocks.length) {
      var frag = document.createDocumentFragment();
      var addedEls = [];
      delta.appendedBlocks.forEach(function (item) {
        var wrap = document.createElement("div");
        wrap.innerHTML = buildSurahBlockHtml(item.block, item.startWordIdx, cursor, useQcf);
        while (wrap.firstElementChild) {
          var node = wrap.firstElementChild;
          frag.appendChild(node);
          addedEls.push(node);
        }
      });
      flow.appendChild(frag);
      addedEls.forEach(wireSurahBlockElement);
    }

    // Replace bottom sentinel / footer
    var oldMore = container.querySelector("#surahLoadMore");
    if (oldMore) oldMore.remove();
    var oldFootNum = container.querySelector(".page-number");
    if (oldFootNum) oldFootNum.remove();
    var oldFootNav = container.querySelector(".surah-footer-nav");
    if (oldFootNav) oldFootNav.remove();

    var footWrap = document.createElement("div");
    footWrap.innerHTML = buildSurahFooterHtml(surahNo, st);
    while (footWrap.firstElementChild) container.appendChild(footWrap.firstElementChild);

    wireSurahFooter(container, surahNo, st);
    ensureSurahTranslit(surahNo);
    ensureSurahWaqafIbtida(surahNo);
    applyAyahDecorations();
    applyPlayingHighlight();
    applyBacaanFocus();
    if (playingAyah && playingAyah[0] === surahNo && !karaoke) beginKaraoke(playingAyah);
  }

  function loadNextSurahBatchAndAppend(surahNo) {
    var st = getSurahState(surahNo);
    if (st.done) return Promise.resolve();
    var btn = document.getElementById("surahLoadMore");
    if (btn) {
      btn.classList.add("is-loading");
      btn.textContent = "Memuat ayat berikutnya…";
    }
    var targetEnd = Math.min(st.endPage, st.loadedUpToPage + SURAH_BATCH_PAGES);
    return loadSurahPagesUpTo(surahNo, targetEnd).then(function (delta) {
      if (isSurahMode() && currentSurah === surahNo) {
        applySurahBatchToDom(surahNo, delta);
      }
    }).catch(function (err) {
      console.error(err);
      var curBtn = document.getElementById("surahLoadMore");
      if (curBtn) {
        curBtn.classList.remove("is-loading");
        curBtn.textContent = "Gagal memuat — ketuk untuk coba lagi";
      }
    });
  }

  function ensureSurahLoadedUpToAyah(surahNo, targetAyah) {
    var st = getSurahState(surahNo);
    var targetPage = ayahPageOrCurrent(surahNo, targetAyah);
    // If targetAyah could spill onto the next page, include +1 page so the ayah is 100% complete.
    var loadThrough = Math.min(st.endPage, targetPage + 1);
    if (st.loadedUpToPage >= loadThrough) return Promise.resolve();
    var wasEmpty = st.blocks.length === 0;
    return loadSurahPagesUpTo(surahNo, loadThrough).then(function (delta) {
      if (!isSurahMode() || currentSurah !== surahNo) return;
      if (wasEmpty) renderSurahContent(surahNo, true, true);
      else applySurahBatchToDom(surahNo, delta);
    });
  }

  function renderSurahContent(surahNo, skipScrollReset, skipScrollToView) {
    var container = document.getElementById("mushafPage");
    var st = getSurahState(surahNo);
    var cursor = surahCursor[surahNo] || 0;
    var useQcf = qcfFontActive() && !!window.QcfFont;

    container.setAttribute("data-surah", surahNo);
    container.setAttribute("data-page", st.startPage);
    container.classList.toggle("qcf-mode", useQcf);
    container.style.removeProperty("--qcf-page-font");

    var html = '<div class="ayah-flow">';
    var wordIndex = 0;
    st.blocks.forEach(function (block) {
      html += buildSurahBlockHtml(block, wordIndex, cursor, useQcf);
      if (block[0] === "ayah") {
        block[4].forEach(function (pair) { wordIndex += pair[0].split(" ").length; });
      }
    });
    html += '</div>' + buildSurahFooterHtml(surahNo, st);
    container.innerHTML = html;

    container.querySelectorAll(".ayah-block").forEach(wireSurahBlockElement);
    wireSurahFooter(container, surahNo, st);

    document.getElementById("pageInput").value = surahNo;
    document.getElementById("prevPage").disabled = surahNo <= 1;
    document.getElementById("nextPage").disabled = surahNo >= TOTAL_SURAHS;

    highlightActiveSurah(surahNo);
    updateStatus([surahNo]);
    if (!skipScrollReset) {
      resetPageZoom();
      if (readerScroll) readerScroll.scrollTop = 0;
    }
    scrollToActiveWord(container, currentPage, skipScrollToView);
    afterPageRender();
    ensureSurahTranslit(surahNo);
    ensureSurahWaqafIbtida(surahNo);
  }

  function showSurahLoadError(surahNo) {
    document.getElementById("mushafPage").innerHTML =
      '<div class="page-loading">' +
      '<div>Gagal memuat surah. Cek koneksi internet.</div>' +
      '<button id="retryPageLoad" type="button">Coba lagi</button>' +
      '</div>';
    document.getElementById("retryPageLoad").addEventListener("click", function () { renderSurah(surahNo, true); });
  }

  function renderSurah(surahNo, skipScrollReset, skipScrollToView) {
    if (!(surahNo >= 1 && surahNo <= TOTAL_SURAHS)) return;
    disconnectSurahObserver();
    var isSameSurah = currentSurah === surahNo &&
      document.getElementById("mushafPage") &&
      +document.getElementById("mushafPage").getAttribute("data-surah") === surahNo;
    currentSurah = surahNo;
    currentPage = SURAH_META[surahNo - 1] ? SURAH_META[surahNo - 1][6] : 1;
    saveReadingState();

    var token = ++qcfRenderToken;
    var mode = viewMode;
    document.getElementById("pageInput").value = surahNo;
    document.getElementById("prevPage").disabled = surahNo <= 1;
    document.getElementById("nextPage").disabled = surahNo >= TOTAL_SURAHS;

    var st = getSurahState(surahNo);
    var useQcf = qcfFontActive() && !!window.QcfFont;

    if (st.blocks.length > 0) {
      // Ensure QCF fonts for already-loaded pages are ready if user just switched to QCF V2
      if (useQcf) {
        var missingFonts = [];
        for (var p = st.startPage; p <= st.loadedUpToPage; p++) {
          if (!window.QcfFont.isLoaded(p)) missingFonts.push(window.QcfFont.load(p).catch(function () { return null; }));
        }
        if (missingFonts.length) {
          Promise.all(missingFonts).then(function () {
            if (token !== qcfRenderToken || currentSurah !== surahNo || viewMode !== mode) return;
            renderSurahContent(surahNo, isSameSurah ? true : skipScrollReset, skipScrollToView);
          });
          return;
        }
      }
      renderSurahContent(surahNo, isSameSurah ? true : skipScrollReset, skipScrollToView);
      return;
    }

    document.getElementById("mushafPage").innerHTML =
      '<div class="page-loading"><div class="ar">جَارٍ التَحْمِيل…</div><span>Memuat surah…</span></div>';
    var initialTargetPage = Math.min(st.endPage, st.startPage + SURAH_BATCH_PAGES - 1);
    loadSurahPagesUpTo(surahNo, initialTargetPage).then(function () {
      if (token !== qcfRenderToken || currentSurah !== surahNo || viewMode !== mode) return;
      renderSurahContent(surahNo, skipScrollReset, skipScrollToView);
    }).catch(function (err) {
      console.error(err);
      if (token !== qcfRenderToken || currentSurah !== surahNo || viewMode !== mode) return;
      showSurahLoadError(surahNo);
    });
  }

  function goToSurah(n) {
    if (!n) return;
    n = Math.min(TOTAL_SURAHS, Math.max(1, n));
    focusRange = null;
    renderSurah(n);
  }

  function goToSurahAyah(surah, ayah) {
    if (!(surah >= 1 && surah <= TOTAL_SURAHS)) return;
    var needSwitch = currentSurah !== surah ||
      !document.getElementById("mushafPage") ||
      +document.getElementById("mushafPage").getAttribute("data-surah") !== surah;
    if (needSwitch) goToSurah(surah);
    ensureSurahLoadedUpToAyah(surah, ayah).then(function () {
      if (!isSurahMode() || currentSurah !== surah) return;
      var ayahList = getActiveWordAyahList();
      var lastIdx = -1;
      for (var i = 0; i < ayahList.length; i++) {
        if (ayahList[i][0] === surah && ayahList[i][1] === ayah) lastIdx = i;
      }
      if (lastIdx !== -1) {
        surahCursor[surah] = lastIdx + 1;
        updatePageRevealInPlace(true);
      }
      flashAyah(surah, ayah);
    });
  }

  function goToPage(n) {
    if (!n) return;
    focusRange = null; // a manual page change drops any focus — moveFocus/focusNext* re-arm it via focusAfterNav
    renderPage(n);
  }

  // ---------------- navigation controls ----------------
  // Pages turn via swipe (wireSwipeNavigation), the page-number input, the sidebar, and the
  // arrow keys (keyboard listener below) — the old footer prev/next buttons were removed.
  function goToTypedPage() {
    var v = parseInt(document.getElementById("pageInput").value, 10);
    if (isNaN(v)) return;
    if (isSurahMode()) goToSurah(Math.min(TOTAL_SURAHS, Math.max(1, v)));
    else goToPage(Math.min(TOTAL_PAGES, Math.max(1, v)));
  }
  var pageInputDebounce = null;
  document.getElementById("pageInput").addEventListener("input", function () {
    clearTimeout(pageInputDebounce);
    pageInputDebounce = setTimeout(goToTypedPage, 2000);
  });
  document.getElementById("pageInput").addEventListener("keydown", function (e) {
    if (e.key === "Enter") {
      clearTimeout(pageInputDebounce);
      goToTypedPage();
    }
  });
  document.getElementById("toggleSidebar").addEventListener("click", function () {
    shell.classList.toggle("collapsed");
  });

  // Clicking anywhere outside the sidebar closes it — same as tapping ☰ again. On mobile the
  // sidebar is a fixed overlay (the dimmed reader behind it counts as "outside" too); on
  // desktop/landscape it's in-flow, but the same click-anywhere-else behavior was requested
  // there too (GitHub issue #3). The settings panel closes the same way. The landscape-only
  // floating triggers (edge fabs) are excluded so a tap that just OPENED a panel doesn't
  // bubble up and immediately close it again.
  document.addEventListener("click", function (e) {
    var settingsPanel = document.getElementById("settingsPanel");
    var settingsTrigger = e.target.closest("#toggleSettings, #fabSettings");
    if (settingsPanel && settingsPanel.classList.contains("open") &&
      !settingsPanel.contains(e.target) && !settingsTrigger &&
      !e.target.closest(".tg-sheet, .print-sheet")) {
      settingsPanel.classList.remove("open");
    }
    if (shell.classList.contains("collapsed")) return;
    var sidebarEl = document.getElementById("sidebar");
    if (sidebarEl.contains(e.target) || e.target.closest("#toggleSidebar, #fabSidebar")) return;
    shell.classList.add("collapsed");
  });

  // landscape-phone triggers (the topbar itself is display:none there — see style.css)
  document.getElementById("fabSidebar").addEventListener("click", function () {
    shell.classList.toggle("collapsed");
  });
  document.getElementById("fabSettings").addEventListener("click", function () {
    document.getElementById("settingsPanel").classList.toggle("open");
  });

  window.addEventListener("resize", function () { fitLinesToWidth(); syncFixedBarOffsets(); updateImmersiveRail(); });
  // web fonts (header.topbar's brand text, .page-toolbar's) can finish loading and reflow
  // after boot()'s first measurement ran — re-measure once more after everything's settled so
  // that reflow doesn't leave a stale gap/overlap between the fixed bars and the page content.
  window.addEventListener("load", syncFixedBarOffsets);

  // ---------------- pinch-to-zoom (zooms the page image itself, not the text size) ----------------
  var ZOOM_MIN = 1, ZOOM_MAX = 3;
  var pageZoom = 1;
  var pinchStartDist = null;
  var pinchStartZoom = 1;
  var mushafPageEl = null; // set in buildReaderShell — same stable element every renderPage()

  // applies the transform directly to the element instead of going through a CSS custom
  // property on :root — a :root variable used in one element's `transform` can still make
  // some browsers re-evaluate style more broadly on every update, which made rapid
  // touchmove-driven zooming feel heavy; setting .style.transform is the direct/cheap path.
  function setPageZoom(z) {
    pageZoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
    if (mushafPageEl) mushafPageEl.style.transform = pageZoom === 1 ? "" : "scale(" + pageZoom.toFixed(3) + ")";
    if (readerScroll) readerScroll.classList.toggle("zoomed", pageZoom > 1.001);
  }

  function resetPageZoom() { setPageZoom(1); }

  function touchDistance(a, b) {
    var dx = a.clientX - b.clientX, dy = a.clientY - b.clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  var syncPinchWheelListener = null;

  function wirePinchZoom(el) {
    // touch/wheel events can fire much faster than the screen can repaint — coalesce
    // bursts into at most one style update per animation frame instead of applying every
    // single event synchronously, which was making pinch/pan feel heavy.
    var rafScheduled = false;
    var latestZoom = null;
    var prevMidX = null, prevMidY = null;
    var latestMidX = null, latestMidY = null;

    function flushZoom() {
      rafScheduled = false;
      if (latestZoom === null) return;
      var prevZoom = pageZoom;
      var hasAnchor = mushafPageEl && prevMidX !== null && latestMidX !== null;
      var pageRect = hasAnchor ? mushafPageEl.getBoundingClientRect() : null;
      var contentX = hasAnchor ? (prevMidX - pageRect.left) / prevZoom : 0;
      var contentY = hasAnchor ? (prevMidY - pageRect.top) / prevZoom : 0;

      setPageZoom(latestZoom);

      if (hasAnchor) {
        var pageRectAfter = (pageZoom !== prevZoom) ? mushafPageEl.getBoundingClientRect() : pageRect;
        var dx = (pageRectAfter.left + contentX * pageZoom) - latestMidX;
        var dy = (pageRectAfter.top + contentY * pageZoom) - latestMidY;
        if (dx) {
          var canScrollX = dx > 0 ? (el.scrollLeft < el.scrollWidth - el.clientWidth - 0.5) : (el.scrollLeft > 0.5);
          var slBefore = el.scrollLeft;
          el.scrollLeft = slBefore + dx;
          var actualDx = el.scrollLeft - slBefore;
          prevMidX = canScrollX ? (latestMidX - (dx - actualDx)) : latestMidX;
        } else {
          prevMidX = latestMidX;
        }
        if (dy) {
          var canScrollY = dy > 0 ? (el.scrollTop < el.scrollHeight - el.clientHeight - 0.5) : (el.scrollTop > 0.5);
          var stBefore = el.scrollTop;
          el.scrollTop = stBefore + dy;
          var actualDy = el.scrollTop - stBefore;
          prevMidY = canScrollY ? (latestMidY - (dy - actualDy)) : latestMidY;
        } else {
          prevMidY = latestMidY;
        }
      }
    }
    function scheduleZoom(z, midX, midY) {
      latestZoom = z;
      if (midX !== undefined && midY !== undefined) {
        latestMidX = midX;
        latestMidY = midY;
      }
      if (!rafScheduled) {
        rafScheduled = true;
        requestAnimationFrame(flushZoom);
      }
    }

    var pinchMoveAttached = false;
    var wheelAttached = false;

    function onPinchTouchMove(e) {
      if (isAyahStyleView()) return;
      if (e.touches.length === 2 && pinchStartDist) {
        e.preventDefault();
        var dist = touchDistance(e.touches[0], e.touches[1]);
        var midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        var midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        scheduleZoom(pinchStartZoom * (dist / pinchStartDist), midX, midY);
      }
    }

    function attachPinchMove() {
      if (pinchMoveAttached) return;
      pinchMoveAttached = true;
      el.addEventListener("touchmove", onPinchTouchMove, { passive: false });
    }

    function detachPinchMove() {
      if (!pinchMoveAttached) return;
      pinchMoveAttached = false;
      el.removeEventListener("touchmove", onPinchTouchMove);
    }

    // trackpad pinch — Chrome/Firefox/Safari all report it as a wheel event with ctrlKey set
    function onPinchWheel(e) {
      if (isAyahStyleView()) return;
      if (!e.ctrlKey) return;
      e.preventDefault();
      prevMidX = e.clientX;
      prevMidY = e.clientY;
      scheduleZoom(pageZoom - e.deltaY * 0.01, e.clientX, e.clientY);
    }

    syncPinchWheelListener = function () {
      var wantWheel = !isAyahStyleView();
      if (wantWheel && !wheelAttached) {
        wheelAttached = true;
        el.addEventListener("wheel", onPinchWheel, { passive: false });
      } else if (!wantWheel && wheelAttached) {
        wheelAttached = false;
        el.removeEventListener("wheel", onPinchWheel);
        detachPinchMove();
      }
    };
    syncPinchWheelListener();

    el.addEventListener("touchstart", function (e) {
      if (isAyahStyleView()) return; // no pinch-zoom in the ayah/surah view
      if (e.touches.length === 2) {
        pinchStartDist = touchDistance(e.touches[0], e.touches[1]);
        pinchStartZoom = pageZoom;
        prevMidX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        prevMidY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        latestMidX = prevMidX;
        latestMidY = prevMidY;
        latestZoom = pageZoom;
        attachPinchMove();
      }
    }, { passive: true });
    el.addEventListener("touchend", function (e) {
      if (e.touches.length < 2) {
        pinchStartDist = null;
        detachPinchMove();
      } else if (e.touches.length === 2) {
        pinchStartDist = touchDistance(e.touches[0], e.touches[1]);
        pinchStartZoom = pageZoom;
        prevMidX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        prevMidY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        latestMidX = prevMidX;
        latestMidY = prevMidY;
        latestZoom = pageZoom;
      }
    }, { passive: true });
    el.addEventListener("touchcancel", function () {
      pinchStartDist = null;
      detachPinchMove();
    }, { passive: true });
  }

  // ---------------- hold 400ms + drag left/right with page-curl to turn page ----------------
  // RTL paging feel: hold steady for 400ms to arm page-turn mode (immediately showing a
  // curled page-edge peek), then drag left-to-right (dx > 0) to roll the page and pull the
  // NEXT page in from the left edge, or right-to-left (dx < 0) to go back. Triggers page
  // change only once dragged >= 1/4 of the page width.
  var HOLD_TO_TURN_MS = 400;
  var HOLD_MOVE_TOLERANCE = 12;
  var TURN_THRESHOLD_RATIO = 0.25;
  var CURL_PEEK_PX = 32;
  var CURL_ANIM_MS = 230;

  function wireSwipeNavigation(el) {
    var stage = document.getElementById("pageCurlStage");
    var curlRoll = document.getElementById("pageCurlRoll");
    var curlBadge = document.getElementById("pageCurlBadge");
    var holdTimer = null;
    var animTimer = null;
    var activePointerId = null;
    var startX = 0, startY = 0, lastX = 0, dragOriginX = 0;
    var armed = false, curling = false, isAnimating = false;
    var curDir = 0, curReady = false, curTargetPage = 0, curPageW = 0;

    function clearHoldTimer() {
      if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
    }

    function resetCurlVisuals() {
      if (stage) stage.classList.remove("curl-armed", "curling", "curl-from-left", "curl-from-right", "curl-ready", "curl-animating");
      if (mushafPageEl) {
        mushafPageEl.style.clipPath = "";
        mushafPageEl.style.transformOrigin = "";
        if (pageZoom <= 1.001) mushafPageEl.style.transform = "";
      }
      if (curlRoll) {
        curlRoll.style.left = "";
        curlRoll.style.right = "";
        curlRoll.style.width = "";
        curlRoll.style.opacity = "";
      }
      if (curlBadge) curlBadge.textContent = "";
    }

    function detachDocListeners() {
      document.removeEventListener("pointermove", onMouseMove);
      document.removeEventListener("pointerup", onMouseUp);
      document.removeEventListener("pointercancel", onMouseCancel);
      document.removeEventListener("touchmove", onTouchMovePassive);
      document.removeEventListener("touchmove", onTouchMoveArmed);
      document.removeEventListener("touchend", onTouchEnd);
      document.removeEventListener("touchcancel", onTouchCancel);
    }

    function cancelAll() {
      clearHoldTimer();
      detachDocListeners();
      activePointerId = null;
      armed = false;
      curling = false;
      pageTurnActive = false;
      curDir = 0;
      curReady = false;
      curTargetPage = 0;
      if (!isAnimating) resetCurlVisuals();
    }
    cancelPageTurnHold = function () {
      if (!armed && !curling) cancelAll();
    };

    function applyCurlFrame(dir, curlPx, pageW, ready, inBounds, targetPage) {
      if (!stage || !mushafPageEl || !curlRoll) return;
      stage.classList.add("curling");
      stage.classList.toggle("curl-from-left", dir > 0);
      stage.classList.toggle("curl-from-right", dir < 0);
      stage.classList.toggle("curl-ready", ready);

      var clamped = Math.max(0, Math.min(pageW, curlPx));
      var ratio = pageW > 0 ? clamped / pageW : 0;
      var angle = ratio * 14 * (dir > 0 ? -1 : 1);
      mushafPageEl.style.transformOrigin = dir > 0 ? "right center" : "left center";
      mushafPageEl.style.clipPath = dir > 0
        ? "inset(0 0 0 " + clamped.toFixed(1) + "px)"
        : "inset(0 " + clamped.toFixed(1) + "px 0 0)";
      mushafPageEl.style.transform = "rotateY(" + angle.toFixed(2) + "deg)";

      var rollW = clamped > 1 ? Math.min(84, 16 + clamped * 0.28) : 0;
      var rollEdge = Math.max(0, clamped - rollW * 0.35);
      curlRoll.style.width = rollW.toFixed(1) + "px";
      curlRoll.style.opacity = clamped > 1 ? "1" : "0";
      if (dir > 0) {
        curlRoll.style.left = rollEdge.toFixed(1) + "px";
        curlRoll.style.right = "";
      } else {
        curlRoll.style.right = rollEdge.toFixed(1) + "px";
        curlRoll.style.left = "";
      }

      if (curlBadge) {
        if (isSurahMode()) {
          if (!inBounds) curlBadge.textContent = currentSurah <= 1 ? "Surah pertama" : "Surah terakhir";
          else {
            var sm = SURAH_META[targetPage - 1];
            var sName = sm ? " · " + sm[2] : "";
            curlBadge.textContent = (dir > 0 ? "‹ Surah " : "Surah ") + targetPage + sName + (dir < 0 ? " ›" : "");
          }
        } else {
          if (!inBounds) curlBadge.textContent = currentPage <= 1 ? "Halaman pertama" : "Halaman terakhir";
          else curlBadge.textContent = (dir > 0 ? "‹ Hal. " : "Hal. ") + targetPage + (dir < 0 ? " ›" : "");
        }
      }
    }

    function finishCurl(commit) {
      if (!curling || !stage || !mushafPageEl || !curlRoll) {
        cancelAll();
        return;
      }
      var dir = curDir;
      var targetPage = curTargetPage;
      var maxUnit = isSurahMode() ? TOTAL_SURAHS : TOTAL_PAGES;
      var pageW = curPageW || mushafPageEl.clientWidth || window.innerWidth;
      clearHoldTimer();
      detachDocListeners();
      activePointerId = null;
      armed = false;
      curling = false;
      pageTurnActive = false;
      isAnimating = true;
      stage.classList.remove("curl-armed");
      stage.classList.add("curl-animating");

      if (commit && targetPage >= 1 && targetPage <= maxUnit) {
        mushafPageEl.style.clipPath = dir > 0
          ? "inset(0 0 0 " + pageW.toFixed(1) + "px)"
          : "inset(0 " + pageW.toFixed(1) + "px 0 0)";
        mushafPageEl.style.transform = "rotateY(" + (dir > 0 ? -18 : 18) + "deg)";
        curlRoll.style.width = "16px";
        curlRoll.style.opacity = "0";
        if (dir > 0) { curlRoll.style.left = pageW.toFixed(1) + "px"; curlRoll.style.right = ""; }
        else { curlRoll.style.right = pageW.toFixed(1) + "px"; curlRoll.style.left = ""; }
      } else {
        mushafPageEl.style.clipPath = "inset(0 0 0 0)";
        mushafPageEl.style.transform = "rotateY(0deg)";
        curlRoll.style.width = "0px";
        curlRoll.style.opacity = "0";
        if (dir > 0) { curlRoll.style.left = "0px"; curlRoll.style.right = ""; }
        else { curlRoll.style.right = "0px"; curlRoll.style.left = ""; }
      }

      clearTimeout(animTimer);
      animTimer = setTimeout(function () {
        animTimer = null;
        isAnimating = false;
        resetCurlVisuals();
        if (commit && targetPage >= 1 && targetPage <= maxUnit) {
          if (isSurahMode()) goToSurah(targetPage);
          else goToPage(targetPage);
        }
      }, CURL_ANIM_MS);
    }

    function armPageTurn() {
      holdTimer = null;
      if (activePointerId === null || isAnimating || pageZoom > 1.001) return;
      if (wordSel) { cancelAll(); return; }
      if (cancelActiveWordPress) cancelActiveWordPress();
      armed = true;
      pageTurnActive = true;
      if (typeof activePointerId === "string") {
        document.removeEventListener("touchmove", onTouchMovePassive);
        document.addEventListener("touchmove", onTouchMoveArmed, { passive: false });
      }
      dragOriginX = lastX;
      curPageW = (mushafPageEl && mushafPageEl.clientWidth) || window.innerWidth;
      armSuppressNextWordClick();
      var curUnit = isSurahMode() ? currentSurah : currentPage;
      var maxUnit = isSurahMode() ? TOTAL_SURAHS : TOTAL_PAGES;
      var peekDir = curUnit < maxUnit ? 1 : -1;
      curDir = peekDir;
      curReady = false;
      curTargetPage = 0;
      if (stage) stage.classList.add("curl-armed", "curl-animating");
      applyCurlFrame(peekDir, CURL_PEEK_PX, curPageW, false, true, curUnit + peekDir);
      try { if (navigator.vibrate) navigator.vibrate(20); } catch (e) { /* unsupported */ }
    }

    function canStartOnTarget(target) {
      if (isAnimating || pageZoom > 1.001) return false;
      if (Date.now() < swipeLockedUntil) return false;
      if (target && target.closest && target.closest("button, input, select, textarea, a, .ayah-popup, .note-sheet, .tg-sheet, .print-sheet")) return false;
      // In Mushaf mode, the current word owns long-press + drag stabilo; don't arm page-curl on it.
      // In Per Ayat & Per Surah mode, horizontal swipe selects words immediately without hold,
      // so steady-hold anywhere on the page (including the active word/translation) can turn pages.
      if (!isAyahStyleView()) {
        var wordTarget = target && target.closest ? target.closest(".word[data-idx], .wgloss[data-idx], .ayah-word") : null;
        if (wordTarget) {
          var idxEl = wordTarget.dataset.idx !== undefined ? wordTarget : wordTarget.querySelector("[data-idx]");
          if (idxEl && isCurrentWordIdx(+idxEl.dataset.idx)) return false;
        }
        var trTarget = target && target.closest ? target.closest(".ayah-translation") : null;
        if (trTarget) {
          var block = trTarget.closest(".ayah-block");
          if (block && isCurrentAyah([+block.dataset.surah, +block.dataset.ayah])) return false;
        }
      }
      return true;
    }

    function beginHold(id, x, y) {
      activePointerId = id;
      startX = lastX = x;
      startY = y;
      armed = false;
      curling = false;
      clearHoldTimer();
      holdTimer = setTimeout(armPageTurn, HOLD_TO_TURN_MS);
    }

    function handleMove(x, y) {
      lastX = x;
      if (!armed) {
        if (Math.abs(x - startX) > HOLD_MOVE_TOLERANCE || Math.abs(y - startY) > HOLD_MOVE_TOLERANCE) {
          cancelAll();
        }
        return;
      }
      var dx = x - dragOriginX;
      if (!curling && Math.abs(dx) < 4) return;
      if (!curling && stage) stage.classList.remove("curl-animating");
      curling = true;
      var dir = dx >= 0 ? 1 : -1;
      var curUnit = isSurahMode() ? currentSurah : currentPage;
      var maxUnit = isSurahMode() ? TOTAL_SURAHS : TOTAL_PAGES;
      var targetPage = curUnit + dir;
      var inBounds = targetPage >= 1 && targetPage <= maxUnit;
      var pageW = curPageW || (mushafPageEl && mushafPageEl.clientWidth) || window.innerWidth;
      var absDx = Math.abs(dx);
      var curlPx = inBounds ? Math.min(pageW, Math.max(CURL_PEEK_PX, absDx)) : Math.min(pageW * 0.12, absDx * 0.25);
      var ready = inBounds && absDx >= pageW * TURN_THRESHOLD_RATIO;
      curDir = dir;
      curReady = ready;
      curTargetPage = inBounds ? targetPage : 0;
      applyCurlFrame(dir, curlPx, pageW, ready, inBounds, targetPage);
    }

    function handleEnd() {
      releaseSuppressNextWordClickSoon();
      if (curling) finishCurl(curReady);
      else if (armed) { curling = true; finishCurl(false); }
      else cancelAll();
    }

    function handleCancel() {
      releaseSuppressNextWordClickSoon();
      if (curling || armed) { curling = true; finishCurl(false); }
      else cancelAll();
    }

    // Touch input (mobile/tablet): start with a PASSIVE listener so normal vertical scrolling
    // stays on the compositor thread; only upgrade to non-passive once the 400ms hold arms.
    function findActiveTouch(e) {
      if (typeof activePointerId !== "string") return null;
      if (e.touches.length > 1) { handleCancel(); return null; }
      var id = activePointerId.slice(6);
      for (var i = 0; i < e.touches.length; i++) {
        if (String(e.touches[i].identifier) === id) return e.touches[i];
      }
      return null;
    }

    function onTouchMovePassive(e) {
      var t = findActiveTouch(e);
      if (!t) return;
      handleMove(t.clientX, t.clientY);
    }

    function onTouchMoveArmed(e) {
      var t = findActiveTouch(e);
      if (!t) return;
      if (armed || curling) e.preventDefault();
      handleMove(t.clientX, t.clientY);
    }

    function onTouchEnd(e) {
      if (typeof activePointerId !== "string") return;
      var id = activePointerId.slice(6);
      for (var i = 0; i < e.changedTouches.length; i++) {
        if (String(e.changedTouches[i].identifier) === id) { handleEnd(); return; }
      }
    }

    function onTouchCancel() {
      if (typeof activePointerId === "string") handleCancel();
    }

    el.addEventListener("touchstart", function (e) {
      if (e.touches.length > 1) { handleCancel(); return; }
      if (activePointerId !== null && !isAnimating) cancelAll();
      if (!canStartOnTarget(e.target)) return;
      var t = e.touches[0];
      beginHold("touch:" + t.identifier, t.clientX, t.clientY);
      document.addEventListener("touchmove", onTouchMovePassive, { passive: true });
      document.addEventListener("touchend", onTouchEnd, { passive: true });
      document.addEventListener("touchcancel", onTouchCancel, { passive: true });
    }, { passive: true });

    // Mouse input (desktop)
    function onMouseMove(e) {
      if (e.pointerId !== activePointerId) return;
      handleMove(e.clientX, e.clientY);
    }
    function onMouseUp(e) {
      if (e.pointerId !== activePointerId) return;
      handleEnd();
    }
    function onMouseCancel(e) {
      if (e.pointerId !== activePointerId) return;
      handleCancel();
    }

    el.addEventListener("pointerdown", function (e) {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      if (activePointerId !== null && !isAnimating) cancelAll();
      if (!canStartOnTarget(e.target)) return;
      beginHold(e.pointerId, e.clientX, e.clientY);
      document.addEventListener("pointermove", onMouseMove);
      document.addEventListener("pointerup", onMouseUp);
      document.addEventListener("pointercancel", onMouseCancel);
    });

    // Block native OS long-press text selection / context menu (~500ms buzz + touchcancel)
    // on the mushaf reading surface so the 400ms hold-to-turn gesture completes cleanly.
    el.addEventListener("contextmenu", function (e) { e.preventDefault(); });
    el.addEventListener("selectstart", function (e) { e.preventDefault(); });
  }

  // ---------------- keyboard: space to reveal next word, backspace to undo ----------------
  document.addEventListener("keydown", function (e) {
    var tag = (e.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea") return;

    if (e.code === "Space") {
      e.preventDefault();
      if (kegiatanMode === "bacaan") moveFocus(1); else moveCursor(1);
    } else if (e.key === "Backspace") {
      e.preventDefault();
      if (kegiatanMode === "bacaan") moveFocus(-1); else moveCursor(-1);
    }

    if (e.key === "ArrowRight") {
      if (isSurahMode()) goToSurah(currentSurah + 1);
      else goToPage(currentPage + 1);
    } else if (e.key === "ArrowLeft") {
      if (isSurahMode()) goToSurah(currentSurah - 1);
      else goToPage(currentPage - 1);
    } else if (e.key === "Escape" && immersive) {
      // desktop keyboard users expect Esc to leave a chrome-less mode
      setImmersive(false);
    }
  });

  // ---------------- boot ----------------
  function boot() {
    applyKegiatanUI(); // body.activity-bacaan must be on BEFORE the first render paints focus
    applyTingkatanSembunyiUI();
    renderSidebar();
    renderBookmarkList();
    renderHistoryList();
    renderNoteList();
    applyNavPanelModeUI();
    buildReaderShell();
    wireSettingsPanel(); // re-applies the Kegiatan UI, harmless idempotent
    wireAudioBar();
    var startPage = loadReadingState();
    applyViewModeUI(); // resync topbar Surah/Halaman input after loadReadingState restores currentSurah
    if (isSurahMode()) renderSurah(currentSurah);
    else renderPage(startPage);
  }

  window.addEventListener("pagehide", saveReadingState);
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") saveReadingState();
  });

  try {
    boot();
  } catch (err) {
    console.error(err);
    reader.innerHTML =
      '<div class="center-screen">' +
      '<div class="ar">تَعَذَّرَ التَحْمِيل</div>' +
      '<div>Gagal memuat aplikasi. Coba muat ulang halaman ini.</div>' +
      '</div>';
  }

  // collapse sidebar by default wherever it renders as an overlay (--ayah-size for narrow
  // screens is set in CSS)
  if (isOverlaySidebarMode()) {
    shell.classList.add("collapsed");
    fitLinesToWidth();
  }
})();
