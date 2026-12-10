begin;

-- Preserva o snapshot integral e a constraint da OS, que admite NULL/NULL.
create or replace function public.prepare_digital_warranty(p_org uuid,p_order uuid,p_actor uuid,p_token text,p_source jsonb,p_document jsonb)
returns uuid language plpgsql set search_path = '' as $$
declare v_id uuid;
begin
 if not exists(select 1 from public.organization_members where organization_id=p_org and user_id=p_actor) then
   raise exception 'Acesso negado' using errcode='42501';
 end if;
 perform 1 from public.maintenance_orders where id=p_order and organization_id=p_org for update;
 if p_document->>'version' is distinct from '2' then
   raise exception 'Gere o termo na versão atualizada' using errcode='22023';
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
