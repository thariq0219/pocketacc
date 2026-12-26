-- Registration asks for the business address; the platform admin can activate a business.
--  * register_business accepts p_business.subdomain (checked like set_business_subdomain; once
--    set, only the platform admin changes it).
--  * subdomain_free(name): availability while registering, before the business exists.
--  * admin_activate_business(business, days): approval gives a 14-day trial; this gives a
--    subscription on the standard plan (free during the pilot) and makes the business active.

create or replace function public.register_business(p_business jsonb)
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
  v_sub        text := nullif(lower(btrim(coalesce(p_business ->> 'subdomain', ''))), '');
  v_check      text;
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

  -- The business address (<name>.pocketacc.app), chosen at registration; optional here so that
  -- older clients still register (the owner then picks it in Settings).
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

  v_mode := coalesce((select s.value #>> '{}' from public.platform_settings s where s.key = 'registration_mode'),
                     'require_approval');
  v_trial_days := coalesce((select (s.value #>> '{}')::int from public.platform_settings s where s.key = 'trial_days'), 14);
  v_status := (case when v_mode = 'auto_trial' then 'trial' else 'pending_approval' end)::public.business_status;

  begin
    insert into public.businesses
      (name_en, name_ar, legal_name, cr_number, vat_registered, vat_number, business_type,
       owner_name, mobile, email, address, country_code, timezone, currency, currency_decimals,
       status, registration_source, settings, created_by, subdomain)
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
       v_uid, v_sub)
    returning id into v_id;
  exception
    when unique_violation then
      if v_sub is not null and exists (select 1 from public.businesses b where b.subdomain = v_sub) then
        perform app.raise_app_error('subdomain_taken');
      end if;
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
                    jsonb_build_object('status', v_status, 'source', 'self', 'subdomain', v_sub));
  return v_id;
end
$$;

-- 'ok' | 'invalid' | 'reserved' | 'taken' for a signed-in user who has no business yet.
create function public.subdomain_free(p_subdomain text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case when auth.uid() is null then 'invalid'
              else app.subdomain_check(lower(btrim(coalesce(p_subdomain, ''))), null) end
$$;
revoke all on function public.subdomain_free(text) from public, anon;
grant execute on function public.subdomain_free(text) to authenticated;

-- Returns the new end date. From a trial (or pending / suspended) the period starts now; an
-- active subscription is renewed from its current end. Limits raised by the admin are kept.
create function public.admin_activate_business(p_business uuid, p_days int default 365, p_price numeric default 0)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old     public.business_status;
  v_plan    public.subscription_plans%rowtype;
  v_cur     public.subscriptions%rowtype;
  v_start   timestamptz := now();
  v_ends    timestamptz;
  v_sub     uuid;
begin
  if not app.is_platform_admin() then
    perform app.raise_app_error('forbidden');
  end if;
  if p_days is null or p_days < 1 or p_days > 3660 then
    perform app.raise_app_error('invalid_days');
  end if;
  if p_price is null or p_price < 0 or p_price <> round(p_price, 3) then
    perform app.raise_app_error('invalid_amount');
  end if;
  select status into v_old from public.businesses where id = p_business for update;
  if not found then
    perform app.raise_app_error('not_found');
  end if;
  if v_old = 'rejected' then
    perform app.raise_app_error('invalid_status');
  end if;
  select * into v_plan from public.subscription_plans where code = 'standard';
  if not found then
    perform app.raise_app_error('plan_missing');
  end if;
  select * into v_cur from public.subscriptions where business_id = p_business and is_current;
  if found and v_cur.status in ('active', 'expiring') and v_cur.ends_at > now() then
    v_start := v_cur.ends_at;
  end if;
  v_ends := v_start + make_interval(days => p_days);

  update public.subscriptions set is_current = false where business_id = p_business and is_current;
  insert into public.subscriptions
    (business_id, plan_id, status, price, currency, starts_at, ends_at, grace_days,
     max_users, max_branches, max_devices, features, created_by)
  values
    (p_business, v_plan.id, 'active', p_price, v_plan.currency, now(), v_ends, 7,
     greatest(v_plan.max_users, coalesce(v_cur.max_users, 0)),
     greatest(v_plan.max_branches, coalesce(v_cur.max_branches, 0)),
     greatest(v_plan.max_devices, coalesce(v_cur.max_devices, 0)),
     v_plan.features || coalesce(v_cur.features, '{}'::jsonb), auth.uid())
  returning id into v_sub;
  insert into public.subscription_events (subscription_id, business_id, event, old_ends_at, new_ends_at, amount, actor_id)
  values (v_sub, p_business, case when v_start > now() then 'renewed' else 'activated' end, v_cur.ends_at, v_ends,
          p_price, auth.uid());

  update public.businesses set status = 'active', status_reason = null where id = p_business;
  perform app.audit(p_business, 'business.activated', 'business', p_business::text,
                    jsonb_build_object('from', v_old, 'days', p_days, 'ends_at', v_ends, 'price', app.money_text(p_price)));
  return v_ends;
end
$$;
revoke all on function public.admin_activate_business(uuid, int, numeric) from public, anon;
grant execute on function public.admin_activate_business(uuid, int, numeric) to authenticated;
