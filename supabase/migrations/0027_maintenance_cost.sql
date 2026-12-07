-- Requires the versioned intake installed by 0026.
begin;
alter table public.maintenance_orders add column maintenance_cost numeric;
-- Validate before rounding: a numeric(12,2) column coerces excess scale on input.
alter table public.maintenance_orders add constraint maintenance_orders_cost_valid check (
  maintenance_cost is null or (
    maintenance_cost between 0 and 9999999999.99 and scale(maintenance_cost) <= 2
  )
);

create function public.create_maintenance_intake_v3(
  p_organization_id uuid, p_request_id uuid, p_customer_id uuid, p_customer_name text,
  p_customer_phone text, p_input jsonb, p_quick boolean default false
) returns table (order_id uuid, order_number text)
language plpgsql security invoker set search_path = '' as $$
declare
  v_order record;
begin
  if auth.uid() is null or not coalesce(public.is_org_member(p_organization_id), false) then
    raise exception 'Organização indisponível.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'Identificador da tentativa obrigatório.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    ('x' || substr(md5(p_organization_id::text), 1, 16))::bit(64)::bigint
  );
  return query
    select mo.id, mo.order_number
      from public.maintenance_orders mo
      where mo.organization_id = p_organization_id and mo.intake_request_id = p_request_id;
  if found then return; end if;

  select * into strict v_order from public.create_maintenance_intake_v2(
    p_organization_id, p_request_id, p_customer_id, p_customer_name, p_customer_phone, p_input, p_quick
  );
  update public.maintenance_orders mo
     set maintenance_cost = (p_input->>'maintenance_cost')::numeric
   where mo.id = v_order.order_id and mo.organization_id = p_organization_id
     and mo.intake_request_id = p_request_id;
  if not found then
    raise exception 'Não foi possível registrar o custo da manutenção.' using errcode = '42501';
  end if;
  return query select v_order.order_id::uuid, v_order.order_number::text;
end;
$$;

revoke all on function public.create_maintenance_intake_v3(uuid,uuid,uuid,text,text,jsonb,boolean) from public, anon;
grant execute on function public.create_maintenance_intake_v3(uuid,uuid,uuid,text,text,jsonb,boolean) to authenticated;

commit;
