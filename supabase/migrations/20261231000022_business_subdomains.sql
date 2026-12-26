-- Business addresses: <subdomain>.pocketacc.app (e.g. bliss.pocketacc.app).
-- The address only brands the sign-in page and picks the business after sign-in. It grants
-- nothing: every read and write is still checked by RLS / permissions as before.

alter table public.businesses add column subdomain text
  check (subdomain is null
         or (subdomain ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$' and position('--' in subdomain) = 0));
create unique index businesses_subdomain_unique on public.businesses (subdomain) where subdomain is not null;

-- Names used by PocketAcc itself (or likely to mislead customers).
create function app.reserved_subdomain(p text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p = any (array[
    'app', 'inv', 'www', 'api', 'admin', 'administrator', 'mail', 'email', 'smtp', 'imap', 'pop', 'ftp',
    'webmail', 'ns1', 'ns2', 'dns', 'cdn', 'static', 'assets', 'files', 'img', 'media', 'auth', 'login',
    'logout', 'signin', 'signup', 'register', 'account', 'accounts', 'billing', 'pay', 'payment', 'payments',
    'help', 'support', 'docs', 'blog', 'news', 'status', 'dev', 'test', 'staging', 'demo', 'beta', 'preview',
    'sandbox', 'portal', 'dashboard', 'secure', 'security', 'root', 'system', 'official', 'pocketacc',
    'pocket', 'sales', 'team', 'about', 'contact', 'hello', 'info', 'm', 'my', 'pos', 'store', 'shop'
  ])
$$;

-- 'ok' | 'invalid' | 'reserved' | 'taken' (taken by another business).
create function app.subdomain_check(p_subdomain text, p_business uuid)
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
  if exists (select 1 from public.businesses where subdomain = p_subdomain and id is distinct from p_business) then
    return 'taken';
  end if;
  return 'ok';
end
$$;
revoke all on function app.subdomain_check(text, uuid) from public, anon;
revoke all on function app.reserved_subdomain(text) from public, anon;

-- Live check while typing (signed-in users only, so names cannot be harvested anonymously in bulk).
create function public.subdomain_available(p_business uuid, p_subdomain text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not app.is_member(p_business) then
    return 'invalid';
  end if;
  return app.subdomain_check(lower(btrim(coalesce(p_subdomain, ''))), p_business);
end
$$;
revoke all on function public.subdomain_available(uuid, text) from public, anon;
grant execute on function public.subdomain_available(uuid, text) to authenticated;

-- Choose, change or clear (null / '') the business's address. Owners with business.settings,
-- or a platform admin setting it up for a customer.
create function public.set_business_subdomain(p_business uuid, p_subdomain text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_new text := nullif(lower(btrim(coalesce(p_subdomain, ''))), '');
  v_old text;
  v_check text;
begin
  if not (app.can_write(p_business, 'business.settings') or app.is_platform_admin()) then
    perform app.raise_app_error('forbidden');
  end if;
  select subdomain into v_old from public.businesses where id = p_business for update;
  if not found then
    perform app.raise_app_error('forbidden');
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
  if v_new is not distinct from v_old then
    return v_new;
  end if;
  begin
    update public.businesses set subdomain = v_new where id = p_business;
  exception when unique_violation then
    perform app.raise_app_error('subdomain_taken');
  end;
  perform app.audit(p_business, 'business.subdomain_changed', 'business', p_business::text,
                    jsonb_build_object('from', v_old, 'to', v_new));
  return v_new;
end
$$;
revoke all on function public.set_business_subdomain(uuid, text) from public, anon;
grant execute on function public.set_business_subdomain(uuid, text) to authenticated;

-- Public branding for <subdomain>.pocketacc.app before sign-in: id, names and logo path of a
-- business that is open for use (trial / active). Nothing else.
create function public.business_by_subdomain(p_subdomain text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('id', b.id, 'name_en', b.name_en, 'name_ar', b.name_ar,
                            'logo_path', b.settings ->> 'logo_path')
    from public.businesses b
   where b.subdomain = lower(btrim(p_subdomain))
     and b.status in ('trial', 'active')
$$;
revoke all on function public.business_by_subdomain(text) from public;
grant execute on function public.business_by_subdomain(text) to anon, authenticated;
