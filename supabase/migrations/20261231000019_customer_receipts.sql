-- Phase 6a: receiving payments against customer credit, customer statements.
-- A customer receipt (RCV-...) is split across the customer's open invoices, oldest first. Each
-- part is an ordinary sale_payments row tagged with receipt_id, so cash drawers, payment totals
-- and the overview count it with no extra logic. Sales stay immutable: an invoice's open amount is
-- balance_due minus the receipt payments made against it.

-- Numbering: receipts get their own series.
alter table public.numbering_settings drop constraint numbering_settings_doc_type_check;
alter table public.numbering_settings add constraint numbering_settings_doc_type_check check (doc_type in
  ('invoice', 'credit_note', 'proforma', 'purchase', 'purchase_order', 'purchase_return', 'transfer', 'adjustment',
   'customer_receipt'));
insert into public.numbering_settings (business_id, doc_type, template, scope, reset)
select b.id, 'customer_receipt', 'RCV-{YYYY}-{SEQ:5}', 'business', 'yearly' from public.businesses b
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
    (p_business, 'adjustment',      'ADJ-{YYYY}-{SEQ:5}', 'business', 'yearly'),
    (p_business, 'customer_receipt', 'RCV-{YYYY}-{SEQ:5}', 'business', 'yearly');
end
$$;

create table public.customer_receipts (
  id              uuid primary key,                -- client-generated
  business_id     uuid not null references public.businesses (id),
  branch_id       uuid not null,
  customer_id     uuid not null,
  number          text not null,
  idempotency_key uuid not null,
  method          text not null check (method in ('cash', 'card', 'bank_transfer')),
  amount          numeric(14,3) not null check (amount > 0),
  reference       text check (reference is null or length(reference) <= 80),
  notes           text check (notes is null or length(notes) <= 500),
  cash_session_id uuid,
  business_date   date not null,
  status          text not null default 'posted' check (status in ('posted', 'voided')),
  received_by     uuid references auth.users (id),
  voided_at       timestamptz,
  voided_by       uuid references auth.users (id),
  void_reason     text check (void_reason is null or length(void_reason) <= 300),
  created_at      timestamptz not null default now(),
  unique (business_id, id),
  unique (business_id, idempotency_key),
  unique (business_id, number),
  foreign key (business_id, branch_id) references public.branches (business_id, id),
  foreign key (business_id, customer_id) references public.customers (business_id, id),
  foreign key (business_id, cash_session_id) references public.cash_sessions (business_id, id),
  constraint voided_complete check ((status = 'voided') = (voided_at is not null))
);
create index customer_receipts_customer_idx on public.customer_receipts (business_id, customer_id, created_at);

alter table public.customer_receipts enable row level security;
revoke all on public.customer_receipts from anon, authenticated;
grant select on public.customer_receipts to authenticated;
create policy customer_receipts_select on public.customer_receipts for select to authenticated
  using (app.has_permission(business_id, 'sale.view_all') or app.has_permission(business_id, 'customer.write'));

alter table public.sale_payments add column receipt_id uuid;
alter table public.sale_payments
  add foreign key (business_id, receipt_id) references public.customer_receipts (business_id, id);
create index sale_payments_receipt_idx on public.sale_payments (receipt_id) where receipt_id is not null;

-- Amount collected on an invoice after the sale (receipts net of voided receipts).
create function app.sale_collected(p_sale uuid)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(sp.amount), 0) from public.sale_payments sp where sp.sale_id = p_sale and sp.receipt_id is not null
$$;
revoke all on function app.sale_collected(uuid) from public, anon;

-- An invoice that has received later payments cannot be voided until those receipts are voided:
-- the credit note would otherwise reverse money that was already collected.
create function app.block_void_with_receipts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.doc_type = 'credit_note' and app.sale_collected(new.original_sale_id) <> 0 then
    perform app.raise_app_error('invoice_has_receipts');
  end if;
  return new;
end
$$;
revoke all on function app.block_void_with_receipts() from public, anon;
create trigger sales_block_void_with_receipts before insert on public.sales
  for each row execute function app.block_void_with_receipts();

-- Balance owed per customer: credit sales minus credit notes minus later payments.
create or replace function public.customer_balances(p_business uuid, p_customers uuid[] default null)
returns table (customer_id uuid, balance text, invoices int)
language sql
stable
security definer
set search_path = ''
as $$
  select s.customer_id, app.money_text(sum(s.balance_due - app.sale_collected(s.id))),
         count(*) filter (where s.doc_type = 'invoice')::int
    from public.sales s
   where s.business_id = p_business and s.customer_id is not null
     and (p_customers is null or s.customer_id = any (p_customers))
     and (app.has_permission(p_business, 'sale.view_all') or app.has_permission(p_business, 'customer.write'))
   group by s.customer_id
$$;

create or replace function public.sales_summary(p_business uuid, p_from date, p_to date, p_branch uuid default null)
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
         coalesce(sum(balance_due - app.sale_collected(id)), 0) as outstanding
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
create or replace function public.owner_dashboard(p_business uuid, p_date date default null, p_branch uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_date    date;
  v_today   record;
  v_prev    record;
  v_pay     jsonb;
  v_week    jsonb;
  v_drawers jsonb;
  v_low     jsonb;
  v_low_n   bigint;
  v_out_n   bigint;
  v_debt    jsonb;
  v_debt_t  numeric;
  v_voids   jsonb;
  v_stock   boolean := app.has_permission(p_business, 'product.read');
begin
  if not (app.has_permission(p_business, 'report.sales') or app.has_permission(p_business, 'sale.view_all')) then
    perform app.raise_app_error('forbidden');
  end if;
  if p_branch is not null and (not app.can_access_branch(p_business, p_branch)
      or not exists (select 1 from public.branches b where b.id = p_branch and b.business_id = p_business)) then
    perform app.raise_app_error('forbidden');
  end if;
  v_date := coalesce(p_date, app.business_today(p_business));

  -- Day totals (today and the day before, for the comparison arrow).
  select count(*) filter (where doc_type = 'invoice') as invoices,
         count(*) filter (where doc_type = 'credit_note') as credit_notes,
         coalesce(sum(grand_total), 0) as net,
         coalesce(sum(vat_total), 0) as vat,
         coalesce(sum(discount_total) filter (where doc_type = 'invoice'), 0) as discount,
         coalesce(sum(balance_due) filter (where doc_type = 'invoice'), 0) as on_credit
    into v_today from app.sales_in_range(p_business, v_date, v_date, p_branch);

  select count(*) filter (where doc_type = 'invoice') as invoices, coalesce(sum(grand_total), 0) as net
    into v_prev from app.sales_in_range(p_business, v_date - 1, v_date - 1, p_branch);

  select coalesce(jsonb_object_agg(method, app.money_text(total)), '{}'::jsonb) into v_pay
    from (select sp.method, sum(sp.amount) total from public.sale_payments sp
            join app.sales_in_range(p_business, v_date, v_date, p_branch) s on s.id = sp.sale_id
           group by sp.method) x;

  -- Seven days ending on v_date, zero-filled so the chart always has 7 bars.
  select jsonb_agg(jsonb_build_object('date', d.d, 'invoices', coalesce(x.c, 0),
                                      'total', app.money_text(coalesce(x.t, 0))) order by d.d)
    into v_week
    from (select (v_date - g)::date d from generate_series(0, 6) g) d
    left join (select business_date bd, count(*) filter (where doc_type = 'invoice') c, sum(grand_total) t
                 from app.sales_in_range(p_business, v_date - 6, v_date, p_branch) group by business_date) x
      on x.bd = d.d;

  -- Drawers: everything still open, plus those closed on v_date (business time).
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', cs.id, 'branch_id', cs.branch_id, 'opened_by_name', p.full_name,
           'opened_at', cs.opened_at, 'closed_at', cs.closed_at,
           'expected_cash', app.money_text(coalesce(cs.expected_cash, cs.opening_float + coalesce(pay.cash, 0))),
           'counted_cash', app.money_text(cs.counted_cash), 'variance', app.money_text(cs.variance))
           order by cs.closed_at nulls first, cs.opened_at), '[]'::jsonb)
    into v_drawers
    from public.cash_sessions cs
    left join public.profiles p on p.id = cs.opened_by
    left join lateral (select sum(sp.amount) cash from public.sale_payments sp
                        where sp.cash_session_id = cs.id and sp.method = 'cash') pay on true
   where cs.business_id = p_business
     and (p_branch is null or cs.branch_id = p_branch)
     and app.can_access_branch(p_business, cs.branch_id)
     and (cs.closed_at is null
          or (cs.closed_at at time zone (select b.timezone from public.businesses b where b.id = p_business))::date = v_date);

  -- Low stock (only for members who may see the catalogue).
  if v_stock then
    with items as (
      select pr.id product_id, v.id variant_id, pr.name_en, pr.name_ar, v.name_en variant_name_en,
             v.name_ar variant_name_ar, pr.min_stock
        from public.products pr
        left join public.product_variants v on v.product_id = pr.id and v.is_active
       where pr.business_id = p_business and pr.track_stock and pr.is_active and pr.min_stock > 0
         and (pr.has_variants = (v.id is not null))
    ), bal as (
      select sb.product_id, sb.variant_id, sum(sb.on_hand) on_hand
        from public.stock_balances sb
       where sb.business_id = p_business and (p_branch is null or sb.branch_id = p_branch)
         and app.can_access_branch(p_business, sb.branch_id)
       group by sb.product_id, sb.variant_id
    ), rows as (
      select i.*, coalesce(b.on_hand, 0) on_hand
        from items i left join bal b on b.product_id = i.product_id and b.variant_id is not distinct from i.variant_id
       where coalesce(b.on_hand, 0) <= i.min_stock
    )
    select count(*), count(*) filter (where on_hand <= 0),
           coalesce((select jsonb_agg(jsonb_build_object(
               'product_id', r.product_id, 'variant_id', r.variant_id, 'name_en', r.name_en, 'name_ar', r.name_ar,
               'variant_name_en', r.variant_name_en, 'variant_name_ar', r.variant_name_ar,
               'on_hand', app.money_text(r.on_hand), 'min_stock', app.money_text(r.min_stock))
               order by r.on_hand - r.min_stock, r.name_en)
             from (select * from rows order by on_hand - min_stock, name_en limit 5) r), '[]'::jsonb)
      into v_low_n, v_out_n, v_low
      from rows;
  end if;

  -- Customer credit: all open balances (not limited to the day).
  with debtors as (
    select s.customer_id, coalesce(c.name, '') name, sum(s.balance_due - app.sale_collected(s.id)) bal
      from public.sales s left join public.customers c on c.id = s.customer_id
     where s.business_id = p_business and s.customer_id is not null
       and (p_branch is null or s.branch_id = p_branch) and app.can_access_branch(p_business, s.branch_id)
     group by s.customer_id, c.name
    having sum(s.balance_due - app.sale_collected(s.id)) > 0
  )
  select coalesce((select sum(bal) from debtors), 0),
         coalesce((select jsonb_agg(jsonb_build_object('customer_id', t.customer_id, 'name', t.name,
                                                       'balance', app.money_text(t.bal)) order by t.bal desc, t.name)
                     from (select * from debtors order by bal desc, name limit 5) t), '[]'::jsonb)
    into v_debt_t, v_debt;

  -- Voids recorded on v_date (credit notes that reverse an invoice).
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'invoice_number', s.invoice_number,
                                               'original_sale_id', s.original_sale_id,
                                               'amount', app.money_text(-s.grand_total),
                                               'reason', o.void_reason, 'cashier_name', p.full_name)
                            order by s.created_at desc), '[]'::jsonb)
    into v_voids
    from app.sales_in_range(p_business, v_date, v_date, p_branch) s
    left join public.sales o on o.id = s.original_sale_id
    left join public.profiles p on p.id = s.cashier_id
   where s.doc_type = 'credit_note';

  return jsonb_build_object(
    'date', v_date,
    'today', jsonb_build_object(
      'invoices', v_today.invoices, 'credit_notes', v_today.credit_notes,
      'net_sales', app.money_text(v_today.net), 'vat_total', app.money_text(v_today.vat),
      'discount_total', app.money_text(v_today.discount), 'on_credit', app.money_text(v_today.on_credit),
      'average_sale', app.money_text(case when v_today.invoices > 0 then round(v_today.net / v_today.invoices, 3) else 0 end)),
    'previous', jsonb_build_object('invoices', v_prev.invoices, 'net_sales', app.money_text(v_prev.net)),
    'payments', v_pay,
    'week', v_week,
    'drawers', v_drawers,
    'low_stock', case when v_stock then jsonb_build_object('count', v_low_n, 'out_of_stock', v_out_n, 'items', v_low) end,
    'credit', jsonb_build_object('outstanding', app.money_text(v_debt_t), 'top', v_debt),
    'voids', v_voids);
end
$$;

-- ---------------------------------------------------------------------------
-- receive_customer_payment(p): {id, business_id, branch_id, customer_id, idempotency_key, method,
--   amount, tendered?, reference?, notes?}. Pays the oldest open invoices first; the amount cannot be
--   more than the customer owes. Returns {id, number, amount, change, balance, allocations, replayed}.
-- ---------------------------------------------------------------------------
create function public.receive_customer_payment(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid := (p ->> 'business_id')::uuid;
  v_branch   uuid := (p ->> 'branch_id')::uuid;
  v_customer uuid := (p ->> 'customer_id')::uuid;
  v_key      uuid := (p ->> 'idempotency_key')::uuid;
  v_id       uuid := coalesce(nullif(p ->> 'id', '')::uuid, gen_random_uuid());
  v_method   text := p ->> 'method';
  v_amount   numeric := (p ->> 'amount')::numeric;
  v_tendered numeric;
  v_left     numeric;
  v_part     numeric;
  v_owed     numeric;
  v_session  uuid;
  v_date     date;
  v_number   text;
  v_old      public.customer_receipts%rowtype;
  v_inv      record;
  v_allocs   jsonb := '[]'::jsonb;
  v_settings jsonb;
begin
  if not app.can_write(v_business, 'sale.create') then
    perform app.raise_app_error('forbidden');
  end if;
  if v_key is null or v_customer is null then
    perform app.raise_app_error('invalid_request');
  end if;
  select * into v_old from public.customer_receipts where business_id = v_business and idempotency_key = v_key;
  if found then
    return jsonb_build_object('id', v_old.id, 'number', v_old.number, 'amount', app.money_text(v_old.amount),
                              'change', '0.000', 'balance', null, 'allocations', '[]'::jsonb, 'replayed', true);
  end if;
  perform app.branch_ok(v_business, v_branch);
  if not exists (select 1 from public.customers c where c.id = v_customer and c.business_id = v_business) then
    perform app.raise_app_error('customer_not_found');
  end if;
  if v_method is null or v_method not in ('cash', 'card', 'bank_transfer') then
    perform app.raise_app_error('invalid_payment');
  end if;
  if v_amount is null or v_amount <= 0 or v_amount <> round(v_amount, 3) then
    perform app.raise_app_error('invalid_amount');
  end if;
  v_tendered := case when v_method = 'cash' then coalesce(nullif(p ->> 'tendered', '')::numeric, v_amount) end;
  if v_tendered is not null and v_tendered < v_amount then
    perform app.raise_app_error('invalid_payment');
  end if;

  -- Lock the customer's invoices so two cashiers cannot collect the same balance twice.
  perform 1 from public.sales s where s.business_id = v_business and s.customer_id = v_customer for update;
  select coalesce(sum(s.balance_due - app.sale_collected(s.id)), 0) into v_owed
    from public.sales s where s.business_id = v_business and s.customer_id = v_customer;
  if v_amount > v_owed then
    perform app.raise_app_error('amount_exceeds_balance', app.money_text(v_owed));
  end if;

  select settings into v_settings from public.businesses where id = v_business;
  v_session := app.open_session_id(v_business, v_branch);
  if v_method = 'cash' and v_session is null and coalesce((v_settings ->> 'require_cash_session')::boolean, true) then
    perform app.raise_app_error('cash_session_required');
  end if;

  v_date := app.business_today(v_business);
  v_number := app.next_document_number(v_business, 'customer_receipt', v_branch, v_date);
  insert into public.customer_receipts
    (id, business_id, branch_id, customer_id, number, idempotency_key, method, amount, reference, notes,
     cash_session_id, business_date, received_by)
  values
    (v_id, v_business, v_branch, v_customer, v_number, v_key, v_method, v_amount,
     nullif(btrim(p ->> 'reference'), ''), nullif(btrim(p ->> 'notes'), ''), v_session, v_date, auth.uid());

  v_left := v_amount;
  for v_inv in
    select s.id, s.invoice_number, s.balance_due - app.sale_collected(s.id) as open
      from public.sales s
     where s.business_id = v_business and s.customer_id = v_customer and s.doc_type = 'invoice'
       and s.status = 'finalized'
     order by s.business_date, s.created_at
  loop
    exit when v_left <= 0;
    continue when v_inv.open <= 0;
    v_part := least(v_left, v_inv.open);
    insert into public.sale_payments
      (business_id, sale_id, method, amount, tendered, change_given, reference, cash_session_id, received_by, receipt_id)
    values
      (v_business, v_inv.id, v_method, v_part, null, 0, nullif(btrim(p ->> 'reference'), ''), v_session, auth.uid(), v_id);
    v_allocs := v_allocs || jsonb_build_object('sale_id', v_inv.id, 'invoice_number', v_inv.invoice_number,
                                               'amount', app.money_text(v_part));
    v_left := v_left - v_part;
  end loop;
  if v_left > 0 then
    -- Credit notes lowered the balance below the open invoices' total; the guard above makes
    -- this unreachable, but never accept money that is not allocated.
    perform app.raise_app_error('amount_exceeds_balance', app.money_text(v_owed));
  end if;

  perform app.audit(v_business, 'customer_receipt.created', 'customer_receipt', v_id::text,
                    jsonb_build_object('number', v_number, 'amount', app.money_text(v_amount), 'method', v_method));
  return jsonb_build_object('id', v_id, 'number', v_number, 'amount', app.money_text(v_amount),
                            'change', app.money_text(coalesce(v_tendered - v_amount, 0)),
                            'balance', app.money_text(v_owed - v_amount), 'allocations', v_allocs, 'replayed', false);
end
$$;
revoke all on function public.receive_customer_payment(jsonb) from public, anon;
grant execute on function public.receive_customer_payment(jsonb) to authenticated;

-- Voiding a receipt adds reversing payment rows (cash leaves the current drawer) and restores
-- the customer's balance. Needs sale.void.
create function public.void_customer_receipt(p_receipt uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_r        public.customer_receipts%rowtype;
  v_session  uuid;
  v_settings jsonb;
begin
  select * into v_r from public.customer_receipts where id = p_receipt for update;
  if not found or not app.can_write(v_r.business_id, 'sale.void') then
    perform app.raise_app_error('forbidden');
  end if;
  if v_r.status = 'voided' then
    perform app.raise_app_error('already_voided');
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    perform app.raise_app_error('reason_required');
  end if;
  select settings into v_settings from public.businesses where id = v_r.business_id;
  v_session := app.open_session_id(v_r.business_id, v_r.branch_id);
  if v_r.method = 'cash' and v_session is null and coalesce((v_settings ->> 'require_cash_session')::boolean, true) then
    perform app.raise_app_error('cash_session_required');
  end if;

  insert into public.sale_payments
    (business_id, sale_id, method, amount, tendered, change_given, reference, cash_session_id, received_by, receipt_id)
  select sp.business_id, sp.sale_id, sp.method, -sp.amount, null, 0, sp.reference, v_session, auth.uid(), sp.receipt_id
    from public.sale_payments sp where sp.receipt_id = v_r.id and sp.amount > 0;
  update public.customer_receipts
     set status = 'voided', voided_at = now(), voided_by = auth.uid(), void_reason = left(btrim(p_reason), 300)
   where id = v_r.id;
  perform app.audit(v_r.business_id, 'customer_receipt.voided', 'customer_receipt', v_r.id::text,
                    jsonb_build_object('number', v_r.number, 'amount', app.money_text(v_r.amount), 'reason', p_reason));
end
$$;
revoke all on function public.void_customer_receipt(uuid, text) from public, anon;
grant execute on function public.void_customer_receipt(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- customer_statement: balance, open invoices and the account history (newest 300 entries) with a
-- running balance. Only amounts on credit appear; fully paid sales do not affect the account.
-- ---------------------------------------------------------------------------
create function public.customer_statement(p_business uuid, p_customer uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c       public.customers%rowtype;
  v_open    jsonb;
  v_entries jsonb;
  v_balance numeric;
  v_tz      text;
begin
  if not (app.has_permission(p_business, 'sale.view_all') or app.has_permission(p_business, 'customer.write')) then
    perform app.raise_app_error('forbidden');
  end if;
  select * into v_c from public.customers where id = p_customer and business_id = p_business;
  if not found then
    perform app.raise_app_error('customer_not_found');
  end if;
  select timezone into v_tz from public.businesses where id = p_business;

  select coalesce(sum(s.balance_due - app.sale_collected(s.id)), 0) into v_balance
    from public.sales s where s.business_id = p_business and s.customer_id = p_customer;

  select coalesce(jsonb_agg(jsonb_build_object(
           'sale_id', x.id, 'invoice_number', x.invoice_number, 'date', x.business_date,
           'total', app.money_text(x.grand_total), 'on_credit', app.money_text(x.balance_due),
           'collected', app.money_text(x.collected), 'open', app.money_text(x.balance_due - x.collected))
           order by x.business_date, x.created_at), '[]'::jsonb)
    into v_open
    from (select s.*, app.sale_collected(s.id) collected from public.sales s
           where s.business_id = p_business and s.customer_id = p_customer and s.doc_type = 'invoice'
             and s.status = 'finalized') x
   where x.balance_due - x.collected > 0;

  with e as (
    select s.created_at at_, s.business_date d, s.doc_type kind, s.id ref_id, s.invoice_number number,
           s.balance_due amount, null::text note
      from public.sales s
     where s.business_id = p_business and s.customer_id = p_customer and s.balance_due <> 0
    union all
    select r.created_at, r.business_date, 'receipt', r.id, r.number, -r.amount, r.method
      from public.customer_receipts r where r.business_id = p_business and r.customer_id = p_customer
    union all
    select r.voided_at, (r.voided_at at time zone coalesce(v_tz, 'Asia/Muscat'))::date, 'receipt_void', r.id, r.number, r.amount,
           r.void_reason
      from public.customer_receipts r
     where r.business_id = p_business and r.customer_id = p_customer and r.status = 'voided'
  ), run as (
    select e.*, sum(e.amount) over (order by e.at_, e.ref_id, e.kind rows unbounded preceding) bal from e
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'at', t.at_, 'date', t.d, 'kind', t.kind, 'id', t.ref_id, 'number', t.number,
           'debit', case when t.amount > 0 then app.money_text(t.amount) end,
           'credit', case when t.amount < 0 then app.money_text(-t.amount) end,
           'balance', app.money_text(t.bal), 'note', t.note) order by t.at_, t.ref_id, t.kind), '[]'::jsonb)
    into v_entries
    from (select * from run order by at_ desc, ref_id desc, kind desc limit 300) t;

  return jsonb_build_object(
    'customer', jsonb_build_object('id', v_c.id, 'name', v_c.name, 'mobile', v_c.mobile, 'email', v_c.email,
                                   'vat_number', v_c.vat_number, 'is_active', v_c.is_active),
    'balance', app.money_text(v_balance),
    'open_invoices', v_open,
    'entries', v_entries,
    'receipts', coalesce((select jsonb_agg(jsonb_build_object(
                   'id', r.id, 'number', r.number, 'date', r.business_date, 'branch_id', r.branch_id, 'method', r.method,
                   'amount', app.money_text(r.amount), 'reference', r.reference, 'notes', r.notes,
                   'status', r.status, 'void_reason', r.void_reason, 'created_at', r.created_at,
                   'allocations', coalesce((select jsonb_agg(jsonb_build_object(
                                     'sale_id', sp.sale_id, 'invoice_number', s.invoice_number,
                                     'amount', app.money_text(sp.amount)) order by s.business_date)
                                   from public.sale_payments sp join public.sales s on s.id = sp.sale_id
                                  where sp.receipt_id = r.id and sp.amount > 0), '[]'::jsonb))
                   order by r.created_at desc)
                   from (select * from public.customer_receipts
                          where business_id = p_business and customer_id = p_customer
                          order by created_at desc limit 50) r), '[]'::jsonb));
end
$$;
revoke all on function public.customer_statement(uuid, uuid) from public, anon;
grant execute on function public.customer_statement(uuid, uuid) to authenticated;
