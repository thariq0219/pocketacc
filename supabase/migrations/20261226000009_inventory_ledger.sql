-- Phase 3: immutable inventory ledger, derived stock balances, discrepancies, adjustments.
-- Design: docs/INVENTORY_RECONCILIATION.md. Rules:
--   * inventory_movements is append-only (UPDATE/DELETE blocked) and is the source of truth.
--   * stock_balances is a cache maintained ONLY by the AFTER INSERT trigger; rebuildable.
--   * One movement per source document line (unique index) → stock is never deducted twice.
--   * Negative stock is permitted; going below zero opens a stock_discrepancies row.

create table public.inventory_movements (
  id                 uuid primary key default gen_random_uuid(),
  business_id        uuid not null references public.businesses (id),
  branch_id          uuid not null,
  product_id         uuid not null,
  variant_id         uuid,
  variant_key        uuid generated always as (coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid)) stored,
  movement_type      text not null check (movement_type in
                       ('opening', 'purchase_receipt', 'supplier_return', 'sale', 'customer_return',
                        'transfer_out', 'transfer_in', 'adjustment_add', 'adjustment_remove', 'damaged')),
  quantity           numeric(14,3) not null check (quantity <> 0),
  unit_cost          numeric(14,4) check (unit_cost is null or unit_cost >= 0),
  ref_table          text not null,
  ref_id             uuid not null,
  ref_line_id        uuid,
  reason             text,
  user_id            uuid,
  device_id          uuid,
  device_created_at  timestamptz,
  server_received_at timestamptz not null default now(),
  constraint movement_sign check (
    (movement_type in ('opening', 'purchase_receipt', 'customer_return', 'transfer_in', 'adjustment_add') and quantity > 0)
    or (movement_type in ('sale', 'supplier_return', 'transfer_out', 'adjustment_remove', 'damaged') and quantity < 0)),
  foreign key (business_id, branch_id) references public.branches (business_id, id),
  foreign key (business_id, product_id) references public.products (business_id, id),
  foreign key (business_id, variant_id) references public.product_variants (business_id, id)
);

create unique index inventory_movements_once on public.inventory_movements
  (business_id, ref_table, ref_id, coalesce(ref_line_id, '00000000-0000-0000-0000-000000000000'::uuid), product_id, variant_key);
create index inventory_movements_item_idx on public.inventory_movements
  (business_id, product_id, variant_key, branch_id, server_received_at desc);
create index inventory_movements_ref_idx on public.inventory_movements (business_id, ref_table, ref_id);

create trigger inventory_movements_immutable before update or delete on public.inventory_movements
  for each row execute function app.block_mutation();

create table public.stock_balances (
  business_id      uuid not null,
  branch_id        uuid not null,
  product_id       uuid not null,
  variant_id       uuid,
  variant_key      uuid not null,
  on_hand          numeric(14,3) not null default 0,
  avg_cost         numeric(14,4) not null default 0,
  last_movement_at timestamptz,
  version          bigint not null default 0,
  primary key (business_id, branch_id, product_id, variant_key),
  foreign key (business_id, branch_id) references public.branches (business_id, id),
  foreign key (business_id, product_id) references public.products (business_id, id)
);

create table public.stock_discrepancies (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses (id),
  branch_id     uuid not null,
  product_id    uuid not null,
  variant_id    uuid,
  variant_key   uuid not null,
  kind          text not null check (kind in ('negative_stock', 'count_variance')),
  quantity      numeric(14,3) not null,
  movement_id   uuid not null,
  detected_at   timestamptz not null default now(),
  resolved_at   timestamptz,
  resolution_ref uuid,
  foreign key (business_id, product_id) references public.products (business_id, id)
);
create index stock_discrepancies_open_idx on public.stock_discrepancies (business_id, branch_id) where resolved_at is null;

-- BEFORE INSERT: outgoing movements are valued at the current average cost (COGS).
-- Read-only: no side effects here, so a rejected insert never touches balances.
create function app.movement_fill_cost()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.unit_cost is null then
    select sb.avg_cost into new.unit_cost from public.stock_balances sb
     where sb.business_id = new.business_id and sb.branch_id = new.branch_id
       and sb.product_id = new.product_id and sb.variant_key = new.variant_key;
    new.unit_cost := coalesce(new.unit_cost, 0);
  end if;
  return new;
end
$$;
create trigger inventory_movements_fill_cost before insert on public.inventory_movements
  for each row execute function app.movement_fill_cost();

-- AFTER INSERT: apply the movement to the balance (row-locked → concurrency-safe).
create function app.movement_apply()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old  numeric(14,3);
  v_cost numeric(14,4);
  v_new  numeric(14,3);
  v_base numeric(14,3);
begin
  insert into public.stock_balances (business_id, branch_id, product_id, variant_id, variant_key)
  values (new.business_id, new.branch_id, new.product_id, new.variant_id, new.variant_key)
  on conflict do nothing;

  select on_hand, avg_cost into v_old, v_cost from public.stock_balances
   where business_id = new.business_id and branch_id = new.branch_id
     and product_id = new.product_id and variant_key = new.variant_key
   for update;

  v_new := v_old + new.quantity;

  -- Weighted moving average, only for movements that bring in stock at a known cost.
  -- Negative on-hand is excluded so a receipt after overselling is not distorted.
  if new.movement_type in ('opening', 'purchase_receipt', 'transfer_in') then
    v_base := greatest(v_old, 0);
    v_cost := round((v_base * v_cost + new.quantity * new.unit_cost) / (v_base + new.quantity), 4);
  end if;

  update public.stock_balances
     set on_hand = v_new, avg_cost = v_cost,
         last_movement_at = greatest(coalesce(last_movement_at, new.server_received_at), new.server_received_at),
         version = version + 1
   where business_id = new.business_id and branch_id = new.branch_id
     and product_id = new.product_id and variant_key = new.variant_key;

  if v_old >= 0 and v_new < 0 then
    insert into public.stock_discrepancies
      (business_id, branch_id, product_id, variant_id, variant_key, kind, quantity, movement_id)
    values (new.business_id, new.branch_id, new.product_id, new.variant_id, new.variant_key, 'negative_stock', v_new, new.id);
  elsif v_new >= 0 then
    update public.stock_discrepancies
       set resolved_at = now(), resolution_ref = new.id
     where business_id = new.business_id and branch_id = new.branch_id and product_id = new.product_id
       and variant_key = new.variant_key and kind = 'negative_stock' and resolved_at is null;
  end if;
  return null;
end
$$;
create trigger inventory_movements_apply after insert on public.inventory_movements
  for each row execute function app.movement_apply();

-- Internal: validate the item and insert one movement. Only called from SECURITY DEFINER RPCs.
create function app.post_movement(
  p_business uuid, p_branch uuid, p_product uuid, p_variant uuid, p_type text, p_qty numeric,
  p_cost numeric, p_ref_table text, p_ref_id uuid, p_ref_line uuid, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_p public.products%rowtype;
begin
  select * into v_p from public.products where id = p_product and business_id = p_business;
  if not found then
    perform app.raise_app_error('product_not_found');
  end if;
  if v_p.has_variants and p_variant is null then
    perform app.raise_app_error('variant_required', v_p.sku);
  end if;
  if not v_p.has_variants and p_variant is not null then
    perform app.raise_app_error('variant_not_allowed', v_p.sku);
  end if;
  if p_variant is not null and not exists (
      select 1 from public.product_variants v where v.id = p_variant and v.product_id = p_product and v.business_id = p_business) then
    perform app.raise_app_error('variant_not_found');
  end if;
  if not v_p.track_stock then
    return;   -- services / non-stock items: no ledger entries
  end if;

  insert into public.inventory_movements
    (business_id, branch_id, product_id, variant_id, movement_type, quantity, unit_cost,
     ref_table, ref_id, ref_line_id, reason, user_id)
  values
    (p_business, p_branch, p_product, p_variant, p_type, p_qty, p_cost,
     p_ref_table, p_ref_id, p_ref_line, p_reason, auth.uid());
end
$$;

-- Maintenance: rebuild balances from the ledger (proves the cache equals the ledger).
create function app.rebuild_stock_balances(p_business uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.stock_balances sb
     set on_hand = coalesce((select sum(m.quantity) from public.inventory_movements m
                             where m.business_id = sb.business_id and m.branch_id = sb.branch_id
                               and m.product_id = sb.product_id and m.variant_key = sb.variant_key), 0)
   where sb.business_id = p_business;
end
$$;

-- ---------------------------------------------------------------------------
-- Stock adjustments (opening stock, counts, damage, corrections)
-- ---------------------------------------------------------------------------
create table public.stock_adjustments (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null references public.businesses (id),
  branch_id       uuid not null,
  number          text not null,
  reason_code     text not null check (reason_code in
                    ('opening', 'count', 'damaged', 'expired', 'lost', 'found', 'correction', 'other')),
  notes           text check (notes is null or length(notes) <= 1000),
  idempotency_key uuid not null,
  created_by      uuid not null references auth.users (id),
  created_at      timestamptz not null default now(),
  unique (business_id, id),
  unique (business_id, number),
  unique (business_id, idempotency_key),
  foreign key (business_id, branch_id) references public.branches (business_id, id)
);

create table public.stock_adjustment_items (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null,
  adjustment_id uuid not null,
  line_no       int not null,
  product_id    uuid not null,
  variant_id    uuid,
  mode          text not null check (mode in ('delta', 'count')),
  system_qty    numeric(14,3) not null,
  counted_qty   numeric(14,3),
  quantity      numeric(14,3) not null,     -- applied delta (may be 0 for a matching count)
  unit_cost     numeric(14,4),
  unique (adjustment_id, line_no),
  foreign key (business_id, adjustment_id) references public.stock_adjustments (business_id, id),
  foreign key (business_id, product_id) references public.products (business_id, id)
);

create trigger stock_adjustments_immutable before update or delete on public.stock_adjustments
  for each row execute function app.block_mutation();
create trigger stock_adjustment_items_immutable before update or delete on public.stock_adjustment_items
  for each row execute function app.block_mutation();

create function public.post_stock_adjustment(p jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid := (p ->> 'business_id')::uuid;
  v_branch   uuid := (p ->> 'branch_id')::uuid;
  v_reason   text := p ->> 'reason_code';
  v_key      uuid := (p ->> 'idempotency_key')::uuid;
  v_id       uuid;
  v_line     jsonb;
  v_no       int := 0;
  v_product  uuid;
  v_variant  uuid;
  v_vkey     uuid;
  v_mode     text;
  v_system   numeric(14,3);
  v_delta    numeric(14,3);
  v_counted  numeric(14,3);
  v_cost     numeric(14,4);
  v_type     text;
  v_item_id  uuid;
begin
  if not app.can_write(v_business, 'inventory.adjust') then
    perform app.raise_app_error('forbidden');
  end if;
  if not app.can_access_branch(v_business, v_branch)
     or not exists (select 1 from public.branches b where b.id = v_branch and b.business_id = v_business) then
    perform app.raise_app_error('branch_not_in_business');
  end if;
  if v_key is null then
    perform app.raise_app_error('idempotency_key_required');
  end if;

  -- Idempotent: a retry returns the existing document and changes nothing.
  select id into v_id from public.stock_adjustments where business_id = v_business and idempotency_key = v_key;
  if found then
    return v_id;
  end if;

  if jsonb_typeof(p -> 'lines') <> 'array' or jsonb_array_length(p -> 'lines') = 0 then
    perform app.raise_app_error('lines_required');
  end if;
  if jsonb_array_length(p -> 'lines') > 500 then
    perform app.raise_app_error('too_many_lines');
  end if;

  insert into public.stock_adjustments (business_id, branch_id, number, reason_code, notes, idempotency_key, created_by)
  values (v_business, v_branch,
          app.next_document_number(v_business, 'adjustment', v_branch, app.business_today(v_business)),
          v_reason, nullif(btrim(p ->> 'notes'), ''), v_key, auth.uid())
  returning id into v_id;

  for v_line in select * from jsonb_array_elements(p -> 'lines') loop
    v_no := v_no + 1;
    v_product := (v_line ->> 'product_id')::uuid;
    v_variant := nullif(v_line ->> 'variant_id', '')::uuid;
    v_vkey := coalesce(v_variant, '00000000-0000-0000-0000-000000000000'::uuid);
    v_mode := coalesce(v_line ->> 'mode', 'delta');
    if not exists (select 1 from public.products pr where pr.id = v_product and pr.business_id = v_business) then
      perform app.raise_app_error('product_not_found', 'line ' || v_no);
    end if;

    -- Lock (or create) the balance so a concurrent sale cannot slip between read and write.
    insert into public.stock_balances (business_id, branch_id, product_id, variant_id, variant_key)
    select v_business, v_branch, v_product, v_variant, v_vkey
    where exists (select 1 from public.products pr where pr.id = v_product and pr.business_id = v_business)
    on conflict do nothing;
    select on_hand into v_system from public.stock_balances
     where business_id = v_business and branch_id = v_branch and product_id = v_product and variant_key = v_vkey
     for update;
    v_system := coalesce(v_system, 0);

    if v_mode = 'count' then
      v_counted := (v_line ->> 'counted_qty')::numeric;
      if v_counted is null or v_counted < 0 then
        perform app.raise_app_error('invalid_quantity', 'line ' || v_no);
      end if;
      v_delta := v_counted - v_system;
    else
      v_counted := null;
      v_delta := (v_line ->> 'quantity')::numeric;
      if v_delta is null or v_delta = 0 then
        perform app.raise_app_error('invalid_quantity', 'line ' || v_no);
      end if;
    end if;

    v_type := case
      when v_delta = 0 then null
      when v_reason = 'opening' then 'opening'
      when v_reason in ('damaged', 'expired') then 'damaged'
      when v_delta > 0 then 'adjustment_add'
      else 'adjustment_remove' end;

    if v_reason = 'opening' then
      if v_delta < 0 then
        perform app.raise_app_error('invalid_quantity', 'Opening stock must be positive');
      end if;
      if exists (select 1 from public.inventory_movements m where m.business_id = v_business and m.branch_id = v_branch
                 and m.product_id = v_product and m.variant_key = v_vkey) then
        perform app.raise_app_error('opening_exists', 'Item already has stock movements; use an adjustment');
      end if;
    end if;
    if v_type = 'damaged' and v_delta > 0 then
      perform app.raise_app_error('invalid_quantity', 'Damaged/expired must reduce stock');
    end if;

    -- Incoming stock needs a cost (given, or the product/variant purchase price).
    v_cost := case when v_delta > 0 then coalesce(
                (v_line ->> 'unit_cost')::numeric,
                (select pv.purchase_price from public.product_variants pv where pv.id = v_variant),
                (select pr.purchase_price from public.products pr where pr.id = v_product), 0)
              else null end;
    if v_cost is not null and v_cost < 0 then
      perform app.raise_app_error('invalid_cost');
    end if;

    insert into public.stock_adjustment_items
      (business_id, adjustment_id, line_no, product_id, variant_id, mode, system_qty, counted_qty, quantity, unit_cost)
    values (v_business, v_id, v_no, v_product, v_variant, v_mode, v_system, v_counted, v_delta, v_cost)
    returning id into v_item_id;

    if v_type is not null then
      perform app.post_movement(v_business, v_branch, v_product, v_variant, v_type, v_delta, v_cost,
                                'stock_adjustments', v_id, v_item_id, v_reason);
    end if;
  end loop;

  perform app.audit(v_business, 'stock.adjusted', 'stock_adjustment', v_id::text,
                    jsonb_build_object('reason', v_reason, 'lines', v_no));
  return v_id;
end
$$;

-- ---------------------------------------------------------------------------
-- RLS + grants. Balances: quantities visible to members (POS needs them); avg_cost is
-- not granted (costs come from stock_report for users with report.inventory).
-- ---------------------------------------------------------------------------
alter table public.inventory_movements enable row level security;
alter table public.stock_balances enable row level security;
alter table public.stock_discrepancies enable row level security;
alter table public.stock_adjustments enable row level security;
alter table public.stock_adjustment_items enable row level security;

revoke all on public.inventory_movements, public.stock_balances, public.stock_discrepancies,
  public.stock_adjustments, public.stock_adjustment_items from anon, authenticated;

grant select on public.inventory_movements, public.stock_discrepancies,
  public.stock_adjustments, public.stock_adjustment_items to authenticated;
grant select (business_id, branch_id, product_id, variant_id, on_hand, last_movement_at, version)
  on public.stock_balances to authenticated;

create policy inventory_movements_select on public.inventory_movements for select to authenticated
  using (app.has_permission(business_id, 'report.inventory'));
create policy stock_balances_select on public.stock_balances for select to authenticated
  using (app.is_member(business_id) and app.can_access_branch(business_id, branch_id));
create policy stock_discrepancies_select on public.stock_discrepancies for select to authenticated
  using (app.has_permission(business_id, 'report.inventory'));
create policy stock_adjustments_select on public.stock_adjustments for select to authenticated
  using (app.has_permission(business_id, 'report.inventory'));
create policy stock_adjustment_items_select on public.stock_adjustment_items for select to authenticated
  using (app.has_permission(business_id, 'report.inventory'));

revoke execute on function public.post_stock_adjustment(jsonb) from public, anon;
grant execute on function public.post_stock_adjustment(jsonb) to authenticated;
