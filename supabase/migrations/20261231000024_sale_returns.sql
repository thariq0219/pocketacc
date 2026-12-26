-- Phase 6: partial returns and refunds.
-- A return is a credit note for some lines (or part of a line) of an invoice. Its value first
-- reduces what the customer still owes on that invoice; anything beyond that is refunded by the
-- chosen method. Returned items go back into stock, or are written off as damaged.
-- A void (void_sale) stays a full reversal on the same day, and is refused after a return.

alter table public.sales add column is_return boolean not null default false;

-- One void per invoice; any number of returns.
drop index public.sales_credit_note_once;
create unique index sales_void_once on public.sales (original_sale_id) where doc_type = 'credit_note' and not is_return;
create index sales_returns_idx on public.sales (original_sale_id) where is_return;

-- Amount settled on a sale after it was made: receipts, plus credit from returns. A return's own
-- credit is applied to its invoice, so the return itself is settled (open = 0).
create or replace function app.sale_collected(p_sale uuid)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select sum(sp.amount) from public.sale_payments sp where sp.sale_id = p_sale and sp.receipt_id is not null), 0)
       - coalesce((select sum(r.balance_due) from public.sales r where r.original_sale_id = p_sale and r.is_return), 0)
       + coalesce((select r.balance_due from public.sales r where r.id = p_sale and r.is_return), 0)
$$;

-- A void reverses the whole invoice, so it is refused once money was received later or part of it
-- was returned (those would be reversed twice).
create or replace function app.block_void_with_receipts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.doc_type = 'credit_note' and not new.is_return then
    if exists (select 1 from public.sales r where r.original_sale_id = new.original_sale_id and r.is_return) then
      perform app.raise_app_error('invoice_has_returns');
    end if;
    if app.sale_collected(new.original_sale_id) <> 0 then
      perform app.raise_app_error('invoice_has_receipts');
    end if;
  end if;
  return new;
end
$$;

-- Quantities already returned per line of an invoice.
create function app.returned_quantities(p_sale uuid)
returns table (line_no int, quantity numeric)
language sql
stable
security definer
set search_path = ''
as $$
  select ri.line_no, -sum(ri.quantity)
    from public.sales r
    join public.sale_items ri on ri.sale_id = r.id
   where r.original_sale_id = p_sale and r.is_return
   group by ri.line_no
$$;
revoke all on function app.returned_quantities(uuid) from public, anon;

-- ---------------------------------------------------------------------------
-- return_sale(p) → {id, invoice_number, total, credited, refunded, replayed}
--   {sale_id, idempotency_key, reason, refund_method?: cash|card|bank_transfer,
--    lines: [{line_no, quantity, restock?: boolean (default true)}]}
-- Amounts of a returned quantity are the original line's amounts in proportion, rounded so that
-- returning a line in several steps adds up exactly to the line (and the cash rounding of the
-- invoice goes with the return that completes it).
-- ---------------------------------------------------------------------------
create function public.return_sale(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sale     uuid := nullif(p ->> 'sale_id', '')::uuid;
  v_key      uuid := nullif(p ->> 'idempotency_key', '')::uuid;
  v_reason   text := btrim(coalesce(p ->> 'reason', ''));
  v_method   text := coalesce(nullif(p ->> 'refund_method', ''), 'cash');
  v_s        public.sales%rowtype;
  v_existing record;
  v_id       uuid := gen_random_uuid();
  v_number   text;
  v_session  uuid;
  v_settings jsonb;
  v_today    date;
  v_req      jsonb;
  v_it       public.sale_items%rowtype;
  v_item     uuid;
  v_qty      numeric;
  v_prev     numeric;
  v_restock  boolean;
  v_gross    numeric;
  v_ldisc    numeric;
  v_idisc    numeric;
  v_net      numeric;
  v_vat      numeric;
  v_sub      numeric := 0;
  v_disc     numeric := 0;
  v_taxable  numeric := 0;
  v_vat_sum  numeric := 0;
  v_rounding numeric := 0;
  v_total    numeric;
  v_open     numeric;
  v_credit   numeric;
  v_refund   numeric;
  v_seen     int[] := '{}'::int[];
begin
  select * into v_s from public.sales where id = v_sale for update;
  if not found or not app.can_write(v_s.business_id, 'sale.return')
     or not app.can_access_branch(v_s.business_id, v_s.branch_id) then
    perform app.raise_app_error('forbidden');
  end if;
  if v_key is null then
    perform app.raise_app_error('idempotency_key_required');
  end if;
  select id, invoice_number, grand_total, balance_due, amount_paid into v_existing from public.sales
   where business_id = v_s.business_id and idempotency_key = v_key;
  if found then
    return jsonb_build_object('id', v_existing.id, 'invoice_number', v_existing.invoice_number,
                              'total', app.money_text(-v_existing.grand_total),
                              'credited', app.money_text(-v_existing.balance_due),
                              'refunded', app.money_text(-v_existing.amount_paid), 'replayed', true);
  end if;
  if v_s.doc_type <> 'invoice' then
    perform app.raise_app_error('not_returnable');
  end if;
  if v_s.status = 'voided' then
    perform app.raise_app_error('already_voided');
  end if;
  if length(v_reason) < 3 or length(v_reason) > 300 then
    perform app.raise_app_error('reason_required');
  end if;
  if v_method not in ('cash', 'card', 'bank_transfer') then
    perform app.raise_app_error('invalid_payment_method');
  end if;
  if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') = 0 then
    perform app.raise_app_error('return_lines_required');
  end if;

  v_today := app.business_today(v_s.business_id);
  v_number := app.next_document_number(v_s.business_id, 'credit_note', v_s.branch_id, v_today);
  v_session := app.open_session_id(v_s.business_id, v_s.branch_id);

  -- The header first (the lines refer to it); its totals are filled in once the lines are known.
  insert into public.sales
    (id, business_id, branch_id, cashier_id, cash_session_id, idempotency_key, doc_type, invoice_number,
     original_sale_id, is_return, customer_id, customer_snapshot, invoice_discount, subtotal, discount_total,
     taxable_total, vat_total, rounding_adjustment, grand_total, amount_paid, balance_due, payment_status, notes,
     business_date, totals_verified)
  values
    (v_id, v_s.business_id, v_s.branch_id, auth.uid(), v_session, v_key, 'credit_note', v_number,
     v_s.id, true, v_s.customer_id, v_s.customer_snapshot, 0, 0, 0, 0, 0, 0, 0, 0, 0, 'refunded', v_reason,
     v_today, true);

  for v_req in select value from jsonb_array_elements(p -> 'lines') loop
    select * into v_it from public.sale_items where sale_id = v_sale and line_no = (v_req ->> 'line_no')::int;
    if not found or v_it.quantity <= 0 then
      perform app.raise_app_error('return_line_not_found', coalesce(v_req ->> 'line_no', ''));
    end if;
    if v_it.line_no = any (v_seen) then
      perform app.raise_app_error('return_line_repeated', v_it.line_no::text);
    end if;
    v_seen := v_seen || v_it.line_no;
    v_qty := nullif(v_req ->> 'quantity', '')::numeric;
    if v_qty is null or v_qty <= 0 or v_qty <> round(v_qty, 3) then
      perform app.raise_app_error('invalid_quantity', v_it.sku);
    end if;
    select coalesce(sum(q.quantity), 0) into v_prev from app.returned_quantities(v_sale) q where q.line_no = v_it.line_no;
    if v_prev + v_qty > v_it.quantity then
      perform app.raise_app_error('return_exceeds_sold', v_it.sku);
    end if;
    v_restock := coalesce((v_req ->> 'restock')::boolean, true);

    -- Proportional amounts, telescoped: (amount at qty prev+q) - (amount at qty prev).
    v_gross := round(v_it.line_gross * (v_prev + v_qty) / v_it.quantity, 3) - round(v_it.line_gross * v_prev / v_it.quantity, 3);
    v_ldisc := round(v_it.line_discount * (v_prev + v_qty) / v_it.quantity, 3) - round(v_it.line_discount * v_prev / v_it.quantity, 3);
    v_idisc := round(v_it.invoice_discount * (v_prev + v_qty) / v_it.quantity, 3) - round(v_it.invoice_discount * v_prev / v_it.quantity, 3);
    v_net := round(v_it.line_net * (v_prev + v_qty) / v_it.quantity, 3) - round(v_it.line_net * v_prev / v_it.quantity, 3);
    v_vat := round(v_it.line_vat * (v_prev + v_qty) / v_it.quantity, 3) - round(v_it.line_vat * v_prev / v_it.quantity, 3);

    insert into public.sale_items
      (business_id, sale_id, line_no, product_id, variant_id, sku, name_en, name_ar, quantity, unit_price, catalog_price,
       price_includes_vat, line_discount, invoice_discount, tax_code, tax_rate, line_gross, line_net, line_vat,
       line_total, unit_cost_snapshot)
    values
      (v_s.business_id, v_id, v_it.line_no, v_it.product_id, v_it.variant_id, v_it.sku, v_it.name_en, v_it.name_ar,
       -v_qty, v_it.unit_price, v_it.catalog_price, v_it.price_includes_vat, -v_ldisc, -v_idisc, v_it.tax_code,
       v_it.tax_rate, -v_gross, -v_net, -v_vat, -(v_net + v_vat), v_it.unit_cost_snapshot)
    returning id into v_item;

    perform app.post_movement(v_s.business_id, v_s.branch_id, v_it.product_id, v_it.variant_id,
                              'customer_return', v_qty, v_it.unit_cost_snapshot, 'sales', v_id, v_item, v_reason);
    if not v_restock then
      perform app.post_movement(v_s.business_id, v_s.branch_id, v_it.product_id, v_it.variant_id,
                                'damaged', -v_qty, v_it.unit_cost_snapshot, 'sales_writeoff', v_id, v_item, v_reason);
    end if;

    v_sub := v_sub + v_gross;
    v_disc := v_disc + v_ldisc + v_idisc;
    v_taxable := v_taxable + v_net;
    v_vat_sum := v_vat_sum + v_vat;
  end loop;

  -- The return that completes the invoice also takes back its cash rounding.
  if not exists (
      select 1 from public.sale_items si
        left join app.returned_quantities(v_sale) q on q.line_no = si.line_no
       where si.sale_id = v_sale and si.quantity > coalesce(q.quantity, 0)) then
    v_rounding := v_s.rounding_adjustment;
  end if;

  v_total := v_taxable + v_vat_sum + v_rounding;
  -- Credit first: what the customer still owes on this invoice (this return excluded).
  v_open := v_s.balance_due - app.sale_collected(v_sale);
  v_credit := least(v_total, greatest(v_open, 0));
  v_refund := v_total - v_credit;

  if v_refund > 0 then
    if not app.has_permission(v_s.business_id, 'sale.refund') then
      perform app.raise_app_error('refund_not_allowed');
    end if;
    select settings into v_settings from public.businesses where id = v_s.business_id;
    if v_method = 'cash' and v_session is null and coalesce((v_settings ->> 'require_cash_session')::boolean, true) then
      perform app.raise_app_error('cash_session_required');
    end if;
    insert into public.sale_payments
      (business_id, sale_id, method, amount, tendered, change_given, reference, cash_session_id, received_by)
    values
      (v_s.business_id, v_id, v_method, -v_refund, null, 0, null,
       case when v_method = 'cash' then v_session else null end, auth.uid());
  end if;

  -- Fill in the totals (allowed once, right after insert, inside this function only).
  perform set_config('app.allow_return_totals', 'on', true);
  update public.sales
     set subtotal = -v_sub, discount_total = -v_disc, taxable_total = -v_taxable, vat_total = -v_vat_sum,
         rounding_adjustment = -v_rounding, grand_total = -v_total, amount_paid = -v_refund, balance_due = -v_credit
   where id = v_id;
  perform set_config('app.allow_return_totals', 'off', true);

  perform app.audit(v_s.business_id, 'sale.returned', 'sale', v_sale::text,
                    jsonb_build_object('invoice', v_s.invoice_number, 'credit_note', v_number, 'reason', v_reason,
                                       'total', app.money_text(v_total), 'credited', app.money_text(v_credit),
                                       'refunded', app.money_text(v_refund), 'method', v_method));
  return jsonb_build_object('id', v_id, 'invoice_number', v_number, 'total', app.money_text(v_total),
                            'credited', app.money_text(v_credit), 'refunded', app.money_text(v_refund),
                            'replayed', false);
end
$$;
revoke all on function public.return_sale(jsonb) from public, anon;
grant execute on function public.return_sale(jsonb) to authenticated;

-- Sales stay immutable; return_sale may set the totals of the return it just created (still all
-- zero), and void_sale may flip the status fields.
create or replace function app.block_sale_change()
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
  if tg_op = 'UPDATE' and current_setting('app.allow_return_totals', true) = 'on' and old.is_return
     and old.grand_total = 0 and old.subtotal = 0 and old.amount_paid = 0 and old.balance_due = 0
     and (to_jsonb(new) - '{subtotal,discount_total,taxable_total,vat_total,rounding_adjustment,grand_total,amount_paid,balance_due}'::text[])
         = (to_jsonb(old) - '{subtotal,discount_total,taxable_total,vat_total,rounding_adjustment,grand_total,amount_paid,balance_due}'::text[]) then
    return new;
  end if;
  perform app.raise_app_error('immutable_record', 'Finalized sales cannot be changed');
  return null;
end
$$;

-- What can still be returned from an invoice, per line.
create function public.returnable_lines(p_sale uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_s public.sales%rowtype;
begin
  select * into v_s from public.sales where id = p_sale;
  if not found or not app.has_permission(v_s.business_id, 'sale.return')
     or not app.can_access_branch(v_s.business_id, v_s.branch_id) then
    return null;
  end if;
  return jsonb_build_object(
    'open', app.money_text(v_s.balance_due - app.sale_collected(p_sale)),
    'lines', coalesce((select jsonb_agg(jsonb_build_object(
        'line_no', si.line_no, 'sku', si.sku, 'name_en', si.name_en, 'name_ar', si.name_ar,
        'sold', app.money_text(si.quantity), 'returned', app.money_text(coalesce(q.quantity, 0)),
        'unit_total', app.money_text(round(si.line_total / si.quantity, 3))) order by si.line_no)
      from public.sale_items si
      left join app.returned_quantities(p_sale) q on q.line_no = si.line_no
     where si.sale_id = p_sale and si.quantity > 0), '[]'::jsonb));
end
$$;
revoke all on function public.returnable_lines(uuid) from public, anon;
grant execute on function public.returnable_lines(uuid) to authenticated;

-- The public copy of an invoice names its void credit note and lists its returns.
create or replace function public.public_document(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_s   public.sales%rowtype;
  v_b   public.businesses%rowtype;
  v_c   jsonb;
  v_mob text;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{32}$' then
    return null;
  end if;
  select * into v_s from public.sales where public_token = p_token;
  if not found then
    return null;
  end if;
  select * into v_b from public.businesses where id = v_s.business_id;
  if coalesce((v_b.settings ->> 'invoice_qr')::boolean, true) = false then
    return null;   -- the business has switched invoice QR codes off
  end if;

  if v_s.customer_snapshot is not null then
    v_mob := v_s.customer_snapshot ->> 'mobile';
    v_c := jsonb_build_object(
      'name', v_s.customer_snapshot ->> 'name',
      'vat_number', v_s.customer_snapshot ->> 'vat_number',
      'mobile', case when v_mob is null then null
                     else repeat('•', greatest(length(v_mob) - 3, 0)) || right(v_mob, 3) end);
  end if;

  return jsonb_build_object(
    'business', jsonb_build_object(
      'id', v_b.id, 'name_en', v_b.name_en, 'name_ar', v_b.name_ar, 'legal_name', v_b.legal_name,
      'cr_number', v_b.cr_number, 'vat_registered', v_b.vat_registered,
      'vat_number', case when v_b.vat_registered then v_b.vat_number end,
      'mobile', v_b.mobile, 'email', '', 'address', v_b.address, 'timezone', v_b.timezone, 'currency', v_b.currency,
      'settings', jsonb_strip_nulls(jsonb_build_object(
        'receipt_footer_en', v_b.settings -> 'receipt_footer_en', 'receipt_footer_ar', v_b.settings -> 'receipt_footer_ar',
        'invoice_template', v_b.settings -> 'invoice_template', 'invoice_accent', v_b.settings -> 'invoice_accent',
        'invoice_terms_en', v_b.settings -> 'invoice_terms_en', 'invoice_terms_ar', v_b.settings -> 'invoice_terms_ar',
        'logo_path', v_b.settings -> 'logo_path'))),
    'branch', (select jsonb_build_object('name_en', br.name_en, 'name_ar', br.name_ar)
                 from public.branches br where br.id = v_s.branch_id),
    'header', jsonb_build_object(
      'doc_type', v_s.doc_type, 'invoice_number', v_s.invoice_number, 'status', v_s.status,
      'customer_snapshot', v_c, 'subtotal', app.money_text(v_s.subtotal),
      'discount_total', app.money_text(v_s.discount_total), 'taxable_total', app.money_text(v_s.taxable_total),
      'vat_total', app.money_text(v_s.vat_total), 'rounding_adjustment', app.money_text(v_s.rounding_adjustment),
      'grand_total', app.money_text(v_s.grand_total), 'amount_paid', app.money_text(v_s.amount_paid),
      'balance_due', app.money_text(v_s.balance_due), 'payment_status', v_s.payment_status,
      'business_date', v_s.business_date, 'created_at', v_s.created_at),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'line_no', si.line_no, 'sku', si.sku, 'name_en', si.name_en, 'name_ar', si.name_ar,
        'quantity', app.money_text(si.quantity), 'unit_price', app.money_text(si.unit_price),
        'line_discount', app.money_text(si.line_discount), 'invoice_discount', app.money_text(si.invoice_discount),
        'tax_rate', app.money_text(si.tax_rate), 'line_net', app.money_text(si.line_net),
        'line_vat', app.money_text(si.line_vat), 'line_total', app.money_text(si.line_total)) order by si.line_no)
      from public.sale_items si where si.sale_id = v_s.id), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object(
        'method', sp.method, 'amount', app.money_text(sp.amount), 'tendered', app.money_text(sp.tendered),
        'change_given', app.money_text(sp.change_given)) order by sp.received_at)
      from public.sale_payments sp where sp.sale_id = v_s.id), '[]'::jsonb),
    'original', (select jsonb_build_object('invoice_number', o.invoice_number)
                   from public.sales o where o.id = v_s.original_sale_id),
    'credit_note', (select jsonb_build_object('invoice_number', cn.invoice_number)
                      from public.sales cn
                     where cn.original_sale_id = v_s.id and cn.doc_type = 'credit_note' and not cn.is_return),
    'returns', coalesce((select jsonb_agg(jsonb_build_object('invoice_number', r.invoice_number,
                                                             'total', app.money_text(-r.grand_total))
                                          order by r.created_at)
                           from public.sales r where r.original_sale_id = v_s.id and r.is_return), '[]'::jsonb));
end
$$;
