-- Phase 3: catalog (units, categories, brands, products, variants, codes, price history).
-- Design: docs/DATABASE_SCHEMA.md §4. Writes go through RPCs (save_product etc.) so that a
-- product, its variants and its codes change atomically. Reads: RLS-protected tables + RPCs.

create extension if not exists pg_trgm with schema extensions;

-- ---------------------------------------------------------------------------
-- Document numbering helper (used by purchases, adjustments; later invoices)
-- Rules: docs/TAX_INVOICING.md §4.1. Server-side numbers only (online documents).
-- ---------------------------------------------------------------------------
create function app.next_document_number(p_business uuid, p_doc_type text, p_branch uuid, p_date date)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_set    public.numbering_settings%rowtype;
  v_scope  text;
  v_period text;
  v_seq    bigint;
  v_branch text;
  v_out    text;
  v_width  int;
begin
  select * into v_set from public.numbering_settings where business_id = p_business and doc_type = p_doc_type;
  if not found then
    perform app.raise_app_error('numbering_not_configured', p_doc_type);
  end if;

  v_scope := case when v_set.scope = 'branch' then p_branch::text else '*' end;
  v_period := case v_set.reset when 'yearly' then to_char(p_date, 'YYYY')
                               when 'monthly' then to_char(p_date, 'YYYY-MM') else '*' end;

  insert into public.document_sequences (business_id, doc_type, scope_key, period, next_value)
  values (p_business, p_doc_type, v_scope, v_period, v_set.start_value)
  on conflict do nothing;

  update public.document_sequences
     set next_value = next_value + 1
   where business_id = p_business and doc_type = p_doc_type and scope_key = v_scope and period = v_period
  returning next_value - 1 into v_seq;

  select code into v_branch from public.branches where id = p_branch and business_id = p_business;

  v_width := coalesce((regexp_match(v_set.template, '\{SEQ:(\d+)\}'))[1]::int, 1);
  v_out := v_set.template;
  v_out := replace(v_out, '{YYYY}', to_char(p_date, 'YYYY'));
  v_out := replace(v_out, '{YY}', to_char(p_date, 'YY'));
  v_out := replace(v_out, '{MM}', to_char(p_date, 'MM'));
  v_out := replace(v_out, '{BRANCH}', coalesce(v_branch, ''));
  v_out := replace(v_out, '{DEVICE}', '');
  v_out := regexp_replace(v_out, '\{SEQ(:\d+)?\}', lpad(v_seq::text, greatest(v_width, length(v_seq::text)), '0'));
  return v_out;
end
$$;

-- Business-local "today" (Asia/Muscat by default)
create function app.business_today(p_business uuid)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select (now() at time zone coalesce((select timezone from public.businesses where id = p_business), 'UTC'))::date
$$;

-- VAT rate for a tax code at a date (configurable per business; never hardcoded)
create function app.tax_rate(p_business uuid, p_code text, p_date date)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select t.rate from public.tax_configurations t
  where t.business_id = p_business and t.code = p_code
    and t.effective_from <= p_date and (t.effective_to is null or t.effective_to > p_date)
  order by t.effective_from desc
  limit 1
$$;

-- ---------------------------------------------------------------------------
-- units (system units have business_id null)
-- ---------------------------------------------------------------------------
create table public.units (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid references public.businesses (id),
  code           text not null check (code ~ '^[a-z0-9_]{1,12}$'),
  name_en        text not null check (length(name_en) between 1 and 40),
  name_ar        text not null check (length(name_ar) between 1 and 40),
  allows_decimal boolean not null default false,
  is_active      boolean not null default true,
  unique nulls not distinct (business_id, code)
);

insert into public.units (business_id, code, name_en, name_ar, allows_decimal) values
  (null, 'pcs',  'Piece',  'قطعة', false),
  (null, 'box',  'Box',    'علبة', false),
  (null, 'pack', 'Pack',   'حزمة', false),
  (null, 'set',  'Set',    'طقم',  false),
  (null, 'pair', 'Pair',   'زوج',  false),
  (null, 'kg',   'Kilogram', 'كيلوغرام', true),
  (null, 'g',    'Gram',   'غرام', true),
  (null, 'l',    'Litre',  'لتر',  true),
  (null, 'm',    'Metre',  'متر',  true);

-- ---------------------------------------------------------------------------
-- categories (tree) and brands
-- ---------------------------------------------------------------------------
create table public.categories (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id),
  parent_id   uuid,
  name_en     text not null check (length(btrim(name_en)) between 1 and 80),
  name_ar     text check (name_ar is null or length(name_ar) <= 80),
  sort_order  int not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, parent_id) references public.categories (business_id, id),
  check (parent_id is null or parent_id <> id)
);
create unique index categories_name_unique on public.categories
  (business_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(btrim(name_en)));
create trigger categories_touch before update on public.categories for each row execute function app.touch_updated_at();

create table public.brands (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id),
  name        text not null check (length(btrim(name)) between 1 and 80),
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (business_id, id)
);
create unique index brands_name_unique on public.brands (business_id, lower(btrim(name)));

-- ---------------------------------------------------------------------------
-- products
-- ---------------------------------------------------------------------------
create table public.products (
  id                 uuid primary key default gen_random_uuid(),
  business_id        uuid not null references public.businesses (id),
  name_en            text not null check (length(btrim(name_en)) between 1 and 200),
  name_ar            text check (name_ar is null or length(name_ar) <= 200),
  sku                text not null check (sku ~ '^[A-Za-z0-9._/-]{1,40}$'),
  category_id        uuid,
  brand_id           uuid,
  unit_id            uuid not null references public.units (id),
  description        text check (description is null or length(description) <= 2000),
  purchase_price     numeric(14,4) not null default 0 check (purchase_price >= 0),
  selling_price      numeric(14,3) not null default 0 check (selling_price >= 0),
  wholesale_price    numeric(14,3) check (wholesale_price is null or wholesale_price >= 0),
  price_includes_vat boolean not null default true,
  tax_code           text not null default 'STD',
  min_stock          numeric(14,3) not null default 0 check (min_stock >= 0),
  warranty_months    int check (warranty_months is null or warranty_months between 0 and 240),
  warranty_notes     text check (warranty_notes is null or length(warranty_notes) <= 500),
  image_path         text,
  has_variants       boolean not null default false,
  track_stock        boolean not null default true,
  is_active          boolean not null default true,
  version            int not null default 1,
  created_at         timestamptz not null default now(),
  created_by         uuid references auth.users (id),
  updated_at         timestamptz not null default now(),
  updated_by         uuid references auth.users (id),
  search_text        text generated always as (lower(name_en || ' ' || coalesce(name_ar, '') || ' ' || sku)) stored,
  unique (business_id, id),
  foreign key (business_id, category_id) references public.categories (business_id, id),
  foreign key (business_id, brand_id) references public.brands (business_id, id)
);
create unique index products_sku_unique on public.products (business_id, upper(sku));
create index products_list_idx on public.products (business_id, is_active, name_en);
create index products_category_idx on public.products (business_id, category_id);
create index products_search_trgm on public.products using gin (search_text extensions.gin_trgm_ops);
create trigger products_touch before update on public.products for each row execute function app.touch_updated_at();

create table public.product_variants (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null,
  product_id      uuid not null,
  sku             text not null check (sku ~ '^[A-Za-z0-9._/-]{1,40}$'),
  name_en         text not null check (length(btrim(name_en)) between 1 and 100),   -- e.g. "128GB Black"
  name_ar         text check (name_ar is null or length(name_ar) <= 100),
  attributes      jsonb not null default '{}'::jsonb check (jsonb_typeof(attributes) = 'object'),
  purchase_price  numeric(14,4) not null default 0 check (purchase_price >= 0),
  selling_price   numeric(14,3) check (selling_price is null or selling_price >= 0),   -- null = product price
  wholesale_price numeric(14,3) check (wholesale_price is null or wholesale_price >= 0),
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, product_id) references public.products (business_id, id)
);
create unique index product_variants_sku_unique on public.product_variants (business_id, upper(sku));
create index product_variants_product_idx on public.product_variants (business_id, product_id);
create trigger product_variants_touch before update on public.product_variants for each row execute function app.touch_updated_at();

-- One registry for every SKU and barcode of a business: duplicates are impossible across
-- products and variants. kind 'sku' rows are maintained by triggers; 'barcode' rows by save_product.
create table public.product_codes (
  business_id uuid not null,
  kind        text not null check (kind in ('sku', 'barcode')),
  code        text not null check (length(code) between 1 and 40),
  product_id  uuid not null,
  variant_id  uuid,
  created_at  timestamptz not null default now(),
  primary key (business_id, kind, code),
  foreign key (business_id, product_id) references public.products (business_id, id) on delete cascade,
  foreign key (business_id, variant_id) references public.product_variants (business_id, id) on delete cascade
);
create index product_codes_item_idx on public.product_codes (business_id, product_id, variant_id);

create function app.sync_sku_code()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product uuid;
  v_variant uuid;
begin
  -- IF, not CASE: plpgsql resolves every NEW field named in an expression
  if tg_table_name = 'products' then
    v_product := new.id;
  else
    v_product := new.product_id;
    v_variant := new.id;
  end if;
  if tg_op = 'UPDATE' and upper(old.sku) = upper(new.sku) then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    delete from public.product_codes
     where business_id = new.business_id and kind = 'sku' and code = upper(old.sku);
  end if;
  begin
    insert into public.product_codes (business_id, kind, code, product_id, variant_id)
    values (new.business_id, 'sku', upper(new.sku), v_product, v_variant);
  exception when unique_violation then
    perform app.raise_app_error('duplicate_sku', 'SKU ' || new.sku || ' is already used');
  end;
  return new;
end
$$;

create trigger products_sku_code after insert or update of sku on public.products
  for each row execute function app.sync_sku_code();
create trigger product_variants_sku_code after insert or update of sku on public.product_variants
  for each row execute function app.sync_sku_code();

-- Unit must be a system unit or the business's own; tax code must exist for the business.
create function app.check_product_refs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.units u where u.id = new.unit_id
                 and (u.business_id is null or u.business_id = new.business_id)) then
    perform app.raise_app_error('invalid_unit');
  end if;
  if not exists (select 1 from public.tax_configurations t
                 where t.business_id = new.business_id and t.code = new.tax_code) then
    perform app.raise_app_error('invalid_tax_code');
  end if;
  return new;
end
$$;
create trigger products_refs before insert or update of unit_id, tax_code on public.products
  for each row execute function app.check_product_refs();

-- ---------------------------------------------------------------------------
-- Price history (= product history for prices); written by trigger
-- ---------------------------------------------------------------------------
create table public.product_price_history (
  id          bigint generated always as identity primary key,
  business_id uuid not null,
  product_id  uuid not null,
  variant_id  uuid,
  field       text not null check (field in ('selling_price', 'wholesale_price', 'purchase_price')),
  old_value   numeric(14,4),
  new_value   numeric(14,4),
  changed_by  uuid,
  changed_at  timestamptz not null default now(),
  foreign key (business_id, product_id) references public.products (business_id, id)
);
create index product_price_history_item_idx on public.product_price_history (business_id, product_id, changed_at desc);

create function app.log_price_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product uuid;
  v_variant uuid;
begin
  -- IF, not CASE: plpgsql resolves every NEW field named in an expression
  if tg_table_name = 'products' then
    v_product := new.id;
  else
    v_product := new.product_id;
    v_variant := new.id;
  end if;
  if new.selling_price is distinct from old.selling_price then
    insert into public.product_price_history (business_id, product_id, variant_id, field, old_value, new_value, changed_by)
    values (new.business_id, v_product, v_variant, 'selling_price', old.selling_price, new.selling_price, auth.uid());
  end if;
  if new.wholesale_price is distinct from old.wholesale_price then
    insert into public.product_price_history (business_id, product_id, variant_id, field, old_value, new_value, changed_by)
    values (new.business_id, v_product, v_variant, 'wholesale_price', old.wholesale_price, new.wholesale_price, auth.uid());
  end if;
  if new.purchase_price is distinct from old.purchase_price then
    insert into public.product_price_history (business_id, product_id, variant_id, field, old_value, new_value, changed_by)
    values (new.business_id, v_product, v_variant, 'purchase_price', old.purchase_price, new.purchase_price, auth.uid());
  end if;
  return new;
end
$$;
create trigger products_price_history after update of selling_price, wholesale_price, purchase_price on public.products
  for each row execute function app.log_price_change();
create trigger product_variants_price_history after update of selling_price, wholesale_price, purchase_price
  on public.product_variants for each row execute function app.log_price_change();

-- ---------------------------------------------------------------------------
-- RLS + grants. Cost columns (purchase_price) are NOT granted: costs are read through
-- get_product / search_products, which return them only to users with product.write.
-- ---------------------------------------------------------------------------
alter table public.units enable row level security;
alter table public.categories enable row level security;
alter table public.brands enable row level security;
alter table public.products enable row level security;
alter table public.product_variants enable row level security;
alter table public.product_codes enable row level security;
alter table public.product_price_history enable row level security;

revoke all on public.units, public.categories, public.brands, public.products, public.product_variants,
  public.product_codes, public.product_price_history from anon, authenticated;

grant select on public.units, public.categories, public.brands, public.product_codes to authenticated;
grant select (id, business_id, name_en, name_ar, sku, category_id, brand_id, unit_id, description, selling_price,
              wholesale_price, price_includes_vat, tax_code, min_stock, warranty_months, warranty_notes, image_path,
              has_variants, track_stock, is_active, version, created_at, updated_at)
  on public.products to authenticated;
grant select (id, business_id, product_id, sku, name_en, name_ar, attributes, selling_price, wholesale_price,
              is_active, created_at, updated_at)
  on public.product_variants to authenticated;
grant select on public.product_price_history to authenticated;

-- categories & brands: simple masters, written directly (RLS-checked)
grant insert (business_id, parent_id, name_en, name_ar, sort_order, is_active) on public.categories to authenticated;
grant update (parent_id, name_en, name_ar, sort_order, is_active) on public.categories to authenticated;
grant insert (business_id, name, is_active) on public.brands to authenticated;
grant update (name, is_active) on public.brands to authenticated;
grant insert (business_id, code, name_en, name_ar, allows_decimal) on public.units to authenticated;
grant update (name_en, name_ar, allows_decimal, is_active) on public.units to authenticated;

create policy units_select on public.units for select to authenticated
  using (business_id is null or app.is_member(business_id));
create policy units_insert on public.units for insert to authenticated
  with check (business_id is not null and app.can_write(business_id, 'product.write'));
create policy units_update on public.units for update to authenticated
  using (business_id is not null and app.has_permission(business_id, 'product.write'))
  with check (app.can_write(business_id, 'product.write'));

create policy categories_select on public.categories for select to authenticated using (app.is_member(business_id));
create policy categories_insert on public.categories for insert to authenticated
  with check (app.can_write(business_id, 'product.write'));
create policy categories_update on public.categories for update to authenticated
  using (app.has_permission(business_id, 'product.write')) with check (app.can_write(business_id, 'product.write'));

create policy brands_select on public.brands for select to authenticated using (app.is_member(business_id));
create policy brands_insert on public.brands for insert to authenticated
  with check (app.can_write(business_id, 'product.write'));
create policy brands_update on public.brands for update to authenticated
  using (app.has_permission(business_id, 'product.write')) with check (app.can_write(business_id, 'product.write'));

create policy products_select on public.products for select to authenticated using (app.is_member(business_id));
create policy product_variants_select on public.product_variants for select to authenticated using (app.is_member(business_id));
create policy product_codes_select on public.product_codes for select to authenticated using (app.is_member(business_id));
create policy product_price_history_select on public.product_price_history for select to authenticated
  using (app.has_permission(business_id, 'product.write'));

grant execute on function app.business_today(uuid), app.tax_rate(uuid, text, date) to authenticated, service_role;
