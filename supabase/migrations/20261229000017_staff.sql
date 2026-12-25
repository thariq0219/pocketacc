-- Phase 4e: staff management. Every business gets 5 users (members + open invitations);
-- the platform admin raises the limit on request.

update public.subscription_plans set max_users = 5;
update public.subscriptions set max_users = 5 where is_current;

-- Users counted against the limit: active members plus invitations still open.
create function app.user_slots_used(p_business uuid)
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select ((select count(*) from public.business_members m where m.business_id = p_business and m.status = 'active')
        + (select count(*) from public.invitations i where i.business_id = p_business
             and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()))::int
$$;

create function app.user_limit(p_business uuid)
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select s.max_users from public.subscriptions s where s.business_id = p_business and s.is_current
$$;

-- ---------------------------------------------------------------------------
-- Team page: members, open invitations, roles this user may grant, and the limit.
-- ---------------------------------------------------------------------------
create function public.team_overview(p_business uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not app.has_permission(p_business, 'user.manage') then
    perform app.raise_app_error('forbidden');
  end if;
  return jsonb_build_object(
    'limit', app.user_limit(p_business),
    'used', app.user_slots_used(p_business),
    'members', coalesce((select jsonb_agg(jsonb_build_object(
        'id', m.id, 'user_id', m.user_id, 'full_name', p.full_name, 'email', u.email, 'mobile', p.mobile,
        'role_code', r.code, 'role_name_en', r.name_en, 'role_name_ar', r.name_ar, 'branch_ids', m.branch_ids,
        'status', m.status, 'created_at', m.created_at, 'is_me', m.user_id = auth.uid(),
        'manageable', m.user_id <> auth.uid() and app.can_grant_role(p_business, m.role_id))
        order by m.status, m.created_at)
      from public.business_members m
      join public.profiles p on p.id = m.user_id
      join auth.users u on u.id = m.user_id
      join public.roles r on r.id = m.role_id
      where m.business_id = p_business), '[]'::jsonb),
    'invitations', coalesce((select jsonb_agg(jsonb_build_object(
        'id', i.id, 'email', i.email, 'role_code', r.code, 'role_name_en', r.name_en, 'role_name_ar', r.name_ar,
        'branch_ids', i.branch_ids, 'expires_at', i.expires_at, 'created_at', i.created_at) order by i.created_at desc)
      from public.invitations i join public.roles r on r.id = i.role_id
      where i.business_id = p_business and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()),
      '[]'::jsonb),
    'roles', coalesce((select jsonb_agg(jsonb_build_object(
        'code', r.code, 'name_en', r.name_en, 'name_ar', r.name_ar,
        'permissions', (select coalesce(jsonb_agg(rp.permission_code order by rp.permission_code), '[]'::jsonb)
                          from public.role_permissions rp where rp.role_id = r.id))
        order by r.business_id nulls first, r.code)
      from public.roles r
      where (r.business_id is null or r.business_id = p_business) and app.can_grant_role(p_business, r.id)),
      '[]'::jsonb));
end
$$;

create function public.revoke_invitation(p_invitation uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv public.invitations%rowtype;
begin
  select * into v_inv from public.invitations where id = p_invitation for update;
  if not found or not app.can_write(v_inv.business_id, 'user.manage') then
    perform app.raise_app_error('forbidden');
  end if;
  if v_inv.accepted_at is not null or v_inv.revoked_at is not null then
    perform app.raise_app_error('invitation_invalid');
  end if;
  update public.invitations set revoked_at = now() where id = p_invitation;
  perform app.audit(v_inv.business_id, 'invitation.revoked', 'invitation', v_inv.email);
end
$$;

-- Limit a member to some branches (null = all branches).
create function public.set_member_branches(p_member uuid, p_branch_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_m public.business_members%rowtype;
begin
  select * into v_m from public.business_members where id = p_member for update;
  if not found or not app.can_write(v_m.business_id, 'user.manage') then
    perform app.raise_app_error('forbidden');
  end if;
  if v_m.user_id = auth.uid() then
    perform app.raise_app_error('cannot_change_own_role');
  end if;
  if not app.can_grant_role(v_m.business_id, v_m.role_id) then
    perform app.raise_app_error('role_escalation');
  end if;
  if p_branch_ids is not null and (cardinality(p_branch_ids) = 0 or exists (
      select 1 from unnest(p_branch_ids) bid
      where not exists (select 1 from public.branches b where b.id = bid and b.business_id = v_m.business_id))) then
    perform app.raise_app_error('branch_not_in_business');
  end if;
  update public.business_members set branch_ids = p_branch_ids, updated_at = now() where id = p_member;
  perform app.audit(v_m.business_id, 'member.branches_changed', 'business_member', p_member::text,
                    jsonb_build_object('branch_ids', p_branch_ids));
end
$$;

-- Re-activating a suspended member uses a user slot again.
create or replace function public.set_member_status(p_member uuid, p_status public.member_status)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_m        public.business_members%rowtype;
  v_is_owner boolean;
  v_max      int;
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
  if p_status = 'active' and v_m.status <> 'active' then
    v_max := app.user_limit(v_m.business_id);
    if v_max is not null and app.user_slots_used(v_m.business_id) >= v_max then
      perform app.raise_app_error('user_limit_reached', 'Subscription user limit reached');
    end if;
  end if;

  update public.business_members set status = p_status where id = p_member;
  perform app.audit(v_m.business_id, 'member.status_changed', 'business_member', p_member::text,
                    jsonb_build_object('status', p_status));
end
$$;

-- ---------------------------------------------------------------------------
-- Super Admin: user limits.
-- ---------------------------------------------------------------------------
create function public.admin_user_limits()
returns table (business_id uuid, max_users int, used int)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not app.is_platform_admin() then
    perform app.raise_app_error('forbidden');
  end if;
  return query
    select b.id, app.user_limit(b.id), app.user_slots_used(b.id) from public.businesses b;
end
$$;

create function public.admin_set_user_limit(p_business uuid, p_max_users int)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old int;
begin
  if not app.is_platform_admin() then
    perform app.raise_app_error('forbidden');
  end if;
  if p_max_users is null or p_max_users < 1 or p_max_users > 500 then
    perform app.raise_app_error('invalid_user_limit');
  end if;
  select s.max_users into v_old from public.subscriptions s where s.business_id = p_business and s.is_current for update;
  if not found then
    perform app.raise_app_error('subscription_not_found');
  end if;
  update public.subscriptions set max_users = p_max_users where business_id = p_business and is_current;
  perform app.audit(p_business, 'subscription.user_limit', 'business', p_business::text,
                    jsonb_build_object('from', v_old, 'to', p_max_users));
end
$$;

revoke all on function app.user_slots_used(uuid), app.user_limit(uuid) from public, anon;
grant execute on function app.user_slots_used(uuid), app.user_limit(uuid) to authenticated;
revoke all on function public.team_overview(uuid), public.revoke_invitation(uuid),
  public.set_member_branches(uuid, uuid[]), public.admin_user_limits(), public.admin_set_user_limit(uuid, int)
  from public, anon;
grant execute on function public.team_overview(uuid), public.revoke_invitation(uuid),
  public.set_member_branches(uuid, uuid[]), public.admin_user_limits(), public.admin_set_user_limit(uuid, int)
  to authenticated;
