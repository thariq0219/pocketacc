-- 1. One-off lines on proformas: a line with a description, quantity, price and VAT but no
--    product (no stock effect). Before the proforma becomes an invoice each such line is turned
--    into an item (quick add) or matched to an existing one; create_sale still takes products only.
-- 2. Sales screen buttons: settings.pos_favourites, up to 24 {sku, label} the cashier taps to add
--    an item (owner / manager, like the print settings).

alter table public.proforma_items alter column product_id drop not null;
alter table public.proforma_items alter column sku drop not null;
alter table public.proforma_items add column custom boolean not null default false;
alter table public.proforma_items add constraint proforma_items_custom_has_no_product
  check (custom = (product_id is null) and (not custom or variant_id is null));

-- save_proforma(p): as before; a line may instead be
--   {custom: true, name_en, quantity, unit_price, discount?, tax_code?, price_includes_vat?}.
create or replace function public.save_proforma(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid := (p ->> 'business_id')::uuid;
  v_branch   uuid := (p ->> 'branch_id')::uuid;
  v_id       uuid := nullif(p ->> 'id', '')::uuid;
  v_customer uuid := nullif(p ->> 'customer_id', '')::uuid;
  v_inv_disc numeric := coalesce(nullif(p ->> 'invoice_discount', '')::numeric, 0);
  v_date     date;
  v_vat_reg  boolean;
  v_in       jsonb;
  v_lines    jsonb := '[]'::jsonb;
  v_priced   jsonb;
  v_rl       jsonb;
  v_pl       jsonb;
  v_number   text;
  v_version  int;
  v_no       int := 0;
  v_name     text;
  v_qty      numeric;
  v_price    numeric;
  v_disc     numeric;
  v_code     text;
  v_rate     numeric;
begin
  if not app.can_write(v_business, 'proforma.write') then
    perform app.raise_app_error('forbidden');
  end if;
  perform app.branch_ok(v_business, v_branch);
  v_date := app.business_today(v_business);
  if v_inv_disc < 0 or v_inv_disc <> round(v_inv_disc, 3) then
    perform app.raise_app_error('invalid_price', 'invoice discount');
  end if;
  if v_inv_disc > 0 and not app.has_permission(v_business, 'sale.discount') then
    perform app.raise_app_error('discount_not_allowed');
  end if;
  if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') = 0 then
    perform app.raise_app_error('lines_required');
  end if;
  if jsonb_array_length(p -> 'lines') > 500 then
    perform app.raise_app_error('invalid_lines');
  end if;
  select vat_registered into v_vat_reg from public.businesses where id = v_business;

  -- Resolve each line in order: catalog items as for a sale, one-off lines from what was typed.
  for v_in in select * from jsonb_array_elements(p -> 'lines') loop
    v_no := v_no + 1;
    if coalesce((v_in ->> 'custom')::boolean, false) then
      v_name := btrim(coalesce(v_in ->> 'name_en', ''));
      if v_name = '' or length(v_name) > 200 then
        perform app.raise_app_error('custom_line_name_required', 'line ' || v_no);
      end if;
      v_qty := nullif(v_in ->> 'quantity', '')::numeric;
      if v_qty is null or v_qty <= 0 or v_qty <> round(v_qty, 3) then
        perform app.raise_app_error('invalid_quantity', 'line ' || v_no);
      end if;
      v_price := nullif(v_in ->> 'unit_price', '')::numeric;
      v_disc := coalesce(nullif(v_in ->> 'discount', '')::numeric, 0);
      if v_price is null or v_price < 0 or v_disc < 0 or v_price <> round(v_price, 3) or v_disc <> round(v_disc, 3) then
        perform app.raise_app_error('invalid_price', 'line ' || v_no);
      end if;
      if v_disc > 0 and not app.has_permission(v_business, 'sale.discount') then
        perform app.raise_app_error('discount_not_allowed', v_name);
      end if;
      if v_vat_reg then
        v_code := coalesce(nullif(v_in ->> 'tax_code', ''),
                           (select t.code from public.tax_configurations t
                             where t.business_id = v_business and t.is_default
                             order by t.effective_from desc limit 1));
        v_rate := app.tax_rate(v_business, v_code, v_date);
        if v_rate is null then
          perform app.raise_app_error('invalid_tax_code', v_code);
        end if;
      else
        v_code := 'NONE';
        v_rate := 0;
      end if;
      v_lines := v_lines || jsonb_build_object(
        'custom', true, 'product_id', null, 'variant_id', null, 'sku', null, 'name_en', v_name, 'name_ar', null,
        'qty', v_qty, 'price', v_price, 'catalog_price', v_price, 'discount', v_disc, 'rate', v_rate,
        'inclusive', coalesce((v_in ->> 'price_includes_vat')::boolean, true), 'tax_code', v_code, 'unit_cost', 0);
    else
      v_lines := v_lines || app.resolve_sale_lines(v_business, v_branch, v_date, jsonb_build_array(v_in), null);
    end if;
  end loop;
  v_priced := app.price_cart(v_lines, v_inv_disc);

  if v_id is null then
    v_number := app.next_document_number(v_business, 'proforma', v_branch, v_date);
    insert into public.proformas
      (business_id, branch_id, number, customer_id, customer_snapshot, issue_date, valid_until, notes,
       invoice_discount, subtotal, discount_total, taxable_total, vat_total, grand_total, created_by)
    values
      (v_business, v_branch, v_number, v_customer, app.customer_snapshot(v_business, v_customer), v_date,
       nullif(p ->> 'valid_until', '')::date, nullif(btrim(p ->> 'notes'), ''), v_inv_disc,
       (v_priced ->> 'subtotal')::numeric, (v_priced ->> 'discount_total')::numeric,
       (v_priced ->> 'taxable_total')::numeric, (v_priced ->> 'vat_total')::numeric,
       (v_priced ->> 'grand_total')::numeric, auth.uid())
    returning id, version into v_id, v_version;
  else
    update public.proformas
       set branch_id = v_branch, customer_id = v_customer,
           customer_snapshot = app.customer_snapshot(v_business, v_customer),
           valid_until = nullif(p ->> 'valid_until', '')::date, notes = nullif(btrim(p ->> 'notes'), ''),
           invoice_discount = v_inv_disc,
           subtotal = (v_priced ->> 'subtotal')::numeric, discount_total = (v_priced ->> 'discount_total')::numeric,
           taxable_total = (v_priced ->> 'taxable_total')::numeric, vat_total = (v_priced ->> 'vat_total')::numeric,
           grand_total = (v_priced ->> 'grand_total')::numeric, version = version + 1
     where id = v_id and business_id = v_business and status in ('draft', 'sent')
       and version = coalesce(nullif(p ->> 'version', '')::int, version)
    returning number, version into v_number, v_version;
    if not found then
      perform app.raise_app_error('stale_or_not_draft', 'The proforma was changed by someone else or can no longer be edited');
    end if;
    delete from public.proforma_items where proforma_id = v_id;
  end if;

  for i in 0 .. jsonb_array_length(v_lines) - 1 loop
    v_rl := v_lines -> i;
    v_pl := v_priced -> 'lines' -> i;
    insert into public.proforma_items
      (business_id, proforma_id, line_no, product_id, variant_id, sku, name_en, name_ar, quantity, unit_price,
       price_includes_vat, line_discount, invoice_discount, tax_code, tax_rate, line_gross, line_net, line_vat, line_total,
       custom)
    values
      (v_business, v_id, i + 1, nullif(v_rl ->> 'product_id', '')::uuid, nullif(v_rl ->> 'variant_id', '')::uuid,
       v_rl ->> 'sku', v_rl ->> 'name_en', v_rl ->> 'name_ar', (v_rl ->> 'qty')::numeric, (v_rl ->> 'price')::numeric,
       (v_rl ->> 'inclusive')::boolean, (v_pl ->> 'line_discount')::numeric, (v_pl ->> 'invoice_discount')::numeric,
       v_rl ->> 'tax_code', (v_rl ->> 'rate')::numeric, (v_pl ->> 'gross')::numeric, (v_pl ->> 'net')::numeric,
       (v_pl ->> 'vat')::numeric, (v_pl ->> 'total')::numeric, coalesce((v_rl ->> 'custom')::boolean, false));
  end loop;
  return jsonb_build_object('id', v_id, 'number', v_number, 'version', v_version);
end
$$;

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
    elsif v_key in ('require_cash_session', 'logo_path', 'documents_arabic') then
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
    if v_key = 'logo_path' and jsonb_typeof(v_val) <> 'null' and (jsonb_typeof(v_val) <> 'string'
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
