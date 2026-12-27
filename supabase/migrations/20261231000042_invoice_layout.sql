-- Own A4 invoice layout (settings.invoice_layout), checked here with the same rules as
-- apps/web/src/domain/invoiceLayout.ts. null = the design's own layout. Public invoice copies
-- print with it too.

create or replace function app.valid_invoice_layout(p jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  b jsonb;
  v_text int := 0;
  v_single text[] := '{}'::text[];
begin
  if jsonb_typeof(p) is distinct from 'object' then return false; end if;
  if (select array_agg(k order by k) from jsonb_object_keys(p) k)
     is distinct from array['blocks', 'columns', 'header', 'logo', 'seller', 'text'] then
    return false;
  end if;
  if jsonb_typeof(p -> 'header') <> 'string' or p ->> 'header' not in ('split', 'centered', 'stacked') then return false; end if;
  if jsonb_typeof(p -> 'logo') <> 'string' or p ->> 'logo' not in ('s', 'm', 'l') then return false; end if;
  if jsonb_typeof(p -> 'text') <> 'string' or p ->> 'text' not in ('s', 'm', 'l') then return false; end if;

  if jsonb_typeof(p -> 'seller') <> 'object'
     or (select array_agg(k order by k) from jsonb_object_keys(p -> 'seller') k)
        is distinct from array['address', 'cr', 'legal_name', 'mobile']
     or exists (select 1 from jsonb_each(p -> 'seller') e where jsonb_typeof(e.value) <> 'boolean') then
    return false;
  end if;
  if jsonb_typeof(p -> 'columns') <> 'object'
     or (select array_agg(k order by k) from jsonb_object_keys(p -> 'columns') k)
        is distinct from array['discount', 'net', 'no', 'sku', 'unit_price', 'vat']
     or exists (select 1 from jsonb_each(p -> 'columns') e where jsonb_typeof(e.value) <> 'boolean') then
    return false;
  end if;

  if jsonb_typeof(p -> 'blocks') <> 'array' or jsonb_array_length(p -> 'blocks') > 8 then return false; end if;
  for b in select * from jsonb_array_elements(p -> 'blocks') loop
    if jsonb_typeof(b) <> 'object' or jsonb_typeof(b -> 'type') <> 'string' then return false; end if;
    if b ->> 'type' in ('terms', 'footer', 'signature') then
      if (select count(*) from jsonb_object_keys(b)) <> 1 or (b ->> 'type') = any(v_single) then return false; end if;
      v_single := v_single || (b ->> 'type');
    elsif b ->> 'type' = 'text' then
      if (select array_agg(k order by k) from jsonb_object_keys(b) k)
         is distinct from array['body_ar', 'body_en', 'title_ar', 'title_en', 'type'] then
        return false;
      end if;
      if jsonb_typeof(b -> 'title_en') <> 'string' or jsonb_typeof(b -> 'title_ar') <> 'string'
         or jsonb_typeof(b -> 'body_en') <> 'string' or jsonb_typeof(b -> 'body_ar') <> 'string'
         or length(b ->> 'title_en') > 60 or length(b ->> 'title_ar') > 60
         or length(b ->> 'body_en') > 600 or length(b ->> 'body_ar') > 600 then
        return false;
      end if;
      v_text := v_text + 1;
      if v_text > 4 then return false; end if;
    else
      return false;
    end if;
  end loop;
  return true;
end
$$;

revoke all on function app.valid_invoice_layout(jsonb) from public, anon;
grant execute on function app.valid_invoice_layout(jsonb) to authenticated, service_role;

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
                   'invoice_qr', 'pos_favourites', 'invoice_layout') then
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
    -- Own A4 layout: null (the design's layout) or an object app.valid_invoice_layout accepts.
    if v_key = 'invoice_layout' and jsonb_typeof(v_val) <> 'null' and not app.valid_invoice_layout(v_val) then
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

create or replace function public.public_document(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_s   public.sales%rowtype;
  v_b   public.businesses%rowtype;
  v_c   jsonb;
  v_mob text;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{32}$' then
    return null;
  end if;
  select * into v_s from public.sales where public_token = p_token;
  if not found then
    return null;
  end if;
  select * into v_b from public.businesses where id = v_s.business_id;
  if coalesce((v_b.settings ->> 'invoice_qr')::boolean, true) = false then
    return null;   -- the business has switched invoice QR codes off
  end if;

  if v_s.customer_snapshot is not null then
    v_mob := v_s.customer_snapshot ->> 'mobile';
    v_c := jsonb_build_object(
      'name', v_s.customer_snapshot ->> 'name',
      'vat_number', v_s.customer_snapshot ->> 'vat_number',
      'mobile', case when v_mob is null then null
                     else repeat('•', greatest(length(v_mob) - 3, 0)) || right(v_mob, 3) end);
  end if;

  return jsonb_build_object(
    'business', jsonb_build_object(
      'id', v_b.id, 'name_en', v_b.name_en, 'name_ar', v_b.name_ar, 'legal_name', v_b.legal_name,
      'cr_number', v_b.cr_number, 'vat_registered', v_b.vat_registered,
      'vat_number', case when v_b.vat_registered then v_b.vat_number end,
      'mobile', v_b.mobile, 'email', '', 'address', v_b.address, 'timezone', v_b.timezone, 'currency', v_b.currency,
      'settings', jsonb_strip_nulls(jsonb_build_object(
        'receipt_footer_en', v_b.settings -> 'receipt_footer_en', 'receipt_footer_ar', v_b.settings -> 'receipt_footer_ar',
        'invoice_template', v_b.settings -> 'invoice_template', 'invoice_accent', v_b.settings -> 'invoice_accent',
        'invoice_terms_en', v_b.settings -> 'invoice_terms_en', 'invoice_terms_ar', v_b.settings -> 'invoice_terms_ar',
        'logo_path', v_b.settings -> 'logo_path', 'documents_arabic', v_b.settings -> 'documents_arabic',
        'invoice_layout', v_b.settings -> 'invoice_layout'))),
    'branch', (select jsonb_build_object('name_en', br.name_en, 'name_ar', br.name_ar)
                 from public.branches br where br.id = v_s.branch_id),
    'header', jsonb_build_object(
      'doc_type', v_s.doc_type, 'invoice_number', v_s.invoice_number, 'status', v_s.status,
      'customer_snapshot', v_c, 'subtotal', app.money_text(v_s.subtotal),
      'discount_total', app.money_text(v_s.discount_total), 'taxable_total', app.money_text(v_s.taxable_total),
      'vat_total', app.money_text(v_s.vat_total), 'rounding_adjustment', app.money_text(v_s.rounding_adjustment),
      'grand_total', app.money_text(v_s.grand_total), 'amount_paid', app.money_text(v_s.amount_paid),
      'balance_due', app.money_text(v_s.balance_due), 'payment_status', v_s.payment_status,
      'business_date', v_s.business_date, 'created_at', v_s.created_at),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'line_no', si.line_no, 'sku', si.sku, 'name_en', si.name_en, 'name_ar', si.name_ar,
        'quantity', app.money_text(si.quantity), 'unit_price', app.money_text(si.unit_price),
        'line_discount', app.money_text(si.line_discount), 'invoice_discount', app.money_text(si.invoice_discount),
        'tax_rate', app.money_text(si.tax_rate), 'line_net', app.money_text(si.line_net),
        'line_vat', app.money_text(si.line_vat), 'line_total', app.money_text(si.line_total)) order by si.line_no)
      from public.sale_items si where si.sale_id = v_s.id), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object(
        'method', sp.method, 'amount', app.money_text(sp.amount), 'tendered', app.money_text(sp.tendered),
        'change_given', app.money_text(sp.change_given)) order by sp.received_at)
      from public.sale_payments sp where sp.sale_id = v_s.id), '[]'::jsonb),
    'original', (select jsonb_build_object('invoice_number', o.invoice_number)
                   from public.sales o where o.id = v_s.original_sale_id),
    'credit_note', (select jsonb_build_object('invoice_number', cn.invoice_number)
                      from public.sales cn
                     where cn.original_sale_id = v_s.id and cn.doc_type = 'credit_note' and not cn.is_return),
    'returns', coalesce((select jsonb_agg(jsonb_build_object('invoice_number', r.invoice_number,
                                                             'total', app.money_text(-r.grand_total))
                                          order by r.created_at)
                           from public.sales r where r.original_sale_id = v_s.id and r.is_return), '[]'::jsonb));
end
$$;
