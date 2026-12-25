-- Phase 4c: open-price items, business logo and A4 document designs.

-- Open-price items (services, recharge cards): the cashier enters the price at the sale.
alter table public.products add column open_price boolean not null default false;
grant select (open_price) on public.products to authenticated;

create or replace function public.save_product(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business   uuid := (p ->> 'business_id')::uuid;
  v_id         uuid := nullif(p ->> 'id', '')::uuid;
  v_old        public.products%rowtype;
  v_has_var    boolean := coalesce((p ->> 'has_variants')::boolean, false);
  v_var        jsonb;
  v_var_id     uuid;
  v_keep       uuid[] := '{}'::uuid[];
  v_version    int;
  v_constraint text;
  v_image      text := nullif(p ->> 'image_path', '');
begin
  if not app.can_write(v_business, 'product.write') then
    perform app.raise_app_error('forbidden');
  end if;
  if v_image is not null and v_image not like v_business::text || '/%' then
    perform app.raise_app_error('invalid_image_path');
  end if;
  if v_has_var and (jsonb_typeof(p -> 'variants') <> 'array' or jsonb_array_length(p -> 'variants') = 0) then
    perform app.raise_app_error('variants_required');
  end if;
  if jsonb_array_length(coalesce(p -> 'variants', '[]'::jsonb)) > 200 then
    perform app.raise_app_error('too_many_variants');
  end if;

  begin
    if v_id is null then
      insert into public.products
        (business_id, name_en, name_ar, sku, category_id, brand_id, unit_id, description, purchase_price, selling_price,
         wholesale_price, price_includes_vat, tax_code, min_stock, warranty_months, warranty_notes, image_path,
         has_variants, track_stock, is_active, open_price, created_by, updated_by)
      values
        (v_business, btrim(p ->> 'name_en'), nullif(btrim(p ->> 'name_ar'), ''), btrim(p ->> 'sku'),
         nullif(p ->> 'category_id', '')::uuid, nullif(p ->> 'brand_id', '')::uuid, (p ->> 'unit_id')::uuid,
         nullif(btrim(p ->> 'description'), ''), coalesce((p ->> 'purchase_price')::numeric, 0),
         coalesce((p ->> 'selling_price')::numeric, 0), nullif(p ->> 'wholesale_price', '')::numeric,
         coalesce((p ->> 'price_includes_vat')::boolean, true), coalesce(nullif(p ->> 'tax_code', ''), 'STD'),
         coalesce((p ->> 'min_stock')::numeric, 0), nullif(p ->> 'warranty_months', '')::int,
         nullif(btrim(p ->> 'warranty_notes'), ''), v_image, v_has_var,
         coalesce((p ->> 'track_stock')::boolean, true), coalesce((p ->> 'is_active')::boolean, true),
         coalesce((p ->> 'open_price')::boolean, false), auth.uid(), auth.uid())
      returning id, version into v_id, v_version;
    else
      select * into v_old from public.products where id = v_id and business_id = v_business for update;
      if not found then
        perform app.raise_app_error('product_not_found');
      end if;
      if v_old.version <> coalesce((p ->> 'version')::int, v_old.version) then
        perform app.raise_app_error('stale_version', 'The product was changed by someone else; reload it');
      end if;
      if (v_old.has_variants <> v_has_var or v_old.track_stock <> coalesce((p ->> 'track_stock')::boolean, true))
         and exists (select 1 from public.inventory_movements m where m.product_id = v_id) then
        perform app.raise_app_error('product_has_movements', 'Variant mode and stock tracking cannot change after stock movements');
      end if;
      update public.products set
        name_en = btrim(p ->> 'name_en'), name_ar = nullif(btrim(p ->> 'name_ar'), ''), sku = btrim(p ->> 'sku'),
        category_id = nullif(p ->> 'category_id', '')::uuid, brand_id = nullif(p ->> 'brand_id', '')::uuid,
        unit_id = (p ->> 'unit_id')::uuid, description = nullif(btrim(p ->> 'description'), ''),
        purchase_price = coalesce((p ->> 'purchase_price')::numeric, purchase_price),
        selling_price = coalesce((p ->> 'selling_price')::numeric, 0),
        wholesale_price = nullif(p ->> 'wholesale_price', '')::numeric,
        price_includes_vat = coalesce((p ->> 'price_includes_vat')::boolean, true),
        tax_code = coalesce(nullif(p ->> 'tax_code', ''), 'STD'), min_stock = coalesce((p ->> 'min_stock')::numeric, 0),
        warranty_months = nullif(p ->> 'warranty_months', '')::int, warranty_notes = nullif(btrim(p ->> 'warranty_notes'), ''),
        image_path = v_image, has_variants = v_has_var, track_stock = coalesce((p ->> 'track_stock')::boolean, true),
        is_active = coalesce((p ->> 'is_active')::boolean, true),
        open_price = coalesce((p ->> 'open_price')::boolean, false), version = version + 1, updated_by = auth.uid()
      where id = v_id
      returning version into v_version;
    end if;

    if v_has_var then
      perform app.replace_barcodes(v_business, v_id, null, '[]'::jsonb);
      for v_var in select * from jsonb_array_elements(p -> 'variants') loop
        v_var_id := nullif(v_var ->> 'id', '')::uuid;
        if v_var_id is null then
          insert into public.product_variants
            (business_id, product_id, sku, name_en, name_ar, attributes, purchase_price, selling_price, wholesale_price, is_active)
          values
            (v_business, v_id, btrim(v_var ->> 'sku'), btrim(v_var ->> 'name_en'), nullif(btrim(v_var ->> 'name_ar'), ''),
             coalesce(v_var -> 'attributes', '{}'::jsonb), coalesce((v_var ->> 'purchase_price')::numeric, 0),
             nullif(v_var ->> 'selling_price', '')::numeric, nullif(v_var ->> 'wholesale_price', '')::numeric,
             coalesce((v_var ->> 'is_active')::boolean, true))
          returning id into v_var_id;
        else
          update public.product_variants set
            sku = btrim(v_var ->> 'sku'), name_en = btrim(v_var ->> 'name_en'), name_ar = nullif(btrim(v_var ->> 'name_ar'), ''),
            attributes = coalesce(v_var -> 'attributes', '{}'::jsonb),
            purchase_price = coalesce((v_var ->> 'purchase_price')::numeric, purchase_price),
            selling_price = nullif(v_var ->> 'selling_price', '')::numeric,
            wholesale_price = nullif(v_var ->> 'wholesale_price', '')::numeric,
            is_active = coalesce((v_var ->> 'is_active')::boolean, true)
          where id = v_var_id and product_id = v_id;
          if not found then
            perform app.raise_app_error('variant_not_found');
          end if;
        end if;
        v_keep := v_keep || v_var_id;
        perform app.replace_barcodes(v_business, v_id, v_var_id, v_var -> 'barcodes');
      end loop;
      -- Variants left out are deactivated, never deleted (history references them).
      update public.product_variants set is_active = false
       where product_id = v_id and is_active and not (id = any (v_keep));
      delete from public.product_codes
       where business_id = v_business and kind = 'barcode' and product_id = v_id
         and variant_id is not null and not (variant_id = any (v_keep));
    else
      perform app.replace_barcodes(v_business, v_id, null, p -> 'barcodes');
    end if;
  exception when unique_violation or foreign_key_violation or check_violation or not_null_violation
                 or invalid_text_representation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint in ('products_sku_unique', 'product_variants_sku_unique', 'product_codes_pkey') then
      perform app.raise_app_error('duplicate_sku');
    end if;
    perform app.raise_app_error('invalid_product', coalesce(v_constraint, sqlerrm));
  end;

  perform app.audit(v_business, case when v_old.id is null then 'product.created' else 'product.updated' end,
                    'product', v_id::text, jsonb_build_object('sku', p ->> 'sku'));
  return jsonb_build_object('id', v_id, 'version', v_version);
end
$$;

create or replace function public.search_products(
  p_business uuid, p_query text default null, p_category uuid default null, p_brand uuid default null,
  p_status text default 'active', p_limit int default 50, p_offset int default 0)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_q      text := nullif(lower(btrim(p_query)), '');
  v_code   text := upper(btrim(coalesce(p_query, '')));
  v_costs  boolean := app.has_permission(p_business, 'product.write');
  v_result jsonb;
begin
  if not app.has_permission(p_business, 'product.read') then
    perform app.raise_app_error('forbidden');
  end if;
  p_limit := least(greatest(coalesce(p_limit, 50), 1), 200);
  p_offset := greatest(coalesce(p_offset, 0), 0);

  with matched as (
    select pr.*,
           exists (select 1 from public.product_codes c
                   where c.business_id = p_business and c.product_id = pr.id and c.code = v_code) as exact
    from public.products pr
    where pr.business_id = p_business
      and (p_status = 'all' or (p_status = 'active' and pr.is_active) or (p_status = 'inactive' and not pr.is_active))
      and (p_category is null or pr.category_id = p_category)
      and (p_brand is null or pr.brand_id = p_brand)
      and (v_q is null
           or pr.search_text like '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%'
           or exists (select 1 from public.product_codes c
                      where c.business_id = p_business and c.product_id = pr.id and c.code = v_code))
  ),
  page as (
    select * from matched order by exact desc, name_en, id limit p_limit offset p_offset
  ),
  stock as (
    select sb.product_id, sum(sb.on_hand) on_hand
    from public.stock_balances sb
    where sb.business_id = p_business and sb.product_id in (select id from page)
      and app.can_access_branch(p_business, sb.branch_id)
    group by sb.product_id
  )
  select jsonb_build_object(
    'total', (select count(*) from matched),
    'items', coalesce(jsonb_agg(jsonb_build_object(
        'id', pg.id, 'sku', pg.sku, 'name_en', pg.name_en, 'name_ar', pg.name_ar,
        'category_id', pg.category_id, 'brand_id', pg.brand_id, 'unit_id', pg.unit_id,
        'selling_price', app.money_text(pg.selling_price), 'wholesale_price', app.money_text(pg.wholesale_price),
        'purchase_price', case when v_costs then app.money_text(pg.purchase_price, 4) end,
        'price_includes_vat', pg.price_includes_vat, 'tax_code', pg.tax_code,
        'min_stock', app.money_text(pg.min_stock), 'has_variants', pg.has_variants, 'track_stock', pg.track_stock,
        'open_price', pg.open_price,
        'is_active', pg.is_active, 'image_path', pg.image_path, 'version', pg.version,
        'on_hand', app.money_text(coalesce(st.on_hand, 0)),
        'barcodes', coalesce((select jsonb_agg(c.code order by c.created_at) from public.product_codes c
                              where c.business_id = p_business and c.product_id = pg.id and c.kind = 'barcode'
                                and c.variant_id is null), '[]'::jsonb)
      ) order by pg.exact desc, pg.name_en, pg.id), '[]'::jsonb))
  into v_result
  from page pg left join stock st on st.product_id = pg.id;
  return v_result;
end
$$;

create or replace function public.get_product(p_product uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_p     public.products%rowtype;
  v_costs boolean;
begin
  select * into v_p from public.products where id = p_product;
  if not found or not app.has_permission(v_p.business_id, 'product.read') then
    perform app.raise_app_error('product_not_found');
  end if;
  v_costs := app.has_permission(v_p.business_id, 'product.write');

  return jsonb_build_object(
    'id', v_p.id, 'business_id', v_p.business_id, 'sku', v_p.sku, 'name_en', v_p.name_en, 'name_ar', v_p.name_ar,
    'category_id', v_p.category_id, 'brand_id', v_p.brand_id, 'unit_id', v_p.unit_id, 'description', v_p.description,
    'purchase_price', case when v_costs then app.money_text(v_p.purchase_price, 4) end,
    'selling_price', app.money_text(v_p.selling_price), 'wholesale_price', app.money_text(v_p.wholesale_price),
    'price_includes_vat', v_p.price_includes_vat, 'tax_code', v_p.tax_code, 'min_stock', app.money_text(v_p.min_stock),
    'warranty_months', v_p.warranty_months, 'warranty_notes', v_p.warranty_notes, 'image_path', v_p.image_path,
    'has_variants', v_p.has_variants, 'track_stock', v_p.track_stock, 'open_price', v_p.open_price, 'is_active', v_p.is_active, 'version', v_p.version,
    'has_movements', exists (select 1 from public.inventory_movements m where m.product_id = v_p.id),
    'barcodes', coalesce((select jsonb_agg(c.code order by c.created_at) from public.product_codes c
                          where c.business_id = v_p.business_id and c.product_id = v_p.id and c.kind = 'barcode'
                            and c.variant_id is null), '[]'::jsonb),
    'variants', coalesce((select jsonb_agg(jsonb_build_object(
        'id', v.id, 'sku', v.sku, 'name_en', v.name_en, 'name_ar', v.name_ar, 'attributes', v.attributes,
        'purchase_price', case when v_costs then app.money_text(v.purchase_price, 4) end,
        'selling_price', app.money_text(v.selling_price), 'wholesale_price', app.money_text(v.wholesale_price),
        'is_active', v.is_active,
        'barcodes', coalesce((select jsonb_agg(c.code order by c.created_at) from public.product_codes c
                              where c.business_id = v_p.business_id and c.variant_id = v.id and c.kind = 'barcode'), '[]'::jsonb)
      ) order by v.created_at, v.sku) from public.product_variants v where v.product_id = v_p.id), '[]'::jsonb),
    'stock', coalesce((select jsonb_agg(jsonb_build_object(
        'branch_id', sb.branch_id, 'variant_id', sb.variant_id, 'on_hand', app.money_text(sb.on_hand)))
      from public.stock_balances sb
      where sb.product_id = v_p.id and app.can_access_branch(v_p.business_id, sb.branch_id)), '[]'::jsonb)
  );
end
$$;

create or replace function app.resolve_sale_lines(p_business uuid, p_branch uuid, p_date date, p_lines jsonb, p_proforma uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_vat_reg  boolean;
  v_can_disc boolean := app.has_permission(p_business, 'sale.discount');
  v_line     jsonb;
  v_no       int := 0;
  v_p        public.products%rowtype;
  v_v        public.product_variants%rowtype;
  v_variant  uuid;
  v_qty      numeric;
  v_price    numeric;
  v_catalog  numeric;
  v_disc     numeric;
  v_decimal  boolean;
  v_code     text;
  v_rate     numeric;
  v_cost     numeric;
  v_out      jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    perform app.raise_app_error('lines_required');
  end if;
  if jsonb_array_length(p_lines) > 500 then
    perform app.raise_app_error('invalid_lines');
  end if;
  select vat_registered into v_vat_reg from public.businesses where id = p_business;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_no := v_no + 1;
    v_variant := nullif(v_line ->> 'variant_id', '')::uuid;
    perform app.validate_line_item(p_business, (v_line ->> 'product_id')::uuid, v_variant);
    select * into v_p from public.products where id = (v_line ->> 'product_id')::uuid;
    v_v := null;
    if v_variant is not null then
      select * into v_v from public.product_variants where id = v_variant;
    end if;
    if not v_p.is_active or (v_variant is not null and not v_v.is_active) then
      perform app.raise_app_error('product_inactive', v_p.sku);
    end if;

    v_qty := nullif(v_line ->> 'quantity', '')::numeric;
    if v_qty is null or v_qty <= 0 or v_qty <> round(v_qty, 3) then
      perform app.raise_app_error('invalid_quantity', 'line ' || v_no);
    end if;
    select allows_decimal into v_decimal from public.units where id = v_p.unit_id;
    if not v_decimal and v_qty <> trunc(v_qty) then
      perform app.raise_app_error('quantity_not_whole', coalesce(v_v.sku, v_p.sku));
    end if;

    v_catalog := coalesce(v_v.selling_price, v_p.selling_price);
    v_price := coalesce(nullif(v_line ->> 'unit_price', '')::numeric, v_catalog);
    -- Open-price items (services, recharge cards): the price is entered at the sale and must be above zero.
    if v_p.open_price then
      if nullif(v_line ->> 'unit_price', '') is null or v_price <= 0 then
        perform app.raise_app_error('price_required', coalesce(v_v.sku, v_p.sku));
      end if;
      v_catalog := v_price;
    end if;
    v_disc := coalesce(nullif(v_line ->> 'discount', '')::numeric, 0);
    if v_price < 0 or v_disc < 0 or v_price <> round(v_price, 3) or v_disc <> round(v_disc, 3) then
      perform app.raise_app_error('invalid_price', 'line ' || v_no);
    end if;
    if (v_price <> v_catalog or v_disc > 0) and not v_can_disc then
      -- Converting a proforma keeps the prices approved when it was saved.
      if p_proforma is null or not exists (
          select 1 from public.proforma_items pi
           where pi.proforma_id = p_proforma and pi.product_id = v_p.id
             and pi.variant_key = coalesce(v_variant, '00000000-0000-0000-0000-000000000000'::uuid)
             and pi.unit_price = v_price and pi.line_discount >= v_disc) then
        perform app.raise_app_error('discount_not_allowed', coalesce(v_v.sku, v_p.sku));
      end if;
    end if;

    if v_vat_reg then
      v_code := v_p.tax_code;
      v_rate := app.tax_rate(p_business, v_code, p_date);
      if v_rate is null then
        perform app.raise_app_error('invalid_tax_code', v_code);
      end if;
    else
      v_code := 'NONE';
      v_rate := 0;
    end if;

    select nullif(sb.avg_cost, 0) into v_cost from public.stock_balances sb
     where sb.business_id = p_business and sb.branch_id = p_branch and sb.product_id = v_p.id
       and sb.variant_key = coalesce(v_variant, '00000000-0000-0000-0000-000000000000'::uuid);
    v_cost := coalesce(v_cost, nullif(v_v.purchase_price, 0), v_p.purchase_price, 0);

    v_out := v_out || jsonb_build_object(
      'product_id', v_p.id,
      'variant_id', v_variant,
      'sku', coalesce(v_v.sku, v_p.sku),
      'name_en', v_p.name_en || coalesce(' — ' || v_v.name_en, ''),
      'name_ar', v_p.name_ar || coalesce(' — ' || coalesce(v_v.name_ar, v_v.name_en), ''),
      'qty', v_qty,
      'price', v_price,
      'catalog_price', v_catalog,
      'discount', v_disc,
      'rate', v_rate,
      'inclusive', v_p.price_includes_vat,
      'tax_code', v_code,
      'unit_cost', v_cost);
  end loop;
  return v_out;
end
$$;

-- Document settings: logo, A4 design (template, accent colour, terms) and logo on receipts.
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
    elsif v_key in ('invoice_template', 'invoice_accent', 'invoice_terms_en', 'invoice_terms_ar', 'receipt_show_logo') then
      if not (app.can_write(p_business, 'settings.print') or app.can_write(p_business, 'business.settings')) then
        perform app.raise_app_error('forbidden');
      end if;
    elsif v_key in ('require_cash_session', 'logo_path') then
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
    if v_key in ('receipt_show_sku', 'require_cash_session') and jsonb_typeof(v_val) <> 'boolean' then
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
    if v_key = 'receipt_show_logo' and jsonb_typeof(v_val) <> 'boolean' then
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

-- Branding files (<business>/branding/...) need business.settings; other folders keep product.write.
create function app.can_write_asset(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case when (string_to_array(p_name, '/'))[2] = 'branding'
              then app.can_write(app.try_uuid((string_to_array(p_name, '/'))[1]), 'business.settings')
              else app.can_write(app.try_uuid((string_to_array(p_name, '/'))[1]), 'product.write') end
$$;
revoke all on function app.can_write_asset(text) from public, anon;
grant execute on function app.can_write_asset(text) to authenticated;

do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'storage') then
    raise notice 'storage schema not present; skipping policy update';
    return;
  end if;
  execute 'drop policy if exists business_assets_insert on storage.objects';
  execute 'drop policy if exists business_assets_update on storage.objects';
  execute 'drop policy if exists business_assets_delete on storage.objects';
  execute $p$
    create policy business_assets_insert on storage.objects for insert to authenticated
      with check (bucket_id = 'business-assets' and app.can_write_asset(name))
  $p$;
  execute $p$
    create policy business_assets_update on storage.objects for update to authenticated
      using (bucket_id = 'business-assets' and app.can_write_asset(name))
      with check (bucket_id = 'business-assets' and app.can_write_asset(name))
  $p$;
  execute $p$
    create policy business_assets_delete on storage.objects for delete to authenticated
      using (bucket_id = 'business-assets' and app.can_write_asset(name))
  $p$;
end
$$;
