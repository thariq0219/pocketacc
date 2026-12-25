-- Tenancy and identity: profiles, businesses, branches, roles, permissions, members,
-- invitations, devices. Design: docs/DATABASE_SCHEMA.md §2

-- ---------------------------------------------------------------------------
-- profiles: 1:1 with auth.users. No credentials are stored here.
-- ---------------------------------------------------------------------------
create table public.profiles (
  id                 uuid primary key references auth.users (id) on delete cascade,
  full_name          text not null default '' check (length(full_name) <= 120),
  mobile             text check (mobile is null or app.is_valid_mobile(mobile)),
  preferred_language text not null default 'en' check (preferred_language in ('en', 'ar')),
  is_platform_admin  boolean not null default false,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create trigger profiles_touch before update on public.profiles
  for each row execute function app.touch_updated_at();

-- Create a profile for every new auth user. Bad metadata never blocks sign-up.
create function app.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_meta   jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_mobile text  := v_meta ->> 'mobile';
  v_lang   text  := v_meta ->> 'preferred_language';
begin
  insert into public.profiles (id, full_name, mobile, preferred_language)
  values (
    new.id,
    left(coalesce(v_meta ->> 'full_name', ''), 120),
    case when app.is_valid_mobile(v_mobile) then v_mobile end,
    case when v_lang in ('en', 'ar') then v_lang else 'en' end
  )
  on conflict (id) do nothing;
  return new;
end
$$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function app.handle_new_user();

-- ---------------------------------------------------------------------------
-- businesses (tenants)
-- ---------------------------------------------------------------------------
create table public.businesses (
  id                  uuid primary key default gen_random_uuid(),
  name_en             text not null check (length(btrim(name_en)) between 2 and 120),
  name_ar             text check (name_ar is null or length(name_ar) <= 120),
  legal_name          text check (legal_name is null or length(legal_name) <= 200),
  cr_number           text check (cr_number is null or cr_number ~ '^[0-9A-Za-z-]{3,20}$'),
  vat_registered      boolean not null default false,
  vat_number          text check (vat_number is null or vat_number ~ '^[0-9A-Za-z]{5,20}$'),
  business_type       text not null check (business_type in
                        ('retail', 'electronics', 'mobile', 'supermarket', 'grocery',
                         'spare_parts', 'wholesale', 'distributor', 'other')),
  owner_name          text not null check (length(btrim(owner_name)) between 2 and 120),
  mobile              text not null check (app.is_valid_mobile(mobile)),
  email               text not null check (app.is_valid_email(email)),
  address             jsonb not null default '{}'::jsonb check (jsonb_typeof(address) = 'object'),
  country_code        char(2) not null default 'OM' check (country_code ~ '^[A-Z]{2}$'),
  timezone            text not null default 'Asia/Muscat',
  currency            char(3) not null default 'OMR' check (currency ~ '^[A-Z]{3}$'),
  currency_decimals   smallint not null default 3 check (currency_decimals between 0 and 3),
  status              public.business_status not null default 'pending_approval',
  status_reason       text,
  registration_source text not null check (registration_source in ('self', 'admin')),
  settings            jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  created_at          timestamptz not null default now(),
  created_by          uuid references auth.users (id),
  updated_at          timestamptz not null default now(),
  constraint vat_number_when_registered check (not vat_registered or vat_number is not null)
);

-- Duplicate-registration protection (rejected registrations do not block a retry)
create unique index businesses_cr_unique  on public.businesses (country_code, upper(cr_number))
  where cr_number is not null and status <> 'rejected';
create unique index businesses_vat_unique on public.businesses (country_code, upper(vat_number))
  where vat_number is not null and status <> 'rejected';
create unique index businesses_name_mobile_unique on public.businesses (lower(btrim(name_en)), mobile)
  where status <> 'rejected';
create index businesses_status_idx on public.businesses (status);
create index businesses_created_by_idx on public.businesses (created_by);

create trigger businesses_touch before update on public.businesses
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- branches
-- ---------------------------------------------------------------------------
create table public.branches (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id),
  code        text not null check (code ~ '^[A-Z0-9]{1,6}$'),
  name_en     text not null check (length(btrim(name_en)) between 1 and 120),
  name_ar     text check (name_ar is null or length(name_ar) <= 120),
  address     jsonb not null default '{}'::jsonb check (jsonb_typeof(address) = 'object'),
  phone       text check (phone is null or app.is_valid_mobile(phone)),
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (business_id, code),
  unique (business_id, id)          -- target for tenant-safe composite FKs
);

create trigger branches_touch before update on public.branches
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- permissions / roles / role_permissions
-- ---------------------------------------------------------------------------
create table public.permissions (
  code        text primary key check (code ~ '^[a-z_]+\.[a-z_]+$'),
  category    text not null,
  description text not null
);

create table public.roles (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid references public.businesses (id),   -- null = system role
  code        text not null check (code ~ '^[a-z_]{2,30}$'),
  name_en     text not null,
  name_ar     text not null,
  is_system   boolean not null default false,
  created_at  timestamptz not null default now(),
  constraint roles_system_has_no_business check (is_system = (business_id is null)),
  unique nulls not distinct (business_id, code)
);

create table public.role_permissions (
  role_id         uuid not null references public.roles (id) on delete cascade,
  permission_code text not null references public.permissions (code),
  primary key (role_id, permission_code)
);

-- ---------------------------------------------------------------------------
-- business_members
-- ---------------------------------------------------------------------------
create table public.business_members (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id),
  user_id     uuid not null references public.profiles (id),
  role_id     uuid not null references public.roles (id),
  branch_ids  uuid[],                  -- null = all branches
  status      public.member_status not null default 'active',
  invited_by  uuid references auth.users (id),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (business_id, user_id)
);

create index business_members_user_idx on public.business_members (user_id, status);
create index business_members_business_idx on public.business_members (business_id, status);

create trigger business_members_touch before update on public.business_members
  for each row execute function app.touch_updated_at();

-- A member's role must be a system role or a role of the same business.
create function app.check_member_role()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.roles r
    where r.id = new.role_id and (r.business_id is null or r.business_id = new.business_id)
  ) then
    perform app.raise_app_error('role_not_in_business', 'Role does not belong to this business');
  end if;
  return new;
end
$$;

create trigger business_members_role_check before insert or update of role_id, business_id
  on public.business_members for each row execute function app.check_member_role();

-- ---------------------------------------------------------------------------
-- invitations (token stored hashed)
-- ---------------------------------------------------------------------------
create table public.invitations (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id),
  email       text not null check (app.is_valid_email(email)),
  role_id     uuid not null references public.roles (id),
  branch_ids  uuid[],
  token_hash  text not null unique,
  expires_at  timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references auth.users (id),
  revoked_at  timestamptz,
  created_by  uuid not null references auth.users (id),
  created_at  timestamptz not null default now()
);

create index invitations_business_idx on public.invitations (business_id);

-- ---------------------------------------------------------------------------
-- device_registrations (used from Phase 5; created now so the model is complete)
-- ---------------------------------------------------------------------------
create table public.device_registrations (
  id                uuid primary key default gen_random_uuid(),
  business_id       uuid not null references public.businesses (id),
  branch_id         uuid not null,
  device_code       text not null check (device_code ~ '^D[0-9]{2,4}$'),
  label             text not null check (length(label) between 1 and 60),
  public_key        text,
  registered_by     uuid not null references auth.users (id),
  status            public.device_status not null default 'active',
  offline_max_hours int not null default 72 check (offline_max_hours between 1 and 168),
  last_seen_at      timestamptz,
  revoked_at        timestamptz,
  revoked_by        uuid references auth.users (id),
  created_at        timestamptz not null default now(),
  unique (business_id, device_code),
  foreign key (business_id, branch_id) references public.branches (business_id, id)
);
