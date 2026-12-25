-- Phase 3: suppliers, purchase orders, purchases (goods receipts / supplier invoices),
-- partial receiving, purchase returns, supplier payments and balances.
-- Design: docs/DATABASE_SCHEMA.md §6. Posting creates controlled ledger entries (spec §12).
-- Purchase prices are entered EXCLUSIVE of VAT; VAT is computed per line, rounded half-up.

-- Purchase returns get their own number series.
alter table public.numbering_settings drop constraint numbering_settings_doc_type_check;
alter table public.numbering_settings add constraint numbering_settings_doc_type_check check (doc_type in
  ('invoice', 'credit_note', 'proforma', 'purchase', 'purchase_order', 'purchase_return', 'transfer', 'adjustment'));
insert into public.numbering_settings (business_id, doc_type, template, scope, reset)
select b.id, 'purchase_return', 'PR-{YYYY}-{SEQ:5}', 'business', 'yearly' from public.businesses b
on conflict do nothing;

create or replace function app.seed_business_defaults(p_business uuid, p_country char(2))
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.tax_configurations (business_id, code, kind, name_en, name_ar, rate, is_default, effective_from)
  select p_business, d.code, d.kind, d.name_en, d.name_ar, d.rate, d.is_default, d.effective_from
  from public.platform_tax_defaults d
  where d.country_code = p_country;

  insert into public.numbering_settings (business_id, doc_type, template, scope, reset)
  values
    (p_business, 'invoice',         'INV-{YYYY}-{SEQ:6}', 'business', 'yearly'),
    (p_business, 'credit_note',     'CN-{YYYY}-{SEQ:5}',  'business', 'yearly'),
    (p_business, 'proforma',        'PF-{YYYY}-{SEQ:5}',  'business', 'yearly'),
    (p_business, 'purchase',        'PUR-{YYYY}-{SEQ:5}', 'business', 'yearly'),
    (p_business, 'purchase_order',  'PO-{YYYY}-{SEQ:5}',  'business', 'yearly'),
    (p_business, 'purchase_return', 'PR-{YYYY}-{SEQ:5}',  'business', 'yearly'),
    (p_business, 'transfer',        'TR-{YYYY}-{SEQ:5}',  'business', 'yearly'),
    (p_business, 'adjustment',      'ADJ-{YYYY}-{SEQ:5}', 'business', 'yearly');
end
$$;

create table public.suppliers (
  id                 uuid primary key default gen_random_uuid(),
  business_id        uuid not null references public.businesses (id),
  name               text not null check (length(btrim(name)) between 1 and 160),
  contact_person     text check (contact_person is null or length(contact_person) <= 120),
  mobile             text check (mobile is null or app.is_valid_mobile(mobile)),
  email              text check (email is null or app.is_valid_email(email)),
  address            jsonb not null default '{}'::jsonb check (jsonb_typeof(address) = 'object'),
  vat_number         text check (vat_number is null or vat_number ~ '^[0-9A-Za-z]{5,20}$'),
  payment_terms_days int not null default 0 check (payment_terms_days between 0 and 365),
  notes              text check (notes is null or length(notes) <= 1000),
  is_active          boolean not null default true,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (business_id, id)
);
create unique index suppliers_name_unique on public.suppliers (business_id, lower(btrim(name)));
create trigger suppliers_touch before update on public.suppliers for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Purchase orders
-- ---------------------------------------------------------------------------
create table public.purchase_orders (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses (id),
  branch_id     uuid not null,
  supplier_id   uuid not null,
  number        text,
  status        text not null default 'draft' check (status in ('draft', 'ordered', 'partially_received', 'received', 'cancelled')),
  order_date    date not null,
  expected_date date,
  notes         text check (notes is null or length(notes) <= 1000),
  subtotal      numeric(14,3) not null default 0,
  vat_total     numeric(14,3) not null default 0,
  grand_total   numeric(14,3) not null default 0,
  version       int not null default 1,
  created_by    uuid references auth.users (id),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, branch_id) references public.branches (business_id, id),
  foreign key (business_id, supplier_id) references public.suppliers (business_id, id)
);
create unique index purchase_orders_number_unique on public.purchase_orders (business_id, number) where number is not null;
create trigger purchase_orders_touch before update on public.purchase_orders for each row execute function app.touch_updated_at();

create table public.purchase_order_items (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null,
  po_id        uuid not null,
  line_no      int not null,
  product_id   uuid not null,
  variant_id   uuid,
  quantity     numeric(14,3) not null check (quantity > 0),
  unit_cost    numeric(14,4) not null check (unit_cost >= 0),
  tax_code     text not null,
  tax_rate     numeric(6,3) not null,
  line_net     numeric(14,3) not null,
  line_vat     numeric(14,3) not null,
  qty_received numeric(14,3) not null default 0 check (qty_received >= 0),
  unique (po_id, line_no),
  unique (business_id, id),
  foreign key (business_id, po_id) references public.purchase_orders (business_id, id) on delete cascade,
  foreign key (business_id, product_id) references public.products (business_id, id),
  foreign key (business_id, variant_id) references public.product_variants (business_id, id)
);

-- ---------------------------------------------------------------------------
-- Purchases (goods receipt + supplier invoice). Draft → posted (immutable) | cancelled.
-- ---------------------------------------------------------------------------
create table public.purchases (
  id                  uuid primary key default gen_random_uuid(),
  business_id         uuid not null references public.businesses (id),
  branch_id           uuid not null,
  supplier_id         uuid not null,
  po_id               uuid,
  number              text,                 -- assigned on posting
  status              text not null default 'draft' check (status in ('draft', 'posted', 'cancelled')),
  supplier_invoice_no text check (supplier_invoice_no is null or length(supplier_invoice_no) <= 40),
  invoice_date        date not null,
  notes               text check (notes is null or length(notes) <= 1000),
  subtotal            numeric(14,3) not null default 0,
  vat_total           numeric(14,3) not null default 0,
  grand_total         numeric(14,3) not null default 0,
  version             int not null default 1,
  posted_at           timestamptz,
  posted_by           uuid references auth.users (id),
  created_by          uuid references auth.users (id),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, branch_id) references public.branches (business_id, id),
  foreign key (business_id, supplier_id) references public.suppliers (business_id, id),
  foreign key (business_id, po_id) references public.purchase_orders (business_id, id),
  constraint posted_has_number check (status <> 'posted' or (number is not null and posted_at is not null))
);
create unique index purchases_number_unique on public.purchases (business_id, number) where number is not null;
create unique index purchases_supplier_invoice_unique on public.purchases (business_id, supplier_id, upper(supplier_invoice_no))
  where supplier_invoice_no is not null and status <> 'cancelled';
create index purchases_list_idx on public.purchases (business_id, invoice_date desc);
create trigger purchases_touch before update on public.purchases for each row execute function app.touch_updated_at();

create table public.purchase_items (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  purchase_id uuid not null,
  line_no     int not null,
  po_item_id  uuid,
  product_id  uuid not null,
  variant_id  uuid,
  quantity    numeric(14,3) not null check (quantity > 0),
  unit_cost   numeric(14,4) not null check (unit_cost >= 0),
  tax_code    text not null,
  tax_rate    numeric(6,3) not null,
  line_net    numeric(14,3) not null,
  line_vat    numeric(14,3) not null,
  line_total  numeric(14,3) not null,
  unique (purchase_id, line_no),
  unique (business_id, id),
  constraint line_total_sum check (line_total = line_net + line_vat),
  foreign key (business_id, purchase_id) references public.purchases (business_id, id) on delete cascade,
  foreign key (business_id, po_item_id) references public.purchase_order_items (business_id, id),
  foreign key (business_id, product_id) references public.products (business_id, id),
  foreign key (business_id, variant_id) references public.product_variants (business_id, id)
);

-- Posted purchases and their lines are immutable.
create function app.block_posted_purchase_change()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_status text;
begin
  if tg_table_name = 'purchases' then
    if old.status in ('posted', 'cancelled') then
      perform app.raise_app_error('immutable_record', 'Posted or cancelled purchases cannot be changed');
    end if;
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  select status into v_status from public.purchases where id = coalesce(new.purchase_id, old.purchase_id);
  if v_status in ('posted', 'cancelled') then
    perform app.raise_app_error('immutable_record', 'Posted or cancelled purchases cannot be changed');
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end
$$;
create trigger purchases_immutable before update or delete on public.purchases
  for each row execute function app.block_posted_purchase_change();
create trigger purchase_items_immutable before insert or update or delete on public.purchase_items
  for each row execute function app.block_posted_purchase_change();

-- ---------------------------------------------------------------------------
-- Purchase returns (to supplier) and supplier payments: posted immediately, immutable.
-- ---------------------------------------------------------------------------
create table public.purchase_returns (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null references public.businesses (id),
  branch_id       uuid not null,
  supplier_id     uuid not null,
  purchase_id     uuid,
  number          text not null,
  return_date     date not null,
  reason          text check (reason is null or length(reason) <= 500),
  subtotal        numeric(14,3) not null,
  vat_total       numeric(14,3) not null,
  grand_total     numeric(14,3) not null,
  idempotency_key uuid not null,
  created_by      uuid references auth.users (id),
  created_at      timestamptz not null default now(),
  unique (business_id, id),
  unique (business_id, number),
  unique (business_id, idempotency_key),
  foreign key (business_id, branch_id) references public.branches (business_id, id),
  foreign key (business_id, supplier_id) references public.suppliers (business_id, id),
  foreign key (business_id, purchase_id) references public.purchases (business_id, id)
);

create table public.purchase_return_items (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null,
  return_id        uuid not null,
  line_no          int not null,
  purchase_item_id uuid,
  product_id       uuid not null,
  variant_id       uuid,
  quantity         numeric(14,3) not null check (quantity > 0),
  unit_cost        numeric(14,4) not null check (unit_cost >= 0),
  tax_rate         numeric(6,3) not null,
  line_net         numeric(14,3) not null,
  line_vat         numeric(14,3) not null,
  unique (return_id, line_no),
  foreign key (business_id, return_id) references public.purchase_returns (business_id, id),
  foreign key (business_id, purchase_item_id) references public.purchase_items (business_id, id),
  foreign key (business_id, product_id) references public.products (business_id, id)
);

create table public.supplier_payments (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null references public.businesses (id),
  supplier_id     uuid not null,
  purchase_id     uuid,
  amount          numeric(14,3) not null check (amount > 0),
  method          text not null check (method in ('cash', 'card', 'bank_transfer', 'cheque')),
  reference       text check (reference is null or length(reference) <= 80),
  paid_at         date not null,
  notes           text check (notes is null or length(notes) <= 500),
  idempotency_key uuid not null,
  created_by      uuid references auth.users (id),
  created_at      timestamptz not null default now(),
  unique (business_id, idempotency_key),
  foreign key (business_id, supplier_id) references public.suppliers (business_id, id),
  foreign key (business_id, purchase_id) references public.purchases (business_id, id)
);

create trigger purchase_return_items_immutable before update or delete on public.purchase_return_items
  for each row execute function app.block_mutation();
create trigger supplier_payments_immutable before update or delete on public.supplier_payments
  for each row execute function app.block_mutation();

-- ---------------------------------------------------------------------------
-- Line math (shared): ex-VAT cost × qty, VAT per line, half-up to 3 dp.
-- ---------------------------------------------------------------------------
create function app.line_amounts(p_qty numeric, p_unit_cost numeric, p_rate numeric, out net numeric, out vat numeric)
language sql
immutable
set search_path = ''
as $$
  select round(p_qty * p_unit_cost, 3), round(round(p_qty * p_unit_cost, 3) * p_rate / 100, 3)
$$;

-- ---------------------------------------------------------------------------
-- save_purchase / save_purchase_order: create or replace a DRAFT with its lines.
-- ---------------------------------------------------------------------------
create function app.validate_line_item(p_business uuid, p_product uuid, p_variant uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_has_variants boolean;
begin
  select has_variants into v_has_variants from public.products where id = p_product and business_id = p_business;
  if not found then
    perform app.raise_app_error('product_not_found');
  end if;
  if v_has_variants and p_variant is null then
    perform app.raise_app_error('variant_required');
  end if;
  if not v_has_variants and p_variant is not null then
    perform app.raise_app_error('variant_not_allowed');
  end if;
  if p_variant is not null and not exists (
      select 1 from public.product_variants v where v.id = p_variant and v.product_id = p_product) then
    perform app.raise_app_error('variant_not_found');
  end if;
end
$$;

create function public.save_purchase(p jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid := (p ->> 'business_id')::uuid;
  v_id       uuid := nullif(p ->> 'id', '')::uuid;
  v_branch   uuid := (p ->> 'branch_id')::uuid;
  v_date     date := coalesce((p ->> 'invoice_date')::date, app.business_today(v_business));
  v_line     jsonb;
  v_no       int := 0;
  v_rate     numeric;
  v_amt      record;
  v_qty      numeric;
  v_cost     numeric;
  v_code     text;
  v_po_item  uuid;
begin
  if not app.can_write(v_business, 'purchase.receive') then
    perform app.raise_app_error('forbidden');
  end if;
  if not app.can_access_branch(v_business, v_branch) then
    perform app.raise_app_error('branch_not_in_business');
  end if;
  if jsonb_typeof(p -> 'lines') <> 'array' or jsonb_array_length(p -> 'lines') > 500 then
    perform app.raise_app_error('invalid_lines');
  end if;

  begin
    if v_id is null then
      insert into public.purchases (business_id, branch_id, supplier_id, po_id, supplier_invoice_no, invoice_date, notes, created_by)
      values (v_business, v_branch, (p ->> 'supplier_id')::uuid, nullif(p ->> 'po_id', '')::uuid,
              nullif(btrim(p ->> 'supplier_invoice_no'), ''), v_date, nullif(btrim(p ->> 'notes'), ''), auth.uid())
      returning id into v_id;
    else
      update public.purchases
         set branch_id = v_branch, supplier_id = (p ->> 'supplier_id')::uuid,
             supplier_invoice_no = nullif(btrim(p ->> 'supplier_invoice_no'), ''), invoice_date = v_date,
             notes = nullif(btrim(p ->> 'notes'), ''), version = version + 1
       where id = v_id and business_id = v_business and status = 'draft'
         and version = coalesce((p ->> 'version')::int, version);
      if not found then
        perform app.raise_app_error('stale_or_not_draft', 'The purchase was changed by someone else or is no longer a draft');
      end if;
      delete from public.purchase_items where purchase_id = v_id;
    end if;
  exception
    when unique_violation then
      perform app.raise_app_error('duplicate_supplier_invoice', 'This supplier invoice number was already entered');
    when foreign_key_violation then
      perform app.raise_app_error('invalid_reference', sqlerrm);
  end;

  for v_line in select * from jsonb_array_elements(p -> 'lines') loop
    v_no := v_no + 1;
    v_qty := (v_line ->> 'quantity')::numeric;
    v_cost := (v_line ->> 'unit_cost')::numeric;
    if v_qty is null or v_qty <= 0 or v_cost is null or v_cost < 0 then
      perform app.raise_app_error('invalid_line', 'line ' || v_no);
    end if;
    perform app.validate_line_item(v_business, (v_line ->> 'product_id')::uuid, nullif(v_line ->> 'variant_id', '')::uuid);
    v_code := coalesce(nullif(v_line ->> 'tax_code', ''),
                       (select pr.tax_code from public.products pr where pr.id = (v_line ->> 'product_id')::uuid));
    v_rate := app.tax_rate(v_business, v_code, v_date);
    if v_rate is null then
      perform app.raise_app_error('invalid_tax_code', v_code);
    end if;
    v_amt := app.line_amounts(v_qty, v_cost, v_rate);
    v_po_item := nullif(v_line ->> 'po_item_id', '')::uuid;

    insert into public.purchase_items
      (business_id, purchase_id, line_no, po_item_id, product_id, variant_id, quantity, unit_cost,
       tax_code, tax_rate, line_net, line_vat, line_total)
    values
      (v_business, v_id, v_no, v_po_item, (v_line ->> 'product_id')::uuid, nullif(v_line ->> 'variant_id', '')::uuid,
       v_qty, v_cost, v_code, v_rate, v_amt.net, v_amt.vat, v_amt.net + v_amt.vat);
  end loop;

  update public.purchases p2
     set subtotal = coalesce((select sum(line_net) from public.purchase_items where purchase_id = v_id), 0),
         vat_total = coalesce((select sum(line_vat) from public.purchase_items where purchase_id = v_id), 0),
         grand_total = coalesce((select sum(line_total) from public.purchase_items where purchase_id = v_id), 0)
   where p2.id = v_id;
  return v_id;
end
$$;

create function public.post_purchase(p_purchase uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_p      public.purchases%rowtype;
  v_item   public.purchase_items%rowtype;
  v_number text;
  v_po     uuid;
begin
  select * into v_p from public.purchases where id = p_purchase for update;
  if not found or not app.can_write(v_p.business_id, 'purchase.post') then
    perform app.raise_app_error('forbidden');
  end if;
  if v_p.status = 'posted' then
    return v_p.number;              -- idempotent: posting twice does nothing
  end if;
  if v_p.status <> 'draft' then
    perform app.raise_app_error('not_draft');
  end if;
  if not exists (select 1 from public.purchase_items where purchase_id = p_purchase) then
    perform app.raise_app_error('lines_required');
  end if;

  for v_item in select * from public.purchase_items where purchase_id = p_purchase order by line_no loop
    -- Receiving against a PO cannot exceed what was ordered.
    if v_item.po_item_id is not null then
      update public.purchase_order_items
         set qty_received = qty_received + v_item.quantity
       where id = v_item.po_item_id and business_id = v_p.business_id
         and qty_received + v_item.quantity <= quantity;
      if not found then
        perform app.raise_app_error('over_receipt', 'line ' || v_item.line_no || ' exceeds the ordered quantity');
      end if;
    end if;

    perform app.post_movement(v_p.business_id, v_p.branch_id, v_item.product_id, v_item.variant_id,
                              'purchase_receipt', v_item.quantity, v_item.unit_cost,
                              'purchases', v_p.id, v_item.id, null);

    -- Remember the last purchase cost (informational; valuation uses the ledger's average cost).
    if v_item.variant_id is null then
      update public.products set purchase_price = v_item.unit_cost, updated_by = auth.uid()
       where id = v_item.product_id and purchase_price <> v_item.unit_cost;
    else
      update public.product_variants set purchase_price = v_item.unit_cost
       where id = v_item.variant_id and purchase_price <> v_item.unit_cost;
    end if;
  end loop;

  v_number := app.next_document_number(v_p.business_id, 'purchase', v_p.branch_id, v_p.invoice_date);
  update public.purchases
     set status = 'posted', number = v_number, posted_at = now(), posted_by = auth.uid()
   where id = p_purchase;

  -- Refresh PO status
  for v_po in select distinct poi.po_id from public.purchase_items pi
              join public.purchase_order_items poi on poi.id = pi.po_item_id
              where pi.purchase_id = p_purchase loop
    update public.purchase_orders po
       set status = case when not exists (select 1 from public.purchase_order_items i
                                          where i.po_id = po.id and i.qty_received < i.quantity)
                         then 'received' else 'partially_received' end
     where po.id = v_po;
  end loop;

  perform app.audit(v_p.business_id, 'purchase.posted', 'purchase', p_purchase::text,
                    jsonb_build_object('number', v_number, 'total', v_p.grand_total));
  return v_number;
end
$$;

create function public.cancel_purchase(p_purchase uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid;
begin
  select business_id into v_business from public.purchases where id = p_purchase and status = 'draft' for update;
  if not found or not app.can_write(v_business, 'purchase.receive') then
    perform app.raise_app_error('forbidden');
  end if;
  update public.purchases set status = 'cancelled' where id = p_purchase;
  perform app.audit(v_business, 'purchase.cancelled', 'purchase', p_purchase::text);
end
$$;

create function public.save_purchase_order(p jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid := (p ->> 'business_id')::uuid;
  v_id       uuid := nullif(p ->> 'id', '')::uuid;
  v_branch   uuid := (p ->> 'branch_id')::uuid;
  v_date     date := coalesce((p ->> 'order_date')::date, app.business_today(v_business));
  v_line     jsonb;
  v_no       int := 0;
  v_rate     numeric;
  v_amt      record;
  v_qty      numeric;
  v_cost     numeric;
  v_code     text;
begin
  if not app.can_write(v_business, 'purchase.write') then
    perform app.raise_app_error('forbidden');
  end if;
  if not app.can_access_branch(v_business, v_branch) then
    perform app.raise_app_error('branch_not_in_business');
  end if;
  if jsonb_typeof(p -> 'lines') <> 'array' or jsonb_array_length(p -> 'lines') > 500 then
    perform app.raise_app_error('invalid_lines');
  end if;

  if v_id is null then
    insert into public.purchase_orders (business_id, branch_id, supplier_id, order_date, expected_date, notes, created_by)
    values (v_business, v_branch, (p ->> 'supplier_id')::uuid, v_date, nullif(p ->> 'expected_date', '')::date,
            nullif(btrim(p ->> 'notes'), ''), auth.uid())
    returning id into v_id;
  else
    update public.purchase_orders
       set branch_id = v_branch, supplier_id = (p ->> 'supplier_id')::uuid, order_date = v_date,
           expected_date = nullif(p ->> 'expected_date', '')::date, notes = nullif(btrim(p ->> 'notes'), ''),
           version = version + 1
     where id = v_id and business_id = v_business and status = 'draft'
       and version = coalesce((p ->> 'version')::int, version);
    if not found then
      perform app.raise_app_error('stale_or_not_draft');
    end if;
    delete from public.purchase_order_items where po_id = v_id;
  end if;

  for v_line in select * from jsonb_array_elements(p -> 'lines') loop
    v_no := v_no + 1;
    v_qty := (v_line ->> 'quantity')::numeric;
    v_cost := (v_line ->> 'unit_cost')::numeric;
    if v_qty is null or v_qty <= 0 or v_cost is null or v_cost < 0 then
      perform app.raise_app_error('invalid_line', 'line ' || v_no);
    end if;
    perform app.validate_line_item(v_business, (v_line ->> 'product_id')::uuid, nullif(v_line ->> 'variant_id', '')::uuid);
    v_code := coalesce(nullif(v_line ->> 'tax_code', ''),
                       (select pr.tax_code from public.products pr where pr.id = (v_line ->> 'product_id')::uuid));
    v_rate := app.tax_rate(v_business, v_code, v_date);
    if v_rate is null then
      perform app.raise_app_error('invalid_tax_code', v_code);
    end if;
    v_amt := app.line_amounts(v_qty, v_cost, v_rate);
    insert into public.purchase_order_items
      (business_id, po_id, line_no, product_id, variant_id, quantity, unit_cost, tax_code, tax_rate, line_net, line_vat)
    values (v_business, v_id, v_no, (v_line ->> 'product_id')::uuid, nullif(v_line ->> 'variant_id', '')::uuid,
            v_qty, v_cost, v_code, v_rate, v_amt.net, v_amt.vat);
  end loop;

  update public.purchase_orders po
     set subtotal = coalesce((select sum(line_net) from public.purchase_order_items where po_id = v_id), 0),
         vat_total = coalesce((select sum(line_vat) from public.purchase_order_items where po_id = v_id), 0),
         grand_total = coalesce((select sum(line_net + line_vat) from public.purchase_order_items where po_id = v_id), 0)
   where po.id = v_id;
  return v_id;
end
$$;

-- draft → ordered (numbered), or → cancelled (only if nothing received)
create function public.set_purchase_order_status(p_po uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_po public.purchase_orders%rowtype;
begin
  select * into v_po from public.purchase_orders where id = p_po for update;
  if not found or not app.can_write(v_po.business_id, 'purchase.write') then
    perform app.raise_app_error('forbidden');
  end if;
  if p_status = 'ordered' and v_po.status = 'draft' then
    if not exists (select 1 from public.purchase_order_items where po_id = p_po) then
      perform app.raise_app_error('lines_required');
    end if;
    update public.purchase_orders
       set status = 'ordered',
           number = app.next_document_number(v_po.business_id, 'purchase_order', v_po.branch_id, v_po.order_date)
     where id = p_po;
  elsif p_status = 'cancelled' and v_po.status in ('draft', 'ordered')
        and not exists (select 1 from public.purchase_order_items where po_id = p_po and qty_received > 0) then
    update public.purchase_orders set status = 'cancelled' where id = p_po;
  else
    perform app.raise_app_error('invalid_status');
  end if;
  perform app.audit(v_po.business_id, 'purchase_order.' || p_status, 'purchase_order', p_po::text);
end
$$;

-- Start a draft purchase (goods receipt) for everything still outstanding on a PO.
create function public.receive_purchase_order(p_po uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_po public.purchase_orders%rowtype;
  v_lines jsonb;
begin
  select * into v_po from public.purchase_orders where id = p_po;
  if not found or not app.can_write(v_po.business_id, 'purchase.receive') then
    perform app.raise_app_error('forbidden');
  end if;
  if v_po.status not in ('ordered', 'partially_received') then
    perform app.raise_app_error('invalid_status');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'po_item_id', i.id, 'product_id', i.product_id, 'variant_id', i.variant_id,
           'quantity', i.quantity - i.qty_received, 'unit_cost', i.unit_cost, 'tax_code', i.tax_code)
           order by i.line_no), '[]'::jsonb)
    into v_lines
    from public.purchase_order_items i where i.po_id = p_po and i.qty_received < i.quantity;
  return public.save_purchase(jsonb_build_object(
    'business_id', v_po.business_id, 'branch_id', v_po.branch_id, 'supplier_id', v_po.supplier_id,
    'po_id', v_po.id, 'lines', v_lines));
end
$$;

create function public.post_purchase_return(p jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid := (p ->> 'business_id')::uuid;
  v_branch   uuid := (p ->> 'branch_id')::uuid;
  v_purchase uuid := nullif(p ->> 'purchase_id', '')::uuid;
  v_key      uuid := (p ->> 'idempotency_key')::uuid;
  v_date     date := coalesce((p ->> 'return_date')::date, app.business_today(v_business));
  v_id       uuid;
  v_line     jsonb;
  v_no       int := 0;
  v_qty      numeric;
  v_cost     numeric;
  v_rate     numeric;
  v_amt      record;
  v_pi       public.purchase_items%rowtype;
  v_item_id  uuid;
  v_returned numeric;
begin
  if not app.can_write(v_business, 'purchase.post') then
    perform app.raise_app_error('forbidden');
  end if;
  if v_key is null then
    perform app.raise_app_error('idempotency_key_required');
  end if;
  select id into v_id from public.purchase_returns where business_id = v_business and idempotency_key = v_key;
  if found then
    return v_id;
  end if;
  if v_purchase is not null and not exists (select 1 from public.purchases where id = v_purchase
       and business_id = v_business and status = 'posted' and supplier_id = (p ->> 'supplier_id')::uuid) then
    perform app.raise_app_error('purchase_not_returnable');
  end if;
  if jsonb_typeof(p -> 'lines') <> 'array' or jsonb_array_length(p -> 'lines') = 0 then
    perform app.raise_app_error('lines_required');
  end if;

  insert into public.purchase_returns
    (business_id, branch_id, supplier_id, purchase_id, number, return_date, reason, subtotal, vat_total, grand_total,
     idempotency_key, created_by)
  values (v_business, v_branch, (p ->> 'supplier_id')::uuid, v_purchase,
          app.next_document_number(v_business, 'purchase_return', v_branch, v_date),
          v_date, nullif(btrim(p ->> 'reason'), ''), 0, 0, 0, v_key, auth.uid())
  returning id into v_id;

  for v_line in select * from jsonb_array_elements(p -> 'lines') loop
    v_no := v_no + 1;
    v_qty := (v_line ->> 'quantity')::numeric;
    if v_qty is null or v_qty <= 0 then
      perform app.raise_app_error('invalid_line', 'line ' || v_no);
    end if;

    if nullif(v_line ->> 'purchase_item_id', '') is not null then
      select * into v_pi from public.purchase_items
       where id = (v_line ->> 'purchase_item_id')::uuid and purchase_id = v_purchase;
      if not found then
        perform app.raise_app_error('invalid_line', 'line ' || v_no);
      end if;
      -- Cumulative returns can never exceed what was received on that line.
      select coalesce(sum(ri.quantity), 0) into v_returned
        from public.purchase_return_items ri where ri.purchase_item_id = v_pi.id;
      if v_returned + v_qty > v_pi.quantity then
        perform app.raise_app_error('over_return', 'line ' || v_no);
      end if;
      v_cost := v_pi.unit_cost;
      v_rate := v_pi.tax_rate;
    else
      perform app.validate_line_item(v_business, (v_line ->> 'product_id')::uuid, nullif(v_line ->> 'variant_id', '')::uuid);
      v_pi := null;
      v_cost := coalesce((v_line ->> 'unit_cost')::numeric, 0);
      v_rate := coalesce(app.tax_rate(v_business,
                  (select pr.tax_code from public.products pr where pr.id = (v_line ->> 'product_id')::uuid), v_date), 0);
    end if;
    v_amt := app.line_amounts(v_qty, v_cost, v_rate);

    insert into public.purchase_return_items
      (business_id, return_id, line_no, purchase_item_id, product_id, variant_id, quantity, unit_cost, tax_rate, line_net, line_vat)
    values (v_business, v_id, v_no, v_pi.id,
            coalesce(v_pi.product_id, (v_line ->> 'product_id')::uuid),
            case when v_pi.id is not null then v_pi.variant_id else nullif(v_line ->> 'variant_id', '')::uuid end,
            v_qty, v_cost, v_rate, v_amt.net, v_amt.vat)
    returning id into v_item_id;

    perform app.post_movement(v_business, v_branch,
                              coalesce(v_pi.product_id, (v_line ->> 'product_id')::uuid),
                              case when v_pi.id is not null then v_pi.variant_id else nullif(v_line ->> 'variant_id', '')::uuid end,
                              'supplier_return', -v_qty, v_cost, 'purchase_returns', v_id, v_item_id, p ->> 'reason');
  end loop;

  -- Header totals are written once, after the lines exist; the immutability trigger allows only this.
  perform set_config('app.allow_return_totals', 'on', true);
  update public.purchase_returns r
     set subtotal = (select sum(line_net) from public.purchase_return_items where return_id = v_id),
         vat_total = (select sum(line_vat) from public.purchase_return_items where return_id = v_id),
         grand_total = (select sum(line_net + line_vat) from public.purchase_return_items where return_id = v_id)
   where r.id = v_id;
  perform set_config('app.allow_return_totals', 'off', true);

  perform app.audit(v_business, 'purchase.returned', 'purchase_return', v_id::text);
  return v_id;
end
$$;

-- Immutability for returns, except the one-time totals update inside post_purchase_return.
create function app.block_purchase_return_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and current_setting('app.allow_return_totals', true) = 'on' then
    return new;
  end if;
  perform app.raise_app_error('immutable_record', 'purchase_returns is append-only');
  return null;
end
$$;
create trigger purchase_returns_immutable before update or delete on public.purchase_returns
  for each row execute function app.block_purchase_return_change();

create function public.record_supplier_payment(p jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid := (p ->> 'business_id')::uuid;
  v_key      uuid := (p ->> 'idempotency_key')::uuid;
  v_id       uuid;
begin
  if not app.can_write(v_business, 'purchase.post') then
    perform app.raise_app_error('forbidden');
  end if;
  if v_key is null then
    perform app.raise_app_error('idempotency_key_required');
  end if;
  select id into v_id from public.supplier_payments where business_id = v_business and idempotency_key = v_key;
  if found then
    return v_id;
  end if;
  insert into public.supplier_payments
    (business_id, supplier_id, purchase_id, amount, method, reference, paid_at, notes, idempotency_key, created_by)
  values (v_business, (p ->> 'supplier_id')::uuid, nullif(p ->> 'purchase_id', '')::uuid, (p ->> 'amount')::numeric,
          p ->> 'method', nullif(btrim(p ->> 'reference'), ''),
          coalesce((p ->> 'paid_at')::date, app.business_today(v_business)), nullif(btrim(p ->> 'notes'), ''),
          v_key, auth.uid())
  returning id into v_id;
  perform app.audit(v_business, 'supplier.payment', 'supplier_payment', v_id::text,
                    jsonb_build_object('amount', p ->> 'amount'));
  return v_id;
end
$$;

-- Supplier balance = posted purchases − returns − payments
create function public.supplier_balances(p_business uuid)
returns table (supplier_id uuid, purchased text, returned text, paid text, balance text)
language sql
stable
security definer
set search_path = ''
as $$
  with p as (select supplier_id, sum(grand_total) v from public.purchases
             where business_id = p_business and status = 'posted' group by supplier_id),
       r as (select supplier_id, sum(grand_total) v from public.purchase_returns
             where business_id = p_business group by supplier_id),
       pay as (select supplier_id, sum(amount) v from public.supplier_payments
               where business_id = p_business group by supplier_id)
  select s.id,
         coalesce(p.v, 0)::numeric(14,3)::text,
         coalesce(r.v, 0)::numeric(14,3)::text,
         coalesce(pay.v, 0)::numeric(14,3)::text,
         (coalesce(p.v, 0) - coalesce(r.v, 0) - coalesce(pay.v, 0))::numeric(14,3)::text
  from public.suppliers s
  left join p on p.supplier_id = s.id
  left join r on r.supplier_id = s.id
  left join pay on pay.supplier_id = s.id
  where s.business_id = p_business and app.has_permission(p_business, 'purchase.write')
$$;

-- ---------------------------------------------------------------------------
-- RLS + grants
-- ---------------------------------------------------------------------------
alter table public.suppliers enable row level security;
alter table public.purchase_orders enable row level security;
alter table public.purchase_order_items enable row level security;
alter table public.purchases enable row level security;
alter table public.purchase_items enable row level security;
alter table public.purchase_returns enable row level security;
alter table public.purchase_return_items enable row level security;
alter table public.supplier_payments enable row level security;

revoke all on public.suppliers, public.purchase_orders, public.purchase_order_items, public.purchases,
  public.purchase_items, public.purchase_returns, public.purchase_return_items, public.supplier_payments
  from anon, authenticated;

grant select on public.suppliers, public.purchase_orders, public.purchase_order_items, public.purchases,
  public.purchase_items, public.purchase_returns, public.purchase_return_items, public.supplier_payments to authenticated;
grant insert (business_id, name, contact_person, mobile, email, address, vat_number, payment_terms_days, notes, is_active)
  on public.suppliers to authenticated;
grant update (name, contact_person, mobile, email, address, vat_number, payment_terms_days, notes, is_active)
  on public.suppliers to authenticated;

create policy suppliers_select on public.suppliers for select to authenticated
  using (app.has_permission(business_id, 'supplier.write') or app.has_permission(business_id, 'purchase.receive'));
create policy suppliers_insert on public.suppliers for insert to authenticated
  with check (app.can_write(business_id, 'supplier.write'));
create policy suppliers_update on public.suppliers for update to authenticated
  using (app.has_permission(business_id, 'supplier.write')) with check (app.can_write(business_id, 'supplier.write'));

create policy purchase_orders_select on public.purchase_orders for select to authenticated
  using (app.has_permission(business_id, 'purchase.receive') or app.has_permission(business_id, 'purchase.write'));
create policy purchase_order_items_select on public.purchase_order_items for select to authenticated
  using (app.has_permission(business_id, 'purchase.receive') or app.has_permission(business_id, 'purchase.write'));
create policy purchases_select on public.purchases for select to authenticated
  using (app.has_permission(business_id, 'purchase.receive') or app.has_permission(business_id, 'purchase.write'));
create policy purchase_items_select on public.purchase_items for select to authenticated
  using (app.has_permission(business_id, 'purchase.receive') or app.has_permission(business_id, 'purchase.write'));
create policy purchase_returns_select on public.purchase_returns for select to authenticated
  using (app.has_permission(business_id, 'purchase.write'));
create policy purchase_return_items_select on public.purchase_return_items for select to authenticated
  using (app.has_permission(business_id, 'purchase.write'));
create policy supplier_payments_select on public.supplier_payments for select to authenticated
  using (app.has_permission(business_id, 'purchase.write'));

revoke execute on function
  public.save_purchase(jsonb), public.post_purchase(uuid), public.cancel_purchase(uuid),
  public.save_purchase_order(jsonb), public.set_purchase_order_status(uuid, text), public.receive_purchase_order(uuid),
  public.post_purchase_return(jsonb), public.record_supplier_payment(jsonb), public.supplier_balances(uuid)
from public, anon;
grant execute on function
  public.save_purchase(jsonb), public.post_purchase(uuid), public.cancel_purchase(uuid),
  public.save_purchase_order(jsonb), public.set_purchase_order_status(uuid, text), public.receive_purchase_order(uuid),
  public.post_purchase_return(jsonb), public.record_supplier_payment(jsonb), public.supplier_balances(uuid)
to authenticated;
