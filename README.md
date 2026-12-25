# AlyzTheAnimasi

Web uploader untuk mengubah HTML/Three.js/WebGL menjadi MP4 menggunakan GitHub Actions.

## Setup
1. Buat/pilih repository GitHub **AlyzSyinee/alyz-video-html**. Upload seluruh isi project ini ke root repository.
2. Workflow GitHub Actions sudah tersedia satu kali di `.github/workflows/build.yml`.
3. Aktifkan Actions dan beri workflow permission read repository contents.
4. Buat GitHub fine-grained token untuk repository tersebut dengan **Contents: Read and write** serta **Actions: Read and write**. Simpan sebagai environment variable Vercel `GITHUB_TOKEN`. Jangan pernah memasukkannya ke browser.
5. Deploy project ke Vercel. Set env: `GITHUB_TOKEN`, `GITHUB_OWNER=AlyzSyinee`, `GITHUB_REPO=alyz-video-html`, `GITHUB_BRANCH=main`.
6. Install dependency lokal dengan `npm install` bila ingin menjalankan renderer lokal.

## Upload format
- HTML mandiri `.html` / `.htm`, atau ZIP yang berisi `index.html` (boleh berada di subfolder).
- Asset relatif di dalam ZIP didukung.
- HTML yang mengambil asset eksternal memerlukan koneksi internet yang tersedia pada runner.
- Render memakai ukuran canvas/video/SVG yang terdeteksi dari HTML (fallback 1280×720), 30 FPS, dan Chromium/Playwright + FFmpeg. Durasi maksimum 180 detik, ukuran file sumber maksimum 50 MB.

## Download hasil
Setelah build selesai, buka tautan GitHub Actions yang muncul di halaman. Di halaman run GitHub, unduh artifact bernama `alyz-video` dari bagian Artifacts. Tidak ada endpoint download manual di Vercel.

## Catatan kompatibilitas
Renderer merekam tampilan halaman secara real-time. Animasi CSS/Three.js biasa akan berjalan, tetapi audio, input interaktif, WebGL tertentu, dan konten yang bergantung pada gesture pengguna mungkin perlu disesuaikan. Ukuran output mengikuti ukuran konten yang terdeteksi dari HTML.
