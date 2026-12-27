-- 41: stock movement history links each movement to its document.
--   * sales and credit notes now return their number (before, only adjustments, purchases and supplier returns did)
--   * ref_parent_id: the purchase a supplier return belongs to, so the app can open it
--   * user_name: who made the movement

create or replace function public.item_movements(
  p_product uuid, p_variant uuid default null, p_branch uuid default null, p_limit int default 100, p_offset int default 0)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid;
  v_result   jsonb;
begin
  select business_id into v_business from public.products where id = p_product;
  if v_business is null or not app.has_permission(v_business, 'report.inventory') then
    perform app.raise_app_error('forbidden');
  end if;
  p_limit := least(greatest(coalesce(p_limit, 100), 1), 500);
  p_offset := greatest(coalesce(p_offset, 0), 0);

  with mv as (
    select m.*, sum(m.quantity) over (partition by m.branch_id order by m.server_received_at, m.id) balance_after
    from public.inventory_movements m
    where m.product_id = p_product and m.variant_id is not distinct from p_variant
      and (p_branch is null or m.branch_id = p_branch)
      and app.can_access_branch(v_business, m.branch_id)
  ), page as (
    select * from mv order by server_received_at desc, id desc limit p_limit offset p_offset
  )
  select jsonb_build_object(
    'total', (select count(*) from mv),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', pg.id, 'branch_id', pg.branch_id, 'type', pg.movement_type, 'quantity', app.money_text(pg.quantity),
        'unit_cost', app.money_text(pg.unit_cost, 4), 'balance_after', app.money_text(pg.balance_after),
        'ref_table', pg.ref_table, 'ref_id', pg.ref_id, 'reason', pg.reason, 'at', pg.server_received_at,
        'user_id', pg.user_id,
        'user_name', (select nullif(pr.full_name, '') from public.profiles pr where pr.id = pg.user_id),
        -- The purchase a supplier return belongs to (its page shows the return).
        'ref_parent_id', case when pg.ref_table = 'purchase_returns'
           then (select r.purchase_id from public.purchase_returns r where r.id = pg.ref_id) end,
        'ref_number', case pg.ref_table
           when 'stock_adjustments' then (select a.number from public.stock_adjustments a where a.id = pg.ref_id)
           when 'purchases' then (select pu.number from public.purchases pu where pu.id = pg.ref_id)
           when 'purchase_returns' then (select r.number from public.purchase_returns r where r.id = pg.ref_id)
           when 'sales' then (select s.invoice_number from public.sales s where s.id = pg.ref_id)
         end
      ) order by pg.server_received_at desc, pg.id desc) from page pg), '[]'::jsonb))
  into v_result;
  return v_result;
end
$$;
