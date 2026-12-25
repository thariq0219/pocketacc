-- Phase 3: catalog RPCs (save/search/get product, barcodes, bulk prices, import) and stock reports.
-- Costs (purchase_price, avg_cost, valuation) are returned only to users with product.write
-- (catalog) or report.inventory (reports). Money is returned as text so the client never
-- parses it into a binary float.

create function app.money_text(p numeric, p_scale int default 3)
returns text
language sql
immutable
set search_path = ''
as $$ select case when p is null then null else round(p, p_scale)::text end $$;

-- EAN-13 check digit for a 12-digit body
create function app.ean13_check_digit(p_body text)
returns int
language sql
immutable
set search_path = ''
as $$
  select (10 - (sum(substr(p_body, i, 1)::int * case when i % 2 = 0 then 3 else 1 end) % 10)::int) % 10
  from generate_series(1, 12) i
$$;

create function app.is_valid_barcode(p text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p ~ '^[0-9A-Z._/-]{4,40}$'
    and (length(p) <> 13 or p !~ '^[0-9]{13}$' or app.ean13_check_digit(left(p, 12)) = right(p, 1)::int)
$$;

-- ---------------------------------------------------------------------------
-- save_product: product + variants + barcodes in one transaction with optimistic locking.
-- ---------------------------------------------------------------------------
create function app.replace_barcodes(p_business uuid, p_product uuid, p_variant uuid, p_codes jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text;
begin
  delete from public.product_codes
   where business_id = p_business and kind = 'barcode' and product_id = p_product
     and variant_id is not distinct from p_variant;
  if p_codes is null or jsonb_typeof(p_codes) <> 'array' then
    return;
  end if;
  if jsonb_array_length(p_codes) > 20 then
    perform app.raise_app_error('too_many_barcodes');
  end if;
  for v_code in select distinct upper(btrim(x)) from jsonb_array_elements_text(p_codes) x where btrim(x) <> '' loop
    if not app.is_valid_barcode(v_code) then
      perform app.raise_app_error('invalid_barcode', v_code);
    end if;
    begin
      insert into public.product_codes (business_id, kind, code, product_id, variant_id)
      values (p_business, 'barcode', v_code, p_product, p_variant);
    exception when unique_violation then
      perform app.raise_app_error('duplicate_barcode', 'Barcode ' || v_code || ' is already used');
    end;
  end loop;
end
$$;

create function public.save_product(p jsonb)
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
  v_keep       uuid[] := '{}';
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
         has_variants, track_stock, is_active, created_by, updated_by)
      values
        (v_business, btrim(p ->> 'name_en'), nullif(btrim(p ->> 'name_ar'), ''), btrim(p ->> 'sku'),
         nullif(p ->> 'category_id', '')::uuid, nullif(p ->> 'brand_id', '')::uuid, (p ->> 'unit_id')::uuid,
         nullif(btrim(p ->> 'description'), ''), coalesce((p ->> 'purchase_price')::numeric, 0),
         coalesce((p ->> 'selling_price')::numeric, 0), nullif(p ->> 'wholesale_price', '')::numeric,
         coalesce((p ->> 'price_includes_vat')::boolean, true), coalesce(nullif(p ->> 'tax_code', ''), 'STD'),
         coalesce((p ->> 'min_stock')::numeric, 0), nullif(p ->> 'warranty_months', '')::int,
         nullif(btrim(p ->> 'warranty_notes'), ''), v_image, v_has_var,
         coalesce((p ->> 'track_stock')::boolean, true), coalesce((p ->> 'is_active')::boolean, true),
         auth.uid(), auth.uid())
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
        is_active = coalesce((p ->> 'is_active')::boolean, true), version = version + 1, updated_by = auth.uid()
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

-- Internal EAN-13 for in-store use (GS1 prefix 2xx is reserved for restricted/in-store numbering).
create function public.generate_barcode(p_business uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_seq  bigint;
  v_body text;
  v_code text;
begin
  if not app.can_write(p_business, 'product.write') then
    perform app.raise_app_error('forbidden');
  end if;
  loop
    insert into public.document_sequences (business_id, doc_type, scope_key, period, next_value)
    values (p_business, 'barcode', '*', '*', 2)
    on conflict (business_id, doc_type, scope_key, period) do update set next_value = public.document_sequences.next_value + 1
    returning next_value - 1 into v_seq;
    if v_seq > 99999999999 then
      perform app.raise_app_error('barcode_range_exhausted');
    end if;
    v_body := '2' || lpad(v_seq::text, 11, '0');
    v_code := v_body || app.ean13_check_digit(v_body)::text;
    exit when not exists (select 1 from public.product_codes where business_id = p_business and code = v_code);
  end loop;
  return v_code;
end
$$;

-- ---------------------------------------------------------------------------
-- search_products / get_product
-- ---------------------------------------------------------------------------
create function public.search_products(
  p_business uuid, p_query text default null, p_category uuid default null, p_brand uuid default null,
  p_status text default 'active', p_limit int default 50, p_offset int default 0)
returns jsonb
language plpgsql
stable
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

create function public.get_product(p_product uuid)
returns jsonb
language plpgsql
stable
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
    'has_variants', v_p.has_variants, 'track_stock', v_p.track_stock, 'is_active', v_p.is_active, 'version', v_p.version,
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

-- Exact lookup by barcode or SKU (scanner input)
create function public.lookup_code(p_business uuid, p_code text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('product_id', c.product_id, 'variant_id', c.variant_id, 'kind', c.kind)
  from public.product_codes c
  where c.business_id = p_business and c.code = upper(btrim(p_code)) and app.has_permission(p_business, 'product.read')
  order by c.kind   -- 'barcode' before 'sku'
  limit 1
$$;

-- ---------------------------------------------------------------------------
-- bulk_update_prices
-- ---------------------------------------------------------------------------
create function public.bulk_update_prices(p jsonb)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid := (p ->> 'business_id')::uuid;
  v_field    text := p ->> 'field';
  v_mode     text := p ->> 'mode';
  v_value    numeric := (p ->> 'value')::numeric;
  v_ids      uuid[] := case when jsonb_typeof(p -> 'product_ids') = 'array'
                            then array(select jsonb_array_elements_text(p -> 'product_ids')::uuid) end;
  v_category uuid := nullif(p ->> 'category_id', '')::uuid;
  v_count    int;
begin
  if not app.can_write(v_business, 'price.bulk_update') then
    perform app.raise_app_error('forbidden');
  end if;
  if v_field not in ('selling_price', 'wholesale_price') or v_mode not in ('set', 'percent', 'amount') or v_value is null
     or (v_mode = 'set' and v_value < 0) or (v_mode = 'percent' and v_value < -100) then
    perform app.raise_app_error('invalid_bulk_update');
  end if;
  if v_ids is null and v_category is null then
    perform app.raise_app_error('selection_required');
  end if;

  with target as (
    select pr.id, case v_field when 'selling_price' then pr.selling_price else pr.wholesale_price end as cur
    from public.products pr
    where pr.business_id = v_business
      and (v_ids is null or pr.id = any (v_ids))
      and (v_category is null or pr.category_id = v_category)
  ), calc as (
    select id, greatest(round(case v_mode
             when 'set' then v_value
             when 'percent' then cur * (1 + v_value / 100)
             else cur + v_value end, 3), 0) as new_price
    from target where v_mode = 'set' or cur is not null
  )
  update public.products pr
     set selling_price = case when v_field = 'selling_price' then c.new_price else pr.selling_price end,
         wholesale_price = case when v_field = 'wholesale_price' then c.new_price else pr.wholesale_price end,
         version = version + 1, updated_by = auth.uid()
    from calc c where pr.id = c.id;
  get diagnostics v_count = row_count;

  perform app.audit(v_business, 'price.bulk_update', 'product', null,
                    jsonb_build_object('field', v_field, 'mode', v_mode, 'value', v_value, 'count', v_count));
  return v_count;
end
$$;

-- ---------------------------------------------------------------------------
-- import_products: batched upsert by SKU with per-row errors (the client sends ≤ 500 rows/call).
-- ---------------------------------------------------------------------------
create function public.import_products(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid := (p ->> 'business_id')::uuid;
  v_update   boolean := coalesce((p ->> 'update_existing')::boolean, false);
  v_row      jsonb;
  v_i        int := 0;
  v_created  int := 0;
  v_updated  int := 0;
  v_errors   jsonb := '[]'::jsonb;
  v_existing public.products%rowtype;
  v_cat      uuid;
  v_brand    uuid;
  v_unit     uuid;
  v_payload  jsonb;
  v_msg      text;
begin
  if not app.can_write(v_business, 'product.import') or not app.has_permission(v_business, 'product.write') then
    perform app.raise_app_error('forbidden');
  end if;
  if jsonb_typeof(p -> 'rows') <> 'array' or jsonb_array_length(p -> 'rows') > 500 then
    perform app.raise_app_error('invalid_rows', 'At most 500 rows per call');
  end if;

  for v_row in select * from jsonb_array_elements(p -> 'rows') loop
    v_i := v_i + 1;
    begin
      if coalesce(btrim(v_row ->> 'sku'), '') = '' or coalesce(btrim(v_row ->> 'name_en'), '') = '' then
        perform app.raise_app_error('sku_and_name_required');
      end if;

      v_cat := null;
      if nullif(btrim(v_row ->> 'category'), '') is not null then
        select id into v_cat from public.categories
         where business_id = v_business and parent_id is null and lower(name_en) = lower(btrim(v_row ->> 'category'));
        if v_cat is null then
          insert into public.categories (business_id, name_en) values (v_business, btrim(v_row ->> 'category'))
          returning id into v_cat;
        end if;
      end if;
      v_brand := null;
      if nullif(btrim(v_row ->> 'brand'), '') is not null then
        select id into v_brand from public.brands
         where business_id = v_business and lower(name) = lower(btrim(v_row ->> 'brand'));
        if v_brand is null then
          insert into public.brands (business_id, name) values (v_business, btrim(v_row ->> 'brand'))
          returning id into v_brand;
        end if;
      end if;
      select id into v_unit from public.units
       where code = lower(coalesce(nullif(btrim(v_row ->> 'unit'), ''), 'pcs'))
         and (business_id = v_business or business_id is null)
       order by business_id nulls last limit 1;
      if v_unit is null then
        perform app.raise_app_error('invalid_unit', v_row ->> 'unit');
      end if;

      select * into v_existing from public.products
       where business_id = v_business and upper(sku) = upper(btrim(v_row ->> 'sku'));
      if v_existing.id is not null and not v_update then
        perform app.raise_app_error('duplicate_sku');
      end if;
      if v_existing.has_variants then
        perform app.raise_app_error('variant_product_not_importable');
      end if;

      v_payload := jsonb_strip_nulls(jsonb_build_object(
        'business_id', v_business, 'id', v_existing.id, 'version', v_existing.version,
        'sku', coalesce(v_existing.sku, btrim(v_row ->> 'sku')), 'name_en', v_row ->> 'name_en', 'name_ar', v_row ->> 'name_ar',
        'category_id', coalesce(v_cat, v_existing.category_id), 'brand_id', coalesce(v_brand, v_existing.brand_id),
        'unit_id', v_unit, 'description', coalesce(v_row ->> 'description', v_existing.description),
        'purchase_price', nullif(v_row ->> 'purchase_price', ''),
        'selling_price', coalesce(nullif(v_row ->> 'selling_price', ''), v_existing.selling_price::text),
        'wholesale_price', coalesce(nullif(v_row ->> 'wholesale_price', ''), v_existing.wholesale_price::text),
        'price_includes_vat', coalesce(v_row ->> 'price_includes_vat', v_existing.price_includes_vat::text),
        'tax_code', coalesce(nullif(upper(v_row ->> 'tax_code'), ''), v_existing.tax_code),
        'min_stock', coalesce(nullif(v_row ->> 'min_stock', ''), v_existing.min_stock::text),
        'warranty_months', coalesce(nullif(v_row ->> 'warranty_months', ''), v_existing.warranty_months::text),
        'image_path', v_existing.image_path,
        'track_stock', coalesce(v_existing.track_stock, true), 'is_active', coalesce(v_existing.is_active, true)));
      if nullif(btrim(v_row ->> 'barcode'), '') is not null then
        v_payload := v_payload || jsonb_build_object('barcodes', jsonb_build_array(btrim(v_row ->> 'barcode')));
      elsif v_existing.id is not null then
        v_payload := v_payload || jsonb_build_object('barcodes', coalesce((select jsonb_agg(c.code) from public.product_codes c
          where c.product_id = v_existing.id and c.kind = 'barcode' and c.variant_id is null), '[]'::jsonb));
      end if;

      perform public.save_product(v_payload);
      if v_existing.id is null then v_created := v_created + 1; else v_updated := v_updated + 1; end if;
    exception when others then
      v_msg := sqlerrm;
      v_errors := v_errors || jsonb_build_object('row', v_i, 'sku', v_row ->> 'sku',
        'error', case when v_msg like 'app_error:%' then split_part(substr(v_msg, 11), ' ', 1) else 'invalid_row' end,
        'detail', v_msg);
    end;
    v_existing := null;
  end loop;

  return jsonb_build_object('created', v_created, 'updated', v_updated, 'errors', v_errors);
end
$$;

-- ---------------------------------------------------------------------------
-- Reports
-- ---------------------------------------------------------------------------
create function public.stock_report(
  p_business uuid, p_branch uuid default null, p_query text default null, p_filter text default 'all',
  p_category uuid default null, p_limit int default 100, p_offset int default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_costs  boolean := app.has_permission(p_business, 'report.inventory');
  v_q      text := nullif(lower(btrim(p_query)), '');
  v_result jsonb;
begin
  if not app.has_permission(p_business, 'product.read') then
    perform app.raise_app_error('forbidden');
  end if;
  if p_branch is not null and not app.can_access_branch(p_business, p_branch) then
    perform app.raise_app_error('forbidden');
  end if;
  p_limit := least(greatest(coalesce(p_limit, 100), 1), 500);
  p_offset := greatest(coalesce(p_offset, 0), 0);

  with items as (
    select pr.id product_id, v.id variant_id, coalesce(v.sku, pr.sku) sku, pr.name_en, pr.name_ar,
           v.name_en variant_name_en, v.name_ar variant_name_ar, pr.min_stock, pr.category_id
    from public.products pr
    left join public.product_variants v on v.product_id = pr.id and v.is_active
    where pr.business_id = p_business and pr.track_stock and pr.is_active
      and (pr.has_variants = (v.id is not null))
      and (p_category is null or pr.category_id = p_category)
      and (v_q is null or pr.search_text like '%' || v_q || '%' or lower(coalesce(v.sku, '')) like '%' || v_q || '%')
  ), bal as (
    select sb.product_id, sb.variant_id, sum(sb.on_hand) on_hand,
           sum(sb.on_hand * sb.avg_cost) filter (where sb.on_hand > 0) value
    from public.stock_balances sb
    where sb.business_id = p_business
      and (p_branch is null or sb.branch_id = p_branch)
      and app.can_access_branch(p_business, sb.branch_id)
    group by sb.product_id, sb.variant_id
  ), rows as (
    select i.*, coalesce(b.on_hand, 0) on_hand, coalesce(b.value, 0) value
    from items i left join bal b on b.product_id = i.product_id and b.variant_id is not distinct from i.variant_id
  ), filtered as (
    select * from rows
    where p_filter = 'all'
       or (p_filter = 'low' and on_hand > 0 and on_hand <= min_stock)
       or (p_filter = 'out' and on_hand = 0)
       or (p_filter = 'negative' and on_hand < 0)
  ), page as (
    select * from filtered order by name_en, variant_name_en nulls first, sku limit p_limit offset p_offset
  )
  select jsonb_build_object(
    'total', (select count(*) from filtered),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'product_id', product_id, 'variant_id', variant_id, 'sku', sku, 'name_en', name_en, 'name_ar', name_ar,
        'variant_name_en', variant_name_en, 'variant_name_ar', variant_name_ar,
        'on_hand', app.money_text(on_hand), 'min_stock', app.money_text(min_stock),
        'value', case when v_costs then app.money_text(value) end
      ) order by name_en, variant_name_en nulls first, sku) from page), '[]'::jsonb))
  into v_result;
  return v_result;
end
$$;

create function public.stock_valuation(p_business uuid, p_branch uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not app.has_permission(p_business, 'report.inventory') then
    perform app.raise_app_error('forbidden');
  end if;
  if p_branch is not null and not app.can_access_branch(p_business, p_branch) then
    perform app.raise_app_error('forbidden');
  end if;
  with bal as (
    select sb.product_id, sb.variant_key, sum(sb.on_hand) on_hand,
           sum(sb.on_hand * sb.avg_cost) filter (where sb.on_hand > 0) value
    from public.stock_balances sb
    where sb.business_id = p_business and (p_branch is null or sb.branch_id = p_branch)
      and app.can_access_branch(p_business, sb.branch_id)
    group by sb.product_id, sb.variant_key
  )
  select jsonb_build_object(
    'items_in_stock', count(*) filter (where b.on_hand > 0),
    'total_quantity', app.money_text(coalesce(sum(b.on_hand) filter (where b.on_hand > 0), 0)),
    'total_value', app.money_text(coalesce(sum(b.value), 0)),
    'low_count', count(*) filter (where b.on_hand > 0 and b.on_hand <= pr.min_stock),
    'negative_count', count(*) filter (where b.on_hand < 0),
    'open_discrepancies', (select count(*) from public.stock_discrepancies d
                            where d.business_id = p_business and d.resolved_at is null
                              and (p_branch is null or d.branch_id = p_branch)))
  into v_result
  from bal b join public.products pr on pr.id = b.product_id;
  return v_result;
end
$$;

create function public.item_movements(
  p_product uuid, p_variant uuid default null, p_branch uuid default null, p_limit int default 100, p_offset int default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_business uuid;
  v_result   jsonb;
begin
  select business_id into v_business from public.products where id = p_product;
  if v_business is null or not app.has_permission(v_business, 'report.inventory') then
    perform app.raise_app_error('forbidden');
  end if;
  p_limit := least(greatest(coalesce(p_limit, 100), 1), 500);
  p_offset := greatest(coalesce(p_offset, 0), 0);

  with mv as (
    select m.*, sum(m.quantity) over (partition by m.branch_id order by m.server_received_at, m.id) balance_after
    from public.inventory_movements m
    where m.product_id = p_product and m.variant_id is not distinct from p_variant
      and (p_branch is null or m.branch_id = p_branch)
      and app.can_access_branch(v_business, m.branch_id)
  ), page as (
    select * from mv order by server_received_at desc, id desc limit p_limit offset p_offset
  )
  select jsonb_build_object(
    'total', (select count(*) from mv),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', pg.id, 'branch_id', pg.branch_id, 'type', pg.movement_type, 'quantity', app.money_text(pg.quantity),
        'unit_cost', app.money_text(pg.unit_cost, 4), 'balance_after', app.money_text(pg.balance_after),
        'ref_table', pg.ref_table, 'ref_id', pg.ref_id, 'reason', pg.reason, 'at', pg.server_received_at,
        'user_id', pg.user_id,
        'ref_number', case pg.ref_table
           when 'stock_adjustments' then (select a.number from public.stock_adjustments a where a.id = pg.ref_id)
           when 'purchases' then (select pu.number from public.purchases pu where pu.id = pg.ref_id)
           when 'purchase_returns' then (select r.number from public.purchase_returns r where r.id = pg.ref_id)
         end
      ) order by pg.server_received_at desc, pg.id desc) from page pg), '[]'::jsonb))
  into v_result;
  return v_result;
end
$$;

revoke execute on function
  public.save_product(jsonb), public.generate_barcode(uuid), public.search_products(uuid, text, uuid, uuid, text, int, int),
  public.get_product(uuid), public.lookup_code(uuid, text), public.bulk_update_prices(jsonb), public.import_products(jsonb),
  public.stock_report(uuid, uuid, text, text, uuid, int, int), public.stock_valuation(uuid, uuid),
  public.item_movements(uuid, uuid, uuid, int, int)
from public, anon;
grant execute on function
  public.save_product(jsonb), public.generate_barcode(uuid), public.search_products(uuid, text, uuid, uuid, text, int, int),
  public.get_product(uuid), public.lookup_code(uuid, text), public.bulk_update_prices(jsonb), public.import_products(jsonb),
  public.stock_report(uuid, uuid, text, text, uuid, int, int), public.stock_valuation(uuid, uuid),
  public.item_movements(uuid, uuid, uuid, int, int)
to authenticated;
