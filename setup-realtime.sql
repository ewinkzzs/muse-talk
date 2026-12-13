-- Ruang Muse: notifikasi realtime (opsional).
-- Jalankan sekali di Supabase SQL Editor sesudah setup.sql.
--
-- Aplikasi tidak berlangganan ke app_data langsung, karena setiap
-- perubahan akan mengirim seluruh dokumen ke semua klien (boros kuota).
-- Trigger di bawah hanya menaikkan angka kecil di tabel muse_ping;
-- klien yang berlangganan muse_ping lalu memuat ulang lewat sidik jari
-- seperti biasa. Polling tetap berjalan sebagai cadangan.

create table if not exists public.muse_ping (
  key text primary key,
  seq bigint not null default 0,
  changed_at timestamptz not null default now()
);

alter table public.muse_ping enable row level security;
revoke all on public.muse_ping from public, anon, authenticated;
grant select on public.muse_ping to anon, authenticated;

drop policy if exists "muse_ping read" on public.muse_ping;
create policy "muse_ping read"
  on public.muse_ping
  for select
  to anon, authenticated
  using (true);

-- Hanya trigger (security definer) yang menulis muse_ping.
create or replace function public.muse_ping_touch()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.muse_ping (key, seq, changed_at)
  values (tg_argv[0], 1, now())
  on conflict (key) do update
    set seq = public.muse_ping.seq + 1, changed_at = now();
  return null;
end;
$$;

revoke all on function public.muse_ping_touch() from public;

drop trigger if exists muse_ping_app_data on public.app_data;
create trigger muse_ping_app_data
  after insert or update on public.app_data
  for each row
  when (new.key = 'museBridge')
  execute function public.muse_ping_touch('museBridge');

-- Mode hemat (Stage 2): pesan baru di mt_messages juga memicu ping.
do $$
begin
  if to_regclass('public.mt_messages') is not null then
    execute 'drop trigger if exists muse_ping_mt_messages on public.mt_messages';
    execute 'create trigger muse_ping_mt_messages
      after insert or update on public.mt_messages
      for each statement
      execute function public.muse_ping_touch(''mt'')';
  end if;
end;
$$;

-- Daftarkan muse_ping ke publikasi Realtime Supabase.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'muse_ping'
  ) then
    execute 'alter publication supabase_realtime add table public.muse_ping';
  end if;
end;
$$;
