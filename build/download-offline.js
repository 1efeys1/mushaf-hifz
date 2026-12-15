#!/usr/bin/env node
// Mengunduh seluruh aset yang dibutuhkan agar Mushaf Hifz dapat berjalan 100% offline
// tanpa koneksi internet (zero-dependency, memakai built-in Node.js fetch/fs/path).
//
// Penggunaan:
//   node build/download-offline.js                 # font QCF (604) + data halaman (604) + timings audio (114)
//   node build/download-offline.js --with-audio    # + audio murattal per surah (114 MP3 gapless)
//   node build/download-offline.js --audio-ayah    # + audio per ayat (6236 MP3)
//   node build/download-offline.js --audio-wbw     # + audio per kata (~77rb MP3)
//   node build/download-offline.js --all           # semua aset di atas (termasuk seluruh audio)
//   node build/download-offline.js --force         # unduh ulang file yang sudah ada
//   node build/download-offline.js --concurrency=8 # jumlah unduhan paralel (default: 6)
//   node build/download-offline.js --only=fonts,pages,timings
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const QCF_DIR = path.join(ROOT, "fonts", "qcf");
const PAGES_DIR = path.join(ROOT, "data", "pages");
const TIMINGS_DIR = path.join(ROOT, "data", "timings");
const SURAH_AUDIO_DIR = path.join(ROOT, "data", "audio", "surah");
const AYAH_AUDIO_DIR = path.join(ROOT, "data", "audio", "ayah");
const WBW_AUDIO_DIR = path.join(ROOT, "data", "audio", "wbw");

const QCF_CDN = "https://quran.com/fonts/quran/hafs/v2/woff2/p";
const PAGES_API = "https://api.quran.com/api/qdc/verses/by_page/";
const WORD_FIELDS = "text_uthmani,text_uthmani_tajweed,line_number,position,code_v2";
const VERSE_FIELDS = "verse_key,sajdah_number";
const TIMINGS_API = "https://api.quran.com/api/qdc/audio/reciters/7/audio_files?chapter=";
const AYAH_CDN = "https://cdn.islamic.network/quran/audio/128/ar.alafasy/";
const WBW_CDN = "https://audio.qurancdn.com/wbw/";

const TOTAL_PAGES = 604;
const TOTAL_SURAHS = 114;
const TOTAL_AYAHS = 6236;

function pad3(n) {
  return String(n).padStart(3, "0");
}

function parseArgs(argv) {
  const opts = {
    force: false,
    concurrency: 6,
    fonts: true,
    pages: true,
    timings: true,
    audioSurah: false,
    audioAyah: false,
    audioWbw: false,
    help: false,
  };

  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") opts.help = true;
    else if (arg === "--force" || arg === "-f") opts.force = true;
    else if (arg === "--with-audio" || arg === "--audio") opts.audioSurah = true;
    else if (arg === "--audio-ayah") opts.audioAyah = true;
    else if (arg === "--audio-wbw") opts.audioWbw = true;
    else if (arg === "--all") {
      opts.audioSurah = true;
      opts.audioAyah = true;
      opts.audioWbw = true;
    } else if (arg.startsWith("--concurrency=")) {
      const n = parseInt(arg.slice("--concurrency=".length), 10);
      if (n >= 1 && n <= 32) opts.concurrency = n;
    } else if (arg.startsWith("--only=")) {
      const set = new Set(arg.slice("--only=".length).split(",").map((s) => s.trim()).filter(Boolean));
      opts.fonts = set.has("fonts");
      opts.pages = set.has("pages");
      opts.timings = set.has("timings");
      opts.audioSurah = set.has("audio") || set.has("surah");
      opts.audioAyah = set.has("ayah");
      opts.audioWbw = set.has("wbw");
    } else {
      console.error("Argumen tidak dikenal:", arg);
      opts.help = true;
    }
  }
  return opts;
}

function printHelp() {
  console.log(`Mushaf Hifz — Pengunduh Aset Offline

Penggunaan:
  node build/download-offline.js [opsi]

Opsi default (tanpa flag audio):
  Mengunduh font QCF (604), data halaman Qur'an + terjemah (604), dan timings audio (114).
  Total ~60-80 MB — cukup agar seluruh mushaf & terjemah berjalan tanpa internet.

Opsi tambahan:
  --with-audio, --audio   Ikut unduh 114 MP3 murattal per-surah (gapless)
  --audio-ayah            Ikut unduh 6236 MP3 per-ayat (cadangan/surah 82)
  --audio-wbw             Ikut unduh MP3 per-kata (dari data halaman, ukuran besar)
  --all                   Unduh semua aset termasuk seluruh audio di atas
  --only=<daftar>         Pilih sebagian: fonts,pages,timings,audio,ayah,wbw
  --force, -f             Unduh ulang meskipun file lokal sudah ada
  --concurrency=<N>       Jumlah unduhan paralel, 1..32 (default: 6)
  --help, -h              Tampilkan bantuan ini
`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchWithRetry(url, type = "buffer", retries = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "mushaf-hifz-offline-downloader/1.0" },
      });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        if (res.status === 404) throw err;
        throw err;
      }
      if (type === "json") return await res.json();
      const ab = await res.arrayBuffer();
      return Buffer.from(ab);
    } catch (err) {
      lastErr = err;
      if (err && err.status === 404) break;
      if (attempt < retries) await sleep(400 * attempt);
    }
  }
  throw lastErr;
}

function fileNonEmpty(filePath) {
  try {
    return fs.statSync(filePath).size > 0;
  } catch {
    return false;
  }
}

async function writeAtomic(filePath, data) {
  const tmp = filePath + ".tmp";
  await fs.promises.writeFile(tmp, data);
  await fs.promises.rename(tmp, filePath);
}

async function runPool(label, items, concurrency, worker) {
  let ok = 0;
  let skip = 0;
  let missing = 0;
  const missingItems = [];
  const failed = [];
  let idx = 0;
  const total = items.length;
  const step = Math.max(1, Math.min(25, Math.floor(total / 10) || 1));

  console.log(`\n[${label}] Memulai (${total} item, paralel=${concurrency})...`);

  async function next() {
    while (true) {
      const i = idx++;
      if (i >= total) return;
      const item = items[i];
      try {
        const res = await worker(item);
        if (res === "skip") skip++;
        else ok++;
      } catch (err) {
        if (err && err.status === 404) {
          missing++;
          missingItems.push(item);
        } else {
          failed.push({ item, err: err.message || String(err) });
        }
      }
      const done = ok + skip + missing + failed.length;
      if (done % step === 0 || done === total) {
        const missNote = missing ? ` tidak_ada=${missing}` : "";
        process.stdout.write(`  ... ${done}/${total} (unduh=${ok} lewati=${skip}${missNote} gagal=${failed.length})\n`);
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, total || 1) }, () => next());
  await Promise.all(workers);

  if (missingItems.length) {
    console.log(`[${label}] ${missingItems.length} tidak tersedia di CDN (HTTP 404): ${missingItems.slice(0, 10).join(", ")}${missingItems.length > 10 ? ", ..." : ""}`);
  }
  if (failed.length) {
    console.warn(`[${label}] ${failed.length} gagal:`);
    for (const f of failed.slice(0, 10)) {
      console.warn(`  - ${JSON.stringify(f.item)}: ${f.err}`);
    }
    if (failed.length > 10) console.warn(`  ... dan ${failed.length - 10} lainnya.`);
  }
  return { ok, skip, missing, failed };
}

async function downloadFonts(opts) {
  fs.mkdirSync(QCF_DIR, { recursive: true });
  const pages = Array.from({ length: TOTAL_PAGES }, (_, i) => i + 1);
  return runPool("Font QCF V2", pages, opts.concurrency, async (n) => {
    const out = path.join(QCF_DIR, `QCF_P${pad3(n)}.woff2`);
    if (!opts.force && fileNonEmpty(out)) return "skip";
    const buf = await fetchWithRetry(`${QCF_CDN}${n}.woff2`, "buffer");
    if (!buf.length) throw new Error("empty woff2");
    await writeAtomic(out, buf);
    return "ok";
  });
}

function buildPageUrl(pageNo, apiPage) {
  let url = `${PAGES_API}${pageNo}?words=true&word_fields=${WORD_FIELDS}` +
    `&fields=${VERSE_FIELDS}&translations=33&language=id&word_translation_language=id&mushaf=1&per_page=all`;
  if (apiPage > 1) url += `&page=${apiPage}`;
  return url;
}

async function fetchFullPageVerses(pageNo) {
  let combined = [];
  let apiPage = 1;
  while (true) {
    const data = await fetchWithRetry(buildPageUrl(pageNo, apiPage), "json");
    if (!data || !Array.isArray(data.verses)) throw new Error("bentuk respons API tidak terduga");
    combined = combined.concat(data.verses);
    const nextPage = data.pagination && data.pagination.next_page;
    if (nextPage && nextPage > apiPage) apiPage = nextPage;
    else break;
  }
  if (!combined.length) throw new Error("verses kosong");
  return combined;
}

async function downloadPages(opts) {
  fs.mkdirSync(PAGES_DIR, { recursive: true });
  const pages = Array.from({ length: TOTAL_PAGES }, (_, i) => i + 1);
  return runPool("Data Halaman Qur'an", pages, opts.concurrency, async (n) => {
    const out = path.join(PAGES_DIR, `${pad3(n)}.json`);
    if (!opts.force && fileNonEmpty(out)) return "skip";
    const verses = await fetchFullPageVerses(n);
    await writeAtomic(out, JSON.stringify({ verses }));
    return "ok";
  });
}

async function downloadTimings(opts) {
  fs.mkdirSync(TIMINGS_DIR, { recursive: true });
  const surahs = Array.from({ length: TOTAL_SURAHS }, (_, i) => i + 1);
  return runPool("Timings Audio Surah", surahs, opts.concurrency, async (s) => {
    const out = path.join(TIMINGS_DIR, `${pad3(s)}.json`);
    if (!opts.force && fileNonEmpty(out)) return "skip";
    const json = await fetchWithRetry(`${TIMINGS_API}${s}&segments=true`, "json");
    const f = json && json.audio_files && json.audio_files[0];
    if (!f || !Array.isArray(f.verse_timings) || !f.verse_timings.length) {
      throw new Error("verse_timings kosong");
    }
    await writeAtomic(out, JSON.stringify(json));
    return "ok";
  });
}

async function downloadSurahAudio(opts) {
  fs.mkdirSync(SURAH_AUDIO_DIR, { recursive: true });
  const surahs = Array.from({ length: TOTAL_SURAHS }, (_, i) => i + 1);
  return runPool("Audio Surah (Gapless MP3)", surahs, Math.min(opts.concurrency, 4), async (s) => {
    const out = path.join(SURAH_AUDIO_DIR, `${pad3(s)}.mp3`);
    if (!opts.force && fileNonEmpty(out)) return "skip";
    const timingPath = path.join(TIMINGS_DIR, `${pad3(s)}.json`);
    let timingJson;
    if (fileNonEmpty(timingPath)) {
      timingJson = JSON.parse(await fs.promises.readFile(timingPath, "utf8"));
    } else {
      timingJson = await fetchWithRetry(`${TIMINGS_API}${s}&segments=true`, "json");
    }
    const audioUrl = timingJson && timingJson.audio_files && timingJson.audio_files[0] && timingJson.audio_files[0].audio_url;
    if (!audioUrl) throw new Error("audio_url tidak ditemukan");
    const buf = await fetchWithRetry(audioUrl, "buffer");
    if (!buf.length) throw new Error("empty mp3");
    await writeAtomic(out, buf);
    return "ok";
  });
}

async function downloadAyahAudio(opts) {
  fs.mkdirSync(AYAH_AUDIO_DIR, { recursive: true });
  const ayahs = Array.from({ length: TOTAL_AYAHS }, (_, i) => i + 1);
  return runPool("Audio Per-Ayat (MP3)", ayahs, opts.concurrency, async (g) => {
    const out = path.join(AYAH_AUDIO_DIR, `${g}.mp3`);
    if (!opts.force && fileNonEmpty(out)) return "skip";
    const buf = await fetchWithRetry(`${AYAH_CDN}${g}.mp3`, "buffer");
    if (!buf.length) throw new Error("empty mp3");
    await writeAtomic(out, buf);
    return "ok";
  });
}

function collectWbwKeysFromPages() {
  const keys = new Set();
  for (let p = 1; p <= TOTAL_PAGES; p++) {
    const file = path.join(PAGES_DIR, `${pad3(p)}.json`);
    if (!fileNonEmpty(file)) continue;
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const verses = Array.isArray(data) ? data : (data.verses || []);
    for (const v of verses) {
      if (!v || !v.verse_key || !Array.isArray(v.words)) continue;
      const parts = v.verse_key.split(":");
      const s = pad3(parseInt(parts[0], 10));
      const a = pad3(parseInt(parts[1], 10));
      let ordinal = 0;
      for (const w of v.words) {
        if (!w || w.char_type_name !== "word") continue;
        ordinal++;
        keys.add(`${s}_${a}_${pad3(ordinal)}`);
      }
    }
  }
  return Array.from(keys);
}

async function downloadWbwAudio(opts) {
  fs.mkdirSync(WBW_AUDIO_DIR, { recursive: true });
  const keys = collectWbwKeysFromPages();
  if (!keys.length) {
    console.warn("\n[Audio Per-Kata] data/pages/*.json belum ada — unduh pages terlebih dahulu.");
    return { ok: 0, skip: 0, failed: [] };
  }
  return runPool("Audio Per-Kata (WBW MP3)", keys, opts.concurrency, async (key) => {
    const out = path.join(WBW_AUDIO_DIR, `${key}.mp3`);
    if (!opts.force && fileNonEmpty(out)) return "skip";
    const buf = await fetchWithRetry(`${WBW_CDN}${key}.mp3`, "buffer");
    if (!buf.length) throw new Error("empty mp3");
    await writeAtomic(out, buf);
    return "ok";
  });
}

function dirHasFiles(dirPath, ext) {
  try {
    return fs.readdirSync(dirPath).some((n) => n.endsWith(ext));
  } catch {
    return false;
  }
}

async function writeOfflineManifest() {
  const dataDir = path.join(ROOT, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const manifest = {
    fonts: dirHasFiles(QCF_DIR, ".woff2"),
    pages: dirHasFiles(PAGES_DIR, ".json"),
    timings: dirHasFiles(TIMINGS_DIR, ".json"),
    audioSurah: dirHasFiles(SURAH_AUDIO_DIR, ".mp3"),
    audioAyah: dirHasFiles(AYAH_AUDIO_DIR, ".mp3"),
    audioWbw: dirHasFiles(WBW_AUDIO_DIR, ".mp3"),
    updatedAt: new Date().toISOString(),
  };
  await writeAtomic(path.join(dataDir, "offline-manifest.json"), JSON.stringify(manifest, null, 2));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  let totalFailed = 0;
  if (opts.fonts) totalFailed += (await downloadFonts(opts)).failed.length;
  if (opts.pages) totalFailed += (await downloadPages(opts)).failed.length;
  if (opts.timings) totalFailed += (await downloadTimings(opts)).failed.length;
  if (opts.audioSurah) totalFailed += (await downloadSurahAudio(opts)).failed.length;
  if (opts.audioAyah) totalFailed += (await downloadAyahAudio(opts)).failed.length;
  if (opts.audioWbw) totalFailed += (await downloadWbwAudio(opts)).failed.length;

  await writeOfflineManifest();

  console.log("\nSelesai.");
  if (totalFailed > 0) {
    console.warn(`Ada ${totalFailed} file gagal diunduh. Jalankan ulang script ini untuk melanjutkan yang gagal.`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
