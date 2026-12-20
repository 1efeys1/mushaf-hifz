#!/usr/bin/env node
// Mengunduh seluruh 114 surah transliterasi Bahasa Indonesia dari equran.id
// ke satu file statis `translit-id.json` di root repo (format ringkas:
// { "1": ["teks ayat 1", "teks ayat 2", ...], ... }).
//
// Penggunaan:
//   node build/build_translit_id.js
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const OUT_FILE = path.join(ROOT, "translit-id.json");
const API_BASE = "https://equran.id/api/v2/surat/";
const TOTAL_SURAHS = 114;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchSurah(surahNo, retries = 8) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(`${API_BASE}${surahNo}`, {
        headers: { "User-Agent": "mushaf-hifz-translit-builder/1.0" },
      });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      const json = await res.json();
      const list = json && json.data && Array.isArray(json.data.ayat) ? json.data.ayat : null;
      if (!list || !list.length) throw new Error("data ayat kosong");
      const sorted = list.slice().sort((a, b) => a.nomorAyat - b.nomorAyat);
      return sorted.map((a) => (typeof a.teksLatin === "string" ? a.teksLatin.trim() : ""));
    } catch (err) {
      lastErr = err;
      const waitMs = err && err.status === 429 ? 5000 * attempt : 800 * attempt;
      if (attempt < retries) {
        if (err && err.status === 429) {
          console.log(`  [429] Surah ${surahNo}, tunggu ${waitMs / 1000}s (percobaan ${attempt}/${retries})`);
        }
        await sleep(waitMs);
      }
    }
  }
  throw lastErr;
}

async function main() {
  const result = {};
  let totalAyahs = 0;
  let failed = [];

  for (let s = 1; s <= TOTAL_SURAHS; s++) {
    try {
      const ayahs = await fetchSurah(s);
      result[String(s)] = ayahs;
      totalAyahs += ayahs.length;
      if (s % 15 === 0 || s === 1 || s === TOTAL_SURAHS) {
        console.log(`Progress: ${s}/${TOTAL_SURAHS} surah (${totalAyahs} ayat)`);
      }
      await sleep(120);
    } catch (err) {
      console.error(`Gagal surah ${s}: ${err.message}`);
      failed.push(s);
    }
  }

  if (failed.length) {
    console.error(`\n${failed.length} surah gagal: ${failed.join(", ")}`);
    process.exit(1);
  }

  const out = JSON.stringify(result);
  const tmp = OUT_FILE + ".tmp";
  fs.writeFileSync(tmp, out, "utf8");
  fs.renameSync(tmp, OUT_FILE);

  const bytes = Buffer.byteLength(out, "utf8");
  console.log(`\nSelesai! ${TOTAL_SURAHS} surah, ${totalAyahs} ayat -> ${OUT_FILE} (${(bytes / 1024).toFixed(1)} KB)`);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
