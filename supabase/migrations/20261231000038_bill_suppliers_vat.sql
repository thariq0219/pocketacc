-- Bills: a supplier is needed only when it matters, and claimed VAT is backed by a VAT number.
--  * A cost paid on the spot with no VAT to claim (salaries, petty cash, bank fees) may be recorded
--    without a supplier. It goes to the business's built-in "Paid directly" supplier (is_system), so
--    reports and balances keep one supplier per bill. Unpaid bills still need a supplier (to track
--    what is owed), and so do bills with VAT (to claim it).
--  * VAT on a bill needs the supplier's VAT number: given with the bill, it is saved on a supplier
--    that has none. Omani numbers must be OM followed by 10 digits; other GCC numbers keep the
--    general 5–20 letters and digits rule.
--  * The built-in supplier cannot be renamed or changed by users.

alter table public.suppliers add column is_system boolean not null default false;
create unique index suppliers_one_system on public.suppliers (business_id) where is_system;
-- The built-in supplier does not take a name from the business (it may have its own "Paid directly").
drop index public.suppliers_name_unique;
create unique index suppliers_name_unique on public.suppliers (business_id, lower(btrim(name))) where not is_system;

-- 'OM' + 10 digits for Oman; anything else keeps the table's general format check.
create function app.is_valid_vat_number(p text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p ~ '^[0-9A-Z]{5,20}$' and (p !~ '^OM' or p ~ '^OM[0-9]{10}$')
$$;
revoke all on function app.is_valid_vat_number(text) from public, anon;
grant execute on function app.is_valid_vat_number(text) to authenticated;

-- New and changed numbers only: rows saved before this rule are left as they are.
alter table public.suppliers add constraint supplier_vat_number_format
  check (vat_number is null or app.is_valid_vat_number(vat_number)) not valid;

drop policy suppliers_update on public.suppliers;
create policy suppliers_update on public.suppliers for update to authenticated
  using (app.has_permission(business_id, 'supplier.write') and not is_system)
  with check (app.can_write(business_id, 'supplier.write') and not is_system);

create or replace function public.save_bill(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid := nullif(p ->> 'business_id', '')::uuid;
  v_branch   uuid := nullif(p ->> 'branch_id', '')::uuid;
  v_supplier uuid := nullif(p ->> 'supplier_id', '')::uuid;
  v_sname    text := btrim(coalesce(p ->> 'supplier_name', ''));
  v_date     date := nullif(p ->> 'invoice_date', '')::date;
  v_cat      uuid := nullif(p ->> 'category_id', '')::uuid;
  v_net      numeric := nullif(p ->> 'net', '')::numeric;
  v_vat      numeric := coalesce(nullif(p ->> 'vat', '')::numeric, 0);
  v_key      uuid := nullif(p ->> 'idempotency_key', '')::uuid;
  v_method   text := nullif(p -> 'paid' ->> 'method', '');
  v_vatin    text := nullif(upper(regexp_replace(coalesce(p ->> 'supplier_vat_number', ''), '\s', '', 'g')), '');
  v_sup_vat  text;
  v_vat_reg  boolean;
  v_existing record;
  v_id       uuid;
  v_number   text;
  v_total    numeric;
begin
  if not app.can_write(v_business, 'purchase.write') then
    perform app.raise_app_error('forbidden');
  end if;
  if v_key is null then
    perform app.raise_app_error('idempotency_key_required');
  end if;
  select id, number, supplier_id, grand_total into v_existing from public.purchases
   where business_id = v_business and idempotency_key = v_key;
  if found then
    return jsonb_build_object('id', v_existing.id, 'number', v_existing.number, 'supplier_id', v_existing.supplier_id,
                              'total', app.money_text(v_existing.grand_total), 'replayed', true);
  end if;
  perform app.branch_ok(v_business, v_branch);
  if v_date is null or v_date > app.business_today(v_business) then
    perform app.raise_app_error('invalid_date');
  end if;
  if v_net is null or v_net < 0 or v_net <> round(v_net, 3) or v_vat < 0 or v_vat <> round(v_vat, 3) or v_net + v_vat <= 0 then
    perform app.raise_app_error('invalid_amount');
  end if;
  if not exists (select 1 from public.expense_categories c
                  where c.id = v_cat and c.is_active and (c.business_id is null or c.business_id = v_business)) then
    perform app.raise_app_error('invalid_category');
  end if;
  if v_method is not null and v_method not in ('cash', 'card', 'bank_transfer', 'cheque') then
    perform app.raise_app_error('invalid_payment_method');
  end if;
  -- Without VAT registration, VAT paid is part of the cost (it cannot be claimed back).
  select vat_registered into v_vat_reg from public.businesses where id = v_business;
  if not v_vat_reg then
    v_net := v_net + v_vat;
    v_vat := 0;
  end if;
  v_total := v_net + v_vat;

  if v_supplier is null and v_sname = '' then
    -- No supplier: only for a cost paid on the spot without VAT to claim (salary, petty cash, fees).
    -- Anything owed needs a supplier to track it, and claimed VAT needs the supplier's VAT number.
    if v_method is null then
      perform app.raise_app_error('supplier_needed_unpaid');
    end if;
    if v_vat > 0 then
      perform app.raise_app_error('supplier_needed_vat');
    end if;
    select id into v_supplier from public.suppliers where business_id = v_business and is_system;
    if v_supplier is null then
      insert into public.suppliers (business_id, name, is_system)
      values (v_business, 'Paid directly', true)
      on conflict do nothing;
      select id into v_supplier from public.suppliers where business_id = v_business and is_system;
    end if;
  elsif v_supplier is null then
    if length(v_sname) > 160 then
      perform app.raise_app_error('supplier_required');
    end if;
    select id into v_supplier from public.suppliers
     where business_id = v_business and not is_system and lower(name) = lower(v_sname) order by created_at limit 1;
    if v_supplier is null then
      insert into public.suppliers (business_id, name) values (v_business, v_sname) returning id into v_supplier;
    end if;
  elsif not exists (select 1 from public.suppliers where id = v_supplier and business_id = v_business and not is_system) then
    perform app.raise_app_error('supplier_required');
  end if;

  -- Claimed VAT needs the supplier's VAT number (the tax invoice must show it). A number typed with
  -- the bill is saved on a supplier that has none; it never overwrites one already recorded.
  if v_vat > 0 then
    select vat_number into v_sup_vat from public.suppliers where id = v_supplier;
    if v_sup_vat is null then
      if v_vatin is null then
        perform app.raise_app_error('supplier_vat_number_required');
      end if;
      if not app.is_valid_vat_number(v_vatin) then
        perform app.raise_app_error('invalid_vat_number');
      end if;
      update public.suppliers set vat_number = v_vatin where id = v_supplier;
    end if;
  end if;

  v_number := app.next_document_number(v_business, 'purchase', v_branch, v_date);
  begin
    insert into public.purchases
      (business_id, branch_id, supplier_id, number, status, kind, category_id, description, supplier_invoice_no,
       invoice_date, subtotal, vat_total, grand_total, posted_at, posted_by, created_by, idempotency_key)
    values
      (v_business, v_branch, v_supplier, v_number, 'posted', 'bill', v_cat, nullif(btrim(coalesce(p ->> 'description', '')), ''),
       nullif(btrim(coalesce(p ->> 'supplier_invoice_no', '')), ''), v_date, v_net, v_vat, v_total, now(), auth.uid(),
       auth.uid(), v_key)
    returning id into v_id;
  exception when unique_violation then
    perform app.raise_app_error('duplicate_supplier_invoice');
  end;

  if v_method is not null then
    insert into public.supplier_payments
      (business_id, supplier_id, purchase_id, amount, method, reference, paid_at, idempotency_key, created_by, from_bill)
    values
      (v_business, v_supplier, v_id, v_total, v_method, nullif(btrim(coalesce(p -> 'paid' ->> 'reference', '')), ''),
       v_date, gen_random_uuid(), auth.uid(), true);
  end if;

  perform app.audit(v_business, 'purchase.bill_recorded', 'purchase', v_id::text,
                    jsonb_build_object('number', v_number, 'total', app.money_text(v_total), 'paid', v_method));
  return jsonb_build_object('id', v_id, 'number', v_number, 'supplier_id', v_supplier,
                            'total', app.money_text(v_total), 'replayed', false);
end
$$;

