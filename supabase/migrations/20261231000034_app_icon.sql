-- Home-screen icon per business. The app turns the logo into a square PNG and keeps it at
-- settings.app_icon_path (in the business's public branding folder); business_by_subdomain
-- exposes it so the business address can install with its own icon and name.

create or replace function public.update_business_settings(p_business uuid, p_settings jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key   text;
  v_val   jsonb;
  v_clean jsonb := '{}'::jsonb;
  v_out   jsonb;
begin
  if jsonb_typeof(p_settings) is distinct from 'object' then
    perform app.raise_app_error('invalid_setting');
  end if;
  for v_key, v_val in select * from jsonb_each(p_settings) loop
    if v_key in ('receipt_paper', 'receipt_footer_en', 'receipt_footer_ar', 'receipt_show_sku') then
      if not (app.can_write(p_business, 'settings.print') or app.can_write(p_business, 'business.settings')) then
        perform app.raise_app_error('forbidden');
      end if;
    elsif v_key in ('invoice_template', 'invoice_accent', 'invoice_terms_en', 'invoice_terms_ar', 'receipt_show_logo',
                   'invoice_qr', 'pos_favourites') then
      if not (app.can_write(p_business, 'settings.print') or app.can_write(p_business, 'business.settings')) then
        perform app.raise_app_error('forbidden');
      end if;
    elsif v_key in ('require_cash_session', 'logo_path', 'app_icon_path', 'documents_arabic') then
      if not app.can_write(p_business, 'business.settings') then
        perform app.raise_app_error('forbidden');
      end if;
    else
      perform app.raise_app_error('invalid_setting', v_key);
    end if;

    if v_key = 'receipt_paper' and (jsonb_typeof(v_val) <> 'string' or v_val #>> '{}' not in ('80mm', '58mm', 'a4')) then
      perform app.raise_app_error('invalid_setting', v_key);
    end if;
    if v_key in ('receipt_footer_en', 'receipt_footer_ar')
       and (jsonb_typeof(v_val) <> 'string' or length(v_val #>> '{}') > 300) then
      perform app.raise_app_error('invalid_setting', v_key);
    end if;
    if v_key in ('receipt_show_sku', 'require_cash_session', 'documents_arabic') and jsonb_typeof(v_val) <> 'boolean' then
      perform app.raise_app_error('invalid_setting', v_key);
    end if;
    if v_key = 'invoice_template' and (jsonb_typeof(v_val) <> 'string' or v_val #>> '{}' not in ('classic', 'modern', 'minimal')) then
      perform app.raise_app_error('invalid_setting', v_key);
    end if;
    if v_key = 'invoice_accent' and (jsonb_typeof(v_val) <> 'string' or v_val #>> '{}' !~ '^#[0-9a-fA-F]{6}$') then
      perform app.raise_app_error('invalid_setting', v_key);
    end if;
    if v_key in ('invoice_terms_en', 'invoice_terms_ar') and (jsonb_typeof(v_val) <> 'string' or length(v_val #>> '{}') > 600) then
      perform app.raise_app_error('invalid_setting', v_key);
    end if;
    if v_key in ('receipt_show_logo', 'invoice_qr') and jsonb_typeof(v_val) <> 'boolean' then
      perform app.raise_app_error('invalid_setting', v_key);
    end if;
    -- Sales screen buttons: at most 24, each {sku, label}.
    if v_key = 'pos_favourites' and (jsonb_typeof(v_val) <> 'array' or jsonb_array_length(v_val) > 24 or exists (
         select 1 from jsonb_array_elements(v_val) f
          where jsonb_typeof(f) <> 'object' or jsonb_typeof(f -> 'sku') <> 'string' or jsonb_typeof(f -> 'label') <> 'string'
             or length(btrim(f ->> 'sku')) not between 1 and 64 or length(btrim(f ->> 'label')) not between 1 and 24
             or (select count(*) from jsonb_object_keys(f)) <> 2)) then
      perform app.raise_app_error('invalid_setting', v_key);
    end if;
    -- The logo must live in this business's branding folder (or be cleared with null).
    if v_key in ('logo_path', 'app_icon_path') and jsonb_typeof(v_val) <> 'null' and (jsonb_typeof(v_val) <> 'string'
         or v_val #>> '{}' !~ ('^' || p_business::text || '/branding/[A-Za-z0-9._-]{1,80}$')) then
      perform app.raise_app_error('invalid_setting', v_key);
    end if;
    v_clean := v_clean || jsonb_build_object(v_key, v_val);
  end loop;

  update public.businesses set settings = settings || v_clean where id = p_business
  returning settings into v_out;
  perform app.audit(p_business, 'business.settings', 'business', p_business::text, v_clean);
  return v_out;
end
$$;

create or replace function public.business_by_subdomain(p_subdomain text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select jsonb_build_object('id', b.id, 'name_en', b.name_en, 'name_ar', b.name_ar,
                               'logo_path', b.settings ->> 'logo_path',
                               'icon_path', b.settings ->> 'app_icon_path')
       from public.businesses b
      where b.subdomain = lower(btrim(p_subdomain))
        and b.status in ('trial', 'active')),
    (select jsonb_build_object('moved_to', b.subdomain)
       from public.business_subdomain_history h
       join public.businesses b on b.id = h.business_id
      where h.subdomain = lower(btrim(p_subdomain))
        and b.status in ('trial', 'active')))
$$;
