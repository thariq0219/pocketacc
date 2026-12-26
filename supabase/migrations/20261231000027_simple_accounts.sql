-- Phase 6b: the Simple accounts edition.
--  * businesses.edition: 'full' (POS and stock) or 'simple' (no stock). Set by the platform admin.
--  * Bills: a supplier invoice without product lines (a purchase of kind 'bill') with an expense
--    category. Bills feed supplier balances, statements, purchase reports and VAT like any
--    purchase. "Paid now" records the supplier payment with it.
--  * Daily sales totals: what was sold on a day by payment method, typed in. A branch-day has
--    either typed totals or sales made in the app, never both, so nothing is counted twice.
--  * Reports gain profit and loss and expenses by category, and include the typed totals.

-- ---------------------------------------------------------------------------
-- Edition
-- ---------------------------------------------------------------------------
alter table public.businesses add column edition text not null default 'full' check (edition in ('full', 'simple'));

create function public.admin_set_edition(p_business uuid, p_edition text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old text;
begin
  if not app.is_platform_admin() then
    perform app.raise_app_error('forbidden');
  end if;
  if p_edition not in ('full', 'simple') then
    perform app.raise_app_error('invalid_edition');
  end if;
  select edition into v_old from public.businesses where id = p_business for update;
  if not found then
    perform app.raise_app_error('business_not_found');
  end if;
  update public.businesses set edition = p_edition where id = p_business;
  perform app.audit(p_business, 'business.edition', 'business', p_business::text,
                    jsonb_build_object('from', v_old, 'to', p_edition));
  return p_edition;
end
$$;
revoke all on function public.admin_set_edition(uuid, text) from public, anon;
grant execute on function public.admin_set_edition(uuid, text) to authenticated;

drop function public.my_memberships();
create function public.my_memberships()
returns table (
  business_id uuid, name_en text, name_ar text, business_status public.business_status,
  role_code text, branch_ids uuid[], access text, subdomain text, edition text
)
language sql
stable
security definer
set search_path = ''
as $$
  select b.id, b.name_en, b.name_ar, b.status, r.code, m.branch_ids, app.business_access(b.id), b.subdomain, b.edition
  from public.business_members m
  join public.businesses b on b.id = m.business_id
  join public.roles r on r.id = m.role_id
  where m.user_id = auth.uid() and m.status = 'active' and b.status <> 'rejected'
  order by b.name_en
$$;
revoke execute on function public.my_memberships() from public, anon;
grant execute on function public.my_memberships() to authenticated;

-- ---------------------------------------------------------------------------
-- Expense categories: built-in (business_id null) plus each business's own.
-- kind 'cost_of_sales' = goods bought to sell; 'expense' = running costs.
-- ---------------------------------------------------------------------------
create table public.expense_categories (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid references public.businesses (id),
  code        text,
  name_en     text not null check (length(btrim(name_en)) between 1 and 80),
  name_ar     text check (name_ar is null or length(name_ar) <= 80),
  kind        text not null check (kind in ('cost_of_sales', 'expense')),
  sort        int not null default 100,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now()
);
create unique index expense_categories_builtin_code on public.expense_categories (code) where business_id is null;
create unique index expense_categories_name on public.expense_categories (business_id, lower(name_en)) where business_id is not null;
alter table public.expense_categories enable row level security;
create policy expense_categories_select on public.expense_categories for select to authenticated
  using (business_id is null or app.is_member(business_id));
revoke insert, update, delete on public.expense_categories from anon, authenticated;

insert into public.expense_categories (code, name_en, name_ar, kind, sort) values
  ('goods',       'Goods for resale',         'بضائع لإعادة البيع',     'cost_of_sales', 10),
  ('rent',        'Rent',                     'الإيجار',                'expense', 20),
  ('salaries',    'Salaries and wages',       'الرواتب والأجور',        'expense', 30),
  ('utilities',   'Electricity and water',    'الكهرباء والماء',        'expense', 40),
  ('telecom',     'Phone and internet',       'الهاتف والإنترنت',       'expense', 50),
  ('transport',   'Transport and fuel',       'النقل والوقود',          'expense', 60),
  ('maintenance', 'Repairs and maintenance',  'الإصلاح والصيانة',       'expense', 70),
  ('marketing',   'Marketing',                'التسويق',                'expense', 80),
  ('government',  'Government fees',          'الرسوم الحكومية',        'expense', 90),
  ('bank',        'Bank charges',             'الرسوم البنكية',         'expense', 100),
  ('office',      'Office supplies',          'مستلزمات المكتب',        'expense', 110),
  ('other',       'Other expenses',           'مصروفات أخرى',           'expense', 900);

create function public.save_expense_category(p jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid := nullif(p ->> 'business_id', '')::uuid;
  v_id       uuid := nullif(p ->> 'id', '')::uuid;
  v_name     text := btrim(coalesce(p ->> 'name_en', ''));
  v_kind     text := coalesce(nullif(p ->> 'kind', ''), 'expense');
begin
  if not app.can_write(v_business, 'purchase.write') then
    perform app.raise_app_error('forbidden');
  end if;
  if length(v_name) < 1 or length(v_name) > 80 then
    perform app.raise_app_error('name_required');
  end if;
  if v_kind not in ('cost_of_sales', 'expense') then
    perform app.raise_app_error('invalid_category');
  end if;
  begin
    if v_id is null then
      insert into public.expense_categories (business_id, name_en, name_ar, kind)
      values (v_business, v_name, nullif(btrim(coalesce(p ->> 'name_ar', '')), ''), v_kind)
      returning id into v_id;
    else
      update public.expense_categories
         set name_en = v_name, name_ar = nullif(btrim(coalesce(p ->> 'name_ar', '')), ''), kind = v_kind,
             is_active = coalesce((p ->> 'is_active')::boolean, true)
       where id = v_id and business_id = v_business;
      if not found then
        perform app.raise_app_error('invalid_category');
      end if;
    end if;
  exception when unique_violation then
    perform app.raise_app_error('duplicate_name');
  end;
  return v_id;
end
$$;
revoke all on function public.save_expense_category(jsonb) from public, anon;
grant execute on function public.save_expense_category(jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Bills
-- ---------------------------------------------------------------------------
alter table public.purchases
  add column kind text not null default 'stock' check (kind in ('stock', 'bill')),
  add column category_id uuid references public.expense_categories (id),
  add column description text check (description is null or length(description) <= 300),
  add column idempotency_key uuid;
alter table public.purchases add constraint bill_has_category check (kind <> 'bill' or category_id is not null);
create unique index purchases_idempotency on public.purchases (business_id, idempotency_key) where idempotency_key is not null;

alter table public.supplier_payments add column from_bill boolean not null default false;

-- Posted purchases stay immutable; void_bill may cancel an unpaid bill (status only).
create or replace function app.block_posted_purchase_change()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_status text;
begin
  if tg_table_name = 'purchases' then
    if tg_op = 'UPDATE' and current_setting('app.allow_bill_void', true) = 'on' and old.kind = 'bill'
       and old.status = 'posted' and new.status = 'cancelled'
       and (to_jsonb(new) - '{status,updated_at,notes}'::text[]) = (to_jsonb(old) - '{status,updated_at,notes}'::text[]) then
      return new;
    end if;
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

-- Supplier payments stay append-only; the payment recorded with a bill goes when the bill is voided.
create function app.block_supplier_payment_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and current_setting('app.allow_bill_void', true) = 'on' and old.from_bill then
    return old;
  end if;
  perform app.raise_app_error('immutable_record', 'supplier_payments is append-only');
  return null;
end
$$;
drop trigger supplier_payments_immutable on public.supplier_payments;
create trigger supplier_payments_immutable before update or delete on public.supplier_payments
  for each row execute function app.block_supplier_payment_change();

-- save_bill(p) → {id, number, supplier_id, total, replayed}
--   {business_id, branch_id, supplier_id? | supplier_name?, invoice_date, supplier_invoice_no?,
--    category_id, description?, net, vat?, idempotency_key, paid?: {method, reference?}}
create function public.save_bill(p jsonb)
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

  if v_supplier is null then
    if length(v_sname) < 1 or length(v_sname) > 160 then
      perform app.raise_app_error('supplier_required');
    end if;
    select id into v_supplier from public.suppliers
     where business_id = v_business and lower(name) = lower(v_sname) order by created_at limit 1;
    if v_supplier is null then
      insert into public.suppliers (business_id, name) values (v_business, v_sname) returning id into v_supplier;
    end if;
  elsif not exists (select 1 from public.suppliers where id = v_supplier and business_id = v_business) then
    perform app.raise_app_error('supplier_required');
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
revoke all on function public.save_bill(jsonb) from public, anon;
grant execute on function public.save_bill(jsonb) to authenticated;

-- void_bill: a bill entered by mistake is cancelled (kept, audited). Refused once a later
-- payment was made against it; the payment recorded with it goes with it.
create function public.void_bill(p_purchase uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_p public.purchases%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  select * into v_p from public.purchases where id = p_purchase for update;
  if not found or not app.can_write(v_p.business_id, 'purchase.write')
     or not app.can_access_branch(v_p.business_id, v_p.branch_id) then
    perform app.raise_app_error('forbidden');
  end if;
  if v_p.kind <> 'bill' or v_p.status <> 'posted' then
    perform app.raise_app_error('not_voidable');
  end if;
  if length(v_reason) < 3 or length(v_reason) > 300 then
    perform app.raise_app_error('reason_required');
  end if;
  if exists (select 1 from public.supplier_payments sp where sp.purchase_id = p_purchase and not sp.from_bill) then
    perform app.raise_app_error('bill_has_payments');
  end if;
  perform set_config('app.allow_bill_void', 'on', true);
  delete from public.supplier_payments where purchase_id = p_purchase and from_bill;
  update public.purchases set status = 'cancelled' where id = p_purchase;
  perform set_config('app.allow_bill_void', 'off', true);
  perform app.audit(v_p.business_id, 'purchase.bill_voided', 'purchase', p_purchase::text,
                    jsonb_build_object('number', v_p.number, 'total', app.money_text(v_p.grand_total), 'reason', v_reason));
end
$$;
revoke all on function public.void_bill(uuid, text) from public, anon;
grant execute on function public.void_bill(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Daily sales totals
-- ---------------------------------------------------------------------------
insert into public.permissions (code, category, description) values
  ('sale.daily_totals', 'sales', 'Enter daily sales totals');
insert into public.role_permissions (role_id, permission_code)
select r.id, 'sale.daily_totals' from public.roles r
 where r.business_id is null and r.code in ('owner', 'manager');

create table public.daily_sales (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses (id),
  branch_id     uuid not null,
  business_date date not null,
  cash          numeric(14,3) not null default 0 check (cash >= 0),
  card          numeric(14,3) not null default 0 check (card >= 0),
  bank_transfer numeric(14,3) not null default 0 check (bank_transfer >= 0),
  credit        numeric(14,3) not null default 0 check (credit >= 0),
  total         numeric(14,3) generated always as (cash + card + bank_transfer + credit) stored,
  vat           numeric(14,3) not null default 0 check (vat >= 0),
  notes         text check (notes is null or length(notes) <= 300),
  version       int not null default 1,
  created_by    uuid references auth.users (id),
  updated_by    uuid references auth.users (id),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (business_id, branch_id, business_date),
  foreign key (business_id, branch_id) references public.branches (business_id, id),
  constraint vat_within_total check (vat <= cash + card + bank_transfer + credit)
);
alter table public.daily_sales enable row level security;
create policy daily_sales_select on public.daily_sales for select to authenticated
  using ((app.has_permission(business_id, 'sale.daily_totals') or app.has_permission(business_id, 'report.sales'))
         and app.can_access_branch(business_id, branch_id));
revoke insert, update, delete on public.daily_sales from anon, authenticated;

-- Typed totals in a date range, for the branches the user may see.
create function app.daily_sales_in_range(p_business uuid, p_from date, p_to date, p_branch uuid)
returns setof public.daily_sales
language sql
stable
security definer
set search_path = ''
as $$
  select d.* from public.daily_sales d
   where d.business_id = p_business and d.business_date between p_from and p_to
     and (p_branch is null or d.branch_id = p_branch) and app.can_access_branch(p_business, d.branch_id)
$$;
revoke all on function app.daily_sales_in_range(uuid, date, date, uuid) from public, anon;

-- A day with sales made in the app cannot also get typed totals, and the reverse.
create function app.block_sale_on_manual_day()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.daily_sales d
              where d.business_id = new.business_id and d.branch_id = new.branch_id
                and d.business_date = new.business_date) then
    perform app.raise_app_error('day_has_manual_totals');
  end if;
  return new;
end
$$;
revoke all on function app.block_sale_on_manual_day() from public, anon;
create trigger sales_block_manual_day before insert on public.sales
  for each row execute function app.block_sale_on_manual_day();

-- save_daily_sales(p) → {id, version} (all amounts zero removes the day)
--   {business_id, branch_id, business_date, cash, card, bank_transfer, credit, vat?, notes?, version?}
create function public.save_daily_sales(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid := nullif(p ->> 'business_id', '')::uuid;
  v_branch   uuid := nullif(p ->> 'branch_id', '')::uuid;
  v_date     date := nullif(p ->> 'business_date', '')::date;
  v_cash     numeric := coalesce(nullif(p ->> 'cash', '')::numeric, 0);
  v_card     numeric := coalesce(nullif(p ->> 'card', '')::numeric, 0);
  v_bank     numeric := coalesce(nullif(p ->> 'bank_transfer', '')::numeric, 0);
  v_credit   numeric := coalesce(nullif(p ->> 'credit', '')::numeric, 0);
  v_vat      numeric := coalesce(nullif(p ->> 'vat', '')::numeric, 0);
  v_old      public.daily_sales%rowtype;
  v_id       uuid;
  v_version  int;
begin
  if not app.can_write(v_business, 'sale.daily_totals') then
    perform app.raise_app_error('forbidden');
  end if;
  perform app.branch_ok(v_business, v_branch);
  if v_date is null or v_date > app.business_today(v_business) then
    perform app.raise_app_error('invalid_date');
  end if;
  if least(v_cash, v_card, v_bank, v_credit, v_vat) < 0
     or v_cash <> round(v_cash, 3) or v_card <> round(v_card, 3) or v_bank <> round(v_bank, 3)
     or v_credit <> round(v_credit, 3) or v_vat <> round(v_vat, 3)
     or v_vat > v_cash + v_card + v_bank + v_credit then
    perform app.raise_app_error('invalid_amount');
  end if;
  if v_vat > 0 and not (select vat_registered from public.businesses where id = v_business) then
    perform app.raise_app_error('vat_not_registered');
  end if;
  if exists (select 1 from public.sales s where s.business_id = v_business and s.branch_id = v_branch
                and s.business_date = v_date) then
    perform app.raise_app_error('day_has_sales');
  end if;

  select * into v_old from public.daily_sales
   where business_id = v_business and branch_id = v_branch and business_date = v_date for update;
  if found and v_old.version <> coalesce(nullif(p ->> 'version', '')::int, v_old.version) then
    perform app.raise_app_error('stale_version', 'Someone else changed this day; reload it');
  end if;

  if v_cash + v_card + v_bank + v_credit = 0 then
    if v_old.id is not null then
      delete from public.daily_sales where id = v_old.id;
      perform app.audit(v_business, 'daily_sales.removed', 'daily_sales', v_old.id::text,
                        jsonb_build_object('date', v_date, 'old_total', app.money_text(v_old.total)));
    end if;
    return jsonb_build_object('id', null, 'version', null);
  end if;

  if v_old.id is null then
    insert into public.daily_sales (business_id, branch_id, business_date, cash, card, bank_transfer, credit, vat, notes,
                                    created_by, updated_by)
    values (v_business, v_branch, v_date, v_cash, v_card, v_bank, v_credit, v_vat,
            nullif(btrim(coalesce(p ->> 'notes', '')), ''), auth.uid(), auth.uid())
    returning id, version into v_id, v_version;
  else
    update public.daily_sales
       set cash = v_cash, card = v_card, bank_transfer = v_bank, credit = v_credit, vat = v_vat,
           notes = nullif(btrim(coalesce(p ->> 'notes', '')), ''), version = version + 1, updated_by = auth.uid(),
           updated_at = now()
     where id = v_old.id
    returning id, version into v_id, v_version;
  end if;
  perform app.audit(v_business, 'daily_sales.saved', 'daily_sales', v_id::text,
                    jsonb_build_object('date', v_date, 'old_total', app.money_text(v_old.total),
                                       'total', app.money_text(v_cash + v_card + v_bank + v_credit),
                                       'vat', app.money_text(v_vat)));
  return jsonb_build_object('id', v_id, 'version', v_version);
end
$$;
revoke all on function public.save_daily_sales(jsonb) from public, anon;
grant execute on function public.save_daily_sales(jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Reports: typed daily totals count as sales of their day (by payment method; credit is not a
-- payment). New: expenses by category and profit and loss (financial).
-- Profit and loss = sales (excl. VAT) − cost of sales (cost recorded on app sales + bills for
-- goods) − expenses (other bills). Stock purchases are stock, not expenses.
-- ---------------------------------------------------------------------------
create or replace function public.business_report(p_business uuid, p_kind text, p_from date, p_to date, p_branch uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_sales boolean := app.has_permission(p_business, 'report.sales') or app.has_permission(p_business, 'sale.view_all');
  v_fin   boolean := app.has_permission(p_business, 'report.financial');
  v_tz    text;
  v_rows  jsonb;
  v_pl    record;
begin
  if p_kind in ('sales_by_day', 'sales_by_month', 'sales_by_cashier', 'sales_by_product', 'sales_by_category',
                'payments_by_method') then
    if not v_sales then
      return jsonb_build_object('error', 'forbidden');
    end if;
  elsif p_kind in ('purchases_by_vendor', 'purchase_register', 'vat_summary', 'expenses_by_category', 'profit_and_loss') then
    if not v_fin then
      return jsonb_build_object('error', 'forbidden');
    end if;
  else
    return jsonb_build_object('error', 'unknown_report');
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then
    return jsonb_build_object('error', 'invalid_date_range');
  end if;
  select timezone into v_tz from public.businesses where id = p_business;

  if p_kind in ('sales_by_day', 'sales_by_month') then
    select coalesce(jsonb_agg(jsonb_build_object(
             'period', x.period, 'invoices', x.invoices, 'returns', app.money_text(x.returns),
             'net', app.money_text(x.net), 'vat', app.money_text(x.vat), 'total', app.money_text(x.total))
           order by x.period), '[]'::jsonb)
      into v_rows
      from (select case when p_kind = 'sales_by_day' then to_char(u.d, 'YYYY-MM-DD') else to_char(u.d, 'YYYY-MM') end period,
                   sum(u.invoices)::int invoices, sum(u.returns) returns, sum(u.net) net, sum(u.vat) vat, sum(u.total) total
              from (select s.business_date d,
                           count(*) filter (where s.doc_type = 'invoice') invoices,
                           coalesce(-sum(s.grand_total) filter (where s.doc_type = 'credit_note'), 0) returns,
                           sum(s.taxable_total) net, sum(s.vat_total) vat, sum(s.grand_total) total
                      from app.sales_in_range(p_business, p_from, p_to, p_branch) s
                     group by s.business_date
                    union all
                    select ds.business_date, 0, 0, ds.total - ds.vat, ds.vat, ds.total
                      from app.daily_sales_in_range(p_business, p_from, p_to, p_branch) ds) u
             group by 1) x;

  elsif p_kind = 'sales_by_cashier' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'user_id', x.cashier_id, 'name', coalesce(nullif(pr.full_name, ''), '—'), 'invoices', x.invoices,
             'net', app.money_text(x.net), 'vat', app.money_text(x.vat), 'total', app.money_text(x.total))
           order by x.total desc), '[]'::jsonb)
      into v_rows
      from (select s.cashier_id, count(*) filter (where s.doc_type = 'invoice') invoices,
                   sum(s.taxable_total) net, sum(s.vat_total) vat, sum(s.grand_total) total
              from app.sales_in_range(p_business, p_from, p_to, p_branch) s
             group by s.cashier_id) x
      left join public.profiles pr on pr.id = x.cashier_id;

  elsif p_kind = 'sales_by_product' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'product_id', x.product_id, 'sku', x.sku, 'name_en', x.name_en, 'name_ar', x.name_ar,
             'quantity', app.money_text(x.qty), 'net', app.money_text(x.net), 'vat', app.money_text(x.vat),
             'total', app.money_text(x.total),
             'cost', case when v_fin then app.money_text(x.cost) end,
             'profit', case when v_fin then app.money_text(x.net - x.cost) end)
           order by x.total desc), '[]'::jsonb)
      into v_rows
      from (select si.product_id, min(si.sku) sku, min(si.name_en) name_en, min(si.name_ar) name_ar,
                   sum(si.quantity) qty, sum(si.line_net) net, sum(si.line_vat) vat, sum(si.line_total) total,
                   round(sum(si.quantity * si.unit_cost_snapshot), 3) cost
              from app.sales_in_range(p_business, p_from, p_to, p_branch) s
              join public.sale_items si on si.sale_id = s.id
             group by si.product_id) x;

  elsif p_kind = 'sales_by_category' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'category_id', x.category_id, 'name_en', coalesce(c.name_en, ''), 'name_ar', c.name_ar,
             'quantity', app.money_text(x.qty), 'net', app.money_text(x.net), 'vat', app.money_text(x.vat),
             'total', app.money_text(x.total),
             'cost', case when v_fin then app.money_text(x.cost) end,
             'profit', case when v_fin then app.money_text(x.net - x.cost) end)
           order by x.total desc), '[]'::jsonb)
      into v_rows
      from (select p.category_id, sum(si.quantity) qty, sum(si.line_net) net, sum(si.line_vat) vat,
                   sum(si.line_total) total, round(sum(si.quantity * si.unit_cost_snapshot), 3) cost
              from app.sales_in_range(p_business, p_from, p_to, p_branch) s
              join public.sale_items si on si.sale_id = s.id
              join public.products p on p.id = si.product_id
             group by p.category_id) x
      left join public.categories c on c.id = x.category_id;

  elsif p_kind = 'payments_by_method' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'method', x.method, 'count', x.n, 'received', app.money_text(x.received),
             'refunded', app.money_text(x.refunded), 'net', app.money_text(x.received - x.refunded))
           order by x.method), '[]'::jsonb)
      into v_rows
      from (select u.method, sum(u.n)::int n, sum(u.received) received, sum(u.refunded) refunded
              from (select sp.method, count(*) n,
                           coalesce(sum(sp.amount) filter (where sp.amount > 0), 0) received,
                           coalesce(-sum(sp.amount) filter (where sp.amount < 0), 0) refunded
                      from public.sale_payments sp
                      join public.sales s on s.id = sp.sale_id
                     where sp.business_id = p_business
                       and (sp.received_at at time zone v_tz)::date between p_from and p_to
                       and (p_branch is null or s.branch_id = p_branch) and app.can_access_branch(p_business, s.branch_id)
                     group by sp.method
                    union all
                    select m.method, 1, m.amount, 0
                      from app.daily_sales_in_range(p_business, p_from, p_to, p_branch) ds
                      cross join lateral (values ('cash', ds.cash), ('card', ds.card), ('bank_transfer', ds.bank_transfer))
                           as m(method, amount)
                     where m.amount > 0) u
             group by u.method) x;

  elsif p_kind = 'purchases_by_vendor' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'supplier_id', x.supplier_id, 'name', su.name, 'vat_number', su.vat_number, 'invoices', x.invoices,
             'net', app.money_text(x.net), 'vat', app.money_text(x.vat), 'total', app.money_text(x.total),
             'returns', app.money_text(x.ret_total))
           order by x.total desc), '[]'::jsonb)
      into v_rows
      from (select supplier_id, sum(invoices) invoices, sum(net) net, sum(vat) vat, sum(total) total,
                   sum(ret_total) ret_total
              from (select pu.supplier_id, count(*) invoices, sum(pu.subtotal) net, sum(pu.vat_total) vat,
                           sum(pu.grand_total) total, 0::numeric ret_total
                      from public.purchases pu
                     where pu.business_id = p_business and pu.status = 'posted'
                       and pu.invoice_date between p_from and p_to
                       and (p_branch is null or pu.branch_id = p_branch) and app.can_access_branch(p_business, pu.branch_id)
                     group by pu.supplier_id
                    union all
                    select r.supplier_id, 0, -sum(r.subtotal), -sum(r.vat_total), -sum(r.grand_total), sum(r.grand_total)
                      from public.purchase_returns r
                     where r.business_id = p_business and r.return_date between p_from and p_to
                       and (p_branch is null or r.branch_id = p_branch) and app.can_access_branch(p_business, r.branch_id)
                     group by r.supplier_id) u
             group by supplier_id) x
      join public.suppliers su on su.id = x.supplier_id;

  elsif p_kind = 'purchase_register' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'date', x.d, 'kind', x.kind, 'number', x.number, 'supplier', su.name, 'vat_number', su.vat_number,
             'supplier_invoice_no', x.inv_no, 'category', x.category, 'net', app.money_text(x.net),
             'vat', app.money_text(x.vat), 'total', app.money_text(x.total))
           order by x.d, x.kind, x.number), '[]'::jsonb)
      into v_rows
      from (select pu.invoice_date d, case when pu.kind = 'bill' then 'bill' else 'purchase' end kind, pu.number,
                   pu.supplier_id, pu.supplier_invoice_no inv_no, ec.name_en category,
                   pu.subtotal net, pu.vat_total vat, pu.grand_total total
              from public.purchases pu
              left join public.expense_categories ec on ec.id = pu.category_id
             where pu.business_id = p_business and pu.status = 'posted' and pu.invoice_date between p_from and p_to
               and (p_branch is null or pu.branch_id = p_branch) and app.can_access_branch(p_business, pu.branch_id)
            union all
            select r.return_date, 'purchase_return', r.number, r.supplier_id, null, null,
                   -r.subtotal, -r.vat_total, -r.grand_total
              from public.purchase_returns r
             where r.business_id = p_business and r.return_date between p_from and p_to
               and (p_branch is null or r.branch_id = p_branch) and app.can_access_branch(p_business, r.branch_id)) x
      join public.suppliers su on su.id = x.supplier_id;

  elsif p_kind = 'expenses_by_category' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'category_id', x.category_id, 'code', ec.code, 'name_en', ec.name_en, 'name_ar', ec.name_ar,
             'type', ec.kind, 'bills', x.bills, 'net', app.money_text(x.net), 'vat', app.money_text(x.vat),
             'total', app.money_text(x.total))
           order by ec.kind, ec.sort, ec.name_en), '[]'::jsonb)
      into v_rows
      from (select pu.category_id, count(*) bills, sum(pu.subtotal) net, sum(pu.vat_total) vat, sum(pu.grand_total) total
              from public.purchases pu
             where pu.business_id = p_business and pu.status = 'posted' and pu.kind = 'bill'
               and pu.invoice_date between p_from and p_to
               and (p_branch is null or pu.branch_id = p_branch) and app.can_access_branch(p_business, pu.branch_id)
             group by pu.category_id) x
      join public.expense_categories ec on ec.id = x.category_id;

  elsif p_kind = 'profit_and_loss' then
    select coalesce((select sum(s.taxable_total) from app.sales_in_range(p_business, p_from, p_to, p_branch) s), 0)
           + coalesce((select sum(ds.total - ds.vat) from app.daily_sales_in_range(p_business, p_from, p_to, p_branch) ds), 0)
             as sales,
           coalesce((select round(sum(si.quantity * si.unit_cost_snapshot), 3)
                       from app.sales_in_range(p_business, p_from, p_to, p_branch) s
                       join public.sale_items si on si.sale_id = s.id), 0)
           + coalesce((select sum(pu.subtotal) from public.purchases pu
                        join public.expense_categories ec on ec.id = pu.category_id
                       where pu.business_id = p_business and pu.status = 'posted' and pu.kind = 'bill'
                         and ec.kind = 'cost_of_sales' and pu.invoice_date between p_from and p_to
                         and (p_branch is null or pu.branch_id = p_branch)
                         and app.can_access_branch(p_business, pu.branch_id)), 0) as cost
      into v_pl;
    select coalesce(jsonb_agg(jsonb_build_object('category_id', x.category_id, 'code', ec.code, 'name_en', ec.name_en,
                                                 'name_ar', ec.name_ar, 'amount', app.money_text(x.net))
                              order by ec.sort, ec.name_en), '[]'::jsonb)
      into v_rows
      from (select pu.category_id, sum(pu.subtotal) net from public.purchases pu
             where pu.business_id = p_business and pu.status = 'posted' and pu.kind = 'bill'
               and pu.invoice_date between p_from and p_to
               and (p_branch is null or pu.branch_id = p_branch) and app.can_access_branch(p_business, pu.branch_id)
             group by pu.category_id) x
      join public.expense_categories ec on ec.id = x.category_id
     where ec.kind = 'expense';
    return jsonb_build_object('kind', p_kind, 'from', p_from, 'to', p_to, 'summary', jsonb_build_object(
      'sales', app.money_text(v_pl.sales), 'cost_of_sales', app.money_text(v_pl.cost),
      'gross_profit', app.money_text(v_pl.sales - v_pl.cost), 'expenses', v_rows,
      'expenses_total', app.money_text(coalesce((select sum((e ->> 'amount')::numeric) from jsonb_array_elements(v_rows) e), 0)),
      'net_profit', app.money_text(v_pl.sales - v_pl.cost
                                   - coalesce((select sum((e ->> 'amount')::numeric) from jsonb_array_elements(v_rows) e), 0))));

  else -- vat_summary: output VAT by rate from sales (typed daily totals as one line), input VAT from purchases.
    select jsonb_build_object(
             'output', coalesce((select jsonb_agg(jsonb_build_object(
                          'tax_code', y.tax_code, 'rate', app.money_text(y.tax_rate),
                          'taxable', app.money_text(y.net), 'vat', app.money_text(y.vat)) order by y.ord, y.tax_rate desc, y.tax_code)
                        from (select 0 ord, si.tax_code, si.tax_rate, sum(si.line_net) net, sum(si.line_vat) vat
                                from app.sales_in_range(p_business, p_from, p_to, p_branch) s
                                join public.sale_items si on si.sale_id = s.id
                               group by si.tax_code, si.tax_rate
                              union all
                              select 1, 'DAILY_TOTALS', null, sum(ds.total - ds.vat), sum(ds.vat)
                                from app.daily_sales_in_range(p_business, p_from, p_to, p_branch) ds
                              having count(*) > 0) y), '[]'::jsonb),
             'output_vat', app.money_text(
                 coalesce((select sum(s.vat_total) from app.sales_in_range(p_business, p_from, p_to, p_branch) s), 0)
               + coalesce((select sum(ds.vat) from app.daily_sales_in_range(p_business, p_from, p_to, p_branch) ds), 0)),
             'input_net', app.money_text(z.net), 'input_vat', app.money_text(z.vat))
      into v_rows
      from (select coalesce(sum(net), 0) net, coalesce(sum(vat), 0) vat
              from (select pu.subtotal net, pu.vat_total vat from public.purchases pu
                     where pu.business_id = p_business and pu.status = 'posted' and pu.invoice_date between p_from and p_to
                       and (p_branch is null or pu.branch_id = p_branch) and app.can_access_branch(p_business, pu.branch_id)
                    union all
                    select -r.subtotal, -r.vat_total from public.purchase_returns r
                     where r.business_id = p_business and r.return_date between p_from and p_to
                       and (p_branch is null or r.branch_id = p_branch) and app.can_access_branch(p_business, r.branch_id)) u) z;
    v_rows := v_rows || jsonb_build_object('net_vat',
      app.money_text((v_rows ->> 'output_vat')::numeric - (v_rows ->> 'input_vat')::numeric));
    return jsonb_build_object('kind', p_kind, 'from', p_from, 'to', p_to, 'summary', v_rows);
  end if;

  return jsonb_build_object('kind', p_kind, 'from', p_from, 'to', p_to, 'rows', v_rows, 'financial', v_fin);
end
$$;
