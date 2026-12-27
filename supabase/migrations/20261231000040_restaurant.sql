-- 40: Restaurant edition, quick service (docs/RESTAURANT.md).
--   * edition 'restaurant': the Full edition plus order types, menu options and kitchen tickets
--   * menu options: groups (Size, Extras…) with a min/max choice, options with an added price, attached to products
--   * kitchen stations: where each category's items are printed; a printer address per station and branch
--   * sales carry the order type, order number and car / customer details; lines carry options and a kitchen note
-- Writes go through the RPCs below (no direct table writes); everything is readable by members.

alter table public.businesses drop constraint businesses_edition_check;
alter table public.businesses add constraint businesses_edition_check check (edition in ('full', 'simple', 'restaurant'));

-- ── Menu options ──────────────────────────────────────────────────────────────
create table public.modifier_groups (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id),
  name_en     text not null check (length(btrim(name_en)) between 1 and 60),
  name_ar     text check (name_ar is null or length(name_ar) <= 60),
  min_select  int not null default 0 check (min_select between 0 and 20),
  max_select  int not null default 1 check (max_select between 1 and 20),
  sort_order  int not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (business_id, id),
  check (min_select <= max_select)
);

create table public.modifier_options (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  group_id    uuid not null,
  name_en     text not null check (length(btrim(name_en)) between 1 and 60),
  name_ar     text check (name_ar is null or length(name_ar) <= 60),
  price_delta numeric(14,3) not null default 0 check (price_delta >= 0 and price_delta < 10000),
  sort_order  int not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, group_id) references public.modifier_groups (business_id, id)
);
create index modifier_options_group on public.modifier_options (group_id);

create table public.product_modifier_groups (
  business_id uuid not null,
  product_id  uuid not null,
  group_id    uuid not null,
  sort_order  int not null default 0,
  primary key (product_id, group_id),
  foreign key (business_id, product_id) references public.products (business_id, id),
  foreign key (business_id, group_id) references public.modifier_groups (business_id, id)
);
create index product_modifier_groups_business on public.product_modifier_groups (business_id);

-- ── Kitchen stations ──────────────────────────────────────────────────────────
create table public.kitchen_stations (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id),
  name        text not null check (length(btrim(name)) between 1 and 40),
  sort_order  int not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (business_id, id)
);
create unique index kitchen_stations_name on public.kitchen_stations (business_id, lower(btrim(name))) where is_active;

-- The printer for a station in one branch: a network ESC/POS printer reached through the print helper.
create table public.kitchen_printers (
  business_id uuid not null,
  station_id  uuid not null,
  branch_id   uuid not null,
  host        text not null check (host ~ '^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$'),
  port        int not null default 9100 check (port between 1 and 65535),
  paper_width int not null default 80 check (paper_width in (58, 80)),
  copies      int not null default 1 check (copies between 1 and 3),
  updated_at  timestamptz not null default now(),
  primary key (station_id, branch_id),
  foreign key (business_id, station_id) references public.kitchen_stations (business_id, id),
  foreign key (business_id, branch_id) references public.branches (business_id, id)
);
create index kitchen_printers_business on public.kitchen_printers (business_id);

-- Items print at their category's station; a category without one prints no kitchen ticket.
alter table public.categories add column kitchen_station_id uuid;
alter table public.categories add constraint categories_kitchen_station
  foreign key (business_id, kitchen_station_id) references public.kitchen_stations (business_id, id);

-- ── Order details ─────────────────────────────────────────────────────────────
alter table public.sales
  add column order_type   text check (order_type in ('takeaway', 'dine_in', 'car')),
  add column order_number text check (order_number is null or length(order_number) <= 12),
  add column order_ref    text check (order_ref is null or length(order_ref) <= 60);
alter table public.sale_items
  add column modifiers jsonb check (modifiers is null or jsonb_typeof(modifiers) = 'array'),
  add column note      text check (note is null or length(note) <= 140);

-- ── Access ────────────────────────────────────────────────────────────────────
alter table public.modifier_groups enable row level security;
alter table public.modifier_options enable row level security;
alter table public.product_modifier_groups enable row level security;
alter table public.kitchen_stations enable row level security;
alter table public.kitchen_printers enable row level security;
create policy modifier_groups_select on public.modifier_groups for select to authenticated using (app.is_member(business_id));
create policy modifier_options_select on public.modifier_options for select to authenticated using (app.is_member(business_id));
create policy product_modifier_groups_select on public.product_modifier_groups for select to authenticated
  using (app.is_member(business_id));
create policy kitchen_stations_select on public.kitchen_stations for select to authenticated using (app.is_member(business_id));
create policy kitchen_printers_select on public.kitchen_printers for select to authenticated using (app.is_member(business_id));
grant select on public.modifier_groups, public.modifier_options, public.product_modifier_groups,
  public.kitchen_stations, public.kitchen_printers to authenticated;

-- ── RPCs ──────────────────────────────────────────────────────────────────────

-- save_modifier_group: a group and its full option list. Options left out are deactivated (sales keep their names).
create function public.save_modifier_group(p jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid := (p ->> 'business_id')::uuid;
  v_id       uuid := nullif(p ->> 'id', '')::uuid;
  v_opt      jsonb;
  v_opt_id   uuid;
  v_keep     uuid[] := '{}'::uuid[];
  v_price    numeric;
  v_n        int := 0;
begin
  if not app.can_write(v_business, 'product.write') then
    perform app.raise_app_error('forbidden');
  end if;
  if jsonb_typeof(p -> 'options') is distinct from 'array' or jsonb_array_length(p -> 'options') = 0
     or jsonb_array_length(p -> 'options') > 50 then
    perform app.raise_app_error('options_required');
  end if;
  if length(btrim(coalesce(p ->> 'name_en', ''))) not between 1 and 60 then
    perform app.raise_app_error('name_required');
  end if;
  if coalesce(nullif(p ->> 'min_select', '')::int, 0) not between 0 and 20
     or coalesce(nullif(p ->> 'max_select', '')::int, 1) not between 1 and 20
     or coalesce(nullif(p ->> 'min_select', '')::int, 0) > coalesce(nullif(p ->> 'max_select', '')::int, 1) then
    perform app.raise_app_error('invalid_selection_range');
  end if;

  if v_id is null then
    insert into public.modifier_groups (business_id, name_en, name_ar, min_select, max_select, sort_order, is_active)
    values (v_business, btrim(p ->> 'name_en'), nullif(btrim(p ->> 'name_ar'), ''),
            coalesce(nullif(p ->> 'min_select', '')::int, 0), coalesce(nullif(p ->> 'max_select', '')::int, 1),
            coalesce(nullif(p ->> 'sort_order', '')::int, 0), coalesce(nullif(p ->> 'is_active', '')::boolean, true))
    returning id into v_id;
  else
    update public.modifier_groups
       set name_en = btrim(p ->> 'name_en'), name_ar = nullif(btrim(p ->> 'name_ar'), ''),
           min_select = coalesce(nullif(p ->> 'min_select', '')::int, 0),
           max_select = coalesce(nullif(p ->> 'max_select', '')::int, 1),
           sort_order = coalesce(nullif(p ->> 'sort_order', '')::int, 0),
           is_active = coalesce(nullif(p ->> 'is_active', '')::boolean, true), updated_at = now()
     where id = v_id and business_id = v_business;
    if not found then
      perform app.raise_app_error('not_found');
    end if;
  end if;

  for v_opt in select * from jsonb_array_elements(p -> 'options') loop
    v_n := v_n + 1;
    v_price := coalesce(nullif(v_opt ->> 'price_delta', '')::numeric, 0);
    if v_price < 0 or v_price >= 10000 or v_price <> round(v_price, 3) then
      perform app.raise_app_error('invalid_price', 'option ' || v_n);
    end if;
    if length(btrim(coalesce(v_opt ->> 'name_en', ''))) not between 1 and 60 then
      perform app.raise_app_error('name_required', 'option ' || v_n);
    end if;
    v_opt_id := nullif(v_opt ->> 'id', '')::uuid;
    if v_opt_id is null then
      insert into public.modifier_options (business_id, group_id, name_en, name_ar, price_delta, sort_order)
      values (v_business, v_id, btrim(v_opt ->> 'name_en'), nullif(btrim(v_opt ->> 'name_ar'), ''), v_price, v_n)
      returning id into v_opt_id;
    else
      update public.modifier_options
         set name_en = btrim(v_opt ->> 'name_en'), name_ar = nullif(btrim(v_opt ->> 'name_ar'), ''),
             price_delta = v_price, sort_order = v_n, is_active = true
       where id = v_opt_id and group_id = v_id and business_id = v_business;
      if not found then
        perform app.raise_app_error('not_found', 'option ' || v_n);
      end if;
    end if;
    v_keep := v_keep || v_opt_id;
  end loop;
  update public.modifier_options set is_active = false
   where group_id = v_id and business_id = v_business and not (id = any(v_keep)) and is_active;

  perform app.audit(v_business, 'modifier_group.saved', 'modifier_group', v_id::text,
                    jsonb_build_object('name', btrim(p ->> 'name_en'), 'options', jsonb_array_length(p -> 'options')));
  return v_id;
end
$$;

-- set_product_modifier_groups: the option groups offered with a product, in order.
create function public.set_product_modifier_groups(p_business uuid, p_product uuid, p_groups uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not app.can_write(p_business, 'product.write') then
    perform app.raise_app_error('forbidden');
  end if;
  if not exists (select 1 from public.products where id = p_product and business_id = p_business) then
    perform app.raise_app_error('not_found');
  end if;
  if cardinality(coalesce(p_groups, '{}'::uuid[])) > 10
     or (select count(*) from public.modifier_groups
          where business_id = p_business and id = any(coalesce(p_groups, '{}'::uuid[]))) <> cardinality(coalesce(p_groups, '{}'::uuid[]))
     or cardinality(coalesce(p_groups, '{}'::uuid[])) <> (select count(distinct g) from unnest(coalesce(p_groups, '{}'::uuid[])) g) then
    perform app.raise_app_error('invalid_modifier_groups');
  end if;
  delete from public.product_modifier_groups where product_id = p_product and business_id = p_business;
  insert into public.product_modifier_groups (business_id, product_id, group_id, sort_order)
  select p_business, p_product, g, o::int from unnest(coalesce(p_groups, '{}'::uuid[])) with ordinality as t(g, o);
  perform app.audit(p_business, 'product.modifiers', 'product', p_product::text,
                    jsonb_build_object('groups', cardinality(coalesce(p_groups, '{}'::uuid[]))));
end
$$;

-- save_kitchen_station: name, the categories printed there, and this branch's printer (null removes it).
create function public.save_kitchen_station(p jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid := (p ->> 'business_id')::uuid;
  v_id       uuid := nullif(p ->> 'id', '')::uuid;
  v_branch   uuid := nullif(p ->> 'branch_id', '')::uuid;
  v_cats     uuid[];
  v_printer  jsonb := p -> 'printer';
  v_active   boolean := coalesce(nullif(p ->> 'is_active', '')::boolean, true);
begin
  if not (app.can_write(v_business, 'settings.print') or app.can_write(v_business, 'business.settings')) then
    perform app.raise_app_error('forbidden');
  end if;
  if length(btrim(coalesce(p ->> 'name', ''))) not between 1 and 40 then
    perform app.raise_app_error('name_required');
  end if;
  select coalesce(array_agg(distinct x::uuid), '{}'::uuid[]) into v_cats
    from jsonb_array_elements_text(coalesce(p -> 'category_ids', '[]'::jsonb)) x;
  if (select count(*) from public.categories where business_id = v_business and id = any(v_cats)) <> cardinality(v_cats) then
    perform app.raise_app_error('invalid_categories');
  end if;

  begin
    if v_id is null then
      insert into public.kitchen_stations (business_id, name, sort_order, is_active)
      values (v_business, btrim(p ->> 'name'), coalesce(nullif(p ->> 'sort_order', '')::int, 0), v_active)
      returning id into v_id;
    else
      update public.kitchen_stations
         set name = btrim(p ->> 'name'), sort_order = coalesce(nullif(p ->> 'sort_order', '')::int, 0),
             is_active = v_active, updated_at = now()
       where id = v_id and business_id = v_business;
      if not found then
        perform app.raise_app_error('not_found');
      end if;
    end if;
  exception when unique_violation then
    perform app.raise_app_error('station_name_taken');
  end;

  update public.categories set kitchen_station_id = null, updated_at = now()
   where business_id = v_business and kitchen_station_id = v_id and (not v_active or not (id = any(v_cats)));
  if v_active then
    update public.categories set kitchen_station_id = v_id, updated_at = now()
     where business_id = v_business and id = any(v_cats) and kitchen_station_id is distinct from v_id;
  end if;

  if p ? 'printer' then
    if v_branch is null then
      perform app.raise_app_error('branch_required');
    end if;
    perform app.branch_ok(v_business, v_branch);
    if jsonb_typeof(v_printer) is distinct from 'object' then
      delete from public.kitchen_printers where station_id = v_id and branch_id = v_branch;
    else
      if coalesce(v_printer ->> 'host', '') !~ '^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$'
         or coalesce(nullif(v_printer ->> 'port', '')::int, 9100) not between 1 and 65535
         or coalesce(nullif(v_printer ->> 'paper_width', '')::int, 80) not in (58, 80)
         or coalesce(nullif(v_printer ->> 'copies', '')::int, 1) not between 1 and 3 then
        perform app.raise_app_error('invalid_printer');
      end if;
      insert into public.kitchen_printers (business_id, station_id, branch_id, host, port, paper_width, copies)
      values (v_business, v_id, v_branch, v_printer ->> 'host', coalesce(nullif(v_printer ->> 'port', '')::int, 9100),
              coalesce(nullif(v_printer ->> 'paper_width', '')::int, 80), coalesce(nullif(v_printer ->> 'copies', '')::int, 1))
      on conflict (station_id, branch_id) do update
        set host = excluded.host, port = excluded.port, paper_width = excluded.paper_width,
            copies = excluded.copies, updated_at = now();
    end if;
  end if;

  perform app.audit(v_business, 'kitchen_station.saved', 'kitchen_station', v_id::text,
                    jsonb_build_object('name', btrim(p ->> 'name'), 'categories', cardinality(v_cats), 'active', v_active));
  return v_id;
end
$$;

revoke all on function public.save_modifier_group(jsonb) from public, anon;
revoke all on function public.set_product_modifier_groups(uuid, uuid, uuid[]) from public, anon;
revoke all on function public.save_kitchen_station(jsonb) from public, anon;
grant execute on function public.save_modifier_group(jsonb) to authenticated;
grant execute on function public.set_product_modifier_groups(uuid, uuid, uuid[]) to authenticated;
grant execute on function public.save_kitchen_station(jsonb) to authenticated;

-- Line pricing: menu options are priced on the server and named on the line.
create or replace function app.resolve_sale_lines(p_business uuid, p_branch uuid, p_date date, p_lines jsonb, p_proforma uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_vat_reg  boolean;
  v_can_disc boolean := app.has_permission(p_business, 'sale.discount');
  v_line     jsonb;
  v_no       int := 0;
  v_p        public.products%rowtype;
  v_v        public.product_variants%rowtype;
  v_variant  uuid;
  v_qty      numeric;
  v_price    numeric;
  v_catalog  numeric;
  v_disc     numeric;
  v_decimal  boolean;
  v_code     text;
  v_rate     numeric;
  v_cost     numeric;
  v_out      jsonb := '[]'::jsonb;
  v_mods     jsonb;
  v_mod_ids  uuid[];
  v_delta    numeric;
  v_mod_en   text;
  v_mod_ar   text;
  v_note     text;
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    perform app.raise_app_error('lines_required');
  end if;
  if jsonb_array_length(p_lines) > 500 then
    perform app.raise_app_error('invalid_lines');
  end if;
  select vat_registered into v_vat_reg from public.businesses where id = p_business;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_no := v_no + 1;
    v_variant := nullif(v_line ->> 'variant_id', '')::uuid;
    perform app.validate_line_item(p_business, (v_line ->> 'product_id')::uuid, v_variant);
    select * into v_p from public.products where id = (v_line ->> 'product_id')::uuid;
    v_v := null;
    if v_variant is not null then
      select * into v_v from public.product_variants where id = v_variant;
    end if;
    -- Offline sales already happened: an item deactivated meanwhile is still accepted.
    if (not v_p.is_active or (v_variant is not null and not v_v.is_active)) and not app.offline_sale() then
      perform app.raise_app_error('product_inactive', v_p.sku);
    end if;

    v_qty := nullif(v_line ->> 'quantity', '')::numeric;
    if v_qty is null or v_qty <= 0 or v_qty <> round(v_qty, 3) then
      perform app.raise_app_error('invalid_quantity', 'line ' || v_no);
    end if;
    select allows_decimal into v_decimal from public.units where id = v_p.unit_id;
    if not v_decimal and v_qty <> trunc(v_qty) then
      perform app.raise_app_error('quantity_not_whole', coalesce(v_v.sku, v_p.sku));
    end if;

    v_catalog := coalesce(v_v.selling_price, v_p.selling_price);

    -- Menu options (Restaurant edition): priced here, never by the client; their names go on the line.
    v_mods := null; v_delta := 0; v_mod_en := null; v_mod_ar := null; v_mod_ids := '{}'::uuid[];
    if v_line ? 'modifiers' and jsonb_typeof(v_line -> 'modifiers') is distinct from 'null' then
      if jsonb_typeof(v_line -> 'modifiers') <> 'array' or jsonb_array_length(v_line -> 'modifiers') > 30 then
        perform app.raise_app_error('invalid_modifiers', coalesce(v_v.sku, v_p.sku));
      end if;
      select coalesce(array_agg(distinct x::uuid), '{}'::uuid[]) into v_mod_ids
        from jsonb_array_elements_text(v_line -> 'modifiers') x;
    end if;
    if cardinality(v_mod_ids) > 0 and (
        select count(*) from public.modifier_options o
         where o.business_id = p_business and o.id = any(v_mod_ids)
           -- Offline sales already happened: an option changed meanwhile is still accepted.
           and (app.offline_sale() or (o.is_active and exists (
                 select 1 from public.product_modifier_groups pg
                  where pg.product_id = v_p.id and pg.group_id = o.group_id)))) <> cardinality(v_mod_ids) then
      perform app.raise_app_error('invalid_modifiers', coalesce(v_v.sku, v_p.sku));
    end if;
    if not app.offline_sale() and exists (
        select 1 from public.product_modifier_groups pg
          join public.modifier_groups g on g.id = pg.group_id
         where pg.product_id = v_p.id and g.is_active
           and (select count(*) from public.modifier_options o
                 where o.group_id = g.id and o.id = any(v_mod_ids)) not between g.min_select and g.max_select) then
      perform app.raise_app_error('modifiers_out_of_range', coalesce(v_v.sku, v_p.sku));
    end if;
    if cardinality(v_mod_ids) > 0 then
      select coalesce(sum(o.price_delta), 0),
             string_agg(o.name_en, ', ' order by g.sort_order, g.name_en, o.sort_order, o.name_en),
             string_agg(coalesce(o.name_ar, o.name_en), '، ' order by g.sort_order, g.name_en, o.sort_order, o.name_en),
             jsonb_agg(jsonb_build_object('id', o.id, 'name_en', o.name_en, 'name_ar', o.name_ar,
                                          'price', o.price_delta)
                       order by g.sort_order, g.name_en, o.sort_order, o.name_en)
        into v_delta, v_mod_en, v_mod_ar, v_mods
        from public.modifier_options o
        join public.modifier_groups g on g.id = o.group_id
       where o.id = any(v_mod_ids);
      v_catalog := v_catalog + v_delta;
    end if;
    v_note := nullif(btrim(v_line ->> 'note'), '');
    if length(v_note) > 140 then
      perform app.raise_app_error('invalid_note', coalesce(v_v.sku, v_p.sku));
    end if;
    v_price := coalesce(nullif(v_line ->> 'unit_price', '')::numeric, v_catalog);
    -- Open-price items (services, recharge cards): the price is entered at the sale and must be above zero.
    if v_p.open_price then
      if nullif(v_line ->> 'unit_price', '') is null or v_price <= 0 then
        perform app.raise_app_error('price_required', coalesce(v_v.sku, v_p.sku));
      end if;
      v_catalog := v_price;
    end if;
    v_disc := coalesce(nullif(v_line ->> 'discount', '')::numeric, 0);
    if v_price < 0 or v_disc < 0 or v_price <> round(v_price, 3) or v_disc <> round(v_disc, 3) then
      perform app.raise_app_error('invalid_price', 'line ' || v_no);
    end if;
    -- Offline: the device price at the time of sale stands (create_sale flags the difference).
    if (v_price <> v_catalog or v_disc > 0) and not v_can_disc and not app.offline_sale() then
      -- Converting a proforma keeps the prices approved when it was saved.
      if p_proforma is null or not exists (
          select 1 from public.proforma_items pi
           where pi.proforma_id = p_proforma and pi.product_id = v_p.id
             and pi.variant_key = coalesce(v_variant, '00000000-0000-0000-0000-000000000000'::uuid)
             and pi.unit_price = v_price and pi.line_discount >= v_disc) then
        perform app.raise_app_error('discount_not_allowed', coalesce(v_v.sku, v_p.sku));
      end if;
    end if;

    if v_vat_reg then
      v_code := v_p.tax_code;
      v_rate := app.tax_rate(p_business, v_code, p_date);
      if v_rate is null then
        perform app.raise_app_error('invalid_tax_code', v_code);
      end if;
    else
      v_code := 'NONE';
      v_rate := 0;
    end if;

    select nullif(sb.avg_cost, 0) into v_cost from public.stock_balances sb
     where sb.business_id = p_business and sb.branch_id = p_branch and sb.product_id = v_p.id
       and sb.variant_key = coalesce(v_variant, '00000000-0000-0000-0000-000000000000'::uuid);
    v_cost := coalesce(v_cost, nullif(v_v.purchase_price, 0), v_p.purchase_price, 0);

    v_out := v_out || jsonb_build_object(
      'product_id', v_p.id,
      'variant_id', v_variant,
      'sku', coalesce(v_v.sku, v_p.sku),
      'name_en', v_p.name_en || coalesce(' — ' || v_v.name_en, '') || coalesce(' (' || v_mod_en || ')', ''),
      'name_ar', v_p.name_ar || coalesce(' — ' || coalesce(v_v.name_ar, v_v.name_en), '') || coalesce(' (' || v_mod_ar || ')', ''),
      'qty', v_qty,
      'price', v_price,
      'catalog_price', v_catalog,
      'discount', v_disc,
      'rate', v_rate,
      'inclusive', v_p.price_includes_vat,
      'tax_code', v_code,
      'unit_cost', v_cost,
      'modifiers', v_mods,
      'note', v_note);
  end loop;
  return v_out;
end
$$;

-- create_sale: order details (Restaurant) and each line's options and kitchen note.
create or replace function public.create_sale(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business  uuid := (p ->> 'business_id')::uuid;
  v_branch    uuid := (p ->> 'branch_id')::uuid;
  v_key       uuid := nullif(p ->> 'idempotency_key', '')::uuid;
  v_id        uuid := coalesce(nullif(p ->> 'id', '')::uuid, gen_random_uuid());
  v_proforma  uuid := nullif(p ->> 'proforma_id', '')::uuid;
  v_customer  uuid := nullif(p ->> 'customer_id', '')::uuid;
  v_inv_disc  numeric := coalesce(nullif(p ->> 'invoice_discount', '')::numeric, 0);
  v_payments  jsonb := coalesce(p -> 'payments', '[]'::jsonb);
  v_date      date;
  v_existing  record;
  v_pf        public.proformas%rowtype;
  v_settings  jsonb;
  v_lines     jsonb;
  v_priced    jsonb;
  v_rl        jsonb;
  v_pl        jsonb;
  v_pay       jsonb;
  v_grand     numeric;
  v_paid      numeric := 0;
  v_amount    numeric;
  v_tendered  numeric;
  v_change    numeric := 0;
  v_has_cash  boolean := false;
  v_session   uuid;
  v_number    text;
  v_item      uuid;
  v_status    text;
  v_constraint text;
  v_offline   boolean := coalesce(nullif(p ->> 'offline', '')::boolean, false);
  v_device    public.device_registrations%rowtype;
  v_dev_at    timestamptz;
  v_tz        text;
  v_flags     jsonb := '[]'::jsonb;
  v_order_type text := nullif(p ->> 'order_type', '');
  v_order_no  text := nullif(btrim(p ->> 'order_number'), '');
  v_order_ref text := nullif(btrim(p ->> 'order_ref'), '');
begin
  if not app.can_write(v_business, 'sale.create') then
    perform app.raise_app_error('forbidden');
  end if;
  if v_key is null then
    perform app.raise_app_error('idempotency_key_required');
  end if;
  select id, invoice_number, grand_total into v_existing
    from public.sales where business_id = v_business and idempotency_key = v_key;
  if found then
    return jsonb_build_object('id', v_existing.id, 'invoice_number', v_existing.invoice_number,
                              'grand_total', app.money_text(v_existing.grand_total), 'change', '0.000', 'replayed', true);
  end if;
  perform app.branch_ok(v_business, v_branch);
  if v_order_type not in ('takeaway', 'dine_in', 'car') or length(v_order_no) > 12 or length(v_order_ref) > 60 then
    perform app.raise_app_error('invalid_order_details');
  end if;
  v_date := app.business_today(v_business);
  if v_offline then
    select * into v_device from public.device_registrations
     where id = nullif(p ->> 'device_id', '')::uuid and business_id = v_business;
    if not found then
      perform app.raise_app_error('device_not_registered');
    end if;
    if v_device.status <> 'active' then
      perform app.raise_app_error('device_revoked');
    end if;
    if v_device.branch_id <> v_branch then
      perform app.raise_app_error('device_branch_mismatch');
    end if;
    v_dev_at := nullif(p ->> 'device_created_at', '')::timestamptz;
    if v_dev_at is null or nullif(p ->> 'invoice_number', '') is null then
      perform app.raise_app_error('invalid_request');
    end if;
    if v_dev_at > now() + interval '10 minutes' then
      v_flags := v_flags || '"clock_ahead"'::jsonb;   -- never date a sale in the future
      v_dev_at := now();
    end if;
    select coalesce(timezone, 'Asia/Muscat') into v_tz from public.businesses where id = v_business;
    v_date := (v_dev_at at time zone v_tz)::date;
    perform set_config('app.offline_sale', 'on', true);
    update public.device_registrations set last_seen_at = now() where id = v_device.id;
  end if;
  select settings into v_settings from public.businesses where id = v_business;

  if v_proforma is not null then
    select * into v_pf from public.proformas where id = v_proforma and business_id = v_business for update;
    if not found then
      perform app.raise_app_error('proforma_not_found');
    end if;
    if v_pf.status = 'converted' then
      perform app.raise_app_error('proforma_already_converted');
    end if;
    if v_pf.status = 'cancelled' then
      perform app.raise_app_error('proforma_not_convertible');
    end if;
    v_customer := coalesce(v_customer, v_pf.customer_id);
  end if;

  if v_inv_disc < 0 or v_inv_disc <> round(v_inv_disc, 3) then
    perform app.raise_app_error('invalid_price', 'invoice discount');
  end if;
  if v_inv_disc > 0 and not app.has_permission(v_business, 'sale.discount') and not v_offline
     and not (v_proforma is not null and v_inv_disc <= v_pf.invoice_discount) then
    perform app.raise_app_error('discount_not_allowed');
  end if;

  v_lines := app.resolve_sale_lines(v_business, v_branch, v_date, p -> 'lines', v_proforma);
  v_priced := app.price_cart(v_lines, v_inv_disc);
  v_grand := (v_priced ->> 'grand_total')::numeric;
  if nullif(p ->> 'expected_total', '') is not null and (p ->> 'expected_total')::numeric <> v_grand then
    if not v_offline then
      perform app.raise_app_error('totals_mismatch', app.money_text(v_grand));
    end if;
    v_flags := v_flags || '"total_mismatch"'::jsonb;
  end if;
  if v_offline then
    if exists (select 1 from jsonb_array_elements(v_lines) l
                where (l ->> 'price')::numeric <> (l ->> 'catalog_price')::numeric) then
      v_flags := v_flags || '"price_differs"'::jsonb;
    end if;
    perform set_config('app.offline_sale', 'off', true);
  end if;

  if jsonb_typeof(v_payments) <> 'array' or jsonb_array_length(v_payments) > 10 then
    perform app.raise_app_error('invalid_payment');
  end if;
  for v_pay in select * from jsonb_array_elements(v_payments) loop
    if (v_pay ->> 'method') is null or (v_pay ->> 'method') not in ('cash', 'card', 'bank_transfer') then
      perform app.raise_app_error('invalid_payment_method');
    end if;
    v_amount := nullif(v_pay ->> 'amount', '')::numeric;
    if v_amount is null or v_amount <= 0 or v_amount <> round(v_amount, 3) then
      perform app.raise_app_error('invalid_payment');
    end if;
    if v_pay ->> 'method' = 'cash' then
      v_has_cash := true;
      v_tendered := coalesce(nullif(v_pay ->> 'tendered', '')::numeric, v_amount);
      if v_tendered < v_amount then
        perform app.raise_app_error('invalid_payment');
      end if;
    end if;
    v_paid := v_paid + v_amount;
  end loop;
  if v_paid > v_grand then
    perform app.raise_app_error('overpayment');
  end if;
  if v_paid < v_grand and v_customer is null then
    perform app.raise_app_error('credit_requires_customer');
  end if;

  v_session := app.open_session_id(v_business, v_branch);
  if v_has_cash and v_session is null and not v_offline
     and coalesce((v_settings ->> 'require_cash_session')::boolean, true) then
    perform app.raise_app_error('cash_session_required');
  end if;

  v_status := case when v_paid = v_grand then 'paid' when v_paid = 0 then 'unpaid' else 'partial' end;
  if v_offline then
    -- The number must come from this device's pool and is used exactly once.
    v_number := p ->> 'invoice_number';
    update public.device_number_pool set used_sale_id = v_id, used_at = now()
     where business_id = v_business and device_id = v_device.id and doc_type = 'invoice' and number = v_number
       and used_sale_id is null;
    if not found then
      perform app.raise_app_error('invalid_invoice_number', v_number);
    end if;
  else
    v_number := app.next_document_number(v_business, 'invoice', v_branch, v_date);
  end if;

  begin
    insert into public.sales
      (id, business_id, branch_id, cashier_id, device_id, cash_session_id, idempotency_key, doc_type, invoice_number,
       proforma_id, customer_id, customer_snapshot, invoice_discount, subtotal, discount_total, taxable_total,
       vat_total, rounding_adjustment, grand_total, amount_paid, balance_due, payment_status, notes, business_date,
       totals_verified, device_created_at, order_type, order_number, order_ref)
    values
      (v_id, v_business, v_branch, auth.uid(), nullif(p ->> 'device_id', '')::uuid, v_session, v_key, 'invoice', v_number,
       v_proforma, v_customer, app.customer_snapshot(v_business, v_customer), v_inv_disc,
       (v_priced ->> 'subtotal')::numeric, (v_priced ->> 'discount_total')::numeric,
       (v_priced ->> 'taxable_total')::numeric, (v_priced ->> 'vat_total')::numeric, 0, v_grand,
       v_paid, v_grand - v_paid, v_status, nullif(btrim(p ->> 'notes'), ''), v_date,
       nullif(p ->> 'expected_total', '') is not null and not (v_flags ? 'total_mismatch'),
       nullif(p ->> 'device_created_at', '')::timestamptz, v_order_type, v_order_no, v_order_ref);
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'sales_proforma_once' then
      perform app.raise_app_error('proforma_already_converted');
    end if;
    perform app.raise_app_error('duplicate_sale', v_constraint);
  end;

  for i in 0 .. jsonb_array_length(v_lines) - 1 loop
    v_rl := v_lines -> i;
    v_pl := v_priced -> 'lines' -> i;
    insert into public.sale_items
      (business_id, sale_id, line_no, product_id, variant_id, sku, name_en, name_ar, quantity, unit_price, catalog_price,
       price_includes_vat, line_discount, invoice_discount, tax_code, tax_rate, line_gross, line_net, line_vat,
       line_total, unit_cost_snapshot, modifiers, note)
    values
      (v_business, v_id, i + 1, (v_rl ->> 'product_id')::uuid, nullif(v_rl ->> 'variant_id', '')::uuid,
       v_rl ->> 'sku', v_rl ->> 'name_en', v_rl ->> 'name_ar', (v_rl ->> 'qty')::numeric, (v_rl ->> 'price')::numeric,
       (v_rl ->> 'catalog_price')::numeric, (v_rl ->> 'inclusive')::boolean,
       (v_pl ->> 'line_discount')::numeric, (v_pl ->> 'invoice_discount')::numeric,
       v_rl ->> 'tax_code', (v_rl ->> 'rate')::numeric, (v_pl ->> 'gross')::numeric, (v_pl ->> 'net')::numeric,
       (v_pl ->> 'vat')::numeric, (v_pl ->> 'total')::numeric, (v_rl ->> 'unit_cost')::numeric,
       case when jsonb_typeof(v_rl -> 'modifiers') = 'array' then v_rl -> 'modifiers' end, v_rl ->> 'note')
    returning id into v_item;
    perform app.post_movement(v_business, v_branch, (v_rl ->> 'product_id')::uuid, nullif(v_rl ->> 'variant_id', '')::uuid,
                              'sale', -(v_rl ->> 'qty')::numeric, null, 'sales', v_id, v_item, null);
  end loop;

  for v_pay in select * from jsonb_array_elements(v_payments) loop
    v_amount := (v_pay ->> 'amount')::numeric;
    v_tendered := case when v_pay ->> 'method' = 'cash'
                       then coalesce(nullif(v_pay ->> 'tendered', '')::numeric, v_amount) end;
    insert into public.sale_payments
      (business_id, sale_id, method, amount, tendered, change_given, reference, cash_session_id, received_by)
    values
      (v_business, v_id, v_pay ->> 'method', v_amount, v_tendered, coalesce(v_tendered - v_amount, 0),
       nullif(btrim(v_pay ->> 'reference'), ''), v_session, auth.uid());
    v_change := v_change + coalesce(v_tendered - v_amount, 0);
  end loop;

  if v_proforma is not null then
    update public.proformas set status = 'converted', converted_sale_id = v_id, version = version + 1
     where id = v_proforma;
  end if;

  perform app.audit(v_business, 'sale.created', 'sale', v_id::text,
                    jsonb_build_object('number', v_number, 'total', app.money_text(v_grand), 'offline', v_offline,
                                       'flags', v_flags));
  return jsonb_build_object('id', v_id, 'invoice_number', v_number, 'grand_total', app.money_text(v_grand),
                            'change', app.money_text(v_change), 'replayed', false, 'flags', v_flags);
end
$$;

-- Editions: Restaurant joins Full and Simple accounts.
create or replace function public.admin_set_edition(p_business uuid, p_edition text)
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
  if p_edition not in ('full', 'simple', 'restaurant') then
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

create or replace function public.admin_create_business(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_country    public.platform_countries%rowtype;
  v_name       text := btrim(coalesce(p ->> 'name_en', ''));
  v_owner      text := btrim(coalesce(p ->> 'owner_name', ''));
  v_mobile     text := btrim(coalesce(p ->> 'mobile', ''));
  v_email      text := lower(btrim(coalesce(p ->> 'email', '')));
  v_cr         text := nullif(btrim(p ->> 'cr_number'), '');
  v_vat        text := nullif(btrim(p ->> 'vat_number'), '');
  v_sub        text := nullif(lower(btrim(coalesce(p ->> 'subdomain', ''))), '');
  v_edition    text := coalesce(nullif(p ->> 'edition', ''), 'full');
  v_check      text;
  v_trial_days int;
  v_id         uuid;
  v_token      text;
begin
  if not app.is_platform_admin() then
    perform app.raise_app_error('forbidden');
  end if;
  if length(v_name) < 2 or length(v_owner) < 2 or length(v_mobile) < 8 then
    perform app.raise_app_error('invalid_business_data');
  end if;
  if not app.is_valid_email(v_email) then
    perform app.raise_app_error('invalid_email');
  end if;
  if v_edition not in ('full', 'simple', 'restaurant') then
    perform app.raise_app_error('invalid_edition');
  end if;
  select * into v_country from public.platform_countries where country_code = 'OM' and is_enabled;
  if not found then
    perform app.raise_app_error('unsupported_country');
  end if;
  if v_sub is not null then
    v_check := app.subdomain_check(v_sub, null);
    if v_check = 'invalid' then
      perform app.raise_app_error('invalid_subdomain');
    elsif v_check = 'reserved' then
      perform app.raise_app_error('subdomain_reserved');
    elsif v_check = 'taken' then
      perform app.raise_app_error('subdomain_taken');
    end if;
  end if;
  if v_cr is not null and exists (select 1 from public.businesses b
      where b.country_code = v_country.country_code and upper(b.cr_number) = upper(v_cr) and b.status <> 'rejected') then
    perform app.raise_app_error('duplicate_cr');
  end if;

  begin
    insert into public.businesses
      (name_en, cr_number, vat_registered, vat_number, business_type, owner_name, mobile, email, address,
       country_code, timezone, currency, currency_decimals, status, registration_source, settings, created_by,
       subdomain, edition)
    values
      (v_name, v_cr, coalesce((p ->> 'vat_registered')::boolean, v_vat is not null), v_vat,
       coalesce(nullif(p ->> 'business_type', ''), 'retail'), v_owner, v_mobile, v_email, '{}'::jsonb,
       v_country.country_code, v_country.timezone, v_country.currency, v_country.currency_decimals,
       'trial', 'admin',
       jsonb_build_object('negative_stock', 'allow', 'offline_max_hours', 72, 'price_includes_vat', true,
                          'vat_rounding', 'line', 'cash_rounding_baisa', 0, 'print_arabic_digits', false),
       auth.uid(), v_sub, v_edition)
    returning id into v_id;
  exception
    when unique_violation then
      if v_sub is not null and exists (select 1 from public.businesses b where b.subdomain = v_sub) then
        perform app.raise_app_error('subdomain_taken');
      end if;
      perform app.raise_app_error('duplicate_business');
    when check_violation then
      perform app.raise_app_error('invalid_business_data', sqlerrm);
  end;

  insert into public.branches (business_id, code, name_en, name_ar)
  values (v_id, 'B01', 'Main Branch', 'الفرع الرئيسي');
  perform app.seed_business_defaults(v_id, v_country.country_code);
  v_trial_days := coalesce((select (s.value #>> '{}')::int from public.platform_settings s where s.key = 'trial_days'), 14);
  perform app.start_trial(v_id, v_trial_days);

  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.invitations (business_id, email, role_id, token_hash, expires_at, created_by)
  values (v_id, v_email, (select r.id from public.roles r where r.business_id is null and r.code = 'owner'),
          encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), now() + interval '30 days', auth.uid());

  perform app.audit(v_id, 'business.registered', 'business', v_id::text,
                    jsonb_build_object('status', 'trial', 'source', 'admin', 'subdomain', v_sub, 'edition', v_edition));
  return jsonb_build_object('id', v_id, 'token', v_token);
end
$$;

