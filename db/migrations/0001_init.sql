-- Pre-ship match check: schema v1.
-- Every scan, reading and verdict is kept, never overwritten, so a dispute can
-- replay exactly what was seen. Rules that must hold are enforced here, not
-- only in application code.

create type user_role    as enum ('seller', 'intake', 'admin');
create type order_status as enum ('draft', 'checked', 'sealed', 'shipped', 'received', 'passed', 'failed');
create type scan_stage   as enum ('pre_ship', 'intake');
create type scan_status  as enum ('uploading', 'processing', 'done', 'failed');
create type image_role   as enum ('front', 'back', 'label');
create type verdict_kind as enum ('match', 'mismatch', 'review');

create table catalog_items (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  metal        text,
  year         int  not null check (year between 1700 and 2100),
  mint_mark    text not null default '',          -- '' means no mint mark
  denomination text not null,                     -- canonical, e.g. '$1', '$50'
  variety      text
);

create table users (
  id    uuid primary key default gen_random_uuid(),
  email text not null unique,
  role  user_role not null
);

create table sell_orders (
  id               uuid primary key default gen_random_uuid(),
  seller_id        uuid not null references users(id),
  catalog_item_id  uuid not null references catalog_items(id),
  expected_grader  text not null check (expected_grader in ('PCGS', 'NGC')),
  expected_grade   text not null check (expected_grade ~ '^(MS|PF|AU|XF) [0-9]{2}$'),
  expected_cert    text not null check (expected_cert ~ '^[0-9]{6,10}$'),
  price_cents      int  not null check (price_cents >= 0),
  status           order_status not null default 'draft',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index sell_orders_seller_status on sell_orders (seller_id, status);

create table scans (
  id          uuid primary key default gen_random_uuid(),
  order_id    uuid not null references sell_orders(id),
  stage       scan_stage not null,
  captured_by uuid not null references users(id),
  status      scan_status not null default 'uploading',
  created_at  timestamptz not null default now()
);
create index scans_order_stage on scans (order_id, stage);

create table scan_images (
  id            uuid primary key default gen_random_uuid(),
  scan_id       uuid not null references scans(id),
  role          image_role not null,
  storage_key   text not null,
  sha256        text not null check (sha256 ~ '^[0-9a-f]{64}$'),   -- computed server-side after upload
  width         int,
  height        int,
  quality_score numeric(4, 3),
  unique (scan_id, role)
);

create table extractions (
  id               uuid primary key default gen_random_uuid(),
  scan_id          uuid not null references scans(id),
  model            text not null,
  model_version    text not null,
  fields           jsonb not null,
  field_confidence jsonb not null,
  raw_ocr          text,
  latency_ms       int
);

create table match_results (
  id            uuid primary key default gen_random_uuid(),
  scan_id       uuid not null references scans(id),
  verdict       verdict_kind not null,
  field_results jsonb not null,
  rule_version  int not null
);
create index match_results_verdict on match_results (verdict);

-- A packet row exists only once sealed, so one unique index means an order can never
-- have two sealed packets, even under concurrent seal attempts.
create table evidence_packets (
  id              uuid primary key default gen_random_uuid(),
  order_id        uuid not null references sell_orders(id),
  scan_id         uuid not null references scans(id),
  manifest        jsonb not null,
  manifest_sha256 text not null check (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  qr_token        text not null unique,           -- random, not derived from the order id
  sealed_at       timestamptz not null default now()
);
create unique index evidence_packets_one_per_order on evidence_packets (order_id);

create table audit_events (
  id        bigserial primary key,
  actor_id  uuid references users(id),
  action    text not null,
  entity    text not null,
  entity_id uuid,
  data      jsonb not null default '{}'::jsonb,
  at        timestamptz not null default now()
);

-- ---------------------------------------------------------------- append-only tables
create function forbid_mutation() returns trigger language plpgsql as $$
begin
  raise exception '% on % is not allowed: table is append-only', tg_op, tg_table_name
    using errcode = 'restrict_violation';
end $$;

create trigger audit_events_append_only     before update or delete on audit_events     for each row execute function forbid_mutation();
create trigger extractions_append_only      before update or delete on extractions      for each row execute function forbid_mutation();
create trigger match_results_append_only    before update or delete on match_results    for each row execute function forbid_mutation();
create trigger scan_images_append_only      before update or delete on scan_images      for each row execute function forbid_mutation();
create trigger evidence_packets_append_only before update or delete on evidence_packets for each row execute function forbid_mutation();

-- ---------------------------------------------------------------- order status moves only forward
create function enforce_order_transition() returns trigger language plpgsql as $$
begin
  if new.status is not distinct from old.status then
    return new;
  end if;
  if not (
       (old.status = 'draft'    and new.status = 'checked')
    or (old.status = 'checked'  and new.status = 'sealed')
    or (old.status = 'sealed'   and new.status = 'shipped')
    or (old.status = 'shipped'  and new.status = 'received')
    or (old.status = 'received' and new.status in ('passed', 'failed'))
  ) then
    raise exception 'illegal order status transition % -> %', old.status, new.status
      using errcode = 'check_violation';
  end if;
  new.updated_at := now();
  return new;
end $$;

create trigger sell_orders_status_forward before update of status on sell_orders
  for each row execute function enforce_order_transition();

-- ---------------------------------------------------------------- row-level security (worked example)
-- The app connects as preship_app and sets app.user_id / app.role per transaction.
-- Superusers and table owners bypass RLS, so the app must never connect as one.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'preship_app') then
    create role preship_app nologin;
  end if;
end $$;
grant usage on schema public to preship_app;
grant select, insert, update on all tables in schema public to preship_app;
revoke update, delete on audit_events, extractions, match_results, scan_images, evidence_packets from preship_app;
grant usage, select on all sequences in schema public to preship_app;

alter table sell_orders enable row level security;
alter table sell_orders force row level security;

create policy sell_orders_owner on sell_orders
  using (
    seller_id = nullif(current_setting('app.user_id', true), '')::uuid
    or current_setting('app.role', true) in ('intake', 'admin')
  )
  with check (
    seller_id = nullif(current_setting('app.user_id', true), '')::uuid
    or current_setting('app.role', true) in ('intake', 'admin')
  );

-- ---------------------------------------------------------------- job queue (claimed with SKIP LOCKED)
create type job_status as enum ('queued', 'running', 'done', 'failed');
create table jobs (
  id           bigserial primary key,
  kind         text not null,
  payload      jsonb not null,
  status       job_status not null default 'queued',
  attempts     int not null default 0,
  max_attempts int not null default 3,
  run_after    timestamptz not null default now(),
  locked_at    timestamptz,
  last_error   text,
  created_at   timestamptz not null default now()
);
create index jobs_claim on jobs (run_after) where status = 'queued';
