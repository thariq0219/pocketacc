-- RPC functions: registration, memberships, invitations, roles, admin status changes.
-- Design: docs/AUTH_AUTHZ.md §2–§4, docs/SECURITY.md §3
--
-- Every function is SECURITY DEFINER with an empty search_path, derives the caller from
-- auth.uid(), and checks membership/permission/entitlement itself. Clients never supply
-- trusted tenant context.

-- ---------------------------------------------------------------------------
-- Internal: defaults for a new business
-- ---------------------------------------------------------------------------
create function app.seed_business_defaults(p_business uuid, p_country char(2))
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.tax_configurations (business_id, code, kind, name_en, name_ar, rate, is_default, effective_from)
  select p_business, d.code, d.kind, d.name_en, d.name_ar, d.rate, d.is_default, d.effective_from
  from public.platform_tax_defaults d
  where d.country_code = p_country;

  insert into public.numbering_settings (business_id, doc_type, template, scope, reset)
  values
    (p_business, 'invoice',        'INV-{YYYY}-{SEQ:6}', 'business', 'yearly'),
    (p_business, 'credit_note',    'CN-{YYYY}-{SEQ:5}',  'business', 'yearly'),
    (p_business, 'proforma',       'PF-{YYYY}-{SEQ:5}',  'business', 'yearly'),
    (p_business, 'purchase',       'PUR-{YYYY}-{SEQ:5}', 'business', 'yearly'),
    (p_business, 'purchase_order', 'PO-{YYYY}-{SEQ:5}',  'business', 'yearly'),
    (p_business, 'transfer',       'TR-{YYYY}-{SEQ:5}',  'business', 'yearly'),
    (p_business, 'adjustment',     'ADJ-{YYYY}-{SEQ:5}', 'business', 'yearly');
end
$$;

create function app.start_trial(p_business uuid, p_days int)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan public.subscription_plans%rowtype;
  v_sub  uuid;
begin
  select * into v_plan from public.subscription_plans where code = 'trial';
  if not found then
    perform app.raise_app_error('trial_plan_missing', 'subscription_plans row "trial" is missing');
  end if;

  update public.subscriptions set is_current = false where business_id = p_business and is_current;

  insert into public.subscriptions
    (business_id, plan_id, status, price, currency, starts_at, ends_at, grace_days,
     max_users, max_branches, max_devices, features, created_by)
  values
    (p_business, v_plan.id, 'trial', 0, v_plan.currency, now(), now() + make_interval(days => p_days), 0,
     v_plan.max_users, v_plan.max_branches, v_plan.max_devices, v_plan.features, auth.uid())
  returning id into v_sub;

  insert into public.subscription_events (subscription_id, business_id, event, new_ends_at, actor_id)
  values (v_sub, p_business, 'created', now() + make_interval(days => p_days), auth.uid());

  return v_sub;
end
$$;

-- ---------------------------------------------------------------------------
-- register_business: self-registration by a signed-in, email-confirmed user
-- ---------------------------------------------------------------------------
create function public.register_business(p_business jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid        uuid := auth.uid();
  v_country    public.platform_countries%rowtype;
  v_cr         text := nullif(btrim(p_business ->> 'cr_number'), '');
  v_vat        text := nullif(btrim(p_business ->> 'vat_number'), '');
  v_name       text := btrim(coalesce(p_business ->> 'name_en', ''));
  v_mobile     text := btrim(coalesce(p_business ->> 'mobile', ''));
  v_mode       text;
  v_trial_days int;
  v_status     public.business_status;
  v_id         uuid;
  v_owner_role uuid;
begin
  if v_uid is null then
    perform app.raise_app_error('not_authenticated');
  end if;
  if (select u.email_confirmed_at from auth.users u where u.id = v_uid) is null then
    perform app.raise_app_error('email_not_confirmed', 'Confirm your email before registering a business');
  end if;
  if (select count(*) from public.businesses b
      where b.created_by = v_uid and b.registration_source = 'self' and b.status <> 'rejected') >= 3 then
    perform app.raise_app_error('registration_limit', 'Self-registration is limited to 3 businesses per user');
  end if;

  select * into v_country from public.platform_countries
  where country_code = upper(coalesce(nullif(btrim(p_business ->> 'country_code'), ''), 'OM')) and is_enabled;
  if not found then
    perform app.raise_app_error('unsupported_country');
  end if;

  -- Friendly duplicate checks (the unique indexes are the real guarantee)
  if v_cr is not null and exists (select 1 from public.businesses b
      where b.country_code = v_country.country_code and upper(b.cr_number) = upper(v_cr) and b.status <> 'rejected') then
    perform app.raise_app_error('duplicate_cr', 'A business with this CR number is already registered');
  end if;
  if v_vat is not null and exists (select 1 from public.businesses b
      where b.country_code = v_country.country_code and upper(b.vat_number) = upper(v_vat) and b.status <> 'rejected') then
    perform app.raise_app_error('duplicate_vat', 'A business with this VAT number is already registered');
  end if;
  if exists (select 1 from public.businesses b
      where lower(btrim(b.name_en)) = lower(v_name) and b.mobile = v_mobile and b.status <> 'rejected') then
    perform app.raise_app_error('duplicate_business', 'A business with this name and mobile is already registered');
  end if;

  v_mode := coalesce((select s.value #>> '{}' from public.platform_settings s where s.key = 'registration_mode'),
                     'require_approval');
  v_trial_days := coalesce((select (s.value #>> '{}')::int from public.platform_settings s where s.key = 'trial_days'), 14);
  v_status := (case when v_mode = 'auto_trial' then 'trial' else 'pending_approval' end)::public.business_status;

  begin
    insert into public.businesses
      (name_en, name_ar, legal_name, cr_number, vat_registered, vat_number, business_type,
       owner_name, mobile, email, address, country_code, timezone, currency, currency_decimals,
       status, registration_source, settings, created_by)
    values
      (v_name,
       nullif(btrim(p_business ->> 'name_ar'), ''),
       nullif(btrim(p_business ->> 'legal_name'), ''),
       v_cr,
       coalesce((p_business ->> 'vat_registered')::boolean, v_vat is not null),
       v_vat,
       coalesce(p_business ->> 'business_type', 'retail'),
       btrim(coalesce(p_business ->> 'owner_name', '')),
       v_mobile,
       lower(btrim(coalesce(p_business ->> 'email', ''))),
       coalesce(p_business -> 'address', '{}'::jsonb),
       v_country.country_code, v_country.timezone, v_country.currency, v_country.currency_decimals,
       v_status, 'self',
       jsonb_build_object(
         'negative_stock', 'allow',
         'offline_max_hours', 72,
         'price_includes_vat', true,
         'vat_rounding', 'line',
         'cash_rounding_baisa', 0,
         'print_arabic_digits', false),
       v_uid)
    returning id into v_id;
  exception
    when unique_violation then
      perform app.raise_app_error('duplicate_business', 'This business is already registered');
    when check_violation then
      perform app.raise_app_error('invalid_business_data', sqlerrm);
  end;

  insert into public.branches (business_id, code, name_en, name_ar)
  values (v_id, 'B01', 'Main Branch', 'الفرع الرئيسي');

  select r.id into v_owner_role from public.roles r where r.business_id is null and r.code = 'owner';
  insert into public.business_members (business_id, user_id, role_id, status)
  values (v_id, v_uid, v_owner_role, 'active');

  perform app.seed_business_defaults(v_id, v_country.country_code);

  if v_status = 'trial' then
    perform app.start_trial(v_id, v_trial_days);
  end if;

  perform app.audit(v_id, 'business.registered', 'business', v_id::text,
                    jsonb_build_object('status', v_status, 'source', 'self'));
  return v_id;
end
$$;

-- ---------------------------------------------------------------------------
-- Read helpers for the client (portable alternative to embedded PostgREST selects)
-- ---------------------------------------------------------------------------
create function public.my_memberships()
returns table (
  business_id uuid, name_en text, name_ar text, business_status public.business_status,
  role_code text, branch_ids uuid[], access text
)
language sql
stable
security definer
set search_path = ''
as $$
  select b.id, b.name_en, b.name_ar, b.status, r.code, m.branch_ids, app.business_access(b.id)
  from public.business_members m
  join public.businesses b on b.id = m.business_id
  join public.roles r on r.id = m.role_id
  where m.user_id = auth.uid() and m.status = 'active' and b.status <> 'rejected'
  order by b.name_en
$$;

create function public.my_permissions(p_business uuid)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(rp.permission_code order by rp.permission_code), '{}')
  from public.business_members m
  join public.businesses b on b.id = m.business_id
  join public.role_permissions rp on rp.role_id = m.role_id
  where m.business_id = p_business and m.user_id = auth.uid() and m.status = 'active' and b.status <> 'rejected'
$$;

-- ---------------------------------------------------------------------------
-- Role escalation guard: may the caller grant this role?
-- ---------------------------------------------------------------------------
create function app.can_grant_role(p_business uuid, p_role uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (
    select rp.permission_code from public.role_permissions rp where rp.role_id = p_role
    except
    select rp2.permission_code
    from public.business_members m
    join public.role_permissions rp2 on rp2.role_id = m.role_id
    where m.business_id = p_business and m.user_id = auth.uid() and m.status = 'active'
  )
$$;

create function app.resolve_role(p_business uuid, p_role_code text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select r.id from public.roles r
  where r.code = p_role_code and (r.business_id is null or r.business_id = p_business)
  order by r.business_id nulls last
  limit 1
$$;

create function app.active_owner_count(p_business uuid)
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::int
  from public.business_members m join public.roles r on r.id = m.role_id
  where m.business_id = p_business and m.status = 'active' and r.business_id is null and r.code = 'owner'
$$;

-- ---------------------------------------------------------------------------
-- Invitations
-- ---------------------------------------------------------------------------
create function public.create_invitation(p_business uuid, p_email text, p_role_code text, p_branch_ids uuid[] default null)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role   uuid;
  v_token  text;
  v_max    int;
  v_email  text := lower(btrim(coalesce(p_email, '')));
begin
  if not app.can_write(p_business, 'user.manage') then
    perform app.raise_app_error('forbidden');
  end if;
  if not app.is_valid_email(v_email) then
    perform app.raise_app_error('invalid_email');
  end if;
  v_role := app.resolve_role(p_business, p_role_code);
  if v_role is null then
    perform app.raise_app_error('unknown_role');
  end if;
  if not app.can_grant_role(p_business, v_role) then
    perform app.raise_app_error('role_escalation', 'You cannot grant a role with more permissions than your own');
  end if;
  if p_branch_ids is not null and exists (
      select 1 from unnest(p_branch_ids) bid
      where not exists (select 1 from public.branches b where b.id = bid and b.business_id = p_business)) then
    perform app.raise_app_error('branch_not_in_business');
  end if;

  select s.max_users into v_max from public.subscriptions s where s.business_id = p_business and s.is_current;
  if v_max is not null and (
      (select count(*) from public.business_members m where m.business_id = p_business and m.status = 'active') +
      (select count(*) from public.invitations i where i.business_id = p_business
         and i.accepted_at is null and i.revoked_at is null and i.expires_at > now())) >= v_max then
    perform app.raise_app_error('user_limit_reached', 'Subscription user limit reached');
  end if;

  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');

  insert into public.invitations (business_id, email, role_id, branch_ids, token_hash, expires_at, created_by)
  values (p_business, v_email, v_role, p_branch_ids,
          encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), now() + interval '7 days', auth.uid());

  perform app.audit(p_business, 'invitation.created', 'invitation', v_email,
                    jsonb_build_object('role', p_role_code));
  return v_token;   -- shown once; only the hash is stored
end
$$;

create function public.accept_invitation(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv   public.invitations%rowtype;
  v_email text;
begin
  if auth.uid() is null then
    perform app.raise_app_error('not_authenticated');
  end if;

  select * into v_inv from public.invitations i
  where i.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
  for update;

  if not found or v_inv.accepted_at is not null or v_inv.revoked_at is not null or v_inv.expires_at <= now() then
    perform app.raise_app_error('invitation_invalid', 'Invitation is invalid or expired');
  end if;

  select lower(u.email) into v_email from auth.users u where u.id = auth.uid();
  if v_email is distinct from v_inv.email then
    perform app.raise_app_error('invitation_email_mismatch', 'Sign in with the invited email address');
  end if;

  if exists (select 1 from public.business_members m where m.business_id = v_inv.business_id and m.user_id = auth.uid()) then
    perform app.raise_app_error('already_member');
  end if;

  insert into public.business_members (business_id, user_id, role_id, branch_ids, status, invited_by)
  values (v_inv.business_id, auth.uid(), v_inv.role_id, v_inv.branch_ids, 'active', v_inv.created_by);

  update public.invitations set accepted_at = now(), accepted_by = auth.uid() where id = v_inv.id;

  perform app.audit(v_inv.business_id, 'invitation.accepted', 'invitation', v_inv.id::text);
  return v_inv.business_id;
end
$$;

-- ---------------------------------------------------------------------------
-- Member role / status changes (escalation and last-owner protection)
-- ---------------------------------------------------------------------------
create function public.set_member_role(p_member uuid, p_role_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_m        public.business_members%rowtype;
  v_role     uuid;
  v_is_owner boolean;
begin
  select * into v_m from public.business_members where id = p_member for update;
  if not found or not app.can_write(v_m.business_id, 'user.manage') then
    perform app.raise_app_error('forbidden');
  end if;
  if v_m.user_id = auth.uid() then
    perform app.raise_app_error('cannot_change_own_role');
  end if;
  v_role := app.resolve_role(v_m.business_id, p_role_code);
  if v_role is null then
    perform app.raise_app_error('unknown_role');
  end if;
  if not app.can_grant_role(v_m.business_id, v_role) or not app.can_grant_role(v_m.business_id, v_m.role_id) then
    perform app.raise_app_error('role_escalation', 'You cannot manage a role with more permissions than your own');
  end if;

  select r.business_id is null and r.code = 'owner' into v_is_owner from public.roles r where r.id = v_m.role_id;
  if v_is_owner and v_m.status = 'active' and p_role_code <> 'owner' and app.active_owner_count(v_m.business_id) <= 1 then
    perform app.raise_app_error('last_owner');
  end if;

  update public.business_members set role_id = v_role where id = p_member;
  perform app.audit(v_m.business_id, 'member.role_changed', 'business_member', p_member::text,
                    jsonb_build_object('role', p_role_code));
end
$$;

create function public.set_member_status(p_member uuid, p_status public.member_status)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_m        public.business_members%rowtype;
  v_is_owner boolean;
begin
  if p_status not in ('active', 'suspended') then
    perform app.raise_app_error('invalid_status');
  end if;
  select * into v_m from public.business_members where id = p_member for update;
  if not found or not app.can_write(v_m.business_id, 'user.manage') then
    perform app.raise_app_error('forbidden');
  end if;
  if v_m.user_id = auth.uid() then
    perform app.raise_app_error('cannot_change_own_status');
  end if;
  if not app.can_grant_role(v_m.business_id, v_m.role_id) then
    perform app.raise_app_error('role_escalation');
  end if;
  select r.business_id is null and r.code = 'owner' into v_is_owner from public.roles r where r.id = v_m.role_id;
  if v_is_owner and p_status = 'suspended' and app.active_owner_count(v_m.business_id) <= 1 then
    perform app.raise_app_error('last_owner');
  end if;

  update public.business_members set status = p_status where id = p_member;
  perform app.audit(v_m.business_id, 'member.status_changed', 'business_member', p_member::text,
                    jsonb_build_object('status', p_status));
end
$$;

-- ---------------------------------------------------------------------------
-- Super Admin: business status (approve / reject / suspend / reactivate)
-- ---------------------------------------------------------------------------
create function public.admin_set_business_status(p_business uuid, p_status public.business_status, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old        public.business_status;
  v_trial_days int;
begin
  if not app.is_platform_admin() then
    perform app.raise_app_error('forbidden');
  end if;
  select status into v_old from public.businesses where id = p_business for update;
  if not found then
    perform app.raise_app_error('not_found');
  end if;
  if p_status = 'pending_approval' then
    perform app.raise_app_error('invalid_status');
  end if;
  if p_status = 'active' and not exists (
      select 1 from public.subscriptions s where s.business_id = p_business and s.is_current and s.status <> 'trial') then
    perform app.raise_app_error('needs_subscription', 'Assign a paid subscription before activating');
  end if;

  if p_status = 'trial' and not exists (select 1 from public.subscriptions s where s.business_id = p_business and s.is_current) then
    v_trial_days := coalesce((select (s.value #>> '{}')::int from public.platform_settings s where s.key = 'trial_days'), 14);
    perform app.start_trial(p_business, v_trial_days);
  end if;

  update public.businesses set status = p_status, status_reason = p_reason where id = p_business;
  perform app.audit(p_business, 'business.status_changed', 'business', p_business::text,
                    jsonb_build_object('from', v_old, 'to', p_status, 'reason', p_reason));
end
$$;

-- ---------------------------------------------------------------------------
-- Grants: internal app.* helpers used inside RPCs are not callable by clients
-- unless already granted in 000004. Public RPCs are callable by signed-in users only.
-- ---------------------------------------------------------------------------
revoke execute on function
  public.register_business(jsonb), public.my_memberships(), public.my_permissions(uuid),
  public.create_invitation(uuid, text, text, uuid[]), public.accept_invitation(text),
  public.set_member_role(uuid, text), public.set_member_status(uuid, public.member_status),
  public.admin_set_business_status(uuid, public.business_status, text)
from public, anon;

grant execute on function
  public.register_business(jsonb), public.my_memberships(), public.my_permissions(uuid),
  public.create_invitation(uuid, text, text, uuid[]), public.accept_invitation(text),
  public.set_member_role(uuid, text), public.set_member_status(uuid, public.member_status),
  public.admin_set_business_status(uuid, public.business_status, text)
to authenticated;
