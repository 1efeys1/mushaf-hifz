// Turns api.quran.com's per-word verse data into the page's line-by-line structure the reader
// renders — surah headers, Basmalah lines, and text lines made of [surah, ayah, startWord, text,
// endsAyah, isSajda] runs. Pure transform: no network, no DOM, same shape every time for the
// same input (see quran-api.js for fetching, app.js for rendering).
//
// Line format (one entry per visual mushaf line), matches api.quran.com's own line_number field
// so the 15-line-per-page layout is exactly what the API says it is, not something computed here:
//   surah header: ["h", surahNumber, arabicTitle]
//   Basmalah:     ["b"]
//   text line:    ["t", [[surah, ayah, startWordPosition, [word1, word2, ...], endsAyah, isSajda, tajweedWords, glossWords, qcfCodes], ...]]
//     — one array entry per run of consecutive words belonging to the same ayah; most lines have
//       exactly one run, a line spanning an ayah boundary has two+. Words stay as an array (one
//       entry per API word entry — an entry CAN render as multiple word spans when it carries a
//       trailing waqf mark, see app.js). `endsAyah` is true only when
//       this run's last word is genuinely the ayah's last word on this page (the API marks the
//       ayah-ending digit as its own "end"-type word entry, right after it) — an ayah that
//       continues onto the next page has no such marker on this page, so no run here ends it.
//       `tajweedWords` is the raw text_uthmani_tajweed string per word entry (inline
//       `<rule class=...>` tags, see app.js), parallel to the words array — parallel to word
//       ENTRIES, never re-split here; alignment to rendered spans is resolved at render time.
//       `glossWords` is the per-word translation text (word.translation.text from the
//       translated fetch — both view modes read that fetch now), same parallel shape, null
//       entries where the API has no gloss.
//       `qcfCodes` is the per-word code_v2 string (Quran.com's QPC V2 glyph codes, Private Use
//       Area) — the same parallel-to-word-ENTRIES shape. The Mushaf view renders these with the
//       page's matching QCF font (see qcf-font.js) instead of the Unicode words; the Unicode
//       `text` array stays the source of truth for segment counts (a waqf-split entry counts
//       two) so the reveal cursor/data-idx indices never change. text_uthmani and code_v2 split
//       into the SAME number of segments (verified across sampled pages), so code_v2 maps 1:1
//       onto the rendered per-segment spans. The Per Ayat view ignores this and keeps Unicode.
(function(window){
  "use strict";

  function buildPageLines(pageNo, verses, surahMeta){
    var entries = [];
    verses.forEach(function(v){
      var colon = v.verse_key.indexOf(":");
      var surah = +v.verse_key.slice(0, colon);
      var ayah = +v.verse_key.slice(colon + 1);
      var isSajda = v.sajdah_number != null;
      v.words.forEach(function(w){
        if (w.page_number !== pageNo) return;
        entries.push({
          surah: surah, ayah: ayah, line: w.line_number, position: w.position,
          text: w.text_uthmani, tajweed: w.text_uthmani_tajweed || null,
          gloss: w.translation ? (w.translation.text || null) : null,
          code: w.code_v2 || null,
          isEnd: w.char_type_name !== "word", isSajda: isSajda
        });
      });
    });

    var lines = [];
    var lastSurah = null;
    var curLineNum = null;
    var runs = null;
    var curRun = null;

    function flushRun(endsAyah){
      if (curRun) runs.push([curRun.surah, curRun.ayah, curRun.startWord, curRun.words, !!endsAyah, curRun.isSajda, curRun.tajweed, curRun.gloss, curRun.codes]);
      curRun = null;
    }
    function flushLine(){
      flushRun(false);
      if (runs && runs.length) lines.push(["t", runs]);
      runs = null;
    }

    entries.forEach(function(e){
      // The ayah-ending marker's own `line_number` doesn't always match the line its word is
      // actually on — real mushaf typesetting sometimes pushes the tiny number-circle glyph to
      // the start of the next line when it doesn't fit, and the API data reflects that. Handle
      // it before any line-number bookkeeping so it always lands on the run it belongs to,
      // never triggers a premature line flush, and never opens a stray line/run of its own.
      if (e.isEnd){
        flushRun(true);
        return;
      }
      if (e.surah !== lastSurah && e.ayah === 1){
        flushLine();
        var meta = surahMeta[e.surah - 1];
        lines.push(["h", e.surah, meta[1]]);
        if (meta[7]) lines.push(["b"]);
        lastSurah = e.surah;
        curLineNum = null;
      }
      if (e.line !== curLineNum){
        flushLine();
        runs = [];
        curLineNum = e.line;
      }
      if (!curRun || curRun.surah !== e.surah || curRun.ayah !== e.ayah){
        flushRun(false);
        curRun = { surah: e.surah, ayah: e.ayah, startWord: e.position, words: [], tajweed: [], gloss: [], codes: [], isSajda: e.isSajda };
      }
      curRun.words.push(e.text);
      curRun.tajweed.push(e.tajweed);
      curRun.gloss.push(e.gloss);
      curRun.codes.push(e.code);
    });
    flushLine();

    return lines;
  }

  // Same page, grouped by ayah instead of by mushaf line_number — for the "Per Ayat" study
  // view (word-by-word + full-ayah translation), which reads continuously rather than
  // reproducing the printed page's exact line breaks. Needs `translations` (the verse-level
  // translation resource id) and `language` (word-by-word gloss language) requested on the
  // fetch for `word.translation`/`verse.translations` to be present — see quran-api.js's
  // loadTranslatedPage.
  //
  // Block format:
  //   surah header: ["h", surahNumber, arabicTitle]
  //   Basmalah:     ["b"]
  //   ayah block:   ["ayah", surah, ayah, isSajda, [[word, wordTranslation, tajweedText, codeV2], ...], ayahTranslation, startWord]
  //     — startWord is the first page-word's 1-indexed position *within its ayah* (from the
  //       API, same field mushaf-mode runs use as their own startWord). Needed by app.js's hint
  //       words: an ayah split across a page boundary only has its tail words here, so "first N
  //       words of the ayah" has to be computed from this, not from the word's index in this
  //       page's own (possibly-partial) word list. tajweedText is the raw text_uthmani_tajweed
  //       string (inline rule tags, see app.js), null when the fetch didn't include it. codeV2 is
  //       the word's code_v2 glyph string — the Per Ayat view paints it with the page's QCF font
  //       when the "QCF V2" choice is active (see qcf-font.js / app.js), the same as the
  //       Mushaf view; a word entry renders as ONE span here (not split per segment), so the raw
  //       code is used as-is.
  function buildAyahBlocks(pageNo, verses, surahMeta){
    var blocks = [];
    var lastSurah = null;

    verses.forEach(function(v){
      var colon = v.verse_key.indexOf(":");
      var surah = +v.verse_key.slice(0, colon);
      var ayah = +v.verse_key.slice(colon + 1);
      var wordsOnPage = v.words.filter(function(w){ return w.page_number === pageNo && w.char_type_name === "word"; });
      if (!wordsOnPage.length) return; // this verse doesn't actually appear on this page

      if (surah !== lastSurah && ayah === 1){
        var meta = surahMeta[surah - 1];
        blocks.push(["h", surah, meta[1]]);
        if (meta[7]) blocks.push(["b"]);
        lastSurah = surah;
      }

      var words = wordsOnPage.map(function(w){
        return [w.text_uthmani, w.translation ? w.translation.text : "", w.text_uthmani_tajweed || null, w.code_v2 || null];
      });
      var ayahTranslation = (v.translations && v.translations[0]) ? v.translations[0].text : "";
      var isSajda = v.sajdah_number != null;
      blocks.push(["ayah", surah, ayah, isSajda, words, ayahTranslation, wordsOnPage[0].position]);
    });

    return blocks;
  }

  // Surah-scoped ayah blocks for the "Per Surah" study view: filters verses strictly to
  // `surahNo` across one or more mushaf pages (`pageEntries = [{ pageNo, verses }, ...]`),
  // merges ayahs that span a mushaf page boundary into a single ayah block, and attaches each
  // word's originating `pageNo` (5th tuple element) so per-page QCF V2 fonts can still be
  // applied accurately per word.
  function buildSurahAyahBlocks(surahNo, pageEntries, surahMeta, includeHeader){
    var blocks = [];
    if (includeHeader && surahMeta && surahMeta[surahNo - 1]){
      var meta = surahMeta[surahNo - 1];
      blocks.push(["h", surahNo, meta[1]]);
      if (meta[7]) blocks.push(["b"]);
    }

    var ayahBlocksByNo = Object.create(null);
    (pageEntries || []).forEach(function(entry){
      if (!entry || !Array.isArray(entry.verses)) return;
      var pageNo = entry.pageNo;
      entry.verses.forEach(function(v){
        var colon = v.verse_key.indexOf(":");
        var surah = +v.verse_key.slice(0, colon);
        if (surah !== surahNo) return;
        var ayah = +v.verse_key.slice(colon + 1);
        var wordsOnPage = v.words.filter(function(w){ return w.page_number === pageNo && w.char_type_name === "word"; });
        if (!wordsOnPage.length) return;

        var words = wordsOnPage.map(function(w){
          return [w.text_uthmani, w.translation ? w.translation.text : "", w.text_uthmani_tajweed || null, w.code_v2 || null, pageNo];
        });
        var ayahTranslation = (v.translations && v.translations[0]) ? v.translations[0].text : "";
        var isSajda = v.sajdah_number != null;

        var existing = ayahBlocksByNo[ayah];
        if (existing){
          for (var i = 0; i < words.length; i++) existing[4].push(words[i]);
          if (!existing[5] && ayahTranslation) existing[5] = ayahTranslation;
          if (isSajda) existing[3] = true;
        } else {
          var block = ["ayah", surah, ayah, isSajda, words, ayahTranslation, wordsOnPage[0].position];
          ayahBlocksByNo[ayah] = block;
          blocks.push(block);
        }
      });
    });

    return blocks;
  }

  window.PageLayout = {
    buildPageLines: buildPageLines,
    buildAyahBlocks: buildAyahBlocks,
    buildSurahAyahBlocks: buildSurahAyahBlocks
  };
})(window);
