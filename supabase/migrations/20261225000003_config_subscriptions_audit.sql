-- Platform settings, tax configuration, document numbering, subscriptions, audit.
-- Design: docs/DATABASE_SCHEMA.md §3, §8, §9 · docs/TAX_INVOICING.md §2, §4

-- ---------------------------------------------------------------------------
-- platform_settings (Super Admin only)
-- ---------------------------------------------------------------------------
create table public.platform_settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id)
);

-- ---------------------------------------------------------------------------
-- Countries the platform can onboard (currency/timezone come from here, not code)
-- ---------------------------------------------------------------------------
create table public.platform_countries (
  country_code      char(2) primary key check (country_code ~ '^[A-Z]{2}$'),
  name_en           text not null,
  name_ar           text not null,
  currency          char(3) not null check (currency ~ '^[A-Z]{3}$'),
  currency_decimals smallint not null check (currency_decimals between 0 and 3),
  timezone          text not null,
  is_enabled        boolean not null default false
);

-- ---------------------------------------------------------------------------
-- Tax: platform defaults per country, copied into each business at creation
-- ---------------------------------------------------------------------------
create table public.platform_tax_defaults (
  country_code   char(2) not null,
  code           text not null check (code ~ '^[A-Z_]{2,10}$'),
  kind           text not null check (kind in ('standard', 'zero_rated', 'exempt', 'out_of_scope')),
  name_en        text not null,
  name_ar        text not null,
  rate           numeric(6,3) not null check (rate between 0 and 100),
  is_default     boolean not null default false,
  effective_from date not null,
  primary key (country_code, code, effective_from),
  constraint rate_matches_kind check (kind = 'standard' or rate = 0)
);

create table public.tax_configurations (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null references public.businesses (id),
  code           text not null check (code ~ '^[A-Z_]{2,10}$'),
  kind           text not null check (kind in ('standard', 'zero_rated', 'exempt', 'out_of_scope')),
  name_en        text not null,
  name_ar        text not null,
  rate           numeric(6,3) not null check (rate between 0 and 100),
  is_default     boolean not null default false,
  effective_from date not null,
  effective_to   date,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (business_id, code, effective_from),
  constraint rate_matches_kind check (kind = 'standard' or rate = 0),
  constraint effective_range check (effective_to is null or effective_to > effective_from)
);

create index tax_configurations_business_idx on public.tax_configurations (business_id, code);

create trigger tax_configurations_touch before update on public.tax_configurations
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Document numbering (configurable per business). Rules: docs/TAX_INVOICING.md §4.1
-- Mirrored in apps/web/src/domain/numbering.ts. Keep both in sync.
-- ---------------------------------------------------------------------------
create function app.number_template_error(p_template text, p_scope text, p_reset text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_rest text;
begin
  if p_template is null or length(p_template) = 0 or length(p_template) > 30 then
    return 'template_length';
  end if;
  if (select count(*) from regexp_matches(p_template, '\{SEQ(:[1-9]|:10)?\}', 'g')) <> 1 then
    return 'template_needs_one_seq';
  end if;
  v_rest := regexp_replace(p_template, '\{(SEQ(:[1-9]|:10)?|YYYY|YY|MM|BRANCH|DEVICE)\}', '', 'g');
  if v_rest !~ '^[A-Za-z0-9/_.#-]*$' then
    return 'template_invalid_chars';
  end if;
  if p_reset in ('yearly', 'monthly') and p_template !~ '\{(YYYY|YY)\}' then
    return 'template_needs_year';
  end if;
  if p_reset = 'monthly' and p_template !~ '\{MM\}' then
    return 'template_needs_month';
  end if;
  if p_scope = 'branch' and p_template !~ '\{BRANCH\}' then
    return 'template_needs_branch';
  end if;
  return null;
end
$$;

create table public.numbering_settings (
  business_id uuid not null references public.businesses (id),
  doc_type    text not null check (doc_type in
                ('invoice', 'credit_note', 'proforma', 'purchase', 'purchase_order', 'transfer', 'adjustment')),
  template    text not null,
  scope       text not null default 'business' check (scope in ('business', 'branch')),
  reset       text not null default 'yearly' check (reset in ('never', 'yearly', 'monthly')),
  start_value bigint not null default 1 check (start_value >= 1),
  block_size  int not null default 200 check (block_size between 10 and 5000),
  use_blocks  boolean not null default true,
  updated_at  timestamptz not null default now(),
  primary key (business_id, doc_type),
  constraint template_valid check (app.number_template_error(template, scope, reset) is null)
);

create trigger numbering_settings_touch before update on public.numbering_settings
  for each row execute function app.touch_updated_at();

create table public.document_sequences (
  business_id uuid not null references public.businesses (id),
  doc_type    text not null,
  scope_key   text not null,    -- branch id or '*'
  period      text not null,    -- '2026', '2026-12' or '*'
  next_value  bigint not null check (next_value >= 1),
  primary key (business_id, doc_type, scope_key, period)
);

-- ---------------------------------------------------------------------------
-- Subscriptions (manual, per-business pricing; nothing hardcoded)
-- ---------------------------------------------------------------------------
create table public.subscription_plans (
  id                    uuid primary key default gen_random_uuid(),
  code                  text not null unique check (code ~ '^[a-z0-9_]{2,30}$'),
  name                  text not null,
  default_price         numeric(14,3) not null default 0 check (default_price >= 0),
  currency              char(3) not null default 'OMR',
  default_duration_days int not null check (default_duration_days > 0),
  max_users             int not null check (max_users > 0),
  max_branches          int not null check (max_branches > 0),
  max_devices           int not null check (max_devices > 0),
  features              jsonb not null default '{}'::jsonb,
  is_active             boolean not null default true,
  created_at            timestamptz not null default now()
);

create table public.subscriptions (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references public.businesses (id),
  plan_id      uuid references public.subscription_plans (id),
  status       public.subscription_status not null,
  price        numeric(14,3) not null default 0 check (price >= 0),
  currency     char(3) not null default 'OMR',
  starts_at    timestamptz not null,
  ends_at      timestamptz not null,
  grace_days   int not null default 7 check (grace_days between 0 and 90),
  max_users    int not null check (max_users > 0),
  max_branches int not null check (max_branches > 0),
  max_devices  int not null check (max_devices > 0),
  features     jsonb not null default '{}'::jsonb,
  notes        text,
  is_current   boolean not null default true,
  created_by   uuid references auth.users (id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint subscription_period check (ends_at > starts_at)
);

create unique index subscriptions_one_current on public.subscriptions (business_id) where is_current;
create index subscriptions_ends_idx on public.subscriptions (ends_at) where is_current;

create trigger subscriptions_touch before update on public.subscriptions
  for each row execute function app.touch_updated_at();

create table public.subscription_events (
  id                uuid primary key default gen_random_uuid(),
  subscription_id   uuid not null references public.subscriptions (id),
  business_id       uuid not null references public.businesses (id),
  event             text not null check (event in
                      ('created', 'activated', 'renewed', 'extended', 'suspended', 'reactivated', 'expired', 'price_changed')),
  old_ends_at       timestamptz,
  new_ends_at       timestamptz,
  amount            numeric(14,3),
  payment_reference text,
  actor_id          uuid references auth.users (id),
  notes             text,
  at                timestamptz not null default now()
);

create index subscription_events_business_idx on public.subscription_events (business_id, at desc);

-- ---------------------------------------------------------------------------
-- Audit trail (insert-only)
-- ---------------------------------------------------------------------------
create table audit.audit_logs (
  id          bigint generated always as identity primary key,
  business_id uuid,
  actor_id    uuid,
  action      text not null,
  entity      text not null,
  entity_id   text,
  data        jsonb not null default '{}'::jsonb,
  at          timestamptz not null default now()
);

create index audit_logs_business_idx on audit.audit_logs (business_id, at desc);

create function app.block_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform app.raise_app_error('immutable_record', tg_table_schema || '.' || tg_table_name || ' is append-only');
  return null;
end
$$;

create trigger audit_logs_immutable before update or delete on audit.audit_logs
  for each row execute function app.block_mutation();
create trigger subscription_events_immutable before update or delete on public.subscription_events
  for each row execute function app.block_mutation();

create function app.audit(p_business uuid, p_action text, p_entity text, p_entity_id text, p_data jsonb default '{}'::jsonb)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into audit.audit_logs (business_id, actor_id, action, entity, entity_id, data)
  values (p_business, auth.uid(), p_action, p_entity, p_entity_id, coalesce(p_data, '{}'::jsonb));
$$;
