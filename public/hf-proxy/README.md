---
title: CBT Supabase Proxy
emoji: 🚀
colorFrom: indigo
colorTo: emerald
sdk: docker
app_port: 7860
pinned: false
---

# CBT Proxy, RAM Cache & Arsip Backup Hugging Face (`Febrian1919`)

Proxy cepat berbasis Node.js (Docker port `7860`) untuk membantu meringankan kuota **Cloudflare Workers (batas 100.000 request/hari)** dan **Supabase Egress (batas 5 GB/bulan)** dengan memanfaatkan **RAM 16 GB gratis & bandwidth unlimited** di Hugging Face Spaces — plus dukungan arsip backup ke **Hugging Face Dataset** memakai token **`CBT-SMPN2-PACET-STORAGE`**.

## Fitur Utama
1. **Tanpa Batas 100rb Request/Hari & Bandwidth Unlimited**: Cocok sebagai proxy utama atau jalur cadangan (*failover*) saat Cloudflare mencapai kuota harian.
2. **Shared RAM Cache hingga 512 MB + Singleflight Coalescing**: Jika 250 siswa membuka soal (`cbt_questions`) atau pengaturan ujian secara bersamaan, server hanya menarik **1 kali** dari Supabase lalu membagikannya ke seluruh siswa dari RAM.
3. **Cache Bypass untuk Nilai & Login**: Submit ujian (`cbt_grade_and_submit_exam`), hasil ujian (`cbt_exam_results`), dan login siswa/guru selalu diteruskan langsung ke Supabase.
4. **Opsional Arsip Backup Permanen ke Dataset HF**: Memanfaatkan token `CBT-SMPN2-PACET-STORAGE` di **Space Secrets** untuk menyimpan snapshot JSON soal, kunci jawaban, siswa, jadwal & hasil ujian ke Dataset privat `Febrian1919/cbt-smpn2-pacet-storage`.

## Cara Melanjutkan Setup untuk Akun `Febrian1919`
1. Buka **https://huggingface.co/new-space** (Anda sudah login sebagai **Febrian1919**).
2. Isi Space name: **`cbt-proxy`**, **License: MIT**, **SDK: Docker**, template **Blank**, visibilitas **Public**, lalu klik **Create Space**.
3. Di tab **Files** → upload atau buat 3 file dari folder `hf-proxy`:
   - `Dockerfile`
   - `package.json`
   - `server.mjs`
4. **(Opsional untuk Arsip Backup Dataset)**
   - Buat Dataset **Private** di **https://huggingface.co/new-dataset** bernama **`cbt-smpn2-pacet-storage`** (`Febrian1919/cbt-smpn2-pacet-storage`).
   - Pastikan token **`CBT-SMPN2-PACET-STORAGE`** memiliki izin **Write** ke repositori/dataset tersebut.
   - Di Space `cbt-proxy` buka **Settings** → **Variables and secrets**:
     - Tambahkan **New secret** `HF_TOKEN` = nilai token `CBT-SMPN2-PACET-STORAGE` (`hf_...`) *(jangan pernah menaruh token `hf_...` di GitHub atau kode frontend!)*.
     - Tambahkan **New variable** `HF_DATASET_REPO` = `Febrian1919/cbt-smpn2-pacet-storage`.
5. Tunggu status Space menjadi **Running** (hijau). URL langsung Space Anda adalah:
   `https://febrian1919-cbt-proxy.hf.space`
6. Buka menu Admin CBT → **Manajemen Database**, klik **✨ Isi URL Febrian1919** pada kolom **URL Proxy Cadangan / Hugging Face Space**, lalu klik **💾 Simpan & Sinkron Cloud**.
