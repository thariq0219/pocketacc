-- Supplier payment voucher: every payment to a supplier gets its own number (PV-...), given on
-- insert (also for bills paid at once), and can be printed as a payment voucher.

alter table public.numbering_settings drop constraint numbering_settings_doc_type_check;
alter table public.numbering_settings add constraint numbering_settings_doc_type_check check (doc_type in
  ('invoice', 'credit_note', 'proforma', 'purchase', 'purchase_order', 'purchase_return', 'transfer', 'adjustment',
   'customer_receipt', 'supplier_payment'));
insert into public.numbering_settings (business_id, doc_type, template, scope, reset)
select b.id, 'supplier_payment', 'PV-{YYYY}-{SEQ:5}', 'business', 'yearly' from public.businesses b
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
    (p_business, 'customer_receipt', 'RCV-{YYYY}-{SEQ:5}', 'business', 'yearly'),
    (p_business, 'supplier_payment', 'PV-{YYYY}-{SEQ:5}', 'business', 'yearly');
end
$$;

alter table public.supplier_payments add column number text;

-- Number the payments made so far, in date order (the table is append-only, so the guard is
-- lifted for this one update).
alter table public.supplier_payments disable trigger supplier_payments_immutable;
do $$
declare
  r record;
begin
  for r in select id, business_id, paid_at from public.supplier_payments order by business_id, paid_at, created_at, id loop
    update public.supplier_payments
       set number = app.next_document_number(r.business_id, 'supplier_payment', null, r.paid_at)
     where id = r.id;
  end loop;
end
$$;
alter table public.supplier_payments enable trigger supplier_payments_immutable;

alter table public.supplier_payments alter column number set not null;
alter table public.supplier_payments add constraint supplier_payments_number_key unique (business_id, number);

create function app.number_supplier_payment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.number := app.next_document_number(new.business_id, 'supplier_payment', null, new.paid_at);
  return new;
end
$$;
create trigger supplier_payments_number before insert on public.supplier_payments
  for each row execute function app.number_supplier_payment();

-- supplier_payment_voucher(p_payment) → the voucher, or null when not found or not allowed.
--   {id, number, paid_at, created_at, amount, method, reference, notes, from_bill,
--    supplier {id, name, mobile, vat_number}, purchase {number, supplier_invoice_no} | null,
--    balance (what is still owed to the supplier now)}
create function public.supplier_payment_voucher(p_payment uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
           'id', y.id, 'number', y.number, 'paid_at', y.paid_at, 'created_at', y.created_at,
           'amount', app.money_text(y.amount), 'method', y.method, 'reference', y.reference, 'notes', y.notes,
           'from_bill', y.from_bill,
           'supplier', jsonb_build_object('id', s.id, 'name', s.name, 'mobile', s.mobile, 'vat_number', s.vat_number),
           'purchase', case when pu.id is null then null
                            else jsonb_build_object('number', pu.number, 'supplier_invoice_no', pu.supplier_invoice_no) end,
           'balance', (select b.balance from public.supplier_balances(y.business_id) b where b.supplier_id = y.supplier_id))
    from public.supplier_payments y
    join public.suppliers s on s.id = y.supplier_id and s.business_id = y.business_id
    left join public.purchases pu on pu.id = y.purchase_id and pu.business_id = y.business_id
   where y.id = p_payment and app.has_permission(y.business_id, 'purchase.write')
$$;
revoke all on function public.supplier_payment_voucher(uuid) from public, anon;
grant execute on function public.supplier_payment_voucher(uuid) to authenticated;

-- Supplier statements show the voucher number for each payment.
create or replace function public.supplier_statement(p_business uuid, p_supplier uuid, p_from date default null, p_to date default null)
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
    select y.created_at, y.paid_at, 'payment', y.id, y.number, -y.amount, y.method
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
