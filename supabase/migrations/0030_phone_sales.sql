begin;

alter table public.product_model_templates
  add column phone_stock_controlled boolean not null default false,
  add column phone_replenishment_enabled boolean not null default false,
  drop constraint product_model_templates_category_chk,
  add constraint product_model_templates_category_chk check (category in
    ('charger','earphone','bluetooth_earphone','screen_protector','privacy_screen_protector','cable','case','keyboard','other','cell_phone')),
  add constraint phone_stock_settings_check check (
    (category = 'cell_phone' or not (phone_stock_controlled or phone_replenishment_enabled))
    and (not phone_replenishment_enabled or phone_stock_controlled)
    and (category <> 'cell_phone' or (phone_stock_controlled and stock_quantity >= 0)
      or (not phone_stock_controlled and stock_quantity = 0))
  );

alter table public.product_outflows
  add column acquisition_unit_cost numeric null,
  add column phone_request jsonb null,
  drop constraint product_outflows_category_chk,
  add constraint product_outflows_category_chk check (category in
    ('charger','earphone','bluetooth_earphone','screen_protector','privacy_screen_protector','cable','case','keyboard','other','cell_phone')),
  add constraint phone_sale_fields_check check (
    (category <> 'cell_phone' and acquisition_unit_cost is null and phone_request is null)
    or (category = 'cell_phone' and quantity = 1
      and (acquisition_unit_cost is null or
        (acquisition_unit_cost between 0 and 99999999.99 and scale(acquisition_unit_cost) <= 2)))
  );

grant update (phone_stock_controlled, phone_replenishment_enabled) on public.product_model_templates to authenticated;
grant update (acquisition_unit_cost) on public.product_outflows to authenticated;

create function public.guard_phone_model_settings() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if (old.category = 'cell_phone') <> (new.category = 'cell_phone') then
      raise exception 'A categoria Celulares é imutável nos modelos existentes.' using errcode = '22023';
    end if;
    if old.phone_stock_controlled is distinct from new.phone_stock_controlled and
      (old.stock_quantity <> 0 or exists (
        select 1 from public.product_outflows s
        where s.organization_id = old.organization_id and s.model_template_id = old.id
      )) then
      raise exception 'O modo de estoque fica fixo após movimentar ou vender o modelo.' using errcode = '22023';
    end if;
    if old.phone_stock_controlled = new.phone_stock_controlled and old.phone_replenishment_enabled = new.phone_replenishment_enabled then
      return new;
    end if;
  elsif not (new.phone_stock_controlled or new.phone_replenishment_enabled) then
    return new;
  end if;
  if not public.can_manage_inventory_suppliers(new.organization_id) then
    raise exception 'Somente administração pode configurar estoque e reposição do celular.' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger guard_phone_model_settings before insert or update of category, phone_stock_controlled, phone_replenishment_enabled
on public.product_model_templates for each row execute function public.guard_phone_model_settings();

create or replace function public.prepare_inventory_outflow() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_model public.product_model_templates;
begin
  if tg_op = 'DELETE' then raise exception 'Use o cancelamento lógico da saída.'; end if;
  if auth.uid() is null or not public.is_org_member(new.organization_id) then
    raise exception 'Organização não autorizada.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if new.organization_id <> old.organization_id or new.inventory_tracked <> old.inventory_tracked then
      raise exception 'Organização e marco do estoque são imutáveis.';
    end if;
  else
    new.inventory_tracked := true;
    new.created_by := auth.uid();
  end if;
  if new.quantity is null or new.quantity <= 0 then raise exception 'Quantidade inválida.'; end if;
  new.total_price := new.quantity * new.unit_price;
  if new.customer_id is not null then
    if not exists(select 1 from public.customers where id = new.customer_id and organization_id = new.organization_id) then
      raise exception 'Cliente não encontrado nesta organização.';
    end if;
    if tg_op = 'INSERT' or new.customer_id is distinct from old.customer_id then
      if exists(select 1 from public.customers where id = new.customer_id and deleted_at is not null) then
        raise exception 'Cliente arquivado.';
      end if;
    end if;
  end if;

  if new.category = 'cell_phone' or (tg_op = 'UPDATE' and old.category = 'cell_phone')
    or exists (select 1 from public.product_model_templates
      where id = new.model_template_id and organization_id = new.organization_id and category = 'cell_phone') then
    if new.category <> 'cell_phone'
      or (tg_op = 'UPDATE' and (old.category <> 'cell_phone' or new.model_template_id is distinct from old.model_template_id
        or new.custom_model_name is distinct from old.custom_model_name
        or new.phone_request is distinct from old.phone_request)) then
      raise exception 'Categoria, modelo e modo de estoque da venda de celular são imutáveis.' using errcode = '22023';
    end if;
    if new.quantity <> 1 then
      raise exception 'Registre um celular por venda.' using errcode = '22023';
    end if;
    if new.model_template_id is null then
      if nullif(btrim(new.custom_model_name),'') is null then
        raise exception 'Informe o modelo do celular.' using errcode = '22023';
      end if;
      if tg_op = 'INSERT' and exists (select 1 from public.product_model_templates
        where organization_id = new.organization_id and category = 'cell_phone' and is_active and deleted_at is null
          and phone_stock_controlled and lower(btrim(model_name)) = lower(btrim(new.custom_model_name))) then
        raise exception 'Selecione o modelo cadastrado com estoque.' using errcode = '22023';
      end if;
      new.inventory_tracked := false;
    else
      select * into v_model from public.product_model_templates
        where id = new.model_template_id and organization_id = new.organization_id and category = 'cell_phone'
        for update;
      if not found or (tg_op = 'INSERT' and (not v_model.is_active or v_model.deleted_at is not null)) then
        raise exception 'Modelo de celular indisponível.' using errcode = '22023';
      end if;
      new.inventory_tracked := case when tg_op = 'INSERT' then v_model.phone_stock_controlled else old.inventory_tracked end;
      if new.inventory_tracked and new.deleted_at is null and (tg_op = 'INSERT' or old.deleted_at is not null)
        and v_model.stock_quantity < 1 then
        raise exception 'Estoque insuficiente para este celular.' using errcode = '23514';
      end if;
      new.custom_model_name := null;
    end if;
    return new;
  end if;

  if new.inventory_tracked and new.model_template_id is null then
    if nullif(btrim(new.custom_model_name),'') is null then raise exception 'Informe o modelo.'; end if;
    insert into public.product_model_templates(organization_id, category, model_name, default_price, created_by)
      values(new.organization_id, new.category, btrim(new.custom_model_name), new.unit_price, auth.uid())
      on conflict (organization_id, category, lower(btrim(model_name))) where deleted_at is null and is_active = true do nothing;
    select id into new.model_template_id from public.product_model_templates
      where organization_id = new.organization_id and category = new.category
      and lower(btrim(model_name)) = lower(btrim(new.custom_model_name)) and is_active and deleted_at is null;
  end if;
  if new.model_template_id is not null then
    select * into v_model from public.product_model_templates
      where id = new.model_template_id and organization_id = new.organization_id;
    if not found then raise exception 'Modelo não encontrado nesta organização.'; end if;
    if tg_op = 'INSERT' then
      if v_model.deleted_at is not null or not v_model.is_active then raise exception 'Modelo inativo.'; end if;
    elsif new.model_template_id is distinct from old.model_template_id then
      if v_model.deleted_at is not null or not v_model.is_active then raise exception 'Modelo inativo.'; end if;
    end if;
    new.category := v_model.category;
    new.custom_model_name := null;
  end if;
  return new;
end;
$$;

create function public.register_phone_sale(
  p_organization_id uuid, p_request_id uuid, p_model_id uuid, p_model_name text,
  p_unit_price numeric, p_acquisition_cost numeric, p_sold_at date, p_customer_id uuid, p_notes text
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_request jsonb;
  v_existing public.product_outflows;
begin
  if v_actor is null or public.get_account_access_status() is distinct from 'approved'
    or not coalesce(public.is_org_member(p_organization_id), false) then
    raise exception 'Organização indisponível.' using errcode = '42501';
  end if;
  if p_request_id is null or p_sold_at is null or not isfinite(p_sold_at)
    or p_unit_price is null or p_unit_price not between 0 and 99999999.99 or scale(p_unit_price) > 2
    or (p_acquisition_cost is not null and (p_acquisition_cost not between 0 and 99999999.99 or scale(p_acquisition_cost) > 2))
    or length(btrim(p_model_name)) > 120 or length(p_notes) > 1000 then
    raise exception 'Dados da venda inválidos.' using errcode = '22023';
  end if;
  v_request := jsonb_build_array(p_model_id, nullif(btrim(p_model_name),''), p_unit_price,
    p_acquisition_cost, p_sold_at, p_customer_id, p_notes);
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 30001));
  select * into v_existing from public.product_outflows
    where id = p_request_id and organization_id = p_organization_id;
  if found then
    if v_existing.created_by is distinct from v_actor or v_existing.phone_request is distinct from v_request then
      raise exception 'Identificador de venda já utilizado.' using errcode = '22023';
    end if;
    return v_existing.id;
  end if;
  insert into public.product_outflows(id, organization_id, category, model_template_id,
    custom_model_name, quantity, unit_price, total_price, acquisition_unit_cost, sold_at,
    customer_id, notes, phone_request)
  values (p_request_id, p_organization_id, 'cell_phone', p_model_id, nullif(btrim(p_model_name),''),
    1, p_unit_price, p_unit_price, p_acquisition_cost, p_sold_at, p_customer_id, p_notes, v_request);
  return p_request_id;
end;
$$;
revoke all on function public.register_phone_sale(uuid,uuid,uuid,text,numeric,numeric,date,uuid,text) from public, anon;
grant execute on function public.register_phone_sale(uuid,uuid,uuid,text,numeric,numeric,date,uuid,text) to authenticated;

create or replace function public.receive_inventory_replenishment(
  p_organization_id uuid, p_operation_id uuid, p_category text, p_supplier_id uuid,
  p_without_supplier boolean, p_search text, p_items jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_request jsonb;
  v_new boolean;
  v_receipt public.inventory_replenishment_receipts;
  v_item record;
  v_product public.product_model_templates;
  v_count integer;
  v_units bigint;
  v_search text;
begin
  if v_user is null or public.get_account_access_status() is distinct from 'approved'
    or not coalesce(public.is_org_member(p_organization_id), false) then
    raise exception 'Recebimento não autorizado.' using errcode = '42501';
  end if;
  if p_operation_id is null or p_without_supplier is null or
    (p_without_supplier and p_supplier_id is not null) or length(coalesce(p_search,'')) > 120 or
    jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Recebimento inválido.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) not between 1 and 100 then
    raise exception 'Selecione de 1 a 100 produtos.' using errcode = '22023';
  end if;

  v_request := jsonb_build_array(p_category, p_supplier_id, p_without_supplier, p_search, p_items);
  -- A chave única também serializa reenvios simultâneos, antes de verificar saldos.
  insert into public.inventory_replenishment_receipts (organization_id, operation_id, received_by, request)
    values (p_organization_id, p_operation_id, v_user, v_request)
    on conflict do nothing;
  v_new := found;
  if not v_new then
    select * into v_receipt from public.inventory_replenishment_receipts
      where organization_id = p_organization_id and operation_id = p_operation_id;
    if v_receipt.received_by is distinct from v_user or v_receipt.request is distinct from v_request then
      raise exception 'Identificador de recebimento já utilizado.' using errcode = '22023';
    end if;
  end if;

  if v_new then
    if exists (
      select 1 from jsonb_array_elements(p_items) as entry(item)
      where jsonb_typeof(item -> 'quantity') is distinct from 'number'
         or (item ->> 'quantity') !~ '^[0-9]{1,10}$'
    ) then
      raise exception 'Quantidade de recebimento inválida.' using errcode = '22023';
    end if;
  end if;
  select count(distinct item.id), sum(item.quantity)
    into v_count, v_units
    from jsonb_to_recordset(p_items) as item(id uuid, quantity integer)
    where item.quantity > 0;
  if v_count <> jsonb_array_length(p_items) then
    raise exception 'Seleção ou quantidade inválida.' using errcode = '22023';
  end if;

  if not v_new then
    return jsonb_build_object('products', v_count, 'units', v_units);
  end if;

  v_search := lower(regexp_replace(normalize(btrim(coalesce(p_search,'')), NFD), U&'[\0300-\036f]', '', 'g'));
  if (p_supplier_id is not null or p_without_supplier or v_search <> '')
    and not pg_try_advisory_xact_lock_shared(hashtextextended(p_organization_id::text, 22002)) then
    raise exception 'Fornecedores em edição nesta organização. Revise o lote.' using errcode = '55P03';
  end if;

  for v_item in select * from jsonb_to_recordset(p_items)
    as item(id uuid, quantity integer, stock integer, minimum integer, extra integer, category text, updated_at timestamptz)
    order by id
  loop
    select * into v_product from public.product_model_templates
      where id = v_item.id and organization_id = p_organization_id and deleted_at is null
      for update;
    if not found or not v_product.is_active or v_product.stock_quantity > v_product.minimum_stock
      or (v_product.category = 'cell_phone' and not (v_product.phone_stock_controlled and v_product.phone_replenishment_enabled))
      or v_product.stock_quantity is distinct from v_item.stock
      or v_product.minimum_stock is distinct from v_item.minimum
      or v_product.replenishment_extra is distinct from v_item.extra
      or v_product.category::text is distinct from v_item.category
      or v_product.updated_at is distinct from v_item.updated_at
      or (p_category is not null and v_product.category::text <> p_category)
      or v_product.stock_quantity::bigint + v_item.quantity > 2147483647 then
      raise exception 'O estoque ou o escopo mudou. Revise o lote.' using errcode = '40001';
    end if;
    if (p_supplier_id is not null or p_without_supplier or v_search <> '') and not exists (
      select 1
      from (
        select count(*) as total,
          coalesce(bool_or(s.id = p_supplier_id), false) as linked,
          coalesce(bool_or(strpos(lower(regexp_replace(normalize(s.name, NFD), U&'[\0300-\036f]', '', 'g')), v_search) > 0), false) as matches_search
        from public.inventory_product_suppliers l
        join public.inventory_suppliers s on s.organization_id = l.organization_id and s.id = l.supplier_id and s.is_active
        where l.organization_id = p_organization_id and l.product_model_id = v_item.id
      ) links
      where (p_supplier_id is null or links.linked)
        and (not p_without_supplier or links.total = 0)
        and (v_search = '' or links.matches_search
          or strpos(lower(regexp_replace(normalize(v_product.model_name, NFD), U&'[\0300-\036f]', '', 'g')), v_search) > 0)
    ) then
      raise exception 'O filtro de fornecedores mudou. Revise o lote.' using errcode = '40001';
    end if;
    -- Keep this equivalent to getSuggestedReplenishment, using bigint for intermediate sums.
    if v_item.quantity > (case when v_product.replenishment_extra > 0
        then v_product.minimum_stock::bigint + v_product.replenishment_extra
        else greatest(1, v_product.minimum_stock::bigint - v_product.stock_quantity)
      end) then
      raise exception 'Quantidade acima da reposição prevista.' using errcode = '22003';
    end if;
    perform public.register_inventory_movement(p_organization_id, v_item.id, 'entry', v_item.quantity,
      null, 'Reposição recebida', 'Lote: ' || p_operation_id::text);
  end loop;

  return jsonb_build_object('products', v_count, 'units', v_units);
end;
$$;

create or replace function public.get_dashboard_financial_summary(
  p_organization_id uuid, p_start date, p_end date,
  p_previous_start date, p_previous_end date
) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_summary jsonb;
begin
  if auth.uid() is null or public.get_account_access_status() is distinct from 'approved'
    or not coalesce(public.is_org_member(p_organization_id), false) then
    raise exception 'Organização indisponível.' using errcode = '42501';
  end if;
  if p_start is null or p_end is null or p_previous_start is null or p_previous_end is null
    or p_end < p_start or p_previous_end < p_previous_start or p_previous_end >= p_start
    or not isfinite(p_start) or not isfinite(p_end)
    or not isfinite(p_previous_start) or not isfinite(p_previous_end) then
    raise exception 'Período inválido.' using errcode = '22023';
  end if;

  with periods(period, start_day, end_day) as (
    values ('current', p_start, p_end), ('previous', p_previous_start, p_previous_end)
  ), operations as (
    select p.period, 'maintenance' as activity,
      (o.delivered_at at time zone interval '-03:00')::date as day,
      o.final_price as revenue, o.maintenance_cost as cost
    from periods p
    join public.maintenance_orders o on o.organization_id = p_organization_id
      and o.deleted_at is null and o.status = 'entregue'
      and o.delivered_at >= (p.start_day::timestamp at time zone interval '-03:00')
      and o.delivered_at < ((p.end_day + 1)::timestamp at time zone interval '-03:00')
    union all
    select p.period, case when s.category = 'cell_phone' then 'phones' else 'accessories' end,
      s.sold_at, s.total_price, case when s.category = 'cell_phone' then s.acquisition_unit_cost * s.quantity else m.cost end
    from periods p
    join public.product_outflows s on s.organization_id = p_organization_id
      and s.deleted_at is null and s.sold_at between p.start_day and p.end_day
    left join lateral (
      -- A single original movement is sufficient evidence. Adjusted or
      -- restored histories are excluded rather than repriced at current cost.
      select case when count(*) = 1 and bool_and(
          i.movement_type = 'outflow' and i.reason = 'Venda/saída'
          and i.product_model_template_id = s.model_template_id
          and i.quantity = -s.quantity)
        then max(i.unit_cost) * s.quantity end as cost
      from public.inventory_movements i
      where s.category <> 'cell_phone' and s.inventory_tracked and s.model_template_id is not null
        and i.organization_id = s.organization_id and i.product_outflow_id = s.id
    ) m on true
  ), buckets as (
    select period, activity, to_char(day, 'YYYY-MM') as month,
      count(*) as operations, count(revenue) as priced, count(cost) as costed,
      count(*) filter (where revenue is not null and cost is not null) as complete,
      sum(revenue) as revenue, sum(cost) as cost,
      sum(revenue) filter (where cost is not null) as matched_revenue,
      sum(revenue - cost) as gross
    from operations
    group by period, activity, to_char(day, 'YYYY-MM')
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'period', period, 'activity', activity, 'month', month,
    'operations', operations, 'priced', priced, 'costed', costed, 'complete', complete,
    'revenue', trunc(revenue * 100)::text, 'cost', trunc(cost * 100)::text,
    'matchedRevenue', trunc(matched_revenue * 100)::text, 'gross', trunc(gross * 100)::text
  ) order by period, month, activity), '[]'::jsonb) into v_summary
  from buckets;
  return v_summary;
end;
$$;

revoke all on function public.get_dashboard_financial_summary(uuid,date,date,date,date) from public, anon;
grant execute on function public.get_dashboard_financial_summary(uuid,date,date,date,date) to authenticated;

commit;
