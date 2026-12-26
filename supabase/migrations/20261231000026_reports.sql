-- Phase 6: reports. One entry point, consistent definitions:
--  * Sales are dated by their business day; credit notes (returns, voids) count negative on their
--    own day. "Net" is excluding VAT, "total" including VAT.
--  * Payments are dated by when the money moved (sale payments, later receipts, refunds).
--  * Purchases are posted supplier invoices by invoice date, less supplier returns by return date.
--  * Cost is the cost recorded on each sale line at the time of sale.
-- Sales reports need report.sales (or sale.view_all); purchases, VAT, cost and profit need
-- report.financial. Branch access is respected throughout.

create function public.business_report(p_business uuid, p_kind text, p_from date, p_to date, p_branch uuid default null)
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
begin
  if p_kind in ('sales_by_day', 'sales_by_month', 'sales_by_cashier', 'sales_by_product', 'sales_by_category',
                'payments_by_method') then
    if not v_sales then
      return jsonb_build_object('error', 'forbidden');
    end if;
  elsif p_kind in ('purchases_by_vendor', 'purchase_register', 'vat_summary') then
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
      from (select case when p_kind = 'sales_by_day' then to_char(s.business_date, 'YYYY-MM-DD')
                        else to_char(s.business_date, 'YYYY-MM') end period,
                   count(*) filter (where s.doc_type = 'invoice') invoices,
                   coalesce(-sum(s.grand_total) filter (where s.doc_type = 'credit_note'), 0) returns,
                   sum(s.taxable_total) net, sum(s.vat_total) vat, sum(s.grand_total) total
              from app.sales_in_range(p_business, p_from, p_to, p_branch) s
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
      from (select sp.method, count(*) n,
                   coalesce(sum(sp.amount) filter (where sp.amount > 0), 0) received,
                   coalesce(-sum(sp.amount) filter (where sp.amount < 0), 0) refunded
              from public.sale_payments sp
              join public.sales s on s.id = sp.sale_id
             where sp.business_id = p_business
               and (sp.received_at at time zone v_tz)::date between p_from and p_to
               and (p_branch is null or s.branch_id = p_branch) and app.can_access_branch(p_business, s.branch_id)
             group by sp.method) x;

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
             'supplier_invoice_no', x.inv_no, 'net', app.money_text(x.net), 'vat', app.money_text(x.vat),
             'total', app.money_text(x.total))
           order by x.d, x.kind, x.number), '[]'::jsonb)
      into v_rows
      from (select pu.invoice_date d, 'purchase' kind, pu.number, pu.supplier_id, pu.supplier_invoice_no inv_no,
                   pu.subtotal net, pu.vat_total vat, pu.grand_total total
              from public.purchases pu
             where pu.business_id = p_business and pu.status = 'posted' and pu.invoice_date between p_from and p_to
               and (p_branch is null or pu.branch_id = p_branch) and app.can_access_branch(p_business, pu.branch_id)
            union all
            select r.return_date, 'purchase_return', r.number, r.supplier_id, null, -r.subtotal, -r.vat_total, -r.grand_total
              from public.purchase_returns r
             where r.business_id = p_business and r.return_date between p_from and p_to
               and (p_branch is null or r.branch_id = p_branch) and app.can_access_branch(p_business, r.branch_id)) x
      join public.suppliers su on su.id = x.supplier_id;

  else -- vat_summary: output VAT by rate from sales, input VAT from purchases.
    select jsonb_build_object(
             'output', coalesce((select jsonb_agg(jsonb_build_object(
                          'tax_code', y.tax_code, 'rate', app.money_text(y.tax_rate),
                          'taxable', app.money_text(y.net), 'vat', app.money_text(y.vat)) order by y.tax_rate desc, y.tax_code)
                        from (select si.tax_code, si.tax_rate, sum(si.line_net) net, sum(si.line_vat) vat
                                from app.sales_in_range(p_business, p_from, p_to, p_branch) s
                                join public.sale_items si on si.sale_id = s.id
                               group by si.tax_code, si.tax_rate) y), '[]'::jsonb),
             'output_vat', app.money_text(coalesce((select sum(s.vat_total)
                              from app.sales_in_range(p_business, p_from, p_to, p_branch) s), 0)),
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
revoke all on function public.business_report(uuid, text, date, date, uuid) from public, anon;
grant execute on function public.business_report(uuid, text, date, date, uuid) to authenticated;
