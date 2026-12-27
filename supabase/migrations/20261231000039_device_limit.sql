-- Device limit (owner decision 2026-12-27): a business may register as many devices as its
-- subscription allows (max_devices). Past that, registration is refused with device_limit_reached
-- and the owner either removes a device they no longer use (Sync Center) or asks PocketAcc for more
-- (admin console → Limits). Devices registered before the limit was enforced keep working; lowering
-- the limit never signs a device out, it only stops new ones.

-- The current subscription's device limit (null when there is none: registration is then not limited
-- here, the business is read-only anyway).
create function app.device_limit(p_business uuid)
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select s.max_devices from public.subscriptions s where s.business_id = p_business and s.is_current
$$;
revoke all on function app.device_limit(uuid) from public, anon;

create or replace function public.register_device(p_business uuid, p_branch uuid, p_label text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limit int;
  v_used  int;
  v_n    int;
  v_code text;
  v_id   uuid;
begin
  if not app.can_write(p_business, 'sale.create') then
    perform app.raise_app_error('forbidden');
  end if;
  perform app.branch_ok(p_business, p_branch);
  if coalesce(btrim(p_label), '') = '' or length(btrim(p_label)) > 60 then
    perform app.raise_app_error('invalid_device_label');
  end if;
  -- The plan's device limit: active devices only (a removed device frees its place). The business row
  -- is locked so two tills registering at once cannot both take the last place.
  perform 1 from public.businesses where id = p_business for update;
  v_limit := app.device_limit(p_business);
  select count(*)::int into v_used from public.device_registrations where business_id = p_business and status = 'active';
  if v_limit is not null and v_used >= v_limit then
    perform app.raise_app_error('device_limit_reached', v_used::text || '/' || v_limit::text);
  end if;
  select count(*)::int + 1 into v_n from public.device_registrations where business_id = p_business;
  loop
    v_code := 'D' || lpad(v_n::text, 2, '0');
    exit when not exists (select 1 from public.device_registrations
                           where business_id = p_business and device_code = v_code);
    v_n := v_n + 1;
  end loop;
  if v_n > 9999 then
    perform app.raise_app_error('too_many_devices');
  end if;
  insert into public.device_registrations (business_id, branch_id, device_code, label, registered_by, offline_max_hours,
                                           last_seen_at)
  values (p_business, p_branch, v_code, btrim(p_label), auth.uid(), 168, now())
  returning id into v_id;
  perform app.audit(p_business, 'device.registered', 'device', v_id::text,
                    jsonb_build_object('code', v_code, 'label', btrim(p_label)));
  return jsonb_build_object('id', v_id, 'device_code', v_code, 'offline_max_hours', 168);
end
$$;


-- Members also see how many devices are used and allowed (Sync Center).
create or replace function public.my_subscription(p_business uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('plan', p.code, 'status', s.status, 'state', app.subscription_state(s.status, s.ends_at, s.grace_days),
                            'ends_at', s.ends_at, 'grace_days', s.grace_days,
                            'read_only_at', s.ends_at + make_interval(days => s.grace_days),
                            'max_devices', s.max_devices,
                            'devices_used', (select count(*)::int from public.device_registrations d
                                              where d.business_id = p_business and d.status = 'active'))
    from public.subscriptions s
    left join public.subscription_plans p on p.id = s.plan_id
   where s.business_id = p_business and s.is_current and app.is_member(p_business)
$$;
