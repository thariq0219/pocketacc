-- Phase 4: POS and sales (online). Customers, cash sessions, sales (tax invoices / receipts),
-- credit notes (voids), payments, proformas and the server-side tax engine.
-- Design: docs/DATABASE_SCHEMA.md §5, docs/TAX_INVOICING.md §3–§5.
--
-- Rules:
--   * The server re-prices every cart (app.price_cart). The TypeScript engine
--     (apps/web/src/domain/pricing.ts) runs the same fixture cases, so the two agree to the baisa.
--   * Finalized sales, their lines and payments are immutable. A void is a full credit note
--     plus a status flag on the original, set only inside void_sale.
--   * Catalog prices apply unless the user holds sale.discount (or converts a proforma
--     whose prices were approved when the proforma was saved).
--   * Unit cost at the time of sale is snapshotted for profit reports and is not granted to API users.

-- ---------------------------------------------------------------------------
-- Customers
-- ---------------------------------------------------------------------------
create table public.customers (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id),
  name        text not null check (length(btrim(name)) between 1 and 160),
  mobile      text check (mobile is null or app.is_valid_mobile(mobile)),
  email       text check (email is null or app.is_valid_email(email)),
  vat_number  text check (vat_number is null or vat_number ~ '^[0-9A-Za-z]{5,20}$'),
  address     jsonb not null default '{}'::jsonb check (jsonb_typeof(address) = 'object'),
  notes       text check (notes is null or length(notes) <= 1000),
  is_active   boolean not null default true,
  created_by  uuid references auth.users (id),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (business_id, id)
);
create unique index customers_mobile_unique on public.customers (business_id, mobile) where mobile is not null;
create index customers_name_trgm on public.customers using gin (lower(name) extensions.gin_trgm_ops);
create trigger customers_touch before update on public.customers for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Cash sessions: one open drawer per business / branch / user.
-- ---------------------------------------------------------------------------
create table public.cash_sessions (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses (id),
  branch_id     uuid not null,
  opened_by     uuid not null references auth.users (id),
  opened_at     timestamptz not null default now(),
  opening_float numeric(14,3) not null check (opening_float >= 0),
  closed_at     timestamptz,
  closed_by     uuid references auth.users (id),
  counted_cash  numeric(14,3) check (counted_cash is null or counted_cash >= 0),
  expected_cash numeric(14,3),
  variance      numeric(14,3),
  notes         text check (notes is null or length(notes) <= 500),
  unique (business_id, id),
  foreign key (business_id, branch_id) references public.branches (business_id, id),
  constraint closed_complete check ((closed_at is null) = (counted_cash is null)
                                    and (closed_at is null) = (expected_cash is null))
);
create unique index cash_sessions_one_open on public.cash_sessions (business_id, branch_id, opened_by)
  where closed_at is null;
create index cash_sessions_list_idx on public.cash_sessions (business_id, opened_at desc);

create function app.block_closed_session_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' or old.closed_at is not null then
    perform app.raise_app_error('immutable_record', 'Closed cash sessions cannot be changed');
  end if;
  return new;
end
$$;
create trigger cash_sessions_immutable before update or delete on public.cash_sessions
  for each row execute function app.block_closed_session_change();

-- ---------------------------------------------------------------------------
-- Proformas (quotations). Editable while draft / sent; converted once into a sale.
-- ---------------------------------------------------------------------------
create table public.proformas (
  id                uuid primary key default gen_random_uuid(),
  business_id       uuid not null references public.businesses (id),
  branch_id         uuid not null,
  number            text not null,
  status            text not null default 'draft' check (status in ('draft', 'sent', 'accepted', 'converted', 'cancelled')),
  customer_id       uuid,
  customer_snapshot jsonb,
  issue_date        date not null,
  valid_until       date,
  notes             text check (notes is null or length(notes) <= 1000),
  invoice_discount  numeric(14,3) not null default 0 check (invoice_discount >= 0),
  subtotal          numeric(14,3) not null default 0,
  discount_total    numeric(14,3) not null default 0,
  taxable_total     numeric(14,3) not null default 0,
  vat_total         numeric(14,3) not null default 0,
  grand_total       numeric(14,3) not null default 0,
  converted_sale_id uuid,
  version           int not null default 1,
  created_by        uuid references auth.users (id),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (business_id, id),
  unique (business_id, number),
  foreign key (business_id, branch_id) references public.branches (business_id, id),
  foreign key (business_id, customer_id) references public.customers (business_id, id),
  constraint valid_until_after_issue check (valid_until is null or valid_until >= issue_date),
  constraint converted_has_sale check ((status = 'converted') = (converted_sale_id is not null))
);
create unique index proformas_converted_once on public.proformas (converted_sale_id) where converted_sale_id is not null;
create index proformas_list_idx on public.proformas (business_id, issue_date desc);
create trigger proformas_touch before update on public.proformas for each row execute function app.touch_updated_at();

create table public.proforma_items (
  id                 uuid primary key default gen_random_uuid(),
  business_id        uuid not null,
  proforma_id        uuid not null,
  line_no            int not null,
  product_id         uuid not null,
  variant_id         uuid,
  variant_key        uuid generated always as (coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid)) stored,
  sku                text not null,
  name_en            text not null,
  name_ar            text,
  quantity           numeric(14,3) not null check (quantity > 0),
  unit_price         numeric(14,3) not null check (unit_price >= 0),
  price_includes_vat boolean not null,
  line_discount      numeric(14,3) not null default 0 check (line_discount >= 0),
  invoice_discount   numeric(14,3) not null default 0 check (invoice_discount >= 0),
  tax_code           text not null,
  tax_rate           numeric(6,3) not null,
  line_gross         numeric(14,3) not null,
  line_net           numeric(14,3) not null,
  line_vat           numeric(14,3) not null,
  line_total         numeric(14,3) not null,
  unique (proforma_id, line_no),
  constraint line_total_sum check (line_total = line_net + line_vat),
  foreign key (business_id, proforma_id) references public.proformas (business_id, id) on delete cascade,
  foreign key (business_id, product_id) references public.products (business_id, id),
  foreign key (business_id, variant_id) references public.product_variants (business_id, id)
);

-- ---------------------------------------------------------------------------
-- Sales: invoices and credit notes. Credit notes carry negative amounts and quantities.
-- ---------------------------------------------------------------------------
create table public.sales (
  id                  uuid primary key,                -- client-generated
  business_id         uuid not null references public.businesses (id),
  branch_id           uuid not null,
  cashier_id          uuid not null references auth.users (id),
  device_id           uuid,
  cash_session_id     uuid,
  idempotency_key     uuid not null,
  doc_type            text not null check (doc_type in ('invoice', 'credit_note')),
  invoice_number      text not null,
  original_sale_id    uuid,
  proforma_id         uuid,
  customer_id         uuid,
  customer_snapshot   jsonb,
  status              text not null default 'finalized' check (status in ('finalized', 'voided')),
  invoice_discount    numeric(14,3) not null default 0,
  subtotal            numeric(14,3) not null,
  discount_total      numeric(14,3) not null,
  taxable_total       numeric(14,3) not null,
  vat_total           numeric(14,3) not null,
  rounding_adjustment numeric(14,3) not null default 0,
  grand_total         numeric(14,3) not null,
  amount_paid         numeric(14,3) not null,
  balance_due         numeric(14,3) not null,
  payment_status      text not null check (payment_status in ('paid', 'partial', 'unpaid', 'refunded')),
  notes               text check (notes is null or length(notes) <= 500),
  business_date       date not null,
  totals_verified     boolean not null default false,
  voided_at           timestamptz,
  voided_by           uuid references auth.users (id),
  void_reason         text,
  hash                text,                            -- e-invoicing readiness (hash chain), unused for now
  prev_hash           text,
  qr_payload          text,
  device_created_at   timestamptz,
  server_received_at  timestamptz not null default now(),
  created_at          timestamptz not null default now(),
  unique (business_id, id),
  unique (business_id, idempotency_key),
  unique (business_id, doc_type, invoice_number),
  foreign key (business_id, branch_id) references public.branches (business_id, id),
  foreign key (business_id, cash_session_id) references public.cash_sessions (business_id, id),
  foreign key (business_id, original_sale_id) references public.sales (business_id, id),
  foreign key (business_id, proforma_id) references public.proformas (business_id, id),
  foreign key (business_id, customer_id) references public.customers (business_id, id),
  constraint grand_total_sum check (grand_total = taxable_total + vat_total + rounding_adjustment),
  constraint balance_sum check (balance_due = grand_total - amount_paid),
  constraint credit_note_has_original check ((doc_type = 'credit_note') = (original_sale_id is not null)),
  constraint credit_needs_customer check (doc_type <> 'invoice' or balance_due = 0 or customer_id is not null),
  constraint voided_complete check ((status = 'voided') = (voided_at is not null))
);
create unique index sales_proforma_once on public.sales (proforma_id) where proforma_id is not null;
create unique index sales_credit_note_once on public.sales (original_sale_id) where doc_type = 'credit_note';
create index sales_date_idx on public.sales (business_id, business_date desc, created_at desc);
create index sales_branch_date_idx on public.sales (business_id, branch_id, business_date);
create index sales_customer_idx on public.sales (business_id, customer_id) where customer_id is not null;
create index sales_cashier_idx on public.sales (business_id, cashier_id, business_date);
create index sales_session_idx on public.sales (cash_session_id) where cash_session_id is not null;

alter table public.proformas add foreign key (business_id, converted_sale_id) references public.sales (business_id, id);

create table public.sale_items (
  id                 uuid primary key default gen_random_uuid(),
  business_id        uuid not null,
  sale_id            uuid not null,
  line_no            int not null,
  product_id         uuid not null,
  variant_id         uuid,
  sku                text not null,
  name_en            text not null,
  name_ar            text,
  quantity           numeric(14,3) not null check (quantity <> 0),
  unit_price         numeric(14,3) not null check (unit_price >= 0),
  catalog_price      numeric(14,3) not null,
  price_includes_vat boolean not null,
  line_discount      numeric(14,3) not null default 0,
  invoice_discount   numeric(14,3) not null default 0,
  tax_code           text not null,
  tax_rate           numeric(6,3) not null,
  line_gross         numeric(14,3) not null,
  line_net           numeric(14,3) not null,
  line_vat           numeric(14,3) not null,
  line_total         numeric(14,3) not null,
  unit_cost_snapshot numeric(14,4) not null default 0,
  unique (sale_id, line_no),
  unique (business_id, id),
  constraint line_total_sum check (line_total = line_net + line_vat),
  foreign key (business_id, sale_id) references public.sales (business_id, id),
  foreign key (business_id, product_id) references public.products (business_id, id),
  foreign key (business_id, variant_id) references public.product_variants (business_id, id)
);
create index sale_items_product_idx on public.sale_items (business_id, product_id);

create table public.sale_payments (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null,
  sale_id         uuid not null,
  method          text not null check (method in ('cash', 'card', 'bank_transfer')),
  amount          numeric(14,3) not null check (amount <> 0),   -- negative = refund
  tendered        numeric(14,3) check (tendered is null or tendered >= 0),
  change_given    numeric(14,3) not null default 0 check (change_given >= 0),
  reference       text check (reference is null or length(reference) <= 80),
  cash_session_id uuid,
  received_by     uuid references auth.users (id),
  received_at     timestamptz not null default now(),
  foreign key (business_id, sale_id) references public.sales (business_id, id),
  foreign key (business_id, cash_session_id) references public.cash_sessions (business_id, id)
);
create index sale_payments_sale_idx on public.sale_payments (sale_id);
create index sale_payments_session_idx on public.sale_payments (cash_session_id) where cash_session_id is not null;

-- Sales are immutable; void_sale may only flip the status fields.
create function app.block_sale_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and current_setting('app.allow_sale_status', true) = 'on'
     and (to_jsonb(new) - '{status,voided_at,voided_by,void_reason}'::text[])
         = (to_jsonb(old) - '{status,voided_at,voided_by,void_reason}'::text[]) then
    return new;
  end if;
  perform app.raise_app_error('immutable_record', 'Finalized sales cannot be changed');
  return null;
end
$$;
create trigger sales_immutable before update or delete on public.sales
  for each row execute function app.block_sale_change();
create trigger sale_items_immutable before update or delete on public.sale_items
  for each row execute function app.block_mutation();
create trigger sale_payments_immutable before update or delete on public.sale_payments
  for each row execute function app.block_mutation();

-- ---------------------------------------------------------------------------
-- Tax engine. Lines: [{qty, price, discount, rate, inclusive}], all decimals as strings or numbers.
-- Returns {lines: [{gross, line_discount, invoice_discount, discount, net, vat, total}],
--          subtotal, discount_total, taxable_total, vat_total, grand_total} with 3-dp text values.
-- The invoice discount is split in whole baisa by largest remainder (ties: earlier line first),
-- using exact integer arithmetic.
-- ---------------------------------------------------------------------------
create function app.price_cart(p_lines jsonb, p_invoice_discount numeric default 0)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  n       int;
  i       int;
  v_line  jsonb;
  v_qty   numeric;
  v_price numeric;
  v_disc  numeric;
  v_gross numeric;
  v_rate  numeric;
  gross   numeric[] := '{}'::numeric[];
  disc    numeric[] := '{}'::numeric[];
  base    numeric[] := '{}'::numeric[];   -- baisa
  alloc   numeric[] := '{}'::numeric[];   -- baisa
  frac    numeric[] := '{}'::numeric[];
  v_total numeric := 0;
  v_inv   numeric := round(coalesce(p_invoice_discount, 0), 3);
  v_baisa numeric;
  v_rem   bigint;
  v_idx   int;
  v_a     numeric;
  v_after numeric;
  v_net   numeric;
  v_vat   numeric;
  v_tot   numeric;
  s_sub   numeric := 0;
  s_disc  numeric := 0;
  s_tax   numeric := 0;
  s_vat   numeric := 0;
  s_grand numeric := 0;
  v_out   jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_lines) is distinct from 'array' then
    perform app.raise_app_error('invalid_lines');
  end if;
  n := jsonb_array_length(p_lines);

  for i in 1 .. n loop
    v_line := p_lines -> (i - 1);
    v_qty := nullif(v_line ->> 'qty', '')::numeric;
    v_price := nullif(v_line ->> 'price', '')::numeric;
    v_disc := round(coalesce(nullif(v_line ->> 'discount', '')::numeric, 0), 3);
    if v_qty is null or v_qty <= 0 then
      perform app.raise_app_error('invalid_quantity', 'line ' || i);
    end if;
    if v_price is null or v_price < 0 or v_disc < 0 then
      perform app.raise_app_error('invalid_price', 'line ' || i);
    end if;
    v_gross := round(v_qty * v_price, 3);
    if v_disc > v_gross then
      perform app.raise_app_error('discount_exceeds_total', 'line ' || i);
    end if;
    gross := gross || v_gross;
    disc := disc || v_disc;
    base := base || ((v_gross - v_disc) * 1000);
    v_total := v_total + (v_gross - v_disc) * 1000;
  end loop;

  if v_inv < 0 then
    perform app.raise_app_error('invalid_price', 'invoice discount');
  end if;
  v_baisa := v_inv * 1000;
  if v_baisa > v_total then
    perform app.raise_app_error('discount_exceeds_total', 'invoice discount');
  end if;

  for i in 1 .. n loop
    if v_baisa = 0 then
      alloc := alloc || 0::numeric;
      frac := frac || 0::numeric;
    else
      alloc := alloc || div(v_baisa * base[i], v_total);
      frac := frac || mod(v_baisa * base[i], v_total);
    end if;
  end loop;
  if v_baisa > 0 then
    v_rem := (v_baisa - (select sum(x) from unnest(alloc) x))::bigint;
    for v_idx in select o.k::int from unnest(frac) with ordinality as o (f, k) order by o.f desc, o.k asc limit v_rem loop
      alloc[v_idx] := alloc[v_idx] + 1;
    end loop;
  end if;

  for i in 1 .. n loop
    v_line := p_lines -> (i - 1);
    v_rate := coalesce(nullif(v_line ->> 'rate', '')::numeric, 0);
    v_a := alloc[i] / 1000;
    v_after := gross[i] - disc[i] - v_a;
    if coalesce((v_line ->> 'inclusive')::boolean, false) then
      v_tot := v_after;
      v_net := round(v_after * 100 / (100 + v_rate), 3);
      v_vat := v_tot - v_net;
    else
      v_net := v_after;
      v_vat := round(v_net * v_rate / 100, 3);
      v_tot := v_net + v_vat;
    end if;
    s_sub := s_sub + gross[i];
    s_disc := s_disc + disc[i] + v_a;
    s_tax := s_tax + v_net;
    s_vat := s_vat + v_vat;
    s_grand := s_grand + v_tot;
    v_out := v_out || jsonb_build_object(
      'gross', app.money_text(gross[i]),
      'line_discount', app.money_text(disc[i]),
      'invoice_discount', app.money_text(v_a),
      'discount', app.money_text(disc[i] + v_a),
      'net', app.money_text(v_net),
      'vat', app.money_text(v_vat),
      'total', app.money_text(v_tot));
  end loop;

  return jsonb_build_object(
    'lines', v_out,
    'subtotal', app.money_text(s_sub),
    'discount_total', app.money_text(s_disc),
    'taxable_total', app.money_text(s_tax),
    'vat_total', app.money_text(s_vat),
    'grand_total', app.money_text(s_grand));
end
$$;

-- ---------------------------------------------------------------------------
-- Line resolver shared by sales and proformas: catalog data, permissions, tax.
-- Input lines: [{product_id, variant_id, quantity, unit_price?, discount?}]
-- Output lines add: sku, name_en, name_ar, qty, price, catalog_price, discount, rate,
-- inclusive, tax_code, unit_cost (ready for app.price_cart).
-- ---------------------------------------------------------------------------
create function app.resolve_sale_lines(p_business uuid, p_branch uuid, p_date date, p_lines jsonb, p_proforma uuid)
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

create function app.customer_snapshot(p_business uuid, p_customer uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v jsonb;
begin
  if p_customer is null then
    return null;
  end if;
  select jsonb_build_object('name', c.name, 'mobile', c.mobile, 'vat_number', c.vat_number, 'email', c.email)
    into v from public.customers c where c.id = p_customer and c.business_id = p_business and c.is_active;
  if v is null then
    perform app.raise_app_error('customer_not_found');
  end if;
  return v;
end
$$;

create function app.branch_ok(p_business uuid, p_branch uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.branches b where b.id = p_branch and b.business_id = p_business and b.is_active)
     or not app.can_access_branch(p_business, p_branch) then
    perform app.raise_app_error('branch_not_in_business');
  end if;
end
$$;

create function app.open_session_id(p_business uuid, p_branch uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select id from public.cash_sessions
   where business_id = p_business and branch_id = p_branch and opened_by = auth.uid() and closed_at is null
$$;

-- ---------------------------------------------------------------------------
-- Customers
-- ---------------------------------------------------------------------------
create function public.save_customer(p jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid := (p ->> 'business_id')::uuid;
  v_id       uuid := nullif(p ->> 'id', '')::uuid;
begin
  if not app.can_write(v_business, 'customer.write') then
    perform app.raise_app_error('forbidden');
  end if;
  begin
    if v_id is null then
      insert into public.customers (business_id, name, mobile, email, vat_number, address, notes, created_by)
      values (v_business, btrim(p ->> 'name'), nullif(btrim(p ->> 'mobile'), ''), nullif(lower(btrim(p ->> 'email')), ''),
              nullif(upper(btrim(p ->> 'vat_number')), ''), coalesce(p -> 'address', '{}'::jsonb),
              nullif(btrim(p ->> 'notes'), ''), auth.uid())
      returning id into v_id;
    else
      update public.customers
         set name = btrim(p ->> 'name'), mobile = nullif(btrim(p ->> 'mobile'), ''),
             email = nullif(lower(btrim(p ->> 'email')), ''), vat_number = nullif(upper(btrim(p ->> 'vat_number')), ''),
             address = coalesce(p -> 'address', address), notes = nullif(btrim(p ->> 'notes'), ''),
             is_active = coalesce((p ->> 'is_active')::boolean, is_active)
       where id = v_id and business_id = v_business;
      if not found then
        perform app.raise_app_error('customer_not_found');
      end if;
    end if;
  exception
    when unique_violation then
      perform app.raise_app_error('duplicate_mobile', 'A customer with this mobile number already exists');
    when check_violation or not_null_violation then
      perform app.raise_app_error('invalid_customer', sqlerrm);
  end;
  return v_id;
end
$$;

-- Balance owed per customer (credit sales minus credit notes). Payments against balances come later.
create function public.customer_balances(p_business uuid, p_customers uuid[] default null)
returns table (customer_id uuid, balance text, invoices int)
language sql
stable
security definer
set search_path = ''
as $$
  select s.customer_id, app.money_text(sum(s.balance_due)), count(*) filter (where s.doc_type = 'invoice')::int
    from public.sales s
   where s.business_id = p_business and s.customer_id is not null
     and (p_customers is null or s.customer_id = any (p_customers))
     and (app.has_permission(p_business, 'sale.view_all') or app.has_permission(p_business, 'customer.write'))
   group by s.customer_id
$$;

-- ---------------------------------------------------------------------------
-- Cash sessions
-- ---------------------------------------------------------------------------
create function public.open_cash_session(p_business uuid, p_branch uuid, p_opening_float numeric)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not app.can_write(p_business, 'sale.create') then
    perform app.raise_app_error('forbidden');
  end if;
  perform app.branch_ok(p_business, p_branch);
  if p_opening_float is null or p_opening_float < 0 or p_opening_float <> round(p_opening_float, 3) then
    perform app.raise_app_error('invalid_amount');
  end if;
  begin
    insert into public.cash_sessions (business_id, branch_id, opened_by, opening_float)
    values (p_business, p_branch, auth.uid(), p_opening_float)
    returning id into v_id;
  exception when unique_violation then
    perform app.raise_app_error('cash_session_already_open');
  end;
  perform app.audit(p_business, 'cash_session.opened', 'cash_session', v_id::text,
                    jsonb_build_object('opening_float', app.money_text(p_opening_float)));
  return v_id;
end
$$;

create function public.cash_session_summary(p_session uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cs  public.cash_sessions%rowtype;
  v_pay record;
  v_sal record;
begin
  select * into v_cs from public.cash_sessions where id = p_session;
  if not found or not (
       (v_cs.opened_by = auth.uid() and app.has_permission(v_cs.business_id, 'sale.create'))
       or (app.has_permission(v_cs.business_id, 'sale.view_all') and app.can_access_branch(v_cs.business_id, v_cs.branch_id))) then
    perform app.raise_app_error('forbidden');
  end if;

  select coalesce(sum(amount) filter (where method = 'cash' and amount > 0), 0) as cash_in,
         coalesce(-sum(amount) filter (where method = 'cash' and amount < 0), 0) as cash_out,
         coalesce(sum(amount) filter (where method = 'card'), 0) as card,
         coalesce(sum(amount) filter (where method = 'bank_transfer'), 0) as bank
    into v_pay
    from public.sale_payments where cash_session_id = p_session;

  select count(*) filter (where doc_type = 'invoice') as invoices,
         count(*) filter (where doc_type = 'credit_note') as credit_notes,
         coalesce(sum(grand_total), 0) as net_sales,
         coalesce(sum(balance_due) filter (where doc_type = 'invoice'), 0) as on_credit
    into v_sal
    from public.sales where cash_session_id = p_session;

  return jsonb_build_object(
    'id', v_cs.id,
    'branch_id', v_cs.branch_id,
    'opened_by', v_cs.opened_by,
    'opened_at', v_cs.opened_at,
    'closed_at', v_cs.closed_at,
    'opening_float', app.money_text(v_cs.opening_float),
    'cash_sales', app.money_text(v_pay.cash_in),
    'cash_refunds', app.money_text(v_pay.cash_out),
    'card', app.money_text(v_pay.card),
    'bank_transfer', app.money_text(v_pay.bank),
    'invoices', v_sal.invoices,
    'credit_notes', v_sal.credit_notes,
    'net_sales', app.money_text(v_sal.net_sales),
    'on_credit', app.money_text(v_sal.on_credit),
    'expected_cash', app.money_text(v_cs.opening_float + v_pay.cash_in - v_pay.cash_out),
    'counted_cash', app.money_text(v_cs.counted_cash),
    'variance', app.money_text(v_cs.variance));
end
$$;

create function public.close_cash_session(p_session uuid, p_counted numeric, p_notes text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cs       public.cash_sessions%rowtype;
  v_summary  jsonb;
  v_expected numeric;
begin
  select * into v_cs from public.cash_sessions where id = p_session for update;
  if not found or not (
       (v_cs.opened_by = auth.uid() and app.can_write(v_cs.business_id, 'sale.create'))
       or (app.can_write(v_cs.business_id, 'sale.view_all') and app.can_access_branch(v_cs.business_id, v_cs.branch_id))) then
    perform app.raise_app_error('forbidden');
  end if;
  if v_cs.closed_at is not null then
    perform app.raise_app_error('cash_session_closed');
  end if;
  if p_counted is null or p_counted < 0 or p_counted <> round(p_counted, 3) then
    perform app.raise_app_error('invalid_amount');
  end if;
  v_summary := public.cash_session_summary(p_session);
  v_expected := (v_summary ->> 'expected_cash')::numeric;
  update public.cash_sessions
     set closed_at = now(), closed_by = auth.uid(), counted_cash = p_counted, expected_cash = v_expected,
         variance = p_counted - v_expected, notes = nullif(btrim(p_notes), '')
   where id = p_session;
  perform app.audit(v_cs.business_id, 'cash_session.closed', 'cash_session', p_session::text,
                    jsonb_build_object('expected', app.money_text(v_expected), 'counted', app.money_text(p_counted),
                                       'variance', app.money_text(p_counted - v_expected)));
  return public.cash_session_summary(p_session);
end
$$;

-- ---------------------------------------------------------------------------
-- create_sale(p): one atomic POS sale.
--   {id?, business_id, branch_id, idempotency_key, customer_id?, proforma_id?, invoice_discount?,
--    expected_total?, notes?, device_created_at?,
--    lines: [{product_id, variant_id?, quantity, unit_price?, discount?}],
--    payments: [{method: cash|card|bank_transfer, amount, tendered?, reference?}]}
-- Any unpaid balance is credit and needs a customer. Returns {id, invoice_number, grand_total, change, replayed}.
-- ---------------------------------------------------------------------------
create function public.create_sale(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business  uuid := (p ->> 'business_id')::uuid;
  v_branch    uuid := (p ->> 'branch_id')::uuid;
  v_key       uuid := nullif(p ->> 'idempotency_key', '')::uuid;
  v_id        uuid := coalesce(nullif(p ->> 'id', '')::uuid, gen_random_uuid());
  v_proforma  uuid := nullif(p ->> 'proforma_id', '')::uuid;
  v_customer  uuid := nullif(p ->> 'customer_id', '')::uuid;
  v_inv_disc  numeric := coalesce(nullif(p ->> 'invoice_discount', '')::numeric, 0);
  v_payments  jsonb := coalesce(p -> 'payments', '[]'::jsonb);
  v_date      date;
  v_existing  record;
  v_pf        public.proformas%rowtype;
  v_settings  jsonb;
  v_lines     jsonb;
  v_priced    jsonb;
  v_rl        jsonb;
  v_pl        jsonb;
  v_pay       jsonb;
  v_grand     numeric;
  v_paid      numeric := 0;
  v_amount    numeric;
  v_tendered  numeric;
  v_change    numeric := 0;
  v_has_cash  boolean := false;
  v_session   uuid;
  v_number    text;
  v_item      uuid;
  v_status    text;
  v_constraint text;
  i           int;
begin
  if not app.can_write(v_business, 'sale.create') then
    perform app.raise_app_error('forbidden');
  end if;
  if v_key is null then
    perform app.raise_app_error('idempotency_key_required');
  end if;
  select id, invoice_number, grand_total into v_existing
    from public.sales where business_id = v_business and idempotency_key = v_key;
  if found then
    return jsonb_build_object('id', v_existing.id, 'invoice_number', v_existing.invoice_number,
                              'grand_total', app.money_text(v_existing.grand_total), 'change', '0.000', 'replayed', true);
  end if;
  perform app.branch_ok(v_business, v_branch);
  v_date := app.business_today(v_business);
  select settings into v_settings from public.businesses where id = v_business;

  if v_proforma is not null then
    select * into v_pf from public.proformas where id = v_proforma and business_id = v_business for update;
    if not found then
      perform app.raise_app_error('proforma_not_found');
    end if;
    if v_pf.status = 'converted' then
      perform app.raise_app_error('proforma_already_converted');
    end if;
    if v_pf.status = 'cancelled' then
      perform app.raise_app_error('proforma_not_convertible');
    end if;
    v_customer := coalesce(v_customer, v_pf.customer_id);
  end if;

  if v_inv_disc < 0 or v_inv_disc <> round(v_inv_disc, 3) then
    perform app.raise_app_error('invalid_price', 'invoice discount');
  end if;
  if v_inv_disc > 0 and not app.has_permission(v_business, 'sale.discount')
     and not (v_proforma is not null and v_inv_disc <= v_pf.invoice_discount) then
    perform app.raise_app_error('discount_not_allowed');
  end if;

  v_lines := app.resolve_sale_lines(v_business, v_branch, v_date, p -> 'lines', v_proforma);
  v_priced := app.price_cart(v_lines, v_inv_disc);
  v_grand := (v_priced ->> 'grand_total')::numeric;
  if nullif(p ->> 'expected_total', '') is not null and (p ->> 'expected_total')::numeric <> v_grand then
    perform app.raise_app_error('totals_mismatch', app.money_text(v_grand));
  end if;

  if jsonb_typeof(v_payments) <> 'array' or jsonb_array_length(v_payments) > 10 then
    perform app.raise_app_error('invalid_payment');
  end if;
  for v_pay in select * from jsonb_array_elements(v_payments) loop
    if (v_pay ->> 'method') is null or (v_pay ->> 'method') not in ('cash', 'card', 'bank_transfer') then
      perform app.raise_app_error('invalid_payment_method');
    end if;
    v_amount := nullif(v_pay ->> 'amount', '')::numeric;
    if v_amount is null or v_amount <= 0 or v_amount <> round(v_amount, 3) then
      perform app.raise_app_error('invalid_payment');
    end if;
    if v_pay ->> 'method' = 'cash' then
      v_has_cash := true;
      v_tendered := coalesce(nullif(v_pay ->> 'tendered', '')::numeric, v_amount);
      if v_tendered < v_amount then
        perform app.raise_app_error('invalid_payment');
      end if;
    end if;
    v_paid := v_paid + v_amount;
  end loop;
  if v_paid > v_grand then
    perform app.raise_app_error('overpayment');
  end if;
  if v_paid < v_grand and v_customer is null then
    perform app.raise_app_error('credit_requires_customer');
  end if;

  v_session := app.open_session_id(v_business, v_branch);
  if v_has_cash and v_session is null and coalesce((v_settings ->> 'require_cash_session')::boolean, true) then
    perform app.raise_app_error('cash_session_required');
  end if;

  v_status := case when v_paid = v_grand then 'paid' when v_paid = 0 then 'unpaid' else 'partial' end;
  v_number := app.next_document_number(v_business, 'invoice', v_branch, v_date);

  begin
    insert into public.sales
      (id, business_id, branch_id, cashier_id, device_id, cash_session_id, idempotency_key, doc_type, invoice_number,
       proforma_id, customer_id, customer_snapshot, invoice_discount, subtotal, discount_total, taxable_total,
       vat_total, rounding_adjustment, grand_total, amount_paid, balance_due, payment_status, notes, business_date,
       totals_verified, device_created_at)
    values
      (v_id, v_business, v_branch, auth.uid(), nullif(p ->> 'device_id', '')::uuid, v_session, v_key, 'invoice', v_number,
       v_proforma, v_customer, app.customer_snapshot(v_business, v_customer), v_inv_disc,
       (v_priced ->> 'subtotal')::numeric, (v_priced ->> 'discount_total')::numeric,
       (v_priced ->> 'taxable_total')::numeric, (v_priced ->> 'vat_total')::numeric, 0, v_grand,
       v_paid, v_grand - v_paid, v_status, nullif(btrim(p ->> 'notes'), ''), v_date,
       nullif(p ->> 'expected_total', '') is not null, nullif(p ->> 'device_created_at', '')::timestamptz);
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'sales_proforma_once' then
      perform app.raise_app_error('proforma_already_converted');
    end if;
    perform app.raise_app_error('duplicate_sale', v_constraint);
  end;

  for i in 0 .. jsonb_array_length(v_lines) - 1 loop
    v_rl := v_lines -> i;
    v_pl := v_priced -> 'lines' -> i;
    insert into public.sale_items
      (business_id, sale_id, line_no, product_id, variant_id, sku, name_en, name_ar, quantity, unit_price, catalog_price,
       price_includes_vat, line_discount, invoice_discount, tax_code, tax_rate, line_gross, line_net, line_vat,
       line_total, unit_cost_snapshot)
    values
      (v_business, v_id, i + 1, (v_rl ->> 'product_id')::uuid, nullif(v_rl ->> 'variant_id', '')::uuid,
       v_rl ->> 'sku', v_rl ->> 'name_en', v_rl ->> 'name_ar', (v_rl ->> 'qty')::numeric, (v_rl ->> 'price')::numeric,
       (v_rl ->> 'catalog_price')::numeric, (v_rl ->> 'inclusive')::boolean,
       (v_pl ->> 'line_discount')::numeric, (v_pl ->> 'invoice_discount')::numeric,
       v_rl ->> 'tax_code', (v_rl ->> 'rate')::numeric, (v_pl ->> 'gross')::numeric, (v_pl ->> 'net')::numeric,
       (v_pl ->> 'vat')::numeric, (v_pl ->> 'total')::numeric, (v_rl ->> 'unit_cost')::numeric)
    returning id into v_item;
    perform app.post_movement(v_business, v_branch, (v_rl ->> 'product_id')::uuid, nullif(v_rl ->> 'variant_id', '')::uuid,
                              'sale', -(v_rl ->> 'qty')::numeric, null, 'sales', v_id, v_item, null);
  end loop;

  for v_pay in select * from jsonb_array_elements(v_payments) loop
    v_amount := (v_pay ->> 'amount')::numeric;
    v_tendered := case when v_pay ->> 'method' = 'cash'
                       then coalesce(nullif(v_pay ->> 'tendered', '')::numeric, v_amount) end;
    insert into public.sale_payments
      (business_id, sale_id, method, amount, tendered, change_given, reference, cash_session_id, received_by)
    values
      (v_business, v_id, v_pay ->> 'method', v_amount, v_tendered, coalesce(v_tendered - v_amount, 0),
       nullif(btrim(v_pay ->> 'reference'), ''), v_session, auth.uid());
    v_change := v_change + coalesce(v_tendered - v_amount, 0);
  end loop;

  if v_proforma is not null then
    update public.proformas set status = 'converted', converted_sale_id = v_id, version = version + 1
     where id = v_proforma;
  end if;

  perform app.audit(v_business, 'sale.created', 'sale', v_id::text,
                    jsonb_build_object('number', v_number, 'total', app.money_text(v_grand)));
  return jsonb_build_object('id', v_id, 'invoice_number', v_number, 'grand_total', app.money_text(v_grand),
                            'change', app.money_text(v_change), 'replayed', false);
end
$$;

-- ---------------------------------------------------------------------------
-- void_sale(p): same business day only. Issues a full credit note, refunds each payment by the
-- same method, restocks at the cost snapshotted at sale time and marks the original voided.
--   {sale_id, reason, idempotency_key}
-- ---------------------------------------------------------------------------
create function public.void_sale(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sale     uuid := (p ->> 'sale_id')::uuid;
  v_key      uuid := nullif(p ->> 'idempotency_key', '')::uuid;
  v_reason   text := btrim(coalesce(p ->> 'reason', ''));
  v_s        public.sales%rowtype;
  v_existing record;
  v_id       uuid := gen_random_uuid();
  v_number   text;
  v_session  uuid;
  v_settings jsonb;
  v_it       public.sale_items%rowtype;
  v_pay      public.sale_payments%rowtype;
  v_item     uuid;
  v_today    date;
begin
  select * into v_s from public.sales where id = v_sale for update;
  if not found or not app.can_write(v_s.business_id, 'sale.void')
     or not app.can_access_branch(v_s.business_id, v_s.branch_id) then
    perform app.raise_app_error('forbidden');
  end if;
  if v_key is null then
    perform app.raise_app_error('idempotency_key_required');
  end if;
  select id, invoice_number into v_existing from public.sales
   where business_id = v_s.business_id and idempotency_key = v_key;
  if found then
    return jsonb_build_object('id', v_existing.id, 'invoice_number', v_existing.invoice_number, 'replayed', true);
  end if;
  if v_s.doc_type <> 'invoice' then
    perform app.raise_app_error('not_voidable');
  end if;
  if v_s.status = 'voided' then
    perform app.raise_app_error('already_voided');
  end if;
  v_today := app.business_today(v_s.business_id);
  if v_s.business_date <> v_today then
    perform app.raise_app_error('void_window_passed');
  end if;
  if length(v_reason) < 3 or length(v_reason) > 300 then
    perform app.raise_app_error('reason_required');
  end if;

  v_session := app.open_session_id(v_s.business_id, v_s.branch_id);
  select settings into v_settings from public.businesses where id = v_s.business_id;
  if v_session is null and coalesce((v_settings ->> 'require_cash_session')::boolean, true)
     and exists (select 1 from public.sale_payments where sale_id = v_sale and method = 'cash') then
    perform app.raise_app_error('cash_session_required');
  end if;

  v_number := app.next_document_number(v_s.business_id, 'credit_note', v_s.branch_id, v_today);
  insert into public.sales
    (id, business_id, branch_id, cashier_id, cash_session_id, idempotency_key, doc_type, invoice_number,
     original_sale_id, customer_id, customer_snapshot, invoice_discount, subtotal, discount_total, taxable_total,
     vat_total, rounding_adjustment, grand_total, amount_paid, balance_due, payment_status, notes, business_date,
     totals_verified)
  values
    (v_id, v_s.business_id, v_s.branch_id, auth.uid(), v_session, v_key, 'credit_note', v_number,
     v_s.id, v_s.customer_id, v_s.customer_snapshot, -v_s.invoice_discount, -v_s.subtotal, -v_s.discount_total,
     -v_s.taxable_total, -v_s.vat_total, -v_s.rounding_adjustment, -v_s.grand_total, -v_s.amount_paid,
     -v_s.balance_due, 'refunded', v_reason, v_today, true);

  for v_it in select * from public.sale_items where sale_id = v_sale order by line_no loop
    insert into public.sale_items
      (business_id, sale_id, line_no, product_id, variant_id, sku, name_en, name_ar, quantity, unit_price, catalog_price,
       price_includes_vat, line_discount, invoice_discount, tax_code, tax_rate, line_gross, line_net, line_vat,
       line_total, unit_cost_snapshot)
    values
      (v_s.business_id, v_id, v_it.line_no, v_it.product_id, v_it.variant_id, v_it.sku, v_it.name_en, v_it.name_ar,
       -v_it.quantity, v_it.unit_price, v_it.catalog_price, v_it.price_includes_vat, -v_it.line_discount,
       -v_it.invoice_discount, v_it.tax_code, v_it.tax_rate, -v_it.line_gross, -v_it.line_net, -v_it.line_vat,
       -v_it.line_total, v_it.unit_cost_snapshot)
    returning id into v_item;
    perform app.post_movement(v_s.business_id, v_s.branch_id, v_it.product_id, v_it.variant_id,
                              'customer_return', v_it.quantity, v_it.unit_cost_snapshot, 'sales', v_id, v_item, v_reason);
  end loop;

  for v_pay in select * from public.sale_payments where sale_id = v_sale order by received_at loop
    insert into public.sale_payments
      (business_id, sale_id, method, amount, tendered, change_given, reference, cash_session_id, received_by)
    values
      (v_s.business_id, v_id, v_pay.method, -v_pay.amount, null, 0, v_pay.reference,
       case when v_pay.method = 'cash' then v_session else null end, auth.uid());
  end loop;

  perform set_config('app.allow_sale_status', 'on', true);
  update public.sales set status = 'voided', voided_at = now(), voided_by = auth.uid(), void_reason = v_reason
   where id = v_sale;
  perform set_config('app.allow_sale_status', 'off', true);

  perform app.audit(v_s.business_id, 'sale.voided', 'sale', v_sale::text,
                    jsonb_build_object('invoice', v_s.invoice_number, 'credit_note', v_number, 'reason', v_reason));
  return jsonb_build_object('id', v_id, 'invoice_number', v_number, 'replayed', false);
end
$$;

-- ---------------------------------------------------------------------------
-- Proformas
--   save_proforma {id?, version?, business_id, branch_id, customer_id?, valid_until?, notes?,
--                  invoice_discount?, lines: [...]} → {id, number, version}
-- ---------------------------------------------------------------------------
create function public.save_proforma(p jsonb)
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
  v_lines    jsonb;
  v_priced   jsonb;
  v_rl       jsonb;
  v_pl       jsonb;
  v_number   text;
  v_version  int;
  i          int;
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
  v_lines := app.resolve_sale_lines(v_business, v_branch, v_date, p -> 'lines', null);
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
       price_includes_vat, line_discount, invoice_discount, tax_code, tax_rate, line_gross, line_net, line_vat, line_total)
    values
      (v_business, v_id, i + 1, (v_rl ->> 'product_id')::uuid, nullif(v_rl ->> 'variant_id', '')::uuid,
       v_rl ->> 'sku', v_rl ->> 'name_en', v_rl ->> 'name_ar', (v_rl ->> 'qty')::numeric, (v_rl ->> 'price')::numeric,
       (v_rl ->> 'inclusive')::boolean, (v_pl ->> 'line_discount')::numeric, (v_pl ->> 'invoice_discount')::numeric,
       v_rl ->> 'tax_code', (v_rl ->> 'rate')::numeric, (v_pl ->> 'gross')::numeric, (v_pl ->> 'net')::numeric,
       (v_pl ->> 'vat')::numeric, (v_pl ->> 'total')::numeric);
  end loop;
  return jsonb_build_object('id', v_id, 'number', v_number, 'version', v_version);
end
$$;

create function public.set_proforma_status(p_proforma uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pf public.proformas%rowtype;
begin
  select * into v_pf from public.proformas where id = p_proforma for update;
  if not found or not app.can_write(v_pf.business_id, 'proforma.write') then
    perform app.raise_app_error('forbidden');
  end if;
  if p_status not in ('draft', 'sent', 'accepted', 'cancelled') or v_pf.status in ('converted', 'cancelled') then
    perform app.raise_app_error('invalid_status_transition');
  end if;
  update public.proformas set status = p_status, version = version + 1 where id = p_proforma;
  perform app.audit(v_pf.business_id, 'proforma.status', 'proforma', p_proforma::text,
                    jsonb_build_object('from', v_pf.status, 'to', p_status));
end
$$;

-- ---------------------------------------------------------------------------
-- Settings: whitelisted keys in businesses.settings.
-- ---------------------------------------------------------------------------
create function public.update_business_settings(p_business uuid, p_settings jsonb)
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
    elsif v_key = 'require_cash_session' then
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
    v_clean := v_clean || jsonb_build_object(v_key, v_val);
  end loop;

  update public.businesses set settings = settings || v_clean where id = p_business
  returning settings into v_out;
  perform app.audit(p_business, 'business.settings', 'business', p_business::text, v_clean);
  return v_out;
end
$$;

-- ---------------------------------------------------------------------------
-- Reporting: sales summary for a date range (business dates).
-- ---------------------------------------------------------------------------
create function app.sales_in_range(p_business uuid, p_from date, p_to date, p_branch uuid)
returns setof public.sales
language sql
stable
security definer
set search_path = ''
as $$
  select s.* from public.sales s
   where s.business_id = p_business and s.business_date between p_from and p_to
     and (p_branch is null or s.branch_id = p_branch) and app.can_access_branch(p_business, s.branch_id)
$$;

create function public.sales_summary(p_business uuid, p_from date, p_to date, p_branch uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tot  record;
  v_pay  jsonb;
  v_days jsonb;
begin
  if not (app.has_permission(p_business, 'report.sales') or app.has_permission(p_business, 'sale.view_all')) then
    perform app.raise_app_error('forbidden');
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then
    perform app.raise_app_error('invalid_date_range');
  end if;

  with s as (select * from app.sales_in_range(p_business, p_from, p_to, p_branch))
  select count(*) filter (where doc_type = 'invoice') as invoices,
         count(*) filter (where doc_type = 'credit_note') as credit_notes,
         coalesce(sum(grand_total) filter (where doc_type = 'invoice'), 0) as gross,
         coalesce(-sum(grand_total) filter (where doc_type = 'credit_note'), 0) as returns,
         coalesce(sum(grand_total), 0) as net,
         coalesce(sum(taxable_total), 0) as taxable,
         coalesce(sum(vat_total), 0) as vat,
         coalesce(sum(discount_total), 0) as discount,
         coalesce(sum(balance_due), 0) as outstanding
    into v_tot from s;

  select coalesce(jsonb_object_agg(method, app.money_text(total)), '{}'::jsonb) into v_pay
    from (select sp.method, sum(sp.amount) total from public.sale_payments sp
            join app.sales_in_range(p_business, p_from, p_to, p_branch) s on s.id = sp.sale_id
           group by sp.method) x;

  select coalesce(jsonb_agg(jsonb_build_object('date', d, 'invoices', c, 'total', app.money_text(t)) order by d), '[]'::jsonb)
    into v_days
    from (select business_date d, count(*) filter (where doc_type = 'invoice') c, sum(grand_total) t
            from app.sales_in_range(p_business, p_from, p_to, p_branch) group by business_date) x;

  return jsonb_build_object(
    'invoices', v_tot.invoices, 'credit_notes', v_tot.credit_notes,
    'gross_sales', app.money_text(v_tot.gross), 'returns', app.money_text(v_tot.returns),
    'net_sales', app.money_text(v_tot.net), 'taxable_total', app.money_text(v_tot.taxable),
    'vat_total', app.money_text(v_tot.vat), 'discount_total', app.money_text(v_tot.discount),
    'outstanding', app.money_text(v_tot.outstanding), 'payments', v_pay, 'days', v_days);
end
$$;

-- ---------------------------------------------------------------------------
-- RLS + grants
-- ---------------------------------------------------------------------------
create function app.can_view_sale(p_business uuid, p_branch uuid, p_cashier uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select app.can_access_branch(p_business, p_branch)
     and (app.has_permission(p_business, 'sale.view_all')
          or (p_cashier = auth.uid() and app.has_permission(p_business, 'sale.view_own')))
$$;

alter table public.customers enable row level security;
alter table public.cash_sessions enable row level security;
alter table public.proformas enable row level security;
alter table public.proforma_items enable row level security;
alter table public.sales enable row level security;
alter table public.sale_items enable row level security;
alter table public.sale_payments enable row level security;

revoke all on public.customers, public.cash_sessions, public.proformas, public.proforma_items, public.sales,
  public.sale_items, public.sale_payments from anon, authenticated;

grant select on public.customers, public.cash_sessions, public.proformas, public.proforma_items, public.sales,
  public.sale_payments to authenticated;
-- unit_cost_snapshot is deliberately not granted.
grant select (id, business_id, sale_id, line_no, product_id, variant_id, sku, name_en, name_ar, quantity, unit_price,
              catalog_price, price_includes_vat, line_discount, invoice_discount, tax_code, tax_rate, line_gross,
              line_net, line_vat, line_total)
  on public.sale_items to authenticated;

create policy customers_select on public.customers for select to authenticated
  using (app.has_permission(business_id, 'customer.write') or app.has_permission(business_id, 'sale.create')
         or app.has_permission(business_id, 'sale.view_all'));
create policy cash_sessions_select on public.cash_sessions for select to authenticated
  using ((opened_by = (select auth.uid()) and app.is_member(business_id))
         or (app.has_permission(business_id, 'sale.view_all') and app.can_access_branch(business_id, branch_id)));
create policy proformas_select on public.proformas for select to authenticated
  using (app.has_permission(business_id, 'proforma.write') or app.has_permission(business_id, 'sale.view_all'));
create policy proforma_items_select on public.proforma_items for select to authenticated
  using (app.has_permission(business_id, 'proforma.write') or app.has_permission(business_id, 'sale.view_all'));
create policy sales_select on public.sales for select to authenticated
  using (app.can_view_sale(business_id, branch_id, cashier_id));
create policy sale_items_select on public.sale_items for select to authenticated
  using (exists (select 1 from public.sales s where s.id = sale_items.sale_id));
create policy sale_payments_select on public.sale_payments for select to authenticated
  using (exists (select 1 from public.sales s where s.id = sale_payments.sale_id));

revoke execute on function
  app.price_cart(jsonb, numeric), app.resolve_sale_lines(uuid, uuid, date, jsonb, uuid),
  app.customer_snapshot(uuid, uuid), app.branch_ok(uuid, uuid), app.open_session_id(uuid, uuid),
  app.can_view_sale(uuid, uuid, uuid), app.sales_in_range(uuid, date, date, uuid)
from public, anon;
grant execute on function app.can_view_sale(uuid, uuid, uuid) to authenticated;

revoke execute on function
  public.save_customer(jsonb), public.customer_balances(uuid, uuid[]),
  public.open_cash_session(uuid, uuid, numeric), public.cash_session_summary(uuid),
  public.close_cash_session(uuid, numeric, text), public.create_sale(jsonb), public.void_sale(jsonb),
  public.save_proforma(jsonb), public.set_proforma_status(uuid, text),
  public.update_business_settings(uuid, jsonb), public.sales_summary(uuid, date, date, uuid)
from public, anon;
grant execute on function
  public.save_customer(jsonb), public.customer_balances(uuid, uuid[]),
  public.open_cash_session(uuid, uuid, numeric), public.cash_session_summary(uuid),
  public.close_cash_session(uuid, numeric, text), public.create_sale(jsonb), public.void_sale(jsonb),
  public.save_proforma(jsonb), public.set_proforma_status(uuid, text),
  public.update_business_settings(uuid, jsonb), public.sales_summary(uuid, date, date, uuid)
to authenticated;
