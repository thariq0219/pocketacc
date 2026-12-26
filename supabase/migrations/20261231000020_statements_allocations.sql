-- Phase 6b: payments locked to chosen invoices; statements of account for a date range
-- (customers and suppliers).

-- receive_customer_payment: optional p.allocations [{sale_id, amount}] pays exactly those
-- invoices (amounts must add up to the payment). Without it, the oldest invoices are paid first.
create or replace function public.receive_customer_payment(p jsonb)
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
  v_pick     jsonb;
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
  if jsonb_typeof(p -> 'allocations') = 'array' and jsonb_array_length(p -> 'allocations') > 0 then
    -- The cashier chose the invoices: each part must fit that invoice's open amount.
    for v_pick in select * from jsonb_array_elements(p -> 'allocations') loop
      v_part := nullif(v_pick ->> 'amount', '')::numeric;
      select s.id, s.invoice_number, s.balance_due - app.sale_collected(s.id) as open into v_inv
        from public.sales s
       where s.id = nullif(v_pick ->> 'sale_id', '')::uuid and s.business_id = v_business
         and s.customer_id = v_customer and s.doc_type = 'invoice' and s.status = 'finalized';
      if not found or v_part is null or v_part <= 0 or v_part <> round(v_part, 3) or v_part > v_inv.open then
        perform app.raise_app_error('invalid_allocation', v_pick ->> 'sale_id');
      end if;
      insert into public.sale_payments
        (business_id, sale_id, method, amount, tendered, change_given, reference, cash_session_id, received_by, receipt_id)
      values
        (v_business, v_inv.id, v_method, v_part, null, 0, nullif(btrim(p ->> 'reference'), ''), v_session, auth.uid(), v_id);
      v_allocs := v_allocs || jsonb_build_object('sale_id', v_inv.id, 'invoice_number', v_inv.invoice_number,
                                                 'amount', app.money_text(v_part));
      v_left := v_left - v_part;
    end loop;
    if v_left <> 0 then
      perform app.raise_app_error('allocation_mismatch');
    end if;
  else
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
  end if;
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

-- ---------------------------------------------------------------------------
-- Customer statement for a period. Entries are the amounts on credit, credit notes, payments
-- received and voided payments; the opening balance is everything before p_from.
-- ---------------------------------------------------------------------------
drop function public.customer_statement(uuid, uuid);

create function public.customer_statement(p_business uuid, p_customer uuid, p_from date default null, p_to date default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c       public.customers%rowtype;
  v_tz      text;
  v_from    date;
  v_to      date;
  v_open    jsonb;
  v_entries jsonb;
  v_balance numeric;
  v_opening numeric;
  v_closing numeric;
  v_count   int;
begin
  if not (app.has_permission(p_business, 'sale.view_all') or app.has_permission(p_business, 'customer.write')) then
    perform app.raise_app_error('forbidden');
  end if;
  select * into v_c from public.customers where id = p_customer and business_id = p_business;
  if not found then
    perform app.raise_app_error('customer_not_found');
  end if;
  select coalesce(timezone, 'Asia/Muscat') into v_tz from public.businesses where id = p_business;
  v_to := coalesce(p_to, app.business_today(p_business));
  v_from := coalesce(p_from, '2000-01-01'::date);
  if v_to < v_from or (p_from is not null and v_to - v_from > 3700) then
    perform app.raise_app_error('invalid_date_range');
  end if;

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
    select r.voided_at, (r.voided_at at time zone v_tz)::date, 'receipt_void', r.id, r.number, r.amount, r.void_reason
      from public.customer_receipts r
     where r.business_id = p_business and r.customer_id = p_customer and r.status = 'voided'
  ), o as (
    select coalesce(sum(amount) filter (where d < v_from), 0) opening,
           coalesce(sum(amount) filter (where d <= v_to), 0) closing,
           (count(*) filter (where d between v_from and v_to))::int cnt
      from e
  )
  select o.opening, o.closing, o.cnt,
         coalesce((select jsonb_agg(jsonb_build_object(
                     'at', t.at_, 'date', t.d, 'kind', t.kind, 'id', t.ref_id, 'number', t.number,
                     'debit', case when t.amount > 0 then app.money_text(t.amount) end,
                     'credit', case when t.amount < 0 then app.money_text(-t.amount) end,
                     'balance', app.money_text(o.opening + t.run), 'note', t.note)
                     order by t.d, t.at_, t.ref_id, t.kind)
                     from (select e.*, sum(e.amount) over (order by e.d, e.at_, e.ref_id, e.kind rows unbounded preceding) run
                             from e where e.d between v_from and v_to
                            order by e.d, e.at_, e.ref_id, e.kind limit 1000) t), '[]'::jsonb)
    into v_opening, v_closing, v_count, v_entries
    from o;

  return jsonb_build_object(
    'customer', jsonb_build_object('id', v_c.id, 'name', v_c.name, 'mobile', v_c.mobile, 'email', v_c.email,
                                   'vat_number', v_c.vat_number, 'is_active', v_c.is_active),
    'balance', app.money_text(v_balance),
    'period', jsonb_build_object('from', case when p_from is null then null else v_from end, 'to', v_to,
                                 'opening', app.money_text(v_opening), 'closing', app.money_text(v_closing),
                                 'count', v_count, 'truncated', v_count > 1000),
    'open_invoices', v_open,
    'entries', v_entries,
    'receipts', coalesce((select jsonb_agg(jsonb_build_object(
                   'id', r.id, 'number', r.number, 'date', r.business_date, 'branch_id', r.branch_id,
                   'method', r.method, 'amount', app.money_text(r.amount), 'reference', r.reference,
                   'notes', r.notes, 'status', r.status, 'void_reason', r.void_reason, 'created_at', r.created_at,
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
revoke all on function public.customer_statement(uuid, uuid, date, date) from public, anon;
grant execute on function public.customer_statement(uuid, uuid, date, date) to authenticated;

-- ---------------------------------------------------------------------------
-- Supplier statement for a period: posted purchases (what we owe), purchase returns and payments
-- (what reduces it). Needs purchase.write, like supplier balances.
-- ---------------------------------------------------------------------------
create function public.supplier_statement(p_business uuid, p_supplier uuid, p_from date default null, p_to date default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_s       public.suppliers%rowtype;
  v_from    date;
  v_to      date;
  v_entries jsonb;
  v_opening numeric;
  v_closing numeric;
  v_balance numeric;
  v_count   int;
begin
  if not app.has_permission(p_business, 'purchase.write') then
    perform app.raise_app_error('forbidden');
  end if;
  select * into v_s from public.suppliers where id = p_supplier and business_id = p_business;
  if not found then
    perform app.raise_app_error('supplier_not_found');
  end if;
  v_to := coalesce(p_to, app.business_today(p_business));
  v_from := coalesce(p_from, '2000-01-01'::date);
  if v_to < v_from or (p_from is not null and v_to - v_from > 3700) then
    perform app.raise_app_error('invalid_date_range');
  end if;

  with e as (
    select coalesce(p.posted_at, p.created_at) at_, p.invoice_date d, 'purchase' kind, p.id ref_id,
           coalesce(p.number, '') number, p.grand_total amount, p.supplier_invoice_no note
      from public.purchases p
     where p.business_id = p_business and p.supplier_id = p_supplier and p.status = 'posted'
    union all
    select r.created_at, r.return_date, 'purchase_return', r.id, r.number, -r.grand_total, r.reason
      from public.purchase_returns r where r.business_id = p_business and r.supplier_id = p_supplier
    union all
    select y.created_at, y.paid_at, 'payment', y.id, coalesce(y.reference, ''), -y.amount, y.method
      from public.supplier_payments y where y.business_id = p_business and y.supplier_id = p_supplier
  ), o as (
    select coalesce(sum(amount), 0) total,
           coalesce(sum(amount) filter (where d < v_from), 0) opening,
           coalesce(sum(amount) filter (where d <= v_to), 0) closing,
           (count(*) filter (where d between v_from and v_to))::int cnt
      from e
  )
  select o.total, o.opening, o.closing, o.cnt,
         coalesce((select jsonb_agg(jsonb_build_object(
                     'at', t.at_, 'date', t.d, 'kind', t.kind, 'id', t.ref_id, 'number', t.number,
                     'debit', case when t.amount > 0 then app.money_text(t.amount) end,
                     'credit', case when t.amount < 0 then app.money_text(-t.amount) end,
                     'balance', app.money_text(o.opening + t.run), 'note', t.note)
                     order by t.d, t.at_, t.ref_id, t.kind)
                     from (select e.*, sum(e.amount) over (order by e.d, e.at_, e.ref_id, e.kind rows unbounded preceding) run
                             from e where e.d between v_from and v_to
                            order by e.d, e.at_, e.ref_id, e.kind limit 1000) t), '[]'::jsonb)
    into v_balance, v_opening, v_closing, v_count, v_entries
    from o;

  return jsonb_build_object(
    'supplier', jsonb_build_object('id', v_s.id, 'name', v_s.name, 'mobile', v_s.mobile, 'email', v_s.email,
                                   'vat_number', v_s.vat_number),
    'balance', app.money_text(v_balance),
    'period', jsonb_build_object('from', case when p_from is null then null else v_from end, 'to', v_to,
                                 'opening', app.money_text(v_opening), 'closing', app.money_text(v_closing),
                                 'count', v_count, 'truncated', v_count > 1000),
    'entries', v_entries);
end
$$;
revoke all on function public.supplier_statement(uuid, uuid, date, date) from public, anon;
grant execute on function public.supplier_statement(uuid, uuid, date, date) to authenticated;
