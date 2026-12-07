-- Requires the installed atomic intake (0010+) and 0025 (digital terms).
begin;
alter table public.maintenance_orders
  add column additional_warranty_amount integer,
  add column additional_warranty_unit text,
  add constraint maintenance_additional_warranty_valid check (
    (additional_warranty_amount is null and additional_warranty_unit is null)
    or (additional_warranty_amount is not null and additional_warranty_unit is not null
        and ((additional_warranty_unit = 'days' and additional_warranty_amount between 0 and 1825)
          or (additional_warranty_unit = 'months' and additional_warranty_amount between 0 and 60)))
  );


-- Preserve the installed intake implementation. Both entry points serialize on the same
-- organization lock, so an earlier result (including an omitted term) always wins.
create function public.create_maintenance_intake_v2(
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

  select * into strict v_order from public.create_maintenance_intake(
    p_organization_id, p_request_id, p_customer_id, p_customer_name, p_customer_phone, p_input, p_quick
  );
  update public.maintenance_orders mo
     set additional_warranty_amount = (p_input->>'additional_warranty_amount')::integer,
         additional_warranty_unit = p_input->>'additional_warranty_unit'
   where mo.id = v_order.order_id and mo.organization_id = p_organization_id
     and mo.intake_request_id = p_request_id;
  if not found then
    raise exception 'Não foi possível registrar a garantia da manutenção.' using errcode = '42501';
  end if;
  return query select v_order.order_id::uuid, v_order.order_number::text;
end;
$$;

revoke all on function public.create_maintenance_intake_v2(uuid,uuid,uuid,text,text,jsonb,boolean) from public, anon;
grant execute on function public.create_maintenance_intake_v2(uuid,uuid,uuid,text,text,jsonb,boolean) to authenticated;

create or replace function public.digital_warranty_source(p_org uuid,p_order uuid) returns jsonb
language sql stable set search_path = '' as $$
 select jsonb_build_object('settings',s.details,'revision',s.revision,
   'number',o.order_number,'status',o.status,'delivered',o.delivered_at,'warranty',o.warranty_enabled,'orderUpdated',o.updated_at,
   'customer',c.name,'phone',c.phone_normalized,'brand',d.brand,'model',d.model,
   'additionalAmount',o.additional_warranty_amount,'additionalUnit',o.additional_warranty_unit,
   'completed',(select max(e.created_at) from public.maintenance_events e
       where e.organization_id=p_org and e.maintenance_order_id=o.id and e.new_status='pronto_para_entrega'))
 from public.maintenance_orders o
 join public.digital_warranty_settings s on s.organization_id=o.organization_id
 join public.customers c on c.id=o.customer_id and c.organization_id=o.organization_id and c.deleted_at is null
 join public.devices d on d.id=o.device_id and d.organization_id=o.organization_id
 where o.id=p_order and o.organization_id=p_org and o.deleted_at is null
$$;

create or replace function public.save_digital_warranty_settings(p_org uuid,p_actor uuid,p_details jsonb)
returns void language plpgsql set search_path = '' as $$
begin
 if not exists(select 1 from public.organization_members where organization_id=p_org and user_id=p_actor
                 and role in ('owner','admin')) then
  raise exception 'Acesso negado' using errcode='42501';
 end if;
 insert into public.digital_warranty_settings(organization_id,details) values(p_org,p_details)
 on conflict(organization_id) do update set details=excluded.details || jsonb_strip_nulls(jsonb_build_object('months',public.digital_warranty_settings.details->'months')),revision=gen_random_uuid();
end;
$$;
revoke all on function public.save_digital_warranty_settings(uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.save_digital_warranty_settings(uuid,uuid,jsonb) to service_role;


create or replace function public.prepare_digital_warranty(p_org uuid,p_order uuid,p_actor uuid,p_token text,p_source jsonb,p_document jsonb)
returns uuid language plpgsql set search_path = '' as $$
declare v_id uuid;
begin
 if not exists(select 1 from public.organization_members where organization_id=p_org and user_id=p_actor) then
   raise exception 'Acesso negado' using errcode='42501';
 end if;
 perform 1 from public.maintenance_orders where id=p_order and organization_id=p_org for update;
 if p_source->>'additionalAmount' is null or p_source->>'additionalUnit' is null or p_document->>'version' is distinct from '2' then
   raise exception 'Defina na OS o prazo adicional e gere o termo atualizado' using errcode='22023';
 end if;
 if public.digital_warranty_source(p_org,p_order) is distinct from p_source or p_source is null then
   raise exception 'Dados da OS mudaram' using errcode='40001';
 end if;
 update public.digital_warranty_requests set revoked_at=now()
 where order_id=p_order and organization_id=p_org and revoked_at is null and signed_at is null;
 insert into public.digital_warranty_requests(organization_id,order_id,prepared_by,token_hash,source,document)
 values(p_org,p_order,p_actor,p_token,p_source,p_document) returning id into v_id;
 return v_id;
end;
$$;

commit;
