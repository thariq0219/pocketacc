-- PocketAcc foundation: schemas, types, privilege lockdown, generic helpers.
-- Design: docs/DATABASE_SCHEMA.md §1, docs/SECURITY.md §2

-- ---------------------------------------------------------------------------
-- Schemas
-- ---------------------------------------------------------------------------
create schema if not exists app;    -- internal helper functions (not exposed by the API)
create schema if not exists audit;  -- audit trail (not exposed by the API)

revoke all on schema app from public;
grant usage on schema app to authenticated, service_role;
revoke all on schema audit from public;
grant usage on schema audit to service_role;

-- ---------------------------------------------------------------------------
-- Privilege lockdown: nothing is reachable unless a later migration grants it.
-- Supabase grants anon/authenticated broad default privileges on public; we revoke them.
-- ---------------------------------------------------------------------------
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges in schema app revoke execute on functions from public;

-- ---------------------------------------------------------------------------
-- Enum types (stable sets only; configurable sets live in lookup tables)
-- ---------------------------------------------------------------------------
create type public.business_status as enum ('pending_approval', 'trial', 'active', 'rejected', 'suspended');
create type public.member_status as enum ('invited', 'active', 'suspended');
create type public.subscription_status as enum ('trial', 'active', 'expiring', 'expired', 'suspended');
create type public.device_status as enum ('active', 'revoked');

-- ---------------------------------------------------------------------------
-- Generic helpers
-- ---------------------------------------------------------------------------

-- The only Supabase-specific identity call. Swap this one function when self-hosting.
create function app.current_user_id()
returns uuid
language sql
stable
set search_path = ''
as $$
  select auth.uid()
$$;

create function app.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

-- Raised for business-rule violations; the client maps the message key to EN/AR text.
-- SQLSTATE P0001 with message 'app_error:<key>' and detail = human-readable English.
create function app.raise_app_error(p_key text, p_detail text default null)
returns void
language plpgsql
set search_path = ''
as $$
begin
  raise exception using errcode = 'P0001', message = 'app_error:' || p_key, detail = coalesce(p_detail, p_key);
end
$$;

-- E.164 mobile check (e.g. +96891234567)
create function app.is_valid_mobile(p text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p ~ '^\+[1-9][0-9]{6,14}$'
$$;

create function app.is_valid_email(p text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(p) <= 254
$$;

grant execute on function app.current_user_id() to authenticated, service_role;
grant execute on function app.is_valid_mobile(text) to authenticated, service_role;
grant execute on function app.is_valid_email(text) to authenticated, service_role;
