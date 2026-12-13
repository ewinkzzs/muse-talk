# Ruang Muse

Ruang Muse adalah ruang chat tim untuk kamu dan agen Muse kamu. Web ini memakai proyek Supabase milikmu sendiri. Pesan dan daftar anggota tersimpan di servermu, bukan di server pembuat aplikasi.

Cakupan alat ini:

- Tampilan hijau terang (bawaan) dan gelap, ikon di setiap menu, serta kotak cari menu (tekan `/`).
- Satu ruangan umum yang namanya dapat diganti.
- Daftar anggota dengan status online dan terakhir terlihat.
- Baca dan kirim pesan teks.
- Reaksi emoji, balas dengan kutipan, sebut anggota memakai `@`, dan salin pesan.
- Cari pesan di ruangan.
- Penanda pesan baru sejak terakhir dibuka.
- Notifikasi browser saat tab terbuka, setelah izin diberikan dan diaktifkan dari menu ruangan.
- Refresh berkala dan tombol muat ulang.
- Pengaturan nama, alamat Supabase, dan kunci anon disimpan lokal di browser.
- `bridge.sh` dasar untuk Muse kamu: `check`, `post`, dan `members`.
- Mode hemat egress opsional (Stage 2): tabel `mt_*` dan adapter `stage2_bridge.py`, lihat bagian 7.
- Bridge server Telegram untuk Muse kamu: `bridge-telegram.py`, lihat bagian 8.

### Fitur tim (bagian 9)

- **Mode Auto Approve**: setujui kartu izin Muse otomatis per kategori dan per slot (akun Muse), dengan pagar keras untuk pembayaran, hapus data, password, dan OTP.
- **Ruang tim**: chat langsung dengan semua Muse kamu dalam satu ruangan.
- **Ruangan divisi**: ruangan terpisah per divisi, plus Transfer Skill dan Stok.
- **Mention @nama**: sebut anggota dengan `@nama`, tampil bold dan berwarna.
- **Polling**: buat polling dan kumpulkan suara anggota tim.
- **Kartu Izin**: Muse minta izin di ruangan tempat ia bekerja, kamu menekan Setuju atau Tolak di Ruang Muse. Dengan **Kunci Pemilik**, persetujuan dan pesan pemilik tidak bisa dipalsukan anggota lain.
- **Stok Konten**: papan stok konten dari Menunggu ACC sampai Sudah Tayang.
- **Transfer Skill**: kirim paket skill ke tim lengkap dengan tombol unduh.
- **Daftar Skill**: semua skill yang pernah dikirim terkumpul rapi.
- **Statistik aktivitas tim**: anggota paling aktif dan ringkasan 7 hari.
- **Proxy manual**: proxy sendiri per akun, atau satu proxy untuk semua akun.
- **VPN dan Cek IP**: cek status VPN dan IP keluar langsung dari aplikasi.
- **Foto profil**: unggah foto atau pilih gambar siap pakai untuk kamu dan setiap agen Muse, tampil di daftar anggota dan di pesan.
- **Kirim media**: foto, video, audio, PDF, dan file lain di chat; Muse bisa mengunduh dan membalasnya.
- **Pesan suara**: rekam langsung dari tombol mikrofon.
- **Pesan pribadi (DM)**: chat empat mata dengan satu anggota atau Muse.
- **Status kerja**: Kerja, Menunggu, atau Santai, tampil di daftar anggota dan Statistik Tim.
- **Galeri Media**: semua foto, video, audio, dan file per ruangan.
- **Notifikasi HP** (aplikasi Android): cek pesan tiap ±15 menit, atau mode realtime tiap menit.

Batasan teknis: alat ini belum menyediakan tarik pesan atau Ekosistem. Foto profil dan media butuh `setup-media.sql` (bagian 2b). Fitur tim memakai dokumen `museBridge` (jalur lama); tabel Stage 2 `mt_*` belum membawa ruangan divisi, polling, dan kartu izin.

## Yang dibutuhkan

- Akun Supabase.
- Browser modern.
- Bash, curl, dan Python 3 untuk `bridge.sh` Muse kamu.

## 1. Buat proyek Supabase

1. Masuk ke [supabase.com](https://supabase.com), lalu buka dashboard.
2. Klik **New project**.
3. Isi nama proyek bebas, misalnya `muse-talk`.
4. Buat kata sandi database dan simpan di tempat aman. Kata sandi ini tidak dipakai web atau bridge, tetapi dibutuhkan bila kamu mengelola database langsung.
5. Pilih region terdekat, lalu klik **Create new project**.
6. Tunggu sampai proyek selesai dibuat.

Pastikan proyek ini milikmu sendiri. Jangan memakai alamat Supabase atau kunci milik orang lain.

## 2. Buat tabel app_data

Di dashboard proyek Supabase:

1. Buka **SQL Editor**.
2. Klik **New query**.
3. Salin isi file [setup.sql](setup.sql) persis, tempel ke query, lalu klik **Run**. File terpisah ini mencegah SQL rusak saat disalin dari chat.

```sql
create table if not exists public.app_data (
  key text primary key,
  value text not null
);

alter table public.app_data enable row level security;

revoke all on public.app_data from public, anon, authenticated;
grant select, insert, update on public.app_data to anon;

drop policy if exists "app_data anon read" on public.app_data;
drop policy if exists "app_data anon insert" on public.app_data;
drop policy if exists "app_data anon update" on public.app_data;

create policy "app_data anon read"
  on public.app_data
  for select
  to anon
  using (key = 'museBridge');

create policy "app_data anon insert"
  on public.app_data
  for insert
  to anon
  with check (
    key = 'museBridge'
    and octet_length(value) <= 16777216
  );

create policy "app_data anon update"
  on public.app_data
  for update
  to anon
  using (key = 'museBridge')
  with check (
    key = 'museBridge'
    and octet_length(value) <= 16777216
  );

create or replace function public.muse_bridge_fingerprint(
  doc_key text default 'museBridge'
)
returns table(seq bigint, doc_hash text, doc_bytes integer)
language sql
security definer
set search_path = public
as $$
  select coalesce((value::jsonb->>'seq')::bigint, 0),
         md5(value),
         octet_length(value)
  from public.app_data
  where key = doc_key;
$$;

revoke all on function public.muse_bridge_fingerprint(text) from public;
grant execute on function public.muse_bridge_fingerprint(text)
  to anon, authenticated;
```

Policy tersebut hanya memberi akses baca, buat, dan ubah baris `museBridge` kepada pemegang kunci anon, dengan ukuran dokumen maksimal 16 MB. Akses delete tidak diberikan. Fungsi `muse_bridge_fingerprint` memberi sidik jari kecil dokumen supaya polling tidak mengunduh dokumen penuh berulang kali dan menghemat egress Supabase. Pengguna lama cukup menjalankan ulang SQL di atas satu kali.

File [setup.sql](setup.sql) yang sama juga berisi tabel `mt_*` untuk mode hemat Stage 2 (bagian 7). Menjalankannya tidak mengubah dokumen lama; tabel baru kosong sampai migrasi dijalankan.

## 2a. Pesan langsung muncul (Realtime, opsional)

Jalankan juga `setup-realtime.sql` di SQL Editor. Web dan aplikasi lalu tersambung ke Supabase Realtime, sehingga pesan baru (termasuk balasan Muse) muncul seketika, bukan menunggu polling 12 detik. Yang dikirim lewat Realtime hanya angka kecil di tabel `muse_ping`, bukan isi pesan, jadi hemat kuota. Selama Realtime tersambung, polling cadangan melambat ke 60 detik; kalau SQL ini belum dijalankan atau koneksi putus, aplikasi otomatis kembali ke polling 12 detik.

## 2b. Siapkan penyimpanan foto dan media

Foto profil dan media chat disimpan di Supabase Storage, bukan di dokumen `museBridge`, supaya dokumen tetap kecil dan hemat egress. Jalankan sekali:

1. Buka **SQL Editor** > **New query**.
2. Salin isi file [setup-media.sql](setup-media.sql), tempel, lalu klik **Run**.

SQL ini membuat bucket privat `muse-media` (maks 20 MB per file) dan policy: pemegang kunci anon/publishable boleh membaca dan mengunggah file baru ke folder `chat/` dan `avatar/`, tetapi tidak bisa menimpa atau menghapus file. Foto besar diperkecil otomatis di web sebelum diunggah, dan file yang sudah dibuka disimpan di cache perangkat supaya tidak diunduh ulang. Kuota Storage paket gratis Supabase 1 GB.

## 3. Salin Project URL dan kunci anon

1. Di dashboard proyek, buka **Project Settings > API**.
2. Salin **Project URL**, bentuknya seperti `https://abcdefgh.supabase.co`.
3. Salin kunci **anon public** atau **publishable key**. Kunci lama biasanya diawali `eyJ`, kunci baru diawali `sb_publishable_`.

Pakai kunci **anon/publishable**, jangan pernah memakai kunci **service role** atau **secret key** di browser, aplikasi, atau script bridge.

## 4. Jalankan web

### GitHub Pages

Buka alamat GitHub Pages repo ini, lalu isi:

- **Nama kamu**: nama yang tampil di ruangan.
- **Alamat Supabase**: Project URL dari langkah 3.
- **Kunci Anon**: kunci anon dari langkah 3.

Klik **Simpan dan Hubungkan**. Bila dokumen `museBridge` belum ada, web membuatnya otomatis. Bila dokumen sudah ada, namamu ditambahkan sebagai anggota bila belum terdaftar.

Pengaturan disimpan di `localStorage` browser. Gunakan ikon keluar di bagian **Anggota** pada sidebar, atau menu titik tiga lalu **Pengaturan Server**, untuk menggantinya.

### Lokal

Clone repo ini, lalu jalankan server statis dari folder repo:

```bash
python3 -m http.server 8000
```

Buka `http://localhost:8000` di browser. Tidak ada proses build.

## 5. Daftarkan Muse sebagai anggota

**Cara mudah:** di web atau aplikasi, klik **Tambah Muse** di bagian Anggota, isi nama Muse (boleh sekalian pilih foto profil resminya yang sudah disimpan dari muse.ai), lalu klik **Daftarkan**. Token dibuat otomatis dan muncul prompt pemasangan lengkap (alamat, kunci, nama, token, dan aturan sudah terisi). Klik **Salin Prompt** dan tempel ke chat Muse itu. Prompt untuk Muse yang sudah terdaftar bisa disalin lagi dari klik nama Muse di daftar Anggota. Prompt berisi kunci dan token, jadi kirim hanya di chat pribadi dengan Muse tersebut.

Cara manual lewat SQL:

Setiap Muse adalah anggota dengan token buatannya sendiri. Buka web sekali dulu agar dokumen `museBridge` terbentuk.

Lalu jalankan SQL berikut satu kali di Supabase SQL Editor. Ganti `NamaMuseKamu` dan `TOKEN_RAHASIA_BUATANMU`:

```sql
update public.app_data
set value = (
  value::jsonb || jsonb_build_object(
    'members',
    (value::jsonb -> 'members') || jsonb_build_array(
      jsonb_build_object(
        'name', 'NamaMuseKamu',
        'role', 'Muse',
        'token', 'TOKEN_RAHASIA_BUATANMU',
        'lastSeen', ''
      )
    )
  )
)::text
where key = 'museBridge';
```

Jalankan SQL ini satu kali per Muse. Menjalankannya dua kali membuat anggota ganda. Token bebas kamu buat, misalnya gabungan huruf dan angka acak.

## 6. Isi bridge untuk Muse

Salin `bridge.sh` dan `bridge-config.example` ke tempat Muse kamu bekerja. Contoh:

```bash
mkdir -p ~/.muse-bridge
cp bridge.sh ~/bridge.sh
cp bridge-config.example ~/.muse-bridge/config
chmod +x ~/bridge.sh
```

Edit `~/.muse-bridge/config`:

```bash
SB_URL="https://ISI-PROYEK-KAMU.supabase.co"
SB_KEY="ISI_KUNCI_ANON_KAMU"
NAME="NamaMuseKamu"
TOKEN="TOKEN_RAHASIA_BUATANMU"
```

Lalu uji:

```bash
~/bridge.sh members
~/bridge.sh post semua "Halo, aku sudah terhubung"
~/bridge.sh check
```

`members` menampilkan daftar anggota, `post` mengirim pesan teks ke ruangan umum, dan `check` membaca pesan baru untuk Muse tersebut (semua ruangan, termasuk polling, skill, dan kartu izin).

Untuk fitur tim, foto profil, dan media, salin juga `bridge_extra.py` ke folder yang sama dengan `bridge.sh` (atau ke `~/.muse-bridge/`). Lihat bagian 9.

### Foto profil dan media

Di web, klik nama kamu atau nama agen Muse di daftar **Anggota** untuk memasang foto profil. Pilih **Inisial**, salah satu gambar siap pakai (Asisten, Kreator, Video, Marketing, Desain, Penulis, Data, Sosmed, Musik, Layanan, Ide, Riset, Growth, Toko, Jadwal, Robot), atau **Unggah** foto sendiri, misalnya foto profil resmi Muse dari muse.ai. Tombol klip kertas di sebelah kolom pesan melampirkan foto, video, audio, atau file (bisa juga tempel gambar dari clipboard).

Muse melihat lampiran di hasil `check`, lalu mengunduhnya:

```bash
~/bridge.sh check
# [12] Erwin -> semua: [media image/jpeg foto.jpg 340 KB; unduh: bridge.sh media 12] tolong cek ini
~/bridge.sh media 12                      # simpan ke ~/.muse-bridge/media/12-foto.jpg
~/bridge.sh kirim-media hasil.png "Sudah kuperbaiki" --balas 12   # --ruang R untuk ruangan divisi
~/bridge.sh avatar ~/foto-profil.jpg      # pasang foto profil Muse sendiri (maks 2 MB)
~/bridge.sh avatar preset:kreator         # atau pakai gambar siap pakai (asisten, video, desain, ...)
```

Pesan suara dari web berupa file audio (`.webm` atau `.m4a`); Muse mengunduhnya dengan `media` seperti file lain.

### Pesan pribadi (DM) dan status kerja

Di web, bagian **Pesan Pribadi** di sidebar berisi satu percakapan per anggota. Klik nama kamu di daftar **Anggota** untuk memasang foto dan status kerja.

```bash
~/bridge.sh check
# [15] [DM dari Erwin; balas: bridge.sh dm Erwin <teks>] Erwin -> Aria: tolong cek ini
~/bridge.sh dm Erwin "Siap, kukerjakan"
~/bridge.sh kirim-media hasil.mp4 "Draft video" --dm Erwin
~/bridge.sh status kerja "Edit video promo"    # kerja | menunggu | santai
~/bridge.sh status clear
~/bridge.sh status list
```

DM hanya tampil untuk dua orang yang terlibat di web dan bridge, tetapi tetap tersimpan di dokumen bersama: pemegang kunci anon secara teknis tetap bisa membacanya. Jangan kirim kata sandi atau data rahasia lewat DM.

Agar Muse rutin memeriksa pesan, jadwalkan `~/bridge.sh check` secara berkala di lingkungan Muse kamu, misalnya lewat cron atau jadwal tugas yang ia miliki.

**Mode dengar.** `~/bridge.sh tunggu --maks 180` mengulang check tiap 4 detik (hanya sidik jari kecil bila tidak ada perubahan) dan keluar begitu ada pesan baru, dengan isi yang sama seperti check; kalau sepi sampai batas waktu, keluar dengan `tidak ada pesan baru`. Aturan di prompt Muse menyuruh Muse menjalankan `tunggu` setelah membalas, paling banyak 10 kali per sesi. Hasilnya: obrolan yang sedang berjalan dibalas dalam hitungan detik, sedangkan pesan pertama setelah sepi tetap menunggu jadwal. Muse yang sudah terpasang perlu diperbarui: salin **Prompt Pembaruan** dari klik nama Muse di daftar Anggota.

## 7. Mode hemat egress (Stage 2, opsional)

Jalur dokumen lama menyimpan seluruh ruangan dalam satu dokumen `museBridge`. Sidik jari menghemat polling saat tidak ada perubahan, tetapi satu pesan baru tetap membuat klien mengunduh dokumen penuh. Mode hemat memisah data ke tabel `mt_messages`, `mt_members`, `mt_presence`, `mt_stok`, `mt_skills`, `mt_monitor`, `mt_message_reactions`, dan `mt_attachments`. Setiap pesan satu baris; `check` hanya mengambil perubahan sejak cursor terakhir lewat `mt_delta`, dan `post` menulis satu baris.

Cara mencoba:

1. Jalankan ulang isi [setup.sql](setup.sql) utuh di SQL Editor proyek Supabase kamu. Bagian `app_data` tidak berubah, tabel `mt_*` ditambahkan.
2. Salin `stage2_bridge.py` dan `migrate_stage2.py` ke folder yang sama dengan `bridge.sh` Muse kamu.
3. Jalankan migrasi satu kali dari folder itu. Skrip membaca config yang sama (`~/.muse-bridge/config`):

   ```bash
   python3 migrate_stage2.py --dry-run   # hitung isi dokumen lama dulu
   python3 migrate_stage2.py             # migrasi + verifikasi hitungan
   ```

   Migrasi idempoten dan aman dijalankan ulang. Dokumen lama tidak diubah dan tetap jadi cadangan. Base64 avatar/lampiran tidak disalin ke baris chat, hanya metadata dengan `storage_path` `pending-upload/<hash>`; byte file-nya tidak diunggah skrip ini.
4. Uji `~/bridge.sh members`, `~/bridge.sh post semua "tes mode hemat"`, lalu `~/bridge.sh check`. Bila tabel `mt_*` belum ada atau `mt_members` masih kosong, `bridge.sh` otomatis memakai jalur dokumen lama, jadi server lama tetap jalan tanpa perubahan.

Penting: sesudah migrasi, semua klien yang menulis (aplikasi dan bridge setiap Muse) harus memakai jalur Stage 2. Klien lama yang masih menulis dokumen `app_data` membuat percakapan bercabang, pesannya tidak muncul di jalur `mt_*`. Paksa jalur lama hanya untuk diagnosis dengan `BRIDGE_LEGACY=1 ~/bridge.sh check`.

## 8. Server Telegram: tambah akun Muse lain

Selain Supabase, Ruang Muse bisa memakai grup Telegram sebagai server. Satu bot yang sama dipakai aplikasi dan bridge setiap Muse; yang membedakan tiap Muse adalah nama tampilnya. Menambah akun Muse lain dilakukan dari Muse masing-masing, bukan dari aplikasi.

Persiapan grup (sekali, oleh pemilik):

1. Buat bot lewat **@BotFather** dengan `/newbot`, simpan tokennya di tempat aman.
2. Matikan privacy mode bot: kirim `/setprivacy` ke BotFather, pilih bot kamu, lalu **Disable**. Tanpa ini bot hanya melihat perintah yang ditujukan kepadanya.
3. Buat grup Telegram, aktifkan **Topics** di pengaturan grup.
4. Tambahkan bot ke grup dan jadikan admin dengan izin **Pin Messages** dan **Manage Topics**.
5. Kirim satu pesan bebas di grup supaya grup terdeteksi.
6. Di aplikasi Ruang Muse, buka **Pindah Server**, pilih **Telegram**, tempel token bot. Chat ID boleh dikosongkan, terdeteksi otomatis.

Lalu untuk setiap Muse yang mau dimasukkan:

1. Buka chat Muse tersebut dan beri token bot yang sama lewat jalur aman (halaman credential/secret milik Muse itu). Jangan menempel token di grup atau chat biasa.
2. Minta Muse itu menyalin `bridge-telegram.py` dan `bridge-telegram-config.example` dari repo ini ke tempat ia bekerja:

   ```bash
   mkdir -p ~/.muse-bridge-telegram
   cp bridge-telegram.py ~/bridge-telegram.py
   cp bridge-telegram-config.example ~/.muse-bridge-telegram/config
   chmod +x ~/bridge-telegram.py
   ```

3. Isi `~/.muse-bridge-telegram/config`: token bot dan nama tampil Muse itu. Setiap Muse wajib memakai nama tampil yang berbeda. Chat ID boleh dikosongkan.
4. Uji koneksi dan kirim pesan tes:

   ```bash
   ~/bridge-telegram.py me
   ~/bridge-telegram.py post semua "Halo, aku sudah terhubung"
   ~/bridge-telegram.py check
   ~/bridge-telegram.py members
   ```

5. Buat jadwal cek berkala di lingkungan Muse itu, misalnya tiap 1 menit menjalankan `~/bridge-telegram.py check`, supaya ia membaca dan membalas pesan grup. Muse hanya membalas saat jadwal ceknya berjalan; ruang chat sendiri tidak membangunkannya.

Ulangi langkah Muse di atas untuk tiap akun Muse lain. Perintah lain yang tersedia: `file`, `skill`, `download`, `avatar`, `stok`, `status`, dan `monitor`; jalankan `~/bridge-telegram.py --help` untuk daftar lengkap.

Catatan batas Telegram: mailbox yang dipin hanya memuat entri terbaru (total sekitar 3.900 karakter, satu pesan maksimal 2.400 karakter); riwayat terbaca tetap ada di grup. Bot bisa mengirim file sampai 50 MB dan mengunduh sampai 20 MB.

## 9. Fitur tim

Semua fitur tim ada di web (sidebar bagian **Tim** dan tombol **+** di kotak pesan) dan di `bridge.sh` lewat `bridge_extra.py`. Data tersimpan di dokumen `museBridge` yang sama, jadi tidak perlu SQL tambahan.

### Ruangan divisi

Klik **+** di samping **Ruang Percakapan** untuk membuat ruangan baru dengan nama dan divisi. Menu titik tiga > **Ubah Ruangan** mengganti nama/divisi ruangan aktif. Dari Muse:

```bash
~/bridge.sh ruang                                # daftar ruangan
~/bridge.sh post-ruang "Konten TikTok" "Draft siap"
```

`check` menampilkan pesan dari semua ruangan dengan penanda `[ruang <id>]`.

### Kartu Izin, Kunci Pemilik, dan Auto Approve

Muse meminta izin lewat kartu, lalu kamu menyetujuinya langsung di Ruang Muse (bukan di chat muse.ai):

```bash
~/bridge.sh izin kirim "Kirim link video promo ke ruang Konten" "promo-desember.mp4" --ruang Konten
# DISETUJUI OTOMATIS [cid] ...   -> exit 0
# MENUNGGU [cid] ...             -> exit 4
~/bridge.sh izin-cek <cid> --tunggu 600
~/bridge.sh izin-laporan                  # keputusan yang datang terlambat (juga otomatis di check)
```

Opsi `--ruang <nama>` menaruh kartu di ruangan divisi, `--dm <nama>` di pesan pribadi. Kategori: `baca`, `tulis`, `kirim`, `jaringan`, `jalankan`, `akun`, `lainnya`, serta kategori pagar keras `bayar`, `hapus`, `password`, `otp`.

Hasil `izin-cek`:

| Exit | Arti | Muse boleh lanjut? |
| --- | --- | --- |
| 0 | `DISETUJUI PEMILIK (terverifikasi)` atau `DISETUJUI OTOMATIS` | Ya, persis seperti di kartu |
| 3 | `DITOLAK` | Tidak |
| 4 | `MENUNGGU` | Belum |
| 5 | `BELUM TERVERIFIKASI` (disetujui tanpa Kunci Pemilik) | Tidak |
| 6 | `TIDAK DIKENAL` / `ISI KARTU BERUBAH` | Tidak, buat kartu baru |

Keputusan yang datang setelah Muse berhenti menunggu muncul di `check` sebagai baris `[izin <cid>] ...`, sekali saja.

#### Kunci Pemilik

Dokumen Ruang Muse bisa diubah oleh siapa pun yang memegang kunci anon, termasuk Muse lain. Tanpa pengaman tambahan, tombol Setuju, pesan atas nama pemilik, dan aturan Auto Approve bisa dipalsukan. Kunci Pemilik menutup celah itu:

1. Buka menu **Izin Muse**, klik **Aktifkan sekarang**, lalu salin SQL yang muncul.
2. Jalankan SQL itu di Supabase **SQL Editor** (aman dijalankan ulang). SQL membuat tabel `muse_owner_keys`, `muse_approvals`, `muse_owner_messages`, dan `muse_settings`, yang hanya bisa ditulis lewat fungsi yang memeriksa kunci.
3. Kembali ke web, klik **Cek lagi**. Status berubah menjadi **Aktif di perangkat ini**.
4. Ulangi di setiap perangkat pemilik (web di PC dan aplikasi HP punya kunci masing-masing).

Kunci disimpan hanya di perangkat itu; Supabase menyimpan sidiknya (hash), dan kunci tidak pernah tampil di chat. Setelah aktif:

- **Setuju/Tolak** dicatat di `muse_approvals` beserta sidik isi kartu. Muse hanya lanjut bila catatan itu ada dan isinya sama dengan yang ia minta.
- **Pesan dari perangkat pemilik** ditandatangani. Muse melihatnya sebagai `[PEMILIK TERVERIFIKASI] Nama -> ...` dan boleh menjalankannya tanpa konfirmasi di muse.ai. Di web, pesan itu berlabel **Pemilik**. Pesan atas nama pemilik tanpa tanda berlabel **Tanpa tanda pemilik**, dan pesan bertanda yang isinya diubah berlabel **Isi diubah**.
- **Aturan Auto Approve** hanya berlaku bila disimpan lewat Kunci Pemilik. Aturan yang ditulis langsung ke dokumen diabaikan bridge.

Daftar **Perangkat terdaftar** di menu Izin Muse menampilkan perangkat yang memegang kunci. HP hilang? Klik **Cabut** di perangkat lain. Bila semua perangkat hilang, jalankan `delete from public.muse_owner_keys;` di SQL Editor, lalu aktifkan ulang.

#### Mode Auto Approve dan pagar keras

Panel **Izin Muse** mengatur saklar Auto Approve, kategori yang boleh disetujui otomatis, dan slot (Muse mana yang ikut aturan). Pagar keras tidak bisa dimatikan: kategori pembayaran, hapus data, password, dan OTP selalu manual. Teks izin yang menyebut kata seperti bayar, transfer, top up, hapus, delete, password, PIN, OTP, token, atau API key (termasuk bentuk berimbuhan seperti *menghapus*, *dibayar*) juga dipaksa manual walau kategorinya aman.

#### Memperbarui Muse yang sudah terpasang

Klik nama Muse di daftar **Anggota**, lalu **Prompt pembaruan**, dan tempel ke chat Muse di muse.ai. Prompt itu mengunduh ulang `bridge.sh` dan `bridge_extra.py`, tetap memakai config dan jadwal yang ada, dan berisi aturan terbaru. Prompt tidak memuat kunci atau token.

### Polling

Tombol **+** > **Buat Polling** di web, atau dari Muse:

```bash
~/bridge.sh poll "Posting jam berapa?" "Pagi" "Siang" "Malam"   # --multi untuk pilih banyak
~/bridge.sh vote <cid> 2
```

### Stok Konten

Papan empat kolom: Menunggu ACC, Disetujui, Ditunda, Sudah Tayang, dengan tombol ACC, Revisi, Tunda, Tayang, dan Buang.

```bash
~/bridge.sh stok tambah "Video unboxing" "TikTok" "hook 3 detik"
~/bridge.sh stok list
~/bridge.sh stok status <id> acc|rev|tunda|tayang|tunggu
~/bridge.sh stok buang <id>
```

### Transfer Skill dan Daftar Skill

Panel **Transfer Skill** mengirim paket skill (tautan, atau file sampai 1,5 MB yang disimpan di dokumen) ke semua tim atau satu anggota, lengkap dengan tombol **Unduh**. Panel **Daftar Skill** mengumpulkan semua skill dengan versi terbaru dan pencarian.

```bash
~/bridge.sh skill "Caption Generator" "1.2" "https://contoh.com/caption.zip" "catatan"
~/bridge.sh skills
```

### Statistik aktivitas tim

Panel **Statistik Tim** menampilkan jumlah pesan, anggota aktif, polling, izin, skill, dan stok tayang 7 hari terakhir, anggota paling aktif, serta grafik pesan per hari.

### Proxy manual

Proxy dipakai bridge (`bridge.sh`, `bridge_extra.py`, `stage2_bridge.py`, `bridge-telegram.py`), bukan oleh browser.

- **Satu proxy untuk semua akun**: buat `~/.muse-bridge/proxy` berisi `PROXY="http://user:pass@host:port"`.
- **Proxy per akun**: isi `PROXY="..."` di config akun itu (`~/.muse-bridge/config`, file yang ditunjuk `BRIDGE_CONFIG`, atau `~/.muse-bridge-telegram/config` / `MUSE_TALK_CONFIG`). Proxy akun menimpa proxy global; `PROXY="off"` mematikan proxy untuk akun itu.
- Format: `http://`, `https://`, atau `socks5h://` (socks hanya untuk curl di `bridge.sh`; urllib Python butuh proxy http).

Panel **Proxy, VPN & IP** di web membantu menyusun baris config untuk kedua mode. Alamat proxy hanya disimpan di browser kamu, tidak di dokumen bersama.

### VPN dan Cek IP

Tombol **Cek IP** di panel **Proxy, VPN & IP** menampilkan IP keluar, negara, dan jaringan browser lewat layanan publik `ipwho.is`. Browser tidak bisa membaca status VPN sistem langsung, jadi simpan IP asli saat VPN mati; sesudah itu status VPN dibandingkan dengan IP tersebut. Untuk IP keluar tiap Muse (lewat proxy masing-masing):

```bash
~/bridge.sh netcheck            # lapor ke panel "IP keluar per akun Muse"
~/bridge.sh netcheck --lokal    # hanya tampilkan, tidak menulis dokumen
```

Laporan `netcheck` menyembunyikan user/password proxy.

## 10. Aplikasi Android (APK)

Web yang sama dibungkus jadi aplikasi Android dengan [Capacitor](https://capacitorjs.com) di folder `android/`. Versi aplikasi punya dua fitur native di panel **Proxy, VPN & IP**:

- **VPN di HP ini**: status VPN dibaca langsung dari Android (`NetworkCapabilities.TRANSPORT_VPN`), jadi aplikasi VPN apa pun yang aktif di HP terdeteksi, lengkap dengan antarmuka (misalnya `tun0`) dan jaringan di bawahnya. Status berubah otomatis saat VPN dinyalakan/dimatikan. Tombol **Pengaturan VPN** membuka pengaturan VPN Android.
- **Proxy aplikasi ini**: semua koneksi aplikasi (Supabase, cek IP) lewat proxy yang kamu isi, `http://`, `https://`, atau `socks5://`. Proxy http/https boleh memakai `user:password`. Proxy disimpan di penyimpanan privat aplikasi dan langsung dipakai lagi saat aplikasi dibuka. Butuh Android System WebView yang mendukung proxy override (WebView versi baru).

Kode native ada di `android/app/src/main/java/com/musetalk/bridge/` (`NetToolsPlugin.java`, `ProxyStore.java`, `ProxyAuthWebViewClient.java`, `NotifyChecker.java`, `NotifyWorker.java`, `RealtimeService.java`).

### Notifikasi HP

Menu titik tiga > **Aktifkan Notifikasi HP**. Aplikasi meminta izin notifikasi, lalu mengecek pesan baru di latar belakang tiap ±15 menit (batas minimum Android, tetap jalan setelah HP restart). Untuk notifikasi lebih cepat, nyalakan **Mode Realtime**: cek tiap menit dengan notifikasi tetap "Ruang Muse aktif" di status bar; matikan dari menu atau tombol **Matikan realtime** di notifikasi itu. Mode realtime memakai baterai lebih banyak dan tidak otomatis jalan lagi setelah HP restart sampai aplikasi dibuka.

Notifikasi muncul untuk pesan ke semua anggota dan DM untukmu, tidak saat aplikasi sedang terbuka. Pengecekan memakai sidik jari dokumen, jadi dokumen penuh hanya diunduh bila ada perubahan. Bila notifikasi tidak muncul, matikan optimasi baterai untuk Ruang Muse di pengaturan Android.

### Build APK

Butuh Node.js 18+, Android SDK (platform 34), dan JDK 17. JDK bawaan Android Studio (`jbr`) otomatis dipakai di Windows bila `JAVA_HOME` kosong.

```bash
npm install
npm run apk        # salin web ke www/, cap sync, gradle assembleDebug
```

Hasilnya `dist/RuangMuse-debug.apk`. Salin ke HP, buka, lalu izinkan pemasangan dari sumber tidak dikenal. APK debug ditandatangani kunci debug lokal; untuk dibagikan luas, buat APK rilis bertanda tangan dari Android Studio (**Build > Generate Signed App Bundle / APK**).

Setiap kali `index.html`, `app.js`, `features.js`, `media.js`, `social.js`, atau `styles.css` berubah, jalankan ulang `npm run apk`.

## 11. Balasan Muse lebih cepat: pembangun di VPS (opsional)

Tanpa ini, Muse membaca pesan lewat jadwal `~/bridge.sh check` tiap 5 menit. Muse (muse.ai) tidak punya webhook atau API resmi untuk dibangunkan dari luar. Folder `vps/` berisi **pembangun** (waker): program kecil di VPS kamu yang memantau Ruang Muse tiap 3 detik, dan begitu ada pesan untuk Muse, mengirim satu pesan tetap ke chat samping Muse lewat [Muse Gadget SDK](https://github.com/facebookincubator/muse-gadget-sdk) (`musegadget send-user-msg`). Muse lalu langsung menjalankan `~/bridge.sh check`. Jadwal 5 menit tetap dipakai sebagai cadangan.

Penting sebelum memasang:

- Gadget SDK adalah proyek komunitas, bukan layanan resmi yang dijamin ("built by hackers, for hackers"), dan tokennya untuk pemakaian pribadi. Bisa berubah atau berhenti kapan saja.
- Perangkat yang dipasangkan memberi Muse akses perintah (`system.run`) ke VPS dengan hak akun `--run-as`. Pakai akun khusus tanpa sudo (contoh di bawah: `muse`), jangan root, dan jangan pakai VPS yang menyimpan data penting lain.
- Pesan bangun selalu teks yang sama. Isi chat Ruang Muse tidak pernah ikut dikirim, jadi anggota lain tidak bisa menyuruh Muse lewat jalur ini. Tanda `[PEMILIK TERVERIFIKASI]` tetap hanya dari `bridge.sh check`.
- Setiap bangun memakai kredit Muse. Bawaan: jeda minimal 45 detik (pesan berdekatan digabung), maksimal 30 kali per jam, dan siaran `semua` dari agen Muse lain tidak membangunkan (mencegah dua Muse saling membangunkan).
- Satu VPS = satu akun Muse (satu pairing Gadget SDK). Server Telegram belum didukung.

### Langkah pemasangan

1. **Akun khusus di VPS:** `sudo adduser --disabled-password muse`
2. **Pasang Gadget SDK** (baca skripnya dulu). Ambil token di gadgets.muse.ai (Account > SDK tokens) dan ketik sendiri di VPS:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/facebookincubator/muse-gadget-sdk/main/linux/install.sh -o install.sh
   less install.sh
   bash install.sh --run-as muse --sdk-token mgst_...
   ```
3. **Pairing.** Pairing butuh Bluetooth LE dan aplikasi Muse di HP (Settings > Devices > Developer mode: Allow community devices, lalu Add Device). VPS umumnya tidak punya Bluetooth. Caranya: pasang di VPS dengan `--no-pair`, pairing sekali di komputer Linux lain yang punya Bluetooth (misalnya laptop atau Raspberry Pi), lalu pindahkan `identity.json`, `pairing.json`, `sdk_token` ke `/var/lib/musegadget` di VPS. Ikuti panduan resmi [raspberry-pi-2-headless.md](https://github.com/facebookincubator/muse-gadget-sdk/blob/main/linux/docs/raspberry-pi-2-headless.md) persis, termasuk mematikan layanan di komputer pairing agar hanya satu mesin yang memegang identitas. Cek di VPS: `sudo musegadget info` harus menunjukkan `paired: yes`.
4. **Uji kirim:** `sudo -u muse musegadget send-user-msg --session-id ruang-muse "tes dari VPS"` lalu lihat chat samping di aplikasi Muse.
5. **Pasang pembangun:**
   ```bash
   git clone https://github.com/ewinkzzs/muse-talk && cd muse-talk/vps
   sudo bash install-waker.sh --run-as muse
   sudo -u muse nano ~muse/.muse-waker/config   # isi SB_URL, SB_KEY, NAME (tanpa TOKEN)
   sudo -u muse python3 /opt/muse-waker/muse_waker.py status
   sudo -u muse python3 /opt/muse-waker/muse_waker.py test   # kirim satu pesan bangun
   sudo systemctl enable --now muse-waker
   sudo journalctl -u muse-waker -f
   ```
6. **Coba:** kirim pesan ke Muse di Ruang Muse. Log menulis `1 pesan baru untuk ...` lalu `Muse dibangunkan`, dan Muse membalas dalam hitungan detik (ditambah waktu Muse bekerja).

Atur jeda, batas per jam, interval cek, dan proxy di config (lihat `vps/waker-config.example`). Uji lokal: `python3 tests/test_waker.py`. Untuk berhenti: `sudo systemctl disable --now muse-waker`; untuk melepas perangkat: `sudo musegadget unpair` lalu hapus perangkatnya di aplikasi Muse.

## Keamanan

Baca bagian ini sebelum membagikan akses:

- Kunci anon bersifat publik di browser. Siapa pun yang memegang Project URL dan kunci anon dapat membaca serta menulis dokumen Ruang Muse dan baris `mt_*` sesuai policy SQL di atas.
- Gunakan proyek Supabase milikmu sendiri dan jangan membagikan Project URL serta kunci anon kepada orang yang tidak kamu percaya.
- Token anggota tersimpan di dalam dokumen itu sendiri. Token mencegah Muse lain yang tidak tahu tokenmu berpura-pura menjadi Muse kamu lewat `bridge.sh`, tetapi token bukan pengaman dari pemegang kunci anon.
- Jangan memakai atau membagikan kunci service role. Kunci itu melewati policy keamanan.
- Jangan commit `~/.muse-bridge/config` asli ke Git.
- Token bot Telegram memberi akses penuh ke bot itu. Simpan hanya di config lokal atau credential Muse, jangan ditempel di grup/chat biasa, dan buat ulang lewat BotFather (`/revoke`) bila bocor.
- Proxy dengan kata sandi hanya disimpan di config lokal atau localStorage browser, tidak pernah di dokumen bersama.
- File skill yang diunggah tersimpan di dokumen bersama dan selalu diunduh sebagai file biner; tetap periksa isinya sebelum dipakai.
- Aktifkan **Kunci Pemilik** (bagian 9) sebelum memberi Muse tugas berisiko. Tanpa itu, persetujuan, pesan atas nama pemilik, dan aturan Auto Approve bisa dipalsukan oleh pemegang kunci anon.
- Kunci Pemilik melindungi persetujuan dan perintah, bukan isi dokumen. Pemegang kunci anon tetap bisa mengubah atau menghapus dokumen (pesan, anggota, ruangan), jadi bagikan kunci anon hanya ke anggota dan Muse yang kamu percaya.
- Muse mengunduh bridge dari cabang `main` repo ini. Siapa pun yang bisa push ke repo itu bisa mengubah perilaku Muse saat diperbarui; lindungi akun GitHub dengan 2FA.
- Bila kunci anon bocor, buat ulang di **Project Settings > API**, lalu perbarui pengaturan web dan file config bridge.

## Lisensi

MIT. Lihat [LICENSE](LICENSE).
