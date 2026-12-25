-- Authorization helpers, Row Level Security policies and table grants.
-- Design: docs/SECURITY.md §2–§5. RULE: never disable RLS to fix a bug.
--
-- The helpers are SECURITY DEFINER so policies on business_members can call them
-- without recursive RLS evaluation. Each one filters by auth.uid() itself.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create function app.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select p.is_platform_admin from public.profiles p where p.id = auth.uid()), false)
$$;

-- Active member of a business that is not rejected (pending/suspended businesses stay readable).
create function app.is_member(p_business uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.business_members m
    join public.businesses b on b.id = m.business_id
    where m.business_id = p_business
      and m.user_id = auth.uid()
      and m.status = 'active'
      and b.status <> 'rejected'
  )
$$;

create function app.has_permission(p_business uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.business_members m
    join public.businesses b on b.id = m.business_id
    join public.role_permissions rp on rp.role_id = m.role_id
    where m.business_id = p_business
      and m.user_id = auth.uid()
      and m.status = 'active'
      and b.status <> 'rejected'
      and rp.permission_code = p_permission
  )
$$;

create function app.can_access_branch(p_business uuid, p_branch uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.business_members m
    where m.business_id = p_business
      and m.user_id = auth.uid()
      and m.status = 'active'
      and (m.branch_ids is null or p_branch = any (m.branch_ids))
  )
$$;

-- Subscription entitlement: may this business write data right now? (server-side enforcement)
create function app.business_can_write(p_business uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.businesses b
    join public.subscriptions s on s.business_id = b.id and s.is_current
    where b.id = p_business
      and b.status in ('trial', 'active')
      and s.status in ('trial', 'active', 'expiring')
      and now() <= s.ends_at + make_interval(days => s.grace_days)
  )
$$;

-- 'full' | 'read_only' | 'none' for the current user.
create function app.business_access(p_business uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when not app.is_member(p_business) then 'none'
    when app.business_can_write(p_business) then 'full'
    else 'read_only'
  end
$$;

-- Permission + entitlement in one call, used by write policies.
create function app.can_write(p_business uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select app.has_permission(p_business, p_permission) and app.business_can_write(p_business)
$$;

create function app.shares_business(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.business_members mine
    join public.business_members theirs on theirs.business_id = mine.business_id
    where mine.user_id = auth.uid() and mine.status = 'active' and theirs.user_id = p_user
  )
$$;

grant execute on function
  app.is_platform_admin(), app.is_member(uuid), app.has_permission(uuid, text),
  app.can_access_branch(uuid, uuid), app.business_can_write(uuid), app.business_access(uuid),
  app.can_write(uuid, text), app.shares_business(uuid)
to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Enable RLS on every table. (Not FORCE: the API roles never own tables, and the
-- SECURITY DEFINER functions run as the owner and do their own checks.)
-- ---------------------------------------------------------------------------
do $$
declare
  t record;
begin
  for t in
    select schemaname, tablename from pg_tables where schemaname in ('public', 'audit')
  loop
    execute format('alter table %I.%I enable row level security', t.schemaname, t.tablename);
  end loop;
end
$$;

-- Used by CHECK constraints evaluated with the caller's privileges.
grant execute on function app.number_template_error(text, text, text) to authenticated, service_role;

-- Clean slate: no table privileges for API roles until granted below.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all tables in schema audit from anon, authenticated;

-- ---------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------
grant select on public.profiles to authenticated;
grant update (full_name, mobile, preferred_language) on public.profiles to authenticated;

create policy profiles_select on public.profiles for select to authenticated
  using (id = (select auth.uid()) or app.shares_business(id) or (select app.is_platform_admin()));
create policy profiles_update_own on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- businesses: insert/status only via RPC; owners edit profile fields
-- ---------------------------------------------------------------------------
grant select on public.businesses to authenticated;
grant update (name_en, name_ar, legal_name, cr_number, vat_registered, vat_number, business_type,
              owner_name, mobile, email, address, timezone)
  on public.businesses to authenticated;

create policy businesses_select on public.businesses for select to authenticated
  using (app.is_member(id) or (select app.is_platform_admin()));
create policy businesses_update on public.businesses for update to authenticated
  using (app.has_permission(id, 'business.settings'))
  with check (app.can_write(id, 'business.settings'));

-- ---------------------------------------------------------------------------
-- branches
-- ---------------------------------------------------------------------------
grant select on public.branches to authenticated;
grant insert (business_id, code, name_en, name_ar, address, phone, is_active) on public.branches to authenticated;
grant update (name_en, name_ar, address, phone, is_active) on public.branches to authenticated;

create policy branches_select on public.branches for select to authenticated
  using (app.is_member(business_id) or (select app.is_platform_admin()));
create policy branches_insert on public.branches for insert to authenticated
  with check (app.can_write(business_id, 'branch.manage'));
create policy branches_update on public.branches for update to authenticated
  using (app.has_permission(business_id, 'branch.manage'))
  with check (app.can_write(business_id, 'branch.manage'));

-- Branch limit from the current subscription (server-side).
create function app.enforce_branch_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max int;
begin
  -- BEFORE triggers run before RLS WITH CHECK. For non-members, return early so RLS rejects
  -- the row without revealing anything about another tenant's subscription.
  if auth.uid() is not null and not app.is_member(new.business_id) then
    return new;
  end if;
  select s.max_branches into v_max
  from public.subscriptions s where s.business_id = new.business_id and s.is_current;
  if v_max is not null and
     (select count(*) from public.branches b where b.business_id = new.business_id and b.is_active) >= v_max then
    perform app.raise_app_error('branch_limit_reached', 'Subscription branch limit reached');
  end if;
  return new;
end
$$;

create trigger branches_limit before insert on public.branches
  for each row execute function app.enforce_branch_limit();

-- ---------------------------------------------------------------------------
-- permissions / roles / role_permissions (read-only for clients)
-- ---------------------------------------------------------------------------
grant select on public.permissions, public.roles, public.role_permissions to authenticated;

create policy permissions_select on public.permissions for select to authenticated using (true);
create policy roles_select on public.roles for select to authenticated
  using (business_id is null or app.is_member(business_id));
create policy role_permissions_select on public.role_permissions for select to authenticated
  using (exists (select 1 from public.roles r
                 where r.id = role_id and (r.business_id is null or app.is_member(r.business_id))));

-- ---------------------------------------------------------------------------
-- business_members / invitations / devices: read via RLS, write via RPC only
-- ---------------------------------------------------------------------------
grant select on public.business_members, public.invitations, public.device_registrations to authenticated;

create policy business_members_select on public.business_members for select to authenticated
  using (user_id = (select auth.uid()) or app.is_member(business_id) or (select app.is_platform_admin()));
create policy invitations_select on public.invitations for select to authenticated
  using (app.has_permission(business_id, 'user.manage'));
create policy device_registrations_select on public.device_registrations for select to authenticated
  using (app.is_member(business_id));

-- ---------------------------------------------------------------------------
-- Tax and numbering configuration
-- ---------------------------------------------------------------------------
grant select on public.platform_countries to authenticated;
create policy platform_countries_select on public.platform_countries for select to authenticated using (true);

grant select on public.platform_tax_defaults to authenticated;
create policy platform_tax_defaults_select on public.platform_tax_defaults for select to authenticated using (true);

grant select on public.tax_configurations to authenticated;
grant insert (business_id, code, kind, name_en, name_ar, rate, is_default, effective_from, effective_to)
  on public.tax_configurations to authenticated;
grant update (name_en, name_ar, rate, kind, is_default, effective_to) on public.tax_configurations to authenticated;

create policy tax_configurations_select on public.tax_configurations for select to authenticated
  using (app.is_member(business_id));
create policy tax_configurations_insert on public.tax_configurations for insert to authenticated
  with check (app.can_write(business_id, 'settings.tax'));
create policy tax_configurations_update on public.tax_configurations for update to authenticated
  using (app.has_permission(business_id, 'settings.tax'))
  with check (app.can_write(business_id, 'settings.tax'));

grant select on public.numbering_settings to authenticated;
grant update (template, scope, reset, start_value, block_size, use_blocks) on public.numbering_settings to authenticated;

create policy numbering_settings_select on public.numbering_settings for select to authenticated
  using (app.is_member(business_id));
create policy numbering_settings_update on public.numbering_settings for update to authenticated
  using (app.has_permission(business_id, 'settings.numbering'))
  with check (app.can_write(business_id, 'settings.numbering'));

grant select on public.document_sequences to authenticated;
create policy document_sequences_select on public.document_sequences for select to authenticated
  using (app.is_member(business_id));

-- ---------------------------------------------------------------------------
-- Subscriptions (read for members; writes only through admin RPCs)
-- ---------------------------------------------------------------------------
grant select on public.subscription_plans, public.subscriptions, public.subscription_events to authenticated;

create policy subscription_plans_select on public.subscription_plans for select to authenticated
  using (is_active or (select app.is_platform_admin()));
create policy subscriptions_select on public.subscriptions for select to authenticated
  using (app.is_member(business_id) or (select app.is_platform_admin()));
create policy subscription_events_select on public.subscription_events for select to authenticated
  using (app.has_permission(business_id, 'business.settings') or (select app.is_platform_admin()));

-- ---------------------------------------------------------------------------
-- platform_settings: admins only. audit_logs: no direct client access (RPC in later phase).
-- ---------------------------------------------------------------------------
grant select on public.platform_settings to authenticated;
create policy platform_settings_select on public.platform_settings for select to authenticated
  using ((select app.is_platform_admin()));
