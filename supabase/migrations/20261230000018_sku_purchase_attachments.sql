-- Phase 4f: SKUs made from the product name, and supplier invoice copies on purchases.

-- ---------------------------------------------------------------------------
-- SKU from the name. Shops in Oman rarely keep product codes, so a blank SKU is filled in from
-- the English name ("USB-C cable 1 m" -> "USB-C-CABLE-1-M"), made unique with -2, -3 ...
-- A variant's code is its product's code plus the variant name. Editing with a blank SKU keeps
-- the current one.
-- ---------------------------------------------------------------------------
create function app.next_sku(p_business uuid, p_base text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_base text;
  v_try  text;
  v_n    int := 1;
begin
  v_base := upper(regexp_replace(coalesce(p_base, ''), '[^A-Za-z0-9]+', '-', 'g'));
  v_base := btrim(left(btrim(v_base, '-'), 30), '-');
  if v_base = '' then
    v_base := 'ITEM';   -- e.g. a name written only in Arabic
  end if;
  v_try := v_base;
  while exists (select 1 from public.product_codes c
                 where c.business_id = p_business and c.kind = 'sku' and c.code = v_try) loop
    v_n := v_n + 1;
    v_try := v_base || '-' || v_n::text;
  end loop;
  return v_try;
end
$$;
revoke all on function app.next_sku(uuid, text) from public, anon;

create function app.default_sku()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_parent text;
begin
  if new.sku is not null and btrim(new.sku) <> '' then
    new.sku := btrim(new.sku);
    return new;
  end if;
  if tg_op = 'UPDATE' then
    new.sku := old.sku;
    return new;
  end if;
  -- IF, not CASE: plpgsql resolves every NEW field named in an expression
  if tg_table_name = 'products' then
    new.sku := app.next_sku(new.business_id, new.name_en);
  else
    select p.sku into v_parent from public.products p where p.id = new.product_id;
    new.sku := app.next_sku(new.business_id, coalesce(v_parent, '') || '-' || coalesce(new.name_en, ''));
  end if;
  return new;
end
$$;
revoke all on function app.default_sku() from public, anon;

create trigger products_default_sku before insert or update of sku on public.products
  for each row execute function app.default_sku();
create trigger product_variants_default_sku before insert or update of sku on public.product_variants
  for each row execute function app.default_sku();

-- Import: SKU becomes optional (rows without one are always created).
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
      select id into v_unit from public.units
       where code = lower(coalesce(nullif(btrim(v_row ->> 'unit'), ''), 'pcs'))
         and (business_id = v_business or business_id is null)
       order by business_id nulls last limit 1;
      if v_unit is null then
        perform app.raise_app_error('invalid_unit', v_row ->> 'unit');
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

-- ---------------------------------------------------------------------------
-- Supplier invoice copies (proof of purchase). Files live in Storage under
-- "<business>/purchases/<purchase>/<file>"; this table lists them. Only purchasing staff can see
-- or add them; a copy can be removed while the purchase is still a draft.
-- ---------------------------------------------------------------------------
create table public.purchase_attachments (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id),
  purchase_id uuid not null,
  path        text not null unique,
  file_name   text not null check (length(file_name) between 1 and 120),
  mime_type   text not null check (mime_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  size_bytes  int not null check (size_bytes between 1 and 5242880),
  uploaded_by uuid references auth.users (id),
  created_at  timestamptz not null default now(),
  foreign key (business_id, purchase_id) references public.purchases (business_id, id) on delete cascade
);
create index purchase_attachments_purchase_idx on public.purchase_attachments (business_id, purchase_id, created_at);

alter table public.purchase_attachments enable row level security;
create policy purchase_attachments_select on public.purchase_attachments for select to authenticated
  using (app.has_permission(business_id, 'purchase.receive') or app.has_permission(business_id, 'purchase.write'));
grant select on public.purchase_attachments to authenticated;

create function public.add_purchase_attachment(
  p_purchase uuid, p_path text, p_file_name text, p_mime_type text, p_size_bytes int
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_p  public.purchases%rowtype;
  v_id uuid;
begin
  select * into v_p from public.purchases where id = p_purchase;
  if not found then
    perform app.raise_app_error('not_found');
  end if;
  if not (app.can_write(v_p.business_id, 'purchase.write') or app.can_write(v_p.business_id, 'purchase.receive')) then
    perform app.raise_app_error('forbidden');
  end if;
  if v_p.status = 'cancelled' then
    perform app.raise_app_error('purchase_cancelled');
  end if;
  if p_path is null
     or p_path !~ ('^' || v_p.business_id::text || '/purchases/' || v_p.id::text || '/[A-Za-z0-9._-]{1,80}$') then
    perform app.raise_app_error('invalid_attachment_path');
  end if;
  if p_mime_type is null or p_mime_type not in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp') then
    perform app.raise_app_error('invalid_attachment_type');
  end if;
  if p_size_bytes is null or p_size_bytes < 1 or p_size_bytes > 5242880 then
    perform app.raise_app_error('attachment_too_large');
  end if;
  if (select count(*) from public.purchase_attachments a where a.purchase_id = v_p.id) >= 10 then
    perform app.raise_app_error('too_many_attachments');
  end if;

  insert into public.purchase_attachments (business_id, purchase_id, path, file_name, mime_type, size_bytes, uploaded_by)
  values (v_p.business_id, v_p.id, p_path, left(btrim(coalesce(nullif(btrim(p_file_name), ''), 'invoice')), 120),
          p_mime_type, p_size_bytes, auth.uid())
  returning id into v_id;
  perform app.audit(v_p.business_id, 'purchase.attachment_added', 'purchase', v_p.id::text,
                    jsonb_build_object('attachment_id', v_id, 'file_name', p_file_name));
  return jsonb_build_object('id', v_id, 'path', p_path);
end
$$;
revoke all on function public.add_purchase_attachment(uuid, text, text, text, int) from public, anon;
grant execute on function public.add_purchase_attachment(uuid, text, text, text, int) to authenticated;

-- Returns the Storage path so the app can delete the file as well.
create function public.delete_purchase_attachment(p_attachment uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_a      public.purchase_attachments%rowtype;
  v_status text;
begin
  select * into v_a from public.purchase_attachments where id = p_attachment;
  if not found then
    perform app.raise_app_error('not_found');
  end if;
  if not (app.can_write(v_a.business_id, 'purchase.write') or app.can_write(v_a.business_id, 'purchase.receive')) then
    perform app.raise_app_error('forbidden');
  end if;
  select status into v_status from public.purchases where id = v_a.purchase_id;
  if v_status <> 'draft' then
    perform app.raise_app_error('purchase_not_draft');   -- proof of a posted purchase is kept
  end if;
  delete from public.purchase_attachments where id = v_a.id;
  perform app.audit(v_a.business_id, 'purchase.attachment_deleted', 'purchase', v_a.purchase_id::text,
                    jsonb_build_object('attachment_id', v_a.id, 'file_name', v_a.file_name));
  return v_a.path;
end
$$;
revoke all on function public.delete_purchase_attachment(uuid) from public, anon;
grant execute on function public.delete_purchase_attachment(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Storage: purchase files need purchasing permission to read or write; PDFs are accepted and
-- the size limit becomes 5 MB (phone photos of paper invoices).
-- ---------------------------------------------------------------------------
create or replace function app.can_write_asset(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case (string_to_array(p_name, '/'))[2]
           when 'branding' then app.can_write(app.try_uuid((string_to_array(p_name, '/'))[1]), 'business.settings')
           when 'purchases' then app.can_write(app.try_uuid((string_to_array(p_name, '/'))[1]), 'purchase.write')
                              or app.can_write(app.try_uuid((string_to_array(p_name, '/'))[1]), 'purchase.receive')
           else app.can_write(app.try_uuid((string_to_array(p_name, '/'))[1]), 'product.write') end
$$;

create function app.can_read_asset(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case when (string_to_array(p_name, '/'))[2] = 'purchases'
              then app.has_permission(app.try_uuid((string_to_array(p_name, '/'))[1]), 'purchase.write')
                or app.has_permission(app.try_uuid((string_to_array(p_name, '/'))[1]), 'purchase.receive')
              else app.is_member(app.try_uuid((string_to_array(p_name, '/'))[1])) end
$$;
revoke all on function app.can_read_asset(text) from public, anon;
grant execute on function app.can_read_asset(text) to authenticated;

do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'storage') then
    raise notice 'storage schema not present; skipping storage update';
    return;
  end if;
  update storage.buckets
     set file_size_limit = 5242880,
         allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp', 'application/pdf']
   where id = 'business-assets';
  execute 'drop policy if exists business_assets_select on storage.objects';
  execute $p$
    create policy business_assets_select on storage.objects for select to authenticated
      using (bucket_id = 'business-assets' and app.can_read_asset(name))
  $p$;
end
$$;
