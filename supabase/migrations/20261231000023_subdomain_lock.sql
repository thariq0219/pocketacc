-- Business addresses, part 2:
--  * Once set, the owner can no longer change or remove the address ('subdomain_locked').
--    Only a platform admin can change it.
--  * A replaced name is kept as history: it can never be given to another business, and its
--    address forwards to the new one (business_by_subdomain returns {moved_to}). The app then
--    signs that device out and opens the new address.
--  * my_memberships returns each business's address so app.pocketacc.app can forward to it.

create table public.business_subdomain_history (
  subdomain   text primary key,
  business_id uuid not null references public.businesses (id),
  replaced_at timestamptz not null default now(),
  replaced_by uuid references auth.users (id)
);
alter table public.business_subdomain_history enable row level security;
revoke all on public.business_subdomain_history from anon, authenticated;
-- No policies: read and written only by the SECURITY DEFINER functions below.

create or replace function app.subdomain_check(p_subdomain text, p_business uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_subdomain is null or p_subdomain !~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$' or position('--' in p_subdomain) > 0 then
    return 'invalid';
  end if;
  if app.reserved_subdomain(p_subdomain) then
    return 'reserved';
  end if;
  if exists (select 1 from public.businesses where subdomain = p_subdomain and id is distinct from p_business)
     or exists (select 1 from public.business_subdomain_history
                 where subdomain = p_subdomain and business_id is distinct from p_business) then
    return 'taken';
  end if;
  return 'ok';
end
$$;

create or replace function public.set_business_subdomain(p_business uuid, p_subdomain text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_new   text := nullif(lower(btrim(coalesce(p_subdomain, ''))), '');
  v_old   text;
  v_admin boolean := app.is_platform_admin();
  v_check text;
begin
  if not (v_admin or app.can_write(p_business, 'business.settings')) then
    perform app.raise_app_error('forbidden');
  end if;
  select subdomain into v_old from public.businesses where id = p_business for update;
  if not found then
    perform app.raise_app_error('forbidden');
  end if;
  if v_new is not distinct from v_old then
    return v_new;
  end if;
  -- Chosen once: afterwards only PocketAcc (platform admin) changes it.
  if v_old is not null and not v_admin then
    perform app.raise_app_error('subdomain_locked');
  end if;
  if v_new is not null then
    v_check := app.subdomain_check(v_new, p_business);
    if v_check = 'invalid' then
      perform app.raise_app_error('invalid_subdomain');
    elsif v_check = 'reserved' then
      perform app.raise_app_error('subdomain_reserved');
    elsif v_check = 'taken' then
      perform app.raise_app_error('subdomain_taken');
    end if;
  end if;
  begin
    update public.businesses set subdomain = v_new where id = p_business;
  exception when unique_violation then
    perform app.raise_app_error('subdomain_taken');
  end;
  if v_old is not null then
    insert into public.business_subdomain_history (subdomain, business_id, replaced_by)
    values (v_old, p_business, auth.uid())
    on conflict (subdomain) do update set replaced_at = now(), replaced_by = excluded.replaced_by;
  end if;
  -- Taking back one of its own old names: it is current again, not history.
  if v_new is not null then
    delete from public.business_subdomain_history where subdomain = v_new and business_id = p_business;
  end if;
  perform app.audit(p_business, 'business.subdomain_changed', 'business', p_business::text,
                    jsonb_build_object('from', v_old, 'to', v_new, 'by_admin', v_admin));
  return v_new;
end
$$;

-- Current address: {id, name_en, name_ar, logo_path}. Old address: {moved_to} (the new name, or
-- null when the address was removed). Unknown / closed business: null.
create or replace function public.business_by_subdomain(p_subdomain text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select jsonb_build_object('id', b.id, 'name_en', b.name_en, 'name_ar', b.name_ar,
                               'logo_path', b.settings ->> 'logo_path')
       from public.businesses b
      where b.subdomain = lower(btrim(p_subdomain))
        and b.status in ('trial', 'active')),
    (select jsonb_build_object('moved_to', b.subdomain)
       from public.business_subdomain_history h
       join public.businesses b on b.id = h.business_id
      where h.subdomain = lower(btrim(p_subdomain))
        and b.status in ('trial', 'active')))
$$;

-- Same as before, plus the business's address.
drop function public.my_memberships();
create function public.my_memberships()
returns table (
  business_id uuid, name_en text, name_ar text, business_status public.business_status,
  role_code text, branch_ids uuid[], access text, subdomain text
)
language sql
stable
security definer
set search_path = ''
as $$
  select b.id, b.name_en, b.name_ar, b.status, r.code, m.branch_ids, app.business_access(b.id), b.subdomain
  from public.business_members m
  join public.businesses b on b.id = m.business_id
  join public.roles r on r.id = m.role_id
  where m.user_id = auth.uid() and m.status = 'active' and b.status <> 'rejected'
  order by b.name_en
$$;
revoke execute on function public.my_memberships() from public, anon;
grant execute on function public.my_memberships() to authenticated;
