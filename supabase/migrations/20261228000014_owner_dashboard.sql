-- Phase 4b: owner "lite" dashboard. One read-only RPC that gives an owner (or any member with
-- report.sales / sale.view_all) the day at a glance on a phone. Costs are never returned.

create function public.owner_dashboard(p_business uuid, p_date date default null, p_branch uuid default null)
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
    select s.customer_id, coalesce(c.name, '') name, sum(s.balance_due) bal
      from public.sales s left join public.customers c on c.id = s.customer_id
     where s.business_id = p_business and s.customer_id is not null
       and (p_branch is null or s.branch_id = p_branch) and app.can_access_branch(p_business, s.branch_id)
     group by s.customer_id, c.name
    having sum(s.balance_due) > 0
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

revoke all on function public.owner_dashboard(uuid, date, uuid) from public, anon;
grant execute on function public.owner_dashboard(uuid, date, uuid) to authenticated;
