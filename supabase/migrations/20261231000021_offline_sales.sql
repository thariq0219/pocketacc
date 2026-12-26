-- Phase 5: selling offline. A POS device registers once, keeps a pool of invoice numbers
-- reserved for it while online, and sends offline sales later through create_sale with
-- p.offline = true. Rules (docs/OFFLINE_SYNC.md):
--   * the same idempotency key is never applied twice (create_sale already returns "replayed");
--   * the invoice number must come from that device's pool and is used once;
--   * the device price at the time of sale stands (it is flagged when it differs), an item that
--     was deactivated meanwhile is still accepted, and stock may go negative;
--   * the business date comes from the device time (clamped when it is in the future);
--   * a revoked device cannot send.

-- ---------------------------------------------------------------------------
-- Number pool
-- ---------------------------------------------------------------------------
create table public.device_number_pool (
  business_id  uuid not null references public.businesses (id),
  device_id    uuid not null references public.device_registrations (id),
  doc_type     text not null check (doc_type in ('invoice')),
  number       text not null,
  reserved_at  timestamptz not null default now(),
  used_sale_id uuid,
  used_at      timestamptz,
  primary key (business_id, doc_type, number)
);
create index device_number_pool_device_idx on public.device_number_pool (device_id) where used_sale_id is null;
alter table public.device_number_pool enable row level security;
revoke all on public.device_number_pool from anon, authenticated;
grant select on public.device_number_pool to authenticated;
create policy device_number_pool_select on public.device_number_pool for select to authenticated
  using (app.is_member(business_id));

-- True while create_sale applies an offline sale (transaction-local setting).
create function app.offline_sale()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(current_setting('app.offline_sale', true), '') = 'on'
$$;

-- ---------------------------------------------------------------------------
-- Devices
-- ---------------------------------------------------------------------------
-- register_device: one per browser / phone used as a till. Returns {id, device_code, offline_max_hours}.
create function public.register_device(p_business uuid, p_branch uuid, p_label text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n    int;
  v_code text;
  v_id   uuid;
begin
  if not app.can_write(p_business, 'sale.create') then
    perform app.raise_app_error('forbidden');
  end if;
  perform app.branch_ok(p_business, p_branch);
  if coalesce(btrim(p_label), '') = '' or length(btrim(p_label)) > 60 then
    perform app.raise_app_error('invalid_device_label');
  end if;
  select count(*)::int + 1 into v_n from public.device_registrations where business_id = p_business;
  loop
    v_code := 'D' || lpad(v_n::text, 2, '0');
    exit when not exists (select 1 from public.device_registrations
                           where business_id = p_business and device_code = v_code);
    v_n := v_n + 1;
  end loop;
  if v_n > 9999 then
    perform app.raise_app_error('too_many_devices');
  end if;
  insert into public.device_registrations (business_id, branch_id, device_code, label, registered_by, offline_max_hours,
                                           last_seen_at)
  values (p_business, p_branch, v_code, btrim(p_label), auth.uid(), 168, now())
  returning id into v_id;
  perform app.audit(p_business, 'device.registered', 'device', v_id::text,
                    jsonb_build_object('code', v_code, 'label', btrim(p_label)));
  return jsonb_build_object('id', v_id, 'device_code', v_code, 'offline_max_hours', 168);
end
$$;
revoke all on function public.register_device(uuid, uuid, text) from public, anon;
grant execute on function public.register_device(uuid, uuid, text) to authenticated;

-- reserve_invoice_numbers: tops up the device's pool (taken from the business's normal invoice
-- series, so numbers stay in one sequence). Returns {status, offline_max_hours, numbers[]}
-- (all unused numbers of the device, oldest first).
create function public.reserve_invoice_numbers(p_device uuid, p_count int default 50)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_d      public.device_registrations%rowtype;
  v_unused int;
  v_add    int;
  v_date   date;
begin
  select * into v_d from public.device_registrations where id = p_device;
  if not found or not app.can_write(v_d.business_id, 'sale.create') then
    perform app.raise_app_error('forbidden');
  end if;
  if v_d.status <> 'active' then
    return jsonb_build_object('status', v_d.status, 'offline_max_hours', v_d.offline_max_hours,
                              'numbers', '[]'::jsonb);
  end if;
  if p_count is null or p_count < 0 or p_count > 200 then
    perform app.raise_app_error('invalid_count');
  end if;
  select count(*)::int into v_unused from public.device_number_pool where device_id = p_device and used_sale_id is null;
  v_add := greatest(0, p_count - v_unused);
  v_date := app.business_today(v_d.business_id);
  while v_add > 0 loop
    insert into public.device_number_pool (business_id, device_id, doc_type, number)
    values (v_d.business_id, p_device, 'invoice',
            app.next_document_number(v_d.business_id, 'invoice', v_d.branch_id, v_date));
    v_add := v_add - 1;
  end loop;
  update public.device_registrations set last_seen_at = now() where id = p_device;
  return jsonb_build_object(
    'status', v_d.status,
    'offline_max_hours', v_d.offline_max_hours,
    'numbers', coalesce((select jsonb_agg(n.number order by n.reserved_at, n.number)
                           from public.device_number_pool n
                          where n.device_id = p_device and n.used_sale_id is null), '[]'::jsonb));
end
$$;
revoke all on function public.reserve_invoice_numbers(uuid, int) from public, anon;
grant execute on function public.reserve_invoice_numbers(uuid, int) to authenticated;

-- revoke_device (device.manage): the device can no longer send offline sales; its unused
-- numbers stay unused (a recorded gap in the series).
create function public.revoke_device(p_device uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_d public.device_registrations%rowtype;
begin
  select * into v_d from public.device_registrations where id = p_device for update;
  if not found or not app.can_write(v_d.business_id, 'device.manage') then
    perform app.raise_app_error('forbidden');
  end if;
  if v_d.status = 'revoked' then
    return;
  end if;
  update public.device_registrations set status = 'revoked', revoked_at = now(), revoked_by = auth.uid()
   where id = p_device;
  perform app.audit(v_d.business_id, 'device.revoked', 'device', p_device::text,
                    jsonb_build_object('code', v_d.device_code,
                                       'unused_numbers', (select count(*) from public.device_number_pool
                                                           where device_id = p_device and used_sale_id is null)));
end
$$;
revoke all on function public.revoke_device(uuid) from public, anon;
grant execute on function public.revoke_device(uuid) to authenticated;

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
    -- Offline sales already happened: an item deactivated meanwhile is still accepted.
    if (not v_p.is_active or (v_variant is not null and not v_v.is_active)) and not app.offline_sale() then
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
    -- Offline: the device price at the time of sale stands (create_sale flags the difference).
    if (v_price <> v_catalog or v_disc > 0) and not v_can_disc and not app.offline_sale() then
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

create or replace function public.create_sale(p jsonb)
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
  v_offline   boolean := coalesce(nullif(p ->> 'offline', '')::boolean, false);
  v_device    public.device_registrations%rowtype;
  v_dev_at    timestamptz;
  v_tz        text;
  v_flags     jsonb := '[]'::jsonb;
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
  if v_offline then
    select * into v_device from public.device_registrations
     where id = nullif(p ->> 'device_id', '')::uuid and business_id = v_business;
    if not found then
      perform app.raise_app_error('device_not_registered');
    end if;
    if v_device.status <> 'active' then
      perform app.raise_app_error('device_revoked');
    end if;
    if v_device.branch_id <> v_branch then
      perform app.raise_app_error('device_branch_mismatch');
    end if;
    v_dev_at := nullif(p ->> 'device_created_at', '')::timestamptz;
    if v_dev_at is null or nullif(p ->> 'invoice_number', '') is null then
      perform app.raise_app_error('invalid_request');
    end if;
    if v_dev_at > now() + interval '10 minutes' then
      v_flags := v_flags || '"clock_ahead"'::jsonb;   -- never date a sale in the future
      v_dev_at := now();
    end if;
    select coalesce(timezone, 'Asia/Muscat') into v_tz from public.businesses where id = v_business;
    v_date := (v_dev_at at time zone v_tz)::date;
    perform set_config('app.offline_sale', 'on', true);
    update public.device_registrations set last_seen_at = now() where id = v_device.id;
  end if;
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
  if v_inv_disc > 0 and not app.has_permission(v_business, 'sale.discount') and not v_offline
     and not (v_proforma is not null and v_inv_disc <= v_pf.invoice_discount) then
    perform app.raise_app_error('discount_not_allowed');
  end if;

  v_lines := app.resolve_sale_lines(v_business, v_branch, v_date, p -> 'lines', v_proforma);
  v_priced := app.price_cart(v_lines, v_inv_disc);
  v_grand := (v_priced ->> 'grand_total')::numeric;
  if nullif(p ->> 'expected_total', '') is not null and (p ->> 'expected_total')::numeric <> v_grand then
    if not v_offline then
      perform app.raise_app_error('totals_mismatch', app.money_text(v_grand));
    end if;
    v_flags := v_flags || '"total_mismatch"'::jsonb;
  end if;
  if v_offline then
    if exists (select 1 from jsonb_array_elements(v_lines) l
                where (l ->> 'price')::numeric <> (l ->> 'catalog_price')::numeric) then
      v_flags := v_flags || '"price_differs"'::jsonb;
    end if;
    perform set_config('app.offline_sale', 'off', true);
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
  if v_has_cash and v_session is null and not v_offline
     and coalesce((v_settings ->> 'require_cash_session')::boolean, true) then
    perform app.raise_app_error('cash_session_required');
  end if;

  v_status := case when v_paid = v_grand then 'paid' when v_paid = 0 then 'unpaid' else 'partial' end;
  if v_offline then
    -- The number must come from this device's pool and is used exactly once.
    v_number := p ->> 'invoice_number';
    update public.device_number_pool set used_sale_id = v_id, used_at = now()
     where business_id = v_business and device_id = v_device.id and doc_type = 'invoice' and number = v_number
       and used_sale_id is null;
    if not found then
      perform app.raise_app_error('invalid_invoice_number', v_number);
    end if;
  else
    v_number := app.next_document_number(v_business, 'invoice', v_branch, v_date);
  end if;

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
       nullif(p ->> 'expected_total', '') is not null and not (v_flags ? 'total_mismatch'),
       nullif(p ->> 'device_created_at', '')::timestamptz);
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
                    jsonb_build_object('number', v_number, 'total', app.money_text(v_grand), 'offline', v_offline,
                                       'flags', v_flags));
  return jsonb_build_object('id', v_id, 'invoice_number', v_number, 'grand_total', app.money_text(v_grand),
                            'change', app.money_text(v_change), 'replayed', false, 'flags', v_flags);
end
$$;
