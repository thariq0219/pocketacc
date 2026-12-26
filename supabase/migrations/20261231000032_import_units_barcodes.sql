-- Product import:
-- - a unit is found by its code or its English name ("pcs", "Piece", "Bag"); a unit the business
--   does not have yet is created for it (whole quantities; it can be edited later).
-- - a barcode Excel turned into scientific notation (6.29E+12, digits lost) is refused with its
--   own message instead of a generic invalid barcode.

create or replace function public.import_products(p jsonb)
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
  v_uname    text;
  v_ucode    text;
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
      -- SKU is optional: a blank one is made from the name (app.default_sku).
      if coalesce(btrim(v_row ->> 'name_en'), '') = '' then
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
      v_uname := coalesce(nullif(btrim(v_row ->> 'unit'), ''), 'pcs');
      select id into v_unit from public.units
       where (lower(code) = lower(v_uname) or lower(name_en) = lower(v_uname))
         and (business_id = v_business or business_id is null) and is_active
       order by business_id nulls last, (lower(code) = lower(v_uname)) desc limit 1;
      if v_unit is null then
        if length(v_uname) > 40 then
          perform app.raise_app_error('invalid_unit', v_uname);
        end if;
        v_ucode := left(btrim(regexp_replace(lower(v_uname), '[^a-z0-9]+', '_', 'g'), '_'), 12);
        if v_ucode = '' then
          v_ucode := 'u_' || left(md5(v_uname), 8);
        end if;
        insert into public.units (business_id, code, name_en, name_ar, allows_decimal)
        values (v_business, v_ucode, v_uname, v_uname, false)
        on conflict do nothing;
        select id into v_unit from public.units where business_id = v_business and code = v_ucode;
        if v_unit is null then
          perform app.raise_app_error('invalid_unit', v_uname);
        end if;
      end if;
      if btrim(coalesce(v_row ->> 'barcode', '')) ~* '^[0-9]+([.,][0-9]+)?e\+?[0-9]+$' then
        perform app.raise_app_error('barcode_scientific', v_row ->> 'barcode');
      end if;

      select * into v_existing from public.products
       where business_id = v_business and upper(sku) = upper(btrim(v_row ->> 'sku'))
         and coalesce(btrim(v_row ->> 'sku'), '') <> '';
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
