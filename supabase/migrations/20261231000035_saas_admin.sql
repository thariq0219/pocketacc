-- Phase 7: SaaS administration.
--  * admin_business_overview(): every business with its subscription, limits, usage and last
--    activity, for the platform admin console.
--  * admin_set_limits(business, users, branches, devices): raise or lower what a business may use.
--  * admin_extend_trial(business, days): more trial days for a pilot.
--  * admin_create_business(p): the platform admin registers a business for a customer and gets an
--    owner invitation link to send them (the owner signs up with that email and joins).
--  * my_subscription(business): plan, end date and state for the business's own members, so the
--    app can warn before access becomes read-only.
-- Entitlement itself is unchanged: app.business_can_write already turns a business read-only when
-- its current subscription is past its end date plus grace days (tested in saas-admin.test.ts).

-- 'active' | 'trial' | 'grace' (past the end, within grace days) | 'expired' | 'none'
create function app.subscription_state(p_status public.subscription_status, p_ends timestamptz, p_grace int)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when p_status is null then 'none'
    when p_status in ('expired', 'suspended') then 'expired'
    when now() <= p_ends then case when p_status = 'trial' then 'trial' else 'active' end
    when now() <= p_ends + make_interval(days => p_grace) then 'grace'
    else 'expired'
  end
$$;
revoke all on function app.subscription_state(public.subscription_status, timestamptz, int) from public, anon;
grant execute on function app.subscription_state(public.subscription_status, timestamptz, int) to authenticated;

create function public.admin_business_overview()
returns table (
  business_id uuid, plan_code text, plan_name text, subscription_status text, state text, price text,
  starts_at timestamptz, ends_at timestamptz, grace_days int,
  max_users int, max_branches int, max_devices int,
  users_used int, branches_used int, devices_used int, last_activity timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select b.id, p.code, p.name, s.status::text, app.subscription_state(s.status, s.ends_at, s.grace_days),
         app.money_text(s.price), s.starts_at, s.ends_at, s.grace_days,
         s.max_users, s.max_branches, s.max_devices,
         app.user_slots_used(b.id),
         (select count(*)::int from public.branches br where br.business_id = b.id and br.is_active),
         (select count(*)::int from public.device_registrations d where d.business_id = b.id and d.status = 'active'),
         greatest((select max(x.created_at) from public.sales x where x.business_id = b.id),
                  (select max(x.updated_at) from public.daily_sales x where x.business_id = b.id),
                  (select max(x.created_at) from public.purchases x where x.business_id = b.id))
    from public.businesses b
    left join public.subscriptions s on s.business_id = b.id and s.is_current
    left join public.subscription_plans p on p.id = s.plan_id
   where app.is_platform_admin()
$$;
revoke all on function public.admin_business_overview() from public, anon;
grant execute on function public.admin_business_overview() to authenticated;

create function public.admin_set_limits(p_business uuid, p_max_users int, p_max_branches int, p_max_devices int)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.subscriptions%rowtype;
begin
  if not app.is_platform_admin() then
    perform app.raise_app_error('forbidden');
  end if;
  if p_max_users is null or p_max_users not between 1 and 500
     or p_max_branches is null or p_max_branches not between 1 and 100
     or p_max_devices is null or p_max_devices not between 1 and 500 then
    perform app.raise_app_error('invalid_limits');
  end if;
  select * into v_old from public.subscriptions where business_id = p_business and is_current for update;
  if not found then
    perform app.raise_app_error('needs_subscription');
  end if;
  update public.subscriptions
     set max_users = p_max_users, max_branches = p_max_branches, max_devices = p_max_devices
   where id = v_old.id;
  perform app.audit(p_business, 'subscription.limits_changed', 'subscription', v_old.id::text,
                    jsonb_build_object('from', jsonb_build_object('users', v_old.max_users, 'branches', v_old.max_branches,
                                                                 'devices', v_old.max_devices),
                                       'to', jsonb_build_object('users', p_max_users, 'branches', p_max_branches,
                                                               'devices', p_max_devices)));
end
$$;
revoke all on function public.admin_set_limits(uuid, int, int, int) from public, anon;
grant execute on function public.admin_set_limits(uuid, int, int, int) to authenticated;

-- Adds days to the current trial (from today when it already ended). Returns the new end.
create function public.admin_extend_trial(p_business uuid, p_days int)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub  public.subscriptions%rowtype;
  v_ends timestamptz;
begin
  if not app.is_platform_admin() then
    perform app.raise_app_error('forbidden');
  end if;
  if p_days is null or p_days < 1 or p_days > 365 then
    perform app.raise_app_error('invalid_days');
  end if;
  select * into v_sub from public.subscriptions where business_id = p_business and is_current for update;
  if not found or v_sub.status <> 'trial' then
    perform app.raise_app_error('not_on_trial');
  end if;
  v_ends := greatest(v_sub.ends_at, now()) + make_interval(days => p_days);
  update public.subscriptions set ends_at = v_ends where id = v_sub.id;
  insert into public.subscription_events (subscription_id, business_id, event, old_ends_at, new_ends_at, actor_id)
  values (v_sub.id, p_business, 'extended', v_sub.ends_at, v_ends, auth.uid());
  -- A trial that had ended (business suspended for it) is not reopened here; Reactivate does that.
  perform app.audit(p_business, 'subscription.trial_extended', 'subscription', v_sub.id::text,
                    jsonb_build_object('days', p_days, 'ends_at', v_ends));
  return v_ends;
end
$$;
revoke all on function public.admin_extend_trial(uuid, int) from public, anon;
grant execute on function public.admin_extend_trial(uuid, int) to authenticated;

-- admin_create_business(p) → {id, token}. p: {name_en, business_type?, owner_name, mobile, email,
-- cr_number?, vat_registered?, vat_number?, subdomain?, edition?}. The business starts on a trial
-- with no members; the owner invitation (role owner, 30 days) is shown once.
create function public.admin_create_business(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_country    public.platform_countries%rowtype;
  v_name       text := btrim(coalesce(p ->> 'name_en', ''));
  v_owner      text := btrim(coalesce(p ->> 'owner_name', ''));
  v_mobile     text := btrim(coalesce(p ->> 'mobile', ''));
  v_email      text := lower(btrim(coalesce(p ->> 'email', '')));
  v_cr         text := nullif(btrim(p ->> 'cr_number'), '');
  v_vat        text := nullif(btrim(p ->> 'vat_number'), '');
  v_sub        text := nullif(lower(btrim(coalesce(p ->> 'subdomain', ''))), '');
  v_edition    text := coalesce(nullif(p ->> 'edition', ''), 'full');
  v_check      text;
  v_trial_days int;
  v_id         uuid;
  v_token      text;
begin
  if not app.is_platform_admin() then
    perform app.raise_app_error('forbidden');
  end if;
  if length(v_name) < 2 or length(v_owner) < 2 or length(v_mobile) < 8 then
    perform app.raise_app_error('invalid_business_data');
  end if;
  if not app.is_valid_email(v_email) then
    perform app.raise_app_error('invalid_email');
  end if;
  if v_edition not in ('full', 'simple') then
    perform app.raise_app_error('invalid_edition');
  end if;
  select * into v_country from public.platform_countries where country_code = 'OM' and is_enabled;
  if not found then
    perform app.raise_app_error('unsupported_country');
  end if;
  if v_sub is not null then
    v_check := app.subdomain_check(v_sub, null);
    if v_check = 'invalid' then
      perform app.raise_app_error('invalid_subdomain');
    elsif v_check = 'reserved' then
      perform app.raise_app_error('subdomain_reserved');
    elsif v_check = 'taken' then
      perform app.raise_app_error('subdomain_taken');
    end if;
  end if;
  if v_cr is not null and exists (select 1 from public.businesses b
      where b.country_code = v_country.country_code and upper(b.cr_number) = upper(v_cr) and b.status <> 'rejected') then
    perform app.raise_app_error('duplicate_cr');
  end if;

  begin
    insert into public.businesses
      (name_en, cr_number, vat_registered, vat_number, business_type, owner_name, mobile, email, address,
       country_code, timezone, currency, currency_decimals, status, registration_source, settings, created_by,
       subdomain, edition)
    values
      (v_name, v_cr, coalesce((p ->> 'vat_registered')::boolean, v_vat is not null), v_vat,
       coalesce(nullif(p ->> 'business_type', ''), 'retail'), v_owner, v_mobile, v_email, '{}'::jsonb,
       v_country.country_code, v_country.timezone, v_country.currency, v_country.currency_decimals,
       'trial', 'admin',
       jsonb_build_object('negative_stock', 'allow', 'offline_max_hours', 72, 'price_includes_vat', true,
                          'vat_rounding', 'line', 'cash_rounding_baisa', 0, 'print_arabic_digits', false),
       auth.uid(), v_sub, v_edition)
    returning id into v_id;
  exception
    when unique_violation then
      if v_sub is not null and exists (select 1 from public.businesses b where b.subdomain = v_sub) then
        perform app.raise_app_error('subdomain_taken');
      end if;
      perform app.raise_app_error('duplicate_business');
    when check_violation then
      perform app.raise_app_error('invalid_business_data', sqlerrm);
  end;

  insert into public.branches (business_id, code, name_en, name_ar)
  values (v_id, 'B01', 'Main Branch', 'الفرع الرئيسي');
  perform app.seed_business_defaults(v_id, v_country.country_code);
  v_trial_days := coalesce((select (s.value #>> '{}')::int from public.platform_settings s where s.key = 'trial_days'), 14);
  perform app.start_trial(v_id, v_trial_days);

  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.invitations (business_id, email, role_id, token_hash, expires_at, created_by)
  values (v_id, v_email, (select r.id from public.roles r where r.business_id is null and r.code = 'owner'),
          encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), now() + interval '30 days', auth.uid());

  perform app.audit(v_id, 'business.registered', 'business', v_id::text,
                    jsonb_build_object('status', 'trial', 'source', 'admin', 'subdomain', v_sub, 'edition', v_edition));
  return jsonb_build_object('id', v_id, 'token', v_token);
end
$$;
revoke all on function public.admin_create_business(jsonb) from public, anon;
grant execute on function public.admin_create_business(jsonb) to authenticated;

-- The business's own subscription, for its members (warn before it ends; explain read-only).
create function public.my_subscription(p_business uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('plan', p.code, 'status', s.status, 'state', app.subscription_state(s.status, s.ends_at, s.grace_days),
                            'ends_at', s.ends_at, 'grace_days', s.grace_days,
                            'read_only_at', s.ends_at + make_interval(days => s.grace_days))
    from public.subscriptions s
    left join public.subscription_plans p on p.id = s.plan_id
   where s.business_id = p_business and s.is_current and app.is_member(p_business)
$$;
revoke all on function public.my_subscription(uuid) from public, anon;
grant execute on function public.my_subscription(uuid) to authenticated;
