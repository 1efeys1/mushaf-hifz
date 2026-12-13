# Aturan Menaikkan Versi, Commit, dan Push (`nevaku/mushaf-hifz`)

Ikuti aturan ini setiap kali menyelesaikan perubahan, menaikkan versi, melakukan commit, dan push pada repo `nevaku/mushaf-hifz`.

## 1. Branch Kerja (`mutakhir`)

- Selalu bekerja di branch `mutakhir` terlebih dahulu sebelum commit/push.
- Jika repo baru di-clone dan hanya memiliki `main`, ambil dan pindah ke `origin/mutakhir`:
  ```bash
  git fetch origin mutakhir:refs/remotes/origin/mutakhir
  git checkout -b mutakhir origin/mutakhir
  ```

## 2. Menaikkan Versi & Cache-Busting

- **Format versi:** `<major>.<minor>-<YYYYMMDD>-M` (contoh: `1.33-20261211-M`).
  - Naikkan `<minor>` sebesar `+1` dari versi saat ini di `index.html`.
  - Gunakan tanggal hari ini dalam format `YYYYMMDD` dengan akhiran `-M`.
- Perbarui **seluruh** kemunculan versi lama ke versi baru di:
  1. `index.html`:
     - `<meta name="app-version" content="<versi>">`
     - `<div class="settings-label">Versi nevaku-mushaf-hifz <versi></div>`
     - Semua query `?v=<versi>` pada `manifest.json`, `fonts.css`, `style.css`, dan seluruh `<script>` aset (`surah-meta.js`, `ayah-page.js`, `quran-api.js`, `page-layout.js`, `qcf-font.js`, `audio.js`, `app.js`, `pwa.js`, `sinkron.js`).
     - (`sw.js` membaca versi secara otomatis dari `app-version`, tidak perlu diubah manual.)
  2. `README.md`:
     - Baris `**Live**:` (query `?w=<versi>` dan teks label `nevaku-mushaf-hifz <versi>`).

## 3. Verifikasi & Commit

- Jalankan pemeriksaan sintaks (`node --check` pada file JS yang diubah) sebelum commit.
- Gunakan pesan commit bergaya Conventional Commits dengan versi di akhir judul:
  - Contoh: `fix(audio): ... (v1.33)` atau `feat(ui): ... (v1.34)`

## 4. Push (Jangan Merge)

- Push langsung ke branch `mutakhir`:
  ```bash
  git push origin mutakhir
  ```
- **Jangan merge** ke `main` dan jangan membuka/menjalankan merge PR kecuali diminta secara eksplisit oleh pengguna.
