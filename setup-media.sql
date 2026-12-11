-- Muse Talk Bridge: penyimpanan foto profil dan media chat.
-- Jalankan sekali di Supabase SQL Editor (aman dijalankan ulang).
--
-- File disimpan di bucket Storage privat "muse-media", bukan di dokumen
-- museBridge, supaya dokumen tetap kecil dan hemat egress. Dokumen hanya
-- menyimpan path file. Pemegang kunci anon/publishable bisa membaca dan
-- mengunggah file baru; tidak bisa menimpa atau menghapus file.

insert into storage.buckets (id, name, public, file_size_limit)
values ('muse-media', 'muse-media', false, 20971520)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit;

drop policy if exists "muse-media anon read" on storage.objects;
drop policy if exists "muse-media anon upload" on storage.objects;

create policy "muse-media anon read"
  on storage.objects
  for select
  to anon
  using (bucket_id = 'muse-media');

create policy "muse-media anon upload"
  on storage.objects
  for insert
  to anon
  with check (
    bucket_id = 'muse-media'
    and (storage.foldername(name))[1] in ('chat', 'avatar')
  );
