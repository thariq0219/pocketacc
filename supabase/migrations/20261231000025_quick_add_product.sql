-- Quick add from the sales screen: when a scanned or typed item is not in the catalog, staff
-- who sell may create it with a name and price and sell it straight away. The product code is
-- made from the name; stock is tracked from zero (selling it shows as a negative-stock
-- discrepancy for the owner to review, the same as any item sold before it was received).

insert into public.permissions (code, category, description) values
  ('product.quick_add', 'catalog', 'Add a new item from the sales screen');

insert into public.role_permissions (role_id, permission_code)
select r.id, 'product.quick_add' from public.roles r
 where r.business_id is null and r.code in ('owner', 'manager', 'cashier');

-- quick_add_product(p) → {id, sku}
--   {business_id, name_en, name_ar?, selling_price, barcode?}
create function public.quick_add_product(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid := nullif(p ->> 'business_id', '')::uuid;
  v_name     text := btrim(coalesce(p ->> 'name_en', ''));
  v_name_ar  text := nullif(btrim(coalesce(p ->> 'name_ar', '')), '');
  v_price    numeric := nullif(p ->> 'selling_price', '')::numeric;
  v_barcode  text := nullif(btrim(coalesce(p ->> 'barcode', '')), '');
  v_unit     uuid;
  v_id       uuid;
  v_sku      text;
begin
  if not (app.can_write(v_business, 'product.quick_add') or app.can_write(v_business, 'product.write')) then
    perform app.raise_app_error('forbidden');
  end if;
  if length(v_name) < 1 or length(v_name) > 200 or (v_name_ar is not null and length(v_name_ar) > 200) then
    perform app.raise_app_error('name_required');
  end if;
  if v_price is null or v_price < 0 or v_price <> round(v_price, 3) then
    perform app.raise_app_error('invalid_price');
  end if;
  select id into v_unit from public.units where code = 'pcs' and business_id is null;

  insert into public.products
    (business_id, name_en, name_ar, sku, unit_id, selling_price, price_includes_vat, tax_code, created_by, updated_by)
  values
    (v_business, v_name, v_name_ar, '', v_unit, v_price, true, 'STD', auth.uid(), auth.uid())
  returning id, sku into v_id, v_sku;
  if v_barcode is not null then
    perform app.replace_barcodes(v_business, v_id, null, jsonb_build_array(v_barcode));
  end if;

  perform app.audit(v_business, 'product.quick_added', 'product', v_id::text,
                    jsonb_build_object('name', v_name, 'price', app.money_text(v_price), 'barcode', v_barcode));
  return jsonb_build_object('id', v_id, 'sku', v_sku);
end
$$;
revoke all on function public.quick_add_product(jsonb) from public, anon;
grant execute on function public.quick_add_product(jsonb) to authenticated;
