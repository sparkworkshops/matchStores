-- Everything the stores save, one row per record. bucket + key are the names described at the top of
-- netlify/functions/api.mts (bucket "orders-<store id>", key "o/<order id>").
create table if not exists public.store_data (
  bucket     text collate "C" not null,
  key        text collate "C" not null,
  data       jsonb not null,
  -- changes on every write, so two writers can't silently overwrite each other
  etag       uuid not null default gen_random_uuid(),
  -- set only on rows copied from Netlify Blobs and not changed by the app since (see netlify/functions/move.mts)
  blob_etag  text,
  updated_at timestamptz not null default now(),
  primary key (bucket, key)
);

-- Only the site's own server (the secret key) may touch this table. It holds customers' names and phones
-- and the owners' password hashes, so the public keys get nothing at all.
alter table public.store_data enable row level security;
revoke all on public.store_data from anon, authenticated;
grant select, insert, update, delete on public.store_data to service_role;

-- Photos. The bucket is private: the site serves them itself at /img/<key>.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('images', 'images', false, 3000000, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;
