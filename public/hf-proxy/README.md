---
title: CBT Supabase Proxy
emoji: 🚀
colorFrom: indigo
colorTo: emerald
sdk: docker
app_port: 7860
pinned: false
---

# CBT Proxy & Shared Cache (Hugging Face Spaces)

Proxy cepat berbasis Node.js (Docker port `7860`) untuk membantu meringankan kuota **Cloudflare Workers (batas 100.000 request/hari)** dan **Supabase Egress (batas 5 GB/bulan)** dengan memanfaatkan **RAM 16 GB gratis & bandwidth unlimited** di Hugging Face Spaces.

## Fitur Utama
1. **Tanpa Batas 100rb Request/Hari & Bandwidth Unlimited**: Cocok sebagai proxy utama atau jalur cadangan (*failover*) saat Cloudflare mencapai kuota harian.
2. **Shared RAM Cache hingga 512 MB + Singleflight Coalescing**: Jika 250 siswa membuka soal (`cbt_questions`) atau pengaturan ujian secara bersamaan, server hanya menarik **1 kali** dari Supabase lalu membagikannya ke 250 siswa dari RAM.
3. **Cache Bypass untuk Nilai & Login**: Submit ujian (`cbt_grade_and_submit_exam`), hasil ujian (`cbt_exam_results`), dan login siswa/guru selalu diteruskan langsung ke Supabase.
4. **Kompatibel dengan Monitor Egress Admin**: Mendukung endpoint `/__cbt-egress-stats` di tab **Manajemen Database**.

## Cara Pasang Cepat di Hugging Face Spaces (Gratis)
1. Buka **https://huggingface.co/new-space** dan login.
2. Isi nama Space (misal: `cbt-proxy`), pilih **License: MIT**, **SDK: Docker**, template **Blank**, visibilitas **Public**, lalu klik **Create Space**.
3. Masuk ke tab **Files** → **Add file** → upload atau paste 3 file dari folder `hf-proxy`:
   - `Dockerfile`
   - `package.json`
   - `server.mjs`
   - *(Opsional)* edit isi `README.md` di Space dan tambahkan bagian YAML header (`sdk: docker`, `app_port: 7860`) di paling atas.
4. *(Opsional jika pindah ke project Supabase baru)* Di tab **Settings** → **Variables and secrets**, tambahkan:
   - `SUPABASE_TARGET_URL` = URL project Supabase baru Anda
   - `SUPABASE_ANON_KEY` = Anon key project Supabase baru Anda
5. Tunggu status Space menjadi **Running** (hijau), lalu salin URL Space Anda (format: `https://username-cbt-proxy.hf.space` — klik menu titik tiga **Embed this Space** → **Direct URL**).
6. Tempel URL tersebut di menu Admin **Manajemen Database** pada kolom **URL Proxy Cadangan / Hugging Face Space** (atau jadikan URL Koneksi Utama), lalu klik **Simpan & Sinkron Cloud**.

> **Penting:** Penyimpanan lokal Space gratis bersifat sementara (ter-reset jika Space tidur/restart). Oleh karena itu, tetap simpan database permanen di Supabase dan rutin unduh file `.json` dari menu **Backup & Pulihkan**.
