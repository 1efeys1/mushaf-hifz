# Aturan Menaikkan Versi, Commit, dan Push (`nevaku/mushaf-hifz`)

Ikuti aturan ini setiap kali menyelesaikan perubahan, menaikkan versi, melakukan commit, dan push pada repo `nevaku/mushaf-hifz`.

## 1. Branch Kerja (`main`)

- Selalu bekerja di branch `main` terlebih dahulu sebelum commit/push.
- Pastikan branch `main` sinkron dengan `origin/main`:
  ```bash
  git fetch origin main
  git checkout main
  ```

## 2. Menaikkan Versi & Cache-Busting

- **Format versi:** `<major>.<minor>-<YYYYMMDD>` (contoh: `1.49-20261216`).
  - Naikkan `<minor>` sebesar `+1` dari versi saat ini di `index.html`.
  - Gunakan tanggal hari ini dalam format `YYYYMMDD` (tanpa akhiran `-M`).
- Perbarui **seluruh** kemunculan versi lama ke versi baru di:
  1. `index.html`:
     - `<meta name="app-version" content="<versi>">`
     - `<div class="settings-label">Versi mushaf-hifz <versi></div>`
     - Semua query `?v=<versi>` pada `manifest.json`, `fonts.css`, `style.css`, dan seluruh `<script>` aset (`surah-meta.js`, `ayah-page.js`, `quran-api.js`, `page-layout.js`, `qcf-font.js`, `audio.js`, `app.js`, `pwa.js`, `sinkron.js`).
     - (`sw.js` membaca versi secara otomatis dari `app-version`, tidak perlu diubah manual.)
  2. `README.md`:
     - Baris `**Live**:` (query `?w=<versi>` dan teks label `mushaf-hifz <versi>`).

## 3. Verifikasi & Commit

- Jalankan pemeriksaan sintaks (`node --check` pada file JS yang diubah) sebelum commit.
- Gunakan pesan commit bergaya Conventional Commits dengan versi di akhir judul:
  - Contoh: `fix(audio): ... (v1.49)` atau `feat(ui): ... (v1.50)`

## 4. Push

- Push langsung ke branch `main`:
  ```bash
  git push origin main
  ```
